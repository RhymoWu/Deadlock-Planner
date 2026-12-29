import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {Collector} from '../m0/collector/collector.mjs';
import {Broadcast} from '../m0/collector/broadcast.mjs';
import {catalogFor,eventUpgrade} from '../m0/collector/catalog.mjs';
import {frame} from '../app/frames.mjs';
import {captureHealth,knowledgeGaps,checkCapture} from '../app/health.mjs';
import {Session,defaults} from '../app/session.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {context} from '../app/agent/policy.mjs';
const {lib}=readSeed(),future=lib.version+777777,id='123456789',event=2238059955,shop=805079544,unknown=4294967294;
const mockRow=(slot=1,hero=1,items=[shop,event])=>({tick:128,slot,hero,items,lvl:15,gold:18000,kills:7,deaths:2,assists:4,
  skills:lib.heroes[1].skills.map(s=>s.id),upgrades:[65536,196608,458752,983040],local_identity:slot===1?'76561197960265729':null});
function setup(t,request,open){
  fs.mkdirSync('.work',{recursive:true});
  const out=fs.mkdtempSync(path.resolve('.work/compat-'));
  const old=process.env.PLANNER_MATCH_DIR;process.env.PLANNER_MATCH_DIR=out;
  const c=new Collector({out,request,quiet:true,now:()=>5000});
  const notes=[],callbacks={};
  const b=c.broadcast=new Broadcast(out,(type,data)=>notes.push({type,...data}),open??(async(match,kind,signal,fn)=>{
    callbacks[kind]=fn;await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
  }));
  t.after(()=>{b.stop();if(old===undefined)delete process.env.PLANNER_MATCH_DIR;else process.env.PLANNER_MATCH_DIR=old});
  const send=event=>{b.signal(event);c.signal(event)};
  send({type:'local',value:1});send({type:'game',running:true,version:future});
  return {c,b,notes,callbacks,out,send}
}
test('ticket and 12-player relay survive unavailable catalog, unknown heroes and same-tick purchases',async t=>{
  const {c,b,notes,callbacks,out,send}=setup(t,async()=>{throw Object.assign(Error(),{status:404})});
  const ready=c.catalog(future);
  send({type:'window',start:4900});send({type:'ticket',id,version:future});
  assert.equal(b.id,id);assert.equal((await ready).version,null);
  assert.equal(notes.filter(x=>x.type==='broadcast_subscribing').length,1);
  callbacks.players(mockRow(1,999999,[unknown,event]));
  callbacks.clock({tick:128,ref:128,clock:91,paused:false,game_kind:1});
  for(let i=2;i<=12;i++)callbacks.players(mockRow(i));
  const read=()=>JSON.parse(fs.readFileSync(path.join(out,id,'broadcast-latest.json')));
  const latest=read(),f=frame(latest);
  assert.equal(latest.id,id);assert.equal(latest.selfSlot,1);assert.equal(f.sec,91);assert.equal(f.players.length,12);
  assert.equal(f.players[0].hero,999999);assert.deepEqual(f.players[0].rawItems,[unknown,event]);
  assert.deepEqual(f.players[0].eventItems,[event]);assert.deepEqual(f.players[0].items,[unknown]);
  assert.deepEqual(f.players[1].levels,[0,1,2,3]);assert.deepEqual(f.players[0].levels,[null,null,null,null]);
  callbacks.players(mockRow(1,999999,[unknown,event,shop]));
  assert.deepEqual(read().players[1].items,[unknown,event,shop]);assert.equal(read().tick,128);
  assert.doesNotMatch(JSON.stringify(read()),/765611979|local_identity/)
});
test('invalid catalog is ignored and repaired without a process restart',async t=>{
  const file='catalog-'+future+'.json';
  const {out,c}=setup(t,async route=>route.includes('steam-info')?{client_version:future}:
    route.includes('heroes')?[{id:10,name:'新英雄'}]:[{id:unknown,name:'新装备',class_name:'upgrade_new',type:'upgrade',shopable:true}]);
  fs.writeFileSync(path.join(out,file),'{"heroes":');
  assert.equal(catalogFor(future),null);
  const cat=await c.catalog(future);assert.equal(cat.version,future);
  const f=frame({version:future,players:{1:mockRow(1,10,[unknown])}});
  assert.equal(f.exactCatalog,true);assert.equal(f.players[0].itemLabels[unknown],'新装备');
  assert.deepEqual(f.players[0].items,[unknown]);assert.deepEqual(knowledgeGaps(lib,f).items,[unknown]);
  fs.writeFileSync(path.join(out,file),JSON.stringify({...cat,version:future+1}));
  assert.equal(catalogFor(future),null)
});
test('manual subscription is independent of steam-info and delayed assets',async t=>{
  let release;
  const {c,b,callbacks}=setup(t,()=>new Promise(resolve=>{release=resolve}));
  c.startManual(id,future);
  assert.equal(b.id,id);assert.equal(typeof callbacks.players,'function');
  release({client_version:0});await c.catalogJobs.get(future)
});
test('no log marker or ticket: only a unique live account match may start a relay',async t=>{
  const row={match_id:+id,start_time:4890,players:[{account_id:1,hero_id:9999}]};
  let matches=[row,{...row,match_id:123456788}];
  const {c,b,send}=setup(t,async route=>{assert.equal(route,'matches/active');return matches});
  await c.discoverActive();assert.ok(!b.ctrl);
  matches=[row];await c.discoverActive();assert.equal(b.id,id);assert.equal(b.source,'active');
  send({type:'ticket',id:'123456700'});assert.equal(b.id,'123456700');assert.equal(b.source,'ticket')
});
test('limited relay keeps the original match ID after optional and core columns disappear',async t=>{
  const levels=[];
  const {c,b,out}=setup(t,async()=>{throw Error()},async(match,kind,signal,emit,level)=>{
    if(kind==='players'){
      levels.push(level);if(level!=='roster')throw Object.assign(Error(),{status:400});
      for(let slot=1;slot<=12;slot++)emit({slot,tick:128,hero:9000+slot})
    }
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
  });
  c.startManual(id,null);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(levels,[false,true,'inventory','roster']);assert.equal(b.id,id);
  const latest=JSON.parse(fs.readFileSync(path.join(out,id,'broadcast-latest.json')));
  assert.equal(latest.players[1].hero,9001);assert.equal(latest.players[1].items,null)
});
test('classification requires event evidence and never hides an unrelated new shop item',()=>{
  assert.equal(eventUpgrade(unknown),false);
  assert.equal(eventUpgrade(unknown,{type:'upgrade',is_event_item:true}),true);
  assert.equal(eventUpgrade(event,{type:'upgrade',class_name:'upgrade_new',shopable:true}),false);
  assert.equal(eventUpgrade(unknown,{type:'upgrade',class_name:'upgrade_gingerbread_man'}),true)
});
test('health distinguishes capture from missing knowledge, scoped failures and stale clock',()=>{
  const s=new Session(lib,[],{settings:defaults(),profiles:{}});
  s.change('live',[],id);s.slot=1;s.allowNewer=true;
  const obs=frame({version:future,mode:'standard',gameSec:91,tick:128,at:Date.now(),selfSlot:1,players:{
    1:{...mockRow(),items:[shop,event,unknown]},2:mockRow(2,99999,[unknown])}});
  s.ingestObservation(obs);
  const info={session:s,currentId:id,relay:{source:'ticket',frame:obs},monitoring:true,lastTickAt:Date.now()};
  const status=captureHealth(info);assert.equal(status.inventoryCheck,'背包记录完整');assert.equal(status.signal,'接收中');assert.equal(status.clock,'正常');
  assert.deepEqual(status.gaps,{heroes:[99999],items:[unknown],cards:[]});
  assert.throws(()=>context(s,'recommend',''),/UNKNOWN_INVENTORY/);assert.ok(context(s,'skill',''));
  s.ingestObservation({...obs,players:[{...obs.players[0],items:[shop]},obs.players[1]]});
  assert.ok(context(s,'recommend',''));s.select(2);assert.throws(()=>context(s,'skill',''),/UNKNOWN_HERO/);
  const broken=structuredClone(obs);broken.players[0].eventItems=[];assert.equal(checkCapture(broken),'分类异常');
  assert.ok(context(s,'qa',''));assert.equal(captureHealth({...info,now:Date.now()+16000}).signal,'数据停滞')
});
test('postgame export preserves unknown entity IDs when version lookup fails',async t=>{
  const player={player_slot:1,hero_id:99999,account_id:1,items:[{item_id:unknown,game_time_s:1}],stats:[{time_stamp_s:2}]};
  const {c,out}=setup(t,async route=>{
    if(route.includes('metadata'))return {match_info:{match_id:+id,duration_s:200,winning_team:1,players:[player]}};
    throw Object.assign(Error(),{status:503})
  });
  assert.ok(await c.pull(id,future));
  const file=JSON.parse(fs.readFileSync(path.join(out,id,'timeline.json')));
  assert.equal(file.players[0].heroId,99999);assert.equal(file.players[0].events[0].itemId,unknown);
  assert.equal(file.coverage.exactCatalog,false)
})
