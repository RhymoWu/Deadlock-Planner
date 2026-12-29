import { readFileSync } from 'node:fs';
import { createRetriever } from './app/knowledge/retrieve.mjs';
import { specs } from './app/agent/contracts.mjs';

export const codes = new Set([
  'passed', 'published', 'answered', 'abstained', 'waiting_user', 'validated', 'FAILED', 'SKIPPED',
  'STALE_STATE', 'DISABLED', 'CANCELLED', 'BUDGET_EXHAUSTED', 'TIMEOUT', 'HTTP_429', 'HTTP_401',
  'NETWORK', 'INVALID_RESPONSE', 'INVALID_CALL', 'INVALID_ARGS', 'INVALID_TOOL_RESULT',
  'INVALID_EVIDENCE', 'INVALID_VALIDATION', 'INVALID_BATCH', 'LOOP_DETECTED', 'NOT_ALLOWED',
  'FORBIDDEN_ACTIVE', 'INVALID_ANSWER', 'INVALID_MODE', 'MISSING_ITEM_EVIDENCE', 'VERSION_MISMATCH',
  'ILLEGAL_PURCHASE', 'UNKNOWN_INVENTORY', 'UNKNOWN_HERO', 'NO_STATE', 'INVALID_RANKING',
]);
export const safeCode = code => codes.has(code) ? code : 'FAILED';
export const nodeNames = new Set(['model', 'clarify', 'publish', ...specs.map(tool => tool.name)]);
export const graphSteps = new Set(['model', 'tools', 'prepareQuestion', 'wait', 'resume', 'validate', 'submit']);
const reads = new Set(specs.filter(t => t.effect === 'read').map(t => t.name));
const round = ms => Math.round(ms * 1000) / 1000;
const sorted = (_, value) => !value || typeof value !== 'object' || Array.isArray(value) ? value :
  Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));

// The paid gateway reserves tokens before sending. Its cumulative 'tokens' balance
// can include unsettled reservations and is unsuitable for cost comparisons.
export function delta(before, after) {
  const { calls, input, output, pending } = Object.fromEntries(
    ['calls', 'input', 'output', 'pending'].map(key => [key, after[key] - before[key]]));
  return { calls, input, output, pending, settled: input + output };
}

export function measure() {
  const start = performance.now(), startedAt = Date.now();
  const readKeys = new Set(), active = new Map(), nodes = [], transitions = [];
  let wait = 0, afterAnswer = false, repeatedReads = 0, validated = 0, published = 0;
  let rounds = 0, toolErrors = 0, tools = 0, modelStart = 0;
  const step = (name, at, code) => nodes.push({
    name, offsetMs: round(at - start), durationMs: round(performance.now() - at),
    ...(code ? { code: safeCode(code) } : {}),
  });
  function emit(event, p = {}) {
    if (event === 'graph.node' && graphSteps.has(p.node)) transitions.push(p.node);
    if (event === 'model.requested') { rounds++; modelStart = performance.now(); }
    if (event === 'model.completed' || event === 'model.failed') step('model', modelStart, p.code);
    if (event === 'tool.started') {
      tools++;
      let key;
      if (reads.has(p.tool)) {
        try {
          const args = JSON.parse(p.args);
          // A changed constraint can change scope=all retrieval, even for identical arguments.
          if (!(p.tool === 'search_item_knowledge' && args.scope === 'all'))
            key = JSON.stringify([p.tool, args], sorted);
        } catch { /* Invalid arguments cannot produce reusable evidence. */ }
      }
      active.set(p.callId, { key, at: performance.now() });
    }
    if (event === 'tool.completed' || event === 'tool.failed') {
      const entry = active.get(p.callId);
      active.delete(p.callId);
      if (event === 'tool.failed') toolErrors++;
      if (entry && nodeNames.has(p.tool)) step(p.tool, entry.at, p.code);
      if (entry?.key && event === 'tool.completed') {
        if (afterAnswer && readKeys.has(entry.key)) repeatedReads++;
        if (!afterAnswer) readKeys.add(entry.key);
      }
    }
    if (event === 'plan.validated') validated++;
    if (event === 'decision.published') { published++; step('publish', performance.now()); }
  }
  async function answer(fn) {
    const at = performance.now();
    try { const index = await fn(); afterAnswer = true; return index; }
    finally { wait += performance.now() - at; step('clarify', at); }
  }
  function finish() {
    const ms = performance.now() - start;
    return { startedAt, ms: round(ms), activeMs: round(ms - wait), waitMs: round(wait),
      validated, published, rounds, tools, toolErrors, repeatedReads, nodes, transitions };
  }
  return { emit, answer, finish };
}

const p95 = (xs, quantile = .95) => xs.length ? [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * quantile) - 1] : null;
export function retrieval(pack) {
  const rows = JSON.parse(readFileSync(new URL('./tests/agent/fixtures/retrieval.json', import.meta.url)));
  const search = createRetriever(pack.lib, pack.index);
  return ['lexical_only', 'vector', 'hybrid'].map(mode => {
    let n = 0, hit = 0, rr = 0, negative = 0, rejected = 0, versionErrors = 0;
    const latencies = [], misses = [];
    for (const [i, [query, scope, expected, options]] of rows.entries()) {
      const t = performance.now();
      const { hits } = search({ query, scope, topK: 5, mode, ...options });
      latencies.push(performance.now() - t);
      if (hits.some(h => h.clientVersion !== pack.lib.version ||
        h.compatibleOnly !== (options?.version != null && options.version !== pack.lib.version) ||
        options?.noActive && h.active)) versionErrors++;
      const rank = hits.findIndex(h => h.name === expected) + 1;
      if (expected) { n++; if (rank) { hit++; rr += 1 / rank; } }
      else { negative++; if (!hits.length) rejected++; }
      if (expected ? !rank : hits.length) misses.push(i + 1);
    }
    return { mode, n, hit, recall5: hit / n, mrr: rr / n, negative, rejected, versionErrors,
      misses, p50ms: round(p95(latencies, .5)), p95ms: round(p95(latencies)) };
  });
}

function summarize(rows) {
  const due = rows.filter(r => r.expect === 'publish');
  const successful = due.filter(r => r.published === 1 && r.status === 'published');
  const completed = due.filter(r => r.status !== 'SKIPPED');
  const paid = completed.filter(r => r.usage);
  const count = (key, value) => rows.filter(r => r[key] === value).length;
  const paidCount = key => paid.reduce((s, r) => s + r.usage[key], 0);
  const latency = sample => ({ n: sample.length, p95ms: p95(sample.map(r => r.ms)),
    p95ActiveMs: p95(sample.map(r => r.activeMs)) });
  return {
    tasks: rows.length, failedAssertions: count('pass', false), validated: rows.filter(r => r.validated > 0).length,
    expectedPublications: due.length, published: successful.length,
    publishRate: due.length ? successful.length / due.length : null,
    firstPass: successful.filter(r => !r.toolErrors).length,
    corrected: successful.filter(r => r.toolErrors > 0).length,
    rejectedPublished: rows.filter(r => r.expect === 'reject').reduce((s, r) => s + r.published, 0),
    duplicatePublishes: rows.filter(r => r.published > 1).length,
    repeatedReads: rows.reduce((s, r) => s + r.repeatedReads, 0),
    timeouts: count('status', 'TIMEOUT'), skipped: count('status', 'SKIPPED'),
    unfinished: due.filter(r => ['SKIPPED','TIMEOUT','BUDGET_EXHAUSTED','CANCELLED'].includes(r.status)).length,
    statuses: Object.fromEntries([...new Set(rows.map(r => r.status))].map(s => [s, count('status', s)])),
    latency: latency(completed), first: latency(completed.slice(0, 1)), warm: latency(completed.slice(1)),
    usage: paid.length ? { calls: paidCount('calls'), settled: paidCount('settled'),
      pending: paidCount('pending'), meanSettled: paidCount('settled') / paid.length } : null,
  };
}

export function summary(runs, index) {
  const paired = runs.filter(r => r.paired);
  const byEngine = Object.fromEntries(['legacy', 'graph'].map(engine =>
    [engine, summarize(paired.filter(r => r.engine === engine))]));
  const hybrid = index?.find(r => r.mode === 'hybrid');
  const { legacy, graph } = byEngine;
  const comparable = legacy.usage && graph.usage && !legacy.usage.pending && !graph.usage.pending &&
    !legacy.unfinished && !graph.unfinished && legacy.published === legacy.expectedPublications &&
    graph.published === graph.expectedPublications;
  return {
    tasks: runs.length, failedAssertions: runs.filter(r => r.pass === false).length,
    originalCases: runs.filter(r => r.suite === 'phase1' && r.engine === 'legacy').length,
    byEngine, unpaired: runs.filter(r => !r.paired).length,
    checks: {
      publication: legacy.expectedPublications ? graph.publishRate >= legacy.publishRate : null,
      invalidPublishes: !graph.rejectedPublished && !graph.duplicatePublishes,
      activeP95Within110Percent: comparable ? graph.latency.p95ActiveMs <= legacy.latency.p95ActiveMs * 1.1 : null,
      tokensWithin105Percent: comparable ? graph.usage.meanSettled <= legacy.usage.meanSettled * 1.05 : null,
    },
    retrieval: index, retrievalPassed: hybrid ? hybrid.recall5 >= .9 && !hybrid.versionErrors &&
      hybrid.rejected === hybrid.negative : null,
    byReplay: [...new Set(runs.map(r => r.replay).filter(Boolean))].map(replay =>
      ({ replay, legacy: summarize(runs.filter(r => r.replay === replay && r.engine === 'legacy')),
        graph: summarize(runs.filter(r => r.replay === replay && r.engine === 'graph')) })),
  };
}
