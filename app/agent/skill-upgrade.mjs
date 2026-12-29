// Read the next delta from the full catalog row, never the truncated prompt or
// base description. Only interpret fields whose meaning and direction are known.
const fields=new Map();
function define(group,label,keys,sign=1){
  for(const key of keys.split(' '))fields.set(key,{group,label,sign})
}
define('leech','提高对英雄吸血','AbilityLifestealPercentHero LifestealPercentHero');
define('leech','提高命中吸血','LifeStealPercentOnHit');
define('damage','增加伤害','Damage BonusDamage BonusDamagePercent BaseDamage');
define('damage','增加命中伤害','ImpactDamage');
define('damage','增加持续伤害','DPS DamagePerSecond');
define('damage','提高每层元灵增伤','MagicIncreasePerStack');
define('fire','提高每层射速','FireRatePerStack BonusFireRatePerStack');
define('fire','提高射速','BonusFireRate');
define('fireSlow','降低敌人射速','FireRateSlow MaxFireRateSlowPercent');
define('area','扩大半径','Radius');
define('range','加长施法距离','AbilityCastRange');
define('cooldown','缩短冷却','AbilityCooldown',-1);
define('charges','增加充能次数','AbilityCharges');
define('bounce','增加弹跳次数','MaxBounces');
define('slow','加强移速减缓','SlowPercent MoveSlowPercent');
define('dash','缩短敌人冲刺距离','GroundDashReductionPercent',-1);
define('control','延长眩晕','StunDuration');
define('control','延长沉睡','SleepDuration');
define('control','延长定身','ImmobilizeDuration');
define('control','延长沉默','SilenceDuration');
define('control','延长减速','SlowDuration MoveSlowDuration');
define('duration','延长技能持续时间','AbilityDuration');
define('duration','延长负面效果','DebuffDuration');
define('duration','延长增益','BuffDuration');
define('shield','增加屏障','CombatBarrier');
define('speed','提高移速','BonusMoveSpeed MoveSpeedBonus');
define('heal','增加治疗','HealAmount');
define('helpers','增加帮手数量','HelperCount');
define('stamina','醒来消耗耐力','ConsumeStaminaOnWake');
define('stamina','沉睡时停止回耐','NoStaminaRegenDuringSleep');
define('defense','引导时减伤','DamageResistPctWhileChanneling');
define('defense','引导时不可阻挡','UnstoppableWhileChanneling');

function delta(skill,level){
  if(!Number.isInteger(level)||level<0||level>=3)return;
  const raw=skill?.upgrades?.[level];
  if(typeof raw!=='string'||!raw.trim())return;
  const entries=raw.split('/').map(part=>{
    const match=/^([A-Za-z]\w*)\s+([+-]?\d+(?:\.\d+)?)(?:m|s|%)?$/.exec(part.trim());
    const effect=match&&fields.get(match[1]);
    if(effect&&Number(match[2])*effect.sign>0)return effect
  });
  return {raw,entries,complete:entries.every(Boolean)}
}

export function upgradeHint(skill,level,referenceOnly=false){
  if(level===-1)return '解锁技能';
  const row=delta(skill,level);
  if(!row)return null;
  const labels=[...new Set(row.entries.filter(Boolean).map(e=>e.label))];
  // Retain the old raw evidence for unclassified upgrades. No inferred numbers.
  const text=labels.length?labels.join('、')+(row.complete?'':'等'):row.raw;
  return ((referenceOnly?'旧版参考·':'')+text).slice(0,60)
}

// Match concrete changes only. General advice like 留人、换血、控场 or more
// opportunities to apply a skill does not imply a numerical increase.
const claims=[
  ['damage',/增伤|附伤|加伤|(?:增加|增强|提高|扩大|补强|强化|提升|附加|附带|额外|补)(?:命中后|每层|叠层|射击触发|普攻|大招|本次|技能|的){0,3}(?:元灵|武器|法术|额外)?(?:伤害(?!减免|吸收|抗性|转化)|爆发(?!射速))|伤害更高/],
  ['knockback',/(?:强化|加强|补强|增强|提升|增加|加大|加长|提高|延长|补)(?:强力)?击退(?!覆盖|范围)|击退(?:距离增加|更远|更强)/],
  ['cooldown',/冷却缩减|(?:减少|缩短|降低|减|缩|强化|改善)(?:技能)?(?:冷却|CD)|(?:冷却|CD)(?:更短|缩短|减少)/i],
  ['bounce',/(?:提升|强化|增强|提高|增加|增|补|延长|更多|多)(?:多段)?(?:弹跳|弹射)(?!伤害|覆盖)|(?:弹跳|弹射)(?:次数)?(?:增加|更多)/],
  ['area',/(?:扩大|增加|增强|强化|提升)(?:技能|效果|爆炸)?(?:半径|范围)/],
  ['range',/(?:提升|扩大|加长|增加|延长)(?:施法距离|施放距离|射程)/],
  ['control',/延长(?:沉睡|睡眠|控制|控场|定身|眩晕|减速|沉默)(?!覆盖)|(?:沉睡|睡眠|控制|控场|定身|眩晕|减速|沉默)(?:持续)?(?:时间|时长|效果)?(?:更长|更久|延长|变长|持久)|(?:提升|增加)(?:减速|控制|沉睡)(?:时间|时长|持续时间)/],
  ['leech',/(?:增加|强化|提高|提升|加强|增强|获得)(?:对英雄|技能|元灵)?(?:吸血|生命吸取|生命偷取)/],
  ['slow',/(?:强化|加强|增强|增加|加重|提高|加大|提升|补)(?:移速减缓|(?:移动)?减速)(?!的?(?:持续|时间|时长|覆盖|范围|人数|目标|更多|控场))|降低(?:敌人|对方|目标|敌方)?移速|减速(?:效果|幅度)?(?:更强|更重|变强)/],
  ['dash',/(?:缩短|削减|减少|降低)(?:敌人|对方|目标|敌方)?冲刺距离|(?:增强|提升|加强|强化)(?:冲刺限制|冲刺削减)/],
  ['fireSlow',/(?:降低|压低|削减|减缓|减)(?:敌人|对方|目标|敌方)?(?:射速|攻速)|(?:强化|提升)(?:射速|攻速)(?:减缓|减慢|削减|降低)/],
  ['fire',/(?:增加|提高|提升|加快|强化|提)(?:自身|每层)?(?:射速|攻速)(?!减缓|减慢|削减|降低)/],
  ['charges',/(?:增加|提升|提高|强化|增强|多)充能(?:次数|数|上限)?/]
];

const upgrade=/加点|主升|升级|升阶|点满|升满|下一级|下一阶|升一级|先点|先升|再点|补满级/;
const change=/强化|加强|补强|增强|提高|提升|增加|加大|扩大|延长|缩短|减少|降低|获得|补|增/;
const benefit=/^(?:伤害|爆发|吸血|减速|击退|弹跳|弹射|沉睡|控制|控场|冷却|射速|充能)/;
const maxRank=/补满级|点满|升满|(?:升|点|升级)(?:到|至)满级|满级强化/;

// Establish the subject before interpreting modifiers. A cast used to chain CC
// is an action. In a list of equipment and skill benefits the same unqualified
// duration claim is presented as the benefit of the selected point.
function scopedClaim(skill,clause,{ultimate,imbued,itemName},paired){
  const start=clause.search(upgrade);
  if(start>=0){
    if(/(?:不|别|不要|无需|没有)$/.test(clause.slice(0,start)))return;
    const tail=clause.slice(start);
    if(/灌注/.test(tail)||itemName&&tail.includes(itemName))return;
    if(!clause.includes(skill.name)&&!(ultimate&&clause.includes('大招'))&&
      !/加点|主升|升级技能|升阶|下一级|下一阶/.test(tail))return;
    const gain=tail.replaceAll(skill.name,'');
    return maxRank.test(gain)?gain:gain.replace(upgrade,'').replace(/^(?:后|的|会|将|可)+/,'')
  }
  // An item may enlarge the same skill as the one getting a point. Omit item
  // and activation clauses unless the wording explicitly states an upgrade.
  if(imbued||clause.includes('灌注')||itemName&&clause.includes(itemName))return;
  const direct=clause.replace(/^(?:先|再|优先|然后|并|配合|搭配)/,'');
  const name=direct.startsWith(skill.name)?skill.name:ultimate&&direct.startsWith('大招')?'大招':null;
  if(!name)return;
  const gain=direct.slice(name.length).replace(/^的/,'');
  if(!paired&&/^延长(?:控场|控制)/.test(gain))return;
  if(gain.search(change)===0||benefit.test(gain)||maxRank.test(gain))return gain
}

// In a coordinated claim a modifier may be shared on either side:
// “提高伤害与击退” and “击退与伤害都提高” assert the same two changes.
// Stop propagation at contrast, negation or an independent verb.
function* assertedEffects(scope){
  for(const part of scope.replace(/不仅|不但|不只/g,'').split(/而是|但是|但|只是|只会|仅仅/)){
    let inherited='';
    const positive=part.replace(/(?:并非|而非|不(?!变)|没|无需|未).*/,'');
    const suffix=positive.match(/(?:都|均|同时)?(?:会|得到|有所)?(强化|加强|增强|提高|提升|增加|延长)$/);
    const phrase=suffix?positive.slice(0,-suffix[0].length):positive;
    for(const component of phrase.split(/以及|并且|同时|[和与、及并]/)){
      if(!component)continue;
      if(/基础效果|原本|自带|本来|本身|原有|不变|照旧/.test(component)){
        inherited='';continue
      }
      const verb=component.match(change)?.[0];
      if(verb){inherited=verb==='增'?'增加':verb;yield component}
      else if(suffix||inherited)yield (suffix?.[1]??inherited)+component;
      else yield component
    }
  }
}

export function assessUpgrade(skill,level,text,options={}){
  const row=delta(skill,level);
  if(!skill?.name||!row?.complete)return {};
  const known=new Set(row.entries.map(e=>e.group));
  // Level zero is already unlocked. "解锁后" may refer to an earlier unlock.
  const baseControl=/沉睡|眩晕|定身|击飞|沉默/.test(skill.desc??'');
  if(text.split(/[，,。！]/).some(c=>c.includes(skill.name)&&
    !/(?:不|无需|已经|已|不用|未)解锁|解锁后/.test(c)&&
    (c.endsWith('解锁'+skill.name)||baseControl&&!known.has('control')&&
      /解锁(?:控场|控制|沉睡|眩晕|定身|击飞|沉默)/.test(c))))return {error:'WRONG_UPGRADE'};
  let backed=false;
  const clauses=text.replace(/\s/g,'').split(/[，,。！；;？]/).filter(Boolean);
  const paired=clauses.length>1&&(!options.itemName||text.includes(options.itemName))&&
    !/接控|跟控|衔接|接力|队友先控/.test(text);
  let subject;
  for(const clause of clauses){
    const scope=scopedClaim(skill,clause,options,paired);
    // A comma may separate the point itself from its only stated benefit.
    const next=clause.replace(/^(?:但是|但|而是|还|只|也|同时|并)/,'');
    const continuation=subject&&scope===undefined&&
      !(options.itemName&&clause.includes(options.itemName))&&!clause.includes('灌注')&&
      (next.search(change)===0||benefit.test(next));
    if(!continuation)subject=scope===undefined?null:{named:clause.includes(skill.name)};
    if(!subject)continue;
    for(const effect of assertedEffects(continuation?next:scope)){
      if(level<2&&maxRank.test(effect))return {error:'WRONG_UPGRADE'};
      for(const [group,pattern] of claims){
        if(!pattern.test(effect))continue;
        if(!known.has(group)){
          // Generic scope and control duration can reflect more than one field.
          if(group==='area'&&known.has('range')||group==='control'&&known.has('duration'))continue;
          if(group==='knockback'&&row.raw.includes('StunDuration')&&/击退(?:后的?)?眩晕/.test(effect))continue;
          return {error:'WRONG_UPGRADE'}
        }
        if(subject.named&&!(group==='damage'&&row.raw.includes('PerStack')&&/爆发/.test(effect)))backed=true
      }
    }
  }
  return {backed}
}
