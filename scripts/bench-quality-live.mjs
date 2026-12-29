import {historyFolder} from '../app/agent/profile-path.mjs';
// Electron only. --check stops at the first missing model message. --live
// pays only for the repair suffix, then runs independent end-to-end pairs.
import '../offline.mjs';
import {app} from 'electron';
import fs from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {getCredential,lane,paint} from './deepseek-desktop.mjs';
import {Meter,model,newSession,question,scenarioFingerprint} from './deepseek-pairs.mjs';
import {inspectQualityRequest,mode,repairShape,replayPrefix,trials} from './quality-transport.mjs';
import {loadBuilds} from './live-builds.mjs';
import {quality} from './live-quality.mjs';
import {selectQualityCases} from './quality-cases.mjs';
import {summarizeLive} from './quality-live-metrics.mjs';

const migration=process.argv.includes('--migration');
const {live,cap}=mode(process.argv.slice(2).filter(x=>x!=='--migration'));
const work=fileURLToPath(new URL('../.work/',import.meta.url));
fs.mkdirSync(work,{recursive:true});
const profile=fs.mkdtempSync(join(work,'quality-electron-'));
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
process.env.PLANNER_MATCH_DIR=join(process.env.APPDATA,historyFolder,'matches');
const network=globalThis.fetch;
const fail=code=>{throw Error(code)};
const deny=()=>fail('NO_NETWORK');
globalThis.fetch=deny;
const now=()=>performance.now();
const safe=e=>/^[A-Z][A-Z0-9_]{1,50}$/.test(e?.message)?e.message:'CHECK_FAILED';
const check=(ok,code)=>{if(!ok)fail(code)};
const clean=(value,key)=>value?.replaceAll(key,'[已隐藏]').replace(/(?:sk-|Bearer\s+)\S+|\b\d{7,}\b|https?:\/\/\S+/gi,'[已隐藏]');
const path=join(work,migration?(live?'migration-paid':'migration-preflight'):live?'quality-paid':'quality-preflight');
const journal=path+'.jsonl',output=path+'.json';
const report={model,mode:live?'deepseek-live':'offline-preflight',limits:live?cap:null,
  timing:'repair starts at first new request, fresh trials at Controller.start, HUD ends at Chromium second animation frame',
  source:'Pre-verified historical inputs, old and new recommendation builds. No history responses in fresh pairs.',
  rows:[]};
const meter=new Meter(book=>fs.appendFileSync(journal,JSON.stringify(book)+'\n',{flush:true}),cap);
let ownsJournal=false,stop,checkAdvice,checkCounter;
const save=()=>{
  if(live&&!ownsJournal)return;
  const data=live?{...report,book:meter.book,summary:summarizeLive(report.rows)}:report;
  fs.writeFileSync(output,JSON.stringify(data,null,2)+'\n',{flush:true})
};

function retainResult(l,ctx,sample,d,panel,row){
  const {lib}=l.build.pack;
  const orig=sample.record.decision;
  const evaluate=decision=>quality({lib,ctx,decision});
  row.quality=evaluate(d);
  row.displayQuality=evaluate({...d,reason:panel.reason});
  row.localTip=!!d.hudTip||panel.reason!==d.reason;
  const route=x=>x.routes.map(r=>[r.steps[0],r.imbueTarget]);
  const target=x=>x.skill?[x.skill.slot,x.skill.targetLevel]:null;
  row.changedFirst=route(orig)[0][0]!==route(d)[0][0];
  row.changedRank=!same(route(orig),route(d));
  row.changedReason=orig.reason!==d.reason;
  row.changedSkill=!same(target(orig),target(d));
  const first=lib.items[d.routes[0].steps[0]];
  row.commonCheck=checkAdvice(lib,ctx,d)??checkCounter(lib,ctx,first,d.reason)??null;
  row.items=panel.cards.map(c=>c.name);
  row.weights=d.weights;
  row.skill=panel.skill;
  row.imbues=d.routes.map(r=>lib.heroes[ctx.me.hero].skills[r.imbueTarget]?.name??null);
  row.reason=clean(d.reason,l.agent.key());
  row.display=clean(panel.reason,l.agent.key());
  if(row.repairTarget==='reason'){
    check(!row.changedSkill&&!row.changedRank&&same(orig.weights,d.weights)&&
      same(orig.routes,d.routes),'LOCKED_CHOICE_CHANGED');
  }
}

async function attempt(l,sample,name,scenarios){
  const {agent,build,audit,hud}=l;
  const {session,ctx}=newSession(build,{...sample,id:sample.id+'-'+name});
  agent.session=session;
  check(await agent.warmAuto(),'WARMUP_FAILED');
  const historical=name==='repair'||!live;
  const prefix=historical?sample.prefix.length:0;
  const row={index:sample.index,known:sample.known,code:sample.code,lane:name,hero:sample.record.hero,
    gameSec:ctx.gameSec,requests:[],repairTarget:null,historicalRounds:prefix};
  const events=()=>audit.rows().filter(q=>q.runId===agent.state.runId).reverse();
  let simulated=0,reusedTokens=0,started,ended,boundary=false,scenario,inflight;
  const transport=async(url,opts)=>{
    try{
      if(stop)fail(stop);
      const body=inspectQualityRequest(url,opts,agent.key());
      if(!scenario){
        scenario=scenarioFingerprint(body);
        const previous=scenarios.get(sample.index);
        if(previous)check(scenario===previous,'SCENARIO_MISMATCH');
        scenarios.set(sample.index,scenario);
      }
      if(simulated<prefix){
        const value=replayPrefix(sample,simulated++,body);
        reusedTokens+=value.usage.total_tokens;
        return {ok:true,json:async()=>value}
      }
      if(name==='repair'&&!row.repairTarget){
        row.repairTarget=repairShape(sample,body,events());
        row.repairBytes=Buffer.byteLength(opts.body);
        started=now();
      }
      if(!live){
        check(name==='repair'&&row.repairTarget,'OFFLINE_UNEXPECTED_REQUEST');
        boundary=true;
        return deny()
      }
      const settle=meter.reserve(Buffer.byteLength(opts.body),body.max_tokens);
      const receipt={pending:true};
      row.requests.push(receipt);
      const at=now();
      try{
        const response=await network(url,opts);
        if(!response.ok){
          receipt.http=response.status;
          stop='HTTP_'+response.status;
          return response
        }
        const data=await response.json();
        Object.assign(receipt,settle(data.usage),{pending:false});
        return {ok:true,json:async()=>data}
      }finally{receipt.ms=now()-at}
    }catch(e){
      if(boundary)throw e;
      stop??=e.name==='AbortError'||e.name==='TimeoutError'?'REQUEST_TIMEOUT':
        e instanceof TypeError?'NETWORK':safe(e);
      throw e
    }
  };
  globalThis.fetch=(...args)=>(inflight=transport(...args));
  try{
    started=now();
    await new Promise(resolve=>{
      agent.push=()=>{if(!agent.active)resolve()};
      if(!agent.start('recommend',question,'auto'))resolve()
    });
    ended=now();
    await inflight?.catch(()=>{});
  }finally{globalThis.fetch=deny}
  const {engine,code}=agent.state,d=session.decisions.build;
  const data=d&&build.panel(build.pack.lib,session.decisions,session.current,session.me);
  const ack=await paint(hud,data);
  const trace=events(),entry=trace.find(e=>e.event==='run.started');
  const graph=trace.find(e=>e.event==='graph.completed');
  row.actualCalls=row.requests.length;
  row.status=boundary?'ready':stop??(['published','abstained'].includes(code)?code:safe({message:code}));
  row.errors=trace.filter(e=>e.event==='tool.failed'&&e.round>prefix).map(e=>safe({message:e.code}));
  row.firstError=row.errors[0]??null;
  row.elapsedMs=ended-started;
  row.hudMs=ack?ack-started:null;
  if(live)report.rows.push(row);
  if(stop)fail(stop);
  if(migration){
    row.python=trace.some(e=>e.event==='backend.started'&&e.runtime==='python');
    check(row.python===(name!=='before')&&(!d||!row.python||graph?.backend==='python'),'RUNTIME_MISMATCH');
  }
  check(scenario&&engine==='graph'&&!entry?.fallback&&entry?.inputDigest===ctx.inputDigest,'CONTEXT_MISMATCH');
  check(simulated===prefix,'HISTORY_INCOMPLETE');
  if(name==='repair')check(row.repairTarget,'NO_REPAIR');
  if(!live){
    check(name==='before'?d&&ack&&code==='published':boundary&&!d,'CHECK_FAILED');
    report.rows.push({index:sample.index,lane:name,status:row.status,code:sample.code,
      historicalRounds:prefix,repairTarget:row.repairTarget,repairBytes:row.repairBytes});
  }else{
    const book=audit.book(agent.budgetId('recommend'));
    const tokens=row.requests.reduce((n,q)=>n+q.tokens,0);
    check(book.calls===prefix+row.requests.length&&!book.pending&&book.tokens===reusedTokens+tokens,'USAGE_MISMATCH');
  }
  if(d){
    check(code==='published'&&ack&&graph?.status==='validated'&&graph?.rounds===prefix+row.requests.length&&
      graph.nodes.at(-1)==='submit'&&['plan.validated','plan.submitted','decision.published'].every(tag=>
        trace.filter(e=>e.event===tag).length===1),'PUBLICATION_MISMATCH');
    if(live)retainResult(l,ctx,sample,d,data,row)
  }
  if(live)console.log(sample.id,name,row.status,Math.round(row.hudMs??row.elapsedMs)+'ms',row.actualCalls,'calls');
}

async function main(){
  if(live&&[journal,output].some(p=>fs.existsSync(p)))fail('PAID_RUN_EXISTS');
  const key=await getCredential(live,profile);
  const builds=await loadBuilds({quality:true,migration});
  const samples=await selectQualityCases(builds,migration);
  const load=f=>import(pathToFileURL(join(builds.optimized.dir,'agent',f+'.mjs')).href);
  ({checkAdvice}=await load('tactics'));
  ({checkCounter}=await load('roles'));
  report.hashes={before:builds.beforeQuality.sha256,after:builds.optimized.sha256};
  const lanes={},scenarios=new Map();
  try{
    lanes.before=await lane(builds.beforeQuality,key);
    lanes.after=await lane(builds.optimized,key);
    if(live){
      fs.writeFileSync(journal,JSON.stringify({model,cap,hashes:report.hashes})+'\n',{flag:'wx',flush:true});
      ownsJournal=true
    }
    for(const [name,sample] of (migration&&!live?samples.map(s=>['repair',s]):trials(samples,live))){
      if(live&&meter.book.calls>=cap.calls)fail('GLOBAL_BUDGET');
      await attempt(name==='before'?lanes.before:lanes.after,sample,name,scenarios);
      if(live)save()
    }
    if(live){
      const summary=summarizeLive(report.rows);
      check(summary.usage.confirmedTokens===meter.book.tokens&&summary.usage.calls===meter.book.calls,'TOTAL_MISMATCH');
    }
    report.complete=true;
    save();
    console.log(JSON.stringify({mode:report.mode,scenarios:scenarios.size,rows:report.rows.length,requests:meter.book.calls,
      tokens:meter.book.tokens,reason:report.rows.filter(x=>x.repairTarget==='reason').length,
      plan:report.rows.filter(x=>x.repairTarget==='plan').length}))
  }finally{
    for(const l of Object.values(lanes))l.close()
  }
}
main().then(()=>app.quit()).catch(e=>{
  report.stopped=safe(e);
  console.error('QUALITY_STOP',report.stopped,'completed rows',report.rows.length);
  if(ownsJournal||!live)save();
  app.exit(1)
});
