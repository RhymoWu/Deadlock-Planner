import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { evaluate } from '../evaluate.mjs';
import { delta } from '../eval-metrics.mjs';
import { modelBudget, modelSamples, runTrials } from '../eval-engine.mjs';
import { exportExperiment } from '../export-langsmith.mjs';
import { buildReplayExport } from '../app/replay-export.mjs';
import { Controller } from '../app/agent/controller.mjs';

const read = (dir, file) => readFileSync(join(dir, file), 'utf8');
async function fixture(...args) {
  const { experiment, report } = await evaluate(['--offline', ...args]);
  const dir = fileURLToPath(new URL('../.work/evals/' + experiment, import.meta.url));
  return { dir, report, experiment };
}

test('offline evaluation runs both engines through the actual publication guard', async t => {
  const network = t.mock.method(globalThis, 'fetch', assert.fail);
  const { dir, report, experiment } = await fixture();
  assert.equal(report.failedAssertions, 0);
  assert.equal(report.originalCases, 24);
  const { graph, legacy } = report.byEngine;
  assert.equal(graph.tasks, 14);
  assert.equal(graph.tasks, legacy.tasks);
  assert.equal(graph.repeatedReads, 0);
  assert.equal(legacy.repeatedReads, 2);
  for (const result of [graph, legacy]) {
    assert.ok(result.validated > result.published);
    assert.equal(result.published, 7);
    assert.equal(result.rejectedPublished, 0);
    assert.equal(result.duplicatePublishes, 0);
    assert.equal(result.usage, null);
  }
  const hybrid = report.retrieval.find(r => r.mode === 'hybrid');
  assert.equal(hybrid.n, 30);
  assert.equal(hybrid.rejected, 3);
  assert.equal(report.retrievalPassed, true);
  assert.deepEqual(JSON.parse(read(dir, 'summary.json')), report);
  assert.equal(read(dir, 'runs.jsonl').trim().split('\n').length, report.tasks);
  await assert.rejects(evaluate(['--experiment', experiment]), { code: 'EEXIST' });
  assert.equal(network.mock.callCount(), 0);
});

test('D04 duplicate answer is ignored by the actual controller', () => {
  let accepted = 0;
  const controller = new Controller({ session: { revision: 3 } });
  controller.pending = { engine: 'graph', runId: 'r', questionId: 'q', choices: ['a','b'],
    expiresAt: Date.now() + 10000, revision: 3 };
  controller.active = { resume() { accepted++; return true; } };
  const answer = { runId: 'r', questionId: 'q', index: 1 };
  assert.equal(controller.clarify({ ...answer, runId: 'old' }), false);
  assert.equal(controller.clarify(answer), true);
  assert.equal(controller.clarify(answer), false);
  assert.equal(accepted, 1);
});

const mockModel = {
  PLANNER_EVAL_PROVIDER: 'deepseek', PLANNER_EVAL_KEY: 'fixture', PLANNER_EVAL_CONSENT: 'yes',
  PLANNER_EVAL_CALLS: '20', PLANNER_EVAL_TOKENS: '256000',
};

test('paid runner requires separate consent and computes per-task ledger deltas using mock HTTP', async t => {
  const network = t.mock.method(globalThis, 'fetch', assert.fail);
  await assert.rejects(evaluate(['--offline','--provider','configured','--budget-profile','approved'], mockModel),
    /MODEL_CONSENT/);
  await assert.rejects(evaluate(['--provider','configured','--budget-profile','approved'], {}), /MODEL_CONSENT/);
  const paid = modelBudget(mockModel, { budgetProfile: 'approved' });
  assert.equal(paid.calls, 10);
  assert.equal(paid.tokens, 128000);
  paid.request = async () => Response.json({
    usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 },
    choices: [{ message: { content: JSON.stringify({ kind: 'abstain', reason: '证据不足' }) } }],
  });
  const selection = { seconds: [900], slot: 6, repeat: 2 };
  const samples = await modelSamples(selection);
  const { dir } = await fixture('--case', 'E04');
  const archive = join(dir, 'sample.json');
  writeFileSync(archive, JSON.stringify(buildReplayExport({ source: 'sample', frames: [samples[0].frame] })));
  const fromArchive = await modelSamples({ ...selection, archives: [archive] });
  assert.equal(fromArchive[0].frame.sec, 899);
  const runs = [];
  await runTrials({ samples: fromArchive, paid, record: r => runs.push(r) });
  assert.deepEqual(runs.map(r => r.engine), ['legacy','graph','graph','legacy']);
  for (const row of runs) {
    assert.equal(row.status, 'abstained');
    assert.deepEqual(row.usage, { calls: 1, input: 120, output: 8, pending: 0, settled: 128 });
  }
  assert.deepEqual(delta({ calls: 5, input: 20, output: 4, pending: 0, tokens: 24 },
    { calls: 6, input: 20, output: 4, pending: 1, tokens: 2500 }),
    { calls: 1, input: 0, output: 0, pending: 1, settled: 0 });
  assert.equal(network.mock.callCount(), 0);
});

const enabled = {
  PLANNER_LANGSMITH_PROJECT: 'fixture', PLANNER_LANGSMITH_CONSENT: 'yes',
  PLANNER_LANGSMITH_KEY: 'private-key',
};
test('SDK export uses approved fields and stable paired IDs, fails closed and deduplicates', async t => {
  const network = t.mock.method(globalThis, 'fetch', assert.fail);
  const { dir } = await fixture('--case','E01');
  const rows = read(dir, 'runs.jsonl').trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) {
    row.id = 'private-case';
    row.secret = 'private';
    row.status = 'private';
    row.nodes[0].args = 'private';
    row.nodes[0].code = 'private';
  }
  writeFileSync(join(dir, 'runs.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const bodies = [];
  const opts = { dir, env: enabled, request: async (url, init) => {
    assert.equal(url, 'https://api.smith.langchain.com/runs');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['x-api-key'], enabled.PLANNER_LANGSMITH_KEY);
    const text = Buffer.from(init.body).toString();
    assert.doesNotMatch(text, /private|metadata|runtime|accountId|stack|snapshotId|\\Users\\|装备/);
    bodies.push(JSON.parse(text));
    return new Response('{}');
  } };
  const { digest: send, requests } = await exportExperiment({ ...opts, offline: true });
  await assert.rejects(exportExperiment({ ...opts, send: 'wrong' }), /PREVIEW_REQUIRED/);
  await assert.rejects(exportExperiment({ ...opts, send, env: mockModel }), /NOT_AUTHORIZED/);
  await assert.rejects(exportExperiment({ ...opts, send, offline: true }), /NOT_AUTHORIZED/);
  assert.equal(bodies.length, 0);
  const exported = await exportExperiment({ ...opts, send });
  assert.equal(exported.sent, requests);
  const again = await exportExperiment({ ...opts, send });
  assert.equal(again.sent, 0);
  assert.equal(again.skipped, requests);
  assert.equal(bodies.length, requests);
  const roots = bodies.filter(b => !b.parent_run_id);
  assert.equal(roots.length, 2);
  assert.equal(roots[0].inputs.caseId, roots[1].inputs.caseId);
  assert.notEqual(roots[0].id, roots[1].id);
  const steps = roots.find(r => r.inputs.engine === 'graph').outputs.transitions;
  assert.equal(steps.filter(s => s === 'wait').length, 1);
  assert.equal(steps.filter(s => s === 'resume').length, 1);
  assert.ok(bodies.every(b => roots.some(r => r.id === b.trace_id)));
  assert.equal(network.mock.callCount(), 0);
});

test('SDK timeout stops the export while preserving all local evaluation artifacts', async () => {
  const { dir } = await fixture('--case', 'E06');
  const originals = ['manifest.json','summary.json','runs.jsonl'].map(f => read(dir, f));
  let attempts = 0;
  const opts = { dir, env: enabled, timeout: 20, request: async (_, { signal }) => {
    attempts++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response('{}')), 500);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
  } };
  const { digest: send } = await exportExperiment(opts);
  await assert.rejects(exportExperiment({ ...opts, send }), /EXPORT_TIMEOUT/);
  assert.equal(attempts, 1);
  assert.deepEqual(['manifest.json','summary.json','runs.jsonl'].map(f => read(dir, f)), originals);
});
