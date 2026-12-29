import './offline.mjs';
import { parseArgs } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseline, fixtureIds, modelBudget, modelSamples, runTrials } from './eval-engine.mjs';
import { summary } from './eval-metrics.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprint = file => sha(readFileSync(new URL(file, import.meta.url)));

export async function evaluate(args, env = process.env) {
  const { values: v } = parseArgs({ args, options: {
    offline: { type: 'boolean' }, experiment: { type: 'string', default: randomUUID() },
    provider: { type: 'string', default: 'fixture' }, 'budget-profile': { type: 'string' },
    case: { type: 'string' }, archive: { type: 'string', multiple: true },
    seconds: { type: 'string', default: '300,600,900,1200,1500' },
    slot: { type: 'string', default: '6' }, repeat: { type: 'string', default: '2' },
  } });
  if (!/^[A-Za-z0-9_-]{1,72}$/.test(v.experiment) || !['fixture','configured'].includes(v.provider))
    throw Error('INVALID_EXPERIMENT');
  const paid = v.provider === 'configured' ? modelBudget(env, {
    offline: v.offline, budgetProfile: v['budget-profile'],
  }) : null;
  if ((v.case && (paid || !fixtureIds.includes(v.case))) || (!paid && v.archive))
    throw Error('INVALID_CASE_OR_ARCHIVE');
  const seconds = v.seconds.split(',').map(Number), slot = Number(v.slot), repeat = Number(v.repeat);
  if (!/^\d+(,\d+)*$/.test(v.seconds) || !seconds.every(Number.isSafeInteger) ||
      !Number.isInteger(slot) || slot < 1 || slot > 12 ||
      !Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw Error('INVALID_SAMPLING');
  const samples = paid ? await modelSamples({ archives: v.archive?.map(f => resolve(f)), seconds, slot, repeat }) : null;
  const dir = fileURLToPath(new URL('./.work/evals/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const output = join(dir, v.experiment);
  mkdirSync(output);
  const manifest = {
    schema: 1, experimentUid: randomUUID(), created: new Date().toISOString(),
    version: JSON.parse(readFileSync(new URL('./package.json', import.meta.url))).version,
    ...baseline, provider: v.provider,
    inputs: Object.fromEntries(['app/seed.gz', 'app/trends.gz', 'app/agent/prompts.mjs',
      'app/agent/runtime.mjs', 'app/agent/graph.mjs', 'app/agent/commit.mjs', 'app/agent/clarification.mjs',
      'app/agent/policy.mjs', 'app/agent/tools.mjs', 'app/agent/repair.mjs', 'app/agent/tactics.mjs',
      'app/agent/live.mjs', 'app/agent/skill-upgrade.mjs', 'app/agent/lookup-context.mjs',
      'app/agent/effect-claims.mjs', 'app/agent/coach-guidance.mjs', 'app/agent/battle.mjs',
      'app/agent/panel.mjs', 'app/agent/controller.mjs', 'app/agent/auto-graph.mjs',
      'app/session.mjs', 'app/agent/long-memory.mjs', 'app/agent/personalization.mjs', 'app/agent/roles.mjs',
      'tests/agent/phase1.mjs', 'eval-engine.mjs', 'eval-metrics.mjs',
      'tests/agent/fixtures/phase1.json', 'tests/agent/fixtures/retrieval.json', 'package-lock.json']
      .map(file => [file, fingerprint(file)])),
    ...(paid ? {
      provider: paid.provider, model: paid.model, budgetPerEngine: { calls: paid.calls, tokens: paid.tokens },
      source: v.archive ? 'archive' : 'sample', slot, seconds, repeat, plannedTasks: samples.length * 2,
      samples: samples.map(({ id, replay, frame }) => ({
        id, replay, selectedSecond: frame.sec, frameHash: sha(JSON.stringify(frame)),
      })),
    } : { cases: v.case ? [v.case] : fixtureIds }),
  };
  const save = (file, data) => writeFileSync(join(output, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  save('manifest.json', manifest);
  const runs = [];
  const index = await runTrials({ paid, samples, only: v.case, record: row => {
    runs.push(row);
    appendFileSync(join(output, 'runs.jsonl'), JSON.stringify(row) + '\n');
  } });
  const report = summary(runs, index);
  save('summary.json', report);
  return { experiment: v.experiment, report };
}

if (import.meta.main) {
  try {
    const { experiment, report } = await evaluate(process.argv.slice(2));
    console.log('评测目录 .work/evals/' + experiment);
    console.log(JSON.stringify(report, null, 2));
    if (report.failedAssertions || report.retrievalPassed === false) process.exitCode = 1;
  } catch (error) {
    console.error('评测未完成', error.code ?? error.message);
    process.exitCode = 2;
  }
}
