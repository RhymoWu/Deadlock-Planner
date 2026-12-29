"""Offline retrieval, paired HUD metrics and allow-listed LangSmith preview."""

import argparse
import hashlib
import math
import os
from datetime import datetime, timezone
from pathlib import Path

import orjson

from .knowledge import Knowledge
from .rules import check

ROOT = Path(__file__).resolve().parents[2]


def retrieval(kb):
    cases = orjson.loads((ROOT / "tests/agent/fixtures/retrieval.json").read_bytes())
    for mode in ["lexical_only", "vector", "hybrid"]:
        hits = negative = rejected = mistakes = n = 0
        reciprocal = 0
        for query, scope, expected, *extra in cases:
            opts = extra[0] if extra else {}
            rows = kb.search(query, scope, mode=mode, **opts)["hits"]
            for row in rows:
                if row["clientVersion"] != kb.lib["version"] or (opts.get("noActive") and row.get("active")):
                    mistakes += 1
            if not expected:
                negative += 1
                rejected += not rows
                continue
            n += 1
            for i, row in enumerate(rows, 1):
                if row["name"] == expected:
                    hits += 1
                    reciprocal += 1 / i
                    break
        yield dict(
            mode=mode,
            n=n,
            hit=hits,
            recall5=hits / n,
            mrr=reciprocal / n,
            negative=negative,
            rejected=rejected,
            versionErrors=mistakes,
        )


def stats(values):
    if not values:
        return dict(n=0)
    ordered = sorted(values)

    def rank(p):
        return round(ordered[math.ceil(p * len(values)) - 1], 2)

    return dict(n=len(values), mean=round(sum(values) / len(values), 2), p50=rank(0.5), p95=rank(0.95))


def summarize(report):
    check(report["complete"] and report["mode"] == "deepseek-live", "INCOMPLETE")
    rows = report["rows"]
    lanes = {}
    pairs = None
    for lane in ("repair", "before", "after"):
        sample = [r for r in rows if r["lane"] == lane]
        cohort = {r["index"] for r in sample}
        if pairs is None:
            pairs = cohort
        check(cohort == pairs and len(sample) == len(cohort) == 27, "MISSING_PAIR")
        check(all(r["python"] == (lane != "before") for r in sample), "ENGINE_CHANGED")
        receipts = [q for r in sample for q in r["requests"]]
        check(
            all(q["pending"] is False and type(q["tokens"]) is int and q["tokens"] > 0 for q in receipts),
            "MISSING_RECEIPT",
        )
        successes = [r for r in sample if r["status"] == "published"]
        times = [r["hudMs"] for r in successes]
        check(all(type(t) in (int, float) and math.isfinite(t) and t > 0 for t in times), "MISSING_HUD")
        lanes[lane] = dict(
            tasks=len(sample),
            published=len(successes),
            firstPass=sum(not r["errors"] for r in successes),
            ruleViolations=sum(bool(r["commonCheck"]) for r in successes),
            calls=len(receipts),
            tokens=sum(q["tokens"] for q in receipts),
            hudMs=stats(times),
        )
    for k in ("tokens", "calls"):
        check(sum(x[k] for x in lanes.values()) == report["book"][k], "INVALID_TOTAL")
    return lanes


def preview(live=False):
    result = dict(version="3.0-alpha.1", retrieval=list(retrieval(Knowledge())))
    if live:
        result["comparison"] = summarize(orjson.loads((ROOT / ".work/migration-paid.json").read_bytes()))
    # Do not pass through even a single user-supplied string, ID, prompt or tool payload.
    return dict(
        name="planner-offline-evaluation",
        run_type="chain",
        inputs=dict(suite="fixed-fixtures"),
        outputs=result,
    )


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--include-comparison", action="store_true")
    p.add_argument("--upload-sha256")
    args = p.parse_args()
    body = preview(args.include_comparison)
    raw = orjson.dumps(body, option=orjson.OPT_SORT_KEYS | orjson.OPT_INDENT_2)
    digest = hashlib.sha256(raw).hexdigest()
    out = ROOT / ".work/python-preview.json"
    out.parent.mkdir(exist_ok=True)
    out.write_bytes(raw)
    print(raw.decode())
    print("SHA256", digest)
    if args.upload_sha256:
        check(
            digest == args.upload_sha256 and bool(os.environ.get("LANGSMITH_API_KEY")), "REVIEW_PREVIEW_FIRST"
        )
        from langsmith import Client

        now = datetime.now(timezone.utc)
        with Client(
            api_url="https://api.smith.langchain.com",
            api_key=os.environ["LANGSMITH_API_KEY"],
            auto_batch_tracing=False,
        ) as client:
            client.create_run(**body, project_name="deadlock-planner-evals", start_time=now, end_time=now)
        print("Sent 1 aggregate run")
    else:
        print("Offline preview only")
    hybrid = body["outputs"]["retrieval"][-1]
    check(
        hybrid["hit"] == hybrid["n"]
        and hybrid["negative"] == hybrid["rejected"]
        and not hybrid["versionErrors"],
        "RETRIEVAL_FAILED",
    )


if __name__ == "__main__":
    main()
