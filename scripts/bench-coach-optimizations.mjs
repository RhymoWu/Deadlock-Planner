import {historyFolder} from '../app/agent/profile-path.mjs';
// Node 24. In-process replay of recorded choices, no model or tracing client.
// Only aggregate coverage, request sizes, and pre-existing billing data leave memory.
import '../offline.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { setImmediate } from 'node:timers/promises';
import { Session, defaults } from '../app/session.mjs';
import { commitValidated } from '../app/agent/commit.mjs';
import { readSeed, unpack } from '../app/knowledge/store.mjs';
import { loadBuilds, hashes } from './live-builds.mjs';
import { rebuildHistory } from './rebuild-history.mjs';
import { prepareRecord } from './replay-auto-history.mjs';
import { records } from './historical-calls.mjs';

const fail = code => { throw Error(code); };
const errors = new Set([
  'WRONG_UPGRADE','WRONG_EFFECT','STIFF_REASON','WRONG_SKILL_REASON','NAME_COUNTER','ALTERNATIVE_REASON',
  'ONE_SENTENCE','FALSE_INVESTMENT','NEED_IMBUE_TARGET','NEED_DAMAGE_OPTION','INVALID_ARGS','NO_STATE',
  'INVALID_EVIDENCE','INVALID_VALIDATION','INVALID_COMPARISONS','INVALID_WEIGHTS','TIMEOUT','STALE_STATE',
  'MISSING_TOOL_PAYLOAD','INCOMPLETE_ROUND','INCOMPLETE_RECEIPTS','UNVERIFIED_SUBMIT','REDACTED_ARGS',
  'NO_RECORDED_RESPONSE','DIVERGED_TOOL','EXTRA_MODEL_ROUND','NO_PUBLICATION','INCOMPLETE_REPLAY',
  'LOCKED_FIELD_CHANGED','MISSING_REPAIR_FIELD','INVALID_REPAIR_TARGET',
  'BUDGET_EXHAUSTED','LOOP_DETECTED','INVALID_RESPONSE','INVALID_SKILL','INVALID_HISTORY_CALL',
  'INVALID_HISTORY_LENGTH','OTHER_SCHEMA','NOT_PUBLISHED','INVALID_BATCH','INVALID_CALL',
  'INVALID_RANKING','DUPLICATE_COVERAGE','UNKNOWN_DAMAGE_SOURCE','WRONG_CATEGORY','TOO_MUCH_UTILITY',
  'PROTECT_CORE','DUPLICATE_FIRST','FORBIDDEN_ACTIVE','ILLEGAL_PURCHASE','EXPLAIN_COUNTER',
  'USE_ITEM_KEYS','UNVERIFIED_NUMBER','NO_STATISTICS','MISSING_ITEM_EVIDENCE',
]);
const code = value => errors.has(value) ? value : 'OTHER_ERROR';
const readTools = new Set(['search_item_knowledge','get_item_statistics']);
const count = (rows, fn) => rows.filter(fn).length;
const histogram = values => Object.fromEntries([...Map.groupBy(values, x => x)].map(([k, a]) => [k, a.length]));
const sum = values => values.reduce((a, b) => a + b, 0);
function distribution(values) {
  if (!values.length) return { n: 0, total: 0 };
  const sorted = values.toSorted((a, b) => a - b);
  const rank = q => sorted[Math.ceil(q * sorted.length) - 1];
  return { n: values.length, total: sum(values), p50: rank(.5), p95: rank(.95) };
}
function content(decision) {
  const { source, runId, sessionEpoch, stateRevision, generatedAt, gameSec, knowledgeId, expiresAt,
    referenceVersion, ...body } = decision;
  return body;
}

// A one-field correction may reuse the historical value only when every
// non-target field was identical. No coercion, defaulting or choice inference.
export function repairProjection(previous, answer, field) {
  if (!['reason','skillSlot','imbueSlot'].includes(field)) fail('INVALID_REPAIR_TARGET');
  if (!Object.hasOwn(answer, field)) fail('MISSING_REPAIR_FIELD');
  const { [field]: value, ...rest } = answer;
  const projected = Object.keys(rest).length > 0;
  if (projected) {
    if (!previous) fail('LOCKED_FIELD_CHANGED');
    const { [field]: ignored, ...locked } = previous;
    if (!same(locked, rest)) fail('LOCKED_FIELD_CHANGED');
  }
  return { value, projected };
}

export async function runOne(build, { frame, ctx: saved, slot, replies }, capture = false) {
  const { pack, Session, defaults, execute, commitValidated } = build;
  const session = new Session(pack.lib, [], { settings: { ...defaults(), auto: true, agentConsent: true }, profiles: {} });
  const ctx = structuredClone(saved);
  session.slot = slot;
  session.noActive = ctx.noActive;
  session.trends = { data: pack.market };
  session.ingestObservation({ ...structuredClone(frame), at: Date.now() });
  session.epoch = ctx.sessionEpoch;
  session.revision = ctx.stateRevision;
  ctx.receivedAt = session.snapshot.at;
  ctx.expiresAt = ctx.receivedAt + 20000;
  const requests = [], retrieved = new Map(), projections = [];
  const replayed = capture ? [] : undefined;
  let proof, lastError, previous, submissions = 0, published = 0, followup = 'initial';
  function emit(event, data) {
    if (event === 'plan.validated') proof = data;
    if (event === 'plan.submitted') submissions++;
    if (event === 'decision.published') published++;
    if (event === 'tool.failed') {
      lastError = code(data.code);
      followup = 'afterError';
    }
    if (event === 'tool.completed' && readTools.has(data.tool)) {
      followup = 'afterLookup';
      for (const hit of data.result.data.hits) retrieved.set(hit.evidenceId, hit);
    }
  }
  async function gateway({ messages, tools, round }) {
    const response = replies[round - 1];
    if (round !== requests.length + 1) fail('EXTRA_MODEL_ROUND');
    const offered = tools.map(t => t.function.name);
    const submit = offered.length === 1 && offered[0] === 'submit_recommendation';
    const row = { phase: submit ? 'pureSubmit' : followup,
      bytes: Buffer.byteLength(JSON.stringify({ messages, tools })), replayed: false };
    requests.push(row);
    if (!response) fail('EXTRA_MODEL_ROUND');
    if (round < replies.length) {
      if (response.tool_calls.some(c => !offered.includes(c.function.name))) fail('DIVERGED_TOOL');
      const copy = structuredClone(response);
      const spec = tools.find(t => t.function.name === 'validate_plan');
      const fields = Object.keys(spec?.function.parameters.properties ?? {});
      for (const call of copy.tool_calls) {
        if (call.function.name !== 'validate_plan') continue;
        const args = JSON.parse(call.function.arguments);
        if (fields.length === 1) {
          const field = fields[0];
          if (['reason','skillSlot','imbueSlot'].includes(field)) row.repairTarget = field;
          const { value, projected } = repairProjection(previous, args, field);
          if (projected) {
            call.function.arguments = JSON.stringify({ [field]: value });
            projections.push(field);
          }
          previous = { ...previous, [field]: value };
        } else previous = args;
      }
      row.replayed = true;
      // Only the offline desktop transport needs the exact projected answer.
      // Never retain the old validation reference or the submission message.
      if (capture) replayed.push(structuredClone(copy));
      return copy;
    }
    // prepareRecord already checked the original proof, receipt, final call and
    // publication digest. Never answer a new repair prompt with a saved submit.
    if (!submit || !proof?.validationRef || !proof.digest) fail(lastError ?? 'NO_RECORDED_RESPONSE');
    const { validationRef, digest } = proof;
    const input = JSON.parse(messages[1].content);
    if (input.validationRef !== validationRef || input.digest !== digest) fail('UNVERIFIED_SUBMIT');
    const copy = structuredClone(response);
    copy.tool_calls[0].function.arguments = JSON.stringify({ validationRef, digest });
    row.replayed = true;
    return copy;
  }
  try {
    const result = await execute({ ctx, pack, gateway, emit, updates: () => fail('DIVERGED_TOOL'),
      signal: new AbortController().signal });
    if (result.status !== 'validated' || !proof) fail('NO_PUBLICATION');
    if (requests.length < replies.length - 1) fail('INCOMPLETE_REPLAY');
    commitValidated({ session, ctx, result, validated: proof, retrieved, emit });
    if (published !== 1 || session.decisions[result.decision.kind]?.runId !== ctx.runId) fail('NO_PUBLICATION');
    return { status: 'published', decision: result.decision, requests, projections, submissions, replayed };
  } catch (e) {
    return { status: code(e.message), lastError, requests, projections, submissions };
  }
}

export function summarizeRequests(rows, engine) {
  const requests = rows.flatMap(row => row[engine].requests);
  const byPhase = phase => distribution(requests.filter(r => r.phase === phase).map(r => r.bytes));
  return {
    tasks: rows.length, attempts: requests.length, recordedReplies: count(requests, r => r.replayed),
    noRecordedReply: count(requests, r => !r.replayed),
    roundsPerTask: distribution(rows.map(row => row[engine].requests.length)),
    bytes: distribution(requests.map(r => r.bytes)),
    initial: byPhase('initial'), afterLookup: byPhase('afterLookup'),
    afterError: byPhase('afterError'), pureSubmit: byPhase('pureSubmit'),
  };
}

export function historicalSubmit(rows) {
  // These fields belong exclusively to the old, completed, model-backed calls.
  const settled = rows.map(r => r.submit).filter(r => r?.pending === false &&
    Number.isSafeInteger(r.used) && r.used > 0 && Number.isFinite(r.durationMs) && r.durationMs >= 0);
  return { confirmed: settled.length, missing: rows.length - settled.length,
    ms: distribution(settled.map(r => r.durationMs)), tokens: distribution(settled.map(r => r.used)) };
}

export function summarizeReplays(rows) {
  const old = rows.filter(r => r.release.status === 'published');
  const kept = old.filter(r => r.source.status === 'published');
  const omitted = old.filter(r => r.source.status !== 'published');
  const rest = rows.filter(r => r.release.status !== 'published');
  const newlyPublished = rest.filter(r => r.source.status === 'published');
  const incompatible = rows.map(r => r.source).filter(r =>
    ['MISSING_REPAIR_FIELD','LOCKED_FIELD_CHANGED','INVALID_REPAIR_TARGET'].includes(r.status));
  const equal = project => count(kept, row => same(project(row.release.decision), project(row.source.decision)));
  const sameOutput = equal(d => d);
  return {
    baseline: { published: old.length, equalToHistory: count(old, row => same(row.release.decision, row.original)),
      notPublished: histogram(rest.map(row => row.release.status)) },
    retained: {
      published: kept.length, blocked: histogram(omitted.map(r => r.source.status)),
      identical: sameOutput, identicalFraction: kept.length ? sameOutput / kept.length : null,
      identicalOfBaseline: old.length ? sameOutput / old.length : null,
      sameItemsAndImbues: equal(d => d.routes?.map(r => [r.steps,r.imbueTarget])),
      sameWeights: equal(d => d.weights), sameSkill: equal(d => {
        const skill = d.kind === 'skill' ? d : d.skill;
        return skill && [skill.slot,skill.targetLevel,skill.action];
      }),
      sameReason: equal(d => d.reason),
      localSubmission: count(kept, r => r.source.submissions === 1 && !r.source.requests.some(q => q.phase === 'pureSubmit')),
      projectedCorrections: histogram(kept.flatMap(r => r.source.projections)),
    },
    otherSourceOutcomes: histogram(rest.map(row => row.source.status)),
    newlyPublishedMatchingHistory: count(newlyPublished, r => same(r.original, r.source.decision)),
    newlyPublishedLocalSubmission: count(newlyPublished, r => r.source.submissions === 1 &&
      !r.source.requests.some(q => q.phase === 'pureSubmit')),
    incompatibleCorrections: histogram(incompatible.map(r =>
      [r.status, r.lastError ?? 'UNKNOWN', r.requests.at(-1)?.repairTarget ?? 'UNKNOWN'].join('/'))),
    allProjectedCorrections: histogram(rows.flatMap(r => r.source.projections)),
    pairedRequestBytes: { release: summarizeRequests(kept, 'release'), source: summarizeRequests(kept, 'source') },
    newlyBlocked: { release: summarizeRequests(omitted, 'release'), source: summarizeRequests(omitted, 'source') },
    historicalPureSubmit: { baseline: historicalSubmit(old), paired: historicalSubmit(kept) },
  };
}

async function main() {
  process.env.PLANNER_MATCH_DIR = join(process.env.APPDATA, historyFolder, 'matches');
  const { runAutoGraph } = await import('../app/agent/auto-graph.mjs');
  const { graph: release } = await loadBuilds();
  const pack = readSeed();
  pack.market = unpack(readFileSync(new URL('../app/trends.gz', import.meta.url)));
  if (release.pack.lib.knowledgeId !== pack.lib.knowledgeId || !same(release.pack.market, pack.market)) fail('CATALOG_MISMATCH');
  const source = { pack, Session, defaults, execute: runAutoGraph, commitValidated };
  const published = records().filter(r => r.start.promptVersion === 6 && r.start.schemaVersion === 6 &&
    r.end?.code === 'published' && r.decision).length;
  const restored = rebuildHistory(), excluded = [], rows = [];
  for (const sample of restored) {
    const { record, ctx } = sample;
    if (ctx.runId !== record.runId || ctx.inputDigest !== record.start.inputDigest || !ctx.coach ||
        ctx.knowledgeId !== pack.lib.knowledgeId) { excluded.push('INPUT_MISMATCH'); continue; }
    let replies;
    try { replies = prepareRecord(record); } catch (error) { excluded.push(code(error.message)); continue; }
    const entry = { ...sample, replies };
    const row = { submit: record.rounds.at(-1).completed, original: content(record.decision) };
    for (const [name, build] of rows.length % 2 ? [['source',source],['release',release]] :
      [['release',release],['source',source]]) row[name] = await runOne(build, entry);
    rows.push(row);
    if (rows.length % 8 === 0) await setImmediate();
  }
  if (!rows.length) fail('NO_REPLAYABLE_HISTORY');
  console.log(JSON.stringify({
    scope: 'Offline fixed historical choices. UTF-8 JSON bytes of {messages,tools}; no new API calls. Historical submit usage and durations are observed values, not online savings.',
    referenceGraphSha256: hashes.graph, input: { published, exact: restored.length,
      unmatched: published - restored.length, excluded: histogram(excluded), replayable: rows.length },
    ...summarizeReplays(rows),
  }, null, 2));
}

if (import.meta.main) main().catch(e => {
  console.error(['CATALOG_MISMATCH','BUILD_HASH_MISMATCH','NO_REPLAYABLE_HISTORY'].includes(e.message)
    ? e.message : 'OFFLINE_BENCH_FAILED');
  process.exitCode = 1;
});
