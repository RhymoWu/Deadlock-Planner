import { Client, RunTree } from 'langsmith';

// Keep the SDK transport disabled, including when the shell enables tracing.
const localClient = new Client({
  apiKey: 'offline',
  tracingMode: 'langsmith',
  tracingSamplingRate: 0,
  debug: false,
  fetchImplementation: async () => { throw new Error('OFFLINE_TRACE'); },
});

export async function withReplayTrace(execute) {
  const root = new RunTree({
    name: 'replay_purchase',
    project_name: 'offline-preview',
    client: localClient,
    tracingEnabled: false,
  });

  async function run(name, perform) {
    if (!['get_match_state', 'clarify', 'simulate_purchase'].includes(name)) {
      throw new TypeError('UNKNOWN_TRACE_STEP');
    }
    const child = root.createChild({ name, run_type: name === 'clarify' ? 'chain' : 'tool' });
    try {
      const value = await perform();
      if (name === 'get_match_state') {
        if (!Number.isSafeInteger(value.gameSec) || value.gameSec < 0) throw new TypeError('INVALID_TRACE_FIELDS');
        await child.end({ gameSec: value.gameSec });
      } else if (name === 'clarify') {
        if (typeof value !== 'boolean') throw new TypeError('INVALID_TRACE_FIELDS');
        await child.end({ noActive: value });
      } else {
        await child.end({ blocked: false });
      }
      return value;
    } catch (error) {
      // The exception stays in the application. Never attach tool payloads or free text.
      const blocked = name === 'simulate_purchase' && error?.message === 'FORBIDDEN_ACTIVE';
      await child.end(blocked ? { blocked: true } : { failed: true });
      throw error;
    }
  }

  try {
    const result = await execute(run);
    const { gameSec, noActive, blocked } = result;
    if (!Number.isSafeInteger(gameSec) || gameSec < 0 ||
        typeof noActive !== 'boolean' || typeof blocked !== 'boolean') {
      throw new TypeError('INVALID_TRACE_FIELDS');
    }
    // execute returns only after the graph has verified the resumed snapshot.
    await root.end({ gameSec, noActive, blocked, resumed: true });
    const trace = {
      sdk: 'langsmith',
      name: root.name,
      children: root.child_runs.map(child => child.name),
      ...root.outputs,
    };
    return { ...result, trace };
  } catch (error) {
    await root.end({ failed: true });
    throw error;
  }
}
