import {snapshot,catalogFor} from './api-state.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {write} from './timeline.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const root=fileURLToPath(new URL('../',import.meta.url));
const pct=(values,p)=>values.length?Number(values[Math.floor(p*(values.length-1))].toFixed(2)):null;
export function summarize(dir){
  const latest=read(path.join(dir,'broadcast-latest.json'));
  const {id,session,version}=latest;
  const cat=catalogFor(version),names=cat?.names;
  const matchFile=path.join(dir,'match.json');
  const match=fs.existsSync(matchFile)?read(matchFile):null;
  const ref=match&&String(match.match_id)===id&&cat&&(latest.source==='manual'||Math.abs(match.start_time-session)<=3)?match:null;
  const samples=[],players=new Map();
  let snapshots=0,full=0,changes=0,compared=0,equal=0,clocks=0;
  let finalPlayers=null;
  const lines=fs.readFileSync(path.join(dir,'broadcast.jsonl'),'utf8').split('\n');
  for(const line of lines.slice(0,-1)){
    const r=JSON.parse(line);
    if(r.session!==session)continue;
    if(r.player){
      const p=r.player,old=players.get(p.slot);
      if(old&&JSON.stringify(old.items)!==JSON.stringify(p.items))changes++;
      players.set(p.slot,p);
    }
    if(!r.snapshot)continue;
    snapshots++;
    if(players.size===12)full++;
    if(!Number.isFinite(r.gameSec)||r.gameSec<0)continue;
    clocks++;
    if(Number.isFinite(r.delaySec))samples.push(r.delaySec);
    if(!ref||r.gameSec>ref.duration_s||r.warmup)continue;
    finalPlayers=Object.fromEntries(players);
    for(const p of players.values()){
      const post=ref.players.find(x=>x.player_slot===p.slot&&x.hero_id===p.hero);
      if(!post||!p.items)continue;
      const gear=post.items.filter(i=>names.has(i.item_id));
      if(gear.some(i=>Math.abs(i.game_time_s-r.gameSec)<2||i.sold_time_s>0&&Math.abs(i.sold_time_s-r.gameSec)<2))continue;
      const expected=gear.filter(i=>i.game_time_s<=r.gameSec&&(!i.sold_time_s||i.sold_time_s>r.gameSec)).map(i=>i.item_id);
      compared++;
      if(expected.sort().join()===p.items.slice().sort().join())equal++;
    }
  }
  samples.sort((a,b)=>a-b);
  const median=pct(samples,.5);
  // Reject isolated OCR minute errors only for the robust summary. Keep the raw rows.
  const delays=samples.filter(x=>Math.abs(x-median)<120);
  const selected=snapshot({...latest,players:finalPlayers??latest.players});
  const roster=Object.values(selected.players).map(p=>({
    槽位:p.slot,阵营:p.team??'—',英雄:p.heroName??p.hero,等级:p.level,总经济:p.net,余额:p.balance??'—',
    KDA:[p.kills,p.deaths,p.assists].join('/'),技能:p.levels.map(v=>v===-1?'锁':v??'?').join('/'),
    装备:p.items?.map((i,k)=>p.itemNames[k]??'#'+i).join('、')??'缺失',
    补刀:p.lastHits??'—',反补:p.denies??'—',英雄伤害:p.heroDamage??'—',治疗:p.healing??'—',目标伤害:p.objectiveDamage??'—'
  }));
  return {id,session,version,catalog:cat?version:null,last:new Date(latest.at).toISOString(),snapshots,full,changes,clocks,
    rosterBasis:finalPlayers?'last_timed_in_match':'latest_received',teams:selected.teams,
    delaySeconds:{samples:delays.length,excluded:samples.length-delays.length,median:pct(delays,.5),p10:pct(delays,.1),p90:pct(delays,.9)},
    postMatch:{verified:!!ref,compared,equal},roster};
}
export function report(dir){
  const data=summarize(dir);
  write(path.join(dir,'broadcast-report.json'),data);
  return data;
}
export function showStatus(requested){
  const out=process.env.PLANNER_MATCH_DIR||path.join(root,'matches');
  const events=!fs.existsSync(path.join(out,'probe.jsonl'))?[]:fs.readFileSync(path.join(out,'probe.jsonl'),'utf8').trim().split('\n').filter(l=>l.includes('"type":"broadcast_')).map(JSON.parse);
  const last=events.at(-1);
  const id=requested||last?.id;
  if(!id||!/^[1-9]\d{6,10}$/.test(id)){
    console.log('尚未定位对局。最近接入记录',events.slice(-3));
  }else if(!fs.existsSync(path.join(out,id,'broadcast-latest.json'))){
    console.log('本局没有直播玩家快照',id,events.filter(e=>String(e.id)===id).slice(-3));
    const file=path.join(out,id,'index.html');
    if(fs.existsSync(file))console.log('可用的赛后报告',file);
  }else{
    const {roster,...stats}=summarize(path.join(out,id));
    const age=Math.floor((Date.now()-Date.parse(stats.last))/1000);
    console.log('距最后收到玩家数据',age,'秒',age>15?'（历史或断流）':'','，不是游戏延迟');
    console.log('API 记录。纯 API 模式无法直接测量本机游戏延迟。',stats);
    console.table(roster);
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)showStatus(process.argv[2]);
