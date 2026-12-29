"""Bounded newline-delimited stdio. No credential or network capability in the decision protocol."""

import os
import re
import sys

import orjson

for k in list(os.environ):
    if k.startswith(("LANGCHAIN_", "LANGSMITH_")):
        del os.environ[k]


def send(**data):
    sys.stdout.buffer.write(orjson.dumps(data) + b"\n")
    sys.stdout.buffer.flush()


def read():
    line = sys.stdin.buffer.readline(48 * 1024 * 1024)
    if not line or not line.endswith(b"\n"):
        raise SystemExit
    return orjson.loads(line)


def safe(exc):
    return str(exc) if re.fullmatch("[A-Z_][A-Z_0-9]{1,50}", str(exc)) else "BACKEND_ERROR"


def main():
    from planner.agent import Request, Task, build
    from planner.knowledge import Knowledge

    seed = kb = Knowledge()
    auto = build()
    send(ready=True, version="3.0-alpha.1")
    while True:
        message = read()
        if message.get("ping") is True:
            send(pong=True, size=len(message.get("sample", "")))
            continue
        run = message["runId"]

        def rpc(op, data):
            send(runId=run, op=op, data=data)
            while True:
                reply = read()
                if reply.get("runId") != run:
                    raise ValueError("STALE_STATE")
                if reply.get("native"):
                    try:
                        send(runId=run, native=True, data=task.native(reply["native"], reply["data"]))
                    except Exception as e:
                        send(runId=run, native=True, error=safe(e))
                    continue
                if reply.get("error"):
                    raise ValueError(reply["error"])
                return reply.get("data")

        try:
            pack = message.pop("pack", None)
            market_changed = "market" in message
            market = message.pop("market", None)
            use_seed = message.pop("useSeed", False)
            req = Request.model_validate(message)
            if use_seed:
                kb = seed
            elif pack:
                kb = Knowledge(pack)
            if market_changed:
                kb.market = market
            task = Task(req, kb, rpc)
            result = task.run(auto if req.local else build(True))
            send(runId=run, done=True, data=result)
        except Exception as e:
            send(runId=run, done=True, error=safe(e))
        finally:
            req = pack = market = None
            task = None
            message = None
            result = None


if __name__ == "__main__":
    if "--collect" in sys.argv:
        from planner.collector import run

        run()
    else:
        main()
