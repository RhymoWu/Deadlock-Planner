import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Backend} from '../app/agent/python.mjs';
import {Personalization} from '../app/agent/personalization.mjs';
import {context,validatePlan} from '../app/agent/policy.mjs';
import {Session,defaults} from '../app/session.mjs';
import {liveFacts} from '../app/agent/live.mjs';
import {offensive} from '../app/agent/roles.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {runAutoGraph} from '../app/agent/auto-graph.mjs';

const pack=readSeed(),{lib}=pack;
const id=name=>Object.values(lib.items).find(i=>i.name===name).id;
const before=['巨型弹匣','高速弹','武器防护'].map(id);
const next=['巨型弹匣','高速弹','元灵防护'].map(id);
function start(t){
  const settings={...defaults(),auto:true,agentConsent:true,memory:true};
  const s=new Session(lib,[],{settings,profiles:{}});
  s.personal=new Personalization(':memory:');
  t.after(()=>s.personal.close());
  s.change('live',[],'133456789');
  s.slot=1;
  s.ingestObservation({tick:7,version:lib.version,sec:400,mode:'standard',selfSlot:1,at:Date.now(),players:[
    {slot:1,team:2,hero:1,items:['特异供奉','扩容弹匣'].map(id),levels:[0,1,2,3]},
    {slot:2,team:3,hero:13,kills:0,items:[]}
  ]});
  return s
}
const ctxFor=s=>context(s,'recommend','下一件装备','auto');
function publish(s,ids=before){
  const ctx=ctxFor(s);
  s.commitDecision(ctx,{kind:'build',routes:ids.map(item=>({steps:[item]}))},()=>{});
  return ctx.runId
}
function vote(s,runId,item,value){
  const v={runId,id:item,vote:value};
  assert.ok(s.react(v));
  assert.ok(s.personal.vote(s,v))
}

test('live memory verifies own slot, closes once after reconnect, and respects sharing controls',t=>{
  const s=start(t),p=s.personal;
  s.snapshot.selfSlot=2;p.observe(s);assert.equal(p.view(1).pending,0);
  s.snapshot.selfSlot=1;s.source='archive';p.observe(s);assert.equal(p.view(1).pending,0);
  s.source='live';p.observe(s);
  p.drain(s,()=>{});p.resume(s.id);
  assert.equal(p.view(1).pending,1);
  s.me.items.push(next[2]);s.me.levels[0]=1;
  p.observe(s);p.drain(s,()=>{});p.saved(+s.id);p.saved(+s.id,s);
  assert.equal(p.view(1).matches,1);
  s.id='133456790';s.me.items.pop();
  const learned=ctxFor(s).memory.learned;
  assert.equal(learned.items[0].id,next[2]);assert.equal(learned.skills[0].slot,0);
  assert.doesNotMatch(JSON.stringify(learned),/133456789|profile|tick|runId/);
  s.store.settings.memory=false;assert.equal(ctxFor(s).memory,null);
  s.store.settings.localLearning=false;p.observe(s);assert.equal(p.view(1).pending,0);
  p.clear(1);assert.equal(p.view(1).matches,0)
});

test('votes reject stale, forged and repeated events, and keep exclusions within this turn',t=>{
  const s=start(t),run=publish(s);
  for(const v of [{id:next[2],runId:run,vote:-1},{id:before[0],runId:'old',vote:1},{id:before[0],runId:run,vote:2}])
    assert.equal(s.react(v),false);
  vote(s,run,before[0],1);assert.equal(s.react({runId:run,id:before[0],vote:1}),false);
  vote(s,run,before[2],-1);assert.equal(s.decisions.build,undefined);
  assert.equal(s.react({runId:run,id:before[1],vote:-1}),false);
  const second=publish(s,next);
  vote(s,second,next[2],-1);
  const ctx=ctxFor(s),facts=liveFacts(lib,ctx);
  assert.ok(s.likes.has(before[0]));
  assert.deepEqual(ctx.feedback.skip,[before[2],next[2]]);
  assert.deepEqual(facts.input.replacement.keep.map(k=>facts.evidence.get(k).itemId),before.slice(0,2));
  assert.ok(!facts.input.items.some(([k])=>ctx.feedback.skip.includes(facts.evidence.get(k).itemId)));
  s.ingestObservation({...s.current,tick:8,players:s.current.players.map(p=>({...p,net:9999}))});
  assert.ok(ctxFor(s).feedback);
  s.ingestObservation({...s.current,tick:9,players:s.current.players.map(p=>({...p,levels:[1,1,2,3]}))});
  assert.equal(ctxFor(s).feedback,undefined);
  assert.equal(s.likes.size,0)
});

test('removing the last damage option limits the replacement to legal offensive items',t=>{
  const s=start(t),ids=['巨型弹匣','耐力补给','疾跑靴'].map(id);
  vote(s,publish(s,ids),ids[0],-1);
  const facts=liveFacts(lib,ctxFor(s)),locked=facts.input.replacement.keep;
  assert.equal(locked.length,2);assert.equal(facts.input.replacement.add,1);
  for(const [key] of facts.input.items)if(!locked.includes(key))assert.ok(offensive(lib.items[facts.evidence.get(key).itemId]))
});

test('a failed damage check sends concrete legal keys on the next graph turn',async t=>{
  const s=start(t),ctx=ctxFor(s),facts=liveFacts(lib,ctx);
  let requests=0;
  const result=await runAutoGraph({pack,ctx,gateway:({messages})=>{
    const input=JSON.parse(messages[1].content);
    const names=++requests===1?['耐力补给','疾跑靴','子弹坚甲']:before.map(i=>lib.items[i].name);
    if(requests===2){
      assert.equal(input.retry.code,'NEED_DAMAGE_OPTION');
      assert.deepEqual(input.retry.requireAny,facts.damageKeys);
      assert.ok(input.retry.requireAny.length)
    }
    const plan={comparisons:[[1,0,0],[0,0,0]],skillSlot:2,reason:'扩大弹匣，持续压制。',
      itemKeys:names.map(n=>input.items.find(row=>row[1]===n)[0])};
    return {tool_calls:[{id:'try'+requests,function:{name:'validate_plan',arguments:JSON.stringify(plan)}}]}
  }});
  assert.equal(requests,2);assert.equal(result.status,'validated')
});

for(const python of [true,false])test((python?'Python':'JS')+' graph repairs a dropped survivor and recomputes every share',async t=>{
  const s=start(t),run=publish(s),events=[];
  vote(s,run,before[0],1);vote(s,run,before[2],-1);
  const ctx=ctxFor(s);
  const backend=python?new Backend(pack):null;
  if(backend){t.after(()=>backend.close());assert.ok(await backend.ready)}
  let requests=0;
  const opts={pack,ctx,emit:(e,data)=>events.push({e,...data}),gateway:({messages})=>{
    const input=JSON.parse(messages[1].content);
    assert.equal(input.replacement.add,1);
    assert.ok(!input.items.some(row=>row[1]==='武器防护'));
    assert.ok(input.preferences.learned.items.length>0);
    const names=++requests===1?['巨型弹匣','铜皮铁骨','元灵防护']:next.map(i=>lib.items[i].name);
    if(requests===2)assert.equal(input.retry.code,'KEEP_CANDIDATES');
    const plan={comparisons:[[1,0,0],[0,0,0]],skillSlot:2,reason:'扩大弹匣，持续压制。',
      itemKeys:names.map(n=>input.items.find(row=>row[1]===n)[0])};
    return {tool_calls:[{id:'try'+requests,function:{name:'validate_plan',arguments:JSON.stringify(plan)}}]}
  }};
  const result=await (python?backend.run(opts):runAutoGraph(opts));
  assert.equal(requests,2);assert.deepEqual(result.decision.routes.map(r=>r.steps[0]),next);
  assert.deepEqual(result.decision.weights,[37,32,31]);
  assert.equal(validatePlan(lib,ctx,result.decision,new Map()),null);
  assert.equal(events.filter(r=>r.e==='plan.validated').length,1);
  if(python)assert.deepEqual(events.find(r=>r.e==='graph.completed').nodes,['adapt','model','validate','repair','model','validate','submit'])
});
