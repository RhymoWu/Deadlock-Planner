import {historyFolder} from '../app/agent/profile-path.mjs';
// Rebuild locally from the original 1.x input contract. Neither network data nor
// the user's current settings can prove what was visible at the historical tick.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readSeed} from '../app/knowledge/store.mjs';
import {unpackTrends} from '../app/knowledge/trends.mjs';
import {Session,defaults} from '../app/session.mjs';
import {frame as decode} from '../app/frames.mjs';
import {context} from '../app/agent/policy.mjs';
import {records} from './historical-calls.mjs';

function locate(root,rows){
  const bySec=Map.groupBy(rows,r=>r.gameSec),matches=new Map();
  const earliest=Math.min(...rows.map(r=>r.at))-15000,latest=Math.max(...rows.map(r=>r.at));
  for(const entry of fs.readdirSync(root,{withFileTypes:true})){
    if(!entry.isDirectory()||!/^\d+$/.test(entry.name))continue;
    const log=path.join(root,entry.name,'broadcast.jsonl');
    if(!fs.existsSync(log))continue;
    let stream,version,players={};
    // Preserve same-tick updates in collector order. The usual replay helper
    // filters duplicate ticks and may miss the purchase that triggered advice.
    for(const line of fs.readFileSync(log,'utf8').split('\n')){
      if(!line.trim())continue;
      let row;
      try{row=JSON.parse(line)}catch{continue}
      if(stream!==row.session||row.status==='subscribing'){
        players={};stream=row.session;version=row.version
      }
      if(row.version)version=row.version;
      if(row.player)players[row.player.slot]=row.player;
      if(!row.snapshot||row.mode!=='standard'||row.warmup||row.paused||!Number.isFinite(row.gameSec)||
        !Number.isFinite(row.at)||row.at<earliest||row.at>latest)continue;
      const candidates=bySec.get(Math.floor(row.gameSec));
      if(!candidates)continue;
      for(const record of candidates){
        if(row.at>record.at||record.at-row.at>=15000)continue;
        const frame=decode({...row,version,players});
        if(!matches.has(record))matches.set(record,[]);
        matches.get(record).push({match:entry.name,frame})
      }
    }
  }
  return matches
}

function restore(frame,record,previous,lib,market){
  const slot=frame.selfSlot,me=frame.players.find(p=>p.slot===slot);
  if(!me||lib.heroes[me.hero]?.name!==record.hero)return;
  const s=new Session(lib,[],{settings:{...defaults(),agentConsent:true,auto:true},profiles:{}});
  s.slot=slot;s.trends={data:market};s.noActive=record.start.noActive;
  const focus=record.knowledge?.opponents?.find(p=>p.basis==='手动关注');
  if(focus)s.focusEnemy={slot:focus.slot,hero:focus.hero};
  s.ingestObservation({...frame,at:Date.now()});
  s.epoch=record.decision.sessionEpoch;s.revision=record.start.stateRevision;
  for(const last of previous?[previous,null]:[null]){
    s.lastPlan=last;
    let ctx;
    try{ctx=context(s,'recommend',record.start.question,'auto')}catch(e){
      if(['VERSION_MISMATCH','UNKNOWN_HERO','UNKNOWN_INVENTORY','NO_STATE'].includes(e.message))continue;
      throw e
    }
    if(ctx.inputDigest!==record.start.inputDigest)continue;
    ctx.runId=record.runId;
    return {record,ctx,frame,slot}
  }
}

export function rebuildHistory(){
  const root=path.join(process.env.APPDATA,historyFolder,'matches');
  const before=process.env.PLANNER_MATCH_DIR;
  process.env.PLANNER_MATCH_DIR=root;
  try{
    const {lib}=readSeed();
    const market=unpackTrends(fileURLToPath(new URL('../app/trends.gz',import.meta.url)));
    const published=records().filter(r=>r.start.promptVersion===6&&r.start.schemaVersion===6&&
      r.start.knowledgeId===lib.knowledgeId&&r.start.statsWindow?.[0]===market.start&&
      r.start.statsWindow?.[1]===market.end&&r.decision&&r.end?.code==='published').reverse();
    const matches=locate(root,published),plans=new Map(),restored=[],numbers=new Map();
    for(const record of published){
      const candidates=(matches.get(record)??[]).sort((a,b)=>b.frame.at-a.frame.at);
      for(const {match,frame} of candidates){
        const item=restore(frame,record,plans.get(match),lib,market);
        if(!item)continue;
        // Group correlated snapshots without exposing the archive's match ID.
        if(!numbers.has(match))numbers.set(match,numbers.size+1);
        restored.push({...item,matchNumber:numbers.get(match)});
        const {ctx,slot}=item,d=record.decision;
        if(d.kind==='build')plans.set(match,{epoch:ctx.sessionEpoch,hero:ctx.me.hero,slot,
          knowledgeId:ctx.knowledgeId,version:ctx.clientVersion,sec:ctx.gameSec,
          items:d.routes.map(r=>r.steps[0]),skill:d.skill?.slot});
        break
      }
    }
    return restored.reverse()
  }finally{
    if(before===undefined)delete process.env.PLANNER_MATCH_DIR;
    else process.env.PLANNER_MATCH_DIR=before
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const restored=rebuildHistory();
    console.log(JSON.stringify({exact:restored.length,withPrevious:restored.filter(r=>r.ctx.previous).length}))
  }catch{console.error('无法核对 1.x 历史输入。');process.exitCode=1}
}
