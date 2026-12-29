import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../app/knowledge/retrieve.mjs';
import { prepareRecord } from '../scripts/replay-auto-history.mjs';

function fixture() {
  const runId = 'test';
  const start = { source: 'auto', task: 'recommend', promptVersion: 6, schemaVersion: 6, provider: 'deepseek',
    stateRevision: 1, inputDigest: 'snapshot', knowledgeId: 'seed' };
  const decision = { kind: 'build', weights: [54,31,15], reason: 'test' };
  const proof = { validationRef: 'proof', digest: digest([runId, start.inputDigest, 1, 'seed', decision]) };
  const round = (index, tool, args, result) => {
    const base = { runId, round: index, callId: 'call' + index, tool };
    return { round: index, requested: {}, completed: {}, tools: [{ ...base, args, traceSeq: index * 10 }],
      receipts: [{ ...base, traceSeq: index * 10 + 3, event: 'tool.completed', result }] };
  };
  return {
    runId, start, decision: { ...decision, runId }, end: { code: 'published' },
    publication: { traceSeq: 30, digest: proof.digest },
    validations: [{ ...proof, runId, traceSeq: 11 }],
    rounds: [
      round(1, 'validate_plan', { weights: decision.weights, reason: 'test' }, { data: { ...proof, valid: true } }),
      round(2, 'submit_recommendation', { ...proof }, { status: 'validated' }),
    ],
  };
}

test('historical replay preserves recorded weights without constructing pairwise scores', () => {
  const saved = fixture();
  const before = structuredClone(saved);
  const payload = prepareRecord(saved);
  assert.deepEqual(JSON.parse(payload[0].tool_calls[0].function.arguments), saved.rounds[0].tools[0].args);
  assert.deepEqual(saved, before);
});

test('historical replay rejects incomplete, altered, or unbound validation/submit pairs', () => {
  for (const corrupt of [
    r => { r.start.schemaVersion = 2; },
    r => { r.rounds[0].tools = []; },
    r => { r.rounds[0].receipts = []; },
    r => { r.rounds[0].tools[0].args.reason = '[已隐藏]'; },
    r => { r.rounds[0].receipts[0].result.data.digest = 'bad'; },
    r => { r.validations[0].runId = 'other'; },
    r => { r.validations[0].traceSeq = 99; },
    r => { r.rounds[1].tools[0].args.validationRef = 'other'; },
    r => { r.rounds[1].tools[0].args.digest = 'bad'; },
    r => { r.publication.digest = 'other'; },
    r => { r.decision.reason = 'tampered'; },
    r => { r.rounds[1].completed = null; },
  ]) {
    const row = fixture();
    corrupt(row);
    assert.throws(() => prepareRecord(row), /^[A-Z_]+$|Error: [A-Z_]+/);
  }
});
