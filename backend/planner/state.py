"""Read-only tool projections from one immutable observation, never from raw desktop storage."""

import time

from .knowledge import item_rows
from .rules import check


def pick(row, names):
    return {name: row[name] for name in names.split() if name in row}


def observe(ctx, op, a, shop, market):
    players = ctx.get("players", [])
    me = ctx.get("me") or {}
    if op == "get_match_state":
        state = pick(ctx, "mode phase gameSec tick draft")
        state["stateRef"] = "r" + str(ctx["stateRevision"])
        state["receivedAgeMs"] = (
            int(time.time() * 1000) - ctx["receivedAt"] if ctx.get("receivedAt") else None
        )
        if not a.get("include") or "roster" in a["include"]:
            state["roster"] = [pick(p, "slot hero team kills deaths net") for p in players]
        state["missing"] = ["cash"] + (["skillPoints"] if ctx.get("ap") is None else [])
        return state
    if op == "get_player_build":
        p = me if a["slot"] == "self" else next((p for p in players if str(p["slot"]) == a["slot"]), None)
        check(p, "UNKNOWN_SLOT")
        bag = p.get("items")
        known = isinstance(bag, list) and all(i in shop.items for i in bag)
        own = p["slot"] == me["slot"]
        result = dict(
            buildRef="b" + str(ctx["stateRevision"]) if own else None,
            heroId=p["hero"],
            **pick(p, "eventItems levels" if a.get("includeSkills") else "eventItems"),
            skillPoints=ctx.get("ap") if own else None,
            categoryTotals=shop.totals(bag) if known else None,
            activeSlots=shop.active(bag) if known else None,
            cashVerified=False,
        )
        if "items" in p:
            result["itemIds"] = bag
        return result
    if op == "analyze_threats":
        slots = set(a["enemySlots"])
        enemies = [
            pick(p, "slot hero kills items damage")
            for p in players
            if me.get("team")
            and p.get("team")
            and me["team"] != p["team"]
            and (not slots or p["slot"] in slots)
        ]
        check(slots.issubset({p["slot"] for p in enemies}), "UNKNOWN_SLOT")
        return dict(enemies=enemies, **pick(ctx, "cases covered"))
    if op == "market":
        ids = a.get("itemIds")
        if not market or a["heroId"] not in shop.kb.heroes:
            return []
        return [
            r
            for r in item_rows(market, shop.kb, a["heroId"], a["view"] == "against")
            if (r["id"] in ids if ids is not None else r["n"] >= 200)
        ]
    raise ValueError("INVALID_TOOL")
