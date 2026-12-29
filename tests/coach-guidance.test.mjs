import test from 'node:test';
import assert from 'node:assert/strict';
import {Session,defaults} from '../app/session.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {context} from '../app/agent/policy.mjs';
import {coachDisplay,useHints} from '../app/agent/coach-guidance.mjs';
import {commitValidated} from '../app/agent/commit.mjs';
import {runAutoGraph} from '../app/agent/auto-graph.mjs';
import {panel} from '../app/agent/panel.mjs';
import {exportMetrics} from '../app/agent/export.mjs';
import {checkAdvice} from '../app/agent/tactics.mjs';

const pack=readSeed(),{lib}=pack;
const item=name=>Object.values(lib.items).find(i=>i.name===name);
const hero=name=>Object.values(lib.heroes).find(i=>i.name===name).id;
function fixture(){
  const session=new Session(lib,[],{settings:{...defaults(),agentConsent:true,auto:true},profiles:{}});
  session.slot=1;
  const snapshot={version:lib.version,mode:'standard',players:[
    {slot:1,team:2,hero:hero('赛凌'),items:[],levels:[1,1,2,2]},
    {slot:2,team:3,hero:hero('诛邪者'),items:[]}
  ]};
  const next=(sec,items=[])=>{
    session.ingestObservation({...structuredClone(snapshot),sec,tick:sec,at:Date.now(),
      players:[{...snapshot.players[0],items},snapshot.players[1]]});
    return context(session,'recommend','提供建议','auto')
  };
  return {session,next}
}
const text='痛苦脉冲补持续元灵输出，明辉匕首强化叠层增益。';
const message=(round,args)=>({tool_calls:[{id:'m'+round,function:{name:'validate_plan',arguments:JSON.stringify(args)}}]});
const plan=(input,reason=text,names=['痛苦脉冲','高速弹','武器防护'])=>({
  itemKeys:names.map(name=>input.items.find(r=>r[1]===name)[0]),
  comparisons:[[3,2,1],[1,1,1]],skillSlot:2,reason
});
test('six consecutive publications rotate verified advice without changing the model decision or calling it twice',async()=>{
  const {session,next}=fixture();
  const displayed=new Set();
  for(let i=0;i<6;i++){
    const ctx=next(500+30*i),audit=[];
    let validated;
    const emit=(event,row)=>{
      if(event==='plan.validated')validated=row;
      audit.push({event,...row,runId:ctx.runId})
    };
    const result=await runAutoGraph({ctx,pack,emit,gateway:async({round,messages})=>{
      assert.equal(round,1);
      const input=JSON.parse(messages[1].content);
      assert.match(messages[0].content,/动作和对象或时机/);
      if(i){
        assert.ok(input.battle.previous.topic);
        assert.doesNotMatch(messages[1].content,/用法 · |强化叠层增益/);
      }
      return message(round,plan(input))
    }});
    const approved=structuredClone(result.decision);
    commitValidated({session,ctx,result,validated,emit});
    assert.deepEqual(result.decision,approved);
    const published=audit.find(e=>e.event==='decision.published');
    assert.equal(published.decision.reason,text);
    assert.equal(published.decision.hudTip,undefined);
    const view=panel(lib,session.decisions,session.current,session.me);
    assert.equal(view.reason,published.hudTip);
    assert.equal(view.reason,session.decisions.build.hudTip);
    assert.equal(session.decisions.skill.reason,text);
    assert.match(view.reason,/^用法 · 痛苦脉冲，/);
    assert.ok(view.reason.length<=36);
    assert.doesNotMatch(JSON.stringify(exportMetrics(audit)),/脉冲|增益/);
    displayed.add(view.reason)
  }
  assert.equal(displayed.size,6);
  assert.equal(next(670,[item('痛苦脉冲').id]).previous.topic,undefined);
  assert.equal(next(951).previous,null);
  session.change('live',[],'new');
  assert.equal(session.lastPlan,null)
});
test('an overlay cannot erase a target, action, threat, explicit timing, or a player constraint',()=>{
  const {next}=fixture(),ctx=next(600);
  const keep=(name,reason,force={})=>{
    const id=item(name).id,previous={items:[id],sec:590};
    const last={...previous,tips:[{sec:590,key:reason.replace(/[，。]/g,'')}],
      version:ctx.clientVersion,knowledgeId:ctx.knowledgeId,slot:1,epoch:ctx.sessionEpoch,hero:ctx.me.hero};
    const d={kind:'build',routes:[{steps:[id]}],reason};
    const out=coachDisplay(lib,{...ctx,previous,...force},d,last,()=>assert.fail('do not rewrite'));
    assert.equal(out.text,undefined)
  };
  keep('痛苦脉冲','痛苦脉冲清兵时站在两只残血兵中间补刀。');
  keep('护卫结界','护卫结界等前排进场后给盾，留给开团队友。');
  keep('施术之手','施术之手施法叠射速，趁增益还在换弹。');
  keep('强效扩张','强效扩张提升技能范围，守塔时封路口。');
  keep('元灵防护','元灵防护挡诛邪者的元灵伤害。');
  keep('治疗之环','治疗之环留在撤退时给残血后排补血。');
  keep('痛苦脉冲',text,{cases:[{confirmed:true}]});
  keep('痛苦脉冲','痛苦脉冲补元灵伤害，避免主动装。')
});
test('repeat slow advice can explain a trigger but never invent a cast or change targets',()=>{
  const ctx=fixture().next(540),id=item('元灵漫溢').id;
  const reason='元灵漫溢靠射击叠射速与元灵吸血，耀光奇迹补远程减速留人。';
  const d={kind:'build',routes:[{steps:[id]}],skill:{slot:3},reason};
  const first=coachDisplay(lib,ctx,d,null,()=>true);
  assert.equal(first.text,undefined);
  ctx.previous={items:[id],sec:530};
  const last={...ctx.previous,epoch:ctx.sessionEpoch,slot:ctx.me.slot,hero:ctx.me.hero,
    version:ctx.clientVersion,knowledgeId:ctx.knowledgeId,tips:first.recent};
  assert.match(coachDisplay(lib,ctx,d,last,()=>true).text,/射击英雄充能后接耀光奇迹留人/);
  ctx.me.levels[3]=-1;
  assert.equal(coachDisplay(lib,ctx,d,last,()=>true).text,undefined)
});
test('unknown catalog facts, rejected display text and unrelated tasks preserve the original',()=>{
  const {next}=fixture(),ctx=next(480),pulse=item('痛苦脉冲');
  const d={kind:'build',routes:[{steps:[pulse.id]}],reason:text};
  assert.deepEqual(useHints({...pulse,desc:''}),[]);
  assert.deepEqual(useHints({...item('高速弹'),props:['子弹速度 0%']}),[]);
  assert.deepEqual(useHints(item('秘术扩张')),[]);
  assert.doesNotMatch(useHints(item('秘术扩张'),'炫目戏法')[0],/站远/);
  assert.equal(coachDisplay(lib,ctx,d,null,()=>false).text,undefined);
  assert.equal(coachDisplay(lib,{...ctx,coach:false},d,null,()=>true),undefined);
  assert.equal(coachDisplay(lib,ctx,{kind:'skill'},null,()=>true),undefined)
});
test('narrow correction includes the top trigger, scoped follow-up and no secondary imbue target',async()=>{
  const {session,next}=fixture();
  const first=next(500);
  session.lastPlan={epoch:first.sessionEpoch,slot:1,hero:first.me.hero,version:first.clientVersion,
    knowledgeId:first.knowledgeId,sec:first.gameSec,items:[item('痛苦脉冲').id],topic:'站位'};
  const ctx=next(550);
  const result=await runAutoGraph({ctx,pack,gateway:async({round,tools,messages})=>{
    const input=JSON.parse(messages[1].content);
    if(round===1)return message(round,{...plan(input,'痛苦脉冲提升持续输出。',['痛苦脉冲','秘术扩张','高速弹']),imbueSlot:0});
    assert.equal(round,2);
    assert.deepEqual(Object.keys(tools[0].function.parameters.properties),['reason']);
    assert.equal(input.imbue,undefined);
    assert.match(input.followUp,/站位/);
    assert.ok(useHints(item('痛苦脉冲')).includes(input.usage));
    return message(round,{reason:'贴近再打，让痛苦脉冲持续命中。'})
  }});
  assert.equal(result.status,'validated');
  assert.equal(result.decision.routes[1].imbueTarget,0);
  assert.equal(result.decision.skill.slot,2)
});
test('full skill bars must not contain a new upgrade instruction in the reason',()=>{
  const ctx=fixture().next(500);
  ctx.me.levels=[3,3,3,3];
  const d={kind:'build',routes:[{steps:[item('高速弹').id]}]};
  assert.equal(checkAdvice(lib,ctx,{...d,reason:'高速弹提高弹速，加点元灵力量。'}),'WRONG_SKILL_REASON');
  assert.equal(checkAdvice(lib,ctx,{...d,reason:'高速弹提高弹速，技能已满无需加点。'}),undefined)
});
