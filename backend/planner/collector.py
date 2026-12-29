"""Fixed-origin broadcast reader. Player identities stay in the parent process only for slot matching."""

import os
import re
import sys
import threading
import time

import httpx
import orjson

URL = "https://api.deadlock-api.com/v1/matches/demo/live/query"
FIELDS = "team lane balance apNet lastHits denies alive heroDamage healing selfHealing objectiveDamage ultimateTrained ultimateStart ultimateEnd".split()


def decode(value):
    if type(value) is int and abs(value) < 2**53:
        return value
    if isinstance(value, str) and re.fullmatch("[a-fA-F0-9]{8}(00000000)?", value):
        return int.from_bytes(bytes.fromhex(value[:8]), "little")


class Roster:
    def __init__(self):
        self.tick = -1
        self.players = {}

    def update(self, r):
        hero = r.get("hero")
        if isinstance(hero, str) and re.fullmatch("[1-9][0-9]{0,9}", hero):
            hero = int(hero)
        slot = decode(r.get("slot"))
        if not (
            slot and 1 <= slot <= 12 and type(hero) is int and 0 < hero < 2**53 and r["tick"] >= self.tick
        ):
            return None
        p = dict(slot=slot, hero=hero)
        for k, v in (
            ("level", "lvl"),
            ("net", "gold"),
            ("kills", "kills"),
            ("deaths", "deaths"),
            ("assists", "assists"),
        ):
            if v in r:
                p[k] = r[v]
        for k in FIELDS:
            x = r.get("api_" + k)
            p[k] = x if isinstance(x, (int, float)) else None
        for k in ("items", "skills", "upgrades"):
            p[k] = [decode(i) for i in r[k]] if isinstance(r.get(k), list) else None
        self.players[slot] = p
        self.tick = r["tick"]
        return dict(
            tick=self.tick,
            local_identity=str(r["local_identity"]) if r.get("local_identity") is not None else None,
            player=p,
        )


class RelayError(Exception):
    def __init__(self, status=0, retry=0, code="relay_error"):
        self.detail = dict(
            status=int(status or 0), retry=int(retry) if str(retry).isdigit() else 0, code=code
        )


def parse(lines, kind):
    event, parts, waiting = "", [], False
    roster = Roster()
    last = time.monotonic()
    for line in lines:
        if time.monotonic() - last > 60:
            raise RelayError()
        if line.startswith("event:"):
            event = line[6:].strip()
        if line.startswith("data:"):
            parts.append(line[5:].lstrip())
        if line:
            continue
        raw, tag = "\n".join(parts), event
        event, parts = "", []
        if not raw:
            continue
        try:
            r = orjson.loads(raw)
        except orjson.JSONDecodeError:
            continue
        if not isinstance(r, dict):
            continue
        if tag == "error":
            raise RelayError(r.get("status"))
        if tag == "status" and re.search("not ready|not started", str(r.get("message")), re.I):
            waiting = True
        if type(r.get("tick")) is not int:
            continue
        last = time.monotonic()
        if kind == "players":
            r = roster.update(r)
        if r is not None:
            yield r
    if waiting:
        raise RelayError(code="relay_not_ready")


def emit(value):
    sys.stdout.buffer.write(orjson.dumps(value) + b"\n")
    sys.stdout.buffer.flush()


def run():
    spec = orjson.loads(sys.stdin.buffer.readline(16384))
    if not re.fullmatch("[1-9][0-9]{6,10}", spec["id"]) or spec["kind"] not in ("players", "clock", "draft"):
        return

    def watch():
        os.read(sys.stdin.fileno(), 1)
        os._exit(0)

    threading.Thread(target=watch, daemon=True).start()
    emit(dict(ready=True))
    try:
        with httpx.stream(
            "GET",
            URL,
            params=dict(query=spec["query"], match_id=spec["id"]),
            timeout=60,
            follow_redirects=False,
            trust_env=False,
        ) as r:
            if not r.is_success:
                raise RelayError(r.status_code, r.headers.get("retry-after"))
            for row in parse(r.iter_lines(), spec["kind"]):
                emit(dict(row=row))
        emit(dict(done=True))
    except RelayError as e:
        emit(dict(error=e.detail))
    except Exception:
        emit(dict(error=dict(code="relay_error")))
