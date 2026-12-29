import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readSeed,unpack} from '../app/knowledge/store.mjs';
import {Session,defaults} from '../app/session.mjs';
import {context,limits,validatePlan} from '../app/agent/policy.mjs';
import {liveFacts,liveDecision} from '../app/agent/live.mjs';
import {liveLookups,liveSpec,registry} from '../app/agent/contracts.mjs';
import {toolbox} from '../app/agent/tools.mjs';
import {assistantMessage,prepareMessages} from '../app/agent/runtime.mjs';
import {compactLookup} from '../app/agent/lookup-context.mjs';

const load=name=>unpack(readFileSync(new URL('../app/'+name+'.gz',import.meta.url)));
const pack={...readSeed(),market:load('trends')}, {lib}=pack;
const sample=load('sample').findLast(f=>f.sec<=1200);
const bytes=x=>Buffer.byteLength(JSON.stringify(x));
const call=(id,name,args)=>({id,function:{name,arguments:JSON.stringify(args)}});
const reply=(c,result)=>({role:'tool',tool_call_id:c.id,content:JSON.stringify(result)});
function fixture(){
  const s=new Session(lib,[],{settings:{...defaults(),auto:true,agentConsent:true},profiles:{}});
  s.slot=6;s.trends={data:pack.market};
  s.ingestObservation({...sample,mode:'standard',at:Date.now()});
  const ctx=context(s,'recommend','按局面推荐下一件装备及加点方向。','auto');
  ctx.strategy={general:'优先利用已有组件',hero:'留意敌方控制'};
  ctx.memory={style:'steady',votes:[]};
  ctx.cases[0].confirmed=true;
  ctx.previous={sec:1110,items:ctx.me.items.slice(0,1),skill:1};
  const live=liveFacts(lib,ctx),all=registry(ctx.task);
  const specs=[liveSpec(all.find(t=>t.name==='validate_plan'),live.input),...liveLookups(all)];
  const {initial,input}=prepareMessages(ctx,pack,limits('recommend',true),specs,live,true);
  const box=toolbox(pack,ctx,null,()=>{},live);
  const search=call('lookup','search_item_knowledge',{query:input.items[1][1],scope:'item',topK:3});
  const stats=call('stats','get_item_statistics',{heroId:ctx.me.hero,view:'timing'});
  const read=async c=>reply(c,await box.execute(specs.find(t=>t.name===c.function.name),c,1));
  return {ctx,input,initial,live,search,stats,read}
}

test('full-plan retry without tools keeps every choice, next skill, focus, rules and roster',()=>{
  const {input,initial,live}=fixture(),first=JSON.parse(initial[1].content);
  const messages=compactLookup(input,initial,live),after=JSON.parse(messages[1].content);
  assert.notEqual(messages,initial);
  assert.deepEqual(messages[0],initial[0]);
  assert.ok(bytes(messages[1])<.85*bytes(initial[1]));
  assert.ok(first.items.some(r=>r[6]?.length)&&first.items.some(r=>r[2].includes('灌注')));
  const keys=rows=>rows.map(([key,name,type,cost,,...rest])=>[key,name,type,cost,...rest]);
  assert.deepEqual(keys(after.items),keys(first.items));
  assert.ok(after.statsPartial&&after.stats.length>0&&after.stats.length<first.stats.length);
  assert.ok(after.battle.historicalCases.some(c=>c.confirmed));
  const stable=({items,stats,statsPartial,battle:{historicalCases,...battle},...rest})=>({battle,...rest});
  assert.deepEqual(stable(after),stable(first));
  assert.deepEqual(compactLookup(input,messages,live),messages)
});

test('two serial reads retain both citation sets and permit selecting only unqueried alternatives',async()=>{
  const {ctx,input,initial,live,search,stats,read}=fixture();
  const first=compactLookup(input,[...initial,assistantMessage([search]),await read(search)],live);
  const full=[...first,assistantMessage([stats]),await read(stats)];
  const original=structuredClone({input,full,evidence:live.evidence});
  const messages=compactLookup(input,full,live);
  assert.deepEqual({input,full,evidence:live.evidence},original);
  assert.deepEqual(messages.slice(2,4),first.slice(2));
  assert.deepEqual(compactLookup(input,messages,live),messages);
  const [a,b]=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  assert.deepEqual([a.callId,b.callId],['lookup','stats']);
  assert.equal(a.data.hits[0].name,input.items[1][1]);
  assert.ok(b.data.warning&&b.data.window&&b.data.hits[0].samples>0);
  for(const r of [a,b]){
    assert.deepEqual(r.data.hits.map(h=>h.evidenceId),r.evidenceIds);
    for(const h of r.data.hits){
      assert.ok(h.excerpt.length<=120&&!h.sourceRef);
      assert.ok(live.evidence.get(h.evidenceId).sourceRef);
      assert.equal(h.entityId,live.evidence.get(h.evidenceId).entityId)
    }
  }
  const seen=new Set([...a.data.hits,...b.data.hits].map(h=>h.entityId));
  const x=JSON.parse(messages[1].content);
  const itemKeys=x.items.filter(([key,,type])=>!type.includes('灌注')&&!seen.has(live.evidence.get(key).entityId))
    .slice(0,x.count).map(row=>row[0]);
  const d=liveDecision(lib,ctx,live,{itemKeys,weights:[50,30,20],skillSlot:x.skillSlots[0],reason:'贴近后再打重拳。'});
  assert.equal(validatePlan(lib,ctx,d,live.evidence),null);
  assert.deepEqual(d.routes.map(r=>r.steps[0]),itemKeys.map(k=>live.evidence.get(k).itemId))
});

test('mixed reads, deferred validation and lookup errors retain complete call/reply pairs',async()=>{
  const {input,initial,live,search,read}=fixture();
  const plan=call('plan','validate_plan',{}),bad=call('retry','get_item_statistics',{});
  const deferred=reply(plan,{ok:false,error:{code:'SEPARATE_PLAN'}});
  const calls=assistantMessage([search,plan,bad]),failure=await read(bad);
  const raw=[...initial,{role:'user',content:'上次未收到工具调用。请重试。'},calls,await read(search),deferred,failure];
  const messages=compactLookup(input,raw,live);
  assert.deepEqual(messages[2],calls);
  assert.deepEqual(messages.slice(3).map(m=>m.tool_call_id),['lookup','plan','retry']);
  assert.deepEqual(messages.slice(-2),[deferred,failure]);
  assert.equal(JSON.parse(failure.content).error.code,'INVALID_ARGS');
  assert.ok(bytes(messages[3])<bytes(raw[4]))
});
