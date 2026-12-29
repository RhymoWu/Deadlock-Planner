import {historyFolder} from '../app/agent/profile-path.mjs';
// Run from v2 with Electron. Only --live can load a credential or use the network.
import '../offline.mjs';
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCredential, lane, paint } from './deepseek-desktop.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { loadBuilds } from './live-builds.mjs';
import { selectSamples } from './live-samples.mjs';
import { quality } from './live-quality.mjs';
import { model, limits, Meter, question, inspectRequest, fingerprint, newSession,
  benchmarkMode, pairLabels, scenarioFingerprint,
  fixture, summarizePairs, sum } from './deepseek-pairs.mjs';

const {valid,live,history,optimized}=benchmarkMode(process.argv.slice(2));
const labels=pairLabels(optimized);
const work=fileURLToPath(new URL('../.work/',import.meta.url));
fs.mkdirSync(work,{recursive:true});
const profile=fs.mkdtempSync(path.join(work,'ab-electron-'));
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
const root=path.join(process.env.APPDATA,historyFolder,'matches');
process.env.PLANNER_MATCH_DIR=root;
const request=globalThis.fetch;
const deny=()=>{throw Error('NO_NETWORK')};
globalThis.fetch=deny;
const prefix=optimized?'deepseek-optimized-':'deepseek-';
const output=path.join(work,prefix+(live?'paid.json':history?'history.json':'check.json'));
const journal=path.join(work,prefix+'paid.jsonl');
const report={mode:live?'deepseek-live':history?'offline-replayed-requests-and-waits':'offline-fixture',hashes:{},model:live?model:null,
  limits:live?limits:null,source:history?'exact historical contexts':'standard broadcast snapshots, no personal history',
  timing:'controller.start to overlay double requestAnimationFrame, excludes trigger schedule',
  pairs:[]};
if (optimized) {
  report.comparison='Released auto graph vs optimized auto graph. Same input digest, roster and legal choices. Request bodies may differ.';
  report.bytes='UTF-8 JSON of {messages,tools}';
  if (history) report.replay='Reused historical choices and waits. The optimized graph skips the final submission wait. No new online token or latency measurement.';
}
const safeCode=e=>/^[A-Z][A-Z_0-9]{1,50}$/.test(e?.message)?e.message:'BENCH_FAILED';
const writeReport=()=>{
  report.summary=summarizePairs(report.pairs,live,optimized);
  fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
};

// Select across the chronological list of publications reproducible on BOTH
// releases. The separate all-history report includes rejections and exclusions.
async function timedSamples(builds) {
  const {rebuildHistory}=await import('./rebuild-history.mjs');
  const {prepareRecord,replay}=await import('./replay-auto-history.mjs');
  const {runOne}=optimized?await import('./bench-coach-optimizations.mjs'):{};
  const pass=[];
  for (const item of rebuildHistory().reverse()) {
    try {item.replies=prepareRecord(item.record)}
    catch {continue}
    const a=await replay(builds[labels[0]],item,false);
    if (a.status!=='published') continue;
    const b=optimized?await runOne(builds.optimized,item,true):await replay(builds.graph,item,false);
    if (b.status!=='published'||!isDeepStrictEqual(a.decision,b.decision)||
        !item.record.rounds.every(q=>q.completed.pending===false&&Number.isFinite(q.completed.durationMs)&&
          q.completed.durationMs>=0&&Number.isSafeInteger(q.completed.used)&&q.completed.used>0)) continue;
    if (optimized) {
      if (b.submissions!==1||b.replayed.length!==item.replies.length-1) continue;
      item.optimizedReplies=b.replayed;
      item.projections=b.projections;
    }
    pass.push(item);
  }
  if (pass.length<9) throw Error('INSUFFICIENT_REPLAYS');
  report.reproducible=pass.length;
  return Array.from({length:9},(_,i)=>{
    const item=pass[Math.floor((i+.5)*pass.length/9)];
    return {...item,id:'R'+(i+1),version:item.frame.version};
  });
}

async function historyPayload(sample,n,body,signal,local) {
  const round=sample.record.rounds[n-1];
  const message=structuredClone((local?sample.optimizedReplies:sample.replies)[n-1]);
  if (!round||!message||message.tool_calls.some(c=>!body.tools.some(t=>t.function.name===c.function.name)))
    throw Error('HISTORY_ROUND_MISMATCH');
  if (!local&&n===sample.replies.length) {
    const {validationRef,digest}=JSON.parse(body.messages[1].content);
    if (!validationRef||!digest||body.tools[0].function.name!=='submit_recommendation')
      throw Error('HISTORY_VALIDATION_MISMATCH');
    message.tool_calls[0].function.arguments=JSON.stringify({validationRef,digest});
  }
  await sleep(round.completed.durationMs,undefined,{signal});
  return {usage:{total_tokens:round.completed.used},choices:[{message}]};
}
const meter=new Meter(book=>{
  fs.appendFileSync(journal,JSON.stringify(book)+'\n',{flush:true});
  report.meter={...book};
});
let stop,ownsJournal=false;

async function trial(lane,sample,pair) {
  const {agent,audit,hud,build}=lane;
  const local=build.label==='optimized';
  const {session,ctx}=newSession(build,sample);
  agent.session=session;
  const startDigest=ctx.inputDigest;
  if (pair.digest&&pair.digest!==startDigest) throw Error('UNPAIRED_INPUT');
  pair.digest=startDigest;
  if (build.engine==='graph'&&!await agent.warmAuto()) throw Error('WARMUP_FAILED');
  const requests=[];
  let started,ended,first,scenario;
  globalThis.fetch=async(url,opts)=>{
    const at=performance.now();
    try {
      if (stop) throw Error(stop);
      const body=inspectRequest(url,opts);
      if (!requests.length) {
        first=fingerprint(opts.body);
        scenario=optimized?scenarioFingerprint(body):first;
        if (pair.scenario&&scenario!==pair.scenario) throw Error(optimized?'UNPAIRED_SCENARIO':'UNPAIRED_BODY');
        pair.scenario=scenario;
      }
      const row={offsetMs:at-started,submit:body.tools.length===1&&body.tools[0].function.name==='submit_recommendation'};
      if (local&&body.tools.some(t=>t.function.name==='submit_recommendation')) throw Error('UNEXPECTED_SUBMIT');
      if (optimized) row.bytes=Buffer.byteLength(JSON.stringify({messages:body.messages,tools:body.tools}));
      const settle=live?meter.reserve(Buffer.byteLength(opts.body),body.max_tokens):null;
      requests.push(row);
      let payload;
      if (live) {
        const response=await request(url,opts);
        if (!response.ok) {
          row.http=response.status;
          stop='HTTP_'+response.status;
          return response;
        }
        payload=await response.json();
        Object.assign(row,settle(payload.usage));
      } else if (history) payload=await historyPayload(sample,requests.length,body,opts.signal,local);
      else payload=fixture(body,requests.length);
      row.ms=performance.now()-at;
      return {ok:true,json:async()=>payload};
    } catch(e) {
      stop=safeCode(e);
      throw e;
    }
  };
  try {
    started=performance.now();
    await new Promise(resolve=>{
      agent.push=()=>{if(!agent.active)resolve()};
      if (!agent.start('recommend',question,'auto')) resolve();
    });
    ended=performance.now();
  } finally {globalThis.fetch=deny}
  const {code,engine,runId}=agent.state;
  const decision=session.decisions.build??session.decisions.skill;
  const panel=code==='published'?build.panel(build.pack.lib,session.decisions,session.current,session.me):null;
  const ack=await paint(hud,panel);
  const events=audit.rows().filter(e=>e.runId===runId);
  const entry=events.find(e=>e.event==='run.started');
  const graph=events.find(e=>e.event==='graph.completed');
  const localSubmission=events.filter(e=>e.event==='plan.submitted').length===1&&!requests.some(q=>q.submit);
  if (engine!==build.engine||entry?.fallback||(engine==='graph'&&decision&&graph?.status!=='validated'))
    stop??='ENGINE_MISMATCH';
  if (optimized&&decision&&(graph?.rounds!==requests.length||localSubmission!==local||
      !local&&requests.filter(q=>q.submit).length!==1))
    stop??='SUBMIT_MISMATCH';
  if (entry?.inputDigest!==ctx.inputDigest) stop??='CONTEXT_CHANGED';
  if (decision&&!ack) stop??='HUD_TIMEOUT';
  if (!live&&(!ack||!decision)) stop??='CHECK_FAILED';
  if (history) {
    const d=sample.record.decision;
    if (requests.length!==sample.record.rounds.length-Number(local)||decision?.reason!==d.reason||
        !isDeepStrictEqual(decision?.routes,d.routes)||!isDeepStrictEqual(decision?.skill,d.skill)||
        !isDeepStrictEqual(decision?.weights,d.weights)) stop??='HISTORY_DECISION_MISMATCH';
  }
  const q=quality({lib:build.pack.lib,ctx,decision});
  const hudMs=ack?ack-started:null;
  const modelMs=requests.every(q=>Number.isFinite(q.ms))?sum(requests.map(q=>q.ms)):null;
  const result={code:['published','abstained'].includes(code)?code:safeCode({message:code}),
    engine,reused:entry?.workerReused,validated:!!decision,graphRounds:graph?.rounds,
    firstRequestMs:requests[0]?.offsetMs,modelMs,publishMs:decision?ended-started:null,hudMs,
    localMs:ack&&modelMs!=null?hudMs-modelMs:null,calls:requests.length,requests,
    failures:events.filter(e=>e.event==='tool.failed').map(e=>safeCode({message:e.code}))};
  if (optimized) Object.assign(result,{localSubmission,bytes:sum(requests.map(q=>q.bytes))});
  if (live) {
    const book=audit.book(agent.budgetId('recommend'));
    for (const name of ['tokens','input','output','hit','miss']) result[name]=requests.length&&
      requests.every(q=>Number.isFinite(q[name]))?sum(requests.map(q=>q[name])):null;
    if (book.pending||book.calls!==requests.length||book.tokens!==result.tokens) stop??='USAGE_MISMATCH';
    result.quality=q;
    if (decision) {
      result.weights=decision.weights;
      result.items=q.itemIds.map(id=>build.pack.lib.items[id].name);
      result.skill=panel.skill;
      result.reason=decision.reason.replaceAll(agent.key(),'[已隐藏]').replace(/(?:sk-|Bearer\s+)\S+|\b\d{7,}\b/gi,'[已隐藏]');
    }
  }
  return {result,first,scenario,startDigest};
}

async function main() {
  if (!valid) throw Error('BAD_FLAGS');
  if (live&&[journal,output].some(p=>fs.existsSync(p))) throw Error('PAID_RUN_EXISTS');
  const key=await getCredential(live,profile);
  const builds=await loadBuilds({optimized}),lanes={};
  report.hashes=Object.fromEntries(labels.map(label=>[label,builds[label].sha256]));
  const samples=history?await timedSamples(builds):selectSamples({root});
  try {
    for (const engine of labels) lanes[engine]=await lane(builds[engine],key);
    if (live) {
      fs.writeFileSync(journal,JSON.stringify({limits,model,hashes:report.hashes})+'\n',{flag:'wx',flush:true});
      ownsJournal=true;
    }
    for (const [i,sample] of samples.entries()) {
      const order=i%2?[...labels].reverse():labels;
      const row={id:sample.id,version:sample.version,sec:sample.frame.sec,first:order[0]};
      if (history) row.original={modelMs:sum(sample.record.rounds.map(q=>q.completed.durationMs)),
        confirmedTokens:sum(sample.record.rounds.map(q=>q.completed.used))};
      if (history&&optimized) {
        const submit=sample.record.rounds.at(-1).completed;
        Object.assign(row.original,{submitMs:submit.durationMs,submitTokens:submit.used});
        row.projectedFields=sample.projections;
      }
      report.pairs.push(row);
      const pair={},values=[];
      for (const engine of order) {
        const value=await trial(lanes[engine],sample,pair);
        row[engine]=value.result;
        values.push(value);
        if (values.length===2) {
          row.sameInput=values[0].startDigest===value.startDigest;
          row.sameFirstRequest=!!value.first&&values[0].first===value.first;
          if (optimized) row.sameScenario=!!value.scenario&&values[0].scenario===value.scenario;
        }
        console.log(row.id,engine,value.result.code,Math.round(value.result.hudMs??0),'ms',value.result.calls,'rounds');
        if (stop) throw Error(stop);
        writeReport();
      }
    }
  } finally {
    for (const l of Object.values(lanes)) l.close();
  }
}
main().then(()=>{
  console.log(JSON.stringify(report.summary));
  app.quit();
}).catch(e=>{
  console.error('AB_STOP',safeCode(e));
  if (ownsJournal||valid&&!live) {report.stopped=safeCode(e);writeReport()}
  app.exit(1);
});
