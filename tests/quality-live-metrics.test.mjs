import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeLive} from '../scripts/quality-live-metrics.mjs';

const request = (tokens, patch = {}) => ({
  ms: 50, pending: false, tokens, input: tokens - 5, output: 5, hit: 0, miss: tokens - 5, ...patch,
});
function attempt(index, lane, patch = {}) {
  const requests = patch.requests ?? [request(100)];
  return {
    index, lane, known: index < 9, code: 'WRONG_EFFECT', status: 'published',
    hudMs: 100, elapsedMs: 105, requests, actualCalls: requests.length,
    quality: { legal: true, actionable: false, contextCue: true, mechanismCue: true, focusNamed: null },
    displayQuality: { legal: true, actionable: true, contextCue: true, mechanismCue: true, focusNamed: null },
    localTip: true, changedFirst: false, changedRank: false, changedReason: true, changedSkill: false,
    repairTarget: lane === 'repair' ? 'reason' : null, firstError: null, errors: [], ...patch,
  };
}

test('known 9 and other 18 repairs account for changes, failures and model vs HUD text separately', () => {
  const rows = Array.from({ length: 27 }, (_, i) => attempt(i, 'repair'));
  rows[2] = attempt(2, 'repair', { code: 'WRONG_UPGRADE', status: 'TIMEOUT', hudMs: null,
    firstError: 'WRONG_UPGRADE', errors: ['WRONG_UPGRADE', 'WRONG_UPGRADE'], requests: [request(31)] });
  rows[18] = attempt(18, 'repair', { repairTarget: 'plan', changedFirst: true, changedRank: true,
    changedSkill: null, localTip: false, hudMs: null });
  const save = structuredClone(rows);
  const { repair, usage, paired } = summarizeLive(rows);
  assert.deepEqual(rows, save);
  assert.equal(repair.known.attempted, 9);
  assert.equal(repair.known.published, 8);
  assert.equal(repair.other.attempted, 18);
  assert.equal(repair.other.displayed, 17);
  assert.equal(repair.published, 26);
  assert.equal(repair.quality.actionable.yes, 0);
  assert.equal(repair.quality.actionable.n, 26);
  assert.equal(repair.displayQuality.actionable.yes, 25);
  assert.equal(repair.localTip.yes, 25);
  assert.equal(repair.quality.focusNamed.rate, null);
  assert.equal(repair.known.firstErrors.WRONG_UPGRADE, 1);
  assert.equal(repair.known.errors.WRONG_UPGRADE, 2);
  assert.equal(repair.byCode.WRONG_UPGRADE.published, 0);
  assert.equal(repair.byTarget.reason.changes.changedFirst.yes, 0);
  assert.equal(repair.byTarget.plan.changes.changedFirst.yes, 1);
  assert.equal(repair.other.changes.changedSkill.n, 17);
  assert.equal(usage.confirmedTokens, 2631);
  assert.equal(repair.publishedMetrics.tokens.total, 2600);
  assert.equal(paired.strict, 0);
});

test('all charges include failed and partial tasks, never estimates or missing breakdowns', () => {
  const rows = [
    attempt(0, 'repair', { requests: [], actualCalls: 0, status: 'BUDGET_EXHAUSTED', hudMs: null }),
    attempt(1, 'before', { requests: [request(30),request(88888,{pending:true})] }),
    attempt(1, 'after', { requests: [request(40,{hit:null,ms:null})] }),
    attempt(2, 'after', { status: 'NETWORK', hudMs: null,
      requests: [request(12),{pending:false,tokens:0},{pending:false,tokens:null},{tokens:5000}] }),
    attempt(3, 'before', { actualCalls: 2, requests: [request(14)] }),
  ];
  const { usage, before, after, paired } = summarizeLive(rows);
  assert.equal(usage.calls, 9);
  assert.equal(usage.confirmed, 4);
  assert.equal(usage.pending, 1);
  assert.equal(usage.missing, 4);
  assert.equal(usage.complete, false);
  assert.equal(usage.confirmedTokens, 96);
  assert.equal(usage.perReceipt.hit.total, 0);
  assert.equal(usage.perReceipt.hit.n, 3);
  assert.equal(before.publishedMetrics.tokens.n, 0);
  assert.equal(after.publishedMetrics.modelMs.n, 0);
  assert.equal(paired.strict, 1);
  assert.equal(paired.afterMinusBefore.hudMs.n, 1);
  assert.equal(paired.afterMinusBefore.tokens.n, 0);
  assert.equal(paired.after.tokens.total, null);
  assert.equal(paired.afterMinusBefore.modelMs.n, 0);
});

test('strict pairs require both publications and frame receipts with no duplicate attempts', () => {
  const rows = [
    attempt(1,'before'),attempt(1,'after'),attempt(1,'before'),
    attempt(2,'after'),attempt(3,'before'),attempt(3,'after',{status:'abstained'}),
    attempt(4,'before',{hudMs:null}),attempt(4,'after'),attempt(-1,'after'),
    attempt(5,'before',{hudMs:0}),attempt(5,'after',{hudMs:85}),attempt(5,'repair'),
  ];
  const report = summarizeLive(rows);
  const { paired } = report;
  assert.equal(paired.indices, 5);
  assert.equal(paired.invalidIndexRows, 1);
  assert.equal(paired.duplicates, 1);
  assert.equal(paired.missingSide, 1);
  assert.equal(paired.bothPublished, 2);
  assert.equal(paired.missingHud, 1);
  assert.equal(paired.strict, 1);
  assert.equal(paired.afterMinusBefore.hudMs.total, 85);
  assert.equal(report.usage.confirmedTokens, 1200);
  assert.equal(report.before.usage.confirmedTokens, 500);
});

test('paired deltas are calculated per index, with metric-specific denominators and no raw content', () => {
  const secret = 'PRIVATE-DO-NOT-RETURN';
  const rows = [
    attempt(40010, 'before', {hudMs:500, requests:[request(100),request(80)]}),
    attempt(40011, 'after', {hudMs:100, quality:{legal:true,actionable:false}, requests:[request(90,{hit:null})]}),
    attempt(40010, 'after', {hudMs:200, quality:{legal:true,actionable:true,focusNamed:true}, requests:[request(150)]}),
    attempt(40011, 'before', {hudMs:100, quality:{legal:true,actionable:true}, requests:[request(120)]}),
    attempt(40012, 'repair', {status:secret, firstError:secret, code:secret, errors:[secret], reason:secret,
      quality:{itemIds:[40010],reason:secret}, requests:[request(30,{authorization:secret})]}),
  ];
  const report = summarizeLive(rows);
  const { before, after, afterMinusBefore: delta } = report.paired;
  assert.deepEqual(delta.hudMs, {n:2,total:-300,mean:-150,median:-150,p50:-300,p95:0});
  assert.equal(before.hudMs.p95, 500);
  assert.equal(after.hudMs.p95, 200);
  assert.equal(delta.calls.total, -1);
  assert.equal(delta.tokens.total, -60);
  assert.equal(delta.modelMs.total, -50);
  assert.equal(before.hit.n, 1);
  assert.equal(after.hit.n, 1);
  assert.equal(delta.hit.total, 0);
  assert.deepEqual(delta.quality.actionable,{n:2,gained:1,lost:1,rateDelta:0});
  assert.equal(delta.quality.focusNamed.n, 0);
  assert.equal(report.repair.byCode.OTHER.attempted, 1);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|40010|40011|40012|authorization|itemIds/);
});

test('empty results have no fabricated quality or time and invalid input never echoes row content', () => {
  const report = summarizeLive([]);
  assert.equal(report.usage.calls, 0);
  assert.equal(report.usage.confirmedTokens, 0);
  assert.equal(report.repair.publicationRate, null);
  assert.equal(report.before.publishedMetrics.hudMs.mean, null);
  assert.equal(report.paired.afterMinusBefore.calls.total, null);
  assert.throws(() => summarizeLive([{lane:'private',requests:[]}]), /^Error: INVALID_LIVE_METRIC_ROW$/);
});

test('agreement excludes absent slots, illegal decisions and unpaired rows without exposing IDs', () => {
  const trial = (index,lane,itemIds,skillSlot,legal=true) => attempt(index,lane,{quality:{legal,itemIds,skillSlot}});
  const report = summarizeLive([
    trial(1,'before',[991111,992222,993333],0), trial(1,'after',[991111,993333,992222],0),
    trial(2,'before',[992222],null), trial(2,'after',[992222],null),
    trial(3,'before',[991111],1), trial(3,'after',[992222],2),
    trial(4,'before',[991111],1), trial(4,'after',[992222],2,false),
    trial(5,'before',[991111],0),
  ]);
  assert.deepEqual(report.paired.sameFirst,{n:3,yes:2,rate:.6667});
  assert.deepEqual(report.paired.sameRank,{n:3,yes:1,rate:.3333});
  assert.deepEqual(report.paired.sameSkill,{n:2,yes:1,rate:.5});
  assert.doesNotMatch(JSON.stringify(report), /991111|992222|993333/);
});

test('independent review compares only published pairs with two completed checks', () => {
  const trial = (index,lane,commonCheck) => attempt(index,lane,{commonCheck});
  const report = summarizeLive([
    trial(1,'before','WRONG_EFFECT'),trial(1,'after',null),
    trial(2,'before',null),trial(2,'after','PRIVATE_TEXT'),
    trial(3,'before','WRONG_UPGRADE'),trial(3,'after',undefined),
    trial(4,'before',null),attempt(4,'after',{status:'TIMEOUT',commonCheck:null}),
  ]);
  assert.deepEqual(report.paired.afterMinusBefore.commonCheck,{n:2,missing:1,cleared:1,newFlags:1});
  assert.equal(report.paired.before.commonCheck.codes.WRONG_EFFECT,1);
  assert.equal(report.paired.before.commonCheck.codes.WRONG_UPGRADE,undefined);
  assert.equal(report.before.commonCheck.codes.WRONG_UPGRADE,1);
  assert.equal(report.after.commonCheck.missing,1);
  assert.equal(report.after.commonCheck.unflagged,1);
  assert.equal(report.after.commonCheck.codes.OTHER,1);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_TEXT/);
});
