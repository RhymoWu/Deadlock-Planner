import asyncio
import sys
import time
from pathlib import Path

import orjson
import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from planner.agent import Request, Task, build
from planner.collector import RelayError, parse
from planner.evaluate import retrieval, summarize
from planner.gateway import ModelGateway
from planner.knowledge import Knowledge
from planner.mcp_server import load
from planner.rules import Shop, shares
from planner.state import observe


@pytest.fixture(scope="module")
def kb():
    return Knowledge()


def request(kb, **kwargs):
    ctx = dict(runId="a", knowledgeId=kb.lib["knowledgeId"], expiresAt=time.time() * 1000 + 10000)
    data = dict(
        ctx=ctx,
        task="recommend",
        runId="a",
        messages=[{}, dict(content="{}")],
        cap=dict(rounds=4, tools=6, tokens=12000, output=450),
        local=False,
        live=False,
        tools=[{"function": {"name": "request_clarification"}}],
        effects={"request_clarification": "clarify"},
    )
    return Request(**(data | kwargs))


def test_resume(kb):
    events = []

    def rpc(op, data):
        events.append(op)
        if op == "model":
            if data["round"] == 1:
                return {
                    "tool_calls": [dict(id="q", function=dict(name="request_clarification", arguments="{}"))]
                }
            assert "补充" in data["messages"][1]["content"]
            return dict(content='{"kind":"abstain"}')
        if op == "execute":
            return dict(result=dict(terminal=dict(status="waiting_user", field="主动", choices=["禁用"])))
        if op == "pause":
            return 0
        if op == "apply":
            return dict(question="补充", noActive=True, inputDigest="new")
        if op == "finishText":
            return dict(status="abstained")

    task = Task(request(kb), kb, rpc)
    assert task.run(build(True)) == dict(status="abstained")
    assert events.count("pause") == events.count("apply") == events.count("execute") == 1
    assert task.ctx["noActive"]


@pytest.mark.parametrize(
    "field,value,reason",
    [("runId", "old", "STALE_STATE"), ("expiresAt", 0, "TIMEOUT"), ("knowledgeId", "wrong", "STALE_STATE")],
)
def test_snapshot(kb, field, value, reason):
    req = request(kb)
    req.ctx[field] = value
    with pytest.raises(ValueError, match=reason):
        Task(req, kb, lambda *_: pytest.fail())


def test_policy(kb):
    req = request(kb, provider="openai")
    calls = []

    def rpc(op, data):
        calls.append(data["policy"])
        return dict(billedTokens=11500)

    policy = ModelGateway(req, rpc)
    policy.complete([], [])
    with pytest.raises(ValueError, match="BUDGET_EXHAUSTED"):
        policy.complete([], [])
    assert calls == [dict(model="gpt-4.1-mini", max_tokens=450)]


def test_retrieval(kb):
    result = list(retrieval(kb))[-1]
    assert result["hit"] == result["n"] == 30
    assert result["negative"] == result["rejected"] == 3
    assert result["versionErrors"] == 0


def test_roster_and_status():
    fixture = [
        "event: message",
        'data: {"tick":42,"hero":"2","slot":"01000000",',
        'data: "local_identity":90071992547409931,"items":["ff000000"]}',
        "",
        'data: {"tick":39,"slot":2,"hero":3}',
        "",
        "data: invalid",
        "",
    ]
    result = list(parse(fixture, "players"))
    assert len(result) == 1 and result[0]["local_identity"] == "90071992547409931"
    assert result[0]["player"]["items"] == [255] and "local_identity" not in result[0]["player"]
    with pytest.raises(RelayError) as exc:
        list(parse(["event: error", 'data: {"status":429}', ""], "draft"))
    assert exc.value.detail["status"] == 429
    with pytest.raises(RelayError) as exc:
        list(parse(["event: status", 'data: {"message":"not ready"}', ""], "clock"))
    assert exc.value.detail["code"] == "relay_not_ready"


def test_state(kb):
    me = dict(slot=2, hero=1, team=1, items=[], levels=[1, 2, -1, 0])
    ctx = dict(me=me, players=[me, dict(slot=3, hero=7, team=2)], stateRevision=8, cases=[])
    shop = Shop(kb)
    assert observe(ctx, "get_player_build", dict(slot="self"), shop, None)["buildRef"] == "b8"
    assert observe(ctx, "analyze_threats", dict(enemySlots=[3]), shop, None)["enemies"] == [
        dict(slot=3, hero=7)
    ]
    with pytest.raises(ValueError):
        observe(ctx, "analyze_threats", dict(enemySlots=[2]), shop, None)
    assert shop.simulate(ctx, [999999999])["error"] == "UNKNOWN_ITEM"
    assert shares([[0, 0, 0], [0, 0, 0]], 3) == [34, 33, 33]
    with pytest.raises(ValueError):
        shares([[True, 0, 0]], 2)


def test_invalid_replay(tmp_path):
    path = tmp_path / "replay.json"
    payload = dict(format="deadlock-replay-v1", frames=load()[:1])
    path.write_bytes(orjson.dumps(payload))
    assert load(path) == payload["frames"]
    payload["frames"][0]["players"][0]["accountId"] = 123
    path.write_bytes(orjson.dumps(payload))
    with pytest.raises(ValueError, match="INVALID_REPLAY_EXPORT"):
        load(path)
    with pytest.raises(ValueError):
        load("relative.json")


def test_mcp_stdio(kb):
    async def run():
        params = StdioServerParameters(
            command=sys.executable, args=["-m", "planner.mcp_server"], cwd=Path(__file__).resolve().parents[1]
        )
        async with stdio_client(params) as pipes, ClientSession(*pipes) as client:
            await client.initialize()
            tools = (await client.list_tools()).tools
            assert len(tools) == 6 and all(t.annotations.readOnlyHint for t in tools)

            async def call(name, **args):
                result = await client.call_tool(name, args)
                assert not result.isError, result.content
                return result.structuredContent

            first = await call("get_match_state", atSec=86400, slot=1)
            handle = first["snapshotId"]
            assert "levels" in await call("get_player_build", snapshotId=handle)
            assert (await call("search_item_knowledge", snapshotId=handle, query="疾跑靴"))["hits"]
            assert (
                await call("get_item_statistics", snapshotId=handle, view="timing", heroId=first["heroId"])
            )["hits"]
            latest = load()[-1]["players"][0]
            valid = next(i for i in kb.items if "error" not in Shop(kb).simulate(dict(me=latest), [i]))
            args = dict(snapshotId=handle, noActive=False, allowReference=True)
            assert "steps" in await call("simulate_purchase", **args, itemIds=[valid])
            assert (
                len((await call("compare_builds", **args, routes=[dict(itemIds=[valid])] * 2))["rows"]) == 2
            )
            for _ in range(16):
                await call("get_match_state", atSec=86400, slot=1)
            assert (await client.call_tool("get_player_build", dict(snapshotId=handle))).isError

    asyncio.run(run())


def test_redaction():
    rows = [
        dict(
            index=i,
            lane=lane,
            python=lane != "before",
            status="published",
            errors=[],
            commonCheck=None,
            reason="PRIVATE",
            requests=[dict(pending=False, tokens=15)],
            hudMs=20,
        )
        for i in range(27)
        for lane in ("before", "after", "repair")
    ]
    report = dict(mode="deepseek-live", complete=True, book=dict(calls=81, tokens=1215), rows=rows)
    assert b"PRIVATE" not in orjson.dumps(summarize(report))
    rows.pop()
    with pytest.raises(ValueError):
        summarize(report)
