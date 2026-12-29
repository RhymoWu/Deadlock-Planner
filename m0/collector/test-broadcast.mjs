import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {Broadcast,clockAt,player} from './broadcast.mjs';
import {summarize} from './broadcast-report.mjs';
import {catalogFor,snapshot} from './api-state.mjs';

const anchor={ref:64,tick:128,paused:false,clock:100};
assert.equal(clockAt(anchor,192),102);
assert.equal(clockAt({...anchor,paused:true},192),100);
assert.equal(clockAt(anchor,9000),null);
const row={tick:192,slot:'0800000000000000',hero:3,items:['9a97067b00000000'],skills:[],upgrades:['0000070000000000']};
assert.deepEqual(player(row).upgrades,[458752]);
assert.equal(player({...row,slot:13}),undefined);
const extended=player({...row,api_team:2,api_balance:0,api_alive:false,api_heroDamage:123,
  api_account_id:111,api_denies:'bad',gold:321});
assert.equal(extended.balance,0);
assert.equal(extended.alive,false);
assert.equal(extended.heroDamage,123);
assert.equal(extended.denies,null);
assert(!('api_account_id' in extended));
assert.equal(snapshot({players:[extended]}).teams[2].totalNet,null);
assert.equal(snapshot({players:Array.from({length:6},(_,i)=>({...extended,slot:i+1}))}).teams[2].totalNet,1926);
const root=fileURLToPath(new URL('..',import.meta.url));
// Exercise all four skill tiers without requiring a private match archive.
// Keep the additional reference comparison when a recording is supplied.
const sample=process.env.PLANNER_TEST_MATCH||'123456789';
assert.match(sample,/^[1-9]\d{6,10}$/);
const archive=path.join(process.env.PLANNER_MATCH_DIR||path.join(root,'matches'),sample);
const skills=catalogFor(6916).signatures.get(3);
const history={version:6916,players:Array.from({length:12},(_,i)=>({
  hero:3,slot:i+1,skills:skills.slice().reverse(),upgrades:[983040,458752,196608,65536]
}))};
const replay=snapshot(history);
assert.equal(Object.keys(replay.players).length,12);
for(const p of Object.values(replay.players))assert.deepEqual(p.levels,[0,1,2,3]);
assert(snapshot({...history,version:999999}).players[1].levels.every(i=>i===null));
if(process.env.PLANNER_TEST_MATCH||fs.existsSync(path.join(archive,'broadcast-latest.json'))){
  const recorded=snapshot(JSON.parse(fs.readFileSync(path.join(archive,'broadcast-latest.json'),'utf8')));
  const expected=JSON.parse(fs.readFileSync(path.join(archive,'timeline.json'),'utf8'));
  assert.equal(Object.keys(recorded.players).length,12);
  for(const p of expected.players)assert.deepEqual(recorded.players[p.slot].levels,p.levels)
}

const out=fs.mkdtempSync(path.join(root,'planner-offline-'));
const id='123456789',dir=path.join(out,id),events=[];
const callbacks={};
const b=new Broadcast(out,(k)=>events.push(k),async(id,kind,signal,fn)=>{
  callbacks[kind]=fn;
  await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
});
const now=Date.now;
let t=now();
Date.now=()=>t;
try{
  b.signal({type:'game',running:true,version:6916});
  b.signal({type:'ticket',id});
  b.signal({type:'window',start:100});
  b.signal({type:'ticket',id});
  for(let slot=1;slot<=12;slot++)callbacks.players({...row,slot,items:slot===8?row.items:[]});
  callbacks.clock(anchor);
  t+=20000;
  for(let i=0;i<4;i++)b.signal({type:'hud',at:t-(3-i)*1000,hud:{clock:'2:'+(57+i-1),frameMs:i}});
  callbacks.players({...row,tick:256});
  b.signal({type:'end'});
  b.stop();
  fs.writeFileSync(path.join(dir,'match.json'),JSON.stringify({match_id:+id,start_time:99,duration_s:200,
    players:[{player_slot:8,hero_id:3,items:[{game_time_s:10,item_id:player(row).items[0]}]}]}));
  const result=summarize(dir);
  assert.equal(result.roster.length,12);
  assert.equal(result.postMatch.equal,1);
  assert.equal(result.delaySeconds.median,null);
  assert.equal(events.filter(e=>e==='broadcast_subscribing').length,1);
  assert.equal(result.roster[7].装备,'先发强袭');
  b.signal({type:'window',start:101});
  b.signal({type:'end'});
  assert.equal(events.at(-1),'broadcast_no_id');
  // More than six previous subscriptions must not disable a new match locally.
  for(let i=1;i<=8;i++){
    b.signal({type:'window',start:101+i});
    b.signal({type:'ticket',id:String(+id+i)});
    b.signal({type:'end'});
  }
  b.stop();
  assert.equal(events.filter(e=>e==='broadcast_subscribing').length,9);
  assert(!events.includes('broadcast_limit'));
  const calls=[];
  const fallback=new Broadcast(out,()=>{},async(id,kind,signal,fn,basic)=>{
    if(kind==='clock')return new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    calls.push(basic);
    if(!basic)throw Object.assign(Error(),{status:400});
    for(let slot=1;slot<=12;slot++)fn({...row,slot});
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  });
  fallback.signal({type:'game',running:true,version:6916});
  fallback.signal({type:'window',start:200});
  fallback.candidate('123456999','manual');
  await new Promise(resolve=>setImmediate(resolve));
  fallback.stop();
  assert.deepEqual(calls,[false,true]);
  const saved=JSON.parse(fs.readFileSync(path.join(out,'123456999','broadcast-latest.json'),'utf8'));
  assert.equal(saved.provider,'deadlock-api');
  assert.equal(saved.players[1].balance,null);
  assert.equal(saved.players[1].itemNames[0],'先发强袭');
  assert.equal(saved.delaySec,null);
  console.log('PASS ticket, 12 slots, gear, skills, API-only clock, metadata check, no ID');
}finally{
  Date.now=now;b.stop();
  if(path.dirname(out)===path.resolve(root)&&path.basename(out).startsWith('planner-offline-'))fs.rmSync(out,{recursive:true});
}
