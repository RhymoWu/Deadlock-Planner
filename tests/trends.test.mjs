import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {readSeed} from '../app/knowledge/store.mjs';
import {Trends,aggregate,unpackTrends,itemRows,trendContext} from '../app/knowledge/trends.mjs';
import {defaults,migrateBudget} from '../app/session.mjs';
import {LastAdvice} from '../app/agent/panel.mjs';
import {registry} from '../app/agent/contracts.mjs';
import {toolbox} from '../app/agent/tools.mjs';
const market=unpackTrends('app/trends.gz'),pack=readSeed(),{lib}=pack;
const heroId=13,weapon=805079544;
const source=(bucket,wins=40)=>({bucket,start:1,end:604800,rows:[
 {bucket:heroId,item_id:weapon,matches:100,wins,losses:100-wins,avg_buy_time_s:357.8}]});
test('budget migration preserves custom caps, consent and prior usage',()=>{
 const store={settings:{...defaults(),calls:24,tokens:96000},ledgers:{match:{calls:22}}};
 assert.equal(migrateBudget(store),true);assert.equal(store.settings.calls,480);
 assert.equal(store.settings.tokens,1920000);assert.equal(store.ledgers.match.calls,22);
 assert.equal(store.settings.agentConsent,false);
 store.settings.calls=24;store.settings.tokens=96000;
 assert.equal(migrateBudget(store),false);assert.equal(store.settings.calls,24);
 const custom={settings:{calls:48,tokens:96000}};
 migrateBudget(custom);assert.deepEqual(custom.settings,{calls:48,tokens:96000})
});
test('historical display keeps a copy without run ID and cannot cross a match boundary',()=>{
 const last=new LastAdvice(),scope='match/slot/hero';
 const fresh={runId:'r',cards:[{id:weapon,label:'100%'}],skill:'1 · 技能',reason:'理由'};
 last.show(fresh,'',scope);fresh.cards[0].id=0;
 for(const notice of ['同步比赛时钟','AI 正在检索','预算不足','对局暂停']){
   const view=last.show(null,notice,scope);
   assert.equal(view.runId,undefined);assert.equal(view.notice,notice);assert.equal(view.previous,true);
   assert.equal(view.cards[0].id,weapon);assert.equal(view.skill,fresh.skill)
 }
 assert.equal(last.show(null,'准备更新','next'),null);
 assert.equal(last.show(null,'',scope),null)
});
test('bundled data covers every hero in both roles with a mechanism case and known IDs',()=>{
 assert.ok(market);
 for(const h of Object.values(lib.heroes)){
   const cases=lib.cases.filter(c=>c.valid&&c.skill_side!=='ally'&&c.targets.includes(h.id));
   assert.ok(cases.length,h.name);assert.ok(cases.every(c=>c.item_ids.every(i=>lib.items[i])));
   for(const against of [true,false]){
     const rows=itemRows(market,lib,h.id,against);
     assert.ok(rows.length>0);
     assert.ok(rows.every(r=>r.rate>=0&&r.rate<=100&&r.n>=20&&r.sec>=0))
   }
 }
});
test('chart and knowledge tools report observed win rate and against-minus-global percentage points',async()=>{
 const data=aggregate(source('hero'),source('enemy_hero',47));
 assert.deepEqual(itemRows(data,lib,13,true),[{id:weapon,n:100,sec:358,rate:47,delta:7}]);
 assert.throws(()=>aggregate(source('hero'),source('enemy_hero',102)));
 const box=toolbox({...pack,market:data},{task:'qa',runId:'test'},null,()=>{});
 const spec=registry('qa').find(x=>x.name==='get_item_statistics');
 const args={heroId,itemIds:[weapon],view:'against'};
 const response=await box.execute(spec,{id:'q',function:{name:spec.name,arguments:JSON.stringify(args)}},1);
 assert.equal(response.data.hits[0].rate,47);
 assert.match(response.data.hits[0].excerpt,/358秒/);
 assert.match(response.data.hits[0].excerpt,/7 个百分点/)
});
test('manual enemy focus takes precedence and cannot select an ally',()=>{
 const me={hero:1,slot:1,team:2},enemy={hero:13,slot:10,team:3};
 const ctx={task:'recommend',me,players:[me,enemy],cases:[],noActive:true};
 const data=trendContext(market,lib,ctx,enemy);
 assert.equal(data.against[0].basis,'手动关注');assert.equal(data.against[0].slot,10);
 assert.ok(data.against[0].observations.length);
 assert.equal(trendContext(market,lib,ctx,me).against.length,0);
 assert.equal(trendContext(market,lib,{...ctx,task:'qa'},enemy),null)
});
test('sync uses public buckets only, saves both atomically and handles throttling offline',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'planner-trends-')),file=path.join(dir,'trends.gz');
 t.after(()=>{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(dir)});
 let allowed=false;const calls=[];
 const tr=new Trends(file,()=>allowed,()=>{},async url=>{
   calls.push(url);
   const bucket=new URL(url).searchParams.get('bucket');
   return {ok:true,json:async()=>source(bucket).rows}
 });
 tr.data=null;
 await tr.update(true);assert.equal(calls.length,0);
 allowed=true;await tr.update(true);
 assert.equal(calls.length,2);assert.ok(calls.every(url=>!url.includes('account')&&!url.includes('hero_ids')));
 assert.deepEqual(unpackTrends(file),tr.data);
 const old=tr.data;tr.last=0;
 tr.request=async()=>({ok:false,status:429,headers:new Headers({'retry-after':'3600'})});
 await tr.update(true);assert.equal(tr.data,old);assert.equal(tr.error,'HTTP_429');assert.ok(tr.retry>Date.now());
 assert.deepEqual(unpackTrends(file),old)
});
