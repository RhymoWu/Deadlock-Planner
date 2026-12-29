import {specs} from './contracts.mjs';

const toolNames=new Set(specs.map(t=>t.name));
const events=new Set([
  'run.started','model.requested','model.completed','model.failed','tool.started','tool.completed',
  'tool.failed','tool.deferred','tool.retry','graph.node','graph.completed','plan.validated','plan.submitted','decision.published',
  'clarification.requested','clarification.resumed','run.ended','overlay.frame'
]);
const status=new Set(['published','waiting_user','answered','abstained','TIMEOUT','NETWORK','STORAGE',
  'INVALID_ARGS','INVALID_EVIDENCE','INVALID_VALIDATION','FORBIDDEN_ACTIVE','STALE_STATE','LOOP_DETECTED',
  'CANCELLED','HTTP_429','HTTP_401','BUDGET_EXHAUSTED','WORKER_EXIT','DISABLED']);
const nodes=new Set(['model','tools','prepareQuestion','wait','resume','applyAnswer','validate','repair','submit']);
const inRange=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;

// This is the only desktop trace export. Raw SQLite rows stay inside the local inspector.
export function exportMetrics(rows){
  const ids=new Map(),result=[];
  for(const row of rows){
    if(!events.has(row.event)||typeof row.runId!=='string')continue;
    if(!ids.has(row.runId))ids.set(row.runId,ids.size+1);
    const out={run:ids.get(row.runId),event:row.event};
    if(['recommend','draft','skill','qa','update'].includes(row.task))out.task=row.task;
    if(['legacy','graph'].includes(row.engine))out.engine=row.engine;
    if(toolNames.has(row.tool))out.tool=row.tool;
    if(nodes.has(row.node))out.node=row.node;
    if(row.event==='graph.completed'&&Array.isArray(row.nodes)&&row.nodes.length<=24&&row.nodes.every(n=>nodes.has(n)))out.nodes=row.nodes;
    if(row.event==='run.started'){
      for(const k of ['fallback','workerReused'])if(typeof row[k]==='boolean')out[k]=row[k];
      if(inRange(row.workerWaitMs,20000))out.workerWaitMs=row.workerWaitMs
    }
    if(row.code)out.code=status.has(row.code)?row.code:'OTHER';
    for(const k of ['elapsedMs','durationMs','waitMs'])if(inRange(row[k],180000))out[k]=row[k];
    if(inRange(row.round,8))out.round=row.round;
    if(typeof row.pending==='boolean')out.pending=row.pending;
    if(row.event==='model.completed'&&!row.pending&&inRange(row.used,128000))out.tokens=row.used;
    result.push(out)
  }
  return {format:'deadlock-metrics-v1',runs:ids.size,events:result}
}
