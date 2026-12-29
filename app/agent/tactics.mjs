import {clean} from '../knowledge/retrieve.mjs';
import {simulate} from '../rules/paths.mjs';
import {assessUpgrade} from './skill-upgrade.mjs';
import {namesAlternative,unknownDamageSource,wrongItemEffect} from './effect-claims.mjs';

export const colors={weapon:'黄',vitality:'绿',spirit:'紫'};
export const totals=t=>Object.fromEntries(Object.entries(t).map(([k,v])=>[colors[k],v]));

// Facts only. No player damage attribution can be inferred from purchases.
export function focusFacts(lib,ctx){
  const {me,players}=ctx;
  const allies=players.filter(p=>me.team>0&&p.team===me.team);
  return (ctx.trends?.against??[]).flatMap(({slot,basis})=>{
    const enemy=players.find(p=>p.slot===slot&&p.team>0&&p.team!==me.team);
    if(!enemy||!lib.heroes[enemy.hero])return [];
    const gear=enemy.items?.map(i=>lib.items[i]).filter(Boolean);
    const triggers=gear?.filter(i=>/子弹|射击|射速|武器伤害|元灵抗性|治疗|受疗|沉默|免疫|减速|缴械/.test(i.desc));
    const cases=lib.cases.filter(c=>c.valid&&c.skill_side!=='ally'&&c.targets.includes(enemy.hero));
    const counters=[...new Set(cases.flatMap(c=>c.item_ids??[]))].filter(id=>lib.items[id]);
    const cover=counters.map(id=>[lib.items[id].name,allies.filter(p=>p.items?.includes(id)).map(p=>p.slot),clean(lib.items[id].desc).slice(0,28)]);
    return [{slot,hero:lib.heroes[enemy.hero].name,basis,
      netOverMe:Number.isFinite(enemy.net)&&Number.isFinite(me.net)?enemy.net-me.net:null,
      investment:gear&&gear.length===enemy.items.length?totals(gear.reduce((t,i)=>{t[i.type]+=i.cost;return t},{weapon:0,vitality:0,spirit:0})):null,
      effects:triggers?.map(i=>[i.name,clean(i.desc).slice(0,32)])??null,
      skills:lib.heroes[enemy.hero].skills.slice(0,4).map(s=>[s.name,clean(s.desc).slice(0,26)]),
      confirmed:cases.filter(c=>ctx.cases.some(x=>x.id===c.id&&x.confirmed)).map(c=>c.title),
      cover,damageSplit:null}]
  })
}

// Recompute amounts from actual recipe consumption for the chosen route.
export function routeFacts(lib,ctx,route){
  const sim=simulate(lib,ctx,route.steps,route.imbueTarget);
  if(sim.error)return null;
  const before=totals(sim.before),after=totals(sim.after);
  const crossed=Object.keys(before).filter(k=>before[k]<4800&&after[k]>=4800);
  const lost=Object.keys(before).filter(k=>before[k]>=4800&&after[k]<4800);
  return {before,after,crossed,lost,consumed:sim.steps.flatMap(x=>x.consumed).map(id=>lib.items[id].name)}
}
// Investment claims must have a single machine-checkable meaning. Vague threshold
// statements go back to the model, even if the amount could happen to be right.
function investmentClaim(reason,{before,after}){
  for(const clause of reason.replaceAll('4,800','4800').split(/[，,。；;]/)){
    let text=clause;
    for(const c of Object.keys(before)){
      const current=c+'已达标',buy='补齐'+c+'4800';
      if(text.includes(current)&&before[c]<4800)return 'FALSE_INVESTMENT';
      if(text.includes(buy)&&(after[c]<4800||before[c]>=4800))return 'FALSE_INVESTMENT';
      text=text.replaceAll(current,'').replaceAll(buy,'');
      if(new RegExp('(?:补|堆|增加|提高)'+c).test(text)&&after[c]<=before[c])return 'WRONG_CATEGORY'
    }
    if(/达标|达档|满档|到档|过线|4800|4\.8[kK千]|四千八|净投入|(?:[黄绿紫]|元灵|武器|活力)(?:色|装|档)?(?:已|仍|将)?(?:成型|够档|满|到|齐|够|达|未满)|(?:补齐|补足|补满|凑齐|达成|跨过|达到|凑够)(?:[黄绿紫]|元灵档|武器档|活力档)|(?:[黄绿紫]|元灵|武器|活力)(?:档|色|装|投入)?[^\d]{0,4}\d{3,}/.test(text))return 'FALSE_INVESTMENT'
  }
}
export function checkAdvice(lib,ctx,d){
  if(ctx.coach&&d.kind==='skill'){
    const raw=lib.heroes[ctx.me.hero].skills[d.slot];
    return assessUpgrade(raw,ctx.me.levels?.[d.slot],d.reason,{ultimate:d.slot===3}).error
  }
  if(d.kind!=='build')return;
  const route=d.routes[0],facts=routeFacts(lib,ctx,route);
  if(!facts)return 'ILLEGAL_PURCHASE';
  const text=d.reason;
  const issue=investmentClaim(text,facts);
  if(issue)return issue;
  if(!ctx.coach)return;
  const item=lib.items[route.steps[0]];
  const other=d.routes.slice(1).map(r=>lib.items[r.steps[0]]);
  if(namesAlternative(item,other,text))return 'ALTERNATIVE_REASON';
  const opener=text.replace(/^(?:首选|推荐|购买|先买|先出|先补|先做|买入|出)/,'');
  if(!opener.startsWith(item.name)&&Object.values(lib.items).some(i=>i.id!==item.id&&i.name.length>=3&&opener.startsWith(i.name)))return 'ALTERNATIVE_REASON';
  if(/槽位|校验|引用键|重写理由/.test(text))return 'WRONG_SKILL_REASON';
  if(!d.skill&&ctx.me.levels?.length===4&&ctx.me.levels.every(n=>n===3)&&
     /(?:^|[，,]|再|先|继续|建议)(?:加点|主升|点满|优先升)/.test(text))return 'WRONG_SKILL_REASON';
  const skillClause=text.split(/加点|主升|升级技能/).at(-1);
  const imbued=lib.heroes[ctx.me.hero].skills[route.imbueTarget]?.name;
  // A cast can trigger an imbue even when a different skill gets the next point.
  let skillText=skillClause;
  if(imbued&&lib.items[route.steps[0]].imbue){
    skillText=skillText.replaceAll('灌注'+imbued,'');
    skillText=skillText.split(/[，,]/).map(part=>part.includes(item.name)&&
      !/加点|主升|升级|升阶|点满|先点|先升/.test(part)?part.replaceAll(imbued,''):part).join('，');
    if(!/加点|主升|升级|点开|强化|点满/.test(text)){
      for(const verb of ['开','放','用','交'])skillText=skillText.replaceAll(verb+imbued,'')
    }
  }
  if(d.skill&&lib.heroes[ctx.me.hero].skills.some((s,j)=>j!==d.skill.slot&&skillText.includes(s.name)))return 'WRONG_SKILL_REASON';
  if(d.skill&&d.skill.slot!==3&&/(加点|升|强化|点出)大招|大招(?:加点|升|点)/.test(text))return 'WRONG_SKILL_REASON';
  if(unknownDamageSource(text,item))return 'UNKNOWN_DAMAGE_SOURCE';
  if(d.skill&&ctx.me.levels[d.skill.slot]>=0&&/(?:点出|解锁)(?:大招|终极技能)/.test(text))return 'WRONG_SKILL_REASON';
  const slot=d.skill?.slot,raw=lib.heroes[ctx.me.hero].skills[slot];
  const upgrade=assessUpgrade(raw,ctx.me.levels?.[slot],text,
    {ultimate:slot===3,imbued:item.imbue&&route.imbueTarget===slot,itemName:item.name});
  if(upgrade.error)return upgrade.error;
  if(wrongItemEffect(item,other,text,lib.heroes[ctx.me.hero].skills,route.imbueTarget))return 'WRONG_EFFECT';
  if(/加点升|强化爆发射速|(?:提高|提升|强化)(?:持续输出|输出能力|作战能力|综合战力|生存能力)/.test(text)||
     !upgrade.backed&&/加点[^不没非]{0,6}(?:强化|提高|提升)/.test(text))return 'STIFF_REASON';
  const cover=focusFacts(lib,ctx).flatMap(f=>f.cover);
  if(cover.some(([name,slots])=>name===item.name&&slots.some(s=>s!==ctx.me.slot))&&
     !/错开|轮流|接力|分担|分开|补控|轮换|交替|分段|分工|二次|衔接|覆盖空档/.test(text))return 'DUPLICATE_COVERAGE';
}
