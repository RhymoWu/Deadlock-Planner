// Pure aggregation of paid runs. Each request is a real transport attempt.
// A saved model reply used to reach a repair prompt has no request entry.
const usageFields = ['tokens', 'input', 'output', 'hit', 'miss'];
const metrics = ['elapsedMs', 'hudMs', 'modelMs', 'calls', ...usageFields];
const cues = ['legal', 'actionable', 'contextCue', 'mechanismCue', 'focusNamed'];
const changes = ['changedFirst', 'changedReason', 'changedSkill', 'changedRank'];
const codes = new Set([
  'published', 'abstained', 'waiting_user', 'CANCELLED', 'TIMEOUT', 'NETWORK', 'STORAGE',
  'HTTP_400', 'HTTP_401', 'HTTP_403', 'HTTP_429', 'HTTP_500', 'HTTP_502', 'HTTP_503', 'HTTP_504',
  'BUDGET_EXHAUSTED', 'GLOBAL_BUDGET', 'MISSING_USAGE', 'USAGE_MISMATCH', 'STALE_STATE', 'HUD_TIMEOUT',
  'INVALID_ARGS', 'INVALID_BATCH', 'INVALID_CALL', 'INVALID_RESPONSE', 'INVALID_EVIDENCE',
  'INVALID_VALIDATION', 'INVALID_WEIGHTS', 'INVALID_RANKING', 'INVALID_COMPARISONS', 'INVALID_SKILL',
  'WRONG_UPGRADE', 'WRONG_EFFECT', 'WRONG_SKILL_REASON', 'WRONG_CATEGORY', 'FALSE_INVESTMENT',
  'STIFF_REASON', 'UNKNOWN_DAMAGE_SOURCE', 'UNKNOWN_POINTS', 'UNVERIFIED_NUMBER', 'ALTERNATIVE_REASON',
  'ONE_SENTENCE', 'NAME_COUNTER', 'EXPLAIN_COUNTER', 'DUPLICATE_COVERAGE', 'TOO_MUCH_UTILITY',
  'NEED_IMBUE_TARGET', 'NEED_DAMAGE_OPTION', 'PROTECT_CORE', 'MISSING_REPAIR_FIELD', 'LOCKED_FIELD_CHANGED',
  'NO_STATISTICS', 'LOOP_DETECTED', 'USE_ITEM_KEYS', 'INCOMPLETE_REPLAY', 'MISSING_TOOL_PAYLOAD',
]);
const count = (rows, test) => rows.filter(test).length;
const sum = values => values.reduce((a, b) => a + b, 0);
const fields = (keys, get) => Object.fromEntries(keys.map(key => [key, get(key)]));
const round = n => Math.round(n * 100) / 100;
const rate = (yes, n) => n ? Math.round(yes / n * 10000) / 10000 : null;
const time = v => Number.isFinite(v) && v >= 0;
const integer = v => Number.isSafeInteger(v) && v >= 0;
const bool = v => typeof v === 'boolean';
const published = r => r.status === 'published';
const displayed = r => published(r) && time(r.hudMs);
const safeCode = code => codes.has(code) ? code : 'OTHER';
const group = (rows, fn) => Object.fromEntries([...Map.groupBy(rows, fn)].map(([k, list]) => [k, list.length]));

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { n: 0, total: null, mean: null, median: null, p50: null, p95: null };
  const total = sum(sorted);
  const rank = q => round(sorted[Math.ceil(q * n) - 1]);
  return { n, total: round(total), mean: round(total / n),
    median: round((sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2),
    p50: rank(.5), p95: rank(.95) };
}

function proportion(values) {
  const n = count(values, bool), yes = count(values, v => v === true);
  return { n, yes, rate: rate(yes, n) };
}

// A reservation can be nonzero even if the provider never confirmed the bill.
const confirmed = q => q?.pending === false && integer(q.tokens) && q.tokens > 0;
const calls = r => Math.max(r.requests.length, integer(r.actualCalls) ? r.actualCalls : 0);
function usage(rows) {
  const requests = rows.flatMap(r => r.requests), total = sum(rows.map(calls));
  const receipts = requests.filter(confirmed);
  const pending = count(requests, q => q?.pending === true);
  return { calls: total, confirmed: receipts.length, pending, missing: total - receipts.length - pending,
    complete: total === receipts.length, confirmedTokens: sum(receipts.map(q => q.tokens)),
    requestMs: distribution(requests.map(q => time(q?.ms) ? q.ms : null)),
    perReceipt: fields(usageFields, k => distribution(receipts.map(q => integer(q[k]) ? q[k] : null))) };
}

// Task-level usage and duration require all relevant measurements. Do not
// turn a missing receipt, cache breakdown or request time into a zero.
function measure(row, metric) {
  if (metric === 'calls') return calls(row);
  if (metric === 'elapsedMs' || metric === 'hudMs') return time(row[metric]) ? row[metric] : null;
  const qs = row.requests;
  if (!qs.length || qs.length !== calls(row)) return null;
  if (metric === 'modelMs') return qs.every(q => time(q?.ms)) ? sum(qs.map(q => q.ms)) : null;
  return qs.every(q => confirmed(q) && integer(q[metric])) ? sum(qs.map(q => q[metric])) : null;
}

const quality = (rows, key) => fields(cues, k => proportion(rows.map(r => r[key]?.[k])));
const changed = rows => fields(changes, k => proportion(rows.map(r => r[k])));
const reviewed = r => r.commonCheck === null || typeof r.commonCheck === 'string';
function commonCheck(rows) {
  const checked = rows.filter(reviewed), flagged = checked.filter(r => r.commonCheck !== null);
  return { n: checked.length, missing: rows.length - checked.length, flagged: flagged.length,
    unflagged: checked.length - flagged.length, codes: group(flagged, r => safeCode(r.commonCheck)) };
}

function coverage(rows) {
  const successes = count(rows, published);
  return { attempted: rows.length, published: successes, displayed: count(rows, displayed),
    publicationRate: rate(successes, rows.length) };
}
function lane(rows) {
  const passed = rows.filter(published), shown = rows.filter(displayed);
  return {
    ...coverage(rows), outcomes: group(rows, r => safeCode(r.status)), usage: usage(rows),
    firstErrors: group(rows.filter(r => r.firstError != null), r => safeCode(r.firstError)),
    errors: group(rows.flatMap(r => Array.isArray(r.errors) ? r.errors : []), safeCode),
    allElapsedMs: distribution(rows.map(r => measure(r, 'elapsedMs'))),
    publishedMetrics: fields(metrics, k => distribution(passed.map(r => measure(r, k)))),
    quality: quality(passed, 'quality'), displayQuality: quality(shown, 'displayQuality'),
    localTip: proportion(shown.map(r => r.localTip)), changes: changed(passed), commonCheck: commonCheck(passed),
  };
}

function repair(rows) {
  const byCode = Map.groupBy(rows, r => safeCode(r.code));
  return { ...lane(rows),
    byCode: Object.fromEntries([...byCode].map(([code, list]) => [code, coverage(list)])),
    byTarget: fields(['reason', 'plan', 'none'], key => {
      const subset = rows.filter(r => (['reason','plan'].includes(r.repairTarget) ? r.repairTarget : 'none') === key);
      return { ...coverage(subset), changes: changed(subset.filter(published)) };
    }),
  };
}

// Only compare model-selected slots and ordered item choices. There is no
// shared denominator for a pair where just one side has a skill to upgrade.
function agreement(pairs) {
  const legal = pairs.filter(pair => pair.every(r => r.quality?.legal === true));
  const ranks = legal.map(pair => pair.map(r => r.quality.itemIds))
    .filter(pair => pair.every(ids => Array.isArray(ids) && ids.length > 0 && ids.every(integer)));
  const slots = legal.map(pair => pair.map(r => r.quality.skillSlot))
    .filter(pair => pair.every(slot => integer(slot) && slot < 4));
  return {
    sameFirst: proportion(ranks.map(([a,b]) => a[0] === b[0])),
    sameRank: proportion(ranks.map(([a,b]) => a.length === b.length && a.every((v,i) => v === b[i]))),
    sameSkill: proportion(slots.map(([a,b]) => a === b)),
  };
}

function compare(rows) {
  const indexed = rows.filter(r => integer(r.index));
  const groups = Map.groupBy(indexed, r => r.index);
  const pairs = [];
  const result = { indices: groups.size, invalidIndexRows: rows.length - indexed.length,
    duplicates: 0, missingSide: 0, bothPublished: 0, missingHud: 0, strict: 0 };
  for (const bucket of groups.values()) {
    const left = bucket.filter(r => r.lane === 'before'), right = bucket.filter(r => r.lane === 'after');
    if (left.length > 1 || right.length > 1) { result.duplicates++; continue; }
    if (!left.length || !right.length) { result.missingSide++; continue; }
    const a = left[0], b = right[0];
    if (!published(a) || !published(b)) continue;
    result.bothPublished++;
    if (!displayed(a) || !displayed(b)) { result.missingHud++; continue; }
    pairs.push([a, b]);
  }
  result.strict = pairs.length;
  const before = {}, after = {}, afterMinusBefore = {};
  const checked = pairs.filter(pair => pair.every(reviewed));
  before.commonCheck = commonCheck(checked.map(([a]) => a));
  after.commonCheck = commonCheck(checked.map(([,b]) => b));
  afterMinusBefore.commonCheck = { n: checked.length, missing: pairs.length - checked.length,
    cleared: count(checked, ([a,b]) => a.commonCheck !== null && b.commonCheck === null),
    newFlags: count(checked, ([a,b]) => a.commonCheck === null && b.commonCheck !== null) };
  // Restrict each metric to the same complete pair set on both sides.
  for (const metric of metrics) {
    const values = pairs.map(pair => pair.map(r => measure(r, metric))).filter(pair => pair.every(Number.isFinite));
    before[metric] = distribution(values.map(([a]) => a));
    after[metric] = distribution(values.map(([, b]) => b));
    afterMinusBefore[metric] = distribution(values.map(([a, b]) => b - a));
  }
  for (const view of ['quality', 'displayQuality']) {
    before[view] = {}; after[view] = {}; afterMinusBefore[view] = {};
    for (const key of cues) {
      const values = pairs.map(pair => pair.map(r => r[view]?.[key])).filter(pair => pair.every(bool));
      before[view][key] = proportion(values.map(([a]) => a));
      after[view][key] = proportion(values.map(([, b]) => b));
      const gained = count(values, ([a,b]) => !a && b), lost = count(values, ([a,b]) => a && !b);
      afterMinusBefore[view][key] = { n: values.length, gained, lost, rateDelta: rate(gained - lost, values.length) };
    }
  }
  return { ...result, ...agreement(pairs), before, after, afterMinusBefore };
}

/**
 * Summarize attempts, including failures and partially settled bills. Callers
 * assign the same index only after checking that the input scenarios match.
 * Neither raw content, identifiers nor unrecognized strings are returned.
 */
export function summarizeLive(rows) {
  if (!Array.isArray(rows) || rows.some(r => !['repair','before','after'].includes(r?.lane) ||
      !Array.isArray(r.requests))) throw Error('INVALID_LIVE_METRIC_ROW');
  const fixes = rows.filter(r => r.lane === 'repair');
  return {
    ...coverage(rows), usage: usage(rows),
    repair: { ...repair(fixes), known: repair(fixes.filter(r => r.known === true)),
      other: repair(fixes.filter(r => r.known === false)) },
    before: lane(rows.filter(r => r.lane === 'before')), after: lane(rows.filter(r => r.lane === 'after')),
    paired: compare(rows.filter(r => r.lane !== 'repair')),
    notes: [
      '账单包含失败和未配对的实际请求。仅统计明确结算的正整数 Token，未结算或缺失的支出未知。缓存细分可单独缺失。',
      '纠错的 known 为事先标注错误的样本，other 为其他拦截样本。只计新增请求，不计重放历史前缀。',
      '严格配对要求相同索引各有一次前后尝试、均发布且有屏幕回执。每项差值用两侧都有观测的同一批样本逐对相减。',
      'sameFirst 比首选，sameRank 比全部候选及顺序，均不比较权重。sameSkill 只比较双方都有下一阶时的技能槽。三项均要求双方合法。',
      'changes 根据调用方与历史决策的比较统计。commonCheck 以同一套理由和反制规则复查两版，未检出冲突仍需人工核对。',
      'modelMs 为任务内请求时间之和。median 取中间值或中间两值的均值，p50 和 p95 用最近秩。比率为 0 到 1 的比例。',
      'quality 统计发布的模型建议，displayQuality 统计有屏幕回执的展示文本。合法性与关键词线索独立计数，无法判定的项不计入分母。线索不能证明机制正确、实战效果或胜率。',
    ],
  };
}
