import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { selectSamples } from '../scripts/live-samples.mjs';
import { catalogFor } from '../m0/collector/catalog.mjs';
import { readSeed } from '../app/knowledge/store.mjs';

const { lib } = readSeed();
const catalog = catalogFor(lib.version);

function makeRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'deadlock-samples-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function archive(root, name, edit = () => {}) {
  const dir = join(root, name);
  mkdirSync(dir);
  const players = Object.keys(lib.heroes).slice(0, 12).map((key, i) => ({
    hero: +key, slot: i + 1, team: i < 6 ? 2 : 3, levels: [3, 3, 3, 3],
    items: [], level: 8, kills: 1, deaths: 2, assists: 3, net: 1234, heroDamage: 987,
    skills: catalog.signatures.get(+key), upgrades: [65536,65536,65536,65536],
    accountId: 'PRIVATE', username: 'PRIVATE', path: 'PRIVATE', extra: { user: 'PRIVATE' },
  }));
  const shot = (tick, gameSec) => ({
    snapshot: true, tick, gameSec, selfSlot: 1, mode: 'standard', session: 'PRIVATE', at: 1777777777777,
  });
  const log = [
    ...players.map(player => ({ player, tick: 400, session: 'PRIVATE' })),
    shot(401, 359.9),
    { player: { ...players[0], kills: 42 }, tick: 402, session: 'PRIVATE' },
    shot(403, 360.01),
    shot(404, 899),
    shot(405, 1499.6),
  ];
  const done = { matchId: name, duration: 1510, uniqueSlots: 12, client: lib.version };
  const latest = { id: name, selfSlot: 1, version: lib.version, mode: 'standard' };
  const roster = { match_id: Number(name), duration_s: 1510, game_mode: 1,
    players: players.map(p => ({ player_slot: p.slot, hero_id: p.hero, team: p.team - 2, kills: 77 })) };
  edit({ done, latest, roster, log });
  for (const [filename, data] of Object.entries({
    'done.json': done, 'match.json': roster, 'broadcast-latest.json': latest,
  })) writeFileSync(join(dir, filename), JSON.stringify(data));
  const file = join(dir, 'broadcast.jsonl');
  writeFileSync(file, log.map(x => JSON.stringify(x)).join('\n') + '\n');
  return file;
}

test('sample selection reads the fractional broadcast clock, strips identity and leaves input unchanged', t => {
  const root = makeRoot(t);
  const previous = process.env.PLANNER_MATCH_DIR;
  const file = archive(root, '111111111', ({ log }) => { log[1].player.net = 'PRIVATE'; });
  const before = readFileSync(file);
  const result = selectSamples({ root, count: 1 });
  assert.deepEqual(result.map(r => r.id), ['G1-360','G1-900','G1-1500']);
  assert.deepEqual(result.map(r => r.gameSec), [359.9,899,1499.6]);
  assert.deepEqual(result.map(r => r.frame.players[0].kills), [1,42,42]);
  assert.equal(result[0].frame.players[1].net, null);
  assert.deepEqual(result[0].frame.players[0].levels, [0,0,0,0]);
  assert.equal(result[0].frame.tick, 401);
  assert.equal(result[0].frame.sec, 359);
  assert.ok(result.every(r => r.exact && r.frame.players.length === 12));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|111111111|1777777777777|account|username|path|session|matchId/i);
  assert.deepEqual(before, readFileSync(file));
  assert.equal(process.env.PLANNER_MATCH_DIR, previous);
});

test('missing identity, incomplete sessions, future data, invalid inventory and incorrect roster fail closed', t => {
  const root = makeRoot(t);
  const edits = [
    ({ latest }) => { latest.selfSlot = 2; },
    ({ log }) => { log[14].selfSlot = 2; },
    ({ roster }) => { roster.players[0].hero_id = 13; },
    ({ done }) => { done.matchId = 0; },
    ({ roster }) => { roster.game_mode = 4; },
    ({ log }) => { log[12].estimatedClock = true; },
    ({ log }) => { log[12].paused = true; },
    ({ log }) => { log[12].gameSec = 300; },
    ({ log }) => { log[12].session = 'reconnect'; },
    ({ log }) => { log[0].player.items = [99999999]; },
    ({ log }) => { log[5].tick = 900; },
    ({ log }) => { log[12].gameSec = 360.001; },
    ({ log }) => { log[2].player.team = null; },
  ];
  edits.forEach((edit, i) => archive(root, String(200000000 + i), edit));
  assert.throws(() => selectSamples({ root, count: 1 }), /INSUFFICIENT_MATCHES_0/);
  archive(root, '300000000');
  assert.throws(() => selectSamples({ root }), /INSUFFICIENT_MATCHES_1/);
  assert.equal(selectSamples({ root, count: 1, seconds: [360] }).length, 1);
  assert.throws(() => selectSamples({ root, seconds: [360,360] }), /INVALID_SAMPLE_OPTIONS/);
});
