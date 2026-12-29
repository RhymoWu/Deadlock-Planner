import test from 'node:test';
import assert from 'node:assert/strict';
import { repairProjection, summarizeReplays } from '../scripts/bench-coach-optimizations.mjs';

test('compact correction reuses the recorded field only when every locked choice is unchanged', () => {
  const prior = { itemKeys: ['i1','i2'], weights: [60,40], skillSlot: 2, reason: '原理由', citations: ['k1'] };
  for (const [field, value] of [['imbueSlot',0],['skillSlot',1],['reason','改写理由']]) {
    assert.deepEqual(repairProjection(prior, { ...prior, [field]: value }, field), { value, projected: true });
    assert.deepEqual(repairProjection(prior, { [field]: value }, field), { value, projected: false });
    assert.throws(() => repairProjection(prior, { ...prior, [field]: value, weights: [70,30] }, field),
      /LOCKED_FIELD_CHANGED/);
    assert.throws(() => repairProjection(prior, { ...prior, [field]: value, citations: [] }, field),
      /LOCKED_FIELD_CHANGED/);
  }
  assert.throws(() => repairProjection(prior, prior, 'imbueSlot'), /MISSING_REPAIR_FIELD/);
  assert.throws(() => repairProjection(prior, prior, 'weights'), /INVALID_REPAIR_TARGET/);
});

test('paired request bytes exclude new rejections and historical usage counts settled submits only', () => {
  const original = { kind: 'build', routes: [{ steps: [1] }], reason: '私有内容', weights: [100] };
  const submit = { used: 48, durationMs: 70, pending: false };
  const request = (phase, bytes, replayed = true) => ({ phase, bytes, replayed });
  const release = { status: 'published', decision: original, projections: [], submissions: 0,
    requests: [request('initial',100),request('afterLookup',80),request('pureSubmit',20)] };
  const source = { status: 'published', decision: structuredClone(original), submissions: 1,
    projections: ['imbueSlot'], requests: [request('initial',100),request('afterLookup',40)] };
  const report = summarizeReplays([
    { original, submit, release, source },
    { original, submit: { ...submit, pending: true }, release, source: {
      status: 'WRONG_UPGRADE', projections: [],
      requests: [request('initial',100),request('afterLookup',40),request('afterError',20,false)],
    } },
  ]);
  assert.equal(report.baseline.published, 2);
  assert.equal(report.retained.identical, 1);
  assert.equal(report.retained.identicalOfBaseline, 0.5);
  assert.equal(report.retained.localSubmission, 1);
  assert.deepEqual(report.retained.projectedCorrections, { imbueSlot: 1 });
  assert.deepEqual(report.retained.blocked, { WRONG_UPGRADE: 1 });
  assert.equal(report.historicalPureSubmit.baseline.missing, 1);
  assert.equal(report.historicalPureSubmit.paired.tokens.total, 48);
  assert.equal(report.pairedRequestBytes.release.bytes.total, 200);
  assert.equal(report.pairedRequestBytes.source.bytes.total, 140);
  assert.equal(report.newlyBlocked.source.noRecordedReply, 1);
  assert.doesNotMatch(JSON.stringify(report), /私有内容/);
});
