import {historyFolder} from '../app/agent/profile-path.mjs';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { frame as decodeFrame } from '../app/frames.mjs';
import { readSeed } from '../app/knowledge/store.mjs';
import { referenceItems } from '../app/agent/live.mjs';

const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const slotNumber = n => integer(n, 1, 12);
const stat = (n, max = 9999) => integer(n, 0, max) ? n : null;
const mb = 1024 * 1024;

// Match directories can also contain live captures, partial writes and links.
// Use fixed filenames, regular files only, and no links in the selected tree.
function checkFile(path, max) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > max) throw Error('INVALID_FILE');
}
function read(dir, file, limit = 8 * mb) {
  const path = join(dir, file);
  checkFile(path, limit);
  return readFileSync(path, 'utf8');
}
function metadata(dir, file) {
  return JSON.parse(read(dir, file));
}

function cleanFrame(lib, version, roster, shot, players) {
  // Never fill missing features from post-game data. The roster is a guard
  // against a mismatched match, hero or slot, not a source of model input.
  const snap = decodeFrame({ ...shot, version, players: Object.fromEntries(players) });
  if (snap.players.length !== 12 || !snap.exactCatalog) return null;
  const rows = [];
  for (const p of snap.players) {
    if (!slotNumber(p.slot) || !integer(p.hero, 1, 100000) || !lib.heroes[p.hero] ||
        ![2, 3].includes(p.team) || !roster.some(r =>
          r.player_slot === p.slot && r.hero_id === p.hero && r.team + 2 === p.team)) return null;
    if (!Array.isArray(p.items) || p.items.length > 12 ||
        !p.items.every(item => integer(item, 1, 4294967295) && lib.items[item]) ||
        !p.eventItems.every(item => integer(item, 1, 4294967295))) return null;
    const levels = p.levels.map(n => integer(n, -1, 3) ? n : null);
    if (p.slot === shot.selfSlot && (levels.length !== 4 || levels.includes(null))) return null;
    rows.push({
      slot: p.slot, hero: p.hero, team: p.team, items: p.items, eventItems: p.eventItems, levels,
      level: stat(p.level, 100), kills: stat(p.kills), deaths: stat(p.deaths),
      assists: stat(p.assists), net: stat(p.net, 1000000), damage: stat(p.damage, 1000000),
    });
  }
  if (rows.filter(p => p.team === 2).length !== 6) return null;
  if (version !== lib.version && !referenceItems(lib, version, rows.find(p => p.slot === shot.selfSlot))) return null;
  return { sec: snap.sec, tick: snap.tick, version, selfSlot: shot.selfSlot, mode: 'standard', players: rows };
}

function sampleMatch(root, dirName, targets, lib) {
  const dir = join(root, dirName);
  if (!lstatSync(dir).isDirectory()) return null;
  const done = metadata(dir, 'done.json');
  if (String(done.matchId) !== dirName || !integer(done.duration, 1, 86400) ||
      done.duration < Math.max(...targets) || done.uniqueSlots !== 12) return null;
  const { id, selfSlot: slot, mode, version } = metadata(dir, 'broadcast-latest.json');
  if (String(id) !== dirName || !slotNumber(slot) || mode !== 'standard' ||
      !integer(version, lib.version, 1000000) || done.client !== version) return null;
  const match = metadata(dir, 'match.json');
  if (String(match.match_id) !== dirName || match.game_mode !== 1 ||
      match.duration_s !== done.duration || match.players?.length !== 12) return null;
  const catalog = join(root, 'catalog-' + version + '.json');
  if (lstatSync(catalog, { throwIfNoEntry: false })) checkFile(catalog, 32 * mb);
  const text = read(dir, 'broadcast.jsonl', 96 * mb);
  const candidates = new Map(), players = new Map();
  let session, highestTick = -1, highWater = -1;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const x = JSON.parse(line);
    if (x.version != null && x.version !== version) return null;
    if (x.session !== session) {
      players.clear();
      session = x.session;
      highestTick = -1;
    }
    if (x.player) {
      if (!slotNumber(x.player.slot) || !integer(x.tick, 0, 100000000)) return null;
      players.set(x.player.slot, x.player);
      highestTick = Math.max(highestTick, x.tick);
    }
    if (!x.snapshot || x.paused || x.warmup || x.estimatedClock || !Number.isFinite(x.gameSec) ||
        x.gameSec < 0 || x.gameSec > done.duration) continue;
    if (x.mode && x.mode !== 'standard' || x.selfSlot != null && x.selfSlot !== slot) return null;
    highWater = Math.max(highWater, x.gameSec);
    if (x.selfSlot !== slot || players.size !== 12 || !integer(x.tick, highestTick, 100000000)) continue;
    // Compare the unfloored broadcast clock before converting to integer HUD seconds.
    for (const t of targets) {
      if (highWater > t || t - x.gameSec > 30 || candidates.get(t)?.shot.gameSec > x.gameSec) continue;
      candidates.set(t, { shot: x, players: new Map(players) });
    }
  }
  if (candidates.size !== targets.length) return null;
  const rows = [];
  for (const targetSec of targets) {
    const { shot, players: frozen } = candidates.get(targetSec);
    const frame = cleanFrame(lib, version, match.players, shot, frozen);
    if (!frame || rows.some(r => r.frame.tick === frame.tick)) return null;
    rows.push({ targetSec, gameSec: shot.gameSec, version, exact: version === lib.version, slot, frame });
  }
  return { version, rows, gap: Math.max(...rows.map(r => r.targetSec - r.gameSec)) };
}

export function selectSamples({ root, count = 3, seconds = [360, 900, 1500] }) {
  if (typeof root !== 'string' || !isAbsolute(root) || /^[\\/]{2}/.test(root) ||
      !integer(count, 1, 100) || !Array.isArray(seconds) || !integer(seconds.length, 1, 100) ||
      new Set(seconds).size !== seconds.length || !seconds.every(t => integer(t, 1, 86400)))
    throw Error('INVALID_SAMPLE_OPTIONS');
  let names;
  try {
    if (!lstatSync(root).isDirectory()) throw Error();
    names = readdirSync(root).filter(name => /^[1-9]\d{6,10}$/.test(name)).sort();
  } catch { throw Error('MATCH_ROOT_UNAVAILABLE'); }
  const { lib } = readSeed(), previous = process.env.PLANNER_MATCH_DIR;
  const available = [];
  try {
    // catalogFor takes the local catalog directory through this variable.
    process.env.PLANNER_MATCH_DIR = root;
    for (const name of names) {
      try {
        const result = sampleMatch(root, name, seconds, lib);
        if (result) available.push(result);
      } catch { /* An incomplete or unusable match cannot substitute for a verified frame. */ }
    }
  } finally {
    if (previous === undefined) delete process.env.PLANNER_MATCH_DIR;
    else process.env.PLANNER_MATCH_DIR = previous;
  }
  if (available.length < count) throw Error('INSUFFICIENT_MATCHES_' + available.length);
  // Exact versions first. Rank compatible versions by coverage, then by lag.
  const coverage = version => available.filter(m => m.version === version).length;
  available.sort((a, b) => {
    if (a.version === lib.version && b.version === lib.version) return 0;
    if (a.version === lib.version || b.version === lib.version) return a.version === lib.version ? -1 : 1;
    return coverage(b.version) - coverage(a.version) || a.version - b.version || a.gap - b.gap;
  });
  return available.slice(0, count).flatMap(({ rows }, index) => {
    const game = 'G' + (index + 1);
    return rows.map(row => ({ id: game + '-' + row.targetSec, game, ...row }));
  });
}

if (import.meta.main) {
  const root = join(process.env.APPDATA, historyFolder, 'matches');
  const samples = selectSamples({ root });
  console.log(JSON.stringify(samples.map(({ id, version, exact, slot, frame, gameSec }) => ({
    id, version, exact, gameSec, sec: frame.sec, players: frame.players.length,
    slot, hero: frame.players.find(p => p.slot === slot).hero,
  })), null, 2));
}
