// Run with Node 24, e.g. node scripts/bench-auto.mjs --repeat 30 --warmup 5
import '../offline.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { setImmediate } from 'node:timers/promises';
import { Session, defaults } from '../app/session.mjs';
import { runAutoGraph } from '../app/agent/auto-graph.mjs';
import { context } from '../app/agent/policy.mjs';
import { commitValidated } from '../app/agent/commit.mjs';
import { run } from '../app/agent/runtime.mjs';
import { readSeed, unpack } from '../app/knowledge/store.mjs';

const { values } = parseArgs({ options: {
  repeat: { type: 'string', default: '30' }, warmup: { type: 'string', default: '5' },
  samples: { type: 'boolean' },
} });
const repeat = Number(values.repeat), warmup = Number(values.warmup);
assert.ok(Number.isInteger(repeat) && repeat >= 1 && repeat <= 10000, 'repeat must be 1..10000');
assert.ok(Number.isInteger(warmup) && warmup >= 0 && warmup <= 100, 'warmup must be 0..100');

const pack = readSeed(), { lib } = pack;
pack.market = unpack(readFileSync(new URL('../app/trends.gz', import.meta.url)));
const names = ['巨型弹匣', '高速弹', '武器防护'];
const itemId = name => Object.values(lib.items).find(i => i.name === name).id;
const paths = [
  { name: 'direct', rounds: 2, sec: 400 },
  { name: 'twoLookups', rounds: 4, sec: 760 },
  { name: 'mixedBatch', rounds: 3, sec: 960 },
  { name: 'invalidSlot', rounds: 3, sec: 1020 },
  { name: 'reasonRetry', rounds: 4, sec: 1400 },
];

function scene(path) {
  const players = [1,2,6,10,20,60,13,15,3,64,18,25].map((hero, i) => ({
    hero, slot: i + 1, team: i < 6 ? 2 : 3, level: 10, kills: 2, deaths: 1, assists: 3,
    net: 7000 + i * 120, levels: [0,1,2,3], items: i === 0 ? ['特异供奉','扩容弹匣'].map(itemId) : [],
  }));
  return { version: lib.version, mode: 'standard', tick: path.sec * 60, sec: path.sec, players };
}

function sessionFor(frame) {
  const settings = { ...defaults(), agentConsent: true, auto: true };
  const session = new Session(lib, [], { settings, profiles: {} });
  session.trends = { data: pack.market };
  session.slot = 1;
  session.ingestObservation({ ...structuredClone(frame), at: Date.now() });
  const ctx = context(session, 'recommend', '不要主动装', 'auto');
  assert.equal(ctx.coach, true);
  return { session, ctx };
}

// Model responses use keys provided by the engine. Submit only the credentials
// actually returned after validation. The lookup variants also consume real hits.
function scriptedModel(path, requests) {
  let plan;
  return async ({ messages, tools, round }) => {
    requests.push(tools.map(t => t.function.name));
    const tool = (name, args, i = 0) => ({ id: 'call_' + round + '_' + i,
      function: { name, arguments: JSON.stringify(args) } });
    const validate = args => tool('validate_plan', args);
    const lookup = () => tool('search_item_knowledge', { scope: 'item', query: names[0], topK: 1 });
    if (round === 1) {
      const input = JSON.parse(messages[1].content);
      plan = { itemKeys: names.map(n => input.items.find(r => r[1] === n)[0]),
        skillSlot: 2, comparisons: [[3,2,1],[1,-1,2]], reason: '补齐黄4800，对枪少换一次弹。' };
    }
    if (round === path.rounds) {
      const { validationRef, digest } = JSON.parse(messages[1].content);
      return { tool_calls: [tool('submit_recommendation', { validationRef, digest })] };
    }
    if (path.name === 'twoLookups') {
      if (round === 1) return { tool_calls: [lookup()] };
      if (round === 2) return { tool_calls: [tool('get_item_statistics', { heroId: 13, view: 'against' })] };
    }
    if (path.name === 'mixedBatch' && round === 1) {
      return { tool_calls: [lookup(), tool('validate_plan', plan, 1),
        tool('get_item_statistics', { heroId: 1, view: 'timing', itemKeys: [plan.itemKeys[0]] }, 2)] };
    }
    if (['mixedBatch','twoLookups'].includes(path.name)) {
      const replies = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
      const citations = replies.filter(r => r.ok).map(r => r.data.hits[0].evidenceId);
      return { tool_calls: [validate({ ...plan, citations })] };
    }
    if (path.name === 'invalidSlot') {
      if (round === 1) return { tool_calls: [validate({ ...plan, skillSlot: 12 })] };
      if (Object.keys(tools[0].function.parameters.properties).length === 1)
        return { tool_calls: [validate({skillSlot: plan.skillSlot})] };
    }
    if (path.name === 'reasonRetry') {
      if (round === 1) return { tool_calls: [validate({ ...plan, reason: '字'.repeat(46) })] };
      if (round === 2) return { content: '没有按要求调用工具' };
      return { tool_calls: [validate({ reason: plan.reason })] };
    }
    return { tool_calls: [validate(plan)] };
  };
}

async function measure(execute, path, { session, ctx }) {
  const requests = [], tools = [], retrieved = new Map();
  let validated, graph, published = 0;
  function emit(event, data) {
    if (event === 'graph.completed') graph = data;
    if (event === 'plan.validated') validated = data;
    if (event === 'decision.published') published++;
    if (['tool.completed','tool.failed','tool.deferred','tool.retry','reason.rewrite'].includes(event)) {
      tools.push([event, data.round, data.tool ?? null, data.code ?? null]);
    }
    if (event === 'tool.completed' && ['search_item_knowledge','get_item_statistics'].includes(data.tool)) {
      for (const hit of data.result.data.hits) retrieved.set(hit.evidenceId, hit);
    }
  }
  const args = { ctx, pack, emit, gateway: scriptedModel(path, requests),
    updates: assert.fail, signal: new AbortController().signal };
  const start = performance.now();
  const result = await execute(args);
  const done = performance.now();
  commitValidated({ session, ctx, result, validated, retrieved, emit });
  const end = performance.now();

  // Assertions and the pair comparison are outside both timing windows.
  const d = result.decision;
  assert.equal(requests.length, path.rounds - Number(execute === runAutoGraph), path.name);
  assert.equal(published, 1);
  if (execute === runAutoGraph) {
    assert.equal(graph?.rounds, path.rounds - 1);
    assert.equal(graph.status, 'validated');
    assert.equal(graph.nodes.at(-1), 'submit');
  }
  assert.equal(session.decisions.build?.runId, ctx.runId);
  assert.equal(session.decisions.skill?.runId, ctx.runId);
  assert.deepEqual(d.routes.map(r => r.steps[0]), names.map(itemId));
  assert.deepEqual(d.weights, [62,22,16]);
  assert.equal(d.skill.slot, 2);
  if (['twoLookups','mixedBatch'].includes(path.name))
    assert.deepEqual(d.routes[0].evidenceIds.filter(k => k.startsWith('k')), ['k1','k2']);
  if (path.name === 'mixedBatch') assert.ok(tools.some(t => t[3] === 'SEPARATE_PLAN'));
  if (path.name === 'invalidSlot') assert.ok(tools.some(t => t[0] === 'tool.failed'));
  if (path.name === 'reasonRetry') {
    assert.ok(tools.some(t => t[0] === 'reason.rewrite'));
    assert.ok(tools.some(t => t[3] === 'MISSING_TOOL_CALL'));
  }
  const { runId, generatedAt, expiresAt, ...decision } = session.decisions.build;
  return { runMs: done - start, throughCommitMs: end - start, published, requests, tools,
    decision, evidenceDigest: validated.evidenceDigest, graphNodes: graph?.nodes };
}

const ms = n => Math.round(n * 1000) / 1000;
function percentiles(data) {
  const sorted = [...data].sort((a, b) => a - b);
  const p = q => ms(sorted[Math.ceil(q * sorted.length) - 1]);
  return { p50: p(.5), p95: p(.95) };
}
function summarize(rows) {
  const result = { pairs: rows.length };
  for (const engine of ['legacy','graph']) {
    const series = rows.map(row => row[engine]);
    result[engine] = {
      runMs: percentiles(series.map(x => x.runMs)),
      throughCommitMs: percentiles(series.map(x => x.throughCommitMs)),
      modelCalls: series.reduce((sum, x) => sum + x.requests.length, 0),
      published: series.reduce((sum, x) => sum + x.published, 0),
    };
  }
  result.graphMinusLegacyMs = percentiles(rows.map(r => r.graph.throughCommitMs - r.legacy.throughCommitMs));
  result.equal = {
    oneFewerRemoteSubmit: rows.filter(r => isDeepStrictEqual([...r.graph.requests,['submit_recommendation']], r.legacy.requests)).length,
    validationAndLookupEvents: rows.filter(r => isDeepStrictEqual([...r.graph.tools,
      ['tool.completed', r.legacy.requests.length, 'submit_recommendation', null]], r.legacy.tools)).length,
    publishedDecision: rows.filter(r => isDeepStrictEqual(r.graph.decision, r.legacy.decision)).length,
    evidence: rows.filter(r => r.graph.evidenceDigest === r.legacy.evidenceDigest).length,
  };
  return result;
}

const engines = { legacy: run, graph: runAutoGraph };
const measured = [];
for (let pass = -warmup; pass < repeat; pass++) {
  for (let j = 0; j < paths.length; j++) {
    const i = (j + Math.abs(pass)) % paths.length;
    const path = paths[i], frame = scene(path);
    const order = (pass + i) % 2 ? ['graph','legacy'] : ['legacy','graph'];
    const pair = { path: path.name, first: order[0] };
    // Both isolated sessions replay the same logical request. In particular the
    // statistics tool incorporates the run ID into its evidence references.
    const inputs = { legacy: sessionFor(frame), graph: sessionFor(frame) };
    assert.equal(inputs.graph.ctx.inputDigest, inputs.legacy.ctx.inputDigest);
    inputs.graph.ctx = structuredClone(inputs.legacy.ctx);
    for (const key of order) pair[key] = await measure(engines[key], path, inputs[key]);
    if (pass >= 0) measured.push(pair);
    await setImmediate();
  }
}
const report = {
  node: process.version, knowledgeId: lib.knowledgeId, repeat, warmup,
  scope: 'Synthetic 12-player live sessions. In-process runner and fixed local model replies. No network, worker startup, IPC, SQLite or HUD.',
  timing: 'Nearest rank. runMs ends on runner return. throughCommitMs includes publication. Excludes session/context setup, warmup and assertions.',
  aggregate: summarize(measured),
  paths: paths.map(path => {
    const rows = measured.filter(r => r.path === path.name);
    return { path: path.name, gameSec: path.sec, callsPerTask: { legacy: path.rounds, graph: path.rounds-1 },
      tools: rows[0].legacy.tools, graphNodes: rows[0].graph.graphNodes, ...summarize(rows) };
  }),
};
if (values.samples) report.samples = measured.map(({ path, first, legacy, graph }) => ({
  path, first, legacy: [ms(legacy.runMs), ms(legacy.throughCommitMs)],
  graph: [ms(graph.runMs), ms(graph.throughCommitMs)],
}));
console.log(JSON.stringify(report, null, 2));
if (Object.values(report.aggregate.equal).some(n => n !== measured.length)) process.exitCode = 1;
