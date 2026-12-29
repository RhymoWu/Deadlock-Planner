import assert from 'node:assert/strict';
import test from 'node:test';
import { withServer } from './client.mjs';

const state = (client, extra = {}) => client.callTool({
  name: 'get_match_state', arguments: { atSec: 900, slot: 6, ...extra }
});
const purchase = (client, snapshotId, extra = {}) => client.callTool({
  name: 'simulate_purchase', arguments: { snapshotId, itemIds: [1378931225], noActive: false, ...extra }
});

test('MCP exposes six read-only tools and does not read ahead of the requested second', () =>
  withServer(async client => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [
      'compare_builds', 'get_item_statistics', 'get_match_state', 'get_player_build',
      'search_item_knowledge', 'simulate_purchase'
    ]);
    assert.ok(tools.every(t => t.annotations.readOnlyHint && !t.annotations.openWorldHint));
    assert.equal((await state(client, { atSec: 0 })).structuredContent.error, 'NO_FRAME');

    const { snapshotId, knowledgeId, ...publicFields } = (await state(client)).structuredContent;
    assert.match(knowledgeId, /^kb-6916-/);
    assert.deepEqual(publicFields, {
      slot: 6, gameSec: 899, heroId: 20, clientVersion: 6916, knowledgeVersion: 6916,
      compatibleOnly: false,
      mode: 'standard', itemIds: [2356412290, 710436191, 2971868509]
    });
    const first = (await purchase(client, snapshotId)).structuredContent;
    assert.equal(first.listTotal, 3200);
    assert.equal(first.activeSlots, 2);
    assert.equal(first.actualCost, null);
    const blocked = await purchase(client, snapshotId, { noActive: true });
    assert.equal(blocked.isError, true);
    assert.equal(blocked.structuredContent.error, 'FORBIDDEN_ACTIVE');
    const passive = await purchase(client, snapshotId, { itemIds: [805079544], noActive: true });
    assert.equal(passive.structuredContent.listTotal, 1600);
    assert.equal(passive.structuredContent.activeSlots, 1);
    assert.deepEqual((await purchase(client, snapshotId)).structuredContent, first);
  }));

test('MCP rejects private paths, untrusted inventories, invalid ranges and unpublished tools', () =>
  withServer(async client => {
    for (const extra of [{ path: 'settings.json' }, { matchId: 1 }, { slot: 13 }, { atSec: -1 }]) {
      assert.equal((await state(client, extra)).isError, true);
    }
    const { snapshotId } = (await state(client)).structuredContent;
    for (const extra of [{ items: [] }, { itemIds: [1, 2, 3, 4] }, { noActive: 'false' }]) {
      assert.equal((await purchase(client, snapshotId, extra)).isError, true);
    }
    await assert.rejects(client.callTool({ name: 'submit_recommendation', arguments: {} }), /not found/);
  }));

test('snapshot references expire after 16 newer snapshots and cannot cross connections', async () => {
  const prior = await withServer(async client => {
    const { snapshotId } = (await state(client)).structuredContent;
    let recent;
    for (let i = 0; i < 16; i++) recent = (await state(client)).structuredContent.snapshotId;
    assert.equal((await purchase(client, snapshotId)).structuredContent.error, 'INVALID_SNAPSHOT');
    assert.equal((await purchase(client, recent)).structuredContent.listTotal, 3200);
    return recent;
  });
  await withServer(async client => {
    assert.equal((await purchase(client, prior)).structuredContent.error, 'INVALID_SNAPSHOT');
  });
});
