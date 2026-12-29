import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createRetriever } from './app/knowledge/retrieve.mjs';
import { itemRows } from './app/knowledge/trends.mjs';
import { simulate } from './app/rules/paths.mjs';
import { investment } from './app/rules/purchase.mjs';

const object = z.strictObject;
const id = z.int().positive().max(4294967295);
const slot = z.int().min(1).max(12);
const handle = z.uuid();
const mode = z.enum(['standard', 'draft']);
const inventory = z.array(id).max(32).nullable();
const totals = object({ weapon: z.int(), vitality: z.int(), spirit: z.int() });
const binding = {
  snapshotId: handle, knowledgeId: z.string(), clientVersion: z.int().nullable(),
  knowledgeVersion: z.int(), compatibleOnly: z.boolean()
};
const route = {
  itemIds: z.array(id).min(1).max(3),
  imbueTarget: z.int().min(0).max(3).optional()
};
const constraints = { noActive: z.boolean(), allowReference: z.boolean().optional() };
const purchase = {
  steps: z.array(object({
    id, listPrice: z.int(), consumed: z.array(id), remaining: z.int()
  })).max(3),
  before: totals, after: totals, activeSlots: z.int(), listTotal: z.int(),
  actualCost: z.null(), assumptions: z.string()
};
const evidence = object({
  evidenceId: z.string(), entityId: z.string(), source: z.string(), name: z.string(),
  excerpt: z.string(), applicability: z.string(), clientVersion: z.int()
});
const statistic = object({
  evidenceId: z.string(), itemId: id, name: z.string(), averageBuySec: z.int(),
  samples: z.int(), lowSample: z.boolean(), winRatePct: z.number(), deltaPoints: z.number().nullable()
});

export function registerReplayTools(server, frames, { lib, index }, market) {
  const search = createRetriever(lib, index);
  const snapshots = new Map();
  const annotations = { readOnlyHint: true, openWorldHint: false };
  const fail = error => ({ isError: true, structuredContent: { error } });

  server.registerTool('get_match_state', {
    description: '读取指定槽位在目标秒数或之前的最后一帧。请检查实际 gameSec。快照仅在本连接最近 16 次成功读取中有效。',
    annotations,
    inputSchema: object({ atSec: z.int().min(0).max(86400), slot }),
    outputSchema: object({ ...binding, slot, gameSec: z.int(), heroId: id, mode, itemIds: inventory })
  }, ({ atSec, slot }) => {
    if (atSec < frames[0].sec) return fail('NO_FRAME');
    const frame = frames.findLast(f => f.sec <= atSec && f.players.some(p => p.slot === slot));
    if (!frame) return fail('UNKNOWN_SLOT');
    const me = frame.players.find(p => p.slot === slot);
    const snapshotId = randomUUID();
    const ref = {
      snapshotId, knowledgeId: lib.knowledgeId, clientVersion: frame.version,
      knowledgeVersion: lib.version, compatibleOnly: frame.version !== lib.version
    };
    if (snapshots.size >= 16) snapshots.delete(snapshots.keys().next().value);
    snapshots.set(snapshotId, { me, ref, mode: frame.mode });
    return { structuredContent: {
      ...ref, slot, gameSec: frame.sec, heroId: me.hero, mode: frame.mode, itemIds: me.items
    } };
  });

  function tool(name, description, input, output, run) {
    server.registerTool(name, {
      description, annotations,
      inputSchema: object({ snapshotId: handle, ...input }),
      outputSchema: object({ ...binding, ...output })
    }, args => {
      const snapshot = snapshots.get(args.snapshotId);
      if (!snapshot) return fail('INVALID_SNAPSHOT');
      const result = run(snapshot, args);
      if (result.error) return fail(result.error);
      return { structuredContent: { ...snapshot.ref, ...result } };
    });
  }

  tool('get_player_build', '读取快照中的技能等级、已有装备与投入。背包不完整时不推算投入。', {}, {
    itemIds: inventory, levels: z.array(z.int().min(-1).max(3).nullable()).length(4).nullable(),
    categoryTotals: totals.nullable(), activeSlots: z.int().nullable(), unknownItemIds: z.array(id)
  }, ({ me }) => {
    const unknownItemIds = (me.items ?? []).filter(id => !lib.items[id]);
    const known = me.items !== null && !unknownItemIds.length;
    return {
      itemIds: me.items, levels: me.levels, unknownItemIds,
      categoryTotals: known ? investment(lib, me.items) : null,
      activeSlots: known ? me.items.filter(id => lib.items[id].active).length : null
    };
  });

  tool('search_item_knowledge', '从内置资料检索实体和机制。返回有版本和适用范围的证据。', {
    query: z.string().trim().min(1).max(160),
    scope: z.enum(['item', 'hero', 'skill', 'scenario', 'rule', 'all']).optional(),
    topK: z.int().min(1).max(5).optional()
  }, { hits: z.array(evidence).max(5), missing: z.array(z.string()) }, ({ ref }, { query, scope, topK }) => {
    const { hits, missing } = search({ query, scope, topK, version: ref.clientVersion ?? -1 });
    return { hits: hits.map(({ evidenceId, entityId, source, name, excerpt, applicability, clientVersion }) =>
      ({ evidenceId, entityId, source, name, excerpt, applicability, clientVersion })), missing };
  });

  tool('get_item_statistics', '标准模式历史样本。timing 查询使用该英雄的数据，against 查询对阵该英雄的数据。', {
    view: z.enum(['timing', 'against']), heroId: id, itemIds: z.array(id).min(1).max(8).optional()
  }, {
    window: z.tuple([z.int(), z.int()]), warning: z.string(), hits: z.array(statistic).max(8)
  }, ({ mode }, { view, heroId, itemIds }) => {
    if (mode !== 'standard') return { error: 'INVALID_MODE' };
    const rows = itemRows(market, lib, heroId, view === 'against')
      .filter(row => itemIds ? itemIds.includes(row.id) : row.n >= 200)
      .sort((a, b) => b.n - a.n).slice(0, 8);
    if (!rows.length) return { error: 'NO_STATISTICS' };
    return {
      window: [market.start, market.end],
      warning: '观察性购买者胜率，非本局胜率或装备因果收益。差值为相对该装备总体的百分点差。',
      hits: rows.map(({ id, sec, n, rate, delta }) => ({
        evidenceId: ['stats', market.start, market.end, view, heroId, id].join(':'),
        itemId: id, name: lib.items[id].name, averageBuySec: sec, samples: n,
        lowSample: n < 200, winRatePct: rate, deltaPoints: delta
      }))
    };
  });

  function simulateRoutes(run) {
    return ({ me, ref, mode }, args) => {
      if (mode !== 'standard') return { error: 'INVALID_MODE' };
      if (ref.compatibleOnly && !args.allowReference) return { error: 'VERSION_MISMATCH' };
      // Do not allow a missing skill level to compare as an unlocked level zero.
      const player = { items: me.items, levels: me.levels?.map(level => level ?? -1) };
      return run(args, candidate => simulate(lib, { me: player, noActive: args.noActive },
        candidate.itemIds, candidate.imbueTarget));
    };
  }
  const versionHint = '版本不匹配时须明确允许使用参考资料（allowReference）。';
  tool('simulate_purchase', '模拟购买 1–3 件装备，实付金额未知。' + versionHint,
    { ...route, ...constraints }, purchase, simulateRoutes((args, evaluate) => evaluate(args)));

  tool('compare_builds', '基于同一快照逐条模拟 2–4 条独立路线。' + versionHint, {
    ...constraints, routes: z.array(object(route)).min(2).max(4)
  }, {
    rows: z.array(z.union([object(purchase), object({ error: z.string(), step: z.int() })])).min(2).max(4),
    unknown: z.array(z.string())
  }, simulateRoutes(({ routes }, evaluate) => ({
    rows: routes.map(evaluate), unknown: ['DPS', '实际支付', '胜率收益']
  })));
}
