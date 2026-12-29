"""Native item graph, route simulation and decision contracts."""

import math
import re
from collections.abc import Mapping


def check(ok, code):
    if not ok:
        raise ValueError(code)


def shares(comparisons, count):
    bad = "INVALID_COMPARISONS"
    check(1 <= count <= 3 and isinstance(comparisons, list) and len(comparisons) == count - 1, bad)
    mass = [1]
    for row in comparisons:
        check(
            isinstance(row, list)
            and len(row) == 3
            and all(type(n) is int and abs(n) <= 4 for n in row)
            and sum(row) >= 0,
            bad,
        )
        mass.append(mass[-1] * 2 ** (-sum(row) / 4))
    exact = [v * 100 / sum(mass) for v in mass]
    w = [math.floor(x) for x in exact]
    for i in sorted(range(count), key=lambda j: exact[j] - w[j], reverse=True)[: 100 - sum(w)]:
        w[i] += 1
    return w


class Shop:
    def __init__(self, kb):
        self.kb = kb
        self.items = kb.items
        self.parts = {i: self.components(i) for i in self.items}

    def components(self, i):
        seen = set()
        queue = list(self.items[i]["parts"])
        while queue:
            k = queue.pop()
            if k != i and k not in seen and k in self.items:
                seen.add(k)
                queue.extend(self.items[k]["parts"])
        return seen

    def totals(self, bag):
        result = dict(weapon=0, spirit=0, vitality=0)
        for i in bag:
            if (item := self.items.get(i)) and item["type"] in result:
                result[item["type"]] += item["cost"]
        return result

    def active(self, bag):
        return sum(bool(self.items[i]["active"]) for i in bag)

    def simulate(self, ctx, ids, target=None):
        me = ctx["me"]
        inv = me.get("items")
        steps = []

        def fail(code):
            return dict(error=code, step=len(steps))

        if not isinstance(inv, list) or any(i not in self.items for i in inv):
            return fail("UNKNOWN_INVENTORY")
        levels = me.get("levels") or []
        bag = list(inv)
        used = set()
        for i in ids:
            item = self.items.get(i)
            if not item:
                return fail("UNKNOWN_ITEM")
            if ctx.get("noActive") and item["active"]:
                return fail("FORBIDDEN_ACTIVE")
            if item.get("imbue") and not (
                type(target) is int
                and 0 <= target < len(levels)
                and isinstance(levels[target], int)
                and levels[target] >= 0
            ):
                return fail("NEED_IMBUE_TARGET")
            if item["tier"] > 4 or i in used or i in bag or any(i in self.parts[j] for j in bag):
                return fail("ILLEGAL_PURCHASE")
            spent = [j for j in bag if j in self.parts[i]]
            bag = [j for j in bag if j not in self.parts[i]]
            if len(bag) >= 12 or item["active"] and self.active(bag) >= 4:
                return fail("ILLEGAL_PURCHASE")
            bag.append(i)
            used.update([i, *spent])
            steps.append(dict(id=i, listPrice=item["cost"], consumed=spent, remaining=12 - len(bag)))
        return dict(
            steps=steps,
            before=self.totals(inv),
            after=self.totals(bag),
            activeSlots=self.active(bag),
            listTotal=sum(s["listPrice"] for s in steps),
            actualCost=None,
            assumptions="12 格 / 4 主动位，抵扣未知，栏位为历史规则假设",
        )

    def paths(self, ctx, a):
        rows = []

        def visit(ids):
            if len(ids) >= a["depth"]:
                return
            for i in dict.fromkeys(a["candidateIds"]):
                item = self.items.get(i)
                if not item or i in ids:
                    continue
                tags = {item["type"], "active" if item["active"] else "passive"}
                if tags.intersection(a["forbiddenTags"]) or not tags.issuperset(a["requiredTags"]):
                    continue
                new = [*ids, i]
                row = self.simulate(ctx, new, a.get("imbueTarget"))
                if "error" not in row:
                    rows.append(row)
                    visit(new)

        visit([])
        if a["orderBy"] == "cost":
            rows.sort(key=lambda r: r["listTotal"])
        if a["orderBy"] == "steps":
            rows.sort(key=lambda r: len(r["steps"]))
        return dict(rows=rows[: a["limit"]], truncated=len(rows) > a["limit"])

    def live_decision(self, ctx, a, evidence, count, slots):
        reason = a["reason"]
        citations = a.get("citations", [])
        check(all(re.fullmatch(r"k[0-9]+", k) and k in evidence for k in citations), "INVALID_EVIDENCE")
        check(
            len(reason.encode("utf-16-le")) <= 72 and re.fullmatch(r"[^。！？!?；;\r\n]+[。！!]?", reason),
            "ONE_SENTENCE",
        )
        keys = a["itemKeys"]
        check(len(keys) == len(set(keys)) == count, "INVALID_RANKING")
        levels = ctx["me"]["levels"]
        routes = []
        for key in keys:
            item = evidence.get(key, {}).get("itemId")
            check(item and re.fullmatch("i[0-9]+", key), "INVALID_EVIDENCE")
            refs = [key, "goal"]
            if "threat" in evidence:
                refs.append("threat")
            route = dict(steps=[item], evidenceIds=refs)
            if self.items[item].get("imbue"):
                slot = a.get("imbueSlot")
                check(
                    type(slot) is int
                    and 0 <= slot < len(levels)
                    and isinstance(levels[slot], int)
                    and levels[slot] >= 0,
                    "NEED_IMBUE_TARGET",
                )
                route["imbueTarget"] = slot
            routes.append(route)
        if feedback := ctx.get("feedback"):
            selected = {r["steps"][0] for r in routes}
            legal = {hit.get("itemId") for k, hit in evidence.items() if re.fullmatch("i[0-9]+", k)}
            check(
                selected.isdisjoint(feedback["skip"]) and set(feedback["keep"]) & legal <= selected,
                "KEEP_CANDIDATES",
            )
        common = dict(
            reason=reason, limitations=["余额、抵扣和技能点以游戏为准"], replanOn=["装备或技能变化"]
        )
        slot = a.get("skillSlot")
        check(slot in slots if slots else slot is None, "INVALID_SKILL")
        skill = (
            None
            if slot is None
            else dict(
                kind="skill",
                slot=slot,
                targetLevel=levels[slot] + 1,
                action="direction",
                evidenceIds=["s" + str(slot), "goal"],
                objective="下一次加点",
                **common,
            )
        )
        (routes[0] if routes else skill)["evidenceIds"].extend(dict.fromkeys(citations))
        if not routes:
            return skill
        d = dict(kind="build", routes=routes, weights=a["weights"], **common, objective="下一件装备")
        if skill:
            d["skill"] = skill
        return d

    def validate(self, ctx, d, evidence: Mapping):
        me = ctx["me"]
        if d.get("skill"):
            error = self.validate(ctx, d["skill"], evidence)
            if error:
                return error
        if d["kind"] == "build" and ("weights" in d or len(d["routes"]) > 1 or ctx.get("coach")):
            w = d.get("weights") or []
            if len(w) != len(d["routes"]) or w != sorted(w, reverse=True) or sum(w) != 100:
                return "INVALID_WEIGHTS"
        first = set()
        for r in d.get("routes", [d]):
            if any(k not in evidence for k in r["evidenceIds"]):
                return "INVALID_EVIDENCE"
            cites = {evidence[k]["entityId"] for k in r["evidenceIds"]}
            if d["kind"] == "build":
                i = r["steps"][0]
                if i in first:
                    return "DUPLICATE_FIRST"
                first.add(i)
                sim = self.simulate(ctx, r["steps"], r.get("imbueTarget"))
                if "error" in sim:
                    return sim["error"]
                if any(f"item:{item}" not in cites for item in r["steps"]):
                    return "MISSING_ITEM_EVIDENCE"
                if any(c.get("confirmed") for c in ctx["cases"]) and "state:threat" not in cites:
                    return "MISSING_THREAT_EVIDENCE"
            elif d["kind"] == "skill":
                levels = me.get("levels") or []
                slot = d["slot"]
                if not 0 <= slot < len(levels):
                    return "INVALID_SKILL"
                level = levels[slot]
                skill = self.kb.heroes[me["hero"]]["skills"][slot]
                if (
                    type(level) is not int
                    or not -1 <= level < 3
                    or d["targetLevel"] != level + 1
                    or "skill:" + str(skill["id"]) not in cites
                ):
                    return "INVALID_SKILL"
                lib = self.kb.lib
                if d["action"] == "upgrade" and (
                    ctx.get("ap") is None
                    or level < 0
                    or ctx["ap"] < [1, 2, 5][level]
                    or ctx["clientVersion"] != lib["version"]
                    or lib.get("source") == "assets"
                    or not lib.get("rawDigest")
                ):
                    return "UNKNOWN_POINTS"
            else:
                draft = ctx.get("draft")
                if (
                    not draft
                    or draft["dealId"] != d["dealId"]
                    or len(draft["cards"]) != 3
                    or draft["cards"][d["cardIndex"]] != d["itemId"]
                    or "item:" + str(d["itemId"]) not in cites
                ):
                    return "INVALID_DEAL"
                if ctx.get("noActive") and self.items[d["itemId"]]["active"]:
                    return "FORBIDDEN_ACTIVE"
        return None
