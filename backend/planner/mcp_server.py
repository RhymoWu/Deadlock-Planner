"""One immutable replay per stdio connection. No remote resources or desktop actions."""

import argparse
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

import orjson
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import BaseModel, ConfigDict, Field

from .knowledge import Knowledge, item_rows, read_asset
from .rules import Shop, check

Id = Annotated[int, Field(strict=True, ge=1, le=4294967295)]
Slot = Annotated[int, Field(strict=True, ge=1, le=12)]
Sec = Annotated[int, Field(strict=True, ge=0, le=86400)]
Level = Annotated[int, Field(strict=True, ge=-1, le=3)]
Stat = Annotated[int, Field(strict=True, ge=0, le=9999)]
Number = Annotated[int, Field(strict=True, ge=1, le=1000000)]
Items = Annotated[list[Id], Field(min_length=1, max_length=3)]
Target = Annotated[int, Field(strict=True, ge=0, le=3)]


class Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)


class Route(Strict):
    itemIds: Items
    imbueTarget: Target | None = None


class Player(Strict):
    slot: Slot
    hero: Number
    team: Annotated[int, Field(ge=0, le=4)] | None
    items: Annotated[list[Id], Field(max_length=32)] | None
    levels: Annotated[list[Level | None], Field(min_length=4, max_length=4)] | None
    kills: Stat | None
    deaths: Stat | None
    assists: Stat | None
    net: Annotated[int, Field(ge=0, le=1000000)] | None


class Frame(Strict):
    sec: Sec
    mode: Literal["standard", "draft"]
    version: Number | None
    players: Annotated[list[Player], Field(min_length=1, max_length=12)]


class Replay(Strict):
    format: Literal["deadlock-replay-v1"]
    frames: Annotated[list[Frame], Field(min_length=1, max_length=18000)]


def load(path=None):
    if path is None:
        return [
            dict(
                sec=f["sec"],
                mode=f.get("mode", "standard"),
                version=f.get("version"),
                players=[{k: p.get(k) for k in Player.model_fields} for p in f["players"]],
            )
            for f in read_asset("sample")
        ]
    try:
        p = Path(path)
        check(
            p.is_absolute()
            and not str(p).startswith(("\\\\", "//"))
            and p.suffix.lower() == ".json"
            and not p.is_symlink()
            and p.is_file(),
            "INVALID_PATH",
        )
        with p.open("rb") as f:
            data = f.read(33554433)
        check(len(data) <= 33554432, "TOO_BIG")
        frames = Replay.model_validate(orjson.loads(data)).frames
        last = -1
        for frame in frames:
            check(
                frame.sec >= last and len({x.slot for x in frame.players}) == len(frame.players),
                "INVALID_FRAME",
            )
            last = frame.sec
        return [f.model_dump() for f in frames]
    except Exception:
        raise ValueError("INVALID_REPLAY_EXPORT") from None


def server(frames):
    kb = Knowledge()
    shop = Shop(kb)
    market = read_asset("trends")
    snapshots = {}
    api = FastMCP("deadlock-replay", log_level="ERROR")
    readonly = ToolAnnotations(readOnlyHint=True, openWorldHint=False, destructiveHint=False)

    def lookup(key):
        check(key in snapshots, "INVALID_SNAPSHOT")
        return snapshots[key]

    @api.tool(annotations=readonly)
    def get_match_state(atSec: Sec, slot: Slot) -> dict[str, object]:
        """读取目标秒数前的最后一帧，返回的快照只保留最近 16 个。"""
        check(frames[0]["sec"] <= atSec, "NO_FRAME")
        for f in reversed(frames):
            if f["sec"] > atSec:
                continue
            p = next((v for v in f["players"] if v["slot"] == slot), None)
            if p is None:
                continue
            key = str(uuid4())
            ref = dict(
                snapshotId=key,
                knowledgeId=kb.lib["knowledgeId"],
                knowledgeVersion=kb.lib["version"],
                clientVersion=f["version"],
                compatibleOnly=f["version"] != kb.lib["version"],
            )
            if len(snapshots) == 16:
                del snapshots[next(iter(snapshots))]
            snapshots[key] = (ref, p, f["mode"])
            return dict(
                **ref, slot=slot, gameSec=f["sec"], mode=f["mode"], itemIds=p["items"], heroId=p["hero"]
            )
        raise ValueError("UNKNOWN_SLOT")

    @api.tool(annotations=readonly)
    def get_player_build(snapshotId: str) -> dict[str, object]:
        """读取技能等级、装备与投入。"""
        ref, p, _ = lookup(snapshotId)
        bag = p["items"]
        unknown = [i for i in bag or [] if i not in kb.items]
        ok = bag is not None and not unknown
        return dict(
            **ref,
            itemIds=bag,
            levels=p["levels"],
            unknownItemIds=unknown,
            categoryTotals=shop.totals(bag) if ok else None,
            activeSlots=shop.active(bag) if ok else None,
        )

    @api.tool(annotations=readonly)
    def search_item_knowledge(
        snapshotId: str,
        query: Annotated[str, Field(min_length=1, max_length=160)],
        scope: Literal["item", "hero", "skill", "scenario", "rule", "all"] = "all",
        topK: Annotated[int, Field(ge=1, le=5)] = 5,
    ) -> dict[str, object]:
        """检索本地资料并返回适用版本。"""
        ref, _, _ = lookup(snapshotId)
        check(query.strip(), "INVALID_QUERY")
        result = kb.search(query.strip(), scope, topK, ref["clientVersion"] or -1)
        keys = "evidenceId entityId source name excerpt applicability clientVersion".split()
        return dict(**ref, hits=[{k: h[k] for k in keys} for h in result["hits"]], missing=result["missing"])

    @api.tool(annotations=readonly)
    def get_item_statistics(
        snapshotId: str,
        view: Literal["against", "timing"],
        heroId: Id,
        itemIds: Annotated[list[Id], Field(min_length=1, max_length=8)] | None = None,
    ) -> dict[str, object]:
        """标准模式历史样本的购买时间和胜率。"""
        ref, _, mode = lookup(snapshotId)
        check(mode == "standard", "INVALID_MODE")
        rows = [
            r
            for r in item_rows(market, kb, heroId, view == "against")
            if (r["id"] in itemIds if itemIds else r["n"] >= 200)
        ]
        check(rows, "NO_STATISTICS")
        window = [market["start"], market["end"]]
        hits = [
            dict(
                evidenceId=":".join(map(str, ["stats", *window, view, heroId, r["id"]])),
                itemId=r["id"],
                name=kb.items[r["id"]]["name"],
                averageBuySec=r["sec"],
                samples=r["n"],
                lowSample=r["n"] < 200,
                winRatePct=r["rate"],
                deltaPoints=r["delta"],
            )
            for r in sorted(rows, key=lambda r: -r["n"])[:8]
        ]
        return dict(**ref, hits=hits, window=window, warning="历史购买者胜率，不能推断因果收益。")

    def simulate(key, no_active, allow, routes):
        ref, p, mode = lookup(key)
        check(mode == "standard", "INVALID_MODE")
        check(allow or not ref["compatibleOnly"], "VERSION_MISMATCH")
        return ref, [shop.simulate(dict(me=p, noActive=no_active), r.itemIds, r.imbueTarget) for r in routes]

    @api.tool(annotations=readonly)
    def simulate_purchase(
        snapshotId: str,
        itemIds: Items,
        noActive: bool,
        imbueTarget: Target | None = None,
        allowReference: bool = False,
    ) -> dict[str, object]:
        """模拟购买，版本不匹配时需要明确允许参考。"""
        ref, rows = simulate(
            snapshotId, noActive, allowReference, [Route(itemIds=itemIds, imbueTarget=imbueTarget)]
        )
        if "error" in rows[0]:
            raise ValueError(rows[0]["error"])
        return ref | rows[0]

    @api.tool(annotations=readonly)
    def compare_builds(
        snapshotId: str,
        routes: Annotated[list[Route], Field(min_length=2, max_length=4)],
        noActive: bool,
        allowReference: bool = False,
    ) -> dict[str, object]:
        """在同一快照上独立比较多条购买路线。"""
        ref, rows = simulate(snapshotId, noActive, allowReference, routes)
        return dict(**ref, rows=rows, unknown=["DPS", "实际支付", "胜率收益"])

    return api


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--replay")
    server(load(parser.parse_args().replay)).run(transport="stdio")
