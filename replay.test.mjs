import assert from 'node:assert/strict';
import test from 'node:test';
import { replay } from './replay.mjs';
import { withServer } from './client.mjs';

test('real graph resumes once on the same MCP snapshot for both answers', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', assert.fail);
  await withServer(async client => {
    for (const noActive of [true, false]) {
      let questions = 0;
      const result = await replay(client, ({ gameSec }) => {
        questions++;
        assert.equal(gameSec, 899);
        return noActive;
      });
      assert.equal(questions, 1);
      assert.equal(result.trace.resumed, true);
      assert.equal(result.blocked, noActive);
      assert.deepEqual(result.purchase, {
        listTotal: noActive ? 1600 : 3200, activeSlots: noActive ? 1 : 2, actualCost: null,
      });
      assert.deepEqual(result.calls, ['get_match_state', 'simulate_purchase',
        ...(noActive ? ['simulate_purchase'] : [])]);
      assert.deepEqual(result.trace.children, ['get_match_state', 'clarify', ...result.calls.slice(1)]);
    }
  });
  assert.equal(fetch.mock.callCount(), 0);
});

test('an invalid answer or snapshot stops the replay without trying a second candidate', async () => {
  const seen = [];
  const client = {
    async callTool({ name }) {
      seen.push(name);
      return name === 'get_match_state'
        ? { structuredContent: { snapshotId: 'a', slot: 6, gameSec: 899 } }
        : { isError: true, structuredContent: { error: 'INVALID_SNAPSHOT' } };
    },
  };
  await assert.rejects(replay(client, () => 'false'), /INVALID_ANSWER/);
  assert.deepEqual(seen, ['get_match_state']);
  seen.length = 0;
  await assert.rejects(replay(client, () => true), /INVALID_SNAPSHOT/);
  assert.deepEqual(seen, ['get_match_state', 'simulate_purchase']);
});
