import {existingProfile} from '../app/agent/profile-path.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {dir,version} from './release-path.mjs';

const packed=process.argv.includes('--pack');
const base=packed?path.resolve(dir,'resources/app'):'.';
const load=name=>import(pathToFileURL(path.resolve(base,name)));
const root=process.env.PLANNER_MATCH_DIR||=path.join(existingProfile(process.env.APPDATA),'matches');
const {checkCapture}=await load('app/health.mjs');
const {frame,replay}=await load('app/frames.mjs');
const {readSeed}=await load('app/knowledge/store.mjs');
const {Session,defaults}=await load('app/session.mjs');
const {context}=await load('app/agent/policy.mjs');
const {gameRoot}=await load('app/game-assets.mjs');
const {lib}=readSeed();
let log='';
try{if(gameRoot)log=fs.readFileSync(path.join(gameRoot,'console.log'),'utf8')}catch{/* Archive replay works without a local game log. */}
const ticket=[...log.matchAll(/^\d\d\/\d\d \d\d:\d\d:\d\d \[SteamNet(?:working)?Sockets\]\s+Received\s+Steam\s+datagram\s+ticket .*?\bmatch_?id\s*[:=]\s*([1-9]\d{6,10})\b/gm)].at(-1);
const archived=fs.readdirSync(root).filter(id=>/^[1-9]\d{6,10}$/.test(id)&&['broadcast-latest.json','broadcast.jsonl','match.json'].every(f=>fs.existsSync(path.join(root,id,f))));
const id=archived.sort((a,b)=>fs.statSync(path.join(root,b,'broadcast-latest.json')).mtimeMs-fs.statSync(path.join(root,a,'broadcast-latest.json')).mtimeMs)[0];
assert.ok(id,'No completed local archive');
const read=file=>fs.readFileSync(path.join(root,id,file),'utf8');
const hashes=()=>['broadcast-latest.json','broadcast.jsonl','match.json'].map(f=>createHash('sha256').update(read(f)).digest('hex'));
const before=hashes();
const raw=JSON.parse(read('broadcast-latest.json')),roster=JSON.parse(read('match.json'));
assert.equal(String(raw.id),id);assert.equal(String(roster.match_id),id);
const frames=replay(read('broadcast.jsonl'),roster,raw.version);
assert.ok(frames.length>0);
const session=new Session(lib,[],{settings:defaults(),profiles:{}});
session.change('archive',frames,id);
let checked=0,events=0,unknown=0;
const unique=new Set();
function verify(f){
  assert.equal(checkCapture(f),'背包记录完整');
  for(const p of f.players){
    if(!p.rawItems)continue;
    assert.deepEqual([...p.items,...p.eventItems].sort(),[...p.rawItems].sort());
    checked++;events+=p.eventItems.length;
    for(const item of p.eventItems)unique.add(item);
    unknown+=p.items.filter(item=>!lib.items[item]).length
  }
}
for(let i=0;i<frames.length;i++){
  session.seek(i);assert.equal(session.current.tick,frames[i].tick);
  assert.ok(!i||frames[i].tick>frames[i-1].tick);
  verify(session.current)
}
const last=frame(raw,roster),me=last.players.find(p=>p.slot===raw.selfSlot);
assert.ok(me);assert.equal(last.players.length,roster.players.length);
assert.ok(Number.isFinite(last.sec));assert.deepEqual(me.rawItems,raw.players[raw.selfSlot].items);
const stats={release:version,packed,logTicketMatchesArchive:ticket?.[1]===id,postmatchIdMatches:true,clientVersion:raw.version,
  receivedRows:raw.received,savedSnapshots:raw.samples,playableFrames:frames.length,checkedInventories:checked,
  eventOccurrencesAcrossFrames:events,uniqueEventIds:unique.size,unclassifiedAcrossFrames:unknown,
  final:{players:last.players.length,skillsMapped:last.players.filter(p=>p.levels.every(Number.isInteger)).length,
    rawItems:last.players.flatMap(p=>p.rawItems??[]).length,eventItems:last.players.flatMap(p=>p.eventItems).length,
    unknownShopIds:last.players.flatMap(p=>p.items??[]).filter(i=>!lib.items[i]).length,
    selfRaw:me.rawItems.length,selfShop:me.items.length,selfEvents:me.eventItems.length}};
const attempt=(f,allowNewer=true)=>{
  session.change('archive',[f],id);session.allowNewer=allowNewer;
  try{context(session,'recommend','测试');return 'eligible'}catch(e){return e.message}
};
const future=structuredClone(raw);future.version=Math.max(lib.version,raw.version)+1000000;
const original=frame(future,roster);
assert.equal(original.exactCatalog,false);
assert.deepEqual(original.players.map(p=>p.eventItems),last.players.map(p=>p.eventItems));
assert.equal(attempt(original,false),'VERSION_MISMATCH');
const known=attempt(original);
const changed=future.players[future.selfSlot];
changed.items.push(4294967294);
const newItem=frame(future,roster);
assert.equal(newItem.players.find(p=>p.slot===future.selfSlot).items.at(-1),4294967294);
assert.equal(attempt(newItem),'UNKNOWN_INVENTORY');
changed.hero=999999;
assert.equal(attempt(frame(future,roster)),'UNKNOWN_HERO');
assert.deepEqual(hashes(),before);
stats.regression={catalogMissing:true,knownItemsWithCompatibility:known,unknownItemBlocked:true,unknownHeroBlocked:true,sourceFilesUnchanged:true};
console.log(JSON.stringify(stats,null,2));
if(process.argv.includes('--report'))fs.writeFileSync('docs/collection-regression.json',JSON.stringify(stats,null,2)+'\n')
