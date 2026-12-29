import {existingProfile} from '../app/agent/profile-path.mjs';
// Offline test only. Reuse the archived Beta 7 picks and simulate comparisons and copy.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {dir} from '../scripts/release-path.mjs';
const match=process.env.PLANNER_TEST_MATCH;
if(!/^[1-9]\d{6,10}$/.test(match??''))throw Error('Set PLANNER_TEST_MATCH for your local archive');
const source=path.join(process.env.PLANNER_MATCH_DIR||path.join(existingProfile(process.env.APPDATA),'matches'),match);
const base=process.argv.includes('--pack')?dir+'/resources/app/':'';
const load=p=>import(pathToFileURL(path.resolve(base,'app',p+'.mjs')));
const {Session,defaults}=await load('session'),{replay}=await load('frames'),{readSeed}=await load('knowledge/store');
const {context}=await load('agent/policy'),{panel}=await load('agent/panel'),{run}=await load('agent/runtime');
const {Trends}=await load('knowledge/trends');
const read=n=>fs.readFileSync(path.join(source,n),'utf8');
const frames=replay(read('broadcast.jsonl'),JSON.parse(read('match.json')),6962);
const before=JSON.parse(fs.readFileSync('docs/coach-role-update-beta7.json')).roleTests;
const pack=readSeed(),{lib}=pack;
const samples=[
 ['C-fire',[[3,2,1],[1,-1,2]],'先拿明辉匕首蹭到灵魅，压下她的射速再对枪。'],
 ['H22',[[2,-1,1],[1,0,0]],'先盯着灵魅打出沉默，别给她交技能的机会。'],
 ['H-both',[[2,1,2],[0,-1,2]],'先把灵魅黏住，她就拉不开距离了。'],
 ['W-fire',[[2,1,0],[1,0,1]],'水银充好了再开全自动，正好把子弹补满。']
];
for(const [target,comparisons,reason] of samples){
 const prev=before.find(r=>r.target===target&&r.trial===1);
 const frame=frames.find(f=>f.sec===prev.sec&&f.players.length===12);
 const session=new Session(lib,[],{settings:{...defaults(),auto:true,agentConsent:true},profiles:{}});
 session.trends=new Trends('.work/test-no-stats',()=>false,()=>{});
 session.slot=prev.slot;
 session.allowNewer=true;
 session.focusEnemy={slot:prev.focus[0].slot,hero:prev.slot===10?13:7};
 session.ingestObservation({...frame,selfSlot:prev.slot,at:Date.now()});
 if(prev.signals.length)session.confirm(prev.signals,0,null);
 assert.deepEqual(session.me.items.map(id=>lib.items[id].name),prev.bag);
 const ctx=context(session,'recommend','按局面推荐下一件装备及加点方向。','auto');
 const issues=[];
 const result=await run({pack,ctx,emit:(name,d)=>{if(name==='tool.failed')issues.push(d.code)},gateway:async({messages,tools,round})=>{
   const x=JSON.parse(messages[1].content),name=tools[0].function.name;
   let args=x;
   if(round===1){
     const itemKeys=prev.cards.map(([n])=>x.items.find(i=>i[1]===n)[0]);
     args={itemKeys,comparisons,reason:target==='C-fire'?'元灵压制降射速，强化持续输出。':reason,skillSlot:prev.skill[0]-1,imbueSlot:prev.cards.find(c=>c[2]!=null)?.[2]};
   }else if(name==='validate_plan'){
     assert.equal(target,'C-fire',JSON.stringify(issues));
     assert.ok(x.requiredEnemies.includes('灵魅'));args={reason}
   }
   return {tool_calls:[{id:'r'+round,function:{name,arguments:JSON.stringify(args)}}]}
 }});
 session.commitDecision(ctx,result.decision,()=>{});
 const hud=panel(lib,session.decisions,frame,session.me);
 assert.equal(hud.reason,reason);
 assert.deepEqual(issues,target==='C-fire'?['STIFF_REASON']:[]);
 assert.deepEqual(hud.cards.map(c=>c.name),prev.cards.map(c=>c[0]));
 assert.equal(hud.cards.reduce((t,c)=>t+parseInt(c.label),0),100);
 console.log(target,prev.hero,prev.sec,hud.cards.map(c=>c.name+c.label).join('/'),hud.skill,hud.reason,issues);
}
