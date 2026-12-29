import {existingProfile} from '../app/agent/profile-path.mjs';
// Replay the newest snapshot and the latest completed standard match. Exercise billing and validation offline.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {dir} from './release-path.mjs';
const prefix=process.argv.includes('--pack')?dir+'/resources/app/':'';
const load=name=>import(pathToFileURL(path.resolve(prefix,'app',name+'.mjs')));
const root=process.env.PLANNER_MATCH_DIR||=path.join(existingProfile(process.env.APPDATA),'matches');
const {unpackTrends}=await load('knowledge/trends');
const {readSeed}=await load('knowledge/store'),pack=readSeed(),{lib}=pack;
const {Session,defaults}=await load('session'),{replay}=await load('frames');
const {checkCapture}=await load('health');
const {gameRoot}=await load('game-assets');
const {context,validatePlan}=await load('agent/policy'),{panel}=await load('agent/panel');
const {run}=await load('agent/runtime'),{Audit,gateway}=await load('agent/gateway');
const files=fs.readdirSync(root).filter(x=>/^\d+$/.test(x)).map(x=>path.join(root,x,'broadcast-latest.json'))
  .filter(f=>fs.existsSync(f)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
const latest=files[0],completed=files.find(f=>{
 const roster=path.join(path.dirname(f),'match.json');
 if(!fs.existsSync(roster))return false;
 // A completed Street Brawl has no standard build recommendations to validate.
 return JSON.parse(fs.readFileSync(roster,'utf8')).game_mode!==4&&JSON.parse(fs.readFileSync(f,'utf8')).mode!=='draft'
});
let log='';
try{if(gameRoot)log=fs.readFileSync(path.join(gameRoot,'console.log'),'utf8')}catch{/* Archive replay works without a local game log. */}
const ticket=[...log.matchAll(/Received Steam datagram ticket .*?\bmatch_?id\s*[:=]\s*([1-9]\d{6,10})\b/g)].at(-1);
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
for(const file of new Set([latest,completed].filter(Boolean))){
 const dir=path.dirname(file),raw=read(file);
 assert.equal(String(raw.id),path.basename(dir));
 const roster=file===completed?read(path.join(dir,'match.json')):null;
 if(roster)assert.equal(String(roster.match_id),String(raw.id));
 const text=fs.readFileSync(path.join(dir,'broadcast.jsonl'),'utf8');
 const frames=replay(text.slice(0,text.lastIndexOf('\n')+1),roster,raw.version);
 for(const f of frames){
   assert.notEqual(checkCapture(f),'分类异常');
   assert.ok(f.sec>=0&&f.sec!=null);
 }
 const eligible=frames.filter(f=>f.mode==='standard'&&f.players.some(p=>p.slot===f.selfSlot&&p.items&&lib.heroes[p.hero]&&p.items.every(i=>lib.items[i])));
 const snap=eligible.at(-1);
 console.log({latest:file===latest,completed:!!roster,version:raw.version,frames:frames.length,eligible:eligible.length,
   ticketMatchesLatest:file===latest?ticket?.[1]===String(raw.id):undefined});
 if(!snap){assert.ok(file!==completed);console.log('Awaiting playable frame');continue}
 await check(snap,!!roster)
}
async function check(snap,completed){
const settings={...defaults(),auto:true,agentConsent:true};
const s=new Session(lib,[],{settings,profiles:{}});
s.slot=snap.selfSlot;
s.trends={data:unpackTrends(prefix+'app/trends.gz')};
const hero=snap.players.find(p=>p.slot===snap.selfSlot).hero;
s.strategy={enabled:true,general:'按局势选装',personal:'兼顾续航',heroes:{[hero]:'考虑技能配合'}};
s.ingestObservation({...snap,at:Date.now(),sec:-1});
assert.throws(()=>context(s,'recommend','测试','auto'),/INVALID_MODE/);
s.ingestObservation({...snap,at:Date.now()});
let ctx;
try{ctx=context(s,'recommend','测试','auto')}catch(e){
  if(!completed||e.message!=='VERSION_MISMATCH')throw e;
  console.log('Archived catalog failed strict compatibility, testing explicit tray opt-in in memory');
  s.allowNewer=true;
  ctx=context(s,'recommend','测试','auto')
}
const audit=new Audit(':memory:');
let expected=[],requests=0,observed;
const events=[];
const result=await run({ctx,pack:{...pack,market:s.trends.data},emit:(event,d)=>events.push({event,...d}),gateway:gateway({audit,budgetId:'offline',settings,key:'dummy',ctx,
  signal:new AbortController().signal,emit:()=>{},request:async(_,opts)=>{
    const {messages,tools}=JSON.parse(opts.body);
    const x=JSON.parse(messages[1].content);
    const name=requests===0?'get_item_statistics':tools[0].function.name;
    requests++;
    assert.ok(tools.some(t=>t.function.name===name));
    let args=x;
    if(requests===1){
      args={view:'timing',heroId:x.heroId};
    }else if(requests===2){
      assert.equal(name,'validate_plan');
      const hit=JSON.parse(messages.at(-1).content).data.hits[0];
      assert.ok(hit.samples>0&&hit.entityId==='stats:timing:'+x.heroId+':'+hit.itemId);
      assert.equal(x.strategy.hero,'考虑技能配合');
      const b=x.battle;
      assert.ok(x.trends.popular.length);
      if(b.enemyLeaders.length)assert.ok(x.trends.against[0].observations.length);
      assert.equal(b.roster.length,snap.players.length);
      assert.equal(b.netLead,s.intel.diff);
      assert.ok(!/steamId|accountId|apiKey|username/i.test(messages[1].content));
      for(const p of snap.players){
        const row=b.roster.find(r=>r.slot===p.slot);
        assert.equal(row.net,p.net??null);
        assert.deepEqual(row.items?.map(i=>b.gearByIndex?b.gearByIndex[i]:i)??null,p.items?.map(id=>lib.items[id]?.name??'未知装备#'+id)??null)
      }
      observed={popular:x.trends.popular.length,opponents:x.trends.against.length,players:b.roster.length,netKnown:b.netLead!=null,stats:x.stats.length,cases:b.historicalCases.length};
      const choices=x.items.filter(r=>!r[2].includes('灌注')).sort((a,b)=>Number(b[1]===lib.items[hit.itemId].name)-Number(a[1]===lib.items[hit.itemId].name)).slice(0,x.count);
      expected=choices.map(row=>row[1]);
      args={citations:[hit.evidenceId],comparisons:[[2,-1,1],[1,0,0]].slice(0,choices.length-1),itemKeys:choices.map(row=>row[0]),skillSlot:x.skillSlots[0],reason:'增强续航，方便持续输出。'}
    }
    return {ok:true,json:async()=>({usage:{total_tokens:13000},choices:[{message:{tool_calls:[{id:'c'+requests,function:{name,arguments:JSON.stringify(args)}}]}}]})}
  }})});
assert.equal(result.status,'validated');
assert.equal(validatePlan(lib,ctx,result.decision,new Map(result.evidence.map(x=>[x.evidenceId,x]))),null);
s.commitDecision(ctx,result.decision,()=>{});
const hud=panel(lib,s.decisions,snap,s.me);
assert.deepEqual(hud.cards.map(c=>c.name),expected);
assert.equal(requests,3);
if(expected.length===3)assert.deepEqual(hud.cards.map(c=>c.label),['43%','31%','26%']);
assert.equal(events.find(e=>e.event==='knowledge.delivered').phaseRows,observed.stats);
const returned=events.find(e=>e.event==='knowledge.returned').keys;
assert.ok(result.evidence.some(hit=>returned.includes(hit.evidenceId)));
observed.lookupRows=returned.length;
observed.cited=result.evidence.filter(hit=>returned.includes(hit.evidenceId)).length;
assert.equal(expected.length,Math.min(3,result.decision.routes?.length??0));
if(expected.length)assert.ok(context(s,'recommend','测试','auto').previous);
console.log({version:snap.version,knowledge:lib.version,reference:hud.referenceVersion,sec:snap.sec,cards:hud.cards.length,
  ...observed,skill:!!s.decisions.skill,requests,reserve:audit.book('offline').tokens});
audit.db.close();

}
