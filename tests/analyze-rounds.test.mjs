import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeRounds } from '../scripts/analyze-rounds.mjs';

function call(tool, durationMs, used, traceSeq, failed = false) {
  return {
    requested: { traceSeq }, completed: { durationMs, used, pending: false },
    events: [], tools: [{ tool }], receipts: [{
      tool, traceSeq: traceSeq + 1, event: failed ? 'tool.failed' : 'tool.completed',
      code: failed ? 'PRIVATE' : undefined
    }]
  };
}
function success() {
  return {
    start: { promptVersion: 6, schemaVersion: 6, question: 'PRIVATE' },
    end: { code: 'published' }, decision: { reason: 'PRIVATE' },
    publication: { elapsedMs: 1000, traceSeq: 12 }, validations: [{ traceSeq: 7 }],
    rounds: [call('validate_plan', 600, 900, 5), call('submit_recommendation', 200, 100, 9)]
  };
}

test('submit uses separate time and token denominators, excluding partial and earlier-version traces', () => {
  const partial = success(), old = success(), rejected = success();
  partial.rounds[0].completed.pending = true;
  old.start.schemaVersion = 5;
  rejected.end.code = 'STALE_STATE';
  const r = analyzeRounds([partial, old, rejected, success()]);
  assert.deepEqual([r.runs, r.published, r.excludedIncomplete, r.complete.n], [3, 2, 1, 1]);
  assert.equal(r.pureSubmit.calls, 1);
  assert.equal(r.pureSubmit.ms.p95, 200);
  assert.equal(r.pureSubmit.publishMsPct, 20);
  assert.equal(r.pureSubmit.modelMsPct, 25);
  assert.equal(r.pureSubmit.tokensPct, 10);
  assert.equal(r.perRunSubmitPct.tokens.p50, 10);
});

test('a mixed, unvalidated or deferred final tool batch is not a pure submission', () => {
  const mixed = success(), early = success(), deferred = success();
  mixed.rounds.at(-1).tools.push({ tool: 'get_item_statistics' });
  early.validations[0].traceSeq = 10;
  deferred.rounds.at(-1).receipts[0].event = 'tool.deferred';
  const r = analyzeRounds([mixed, early, deferred]);
  assert.equal(r.complete.n, 3);
  assert.equal(r.pureSubmit.calls, 0);
  assert.equal(r.pureSubmit.tokensPct, null);
  assert.equal(analyzeRounds([]).complete.n, 0);
});

test('a double lookup uses one model round, failed and follow-up rounds stay distinct and anonymous', () => {
  const run = success();
  const lookup = call('search_item_knowledge', 80, 400, 1);
  lookup.tools.push({ tool: 'search_item_knowledge' });
  const failed = call('validate_plan', 110, 350, 3, true);
  failed.events.push({ event: 'reason.rewrite' });
  run.rounds.unshift(lookup, failed);
  const r = analyzeRounds([run, success()]);
  assert.equal(r.lookupRounds.calls, 1);
  assert.equal(r.correctionTriggered.ms.total, 110);
  assert.equal(r.immediatelyAfterCorrection.ms.total, 600);
  assert.equal(r.immediatelyAfterReasonRewrite.tokens.total, 900);
  assert.equal(r.immediatelyAfterOtherCorrection.calls, 0);
  assert.equal(r.byLookupAndCorrection.find(x => x.hasLookup && x.corrected).n, 1);
  assert.equal(r.byFailedTools.find(x => x.failures === '1').meanTokens, 1750);
  assert.equal(r.failedTools.OTHER, 1);
  assert.doesNotMatch(JSON.stringify(r), /PRIVATE/);
});
