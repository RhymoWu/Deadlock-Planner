import './offline.mjs';
import { Client, RunTree } from 'langsmith';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { graphSteps, nodeNames, safeCode } from './eval-metrics.mjs';

const apiUrl = 'https://api.smith.langchain.com';
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const requireField = ok => { if (!ok) throw Error('INVALID_EXPORT_FIELD'); };
function count(v, max = 1000000) {
  requireField(Number.isSafeInteger(v) && v >= 0 && v <= max);
  return v;
}
function duration(v) {
  requireField(Number.isFinite(v) && v >= 0 && v <= 600000);
  return Math.round(v * 1000) / 1000;
}

// Stable opaque IDs for re-running an interrupted export of the same experiment.
function idFor(...parts) {
  const h = hash(parts);
  return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-');
}

export function preview(manifest, rows, project) {
  requireField(manifest.schema === 1 && manifest.promptVersion === 6 &&
    /^[a-f0-9-]{36}$/.test(manifest.experimentUid) && /^[A-Za-z0-9_-]{1,64}$/.test(project));
  const aliases = new Map(), ids = new Set(), requests = [];
  // Only the benchmark's categorical fields are traceable. Never import a
  // desktop trace or let the SDK inspect model messages or tool arguments.
  for (const row of rows) {
    requireField(['legacy','graph'].includes(row.engine) &&
      ['recommend','qa','update','draft','skill'].includes(row.task));
    requireField(typeof row.id === 'string' && Number.isSafeInteger(row.startedAt) &&
      row.startedAt >= Date.parse(manifest.created) - 1000 && row.startedAt <= Date.now() + 1000);
    if (!aliases.has(row.id)) aliases.set(row.id, aliases.size + 1);
    const inputs = { caseId: aliases.get(row.id), engine: row.engine, task: row.task, promptVersion: 6 };
    const outputs = {
      status: safeCode(row.status), validated: count(row.validated), published: count(row.published),
      rounds: count(row.rounds), tools: count(row.tools), toolErrors: count(row.toolErrors),
      repeatedReads: count(row.repeatedReads), ms: duration(row.ms), activeMs: duration(row.activeMs),
      waitMs: duration(row.waitMs),
    };
    if (row.transitions?.length) {
      requireField(Array.isArray(row.transitions) && row.transitions.length <= 256 &&
        row.transitions.every(name => graphSteps.has(name)));
      outputs.transitions = row.transitions.slice();
    }
    if (row.usage) Object.assign(outputs, { input: count(row.usage.input), output: count(row.usage.output),
      calls: count(row.usage.calls), pending: count(row.usage.pending) });
    const id = idFor(manifest.experimentUid, project, inputs.caseId, row.engine);
    requireField(!ids.has(id));
    ids.add(id);
    const root = new RunTree({ id, name: 'evaluate_' + row.engine, run_type: 'chain',
      project_name: project, tracingEnabled: false, inputs, outputs,
      start_time: row.startedAt, end_time: row.startedAt + Math.round(outputs.ms) });
    for (const [index, node] of row.nodes.entries()) {
      requireField(nodeNames.has(node.name));
      const at = row.startedAt + Math.round(duration(node.offsetMs));
      const ms = duration(node.durationMs);
      root.createChild({
        id: idFor(id, index), name: node.name,
        run_type: ['model','publish','clarify'].includes(node.name) ? 'chain' : 'tool',
        start_time: at, end_time: at + Math.round(ms), inputs: {},
        outputs: { ms, ...(node.code ? { code: safeCode(node.code) } : {}) },
      });
    }
    for (const run of [root, ...root.child_runs]) {
      requests.push({
        id: run.id, trace_id: root.id, dotted_order: run.dotted_order,
        ...(run === root ? {} : { parent_run_id: root.id }),
        name: run.name, run_type: run.run_type, project_name: project,
        start_time: run.start_time, end_time: run.end_time, inputs: run.inputs, outputs: run.outputs,
      });
    }
  }
  requireField(requests.length > 0);
  return { digest: hash(requests), cases: aliases.size, requests };
}

export async function exportExperiment({ dir, env = process.env, offline = false, send,
  request = fetch, timeout = 8000 }) {
  const project = env.PLANNER_LANGSMITH_PROJECT;
  if (send !== undefined && (offline || !project || !env.PLANNER_LANGSMITH_KEY?.trim() ||
      env.PLANNER_LANGSMITH_CONSENT !== 'yes')) throw Error('LANGSMITH_EXPORT_NOT_AUTHORIZED');
  const read = name => readFileSync(join(dir, name), 'utf8');
  const rows = read('runs.jsonl').trim().split(/\r?\n/).map(line => JSON.parse(line));
  requireField(JSON.parse(read('summary.json')).tasks === rows.length);
  const { digest, cases, requests } = preview(JSON.parse(read('manifest.json')), rows, project || 'offline-preview');
  const local = join(dir, 'langsmith');
  mkdirSync(local, { recursive: true });
  const file = join(local, 'preview.json');
  if (send === undefined) {
    writeFileSync(file, JSON.stringify(requests, null, 2) + '\n');
    return { mode: 'preview', cases, requests: requests.length, digest, sent: 0 };
  }
  if (send !== digest || !existsSync(file) || hash(JSON.parse(readFileSync(file, 'utf8'))) !== digest)
    throw Error('LANGSMITH_PREVIEW_REQUIRED');

  let current, sent = 0, skipped = 0;
  const client = new Client({
    apiUrl, apiKey: env.PLANNER_LANGSMITH_KEY, debug: false, timeout_ms: timeout, tracingMode: 'langsmith',
    tracingSamplingRate: 1, autoBatchTracing: false, omitTracedRuntimeInfo: true, hideMetadata: true,
    fetchImplementation: async (url, init) => {
      // Compare the final serialized SDK payload with the approved body. Any
      // additional metadata, altered destination or automatic SDK retry fails closed.
      const { project_name, ...body } = current;
      if (url !== apiUrl + '/runs' || init.method !== 'POST' ||
          !isDeepStrictEqual(JSON.parse(Buffer.from(init.body).toString()), { session_name: project_name, ...body }))
        throw Error('AbortError: UNAPPROVED_BODY');
      const signal = AbortSignal.timeout(timeout);
      try {
        const response = await request(url, {
          method: 'POST', body: init.body, redirect: 'error', signal,
          headers: { 'content-type': 'application/json', 'x-api-key': env.PLANNER_LANGSMITH_KEY },
        });
        if (!response.ok) throw Error('REJECTED');
        return response;
      } catch {
        throw Error(signal.aborted ? 'TimeoutError: EXPORT_TIMEOUT' : 'AbortError: EXPORT_FAILED');
      }
    },
  });
  for (const body of requests) {
    const marker = join(local, body.id + '.sent');
    if (existsSync(marker)) { skipped++; continue; }
    const lock = marker + '.lock';
    writeFileSync(lock, '', { flag: 'wx' });
    try {
      if (existsSync(marker)) { skipped++; continue; }
      current = body;
      await client.createRun({ ...body });
      writeFileSync(marker, digest, { flag: 'wx' });
      sent++;
    } finally { unlinkSync(lock); }
  }
  return { mode: 'send', cases, digest, sent, skipped };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      offline: { type: 'boolean' }, experiment: { type: 'string' }, send: { type: 'string' },
    } });
    if (!values.experiment || !/^[A-Za-z0-9_-]{1,72}$/.test(values.experiment)) throw Error('INVALID_EXPERIMENT');
    const dir = fileURLToPath(new URL('./.work/evals/' + values.experiment + '/', import.meta.url));
    console.log(await exportExperiment({ dir, offline: values.offline, send: values.send }));
  } catch (error) {
    console.error('导出未完成', error.code ?? (/^[A-Z_]+$/.test(error.message) ? error.message : 'EXPORT_FAILED'));
    process.exitCode = 2;
  }
}
