import {historyFolder} from '../app/agent/profile-path.mjs';
// Offline only. All historical identifiers, messages, tool payloads and model
// wording stay in process. Stdout is restricted to aggregate counters and times.
import '../offline.mjs';
import { isDeepStrictEqual as same, parseArgs } from 'node:util';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { digest } from '../app/knowledge/retrieve.mjs';
import { records } from './historical-calls.mjs';
import { rebuildHistory } from './rebuild-history.mjs';
import { loadBuilds } from './live-builds.mjs';
import { quality, compareQuality } from './live-quality.mjs';

const requireThat = (condition, code) => { if (!condition) throw Error(code); };
const allowed = new Set(['search_item_knowledge','get_item_statistics','validate_plan','submit_recommendation']);
const eligible = r => r.start.promptVersion === 6 && r.start.schemaVersion === 6 &&
  r.start.source === 'auto' && r.start.task === 'recommend' && r.start.provider === 'deepseek';
function content(decision) {
  const { source, runId, sessionEpoch, stateRevision, generatedAt, gameSec, knowledgeId, expiresAt,
    referenceVersion, ...body } = decision;
  return body;
}

// A plan ID from another execution is never valid. Before permitting a fresh
// capability, check the complete old validate -> receipt -> submit -> publish chain.
export function prepareRecord(record) {
  const { start, runId, rounds, publication, decision, validations } = record;
  requireThat(eligible(record), 'OTHER_SCHEMA');
  requireThat(record.end?.code === 'published' && decision && publication, 'NOT_PUBLISHED');
  requireThat(rounds.length >= 2 && rounds.length <= 8, 'INVALID_HISTORY_LENGTH');
  const ids = new Set();
  const replies = rounds.map((q, i) => {
    requireThat(q.round === i + 1 && q.requested && q.completed && !q.failed, 'INCOMPLETE_ROUND');
    requireThat(q.tools.length, 'MISSING_TOOL_PAYLOAD');
    requireThat(q.receipts.length === q.tools.length, 'INCOMPLETE_RECEIPTS');
    const tool_calls = q.tools.map((tool, j) => {
      const receipt = q.receipts[j];
      requireThat(tool.runId === runId && tool.round === q.round && allowed.has(tool.tool) &&
        typeof tool.callId === 'string' && !ids.has(tool.callId), 'INVALID_HISTORY_CALL');
      ids.add(tool.callId);
      requireThat(receipt.runId === runId && receipt.callId === tool.callId && receipt.tool === tool.tool &&
        ['tool.completed','tool.failed'].includes(receipt.event) && receipt.traceSeq > tool.traceSeq,
        'INCOMPLETE_RECEIPTS');
      requireThat(tool.args && typeof tool.args === 'object' && !Array.isArray(tool.args) &&
        !JSON.stringify(tool.args).includes('[已隐藏]'), 'REDACTED_ARGS');
      requireThat((tool.tool === 'submit_recommendation') === (i === rounds.length - 1), 'UNVERIFIED_SUBMIT');
      // Replay weights as logged. They cannot be inverted to recover comparisons.
      return { id: tool.callId, type: 'function',
        function: { name: tool.tool, arguments: JSON.stringify(tool.args) } };
    });
    return { tool_calls };
  });
  const previous = rounds.at(-2), last = rounds.at(-1);
  const old = validations[0], proof = previous.receipts[0].result?.data, submit = last.tools[0];
  requireThat(validations.length === 1 && old?.runId === runId && old.validationRef && old.digest &&
    previous.tools.length === 1 && previous.tools[0].tool === 'validate_plan' &&
    previous.tools[0].traceSeq < old.traceSeq && old.traceSeq < previous.receipts[0].traceSeq &&
    proof?.valid === true && proof.validationRef === old.validationRef && proof.digest === old.digest &&
    last.tools.length === 1 && submit.traceSeq > previous.receipts[0].traceSeq &&
    same(submit.args, { validationRef: old.validationRef, digest: old.digest }) &&
    last.receipts[0].result?.status === 'validated' && last.receipts[0].traceSeq < publication.traceSeq &&
    decision.runId === runId && publication.digest === old.digest &&
    digest([runId, start.inputDigest, start.stateRevision, start.knowledgeId, content(decision)]) === old.digest,
    'UNVERIFIED_SUBMIT');
  return replies;
}

function transcript(messages, tools, validationRef) {
  // Canonicalize only the fresh nonce in the two-field submission prompt.
  // Any differing digest, text, ordering, schema or earlier tool result stays visible.
  let normalized = messages;
  if (validationRef && messages.length === 2) {
    const input = JSON.parse(messages[1].content);
    if (input.validationRef === validationRef) {
      input.validationRef = '<nonce>';
      normalized = [messages[0], { ...messages[1], content: JSON.stringify(input) }];
    }
  }
  return JSON.stringify({ messages: normalized, tools });
}

const known = new Set(['INVALID_VALIDATION','INVALID_EVIDENCE','INVALID_ARGS','INVALID_RANKING',
  'STIFF_REASON','ALTERNATIVE_REASON','NO_STATISTICS','FALSE_INVESTMENT','NAME_COUNTER','NEED_DAMAGE_OPTION',
  'NEED_IMBUE_TARGET','ONE_SENTENCE','WRONG_EFFECT','WRONG_SKILL_REASON','WRONG_UPGRADE','DUPLICATE_COVERAGE',
  'UNKNOWN_DAMAGE_SOURCE','WRONG_CATEGORY','INVALID_WEIGHTS','TOO_MUCH_UTILITY','PROTECT_CORE',
  'INVALID_WEIGHTS','INVALID_COMPARISONS','INVALID_SKILL','INVALID_RESPONSE','STALE_STATE',
  'TIMEOUT','EXTRA_REQUEST','MISSING_NEW_VALIDATION','NO_PUBLICATION','ROUND_DIVERGENCE',
  'BUDGET_EXHAUSTED','LOOP_DETECTED','INVALID_CALL','INVALID_HISTORY_CONTEXT','INVALID_BATCH',
  'DUPLICATE_FIRST','MISSING_ITEM_EVIDENCE','FORBIDDEN_ACTIVE','ILLEGAL_PURCHASE']);
export async function replay(build, sample, capture) {
  const { pack, Session, defaults, execute, commitValidated } = build;
  const { ctx: old, frame, slot, replies } = sample;
  const session = new Session(pack.lib, [], { settings: { ...defaults(), agentConsent: true, auto: true }, profiles: {} });
  session.slot = slot;
  session.trends = { data: pack.market };
  session.noActive = old.noActive;
  session.ingestObservation({ ...structuredClone(frame), at: Date.now() });
  session.epoch = old.sessionEpoch;
  session.revision = old.stateRevision;
  const ctx = structuredClone(old);
  ctx.receivedAt = session.snapshot.at;
  ctx.expiresAt = ctx.receivedAt + 20000;
  const retrieved = new Map(), requests = [], receipts = [];
  let validated, calls = 0, published = 0, rebound = 0, terminal, status, graphSteps;
  function emit(event, data) {
    if (event === 'plan.validated') validated = data;
    if (event === 'decision.published') published++;
    if (event === 'graph.completed') graphSteps = data.nodes?.length;
    if (['tool.completed','tool.failed','tool.deferred'].includes(event)) {
      receipts.push([data.round, data.tool, event, data.code ?? null]);
      if (event === 'tool.completed' && ['search_item_knowledge','get_item_statistics'].includes(data.tool))
        for (const hit of data.result.data.hits) retrieved.set(hit.evidenceId, hit);
    }
  }
  async function gateway({ messages, tools, round }) {
    calls++;
    if (capture) requests.push(transcript(messages, tools, validated?.validationRef));
    requireThat(round === calls, 'ROUND_DIVERGENCE');
    const reply = replies[round - 1];
    requireThat(reply, 'EXTRA_REQUEST');
    if (round < replies.length) return reply;
    // This is the sole mutation of the historical response sequence.
    const input = JSON.parse(messages[1].content);
    requireThat(validated?.validationRef && validated.digest && input.validationRef === validated.validationRef &&
      input.digest === validated.digest && tools.length === 1 && tools[0].function.name === 'submit_recommendation',
      'MISSING_NEW_VALIDATION');
    rebound++;
    const { validationRef, digest } = validated;
    const call = reply.tool_calls[0];
    return { tool_calls: [{ ...call, function: { ...call.function, arguments: JSON.stringify({ validationRef, digest }) } }] };
  }
  const args = { pack, ctx, emit, gateway, signal: new AbortController().signal, updates: () => { throw Error(); } };
  const start = performance.now();
  let runnerDone;
  try {
    const result = await execute(args);
    runnerDone = performance.now();
    requireThat(result.status === 'validated' && calls === replies.length, 'ROUND_DIVERGENCE');
    commitValidated({ session, ctx, result, validated, retrieved, emit });
    terminal = session.decisions[result.decision.kind];
    requireThat(published === 1 && terminal?.runId === ctx.runId, 'NO_PUBLICATION');
    status = 'published';
  } catch (error) { status = known.has(error.message) ? error.message : 'OTHER_ERROR'; }
  const ended = performance.now();
  return { status, calls, requests, receipts, rebound, graphSteps,
    runMs: (runnerDone ?? ended) - start, commitMs: ended - start,
    decision: terminal && content(terminal),
    quality: capture ? quality({ lib: pack.lib, ctx, decision: terminal }) : undefined };
}

const number = n => Math.round(n * 1000) / 1000;
function distribution(values) {
  if (!values.length) return { n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const rank = q => number(sorted[Math.ceil(q * sorted.length) - 1]);
  return { n: values.length, p50: rank(.5), p95: rank(.95),
    mean: number(values.reduce((sum, x) => sum + x, 0) / values.length) };
}
const count = (rows, predicate) => rows.filter(predicate).length;
const sum = (rows, value) => rows.reduce((n, r) => n + value(r), 0);
function counts(values) {
  return Object.fromEntries([...Map.groupBy(values, x => x)].map(([key, list]) => [key, list.length]));
}
function qualityTotals(rows) {
  const totals = {};
  for (const key of ['legal','actionable','contextCue','mechanismCue','focusNamed']) {
    totals[key] = { hit: count(rows, r => r[key] === true), n: count(rows, r => typeof r[key] === 'boolean') };
  }
  return totals;
}
const engines = ['legacy', 'graph'];
async function pairs(builds, row, iteration, capture) {
  const out = {};
  for (const key of iteration % 2 ? ['graph','legacy'] : engines) out[key] = await replay(builds[key], row, capture);
  return out;
}

function compareToOld(pairs, key) {
  const successes = pairs.filter(p => p[key].status === 'published');
  const equal = fn => count(successes, p => same(fn(p.original), fn(p[key].decision)));
  return {
    outcomes: counts(pairs.map(p => p[key].status)), modelCalls: sum(pairs, p => p[key].calls),
    lastToolErrorBeforeStoppedSubmit: counts(pairs.filter(p => p[key].status === 'MISSING_NEW_VALIDATION')
      .map(p => p[key].receipts.at(-1)?.[3]).map(c => known.has(c) ? c : 'UNKNOWN')),
    reboundSubmits: sum(pairs, p => p[key].rebound),
    equalToHistory: {
      n: successes.length, modelRounds: count(successes, p => p[key].calls === p.historicalCalls),
      toolSequence: count(successes, p => same(p[key].receipts, p.historicalTools)),
      itemOrderAndImbues: equal(d => d.routes?.map(r => [r.steps, r.imbueTarget])),
      skill: equal(d => d.skill && [d.skill.slot, d.skill.targetLevel, d.skill.action]),
      reason: equal(d => d.reason), weights: equal(d => d.weights), completeDecision: equal(d => d),
    },
    quality: qualityTotals(successes.map(p => p[key].quality)),
  };
}

export async function replayHistory({ repeat = 3, warmup = 4 }) {
  requireThat(Number.isInteger(repeat) && repeat > 0 && repeat <= 30 &&
    Number.isInteger(warmup) && warmup >= 0 && warmup <= 100, 'INVALID_OPTIONS');
  const builds = await loadBuilds();
  const all = records().filter(eligible);
  const published = all.filter(r => r.end?.code === 'published' && r.decision);
  const restored = rebuildHistory();
  const dropped = [], rows = [];
  const matched = new Set(restored.map(r => r.record.runId));
  for (const r of published) if (!matched.has(r.runId)) dropped.push('INPUT_NOT_REBUILT');
  for (const entry of restored) {
    try {
      const { ctx, record, frame, slot } = entry;
      requireThat(ctx.runId === record.runId && ctx.inputDigest === record.start.inputDigest &&
        ctx.me.slot === slot && frame.selfSlot === slot && ctx.gameSec === frame.sec &&
        ctx.knowledgeId === builds.legacy.pack.lib.knowledgeId && ctx.coach, 'INVALID_HISTORY_CONTEXT');
      rows.push({ ...entry, replies: prepareRecord(record) });
    } catch (error) {
      dropped.push(/^[A-Z_]+$/.test(error.message) && error.message.length < 50 ? error.message : 'INVALID_HISTORY_ROW');
    }
  }
  requireThat(rows.length, 'NO_REPLAYABLE_HISTORY');
  const checks = [], timings = [];
  for (let i = 0; i < warmup; i++) await pairs(builds, rows[i % rows.length], i, false);
  for (let i = 0; i < rows.length; i++) {
    const { record } = rows[i];
    const { legacy, graph } = await pairs(builds, rows[i], i, true);
    const requests = legacy.requests.map((body, j) => body === graph.requests[j]);
    checks.push({
      legacy, graph, requests, historicalCalls: record.rounds.length, original: content(record.decision),
      historyTokens: sum(record.rounds, r => r.completed.pending === false ? r.completed.used : 0),
      historicalTools: record.receipts.map(t => [t.round, t.tool, t.event, t.code ?? null]),
      paired: compareQuality(legacy.quality, graph.quality),
    });
    legacy.requests = graph.requests = undefined; // drop messages immediately
    if (i % 8 === 0) await setImmediate();
  }
  // Request body capture and quality review are excluded from both timing windows.
  for (let pass = 0; pass < repeat; pass++) {
    for (let i = 0; i < rows.length; i++) {
      const { legacy, graph } = await pairs(builds, rows[i], i + pass, false);
      timings.push({ legacy, graph,
        stable: same(legacy.decision, checks[i].legacy.decision) && same(graph.decision, checks[i].graph.decision) &&
          legacy.status === checks[i].legacy.status && graph.status === checks[i].graph.status });
      if (i % 8 === 0) await setImmediate();
    }
  }
  const timed = timings.filter(p => p.legacy.status === 'published' && p.graph.status === 'published');
  const measured = key => ({ runMs: distribution(timed.map(p => p[key].runMs)),
    throughCommitMs: distribution(timed.map(p => p[key].commitMs)) });
  const paired = checks.filter(p => p.legacy.status === 'published' && p.graph.status === 'published');
  const paid = rows.flatMap(r => r.record.rounds).filter(q => q.completed.pending === false &&
    Number.isSafeInteger(q.completed.used) && q.completed.used > 0);
  return {
    scope: 'Offline replay of historical DeepSeek automatic publications (prompt/schema 6/6). No new model requests or token usage.',
    input: { runs: all.length, published: published.length, exact: restored.length, eligible: rows.length,
      excluded: counts(dropped), withLoggedWeights: count(rows, r => r.record.tools.some(t => t.args.weights)),
      historicalModelCalls: sum(rows, r => r.record.rounds.length), historicallyBilledCalls: paid.length,
      historicallyBilledTokens: sum(paid, q => q.completed.used) },
    historicalOnPairedPublications: {
      n: paired.length, calls: sum(paired, p => p.historicalCalls),
      tokens: sum(paired, p => p.historyTokens),
    },
    legacy: compareToOld(checks, 'legacy'), graph: compareToOld(checks, 'graph'),
    parity: {
      pairedPublications: paired.length,
      graphCompletionEvents: count(checks, p => p.graph.graphSteps > 0),
      requestBodiesCompared: sum(checks, p => Math.max(p.legacy.calls, p.graph.calls)),
      equalRequestBodiesExceptNonce: sum(checks, p => count(p.requests, Boolean)),
      allRequestsEqualExceptNonce: count(checks, p => p.legacy.calls === p.graph.calls && p.requests.every(Boolean)),
      sameModelCalls: count(checks, p => p.legacy.calls === p.graph.calls),
      sameToolSequence: count(checks, p => same(p.legacy.receipts, p.graph.receipts)),
      sameDecision: count(paired, p => same(p.legacy.decision, p.graph.decision)),
      sameQuality: count(paired, p => same(p.legacy.quality, p.graph.quality)),
      legalItemPairs: count(paired, p => p.paired.paired),
      sameFirst: count(paired, p => p.paired.sameFirst === true),
      comparableSkills: count(paired, p => p.paired.sameSkill !== null),
      sameSkill: count(paired, p => p.paired.sameSkill === true),
    },
    timing: {
      scope: 'In-process with fixed tool calls. No network, setup, worker startup, SQLite, IPC, HUD, transcript capture or quality scoring. Nearest rank.',
      warmupPairs: warmup, untimedChecks: rows.length, passes: repeat, attemptedPairs: timings.length,
      pairedPublications: timed.length, stable: count(timings, p => p.stable),
      legacy: measured('legacy'), graph: measured('graph'),
      graphMinusLegacyThroughCommitMs: distribution(timed.map(p => p.graph.commitMs - p.legacy.commitMs)),
    },
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      repeat: { type: 'string', default: '3' }, warmup: { type: 'string', default: '4' },
    } });
    process.env.PLANNER_MATCH_DIR = join(process.env.APPDATA, historyFolder, 'matches');
    const report = await replayHistory({ repeat: Number(values.repeat), warmup: Number(values.warmup) });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error('历史回放无法完成', ['BUILD_HASH_MISMATCH','NO_REPLAYABLE_HISTORY','INVALID_OPTIONS'].includes(error.message)
      ? error.message : 'REPLAY_FAILED');
    process.exitCode = 1;
  }
}
