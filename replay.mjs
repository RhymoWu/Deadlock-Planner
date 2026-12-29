import './offline.mjs';
import { randomUUID } from 'node:crypto';
import {
  Command, END, interrupt, MemorySaver, START, StateGraph, StateSchema,
} from '@langchain/langgraph';
import { z } from 'zod';
import { withReplayTrace } from './trace.mjs';

// Pinned test inputs, not model recommendations.
const active = 1378931225;
const passive = 805079544;
const Replay = new StateSchema({
  atSec: z.int(),
  slot: z.int(),
  snapshotId: z.string().optional(),
  gameSec: z.int().optional(),
  noActive: z.boolean().optional(),
  blocked: z.boolean().optional(),
  purchase: z.object({
    listTotal: z.int(),
    activeSlots: z.int(),
    actualCost: z.null(),
  }).optional(),
});

// Only this integration probe routes graph tools through stdio.
export function replay(client, ask) {
  return withReplayTrace(run => runReplay(client, ask, run));
}

async function runReplay(client, ask, run) {
  const config = { configurable: { thread_id: randomUUID() } };
  const calls = [];
  function call(name, args) {
    return run(name, async () => {
      calls.push(name);
      const result = await client.callTool({ name, arguments: args });
      const data = result.structuredContent;
      if (result.isError || !data) throw new Error(data?.error ?? 'INVALID_TOOL_RESULT');
      return data;
    });
  }
  async function simulate(state, id) {
    const { snapshotId, noActive } = state;
    const row = await call('simulate_purchase', { snapshotId, itemIds: [id], noActive });
    if (row.snapshotId !== snapshotId) throw new Error('STALE_SNAPSHOT');
    return { listTotal: row.listTotal, activeSlots: row.activeSlots, actualCost: row.actualCost };
  }
  const graph = new StateGraph(Replay)
    .addNode('read', async ({ atSec, slot }) => {
      const row = await call('get_match_state', { atSec, slot });
      if (row.slot !== slot || row.gameSec > atSec) throw new Error('WRONG_FRAME');
      return { snapshotId: row.snapshotId, gameSec: row.gameSec };
    })
    .addNode('clarify', ({ gameSec }) => {
      // LangGraph re-enters this node on resume. Keep tool calls outside it.
      const noActive = interrupt({ gameSec, question: '是否排除主动装备？' });
      return { noActive };
    })
    .addNode('check', async state => {
      try {
        return { purchase: await simulate(state, active), blocked: false };
      } catch (error) {
        if (!state.noActive || error.message !== 'FORBIDDEN_ACTIVE') throw error;
        return { blocked: true };
      }
    })
    .addNode('alternative', async state => ({ purchase: await simulate(state, passive) }))
    .addEdge(START, 'read')
    .addEdge('read', 'clarify')
    .addEdge('clarify', 'check')
    .addConditionalEdges('check', state => state.blocked ? 'alternative' : END)
    .addEdge('alternative', END)
    .compile({ checkpointer: new MemorySaver() });

  const paused = await graph.invoke({ atSec: 900, slot: 6 }, config);
  const question = paused.__interrupt__?.[0]?.value;
  if (!question) throw new Error('EXPECTED_CLARIFICATION');
  const answer = await run('clarify', async () => {
    const value = await ask(question);
    if (typeof value !== 'boolean') throw new Error('INVALID_ANSWER');
    return value;
  });
  const done = await graph.invoke(new Command({ resume: answer }), config);
  if (!done.purchase || done.noActive !== answer || done.snapshotId !== paused.snapshotId) {
    throw new Error('RESUME_MISMATCH');
  }
  const { gameSec, noActive, blocked, purchase } = done;
  return { gameSec, noActive, blocked, purchase, calls };
}
