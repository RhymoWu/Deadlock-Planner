import test from 'node:test';
import assert from 'node:assert/strict';
import {readSeed} from '../app/knowledge/store.mjs';
import {Session,defaults} from '../app/session.mjs';
import {checkAdvice} from '../app/agent/tactics.mjs';
import {context,validatePlan} from '../app/agent/policy.mjs';
import {liveFacts,liveDecision} from '../app/agent/live.mjs';
import {runAutoGraph} from '../app/agent/auto-graph.mjs';
import {useHints} from '../app/agent/coach-guidance.mjs';

const pack=readSeed(),{lib}=pack;
const hero=name=>Object.values(lib.heroes).find(h=>h.name===name).id;
const id=name=>Object.values(lib.items).find(i=>i.name===name).id;
function fixture(name='赛凌'){
  const s=new Session(lib,[],{settings:{...defaults(),auto:true,agentConsent:true},profiles:{}});
  s.slot=1;
  s.ingestObservation({tick:7,version:lib.version,sec:450,mode:'standard',at:Date.now(),players:[
    {slot:1,hero:hero(name),team:2,items:[],levels:[2,0,1,2]},
    {slot:2,hero:hero('诛邪者'),team:3,items:[id('高速弹')]}]});
  return context(s,'recommend','按当前局面推荐','auto')
}
function check(names,reason,{ctx=fixture(),imbueTarget,slot}={}){
  const routes=names.map((name,n)=>({steps:[id(name)],imbueTarget:n===0?imbueTarget:undefined}));
  return checkAdvice(lib,ctx,{kind:'build',routes,reason,...(slot==null?{}:{skill:{slot}})})
}

test('guard trigger and resistance must match the proposed damage type in both directions',()=>{
  for(const [name,reason] of [
    ['元灵防护','先补元灵防护应对诛邪者高额武器伤害，小睡片刻强化控场。'],
    ['元灵防护','先补元灵防护应对诛邪者高额武器爆发。'],
    ['元灵防护','用它挡枪伤，贴墙再打。'],
    ['武器防护','武器防护能扛元灵爆发。'],
    ['武器防护','先拿武器防护补元灵抗性。'],
    ['元灵防护','元灵防护提供子弹抗性。'],
    ['武器防护','元灵伤害会触发屏障。'],
    ['元灵防护','若枪伤为主，优先补元灵防护。'],
    ['武器防护','如果诛邪者打出法伤就买武器防护。']
  ])assert.equal(check([name],reason),'WRONG_EFFECT',reason);
  for(const reason of ['若诛邪者枪伤很高就买武器防护。','枪伤为主时，先拿武器防护。',
    '武器防护挡枪伤，法伤靠走位躲。','武器防护不挡法伤，只防枪伤。','队友帮忙挡法伤，自己防平射。',
    '触发屏障后再扛元灵伤害。','等诛邪者交掉元灵爆发，再贴脸开枪。','别硬接对枪，避免被打残。']){
    assert.equal(check(['武器防护'],reason),undefined,reason)
  }
  assert.equal(check(['元灵防护'],'若诛邪者的陷阱打出元灵伤害就用元灵防护。'),undefined);
  assert.equal(check(['武器防护'],'你吃到的武器伤害占比最高。'),'UNKNOWN_DAMAGE_SOURCE');
  assert.equal(check(['元灵防护'],'诛邪者元灵输出极高。'),'UNKNOWN_DAMAGE_SOURCE')
});

test('spell burst alone does not identify the trigger of a guard',()=>{
  for(const text of ['元灵防护应对诛邪者技能爆发。','元灵防护先针对诛邪者爆发。'])
    assert.equal(check(['元灵防护'],text),'UNKNOWN_DAMAGE_SOURCE');
  assert.equal(check(['元灵防护'],'若陷阱打出元灵爆发，靠元灵防护触发屏障。'),undefined)
});

test('the selected imbue, its internal timer, the target and the next point are distinct',()=>{
  const rem={ctx:fixture('雷姆'),imbueTarget:0,slot:0};
  const reverb={ctx:fixture(),imbueTarget:3,slot:3};
  for(const text of ['秘术扩张强化枕头大战的击退与冷却缩减，加点继续升枕头大战。',
    '秘术扩张强化枕头大战的击退。','秘术扩张缩短枕头大战冷却。']){
    assert.equal(check(['秘术扩张'],text,rem),'WRONG_EFFECT',text)
  }
  for(const text of ['秘术扩张放大枕头大战范围，命中后能击退。',
    '秘术扩张扩大范围，枕头大战本身击中后减少其他技能冷却。']){
    assert.equal(check(['秘术扩张'],text,rem),undefined,text)
  }
  for(const text of ['秘术余波灌注耀光奇迹放大弹跳伤害，并补冷却与元灵强度。',
    '秘术余波给耀光奇迹补元灵力量。','秘术余波灌注耀光奇迹，强化光球伤害与冷却。',
    '秘术余波灌注耀光奇迹缩短冷却。']){
    assert.equal(check(['秘术余波'],text,reverb),'WRONG_EFFECT',text)
  }
  for(const text of ['秘术余波灌注耀光奇迹补延迟伤害，加点减冷却增弹跳。',
    '秘术余波有冷却，等它转好再交光球。','秘术余波不减冷却，也不加元灵力量。',
    '秘术余波追加延迟伤害，加点耀光奇迹，缩短冷却。',
    '秘术余波补元灵伤害，耀光奇迹升级减冷却。']){
    assert.equal(check(['秘术余波'],text,reverb),undefined,text)
  }
  assert.equal(check(['秘术余波'],'秘术余波灌注吞噬光芒。',{imbueTarget:3}),'WRONG_EFFECT');
  assert.equal(check(['高速弹'],'高速弹灌注吞噬光芒。'),'WRONG_EFFECT');
  assert.equal(check(['冷却压缩'],'冷却压缩扩大耀光奇迹范围。',reverb),'WRONG_EFFECT');
  assert.equal(check(['灵能涌动'],'灵能涌动补元灵力量。',reverb),undefined);
  assert.equal(check(['冷却压缩'],'冷却压缩缩短技能冷却。',reverb),undefined)
});

test('detect borrowed benefits while allowing third-party effects, negatives and nonzero secondary attributes',()=>{
  const names=['巨型弹匣','高速弹','施术之手'];
  assert.equal(check(names,'巨型弹匣能提高子弹速度。'),'WRONG_EFFECT');
  assert.equal(check(names,'巨型弹匣多装子弹，还能叠射速。'),'WRONG_EFFECT');
  assert.equal(check(names,'高速弹让子弹飞得快。'),'ALTERNATIVE_REASON');
  for(const text of ['巨型弹匣补武器伤害，贴近后扫。','队友有高速弹，你多打几发。',
    '不选高速弹，先扩弹匣。','巨型弹匣不加射速，少换弹就好。','等队友提供射速再开枪。']){
    assert.equal(check(names,text),undefined,text)
  }
  assert.equal(check(['高速弹'],'高速弹补武器伤害和子弹速度。'),undefined);
  assert.equal(check(['先发强袭'],'先发强袭对高血量敌人补武器伤害。'),undefined);
  assert.equal(check(['施术之手'],'施术之手补元灵力量。'),'WRONG_EFFECT')
});

test('local usage hints remain conditional and compatible with the bound catalog',()=>{
  const ctx=fixture(),guards=[];
  for(const item of Object.values(lib.items)){
    const imbueTarget=item.imbue?0:undefined;
    for(const hint of useHints(item,item.imbue?'吞噬光芒':undefined)){
      const text='用法 · '+item.name+'，'+hint+'。';
      assert.equal(check([item.name],text,{ctx,imbueTarget}),undefined,text);
      if(['武器防护','元灵防护'].includes(item.name))guards.push(item.name)
    }
  }
  assert.deepEqual(new Set(guards),new Set(['武器防护','元灵防护']))
});

test('guard type mismatch reopens the choice and checks the new first item',async()=>{
  const ctx=fixture('雷姆'),facts=liveFacts(lib,ctx);
  const itemKeys=['元灵防护','武器防护','应急屏障'].map(n=>facts.input.items.find(row=>row[1]===n)[0]);
  const args={itemKeys,weights:[55,30,15],skillSlot:0,reason:'先补元灵防护应对诛邪者高额武器伤害。'};
  const bad=liveDecision(lib,ctx,facts,args);
  assert.equal(validatePlan(lib,ctx,bad,facts.evidence),'WRONG_EFFECT');
  const errors=[];
  const result=await runAutoGraph({ctx,pack,emit:(event,data)=>{
    if(event==='tool.failed')errors.push(data.code)
  },gateway:async({round,tools,messages})=>{
    assert.ok(round<=2);
    if(round===2){
      assert.ok(tools[0].function.parameters.properties.itemKeys);
      assert.match(JSON.parse(messages[1].content).retry.fix,/重新比较/);
    }
    const reply=round===1?args:{...args,itemKeys:[itemKeys[1],itemKeys[0],itemKeys[2]],
      reason:'若诛邪者打出高额枪伤，用武器防护触发屏障。'};
    return {tool_calls:[{id:'test'+round,function:{name:'validate_plan',arguments:JSON.stringify(reply)}}]}
  }});
  assert.deepEqual(errors,['WRONG_EFFECT']);
  assert.equal(result.status,'validated');
  assert.equal(result.decision.routes[0].steps[0],id('武器防护'));
  assert.equal(validatePlan(lib,ctx,result.decision,facts.evidence),null)
});
