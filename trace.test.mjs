import assert from 'node:assert/strict';
import test from 'node:test';
import { RunTree } from 'langsmith';
import { replay } from './replay.mjs';
import { withReplayTrace } from './trace.mjs';

test('LangSmith opens each child before the actual tool or clarification and filters its result', async t => {
  const create = t.mock.method(RunTree.prototype, 'createChild');
  const post = t.mock.method(RunTree.prototype, 'postRun', assert.fail);
  const patch = t.mock.method(RunTree.prototype, 'patchRun', assert.fail);
  function expectOpen(name) {
    const current = create.mock.calls.at(-1).result;
    assert.equal(current.name, name);
    assert.equal(current.end_time, undefined);
    assert.equal(current.parent_run.end_time, undefined);
  }
  let attempts = 0;
  const client = {
    async callTool({ name }) {
      expectOpen(name);
      const snapshotId = 'private';
      if (name === 'get_match_state') {
        return { structuredContent: { snapshotId, slot: 6, gameSec: 899, accountId: 'private' } };
      }
      if (++attempts === 1) return { isError: true, structuredContent: { error: 'FORBIDDEN_ACTIVE' } };
      return { structuredContent: { snapshotId, listTotal: 1600, activeSlots: 1, actualCost: null } };
    },
  };
  const { trace } = await replay(client, () => {
    expectOpen('clarify');
    return true;
  });
  assert.deepEqual(trace, {
    sdk: 'langsmith',
    name: 'replay_purchase',
    children: ['get_match_state', 'clarify', 'simulate_purchase', 'simulate_purchase'],
    gameSec: 899, noActive: true, blocked: true, resumed: true,
  });
  assert.equal(create.mock.callCount(), 4);
  assert.deepEqual(create.mock.calls.map(({ result }) => result.outputs), [
    { gameSec: 899 }, { noActive: true }, { blocked: true }, { blocked: false },
  ]);
  for (const { result } of create.mock.calls) {
    assert.equal(result.tracingEnabled, false);
    assert.equal(result.parent_run.name, trace.name);
    assert.deepEqual(result.inputs, {});
    assert.ok(result.end_time && result.parent_run.end_time);
  }
  assert.equal(post.mock.callCount(), 0);
  assert.equal(patch.mock.callCount(), 0);
});

test('LangSmith preview closes failed runs and omits raw errors and unknown step names', async t => {
  const create = t.mock.method(RunTree.prototype, 'createChild');
  await assert.rejects(withReplayTrace(run => run('private', assert.fail)), /UNKNOWN_TRACE_STEP/);
  assert.equal(create.mock.callCount(), 0);
  await assert.rejects(withReplayTrace(run => run('get_match_state', () => ({ gameSec: 'private' }))),
    /INVALID_TRACE_FIELDS/);
  const failure = new Error('private');
  await assert.rejects(withReplayTrace(run => run('simulate_purchase', () => { throw failure; })), failure);
  const last = create.mock.calls.at(-1).result;
  assert.deepEqual(last.outputs, { failed: true });
  assert.deepEqual(last.parent_run.outputs, { failed: true });
  assert.equal(last.error, undefined);
  assert.equal(last.parent_run.error, undefined);
  assert.ok(last.end_time && last.parent_run.end_time);
});
