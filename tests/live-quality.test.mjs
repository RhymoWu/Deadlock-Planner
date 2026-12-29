import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { quality, compareQuality } from '../scripts/live-quality.mjs';

const { lib } = JSON.parse(gunzipSync(readFileSync(new URL('../app/seed.gz', import.meta.url))));
const me = { slot: 1, team: 2, hero: 1, items: [1548066885], levels: [0, 1, 2, 3] };
const ctx = {
  me, players: [me, { slot: 2, team: 3, hero: 13 }], noActive: false,
  trends: { against: [{ slot: 2, heroId: 13 }] }, question: 'PRIVATE'
};
const active = 1378931225, passive = 805079544, magazine = 2356412290;
const skill = { kind: 'skill', slot: 2, targetLevel: 3, action: 'direction' };
const build = (reason, ids = [active, passive, magazine]) => ({
  kind: 'build', reason, skill, routes: ids.map(id => ({ steps: [id] }))
});
const assess = (decision, options = {}) => quality({ lib, ctx: { ...ctx, ...options }, decision });

test('valid choices can have weak reasons and comparisons preserve distinct denominators', () => {
  const a = assess(build('提高战斗表现。PRIVATE'));
  const b = assess(build('岚梦开大时再开铜皮铁骨挡子弹。'));
  assert.equal(a.legal, true);
  assert.equal(b.legal, true);
  assert.doesNotMatch(JSON.stringify([a, b]), /PRIVATE|岚梦|开大/);
  assert.deepEqual(compareQuality(a, b), {
    paired: true, sameFirst: true, sharedPicks: 3, sameSkill: true,
    delta: { actionable: 1, mechanismCue: 1, contextCue: 1, focusNamed: 1 }
  });
  assert.equal(compareQuality(b, a).delta.actionable, -1);
});

test('only the top item, an actual consumed component and enemies on this roster count', () => {
  const a = assess(build('升级扩容弹匣，对枪时少换弹。', [magazine, active]));
  const b = assess(build('升级扩容弹匣，对枪时少换弹。', [active, magazine, passive]));
  assert.equal(a.mechanismCue, true);
  assert.equal(a.contextCue, true);
  assert.equal(b.mechanismCue, false);
  assert.equal(b.contextCue, false);
  assert.equal(compareQuality(a, b).sharedPicks, 2);
  assert.equal(compareQuality(a, b).sameFirst, false);
  const ally = assess(build('岚梦开大时再开铜皮铁骨挡子弹。'), {
    players: [me, { slot: 2, team: 2, hero: 13 }]
  });
  assert.equal(ally.contextCue, false);
  assert.equal(ally.focusNamed, null);
  assert.equal(compareQuality(a, ally).delta.focusNamed, null);
});

test('no recommendation, skill-only, and infeasible builds cannot win or lose reason comparisons', () => {
  const a = assess(build('对枪时开盾反打。'));
  assert.equal(assess(null).legal, null);
  assert.equal(assess(skill).legal, true);
  const blocked = assess(build('挡子弹'), { noActive: true });
  const duplicate = assess(build('挡子弹', [active, active]));
  const maxed = assess({ ...build('挡子弹'), skill: { ...skill, slot: 3 } });
  const locked = assess({ ...build('挡子弹'), routes: [{ steps: [84321454], imbueTarget: 0 }] },
    { me: { ...me, levels: [null, 1, 2, 3] } });
  for (const row of [blocked, duplicate, maxed, locked]) {
    assert.equal(row.legal, false);
    assert.equal(row.actionable, null);
  }
  for (const row of [assess(null), assess(skill), blocked, duplicate, maxed, locked]) {
    const pair = compareQuality(a, row);
    assert.equal(pair.paired, false);
    assert.equal(pair.sameFirst, null);
    assert.ok(Object.values(pair.delta).every(v => v === null));
  }
});
