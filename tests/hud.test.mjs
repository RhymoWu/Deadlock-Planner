import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {panel,position,fullscreenArgs} from '../app/hud.mjs';
import {plan} from '../app/planner.mjs';
import {scenarios} from '../app/frames.mjs';
import {GameAssets,gameRoot} from '../app/game-assets.mjs';
import {Broadcast,decodeDraft,decodeMode,matchIdentity} from '../m0/collector/broadcast.mjs';
const lib=JSON.parse(gunzipSync(fs.readFileSync('app/library.gz')));
test('borderless launch uses the full primary display at Windows scaling',()=>{
  for(const [width,height,scaleFactor,w,h] of [[1707,1067,1.5,'2560','1600'],[1536,864,1.25,'1920','1080'],[1920,1080,2,'3840','2160']]){
    const args=fullscreenArgs({bounds:{width,height},scaleFactor,workArea:{width,height:height-40}});
    assert.deepEqual(args,['-applaunch','1422450','-condebug','-windowed','-noborder','-w',w,'-h',h])
  }
});
test('standard shows competing first purchases, never three successive steps',()=>{
 const result=plan(lib,scenarios(lib,'demo')[2],1);
 const p=panel(lib,result);
 assert.deepEqual(p.cards.map(x=>x.id),result.routes.map(r=>r.steps[0].id));
 assert.equal(p.cards.reduce((n,x)=>n+x.pct,0),100);
 assert.equal(panel(lib,{error:'stale'}),null);
 assert.equal(panel(lib,result,true),null)
});
test('draft sorts by weight and keeps original slot; no fourth reroll tile',()=>{
 const frame=scenarios(lib,'draft')[0],r=plan(lib,frame,1);
 r.draft.rows.forEach((x,i)=>{x.pct=[7,21,62,10][i]});
 const p=panel(lib,r,true);
 assert.deepEqual(p.cards.map(x=>x.slot),['右','中','左']);
 assert.deepEqual(p.cards.map(x=>x.pct),[69,23,8]);
 assert.notEqual(p.skill,'—');
 assert.equal(panel(lib,r),null);
 assert.ok(plan(lib,{...frame,draft:null},1).error)
});
test('anchored to the game viewport including secondary monitors',()=>{
 for(const width of [960,1280,1920,2560]){
  const a=position({x:-width,y:77,width,height:width*.5625});
  assert.ok(a.x+a.width<0&&a.x+a.width>-25&&a.y>77&&a.y<250)
 }
});
test('6916 original shop icons and both Panorama fonts',{skip:!fs.existsSync(gameRoot)},()=>{
 const a=new GameAssets();
 assert.ok(a.fonts().every(f=>f?.length>5000));
 for(const id of Object.keys(lib.items)){
  const icon=a.icon(id);
  assert.equal(icon.width,200);
  assert.ok(icon.pixels.some((v,i)=>i%4===3&&v>0))
 }
});
test('mode and account are fail-closed; public identity never persists',()=>{
 assert.equal(decodeMode('0400000000000000'),'draft');
 assert.equal(decodeMode(1),'standard');assert.equal(decodeMode(3),null);
 assert.ok(!matchIdentity('76561197960265729',2));
 assert.equal(decodeDraft({hero:1,cards:[1,2,3],taken:[false,true,false]}),null);
 const out=fs.mkdtempSync(path.resolve('m0/hud-test-'));
 const callbacks={},id='12345678';
 const b=new Broadcast(out,()=>{},async(_,k,signal,receive)=>{
   callbacks[k]=receive;await new Promise(r=>signal.addEventListener('abort',r,{once:true}))
 });
 try{
   b.signal({type:'local',value:1});b.signal({type:'game',running:true,version:6916});
   b.signal({type:'window',start:99});b.candidate(id,'ticket');
   const p={slot:1,hero:1,local_identity:'76561197960265729',tick:200,items:[]};
   callbacks.players(p);
   callbacks.clock({tick:200,game_kind:4,round_no:3,clock:10,ref:200,paused:false});
   const cards=scenarios(lib,'draft')[0].draft.cards;
   callbacks.draft({hero:1,cards,tick:201,deal_no:7});
   callbacks.players({...p,tick:202});b.stop();
   const dir=path.join(out,id),raw=fs.readFileSync(path.join(dir,'broadcast-latest.json'),'utf8'),s=JSON.parse(raw);
   assert.equal(s.selfSlot,1);assert.equal(s.mode,'draft');assert.deepEqual(s.draft.cards,cards);
   assert.doesNotMatch(raw+fs.readFileSync(path.join(dir,'broadcast.jsonl'),'utf8'),/local_identity|76561197960265729/)
 }finally{b.stop();fs.rmSync(out,{recursive:true,force:true})}
})
