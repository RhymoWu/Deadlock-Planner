import { records } from './historical-calls.mjs';

// Only aggregated counters leave this module. A round's measured duration includes
// the model request up to its response, not the tools run after that response.
const readTools = new Set(['search_item_knowledge', 'get_item_statistics']);
const knownFailures = new Set([
  'ALTERNATIVE_REASON', 'FALSE_INVESTMENT', 'INVALID_EVIDENCE', 'NAME_COUNTER',
  'NEED_DAMAGE_OPTION', 'NEED_IMBUE_TARGET', 'ONE_SENTENCE', 'WRONG_EFFECT',
  'WRONG_SKILL_REASON', 'WRONG_UPGRADE', 'INVALID_ARGS', 'INVALID_COMPARISONS'
]);
const sum = xs => xs.reduce((a, b) => a + b, 0);
const round = n => Math.round(n * 100) / 100;
const pct = (n, d) => d > 0 ? round(n * 100 / d) : null;
const validTime = n => Number.isFinite(n) && n >= 0;
const event = (q, type) => q.events.some(e => e.event === type);
const correction = q => q.receipts.some(e => e.event === 'tool.failed') ||
  event(q, 'tool.retry') || event(q, 'reason.rewrite');
const lookup = q => q.tools.some(t => readTools.has(t.tool));
const confirmed = q => q.requested && !q.failed && validTime(q.completed?.durationMs) &&
  q.completed.pending === false && Number.isSafeInteger(q.completed.used) && q.completed.used > 0;

function stats(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const total = sum(sorted);
  return { total, mean: round(total / values.length), p50: sorted[Math.ceil(.5 * sorted.length) - 1],
    p95: sorted[Math.ceil(.95 * sorted.length) - 1] };
}

function shares(rows, part, whole) {
  const values = rows.map(row => pct(part(row), row[whole])).filter(v => v != null);
  if (!values.length) return null;
  const { mean, p50, p95 } = stats(values);
  return { n: values.length, mean, p50, p95 };
}

function pureSubmit(run) {
  const q = run.rounds.at(-1);
  return q.tools.length === 1 && q.tools[0].tool === 'submit_recommendation' &&
    q.receipts.length === 1 && q.receipts[0].tool === 'submit_recommendation' &&
    q.receipts[0].event === 'tool.completed' && !correction(q) &&
    run.validations.some(v => v.traceSeq < q.requested.traceSeq) &&
    q.receipts[0].traceSeq < run.publication.traceSeq;
}

function cohort(rows) {
  const n = rows.length;
  if (!n) return { n: 0 };
  const mean = field => round(sum(rows.map(r => r[field])) / n);
  return { n, meanCalls: mean('calls'), meanPublishMs: mean('publishMs'),
    p95PublishMs: stats(rows.map(r => r.publishMs)).p95, meanTokens: mean('tokens') };
}

export function analyzeRounds(input) {
  const runs = input.filter(r => r.start.promptVersion === 6 && r.start.schemaVersion === 6);
  const published = runs.filter(r => r.end?.code === 'published' && r.decision && r.publication);
  const rows = [];
  const failures = new Map();
  for (const run of published) {
    const { rounds } = run;
    const publishMs = run.publication.elapsedMs ?? (run.publication.at - run.start.at);
    if (!validTime(publishMs) || !rounds.length || !rounds.every(confirmed)) continue;
    const failed = rounds.flatMap(q => q.receipts.filter(t => t.event === 'tool.failed'));
    for (const { code } of failed) {
      const key = knownFailures.has(code) ? code : 'OTHER';
      failures.set(key, (failures.get(key) ?? 0) + 1);
    }
    rows.push({
      calls: rounds.length, publishMs, modelMs: sum(rounds.map(q => q.completed.durationMs)),
      tokens: sum(rounds.map(q => q.completed.used)), submit: pureSubmit(run) ? rounds.at(-1) : null,
      lookups: rounds.filter(lookup), corrections: rounds.filter(correction), failed: failed.length,
      retries: rounds.filter((q, i) => i > 0 && correction(rounds[i - 1])),
      afterRewrite: rounds.filter((q, i) => i > 0 && event(rounds[i - 1], 'reason.rewrite')),
      afterOtherCorrection: rounds.filter((q, i) => i > 0 && correction(rounds[i - 1]) &&
        !event(rounds[i - 1], 'reason.rewrite')),
      rewrite: rounds.some(q => event(q, 'reason.rewrite')),
      formatRetry: rounds.some(q => event(q, 'tool.retry'))
    });
  }
  const submitRows = rows.filter(r => r.submit);
  function rounds(group, select) {
    const calls = group.flatMap(select);
    const ms = stats(calls.map(q => q.completed.durationMs));
    const tokens = stats(calls.map(q => q.completed.used));
    return { calls: calls.length, ms, tokens,
      modelMsPct: pct(ms?.total ?? 0, sum(group.map(r => r.modelMs))),
      publishMsPct: pct(ms?.total ?? 0, sum(group.map(r => r.publishMs))),
      tokensPct: pct(tokens?.total ?? 0, sum(group.map(r => r.tokens))) };
  }
  return {
    runs: runs.length, published: published.length, excludedIncomplete: published.length - rows.length,
    complete: cohort(rows),
    pureSubmit: rounds(submitRows, r => [r.submit]),
    perRunSubmitPct: {
      publishMs: shares(submitRows, r => r.submit.completed.durationMs, 'publishMs'),
      tokens: shares(submitRows, r => r.submit.completed.used, 'tokens')
    },
    lookupRounds: rounds(rows, r => r.lookups),
    correctionTriggered: rounds(rows, r => r.corrections),
    immediatelyAfterCorrection: rounds(rows, r => r.retries),
    immediatelyAfterReasonRewrite: rounds(rows, r => r.afterRewrite),
    immediatelyAfterOtherCorrection: rounds(rows, r => r.afterOtherCorrection),
    failedTools: Object.fromEntries([...failures].sort()),
    byLookupAndCorrection: [false, true].flatMap(hasLookup => [false, true].map(corrected => ({
      hasLookup, corrected, ...cohort(rows.filter(r =>
        Boolean(r.lookups.length) === hasLookup && Boolean(r.corrections.length) === corrected))
    }))),
    byFailedTools: [0, 1, 2].map(min => ({ failures: min === 2 ? '2+' : String(min),
      ...cohort(rows.filter(r => min === 2 ? r.failed >= 2 : r.failed === min)) })),
    withReasonRewrite: cohort(rows.filter(r => r.rewrite)),
    withFormatRetry: cohort(rows.filter(r => r.formatRetry)),
    interpretation: '只含提示词及工具协议均为第 6 版的 DeepSeek 自动推荐。发布后按完整计费与计时筛选。提交占比仅用有独立提交轮的样本，其余占比用全部完整发布。查询、触发纠错及纠错后首轮可能重叠。耗时与用量为历史观察，不能推断优化收益。'
  };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(analyzeRounds(records()), null, 2)); }
  catch { console.error('未能分析本机历史调用记录。'); process.exitCode = 1; }
}
