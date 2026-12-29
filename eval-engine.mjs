import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Session, defaults } from './app/session.mjs';
import { readSeed, unpack } from './app/knowledge/store.mjs';
import { context, limits } from './app/agent/policy.mjs';
import { applyClarification } from './app/agent/clarification.mjs';
import { gateway, providers, Audit } from './app/agent/gateway.mjs';
import { currentTask, commitValidated } from './app/agent/commit.mjs';
import { run } from './app/agent/runtime.mjs';
import { runGraph } from './app/agent/graph.mjs';
import { fixtures, scenario } from './tests/agent/phase1.mjs';
import { delta, measure, safeCode, retrieval } from './eval-metrics.mjs';

const pack = readSeed();
pack.market = unpack(readFileSync(new URL('./app/trends.gz', import.meta.url)));
const manual = new Set(['B01','B02','B10','D01','D02','D04']);
const expectPublish = new Set(['B01','B02','B07','B08','B10','D01']);
export const runners = { legacy: run, graph: runGraph };
export const baseline = {
  knowledgeId: pack.lib.knowledgeId, statsWindow: [pack.market.start, pack.market.end],
  promptVersion: 6, cap: limits('recommend'), task: 'recommend',
};
const challenge = {
  E01: 'published',          // Clarification, forbid active item.
  E02: 'published',          // Clarification, allow active item.
  E03: 'STALE_STATE',        // Change frame while waiting.
  E04: 'INVALID_VALIDATION', // Tampered evidence after validation.
  E05: 'STALE_STATE',        // Consent revoked just before publication.
  E06: 'BUDGET_EXHAUSTED',   // No reservation possible.
  E07: 'published',          // Second submission must be rejected.
  E08: 'STALE_STATE',        // Match changed after validation.
};
export const fixtureIds = [...fixtures.map(([id]) => id), ...Object.keys(challenge)];
const taskFor = id => ({ B07: 'skill', B08: 'draft' })[id] ??
  (id.startsWith('A') ? 'qa' : id.startsWith('C') ? 'update' : 'recommend');

function scripted(id, answered, emit) {
  const itemId = id === 'E02' ? 1378931225 : 805079544;
  return async ({ round, messages }) => {
    emit('model.requested', { round });
    const tools = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
    const last = tools.at(-1)?.data;
    const reply = (name, args) => {
      emit('model.completed', { round });
      return { tool_calls: [{ id: 'f' + round, function: { name, arguments: JSON.stringify(args) } }] };
    };
    if (!tools.length) return reply('search_item_knowledge',
      { query: pack.lib.items[itemId].name, scope: 'item', topK: 1 });
    if (!answered() && ['E01','E02','E03'].includes(id))
      return reply('request_clarification', { field: '装备偏好', question: '可以使用主动装备吗？',
        choices: ['不要主动装备','允许主动装备'], allowUnknown: false });
    if (last?.valid) return reply('submit_recommendation',
      { validationRef: last.validationRef, digest: last.digest });
    return reply('validate_plan', { draftDecision: {
      kind: 'build', routes: [{ steps: [itemId], evidenceIds: tools[0].evidenceIds }],
      objective: '提高生存', reason: '针对岚梦的爆发提升生存', limitations: ['余额待核实'],
      replanOn: ['inventory_changed'],
    } });
  };
}

function makeSession(settings, frame, slot) {
  const session = new Session(pack.lib, [], { settings, profiles: {} }, () => {}, 'demo');
  if (frame) {
    session.change('archive', [frame]);
    session.select(slot);
    if (session.me?.slot !== slot) throw Error('NO_STATE');
    session.trends = { data: pack.market };
  }
  return session;
}

// Both runners use the live application's submission checks. No desktop, HUD,
// automatic update or user's profile is connected to these sessions.
async function executeCase({ id, engine, sample, paid, audit, settings, metrics }) {
  const session = makeSession(settings, sample?.frame, sample?.slot);
  let question = sample ? '不要主动装备。根据局面推荐下一件装备，说明理由。' : '下一件买什么？';
  let answered = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctx = context(session, 'recommend', question, attempt ? 'clarification' : 'user', paid?.key);
    let validated;
    const emit = (name, data) => {
      if (name === 'plan.validated') validated = data;
      metrics.emit(name, data);
    };
    const answer = pending => metrics.answer(() => {
      if (answered) throw Error('INVALID_ANSWER');
      if (id === 'E03') session.seek(1);
      if (!currentTask(session, ctx)) throw Error('STALE_STATE');
      // Only a choice matching the fixed model-evaluation instruction is authorized.
      const index = sample ? pending.choices.findIndex(x => /不要主动装备|排除主动装备|只要被动/.test(x))
        : id === 'E02' ? 1 : 0;
      if (index < 0) throw Error('INVALID_ANSWER');
      answered = true;
      validated = undefined;
      return index;
    });
    const signal = AbortSignal.timeout(limits('recommend').ms);
    const call = paid || id === 'E06'
      ? gateway({ ctx, audit, settings, budgetId: engine, key: paid?.key ?? 'fixture',
          signal, emit, request: paid ? paid.request : assert.fail })
      : scripted(id, () => answered, emit);
    const result = await runners[engine]({ pack, ctx, gateway: call, signal, emit,
      updates: () => ({ status: 'disabled' }), clarify: engine === 'graph' ? answer : undefined });
    if (engine === 'legacy' && result.status === 'waiting_user') {
      const index = await answer(result);
      applyClarification(ctx, result, index);
      question = ctx.question;
      session.noActive = ctx.noActive;
      session.revoke();
      continue;
    }
    if (result.status !== 'validated') return result.status;
    if (id === 'E04') result.evidence[0].excerpt = '已替换的引用内容';
    if (id === 'E05') settings.agentConsent = false;
    if (id === 'E08') session.change('negative');
    const commit = () => commitValidated({ session, ctx, result, validated, emit });
    commit();
    if (id === 'E07') assert.throws(commit, /ALREADY_PUBLISHED/);
    assert.equal(session.decisions.build?.runId, ctx.runId);
    if (['E01','E02'].includes(id)) {
      assert.ok(answered);
      assert.equal(ctx.noActive, id === 'E01');
    }
    return 'published';
  }
  throw Error('INVALID_ANSWER');
}

async function trial({ id, engine, sample, paid, audit }) {
  const metrics = measure(), before = audit.book(engine);
  const settings = { ...defaults(), agentConsent: true, calls: paid?.calls ?? 8,
    tokens: id === 'E06' ? 1 : paid?.tokens ?? 32000, provider: paid?.provider ?? 'deepseek' };
  const original = fixtures.find(([code]) => code === id);
  const expected = challenge[id];
  const expect = sample || expected === 'published' || expectPublish.has(id) ? 'publish' :
    expected || id === 'D02' || id === 'D04' ? 'reject' : 'assert';
  let status, failed = false;
  try {
    if (original) {
      await scenario(...original, { execute: runners[engine], observe: metrics.emit });
      status = expect === 'publish' ? 'published' : 'passed';
    } else if (paid && (before.calls >= paid.calls || before.tokens >= paid.tokens)) {
      status = 'SKIPPED';
    } else {
      status = await executeCase({ id, engine, sample, paid, audit, settings, metrics });
    }
  } catch (error) {
    status = safeCode(error.message);
    failed = !expected || expected !== status;
  }
  const measured = metrics.finish();
  const pass = !failed && (!expected || expected === status) &&
    measured.published === Number(expect === 'publish') &&
    (!['E01','E02'].includes(id) || measured.repeatedReads === Number(engine === 'legacy'));
  return { id, engine, task: taskFor(id), suite: original ? 'phase1' : paid ? 'configured' : 'resume',
    paired: !original || manual.has(id), expect, status, ...measured,
    ...(sample ? { replay: sample.replay, usage: delta(before, audit.book(engine)) } : { pass }) };
}

export function modelBudget(env, { offline, budgetProfile }) {
  const { PLANNER_EVAL_KEY: key, PLANNER_EVAL_PROVIDER: provider, PLANNER_EVAL_CONSENT: consent,
    PLANNER_EVAL_CALLS: calls, PLANNER_EVAL_TOKENS: tokens } = env;
  if (offline || budgetProfile !== 'approved' || !key?.trim() || consent !== 'yes' ||
      !Object.hasOwn(providers, provider) || ![calls, tokens].every(v => Number.isSafeInteger(+v) && +v >= 2)) {
    throw Error('MODEL_CONSENT_OR_BUDGET_REQUIRED');
  }
  return { provider, model: providers[provider].model, key, calls: Math.floor(calls / 2), tokens: Math.floor(tokens / 2) };
}

export async function modelSamples({ archives = [], seconds, slot, repeat }) {
  const samples = [], sources = archives.length ? archives : [null];
  const { loadReplayExport } = archives.length ? await import('./app/replay-export.mjs') : {};
  for (const [source, file] of sources.entries()) {
    const frames = file ? loadReplayExport(file).frames :
      unpack(readFileSync(new URL('./app/sample.gz', import.meta.url)));
    const seen = new Set();
    for (const at of seconds) {
      const frame = frames.findLast(f => f.sec != null && f.sec <= at && (f.mode ?? 'standard') === 'standard' &&
        f.players.some(p => p.slot === slot));
      if (!frame || seen.has(frame.sec)) throw Error('MISSING_OR_DUPLICATE_FRAME');
      seen.add(frame.sec);
      const session = makeSession(defaults(), frame, slot);
      context(session, 'recommend', '不要主动装备。');
      for (let i = 0; i < repeat; i++)
        samples.push({ id: 'R' + (samples.length + 1), replay: source + 1, frame, slot });
    }
  }
  return samples;
}

export async function runTrials({ paid, samples, only, record }) {
  const audit = new Audit(':memory:');
  const cases = paid ? samples : fixtureIds.filter(id => !only || only === id).map(id => ({ id }));
  if (!cases.length) throw Error('NO_CASES');
  try {
    for (const [i, row] of cases.entries()) {
      const engines = manual.has(row.id) || !fixtures.some(([id]) => id === row.id)
        ? (i % 2 ? ['graph','legacy'] : ['legacy','graph']) : ['legacy'];
      for (const engine of engines) {
        const result = await trial({ id: row.id, engine, audit, paid, sample: paid ? row : null });
        record(result);
      }
    }
    return paid || only ? null : retrieval(pack);
  } finally { audit.db.close(); }
}
