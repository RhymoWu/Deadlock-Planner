import test from 'node:test';
import assert from 'node:assert/strict';
import {readSeed} from '../app/knowledge/store.mjs';
import {Session,defaults} from '../app/session.mjs';
import {context,validatePlan} from '../app/agent/policy.mjs';
import {liveDecision,liveFacts} from '../app/agent/live.mjs';
import {Audit,gateway} from '../app/agent/gateway.mjs';
import {run} from '../app/agent/runtime.mjs';
import {panel} from '../app/agent/panel.mjs';
import {systemPrompt} from '../app/agent/prompts.mjs';
const pack=readSeed(),{lib}=pack;
const id=name=>Object.values(lib.items).find(i=>i.name===name).id;
const names=['巨型弹匣','高速弹','武器防护'];
const reason='补齐黄4800，对枪少换一次弹。';
function fixture(levels=[0,1,2,3]){
  const s=new Session(lib,[],{settings:{...defaults(),agentConsent:true,auto:true},profiles:{}});
  s.slot=1;
  const me={slot:1,team:2,hero:1,items:['特异供奉','扩容弹匣'].map(id),levels};
  s.ingestObservation({tick:7,version:lib.version,sec:400,mode:'standard',at:Date.now(),
    players:[me,{slot:2,team:3,hero:13,kills:0,items:[]}]});
  const ctx=context(s,'recommend','不要主动装','auto'),facts=liveFacts(lib,ctx);
  const args={weights:[53,30,17],itemKeys:names.map(n=>facts.input.items.find(r=>r[1]===n)[0]),reason};
  if(facts.input.skillSlots.length)args.skillSlot=2;
  return {s,ctx,facts,args}
}
test('coach sends separate investment totals, net upgrade values and AD/AP exceptions',()=>{
  const {facts}=fixture(),x=facts.input;
  assert.equal(x.held.黄,4000);assert.equal(x.gap4800.黄,800);
  assert.equal(x.items.find(row=>row[1]==='巨型弹匣')[5].黄,4800);
  assert.ok(x.items.every(row=>!row[2].includes('主动')));
  for(const live of [true,false])assert.match(systemPrompt('recommend',live),/纯 AD 英雄不强求紫 4800，纯 AP 英雄不强求黄 4800/);
  assert.doesNotMatch(systemPrompt('draft'),/4800/)
});
test('two model rounds publish a single ordered decision with one skill and a shared reason',async()=>{
  const {s,ctx,args}=fixture();
  const result=await run({ctx,pack,gateway:async({messages,tools,round})=>{
    const name=tools[0].function.name,input=JSON.parse(messages[1].content);
    assert.equal(tools.length,round===1?3:1);
    assert.equal(name,round===1?'validate_plan':'submit_recommendation');
    if(round===2)assert.deepEqual(Object.keys(input),['validationRef','digest']);
    return {tool_calls:[{id:'c'+round,function:{name,arguments:JSON.stringify(round===1?args:input)}}]}
  }});
  assert.equal(result.status,'validated');
  const d=result.decision;
  assert.equal(validatePlan(lib,ctx,d,new Map(result.evidence.map(e=>[e.evidenceId,e]))),null);
  assert.equal(validatePlan(lib,ctx,{...d,skill:{...d.skill,targetLevel:1}},new Map()),'INVALID_SKILL');
  assert.equal(validatePlan(lib,ctx,{...d,routes:d.routes.slice(1)},new Map()),'INVALID_RANKING');
  for(const weights of [[33,33,33],[1,49,50],[50,50],undefined]){
    const changed={...d,weights};if(!weights)delete changed.weights;
    assert.equal(validatePlan(lib,ctx,changed,new Map()),'INVALID_WEIGHTS')
  }
  s.commitDecision(ctx,d,()=>{});
  assert.equal(s.decisions.build.runId,s.decisions.skill.runId);
  const hud=panel(lib,s.decisions,s.snapshot,s.me);
  assert.deepEqual(hud.cards.map(c=>c.name),names);
  assert.deepEqual(hud.cards.map(c=>c.label),['53%','30%','17%']);
  assert.equal(hud.reason,reason);assert.match(hud.skill,/^3 · /)
});
test('bad rankings, extra sentences, missing skill and invalid evidence never publish',()=>{
  const {ctx,facts,args}=fixture();
  for(const bad of [{itemKeys:['i1','i1','i2']},{itemKeys:['i1','i2','bad']},{reason:'一。二。'},{skillSlot:3},{skillSlot:undefined}]){
    assert.throws(()=>liveDecision(lib,ctx,facts,{...args,...bad}))
  }
});
test('unknown levels and maxed skills leave item advice intact',()=>{
  for(const [level,label] of [[null,'等待技能等级'],[3,'已全部点满']]){
    const {s,ctx,facts,args}=fixture(Array(4).fill(level));
    const d=liveDecision(lib,ctx,facts,args);
    assert.equal(validatePlan(lib,ctx,d,facts.evidence),null);
    s.commitDecision(ctx,d,()=>{});
    const p=panel(lib,s.decisions,s.snapshot,s.me);
    assert.equal(p.cards.length,3);assert.equal(p.skill,label)
  }
});
test('unrelated kills do not cancel advice, own upgrade immediately invalidates both parts',()=>{
  const {s,ctx,facts,args}=fixture();
  const d=liveDecision(lib,ctx,facts,args);
  const snap=structuredClone(s.current);snap.players[1].kills++;
  s.ingestObservation(snap);s.commitDecision(ctx,d,()=>{});
  assert.ok(s.decisions.build&&s.decisions.skill);
  const next=structuredClone(snap);next.players[0].levels[2]=3;
  s.ingestObservation(next);assert.deepEqual(s.decisions,{});
  assert.throws(()=>s.commitDecision(ctx,d,()=>{}),/STALE_STATE/)
});

test('only eligible items are shown and no invented skill or equipment fills the remaining slots',()=>{
  const {ctx}=fixture();
  const limited={...ctx,allowedIds:[id('高速弹')]};
  const facts=liveFacts(lib,limited);
  assert.equal(facts.input.count,1);
  const d=liveDecision(lib,limited,facts,{weights:[100],itemKeys:['i1'],skillSlot:0,reason:'提高对线命中率。'});
  assert.equal(validatePlan(lib,limited,d,facts.evidence),null);
  const empty={...ctx,allowedIds:[]};
  const only=liveFacts(lib,empty);
  const skill=liveDecision(lib,empty,only,{itemKeys:[],skillSlot:0,reason:'强化控场。'});
  assert.equal(skill.kind,'skill');
  assert.equal(validatePlan(lib,empty,skill,only.evidence),null)
});
test('one remaining model request cannot fund a two-round recommendation',async()=>{
  const {ctx,s}=fixture();
  const audit=new Audit(':memory:');
  const call=gateway({ctx,audit,budgetId:'offline',settings:{...s.store.settings,calls:1},key:'dummy',emit:()=>{},
    signal:new AbortController().signal,request:()=>assert.fail('must not start')});
  await assert.rejects(run({ctx,pack,gateway:call}),/BUDGET_EXHAUSTED/);
  assert.equal(audit.book('offline').calls,0);audit.db.close()
});
test('an unverified new version never silently enables compatibility',()=>{
  const {s}=fixture();
  s.ingestObservation({...s.current,version:lib.version+10000000});
  assert.throws(()=>context(s,'recommend','测试','auto'),/VERSION_MISMATCH/);
  s.allowNewer=true;
  assert.ok(context(s,'recommend','测试','auto').coach)
});

test('live lookups reach the next model request and only returned citations can survive validation',async()=>{
  const {ctx,args,facts}=fixture(),events=[];
  assert.throws(()=>liveDecision(lib,ctx,facts,{...args,citations:['k1']}),/INVALID_EVIDENCE/);
  const {unpackTrends}=await import('../app/knowledge/trends.mjs');
  const market=unpackTrends('app/trends.gz');
  const result=await run({ctx,pack:{...pack,market},emit:(event,d)=>events.push({event,...d}),
    gateway:async({messages,tools,round})=>{
      const call=(name,a)=>({tool_calls:[{id:'q'+round,function:{name,arguments:JSON.stringify(a)}}]});
      if(round===1)return call('search_item_knowledge',{scope:'item',query:names[0],topK:1});
      if(round===2){
        const item=JSON.parse(messages.at(-1).content).data.hits[0];
        assert.equal(item.name,names[0]);assert.equal(item.evidenceId,'k1');
        return call('get_item_statistics',{heroId:13,view:'against'})
      }
      if(round===3){
        assert.deepEqual(tools.map(t=>t.function.name),['validate_plan']);
        const hit=JSON.parse(messages.at(-1).content).data.hits[0];
        assert.match(hit.entityId,/^stats:against:13:/);
        return call('validate_plan',{...args,citations:['k1',hit.evidenceId]})
      }
      assert.equal(round,4);
      return call('submit_recommendation',JSON.parse(messages[1].content))
    }});
  assert.equal(result.status,'validated');
  assert.deepEqual(events.filter(e=>e.event==='knowledge.returned').map(e=>e.round),[2,3]);
  const refs=new Map(result.evidence.map(e=>[e.evidenceId,e]));
  assert.deepEqual([...refs.keys()].filter(k=>k.startsWith('k')),['k1','k2']);
  assert.equal(validatePlan(lib,ctx,result.decision,refs),null);
  refs.delete('k1');
  assert.equal(validatePlan(lib,ctx,result.decision,refs),'INVALID_EVIDENCE')
});

test('live parallel reads wait for model feedback, numeric lookup IDs are not row numbers',async()=>{
  const {ctx,args}=fixture(),events=[];
  const {unpackTrends}=await import('../app/knowledge/trends.mjs');
  const market=unpackTrends('app/trends.gz');
  const call=(id,name,a)=>({id,function:{name,arguments:JSON.stringify(a)}});
  const result=await run({ctx,pack:{...pack,market},emit:(event,d)=>events.push({event,...d}),
    gateway:async({messages,round,tools})=>{
      if(round===1)return {tool_calls:[
        call('a','get_item_statistics',{view:'timing',heroId:1,itemKeys:[args.itemKeys[0]]}),
        call('b','validate_plan',args),call('c','search_item_knowledge',{topK:1,scope:'item',query:names[0]})]};
      assert.equal(tools.length,1);
      if(round===2){
        const rows=messages.filter(m=>m.role==='tool').map(x=>JSON.parse(x.content));
        assert.equal(rows.length,3);
        assert.equal(rows[0].data.hits[0].itemId,id(names[0]));
        assert.equal(rows[1].error.code,'SEPARATE_PLAN');
        assert.equal(rows[2].data.hits[0].name,names[0]);
        return {tool_calls:[call('d','validate_plan',{...args,skillSlot:'2',imbueSlot:null,weights:['53%','30%','17%'],reason:'先扩弹匣；对枪少换弹。',citations:['k2']})]}
      }
      return {tool_calls:[call('e','submit_recommendation',JSON.parse(messages[1].content))]}
    }});
  assert.equal(result.status,'validated');
  assert.equal(result.decision.reason,'先扩弹匣，对枪少换弹。');
  assert.equal(events.filter(e=>e.event==='knowledge.returned').length,2);
  assert.equal(events.filter(e=>e.event==='plan.validated').length,1)
});
test('mistaken item numbers and bad arguments have specific repair hints without fake citations',async()=>{
  const {ctx,args}=fixture();
  const call=(id,name,a)=>({tool_calls:[{id,function:{name,arguments:JSON.stringify(a)}}]});
  const result=await run({ctx,pack,gateway:async({messages,round})=>{
    const last=JSON.parse(messages.at(-1).content);
    if(round===1)return call('a','get_item_statistics',{heroId:1,view:'timing',itemIds:[14,47,27]});
    if(round===2){assert.equal(last.error.code,'USE_ITEM_KEYS');return call('b','validate_plan',{...args,skillSlot:12})}
    if(round===3){assert.match(last.error.message,/skillSlot/);return call('c','validate_plan',{...args,reason:'黄已达标，持续压制。'})}
    if(round===4){assert.match(last.data.correction,/4800/);return call('d','validate_plan',args)}
    return call('e','submit_recommendation',last)
  }});
  assert.equal(result.status,'validated');
  assert.equal(result.evidence.some(x=>x.sourceRef),false)
});
test('investment checkpoints use recipe net amounts and reject contradictory explanations',async()=>{
  const {ctx}=fixture(),{routeFacts,checkAdvice}=await import('../app/agent/tactics.mjs');
  const build=(name,reason)=>({kind:'build',routes:[{steps:[id(name)]}],reason});
  const r=routeFacts(lib,ctx,build(names[0]).routes[0]);
  assert.deepEqual(r.crossed,['黄']);assert.equal(r.after.黄,4800);assert.deepEqual(r.consumed,['扩容弹匣']);
  assert.equal(checkAdvice(lib,ctx,build(names[0],'补齐黄4800。')),undefined);
  assert.equal(checkAdvice(lib,ctx,build(names[0],'黄已达标。')),'FALSE_INVESTMENT');
  const old={...ctx,noActive:false,me:{...ctx.me,items:['秘术扩张','秘术爆发'].map(id)}};
  const upgrade=build('强效扩张','紫档净投入后达标。');
  assert.equal(routeFacts(lib,old,upgrade.routes[0]).after.紫,4000);
  for(const reason of ['紫已达标。','补齐紫4800。','紫档净投入后达标。','元灵已成型，提升范围。','紫已到4800。'])
    assert.equal(checkAdvice(lib,old,{...upgrade,reason}),'FALSE_INVESTMENT');
  assert.equal(checkAdvice(lib,old,{...upgrade,reason:'补黄档。'}),'WRONG_CATEGORY');
  assert.equal(checkAdvice(lib,old,build('衰变','补紫爆发压灵魅。')),'WRONG_EFFECT')
});
test('focus evidence separates observed purchases and team coverage from incoming damage',async()=>{
  const {ctx}=fixture(),{checkAdvice,focusFacts}=await import('../app/agent/tactics.mjs');
  const enemy={slot:2,hero:7,team:3,net:25000,items:[id('跳弹射击')]};
  const c={...ctx,me:{...ctx.me,net:10000},players:[ctx.me,enemy,{slot:3,team:2,items:[id('缴械魔咒')]}],trends:{against:[{slot:2,basis:'手动关注'}]}};
  const [f]=focusFacts(lib,c);
  assert.equal(f.damageSplit,null);assert.equal(f.netOverMe,15000);
  assert.ok(f.effects.some(r=>r[0]==='跳弹射击'));assert.ok(f.cover.some(([name,slots])=>name==='缴械魔咒'&&slots.includes(3)));
  const check=reason=>checkAdvice(lib,{...c,noActive:false},{kind:'build',routes:[{steps:[id('缴械魔咒')]}],reason});
  assert.equal(check('灵魅元灵输出极高。'),'UNKNOWN_DAMAGE_SOURCE');
  assert.equal(check('压制枪手。'),'DUPLICATE_COVERAGE');
  assert.equal(check('与队友错开缴械，限制灵魅射击。'),undefined)
});

test('check next skill upgrades and primary item effects instead of borrowing unrelated benefits',async()=>{
  const {ctx}=fixture(),{checkAdvice}=await import('../app/agent/tactics.mjs');
  const testCtx={...ctx,noActive:false,me:{...ctx.me,hero:81,levels:[2,3,3,0]}};
  const check=reason=>checkAdvice(lib,testCtx,{kind:'build',routes:[{steps:[id('施术之手')]}],skill:{slot:3},reason});
  assert.equal(check('施术之手补元灵与冷却，耀光奇迹升阶扩大爆发。'),'WRONG_UPGRADE');
  assert.equal(check('施术之手补元灵与冷却，加点大招强化减速。'),'WRONG_EFFECT');
  assert.equal(check('施术之手配合技能提高射速，耀光奇迹强化减速。'),undefined)
});

test('long explanations trigger compact model rewrite, keep the selected plan and validate it again',async()=>{
  const {ctx,args}=fixture(),log=[];
  const call=(id,name,a)=>({tool_calls:[{id,function:{name,arguments:JSON.stringify(a)}}]});
  const result=await run({ctx,pack,emit:(event,d)=>log.push([event,d.code]),gateway:async({messages,round,tools})=>{
    if(round===1)return call('a','validate_plan',{...args,reason:'字'.repeat(46)});
    if(round===2||round===3){
      assert.deepEqual(Object.keys(tools[0].function.parameters.properties),['reason']);
      const view=JSON.parse(messages[1].content);
      assert.equal(view.item,names[0]);assert.equal(view.skill.name,lib.heroes[ctx.me.hero].skills[args.skillSlot].name);
      assert.ok(!view.items);
      if(round===2)return call('b','validate_plan',{reason:'建议高速弹提升弹速。'});
      return call('c','validate_plan',{reason:'扩大弹匣，持续压制。'})
    }
    return call('d','submit_recommendation',JSON.parse(messages[1].content))
  }});
  assert.equal(result.status,'validated');
  assert.deepEqual(result.decision.routes.map(r=>lib.items[r.steps[0]].name),names);
  assert.deepEqual(result.decision.weights,args.weights);assert.equal(result.decision.skill.slot,args.skillSlot);
  assert.equal(result.decision.reason,'扩大弹匣，持续压制。');
  assert.deepEqual(log.filter(([event])=>event==='reason.rewrite').map(x=>x[1]),['ONE_SENTENCE','ALTERNATIVE_REASON'])
});

test('a missing imbue target and a conflicting item name are never silently published',()=>{
  const {facts,ctx,args}=fixture();
  const key=facts.input.items.find(r=>r[2].includes('灌注'))[0];
  const a={...args,itemKeys:[key,...args.itemKeys.slice(1)]};
  assert.throws(()=>liveDecision(lib,ctx,facts,a),/NEED_IMBUE_TARGET/);
  assert.equal(liveDecision(lib,ctx,facts,{...a,imbueSlot:3}).routes[0].imbueTarget,3);
  const d=liveDecision(lib,ctx,facts,{...args,reason:'锈蚀枪管减速，加点提升伤害。'});
  assert.equal(validatePlan(lib,ctx,d,facts.evidence),'ALTERNATIVE_REASON')
});

test('a missing tool response during compact correction gets one bounded retry and full validation',async()=>{
  const {ctx,args}=fixture();
  const events=[];
  const result=await run({ctx,pack,emit:e=>events.push(e),gateway:async({messages,tools,round})=>{
    const name=tools[0].function.name;
    if(round===2)return {content:'没有按要求调用工具'};
    if(round===3)assert.deepEqual(Object.keys(tools[0].function.parameters.properties),['reason']);
    const data=round===1?{...args,reason:'锈蚀枪管削弱敌方。'}:round===3?{reason}:JSON.parse(messages[1].content);
    return {tool_calls:[{id:'t'+round,function:{name,arguments:JSON.stringify(data)}}]}
  }});
  assert.ok(events.includes('tool.retry'));
  assert.equal(result.status,'validated');
  assert.equal(result.decision.reason,reason);
  assert.deepEqual(result.decision.routes.map(r=>r.steps[0]),names.map(id));
  let calls=0;
  await assert.rejects(run({ctx,pack,gateway:async()=>{calls++;return {content:'无工具'}}}),/INVALID_RESPONSE/);
  assert.equal(calls,2)
});

test('comparison display follows model order, conserves 100 and handles ties and negative tradeoffs',async()=>{
 const {shares,expandComparisons}=await import('../app/agent/preference.mjs');
 const {modelParameters,registry,valid}=await import('../app/agent/contracts.mjs');
 const desktop=registry('recommend').find(t=>t.name==='validate_plan');
 const spec=modelParameters(desktop);
 assert.equal(spec.properties.draftDecision.properties.weights,undefined);
 assert.deepEqual(shares([],1),[100]);
 assert.deepEqual(shares([[0,0,0]],2),[50,50]);
 assert.deepEqual(shares([[3,2,1],[1,-1,2]],3),[62,22,16]);
 const nested={draftDecision:{kind:'build',routes:[{steps:[1],evidenceIds:['a']},{steps:[2],evidenceIds:['b']}],objective:'选装',reason:'一波打完能撤回来',limitations:[],replanOn:[],comparisons:[[1,2,1]]}};
 assert.ok(valid(spec,nested));
 const converted=expandComparisons(nested);
 assert.ok(valid(desktop.parameters,converted));
 assert.deepEqual(converted.draftDecision.weights,[67,33]);
 for(const pair of [[[4,1,0],[4,4,5]],[[0,1,-2]],[[0,0,0.5]],[[1,2]],[],null])assert.throws(()=>shares(pair,2),/INVALID_COMPARISONS/);
 assert.throws(()=>expandComparisons({itemKeys:['i1'],comparisons:[],weights:[100]}),/INVALID_COMPARISONS/);
 const values=new Set();
 const toRow=n=>[Math.min(4,n),Math.min(4,Math.max(0,n-4)),Math.max(0,n-8)];
 for(let i=0;i<=12;i++)for(let j=0;j<=12;j++){
   const rows=[toRow(i),toRow(j)],w=shares(rows,3);
   assert.deepEqual(w,shares(rows,3));
   assert.ok(w[0]>=w[1]&&w[1]>=w[2]&&w[2]>0&&w.every(Number.isInteger));
   assert.equal(w[0]+w[1]+w[2],100);values.add(w.join('/'))
 }
 assert.ok(values.size>100);
});
test('comparison repair retains the items, skill and shares, and sends a player-style prompt',async()=>{
 const {ctx,args}=fixture();
 const {weights,...base}=args;
 const events=[];
 const result=await run({ctx,pack,emit:(name,data)=>events.push({name,...data}),gateway:async({messages,tools,round})=>{
   const fn=tools[0].function,call=a=>({tool_calls:[{id:'v'+round,function:{name:fn.name,arguments:JSON.stringify(a)}}]});
   if(round===1){
     const {properties,required}=fn.parameters;
     assert.ok(!properties.weights&&required.includes('comparisons'));
     assert.equal(properties.comparisons.minItems,2);
     assert.match(messages[0].content,/黏住人/);
     assert.match(messages[0].content,/换血/);
     const payload=JSON.parse(messages[1].content);
     assert.equal(payload.battle.space.free,10);
     assert.deepEqual(payload.items.find(i=>i[1]==='巨型弹匣')[6],['扩容弹匣']);
     return call({...base,comparisons:[[0,-1,0],[1,0,0]]})
   }
   if(round===2){
     assert.match(messages.at(-1).content,/INVALID_COMPARISONS/);
     return call({...base,comparisons:[[2,-1,1],[1,0,0]],reason:'巨型弹匣提升持续输出，加点提升爆发射速。'})
   }
   if(round===3){
     assert.match(messages[0].content,/开黑/);
     assert.deepEqual(fn.parameters.required,['reason']);
     return call({reason:'先把弹匣扩了，对枪就不怕打到一半换弹。'})
   }
   return call(JSON.parse(messages[1].content))
 }});
 assert.equal(result.status,'validated');
 assert.equal(result.decision.skill.slot,args.skillSlot);
 assert.deepEqual(result.decision.weights,[43,31,26]);
 assert.deepEqual(result.decision.routes.map(r=>r.steps[0]),names.map(id));
 assert.equal(events.find(e=>e.name==='reason.rewrite').code,'STIFF_REASON');
 assert.deepEqual(events.find(e=>e.name==='recommendation.compared').weights,[43,31,26]);
 assert.equal(result.decision.reason,'先把弹匣扩了，对枪就不怕打到一半换弹。')
});

test('activation of the actual imbue target is distinct from spending a skill point',async()=>{
 const {checkAdvice}=await import('../app/agent/tactics.mjs');
 const {ctx}=fixture();
 ctx.me={...ctx.me,hero:7,items:[],levels:[3,3,3,2]};
 const plan={kind:'build',routes:[{steps:[id('水银重弹')],imbueTarget:2}],skill:{slot:3}};
 const reason='水银充好了再开全自动，正好补子弹。';
 assert.equal(checkAdvice(lib,ctx,{...plan,reason}),undefined);
 assert.equal(checkAdvice(lib,ctx,{...plan,reason:'先点满全自动再扫。'}),'WRONG_SKILL_REASON');
 assert.equal(checkAdvice(lib,ctx,{...plan,reason:'先开卡牌戏法补弹。'}),'WRONG_SKILL_REASON')
});
