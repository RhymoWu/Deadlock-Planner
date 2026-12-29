"""Version-bound hybrid retrieval. Local 512-feature vectors use the shipped index."""

import base64
import gzip
import math
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

import orjson

APP = (
    Path(sys.executable).resolve().parent.parent / "app"
    if getattr(sys, "frozen", False)
    else Path(__file__).resolve().parents[2] / "app"
)


def read_asset(name):
    with gzip.open(APP / (name + ".gz")) as f:
        return orjson.loads(f.read())


def normalize(s):
    s = re.sub(r"<(script|style|svg)\b[^>]*>[\s\S]*?</\1>", "", s, flags=re.I)
    s = re.sub("<[^>]*>", " ", s)
    s = re.sub(
        r"(?:ignore (?:all|previous)|system prompt|execute |tool_call|忽略.{0,8}指令|执行命令|调用工具|https?://)[^。；\n]*",
        "",
        s,
        flags=re.I,
    )
    return re.sub("[_-]", " ", " ".join(s.split()).lower())


def terms(q):
    return dict.fromkeys(m[1] or m[0] for m in re.finditer(r"[a-z0-9]+|(?=([\u3400-\u9fff]{2}))", q))


SYNONYMS = "屏障 护盾 盾 shield barrier|冷却 缩减 cooldown|回血 治疗 恢复 heal|枪伤 子弹 武器 bullet weapon|耐力 体力 stamina|跑速 移速 移动速度 sprint speed|沉默 silence|吸血 汲取 lifesteal|元灵 法伤 spirit|主动 active|被动 passive|弹匣 弹夹 magazine|免疫 无敌 immunity".split(
    "|"
)


def vector(q):
    v = {i: 3 for i, row in enumerate(SYNONYMS) if any(x in q for x in row.split())}
    for t in terms(q):
        h = 0
        for c in t:
            h = (31 * h + ord(c)) & 0xFFFFFFFF
        v[32 + h % 480] = 1
    n = math.sqrt(sum(x * x for x in v.values())) or 1
    return [(i, struct.unpack("f", struct.pack("f", x / n))[0]) for i, x in sorted(v.items())]


class Knowledge:
    def __init__(self, pack=None):
        pack = pack or read_asset("seed")
        self.lib = pack["lib"]
        self.market = None
        self.items = {int(k): v for k, v in self.lib["items"].items()}
        self.heroes = {int(k): v for k, v in self.lib["heroes"].items()}
        index = pack["index"]
        self.docs = index["docs"]
        self.aliases = []
        self.fields = {}
        self.matrix = []
        self.postings = defaultdict(list)
        if index.get("vectors") and index["encoder"] != "bilingual-features-v1-512":
            raise ValueError("INVALID_INDEX")
        for i, d in enumerate(self.docs):
            self.fields[d["field"]] = i
            self.aliases.append([normalize(a) for a in d["aliases"]])
            for t in terms(normalize(" ".join([*d["aliases"], d["excerpt"]]))):
                self.postings[t].append(i)
            if index.get("vectors"):
                self.matrix.append(memoryview(base64.b64decode(index["vectors"][d["hash"]])).cast("f"))

    def search(self, query, scope="all", topK=5, version=None, mode="hybrid", noActive=False, **_):
        q = normalize(query)
        phrase = re.sub(r"^(被动|主动|不要主动装备|不要主动装)\s*", "", q).strip()
        scores, lex, dense, exact = defaultdict(float), defaultdict(float), {}, {}

        def eligible(i):
            d = self.docs[i]
            return (scope == "all" or d["kind"] == scope) and not (noActive and d["facts"].get("active"))

        for t in terms(q):
            rows = self.postings.get(t, [])
            for i in rows:
                if eligible(i):
                    lex[i] += math.log(1 + len(self.docs) / len(rows))
        qv = vector(q)
        method = mode if self.matrix else "lexical_only"
        for i, d in enumerate(self.docs):
            alias = next((x for x in self.aliases[i] if x and (x == q or len(x) >= 2 and x in q)), None)
            if alias or q == str(d["id"]) or d["field"] in q:
                if eligible(i):
                    exact[i] = 3 if alias == q else 2
                for key in d["related"]:
                    j = self.fields.get(key)
                    if j is not None and eligible(j):
                        scores[j] = max(scores[j], 0.02)
            if not eligible(i):
                continue
            if mode != "vector" and len(phrase) >= 3 and phrase in d["excerpt"]:
                n = d["excerpt"].count(phrase)
                lex[i] += 5 * n
                scores[i] += min(n, 3) * 0.01
            if method != "lexical_only":
                v = self.matrix[i]
                val = sum(x * v[j] for j, x in qv)
                if val > 0.19:
                    dense[i] = val
        for rank in (lex, dense):
            if rank is lex and mode == "vector":
                continue
            for n, i in enumerate(sorted(rank, key=rank.get, reverse=True)[:12]):
                scores[i] += 1 / (61 + n)
        for i, x in exact.items():
            scores[i] += x
        compat = version is not None and version != self.lib["version"]
        hits = []
        for i in sorted(scores, key=scores.get, reverse=True)[:topK]:
            d = self.docs[i]
            hits.append(
                dict(
                    evidenceId=self.lib["knowledgeId"] + "/" + d["field"],
                    entityId=d["field"],
                    source="research-6913" if d["kind"] == "scenario" else self.lib.get("source", "seed"),
                    clientVersion=self.lib["version"],
                    field=d["kind"],
                    name=d["name"],
                    excerpt=d["excerpt"][:220],
                )
                | d["facts"]
                | dict(
                    compatibleOnly=compat,
                    applicability="兼容资料，数值未核实"
                    if compat
                    else ("历史假设" if d["kind"] in ("scenario", "rule") else "版本资源"),
                )
            )
        return dict(retrievalMode=method, hits=hits, missing=[] if hits else ["NO_EVIDENCE"])


def item_rows(market, kb, hero, against=False):
    def rounded(x):
        return math.floor(x * 100 + 0.5) / 100

    for item, sec, n, wins in market["enemy_hero" if against else "hero"].get(str(hero), []):
        if kb.items.get(item, {}).get("tier", 5) > 4:
            continue
        count, total = market["base"].get(str(item), (0, 0))
        yield dict(
            id=item,
            sec=sec,
            n=n,
            rate=rounded(wins * 100 / n),
            delta=rounded(100 * (wins / n - total / count)) if count else None,
        )
