import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readSeed} from '../app/knowledge/store.mjs';
import {Session,defaults} from '../app/session.mjs';
import {context} from '../app/agent/policy.mjs';
import {liveFacts} from '../app/agent/live.mjs';
import {battleView} from '../app/agent/battle.mjs';
import {readStrategy,saveStrategy,emptyRules} from '../app/agent/strategy.mjs';
import {run} from '../app/agent/runtime.mjs';
import {gateway,Audit} from '../app/agent/gateway.mjs';
const pack=readSeed(),{lib}=pack;
const rules={...emptyRules(),general:'优先核心装',personal:'尽量少用主动',heroes:{1:'注意点燃',13:'不要主动装备'}};
function sample(){
 const s=new Session(lib,[],{settings:{...defaults(),agentConsent:true,auto:true},profiles:{}});
 s.slot=1;s.strategy=rules;
 const players=Array.from({length:12},(_,k)=>({slot:k+1,team:k<6?2:3,hero:k===0?1:13,
    items:k===1?[805079544]:[],levels:[0,0,1,-1],level:9,kills:k,deaths:1,assists:7,net:1000+k*100,damage:200*k,
    accountId:12345678,steamId:'private',username:'not-for-model'}));
 s.ingestObservation({players,mode:'standard',version:lib.version,sec:520,tick:1,at:Date.now()});
 return s
}
test('userData rules survive application updates, backup recovery and unsupported future schemas',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'planner-rules-')),file=path.join(dir,'coach-strategy.json');
 t.after(()=>{for(const f of [file,file+'.bak'])if(fs.existsSync(f))fs.unlinkSync(f);fs.rmdirSync(dir)});
 assert.deepEqual(readStrategy(file).rules,emptyRules());
 saveStrategy(file,rules);
 assert.deepEqual(readStrategy(file).rules,rules);
 saveStrategy(file,{...rules,personal:'多用被动'});
 assert.equal(readStrategy(file).rules.personal,'多用被动');
 fs.writeFileSync(file,'{');
 assert.deepEqual(readStrategy(file).rules,rules);
 assert.match(readStrategy(file).warning,/备份/);
 saveStrategy(file,rules);
 assert.throws(()=>saveStrategy(file,{...rules,general:'a'.repeat(601)}));
 assert.deepEqual(readStrategy(file).rules,rules);
 fs.writeFileSync(file,'{"schema":2}');
 assert.equal(readStrategy(file).locked,true);
 assert.throws(()=>saveStrategy(file,rules),/PROTECTED/);
 assert.equal(fs.readFileSync(file,'utf8'),'{"schema":2}')
});
test('only current hero policy enters standard tasks, independently of vote memory',()=>{
 const s=sample(),c=context(s,'recommend','','auto');
 assert.deepEqual(c.strategy,{general:rules.general,personal:rules.personal,hero:rules.heroes[1]});
 assert.equal(c.memory,null);assert.equal(c.noActive,false);
 assert.equal(context(s,'skill','').strategy.hero,'注意点燃');
 for(const task of ['qa','update']){
   const x=context(s,task,'');
   assert.equal(x.strategy,null);assert.deepEqual(x.players,[]);assert.equal(x.previous,null)
 }
 s.select(2);
 const x=context(s,'recommend','','auto');
 assert.equal(x.noActive,true);
 assert.ok(liveFacts(lib,x).input.items.every(row=>!row[2].includes('主动')));
 s.strategy={...rules,enabled:false};
 assert.equal(context(s,'recommend','','auto').strategy,null);
 s.strategy={...rules,general:'token dummy-secret'};
 assert.doesNotMatch(JSON.stringify(context(s,'recommend','','auto','dummy-secret')),/dummy-secret/)
});
test('complete teams, observed counters, historical stats and absence of private fields',()=>{
 const s=sample();s.confirm(['01'],.6,1);
 const ctx=context(s,'recommend','','auto');
 const {input}=liveFacts(lib,ctx),b=input.battle;
 assert.equal(b.roster.length,12);assert.equal(b.netLead,-3600);assert.deepEqual(b.enemyLeaders,[12]);
 assert.equal(b.roster[11].damage,2200);assert.deepEqual(b.roster[11].kda,[11,1,7]);
 assert.deepEqual(b.roster[1].items,['武器防护']);
 assert.equal(b.historicalCases[0].confirmed,true);assert.ok(b.historicalCases[0].allyHolders.includes(2));
 assert.equal(b.confirmedCoverage,.6);assert.ok(input.stats.length>0);
 assert.doesNotMatch(JSON.stringify(input),/private|accountId|steamId|not-for-model/);
 ctx.players[9].net=null;
 assert.equal(battleView(lib,ctx).netLead,null);
 assert.deepEqual(battleView(lib,ctx).enemyLeaders,[]);
 ctx.players[9].items=[4294967294];ctx.players[9].hero=99001;
 assert.match(battleView(lib,ctx).roster[9].items[0],/未知装备/);
 assert.match(battleView(lib,ctx).roster[9].hero,/未知英雄/)
});
test('previous build is scoped to session, hero, version and game time',()=>{
 const s=sample(),ctx=context(s,'recommend','','auto');
 s.commitDecision(ctx,{kind:'build',routes:[{steps:[805079544]}],skill:{slot:1}},()=>{});
 s.ingestObservation({...s.current,sec:521,tick:2});
 assert.deepEqual(battleView(lib,context(s,'recommend','','auto')).previous,{sec:520,items:['武器防护'],skillSlot:1});
 s.ingestObservation({...s.current,sec:821,tick:3});
 assert.equal(context(s,'recommend','','auto').previous,null);
 s.select(2);assert.equal(context(s,'recommend','','auto').previous,null);
 s.change('live',[],'another');assert.equal(s.lastPlan,null)
});
test('longest strategy fits the existing budget with full late-game inventories',async()=>{
 const s=sample();s.strategy={...rules,general:'甲'.repeat(600),personal:'乙'.repeat(300),heroes:{1:'丙'.repeat(500)}};
 const p=structuredClone(s.current);
 for(const row of p.players.slice(1))row.items=Object.values(lib.items).sort((a,b)=>b.name.length-a.name.length).slice(0,12).map(x=>x.id);
 p.sec=1850;s.ingestObservation(p);
 const ctx=context(s,'recommend','','auto'),audit=new Audit(':memory:');
 const call=gateway({audit,ctx,settings:s.store.settings,budgetId:'mock',key:'dummy',signal:new AbortController().signal,
   emit:()=>{},request:async(_,o)=>{
     const {messages}=JSON.parse(o.body),x=JSON.parse(messages[1].content);
     assert.equal(x.strategy.hero.length,500);assert.equal(x.battle.roster[11].items.length,12);
     assert.ok(x.stats.length>0);assert.equal(x.items.length,liveFacts(lib,ctx).input.items.length);
     return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({kind:'abstain',reason:'离线验证'})}}]})}
   }});
 const result=await run({ctx,pack,gateway:call});assert.equal(result.status,'abstained');
 assert.ok(audit.book('mock').tokens<=30000);audit.db.close()
});
