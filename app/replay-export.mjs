import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const format = 'deadlock-replay-v1';
const maxBytes = 32 * 1024 * 1024;
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const stat = (value, max = 9999) => integer(value, 0, max) ? value : null;

// Construct new values at every level. Never serialize a Session or raw collector object.
function exportPlayer(p) {
  const items = Array.isArray(p.items) && p.items.length <= 32 &&
    p.items.every(id => integer(id, 1, 4294967295)) ? [...p.items] : null;
  const levels = Array.isArray(p.levels) && p.levels.length === 4 ?
    Array.from(p.levels, value => integer(value, -1, 3) ? value : null) : null;
  return {
    slot: p.slot, hero: p.hero, team: stat(p.team, 4), items, levels,
    kills: stat(p.kills), deaths: stat(p.deaths), assists: stat(p.assists), net: stat(p.net, 1000000)
  };
}

function project(input) {
  if (!Array.isArray(input) || input.length > 18000) throw Error('INVALID_REPLAY');
  const frames = [];
  for (const frame of input) {
    if (!integer(frame?.sec, 0, 86400) || !Array.isArray(frame.players)) continue;
    const players = frame.players
      .filter(p => integer(p?.slot, 1, 12) && integer(p.hero, 1, 1000000))
      .map(exportPlayer);
    if (!players.length) continue;
    if (new Set(players.map(p => p.slot)).size !== players.length) throw Error('DUPLICATE_SLOT');
    frames.push({
      sec: frame.sec, version: integer(frame.version, 1, 1000000) ? frame.version : null,
      mode: frame.mode === 'draft' ? 'draft' : 'standard', players
    });
  }
  if (!frames.length) throw Error('EMPTY_REPLAY');
  return { format, frames: frames.sort((a, b) => a.sec - b.sec) };
}

export function buildReplayExport(session) {
  if (!['archive', 'sample'].includes(session?.source)) throw Error('REPLAY_ONLY');
  const payload = project(session.frames);
  if (Buffer.byteLength(JSON.stringify(payload)) > maxBytes) throw Error('REPLAY_TOO_LARGE');
  return payload;
}

export function replayExportSummary({ frames }) {
  const slots = new Set(frames.flatMap(f => f.players.map(p => p.slot)));
  return [
    `本场共 ${frames.length} 帧，覆盖第 ${frames[0].sec} 至 ${frames.at(-1).sec} 秒，包含 ${slots.size} 个玩家槽位。`,
    '导出对局秒数、版本、模式、槽位、英雄、队伍、装备、技能等级、击杀、阵亡、助攻和净资产。',
    '已去除账号、比赛号、真实时间、聊天、策略和密钥。对局特征仍可能用于识别比赛。',
    '文件保存在本机。外部 MCP 客户端可能把查询结果发给其模型服务，请只交给信任的客户端。'
  ].join('\n');
}

// The operator selects one file at process start. No tool accepts a path.
export function loadReplayExport(path) {
  try {
    if (!isAbsolute(path) || !/\.json$/i.test(path) || /^[\\/]{2}/.test(path)) throw Error();
    const info = lstatSync(path);
    if (!info.isFile() || info.size > maxBytes) throw Error();
    const payload = JSON.parse(readFileSync(path, 'utf8'));
    if (payload?.format !== format || !isDeepStrictEqual(payload, project(payload.frames))) throw Error();
    return payload;
  } catch {
    throw Error('INVALID_REPLAY_EXPORT');
  }
}
