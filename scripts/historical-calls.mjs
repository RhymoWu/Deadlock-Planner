import {historyFolder} from '../app/agent/profile-path.mjs';
// Node 24. Read only the 1.x local trace. Never construct Audit on the user's
// database because the application constructor creates tables and prunes rows.
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';

function assemble(runId,events){
  const of=type=>events.filter(row=>row.event===type);
  const start=of('run.started')[0],end=of('run.ended').at(-1),publication=of('decision.published')[0];
  const knowledge=of('knowledge.delivered')[0],overlays=of('overlay.frame');
  const numbered=new Map();
  let activeRound;
  for(const row of events){
    if(row.event==='model.requested')activeRound=row.round;
    // Older workers omitted the round on live.evidence and plan.validated.
    const round=row.round??(['live.evidence','plan.validated'].includes(row.event)?activeRound:null);
    if(!Number.isInteger(round))continue;
    if(!numbered.has(round))numbered.set(round,[]);
    numbered.get(round).push(row)
  }
  const rounds=[...numbered].sort(([a],[b])=>a-b).map(([round,events])=>({
    round,events,requested:events.find(e=>e.event==='model.requested'),
    completed:events.find(e=>e.event==='model.completed'),failed:events.find(e=>e.event==='model.failed'),
    tools:events.filter(e=>e.event==='tool.started'),
    validations:events.filter(e=>e.event==='plan.validated'),
    receipts:events.filter(e=>['tool.completed','tool.failed','tool.deferred'].includes(e.event))
  }));
  return {runId,start,end,gameSec:start.gameSec,at:start.at,hero:knowledge?.hero??null,
    slot:start.slot??null,knowledge,tools:of('tool.started'),rounds,events,validations:of('plan.validated'),
    receipts:rounds.flatMap(r=>r.receipts),decision:publication?.decision,publication,overlays,overlay:overlays[0]}
}

// In-memory interface for local replay only. Never print or export raw records.
export function records(file=path.join(process.env.APPDATA,historyFolder,'agent.sqlite')){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA query_only=ON');
    const rows=db.prepare(`
      SELECT seq,run,at,body FROM trace WHERE run IN (
        SELECT run FROM trace WHERE json_valid(body) AND json_extract(body,'$.event')='run.started'
          AND json_extract(body,'$.source')='auto' AND json_extract(body,'$.task')='recommend'
          AND json_extract(body,'$.provider')='deepseek'
      ) AND json_valid(body) ORDER BY seq`);
    const groups=new Map();
    for(const {seq,run,at,body} of rows.iterate()){
      if(!groups.has(run))groups.set(run,[]);
      groups.get(run).push({...JSON.parse(body),at,traceSeq:seq})
    }
    return [...groups].map(([run,events])=>assemble(run,events))
      .sort((a,b)=>b.at-a.at||b.start.traceSeq-a.start.traceSeq)
  }finally{db.close()}
}

const sum=values=>values.reduce((a,b)=>a+b,0);
function distribution(values){
  const sorted=values.filter(n=>Number.isFinite(n)&&n>=0).sort((a,b)=>a-b);
  const n=sorted.length;
  if(!n)return {n:0};
  return {n,mean:Math.round(sum(sorted)*100/n)/100,p50:sorted[Math.ceil(n*.5)-1],
    p95:sorted[Math.ceil(n*.95)-1],max:sorted.at(-1)}
}
function counts(values){
  const grouped=new Map();
  for(const code of values){
    const name=/^(?:[A-Z][A-Z0-9_]{0,48}|published|abstained)$/.test(code)?code:'UNKNOWN';
    grouped.set(name,(grouped.get(name)??0)+1)
  }
  return Object.fromEntries([...grouped].sort())
}
const elapsed=(r,event)=>event?.elapsedMs??(event?.at-r.start.at);
const confirmed=event=>event?.pending===false&&Number.isSafeInteger(event.used)&&event.used>0;
const hasCorrection=r=>r.events.some(e=>['tool.failed','tool.retry','reason.rewrite'].includes(e.event));
const hasLookup=r=>r.events.some(e=>e.event==='knowledge.returned');
function hasCitation({decision:d}){
  return [...(d.routes??[d]),...d.skill?[d.skill]:[]].some(row=>row.evidenceIds?.some(id=>/^k\d+$/.test(id)))
}

function metrics(group){
  const runs=group.length,published=group.filter(r=>r.end?.code==='published'&&r.decision);
  const hud=published.filter(r=>r.overlay),attempts=group.flatMap(r=>r.rounds.filter(q=>q.requested));
  const completed=attempts.filter(r=>r.completed),billed=completed.filter(r=>confirmed(r.completed));
  const usable=r=>r.rounds.length>0&&r.rounds.every(q=>q.requested&&confirmed(q.completed));
  const total=r=>sum(r.rounds.map(q=>q.completed.used));
  const failedTools=group.flatMap(r=>r.receipts.filter(t=>t.event==='tool.failed'));
  return {
    runs,published:published.length,publicationRate:Number((published.length/runs).toFixed(4)),
    outcomes:counts(group.map(r=>r.end?.code??'NO_END')),
    calls:{requested:attempts.length,completed:completed.length,failed:attempts.filter(q=>q.failed).length,
      confirmed:billed.length,unconfirmed:attempts.length-billed.length,confirmedTokens:sum(billed.map(q=>q.completed.used)),
      tokensPerConfirmedCall:distribution(billed.map(q=>q.completed.used)),
      tokensPerFullyBilledRun:distribution(group.filter(usable).map(total)),
      tokensPerFullyBilledPublication:distribution(published.filter(usable).map(total)),
      callsPerRun:distribution(group.map(r=>r.rounds.filter(q=>q.requested).length))},
    latencyMs:{toEnd:distribution(group.map(r=>elapsed(r,r.end))),
      toPublish:distribution(published.map(r=>elapsed(r,r.publication))),
      perCompletedModelCall:distribution(completed.map(q=>q.completed.durationMs)),
      modelTimePerPublication:distribution(published.filter(r=>r.rounds.length&&r.rounds.every(q=>Number.isFinite(q.completed?.durationMs)))
        .map(r=>sum(r.rounds.map(q=>q.completed.durationMs))))},
    hud:{publicationsWithFrame:hud.length,missing:published.length-hud.length,
      startToFirstFrameMs:distribution(hud.map(r=>r.overlay.at-r.start.at)),
      publishToFirstFrameMs:distribution(hud.map(r=>r.overlay.at-r.publication.at)),
      sendToFirstFrameMs:distribution(hud.map(r=>r.overlay.at-r.overlay.sentAt))},
    checks:{validated:group.filter(r=>r.validations.length).length,toolFailures:counts(failedTools.map(e=>e.code)),
      runsWithCorrection:group.filter(hasCorrection).length,publishedAfterCorrection:published.filter(hasCorrection).length,
      runsWithNormalization:group.filter(r=>r.events.some(e=>e.event==='tool.normalized')).length,
      publishedWithoutCorrection:published.filter(r=>!hasCorrection(r)).length,publishedWithLookup:published.filter(hasLookup).length,
      publishedWithLookupCitation:published.filter(hasCitation).length,
      publishedWithSkill:published.filter(r=>r.decision.skill||r.decision.kind==='skill').length}
  }
}

export function summarize(rows){
  const groups=new Map();
  for(const item of rows){
    const {model,promptVersion,schemaVersion}=item.start;
    const key=JSON.stringify({model:/^deepseek-[a-z0-9.-]{1,48}$/i.test(model)?model:'unknown',
      promptVersion:Number.isInteger(promptVersion)?promptVersion:null,
      schemaVersion:Number.isInteger(schemaVersion)?schemaVersion:null});
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item)
  }
  return {runs:rows.length,groups:[...groups].map(([key,group])=>({...JSON.parse(key),...metrics(group)}))}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(summarize(records()),null,2))}
  catch{console.error('无法读取 1.x 历史调用记录。');process.exitCode=1}
}
