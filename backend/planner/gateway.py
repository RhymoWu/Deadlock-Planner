"""Provider request policy. The desktop adds authentication and owns network and billing."""

import orjson

from .rules import check

MODELS = {"deepseek": "deepseek-v4-flash", "openai": "gpt-4.1-mini"}


class ModelGateway:
    def __init__(self, req, rpc):
        self.req = req
        self.rpc = rpc
        self.used = 0
        self.round = 0

    def complete(self, messages, tools):
        req = self.req
        self.round += 1
        check(self.round <= req.cap["rounds"], "BUDGET_EXHAUSTED")
        body = dict(model=MODELS[req.provider], max_tokens=req.cap["output"])
        if req.live:
            body["temperature"] = 0
        if req.provider == "deepseek":
            body["thinking"] = dict(type="disabled")
        envelope = dict(**body, tools=tools, messages=messages)
        reserve = len(orjson.dumps(envelope)) + req.cap["output"] + 128
        check(self.used + reserve <= req.cap["tokens"], "BUDGET_EXHAUSTED")
        msg = self.rpc(
            "model",
            dict(messages=messages, tools=tools, round=self.round, localSubmit=req.local, policy=body),
        )
        check(isinstance(msg, dict), "INVALID_RESPONSE")
        usage = msg.get("billedTokens", 0)
        check(type(usage) is int and usage >= 0, "INVALID_RESPONSE")
        self.used += usage
        check(self.used <= req.cap["tokens"], "BUDGET_EXHAUSTED")
        return msg
