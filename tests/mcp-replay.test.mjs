import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { buildReplayExport, loadReplayExport, replayExportSummary } from '../app/replay-export.mjs';
import { readSeed } from '../app/knowledge/store.mjs';
import { createRetriever } from '../app/knowledge/retrieve.mjs';
import { itemRows, unpackTrends } from '../app/knowledge/trends.mjs';
import { simulate } from '../app/rules/paths.mjs';
import { withServer } from '../client.mjs';

const active = 1378931225, passive = 805079544, imbue = 84321454;
const call = (client, name, args) => client.callTool({ name, arguments: args });
const samplePlayer = { slot: 6, hero: 20, items: [2356412290, 710436191, 2971868509], levels: [0, 3, 2, 0] };

function saveReplay(t, payload) {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-'));
  const file = join(dir, '回放 demo.json');
  writeFileSync(file, JSON.stringify(payload));
  t.after(() => { unlinkSync(file); rmdirSync(dir); });
  return file;
}

test('export projects only the chosen archive or sample and rejects modified input', t => {
  const session = {
    source: 'archive', id: 'SECRET', store: { key: 'SECRET' },
    frames: [{ sec: 15, version: 6916, at: 123456789, players: [
      { ...samplePlayer, steamId: 'SECRET', name: 'SECRET', accountId: 'SECRET', rawItems: ['SECRET'] }
    ] }]
  };
  const payload = buildReplayExport(session);
  assert.doesNotMatch(JSON.stringify(payload), /SECRET|123456789|accountId|steamId|rawItems/);
  assert.match(replayExportSummary(payload), /外部 MCP 客户端/);
  assert.deepEqual(buildReplayExport({ ...session, source: 'sample' }), payload);
  assert.deepEqual(loadReplayExport(saveReplay(t, payload)), payload);
  for (const source of ['live', 'draft', 'demo']) {
    assert.throws(() => buildReplayExport({ ...session, source }), /REPLAY_ONLY/);
  }
  assert.throws(() => loadReplayExport('relative.json'), /INVALID_REPLAY_EXPORT/);
  const tampered = structuredClone(payload);
  tampered.frames[0].players[0].accountId = 123;
  assert.throws(() => loadReplayExport(saveReplay(t, tampered)), /INVALID_REPLAY_EXPORT/);
  const invalid = structuredClone(payload);
  invalid.frames[0].players[0].items = ['SECRET'];
  assert.throws(() => loadReplayExport(saveReplay(t, invalid)), /INVALID_REPLAY_EXPORT/);
});

test('stdio replay is pinned to one file, handles sparse slots and gates reference-only simulations', async t => {
  const payload = buildReplayExport({ source: 'archive', frames: [
    { sec: 20, version: 7000, players: [{ ...samplePlayer, levels: [null, 3, 2, 0] }] },
    { sec: 22, version: 7000, players: [{ ...samplePlayer, slot: 1 }] },
    { sec: 25, version: 7000, players: [{ ...samplePlayer, items: null }] },
    { sec: 26, version: 7000, players: [{ ...samplePlayer, items: [4294967295] }] }
  ] });
  const client = new Client({ name: 'local-replay-test', version: '1' });
  const file = saveReplay(t, payload);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../server.mjs', import.meta.url)), '--replay', file]
  });
  try {
    await client.connect(transport);
    const state = async atSec => (await call(client, 'get_match_state', { atSec, slot: 6 })).structuredContent;
    const first = await state(24);
    assert.equal(first.gameSec, 20);
    assert.equal(first.clientVersion, 7000);
    assert.equal(first.compatibleOnly, true);
    const purchase = async extra => (await call(client, 'simulate_purchase', {
      snapshotId: first.snapshotId, itemIds: [passive], noActive: false, ...extra
    })).structuredContent;
    assert.equal((await purchase()).error, 'VERSION_MISMATCH');
    assert.equal((await purchase({ allowReference: true })).listTotal, 1600);
    assert.equal((await purchase({ allowReference: true, itemIds: [imbue], imbueTarget: 0 })).error, 'NEED_IMBUE_TARGET');
    const lookup = await call(client, 'search_item_knowledge', { snapshotId: first.snapshotId, query: '武器防护' });
    assert.match(lookup.structuredContent.hits[0].applicability, /未核实/);
    for (const sec of [25, 26]) {
      const { snapshotId } = await state(sec);
      const build = await call(client, 'get_player_build', { snapshotId });
      assert.equal(build.structuredContent.categoryTotals, null);
      assert.equal((await purchase({ snapshotId, allowReference: true })).error, 'UNKNOWN_INVENTORY');
    }
  } finally {
    await client.close();
  }
});

test('MCP retrieval, statistics and candidate simulations agree with local rules', () =>
  withServer(async client => {
    const { lib, index } = readSeed();
    const market = unpackTrends(new URL('../app/trends.gz', import.meta.url));
    const state = await call(client, 'get_match_state', { atSec: 900, slot: 6 });
    const { snapshotId } = state.structuredContent;
    const bound = (name, args = {}) => call(client, name, { snapshotId, ...args });
    const build = (await bound('get_player_build')).structuredContent;
    assert.deepEqual(build.levels, samplePlayer.levels);
    assert.deepEqual(build.categoryTotals, { weapon: 8000, spirit: 1600, vitality: 0 });
    const query = { scope: 'item', query: '铜皮铁骨', topK: 2 };
    const result = await bound('search_item_knowledge', query);
    const hits = createRetriever(lib, index)(query).hits;
    assert.deepEqual(result.structuredContent.hits.map(h => h.evidenceId), hits.map(h => h.evidenceId));
    for (const view of ['timing', 'against']) {
      const stats = await bound('get_item_statistics', { heroId: 20, view, itemIds: [active] });
      const row = itemRows(market, lib, 20, view === 'against').find(r => r.id === active);
      const [hit] = stats.structuredContent.hits;
      assert.deepEqual(stats.structuredContent.window, [market.start, market.end]);
      assert.equal(hit.samples, row.n);
      assert.equal(hit.winRatePct, row.rate);
    }
    const routes = [{ itemIds: [active] }, { itemIds: [passive] }, { itemIds: [imbue], imbueTarget: 0 }];
    const response = await bound('compare_builds', { routes, noActive: false });
    assert.deepEqual(response.structuredContent.rows, routes.map(r =>
      simulate(lib, { me: samplePlayer, noActive: false }, r.itemIds, r.imbueTarget)));
    const constrained = await bound('compare_builds', { routes, noActive: true });
    assert.equal(constrained.structuredContent.rows[0].error, 'FORBIDDEN_ACTIVE');
    assert.equal(constrained.structuredContent.rows[1].actualCost, null);
    for (const [tool, invalid] of [
      ['search_item_knowledge', { ...query, scope: 'patch' }],
      ['search_item_knowledge', { ...query, topK: 6 }],
      ['get_item_statistics', { heroId: 20, view: 'live' }],
      ['get_player_build', { slot: 2 }],
      ['compare_builds', { routes: [{ itemIds: [active], items: [] }, routes[1]], noActive: false }]
    ]) {
      assert.equal((await bound(tool, invalid)).isError, true);
    }
  }));
