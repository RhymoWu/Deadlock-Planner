import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {Session,defaults} from '../app/local-test.mjs';
import {frame,replay,scenarios} from '../app/frames.mjs';
import {Broadcast,clockAt,decodeDraft,decodeMode} from '../m0/collector/broadcast.mjs';
import {anchors,timings} from '../scripts/latency.mjs';
import {Reviewer} from '../app/reviewer.mjs';

const lib=JSON.parse(gunzipSync(fs.readFileSync('app/library.gz')));
const live=()=>new Session(lib,[],{settings:defaults(),profiles:{}},()=>{},'live');
test('seasonal builds keep shop purchases, isolate holiday IDs and block unknowns',()=>{
 const events=[2238059955,4236831017,350509971,2090559952];
 const p={slot:2,hero:79,items:[1342610602,...events],skills:lib.heroes[79].skills.map(x=>x.id),upgrades:[65536,196608,458752,983040]};
 const raw={players:{2:p},mode:'standard',version:6948,gameSec:1500,tick:1};
 const s=frame(raw),me=s.players[0],session=live();
 assert.deepEqual(me.eventItems,events);assert.deepEqual(me.items,[1342610602]);
 assert.deepEqual(me.levels,[0,1,2,3]);assert.equal(p.items.length,5);
 session.allowNewer=true;session.slot=2;session.ingest(s);assert.ok(session.result.routes.length);
 p.items.push(-123);session.ingest(frame({...raw,tick:2}));assert.match(session.result.error,/背包/);
 assert.deepEqual(frame({...raw,version:6916}).players[0].items,p.items)
});
test('a changed skill invalidates confirmed AP even after an undo',()=>{
 const s=live(),a=scenarios(lib,'negative')[1],b=structuredClone(a);
 b.players[0].levels[2]=3;
 s.ingest({...a,tick:1});s.select(1);s.confirm([],0,12);
 assert.equal(s.result.skill.arrow,true);
 s.ingest({...b,tick:2});s.ingest({...a,tick:3});
 assert.equal(s.result.skill.arrow,false)
});
test('skill point confirmation also expires on wall clock',()=>{
 const s=live(),a=scenarios(lib,'negative')[1];
 s.ingest({...a,tick:1});s.select(1);s.confirm([],0,12);
 s.overrides.at-=16000;s.ingest({...a,tick:2});
 assert.equal(s.result.skill.arrow,false)
});
test('malformed or unrelated modes and draft flags cannot create a recommendation',()=>{
 assert.equal(decodeMode('04010000'),null);
 assert.equal(decodeMode('0100000000000000'),'standard');
 assert.equal(decodeDraft({hero:2,cards:[1,2,3],taken:'invalid'}),null);
 assert.equal(decodeDraft({hero:2,cards:[1,2,3],taken:[false]}),null)
});
function relay(t){
 const out=fs.mkdtempSync(path.resolve('m0/hud-test-')),calls=[],callbacks={};
 const b=new Broadcast(out,()=>{},async(id,k,signal,fn)=>{
   calls.push([id,k]);callbacks[k]=fn;
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
 });
 t.after(()=>{b.stop();fs.rmSync(out,{recursive:true,force:true})});
 b.signal({type:'game',running:true,version:6916});
 b.signal({type:'window',start:100});
 b.signal({type:'ticket',id:'12345678'});
 return {b,calls,callbacks,out}
}
test('sparse live standard clock advances while the rules feed stays connected',()=>{
 const ref={tick:2956,ref:1035,clock:-30,paused:false};
 assert.equal(clockAt(ref,6209),null);
 assert.equal(clockAt(ref,6209,true),50.84375);
 assert.equal(clockAt(ref,ref.tick+121*64,true),null);
 assert.equal(clockAt({...ref,paused:true},6209,true),null);
 const resumed={tick:39908,ref:39909,clock:510.84375,paused:false};
 assert.equal(clockAt(resumed,39908,true),null);
 assert.equal(clockAt(resumed,40822,true),525.109375);
 assert.equal(clockAt({...resumed,ref:39910},40822,true),null)
});
test('owner purchase and upgrade publish immediately in the same tick',t=>{
 const {b,callbacks,out}=relay(t),notes=[];
 b.note=(type,data)=>notes.push({type,...data});
 b.signal({type:'local',value:1});
 const p={tick:2956,hero:1,slot:1,local_identity:'76561197960265729',items:[],skills:[],upgrades:[]};
 callbacks.players(p);
 callbacks.clock({tick:2956,ref:1035,clock:-30,paused:false,game_kind:1});
 for(let slot=2;slot<=12;slot++)callbacks.players({tick:2956,hero:slot,slot,items:[]});
 const read=()=>JSON.parse(fs.readFileSync(path.join(out,'12345678/broadcast-latest.json')));
 assert.equal(read().samples,1);
 callbacks.players({...p,tick:6209,items:[1342610602]});
 assert.equal(read().gameSec,50.84375);
 assert.equal(read().estimatedClock,true);
 assert.deepEqual(read().players[1].items,[1342610602]);
 const updated={...p,tick:6209,items:[1342610602],upgrades:[65536]};
 callbacks.players(updated);callbacks.players(updated);
 assert.deepEqual(read().players[1].upgrades,[65536]);
 assert.equal(notes.filter(x=>x.type==='broadcast_self_update').length,2);
 assert.equal(read().samples,3)
});
test('a second build in one tick is evaluated exactly once without replaying older ticks',()=>{
 const s=live(),a={...scenarios(lib,'negative')[1],tick:5};
 s.slot=1;s.ingest(a);
 const b=structuredClone(a);b.players[0].levels[0]++;
 const c=structuredClone(b);c.players[0].items.push(1342610602);
 s.ingest(b);s.ingest(c);s.ingest(c);s.ingest({...a,tick:4});
 assert.equal(s.serial,3);
 assert.deepEqual(s.me.items,c.players[0].items);
 assert.deepEqual(s.me.levels,b.players[0].levels)
});
test('latency pairs the first matching build and excludes unrelated matches and invalid time anchors',()=>{
 assert.equal(anchors('',100,200000),null);
 const player={slot:1,hero:1,items:[]};
 const latest={id:'12345678',session:100,version:6916,selfSlot:1,players:{1:player},at:130000};
 const rows=[{session:100,tick:100,player},{session:100,tick:120,at:125000,player:{...player,items:[1342610602]}},
   {session:100,tick:121,at:126000,snapshot:true,gameSec:4,selfSlot:1}];
 const d={at:126300,source:'live',tick:121,sec:4,slot:1,hero:1,version:6916,route:[1],items:[1342610602]};
 const r=timings(rows,[{...d,matchId:'99999999',at:126010},d],latest,null);
 assert.equal(r.events[0].localMs,1300);assert.equal(r.events[0].totalMs,undefined)
});
test('rejoining the same unfinished match resubscribes once',t=>{
 const {b,calls}=relay(t);
 b.end();b.signal({type:'ticket',id:'12345678'});b.signal({type:'window',start:200});
 b.signal({type:'ticket',id:'12345678'});
 assert.equal(calls.filter(([,k])=>k==='players').length,2);
 assert.ok(b.ctrl)
});
test('account switch must discard the previous identity',t=>{
 const {b,callbacks,out}=relay(t);
 b.signal({type:'local',value:1});
 callbacks.players({tick:1,hero:1,slot:1,local_identity:'76561197960265729',items:[]});
 b.signal({type:'local',value:2});
 callbacks.players({tick:2,hero:1,slot:1,local_identity:'76561197960265729',items:[]});
 b.stop();
 const s=JSON.parse(fs.readFileSync(path.join(out,'12345678/broadcast-latest.json')));
 assert.ok(!s.selfSlot)
});
test('brawl archive keeps original mode, hand and slot; empty hands do not become standard builds',()=>{
 const draft={hero:1,round:1,cards:[1378931225,1548066885,668299740]};
 const rows=[{player:{slot:1,hero:1,items:[]}},{player:{slot:2,hero:2,items:[]}},
   {snapshot:true,tick:150,mode:'draft',selfSlot:1,gameSec:20,draft},
   {snapshot:true,tick:160,mode:'draft',selfSlot:1,gameSec:21}];
 const frames=replay(rows.map(x=>JSON.stringify(x)).join('\n'),null,6916);
 assert.equal(frames[0].mode,'draft');assert.deepEqual(frames[0].draft,draft);
 const s=live();s.change('archive',frames,'12345678');
 assert.ok(s.result.draft);s.select(2);assert.ok(s.result.error);s.select(1);s.seek(1);assert.ok(s.result.error);assert.ok(!s.result.routes)
});
test('failed budget write cannot send a request or leave the reviewer busy',async()=>{
 let sent=false;
 const r=new Reviewer(()=>{throw Error('storage unavailable')},async()=>{sent=true});
 const ledger={calls:0,tokens:0},codes=[];
 await r.run({context:{},settings:defaults(),ledger,current:()=>true,report:c=>codes.push(c)});
 assert.equal(sent,false);assert.ok(!r.controller);assert.equal(ledger.calls,0);assert.equal(ledger.tokens,0);
 assert.deepEqual(codes,['storage'])
})
