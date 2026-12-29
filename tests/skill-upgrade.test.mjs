import test from 'node:test';
import assert from 'node:assert/strict';
import {readSeed} from '../app/knowledge/store.mjs';
import {defaults,Session} from '../app/session.mjs';
import {context,validatePlan} from '../app/agent/policy.mjs';
import {liveDecision,liveFacts} from '../app/agent/live.mjs';
import {liveSpec,registry} from '../app/agent/contracts.mjs';
import {toolbox} from '../app/agent/tools.mjs';
import {assessUpgrade,upgradeHint} from '../app/agent/skill-upgrade.mjs';
import {checkAdvice} from '../app/agent/tactics.mjs';

const pack=readSeed(),{lib}=pack;
const hero=name=>Object.values(lib.heroes).find(h=>h.name===name);
const item=name=>Object.values(lib.items).find(i=>i.name===name);
const selene=hero('赛凌'),rem=hero('雷姆');
function fixture(h=selene,levels=[0,1,2,0]){
  const s=new Session(lib,[],{settings:{...defaults(),auto:true,agentConsent:true},profiles:{}});
  s.slot=1;
  s.ingestObservation({tick:1,version:lib.version,sec:180,mode:'standard',at:Date.now(),
    players:[{slot:1,team:2,hero:h.id,items:[],levels}]});
  return context(s,'recommend','按当前局面选择','auto')
}
const check=(ctx,slot,reason,first='高速弹',imbueTarget)=>checkAdvice(lib,ctx,{
  kind:'build',routes:[{steps:[item(first).id],imbueTarget}],skill:{slot},reason
});

test('five-column skill rows separate base effects, known upgrades, unlocks and reference-only metadata',()=>{
  const ctx=fixture(selene,[0,-1,3,null]);
  const {input,evidence}=liveFacts(lib,ctx);
  assert.deepEqual(input.skillSlots,[0,1]);
  assert.ok(input.skills.every(row=>row.length===5));
  assert.match(input.skills[0][3],/元灵伤害/);
  assert.equal(input.skills[0][4],'提高对英雄吸血');
  assert.equal(input.skills[1][4],'解锁技能');
  assert.deepEqual(input.skills.slice(2).map(row=>row[4]),[null,null]);
  assert.match(evidence.get('s0').excerpt,/提高对英雄吸血/);
  const older=liveFacts(lib,{...ctx,clientVersion:lib.version+1});
  assert.match(older.input.skills[0][4],/^旧版参考·提高对英雄吸血$/);
  assert.equal(older.evidence.get('s0').compatibleOnly,true)
});

test('base damage is not newly granted by ranking up a lifesteal-only skill',()=>{
  const ctx=fixture();
  for(const reason of ['加点吞噬光芒提升元灵伤害。','加点吞噬光芒让普攻附带元灵伤害。',
    '吞噬光芒加点强化普攻附伤与续航。','主升吞噬光芒提升元灵伤害与吸血。',
    '升级吞噬光芒，提升命中后的元灵伤害。']){
    assert.equal(check(ctx,0,reason),'WRONG_UPGRADE',reason)
  }
  for(const reason of ['加点吞噬光芒提升吸血。','用吞噬光芒标记后再开枪。','吞噬光芒附伤便于换血。',
    '吞噬光芒升级不增伤，只加强吸血。','加点吞噬光芒不提升伤害。','吞噬光芒升阶并非增伤而是提升吸血。',
    '先升级高速弹补伤害，吞噬光芒加点提升吸血。']){
    assert.equal(check(ctx,0,reason),undefined,reason)
  }
  assert.equal(check(fixture(selene,[-1,1,2,0]),0,'加点吞噬光芒让普攻附带元灵伤害。'),undefined);
  assert.equal(check(fixture(selene,[2,1,2,0]),0,'加点吞噬光芒强化元灵伤害。'),undefined);
  assert.equal(check(fixture(selene,[2,1,2,0]),0,'加点吞噬光芒强化元灵伤害与吸血。'),'WRONG_UPGRADE')
});

test('known deltas distinguish fire-rate reduction, movement, cooldown, control duration and bounce count',()=>{
  const ctx=fixture(rem,[1,0,1,2]);
  assert.equal(upgradeHint(rem.skills[0],1),'降低敌人射速、扩大半径');
  assert.equal(check(ctx,0,'枕头大战补强击退与冷却缩减。'),'WRONG_UPGRADE');
  assert.equal(check(ctx,0,'枕头大战升级缩短冷却。'),'WRONG_UPGRADE');
  assert.equal(check(ctx,0,'枕头大战加点降低敌方移速。'),'WRONG_UPGRADE');
  assert.equal(check(ctx,0,'枕头大战升级降低敌方射速、扩大半径。'),undefined);
  assert.equal(check(ctx,0,'加点枕头大战强化射速减缓。'),undefined);
  assert.equal(check(ctx,3,'小睡片刻升级延长沉睡。'),'WRONG_UPGRADE');
  assert.equal(check(ctx,3,'小睡片刻延长控场。'),undefined);
  assert.equal(check(fixture(rem,[1,0,1,1]),3,'加点小睡片刻延长控场。'),undefined);
  assert.equal(check(fixture(),3,'大招升阶扩大爆发。'),'WRONG_UPGRADE');
  assert.equal(check(fixture(),3,'加点大招增加弹跳次数。'),'WRONG_UPGRADE');
  assert.equal(check(fixture(selene,[0,1,2,2]),3,'耀光奇迹加点提升弹射次数。'),undefined)
});

test('imbue, item and selected upgrade are scoped separately',()=>{
  const ctx=fixture();
  assert.equal(check(ctx,0,'秘术扩张强化明辉匕首范围，加点吞噬光芒提升吸血。','秘术扩张',2),undefined);
  assert.equal(check(ctx,0,'秘术扩张灌注吞噬光芒扩大范围，加点吞噬光芒提升吸血。','秘术扩张',0),undefined);
  assert.equal(check(ctx,0,'秘术扩张灌注明辉匕首，加点吞噬光芒提升元灵伤害。','秘术扩张',2),'WRONG_UPGRADE');
  assert.equal(check(ctx,0,'高速弹提升射速，加点吞噬光芒强化吸血。'),'WRONG_EFFECT');
  assert.equal(check(ctx,0,'高速弹提高子弹速度，加点吞噬光芒强化吸血。'),undefined);
  assert.equal(check(ctx,2,'高速弹配合加点明辉匕首提升每层射速。'),undefined);
  assert.equal(check(ctx,2,'高速弹配合加点明辉匕首提升射速。'),undefined);
  assert.equal(check(ctx,0,'高速弹并不提升射速。'),undefined);
  assert.equal(check(ctx,0,'加点吞噬光芒提升综合战力。'),'STIFF_REASON');
  assert.equal(check(ctx,0,'加点吞噬光芒，提升作战表现。'),'STIFF_REASON');
  assert.equal(check(ctx,0,'加点吞噬光芒，提升对英雄吸血。'),undefined);
  assert.equal(check(ctx,0,'加点提升吸血。'),'STIFF_REASON');
  assert.equal(check(ctx,0,'加点升吞噬光芒提升吸血。'),'STIFF_REASON');
  assert.equal(check(ctx,0,'加点明辉匕首强化射速。'),'WRONG_SKILL_REASON')
});

test('unsupported, incomplete and unknown catalog rows never create a negative claim or waive style checks',()=>{
  for(const row of ['','NewKey 1','Damage 1 / Other 3','AbilityCooldown 3','Damage 0','Radius ?']){
    const skill={name:'示例技能',upgrades:[row]};
    assert.deepEqual(assessUpgrade(skill,0,'加点示例技能缩短冷却。'),{})
  }
  for(const level of [null,undefined,-1,3]){
    assert.deepEqual(assessUpgrade(selene.skills[0],level,'加点吞噬光芒提升伤害。'),{})
  }
  assert.equal(assessUpgrade({name:'测试技能',upgrades:['AbilityLifestealPercentHero 20']},
    0,'测试技能升级提升元灵伤害。').error,'WRONG_UPGRADE')
});

test('skill-only suggestions receive the same upgrade check in the tool and independent publication validation',async()=>{
  const ctx={...fixture(),allowedIds:[]},facts=liveFacts(lib,ctx);
  const spec=liveSpec(registry('recommend').find(t=>t.name==='validate_plan'),facts.input);
  const box=toolbox(pack,ctx,()=>{},()=>{},facts);
  for(const [reason,error] of [['吞噬光芒升阶提升元灵伤害。','WRONG_UPGRADE'],['吞噬光芒升阶提高对英雄吸血。',null]]){
    const args={itemKeys:[],skillSlot:0,reason};
    const d=liveDecision(lib,ctx,facts,args);
    assert.equal(d.kind,'skill');
    assert.equal(validatePlan(lib,ctx,d,facts.evidence),error);
    const result=await box.execute(spec,{id:'v',function:{name:spec.name,arguments:JSON.stringify(args)}},1);
    assert.equal(result.data.valid,!error);
    assert.equal(result.data.violations?.[0]??null,error)
  }
});
