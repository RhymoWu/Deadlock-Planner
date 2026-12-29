import test from 'node:test';
import assert from 'node:assert/strict';
import {readSeed} from '../app/knowledge/store.mjs';
import {assessUpgrade} from '../app/agent/skill-upgrade.mjs';

const {lib}=readSeed();
const hero=name=>Object.values(lib.heroes).find(h=>h.name===name);
const [light,,,orb]=hero('赛凌').skills;
const [pillow,,,sleep]=hero('雷姆').skills;
function examples(skill,level,phrases,expected,options={}){
  for(const reason of phrases){
    const result=assessUpgrade(skill,level,reason,{ultimate:skill===orb||skill===sleep,...options});
    assert.equal(result.error,expected,reason)
  }
}
const reject=(skill,level,phrases,options)=>examples(skill,level,phrases,'WRONG_UPGRADE',options);
const accept=(skill,level,phrases,options)=>examples(skill,level,phrases,undefined,options);

test('rank zero already has the base control, but an unlock may be past or future',()=>{
  reject(sleep,0,['治疗之环补团队续航，小睡片刻解锁控场。','先解锁小睡片刻。']);
  accept(sleep,-1,['先解锁小睡片刻。']);
  accept(sleep,0,['小睡片刻已解锁控场。','小睡片刻解锁后提供减速与沉睡控制。'])
});

test('a correct first gain does not excuse a second gain missing from this rank',()=>{
  reject(orb,1,[
    '施术之手叠射速配合技能循环，耀光奇迹升级补爆发与减速。',
    '元灵漫溢把射击转成元灵增益并补射速，耀光奇迹升级提高爆发与减速。',
    '伤上加伤承接秘术脆弱放大元灵伤害，耀光奇迹升级补爆发与减速。',
    '加点耀光奇迹，提高减速和爆发。','耀光奇迹升级后爆发和减速均提升。'
  ]);
  reject(pillow,2,['灵力无边补元灵与生命，枕头大战升级提高伤害与击退',
    '枕头大战的击退与伤害都提高。','加点枕头大战，增强击退及伤害。',
    '枕头大战升级增加伤害、充能和击退。']);
  accept(pillow,2,['枕头大战升级提高伤害和充能次数。','升级枕头大战增加充能，击退突脸敌人。',
    '用枕头大战击退敌人，命中还能减其他技能冷却。']);
  for(const [level,effect] of [[0,'吸血'],[2,'元灵伤害']]){
    reject(light,level,['吞噬光芒升级强化吸血与元灵伤害。','加点吞噬光芒提升元灵伤害及吸血。']);
    assert.equal(assessUpgrade(light,level,'吞噬光芒升级强化'+effect).backed,true)
  }
});

test('coordinated effects are invariant to word order, prefix and conjunction',()=>{
  for(const prefix of ['耀光奇迹强化','配合耀光奇迹强化','耀光奇迹升级加强','大招升级提升']){
    for(const join of ['与','和','、','及','以及']){
      reject(orb,2,[prefix+'弹跳'+join+'减速。',prefix+'减速'+join+'弹跳。'])
    }
  }
  reject(orb,2,['耀光奇迹升级，弹跳与减速都增强。','耀光奇迹弹跳与减速强化。']);
  accept(orb,2,['耀光奇迹加点增加弹跳次数并缩短冷却。','耀光奇迹升级强化冷却与弹跳。',
    '耀光奇迹强化弹跳与冷却。','大招升级增加弹跳次数。']);
  accept(orb,0,['耀光奇迹升级加强减速与冲刺限制。']);
  reject(orb,1,['耀光奇迹升级强化爆发与冲刺限制。'])
});

test('separate a single longer slow from repeated applications or wider coverage',()=>{
  reject(orb,2,['伤上加伤叠元灵增伤配合耀光奇迹加点，减速更久。',
    '耀光奇迹升级，减速持续时间更长。','给耀光奇迹加点延长减速。','升级大招增加减速时长。']);
  accept(orb,2,['耀光奇迹升级增加弹跳，减速覆盖更多敌人。',
    '耀光奇迹升级后更多弹跳可覆盖更多敌人。','耀光奇迹强化弹跳与减速覆盖。',
    '耀光奇迹升级增加弹跳和减速的覆盖范围。','用耀光奇迹减速留人，等队友贴近再开枪。']);
  accept(orb,1,['耀光奇迹升级提高爆发，利用基础减速留人。','让耀光奇迹先减速再集火。'])
});

test('duration in a list of benefits needs a matching delta, while a cast can chain CC',()=>{
  for(const itemName of ['武器防护','治疗律动']){
    const opener=itemName==='武器防护'?'武器防护挡诛邪者高额枪伤，':'治疗律动让治疗附带射速与移速，';
    for(const marker of ['','升级']){
      const sentence=opener+'小睡片刻'+marker+'延长控场。';
      reject(sleep,2,[sentence],{itemName});
      accept(sleep,1,[sentence],{itemName})
    }
  }
  accept(sleep,2,['接队友控制再用小睡片刻延长控场。','队友先控，小睡片刻延长控场。',
    '武器防护挡枪伤，再用小睡片刻延长控场。','小睡片刻升级缩短冷却，开团时再用。']);
  reject(sleep,2,['小睡片刻升级后沉睡更久。'])
});

test('maximum rank must be the next point, not a later upgrade',()=>{
  const reason='元灵漫溢承接元灵吸收，射击叠射速与元灵吸血，耀光奇迹补满级强化。';
  reject(orb,1,[reason,'加点耀光奇迹升到满级。']);
  accept(orb,2,[reason,'点满耀光奇迹增加弹跳次数。']);
  accept(orb,1,['耀光奇迹下一阶并非满级强化，只提高伤害。'])
});

test('negations, contrast, old effects and item clauses do not become extra gains',()=>{
  accept(orb,1,['耀光奇迹升级增强爆发而非提高减速。','耀光奇迹升级并非提升减速而是提高伤害。',
    '耀光奇迹升级不强化减速，仅提升爆发。','耀光奇迹升级提高爆发与原有减速配合留人。',
    '耀光奇迹升级提高伤害，减速不变。']);
  reject(orb,1,['耀光奇迹升级不仅提高伤害还强化减速。','耀光奇迹升级不加弹跳，但提高减速。']);
  const options={imbued:true,itemName:'秘术扩张'};
  accept(orb,1,['秘术扩张灌注耀光奇迹扩大范围，耀光奇迹加点提升伤害。',
    '耀光奇迹升级增加伤害，秘术扩张扩大半径。'],options);
  reject(orb,1,['秘术扩张扩大范围，耀光奇迹加点提升伤害和减速。'],options)
});
