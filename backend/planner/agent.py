"""Single-owner graph state. Windows credentials, evidence signing and final HUD commit stay in Electron."""

import time
from collections import Counter
from typing import Literal, TypedDict

import orjson
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from pydantic import BaseModel, ConfigDict, Field

from .gateway import ModelGateway
from .rules import Shop, check, shares
from .state import observe


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    task: Literal["recommend", "skill", "draft", "qa", "update"]
    runId: str
    ctx: dict
    messages: list[dict]
    tools: list[dict]
    cap: dict
    local: bool
    live: bool
    effects: dict
    provider: Literal["deepseek", "openai"] = "deepseek"


class Fn(BaseModel):
    name: str = Field(pattern="^[a-z_]{1,64}$")
    arguments: str = Field(max_length=5000)


class Call(BaseModel):
    id: str = Field(pattern="^[a-zA-Z0-9_.:-]{1,128}$")
    function: Fn
    type: Literal["function"] = "function"


class State(TypedDict, total=False):
    step: str
    number: int
    calls: list
    pending: dict | None
    answer: int
    terminal: dict
    proof: dict
    retry: dict


def json(x):
    return orjson.dumps(x).decode()


def tool_reply(call, value):
    return dict(role="tool", tool_call_id=call["id"], content=json(value))


class Task:
    def __init__(self, req, kb, rpc):
        self.req = req
        self.kb = kb
        self.shop = Shop(kb)
        self.ctx = req.ctx
        self.rpc = rpc
        self.gateway = ModelGateway(req, rpc)
        self.live = req.live
        self.local = req.local
        self.messages = list(req.messages)
        self.tools = req.tools
        self.ids = set()
        self.repeat = Counter()
        self.errors = set()
        self.lookups = 0
        self.repairs = 0
        self.format_retry = False
        self.nodes = []
        self.lookup = None
        self.evidence = {}
        self.fresh()

    def fresh(self):
        check(
            self.ctx["knowledgeId"] == self.kb.lib["knowledgeId"] and self.req.runId == self.ctx["runId"],
            "STALE_STATE",
        )
        check(time.time() * 1000 < self.ctx["expiresAt"], "TIMEOUT")

    def emit(self, event, **data):
        self.rpc("event", dict(event=event, detail=data))

    def native(self, op, args):
        self.fresh()
        if op in ("get_match_state", "get_player_build", "analyze_threats", "market"):
            return observe(self.ctx, op, args, self.shop, self.kb.market)
        if op == "normalize":
            data = args["data"]
            plan = data.get("draftDecision", data) if isinstance(data, dict) else None
            if isinstance(plan, dict) and "comparisons" in plan:
                check("weights" not in plan, "INVALID_COMPARISONS")
                keys = plan.get("routes", plan.get("itemKeys"))
                check(isinstance(keys, list), "INVALID_COMPARISONS")
                plan["weights"] = shares(plan.pop("comparisons"), len(keys))
            return data
        if op == "search":
            return self.kb.search(**args)
        if op == "simulate":
            return self.shop.simulate(self.ctx, args["itemIds"], args.get("imbueTarget"))
        if op == "paths":
            return self.shop.paths(self.ctx, args)
        if op == "memory":
            memory = self.ctx.get("memory")
            if not memory:
                return {"disabled": True}
            return {
                k: memory[k][-args["limit"] :] if k == "votes" else memory[k]
                for k in args["keys"]
                if k in memory
            }
        if op == "validate":
            ev = args["evidence"]
            draft = (
                self.shop.live_decision(self.ctx, args["args"], ev, args["count"], args["slots"])
                if self.live
                else args["args"]["draftDecision"]
            )
            return dict(draft=draft, issue=self.shop.validate(self.ctx, draft, ev))
        raise ValueError("INVALID_TOOL")

    def adapt(self, s):
        """Bind soft priors and the player's fixed choices to this turn's legal keys."""
        data = orjson.loads(self.messages[1]["content"])
        items = data["items"]
        learned = (data.get("preferences") or {}).get("learned") or {}
        prior = {key: score * confidence for key, score, confidence in learned.get("items", [])}
        replacement = data.get("replacement") or {}
        keep = replacement.get("keep", [])
        if self.ctx.get("feedback"):
            check(
                len(keep) == len(set(keep))
                and set(keep) <= {row[0] for row in items}
                and replacement.get("add") == data["count"] - len(keep),
                "STALE_STATE",
            )
        # Stable ordering keeps equal alternatives in catalog order. Never
        # renumber evidence, drop candidates, or turn a prior into a weight.
        items.sort(key=lambda row: (row[0] not in keep, -prior.get(row[0], 0)))
        self.messages[1] = dict(role="user", content=json(data))
        self.emit(
            "plan.adapted",
            retained=len(keep),
            additions=replacement.get("add", 0),
            itemHints=len(prior),
            skillHints=len(learned.get("skills", [])),
        )
        return dict(step="model")

    def model(self, s):
        self.fresh()
        n = s["number"] + 1
        check(n <= self.req.cap["rounds"], "BUDGET_EXHAUSTED")
        msg = self.gateway.complete(self.messages, self.tools)
        self.fresh()
        calls = msg.get("tool_calls") or []
        check(isinstance(calls, list), "INVALID_RESPONSE")
        if not calls:
            try:
                r = orjson.loads(msg.get("content") or "")
            except orjson.JSONDecodeError:
                r = None
            if isinstance(r, dict) and r.get("kind") == "abstain":
                result = self.rpc("finishText", r)
                if result:
                    return dict(number=n, terminal=result, step=END)
            if self.live and not self.format_retry and n < self.req.cap["rounds"]:
                self.format_retry = True
                self.emit("tool.retry", round=n, code="MISSING_TOOL_CALL")
                self.messages.append(
                    dict(
                        role="user",
                        content="上次未收到工具调用。只调用 "
                        + self.tools[0]["function"]["name"]
                        + "，按当前字段定义传参，不要输出普通文本。",
                    )
                )
                return dict(number=n, step="model")
            check(self.req.task in ("qa", "update"), "INVALID_RESPONSE")
            return dict(number=n, terminal=self.rpc("finishText", r), step=END)
        check(len(self.ids) + len(calls) <= self.req.cap["tools"], "BUDGET_EXHAUSTED")
        try:
            calls = [Call.model_validate(c, strict=True).model_dump() for c in calls]
        except ValueError:
            raise ValueError("INVALID_CALL") from None
        allowed = {t["function"]["name"] for t in self.tools}
        effects = []
        for c in calls:
            check(c["id"] not in self.ids, "INVALID_CALL")
            self.ids.add(c["id"])
            name = c["function"]["name"]
            effect = self.req.effects.get(name) if name in allowed else None
            if len(calls) > 1:
                check(effect not in ("submit", "clarify", "enqueue"), "INVALID_BATCH")
                if self.live:
                    check(effect in ("read", "compute"), "INVALID_BATCH")
                if self.local and not self.live:
                    check(name != "validate_plan", "INVALID_BATCH")
            check(name in allowed, "NOT_ALLOWED")
            effects.append(effect)
        if self.live and len(calls) > 1:
            self.emit("batch.split", count=len(calls), round=n)
            if all(v == "compute" for v in effects):
                self.repairs += 1
                check(self.repairs <= 3, "INVALID_BATCH")
        self.messages.append(dict(role="assistant", content=None, tool_calls=calls))
        return dict(
            number=n, calls=calls, step="tools" if self.local and len(calls) > 1 else self.route(calls)
        )

    @staticmethod
    def route(calls):
        return (
            {
                "request_clarification": "prepareQuestion",
                "submit_recommendation": "submit",
                "validate_plan": "validate",
            }.get(calls[0]["function"]["name"], "tools")
            if calls
            else "model"
        )

    def perform(self, s):
        if s["step"] == "submit" and self.local:
            check(s.get("proof"), "INVALID_VALIDATION")
            return dict(terminal=self.rpc("submit", dict(proof=s["proof"], round=s["number"])), step=END)
        n = s["number"]
        calls = s["calls"]
        batch = self.live and len(calls) > 1
        read = False
        for idx, call in enumerate(calls):
            self.fresh()
            name = call["function"]["name"]
            effect = self.req.effects.get(name)
            if batch and (effect != "read" or self.lookups >= 2):
                self.emit(
                    "tool.deferred",
                    tool=name,
                    round=n,
                    callId=call["id"],
                    toolVersion=1,
                    code="SEPARATE_PLAN",
                )
                self.messages.append(
                    tool_reply(
                        call,
                        dict(
                            ok=False,
                            error=dict(
                                code="SEPARATE_PLAN",
                                message="只读查询已分开处理，等待结果后仅调用一次 validate_plan。",
                            ),
                        ),
                    )
                )
                continue
            key = (name, call["function"]["arguments"])
            self.repeat[key] += 1
            check(self.repeat[key] <= 2, "LOOP_DETECTED")
            resp = self.rpc("execute", dict(call=call, round=n))
            result = resp["result"]
            code = resp.get("code")
            if code:
                self.repairs += 1
                check(
                    code != "NOT_ALLOWED" and (self.repairs <= 3 if self.live else code not in self.errors),
                    code,
                )
                self.errors.add(code)
            if "terminal" in result:
                t = result["terminal"]
                if t["status"] == "waiting_user" and self.req.task == "recommend" and not self.local:
                    return dict(
                        step="wait",
                        pending=dict(
                            **t, callId=call["id"], runId=self.req.runId, expiresAt=self.ctx["expiresAt"]
                        ),
                    )
                return dict(step=END, terminal=t)
            if self.live and effect == "read":
                read = True
                self.lookups += 1
                if self.lookups >= 2:
                    self.tools = self.tools[:1]
            if self.local and name == "validate_plan" and result.get("ok") and result["data"].get("valid"):
                proof = {k: result["data"][k] for k in ("validationRef", "digest")}
                return dict(proof=proof, step="submit")
            if self.live and code and effect == "compute":
                return dict(step="repair", retry=dict(call=call, code=code, result=result, round=n))
            self.messages.append(tool_reply(call, result))
            if not self.local and idx + 1 < len(calls):
                return dict(calls=calls[1:], step=self.route(calls[1:]))
        if read:
            self.messages = self.rpc("compact", self.messages)
            self.lookup = list(self.messages)
        return dict(step="model", calls=[])

    def repair(self, s):
        retry = s["retry"]
        patch = self.rpc("repair", dict(**retry, base=self.lookup, head=self.messages[:2]))
        self.tools = patch["tools"]
        self.messages = patch["messages"]
        return dict(step="model")

    def resume(self, s):
        p = s["pending"]
        i = s["answer"]
        check(i != -1, "CANCELLED")
        check(type(i) is int and 0 <= i < len(p["choices"]), "INVALID_ANSWER")
        change = self.rpc("apply", dict(pending=p, index=i))
        self.ctx.update(change)
        payload = orjson.loads(self.messages[1]["content"])
        payload.update(question=change["question"], noActive=change["noActive"])
        self.messages[1] = dict(role="user", content=json(payload))
        self.messages.append(
            tool_reply(
                dict(id=p["callId"]),
                dict(
                    ok=True,
                    data=dict(
                        field=p["field"], answer=p["choices"][i], noActive=change["noActive"], revalidate=True
                    ),
                ),
            )
        )
        return dict(step="model", pending=None)

    def node(self, name, s):
        self.fresh()
        self.nodes.append(name)
        if not self.local:
            self.emit("graph.node", node=name, round=s["number"] + (name == "model"))
        return getattr(self, name)(s) if name in ("adapt", "model", "repair", "resume") else self.perform(s)

    def run(self, graph):
        config = {
            "configurable": {"thread_id": self.req.runId, "task": self},
            "recursion_limit": self.req.cap["rounds"] * 4 + 3 * self.req.cap["tools"] + 3,
        }
        personalize = self.live and (self.ctx.get("feedback") or (self.ctx.get("memory") or {}).get("learned"))
        state = graph.invoke(dict(step="adapt" if personalize else "model", number=0), config)
        while state.get("__interrupt__"):
            self.fresh()
            check(not self.local, "INVALID_TASK")
            self.emit("graph.node", node="wait", round=state["number"])
            answer = self.rpc("pause", state["pending"])
            self.fresh()
            if answer is None:
                return state["pending"]
            state = graph.invoke(Command(resume=answer), config, durability="exit")
        self.fresh()
        if self.local:
            self.emit(
                "graph.completed",
                nodes=self.nodes,
                rounds=state["number"],
                status=state["terminal"]["status"],
                backend="python",
            )
        return state["terminal"]


def build(manual=False):
    g = StateGraph(State)

    def make(name):
        def dispatch(state, config):
            return config["configurable"]["task"].node(name, state)

        return dispatch

    g.add_conditional_edges(START, lambda s: s["step"])
    nodes = ["adapt", "model", "tools", "validate", "repair", "submit"]
    if manual:
        nodes += ["prepareQuestion", "resume"]
        g.add_node("wait", lambda state: dict(answer=interrupt(state["pending"])))
        g.add_edge("wait", "resume")
    for key in nodes:
        g.add_node(key, make(key))
        g.add_conditional_edges(key, lambda s: s["step"])
    return g.compile(checkpointer=InMemorySaver() if manual else None)
