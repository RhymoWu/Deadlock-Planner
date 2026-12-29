// The coach has no damage breakdown. An observed purchase or an enemy hero
// can justify a precaution, but cannot establish what actually hit the player.
function clauses(text){
  return text.split(/[，,。！；;？]|但(?:是)?|而是/).map(s=>s.trim().replace(
    /(?:并非|而非|并不|没有|没法|不(?:是|能|会|必|靠|加|增|补|挡|防|减|提|选|要|缩|扛|抵|针对|克制|给|强化)|无需|无法|别).*/,''))
}
export const isGuard=item=>item?.name==='武器防护'||item?.name==='元灵防护';
export function unknownDamageSource(text,item){
  // A spell may deal weapon damage. A bare reference to an opponent's
  // "burst" is not enough to tell which guard would actually trigger.
  if(isGuard(item)&&!/(?:元灵|法术|武器|子弹|平射|普攻)(?:伤害|爆发|输出)|枪伤|法伤/.test(text)&&
     clauses(text).some(s=>/(?:应对|克制|针对|对付|抵御).{0,10}(?:爆发|技能伤害)/.test(s)))return true;
  return clauses(text).some(s=>{
    if(/如果|若|一旦|要是|假如|假设|可能|担心|预防|提防|防止|避免|以免|免得|的话|时(?:再|就|先|优先|$)/.test(s))return false;
    return /(?:法伤|枪伤|武器伤害|元灵伤害|元灵输出|物理伤害|平射伤害)(?:极高|很高|为主|占比|最高|过高|高)|(?:主要|主打)(?:是|靠)?(?:法伤|枪伤|武器伤害|元灵伤害|平射)|(?:被|吃到).{0,8}(?:秒杀|打残)/.test(s)
  })
}

const thirdParty=/(?:队友|友军|同伴|盟友|敌人|对面|敌方)(?:的|已|有|用|买|拿|出|给|带|负责|提供|靠|帮|来|会)/;
export function namesAlternative(item,alternatives,text){
  return clauses(text).some(s=>{
    const rest=s.replaceAll(item.name,'');
    return alternatives.some(other=>{
      const pos=rest.indexOf(other.name);
      return pos>=0&&!thirdParty.test(rest.slice(0,pos))
    })
  })
}

// Guard type is determined by the trigger. Once a shield is up, advice about
// using its remaining protection is a separate tactical decision.
function wrongGuard(item,part,next){
  const opposite=item.name==='元灵防护'?/武器(?:伤害|爆发|输出)|枪伤|枪械爆发|子弹伤害|平射伤害|物理伤害|普攻伤害/:
    item.name==='武器防护'?/元灵(?:伤害|爆发|输出)|法伤|法(?:术|系)(?:伤害|爆发)/:null;
  if(!opposite)return false;
  const s=part.replaceAll(item.name,'');
  const resistance=item.name==='元灵防护'?/(?:补|提升|提高|增加|提供)(?:子弹抗性|弹抗)/:
    /(?:补|提升|提高|增加|提供)(?:元灵抗性|法抗)/;
  if(resistance.test(s))return true;
  const match=opposite.exec(s);
  if(!match)return false;
  const before=s.slice(0,match.index),after=s.slice(match.index+match[0].length);
  if(/起盾|有盾|出盾|触发.{0,2}(?:屏障|盾)/.test(before))return false;
  if(next?.replace(/^(?:再|就|先|优先)?(?:出|买|选|补|拿|用)/,'').startsWith(item.name)&&
    /^(?:很高|多|高|为主|过高|占比高)(?:时|的话)?$/.test(after))return true;
  return /应对|对付|克制|针对|抵御|抵消|缓解|减免|扛|挡|防|抗住|顶住|吸收/.test(before)||
    /触发|激活|起盾|出盾|给盾|获得屏障/.test(after)||
    part.includes(item.name)&&/(?:再|就|时|则)(?:用|出|备|选|买|补)/.test(after)
}

// Only match claims of an actual gain. A bare stat, an action like 等冷却,
// and the cooldown of the item itself are not a bonus to another ability.
const gain=stat=>new RegExp('(?:增加|增强|提升|提高|强化|补强|扩大|加快|提供|转成|转为|叠加|补|加|叠|提)(?:自身|额外|更多|一点|的)?(?:'+stat+')');
const benefits=[
  {claim:gain('元灵力量|元灵强度|元灵(?=与|和|并|$)'),key:/TechPower|SpiritPower|^BonusSpirit(?:For|$)/,
    desc:/元灵力量|元灵强度/,zero:'元灵力量 0'},
  {claim:gain('武器伤害'),key:/WeaponPower|BaseAttackDamagePercent|WeaponDamage|CritDamagePercent/,
    desc:/(?:额外|提高|增加|提升|增强)(?:的)?武器伤害|武器伤害增加/,zero:'武器伤害 0%'},
  {claim:gain('(?:射速|攻速)(?!减|降|慢)'),key:/FireRate(?!Slow)/,desc:/(?:提高|提升|额外|加快)(?:的)?(?:射速|攻速)/,conflict:/BulletSpeed|BulletVelocity/},
  {claim:gain('子弹速度|弹速'),key:/BulletSpeed|BulletVelocity/,desc:/子弹速度|弹速/},
  {claim:gain('弹匣|弹夹|弹容量|弹药上限|弹匣容量'),key:/ClipSize/,desc:/弹匣容量|弹药上限/},
  {claim:gain('(?:技能|施放|施法|效果|爆炸)?(?:范围|半径|施法距离)'),key:/TechRangeMultiplier|TechRadiusMultiplier/,
    desc:/扩大.{0,8}(?:范围|半径)|(?:技能|施放)范围|距离提升/,imbue:true},
  {claim:/(?:减|缩短|缩减|减少|压缩|降低|补|提供)(?:技能|大招|物品|装备|其)?(?:冷却|CD)|冷却(?:缩减|更短|缩短|减少)|(?:增伤|伤害)与冷却/i,
    key:/CooldownReduction/,desc:/冷却时间减少|减少.{0,6}冷却|缩短.{0,6}冷却/,imbue:true},
  {claim:/(?:强化|加强|增加|提高|增强|提升|加大)(?:的)?击退|击退(?:更远|更强)/,key:/Knockback/,desc:/击退/,imbue:true}
];
function provides(item,benefit){
  return item.attributes?.some(a=>benefit.key.test(a.key)&&parseFloat(a.value)>0)||
    benefit.desc.test(item.desc??'')
}

// Scope positive statements to the primary purchase. The skill validator
// independently checks the point being spent, which may target another skill.
export function wrongItemEffect(item,alternatives,text,skills,imbueTarget){
  const imbued=skills[imbueTarget]?.name;
  let skillContext=false;
  const parts=clauses(text);
  for(const [index,clause] of parts.entries()){
    // A gain after a comma may continue the preceding upgrade, e.g.
    // “加点耀光奇迹，缩短冷却”。An explicit item starts a new subject.
    const part=clause.split(/加点|主升|升阶|升级技能|点满|下一级|下一阶|先升|再升/)[0];
    const explicit=part.includes(item.name)||part.includes('灌注');
    const skill=!explicit&&(skills.some(s=>part.includes(s.name))||/^(?:大招|技能|升级)/.test(part));
    const skip=skill||skillContext&&!explicit;
    skillContext=skip||part!==clause;
    if(!part||skip||!explicit&&thirdParty.test(part))continue;
    if(wrongGuard(item,part,parts[index+1]))return true;
    if((item.imbue||part.includes(item.name))&&skills.some((s,i)=>i!==imbueTarget&&
        (part.includes('灌注'+s.name)||part.includes('灌注给'+s.name))))return true;
    const subject=imbued?part.replaceAll(imbued,''):part;
    if(/持续伤害/.test(item.desc)&&/补.{0,3}爆发|瞬间爆发/.test(subject))return true;
    for(const benefit of benefits){
      if(!benefit.claim.test(subject)||provides(item,benefit))continue;
      if(benefit.zero&&item.props?.includes(benefit.zero)||
         benefit.conflict&&item.attributes?.some(a=>benefit.conflict.test(a.key))||
         benefit.imbue&&item.imbue||alternatives.some(other=>provides(other,benefit)))return true
    }
  }
  return false
}
