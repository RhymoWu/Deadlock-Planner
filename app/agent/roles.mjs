import {investment,simulatePurchase,components} from '../rules/purchase.mjs';

// Local defaults are editable tactical preferences, not official game classes.
export const roleLabels={carry:'主力输出',secondary:'副输出',front:'前排',support:'辅助'};
const defaults={
 carry:[1,2,3,7,13,14,16,17,27,52,58,63,64,65,77,81],
 front:[6,11,15,18,19,25,31,66,72,76],
 support:[12,20,35,67,69,79,80,87,88]
};
export const defaultRole=id=>Object.keys(defaults).find(k=>defaults[k].includes(+id))??'secondary';
const protection=new Set(['护卫结界','神圣屏障','营救光束','治疗之环','疗愈爆发']);
const lockdown=new Set(['缴械魔咒','天谴圣物','沉默之潮','减速魔咒','锈蚀枪管','元灵衰竭']);
const sacrifice=new Set(['缴械魔咒','天谴圣物',...protection]);

export const utility=i=>protection.has(i.name)||lockdown.has(i.name);
const expensive=i=>sacrifice.has(i.name)||lockdown.has(i.name)&&i.tier>=3;
export const offensive=i=>i&&i.type!=='vitality'&&!utility(i)&&i.name!=='元灵压制';
export function development(lib,ctx){
  const bag=ctx.me.items.map(id=>lib.items[id]).filter(Boolean);
  const funds=investment(lib,bag.filter(offensive).map(i=>i.id));
  const id=ctx.me.hero;
  const preset=ctx.strategy?.role;
  const role=Object.hasOwn(roleLabels,preset)?preset:defaultRole(id);
  const core=['weapon','spirit'].some(c=>funds[c]>=4800&&bag.some(i=>offensive(i)&&i.type===c&&i.tier>=3));
  const held=bag.filter(expensive).map(i=>i.name);
  const risks=lib.cases.filter(c=>c.valid&&c.skill_side==='enemy'&&ctx.cases.some(x=>x.confirmed&&x.id===c.id));
  const urgent=[...new Set(risks.flatMap(c=>c.item_ids??[]))];
  const covered=(ctx.covered??0)>=1;
  const teamUtility=new Set();
  if(role==='carry'&&ctx.me.team>0){
    for(const ally of ctx.players.filter(p=>p.team===ctx.me.team&&p.slot!==ctx.me.slot)){
      for(const id of ally.items??[]){
        if(!lib.items[id])continue;
        teamUtility.add(id);
        for(const part of components(lib,id))teamUtility.add(part)
      }
    }
  }
  return {teamUtility,role,position:roleLabels[role],core,held,urgent,covered,limit:role==='carry'?1:role==='secondary'?2:3}
}
export function forbidden(i,p){
  if(!['carry','secondary'].includes(p.role)||!utility(i))return false;
  if(p.role==='carry'&&(p.held.length||p.teamUtility.has(i.id)))return true;
  if(!expensive(i))return false;
  if(p.covered||!p.urgent.includes(i.id))return true;
  if(p.role==='secondary')return p.held.length>0||!p.core&&i.tier>=4;
  // Carry can take a single urgent low-cost save or disarm only after establishing damage.
  return !p.core||i.tier>=4
}
export function checkDevelopment(lib,ctx,d){
  if(d.kind!=='build')return;
  const p=development(lib,ctx);
  if(!['carry','secondary'].includes(p.role))return;
  const picks=d.routes.map(r=>lib.items[r.steps[0]]);
  if(picks.filter(utility).length>p.limit)return 'TOO_MUCH_UTILITY';
  for(const route of d.routes){
    let state={bag:ctx.me.items,used:[],capacity:12,activeCap:4,target:true};
    for(const id of route.steps){
      const item=lib.items[id],now=development(lib,{...ctx,me:{...ctx.me,items:state.bag}});
      if(forbidden(item,now))return 'PROTECT_CORE';
      state=simulatePurchase(lib,state,id);
      if(!state)return 'ILLEGAL_PURCHASE'
    }
  }
  if(picks.length>=3&&!picks.some(offensive)){
    // Don't require a damage option if no legal offensive purchase remains.
    const target=ctx.me.levels?.some(n=>Number.isInteger(n)&&n>=0);
    if(Object.values(lib.items).some(i=>offensive(i)&&(!ctx.noActive||!i.active)&&(!ctx.allowedIds||ctx.allowedIds.includes(i.id))&&
      simulatePurchase(lib,{bag:ctx.me.items,used:[],capacity:12,activeCap:4,target},i.id)))return 'NEED_DAMAGE_OPTION'
  }
}
const effects={
 '秘术缓速':/减速|移速|移动速度|黏住|粘住|追得上|跑不快|跑不动|拉不开|留人/,'积雷电容':/减速|耐力|位移|沉默|留人/,
 '猎人光环':/射速|攻速|子弹抗性|弹抗/,'抑制术':/减疗|治疗减少|抑制治疗|降低.{0,4}(?:伤害|输出)|减伤/,'减速弹':/减速|移速|移动速度|黏住|粘住|追得上|跑不快|跑不动|拉不开|留住|留人/,
 '元灵压制':/射速|攻速|开枪.{0,5}慢|扫不起来|开火.{0,4}慢/,'锈蚀枪管':/射速|攻速|压枪|子弹抗性|弹抗/,'缴械魔咒':/缴械|禁枪|封枪|无法射击/,
 '天谴圣物':/沉默|打断|缴械|禁用|封锁/,'沉默子弹':/沉默|封技|禁技|放不出.{0,3}技能/,'沉默之潮':/沉默|封技|禁技|放不出.{0,3}技能/,
 '不治魔咒':/减疗|抑制.{0,4}(回血|回复|恢复|治疗)|禁疗/,'减速魔咒':/位移|减速|机动|限制移动/
};
export function counterTargets(lib,ctx,item,reason=''){
  const enemies=ctx.players.filter(p=>p.team>0&&ctx.me.team>0&&p.team!==ctx.me.team&&lib.heroes[p.hero]);
  const rows=lib.cases.filter(c=>c.valid&&c.skill_side==='enemy'&&c.item_ids.includes(item.id)&&c.targets.some(id=>enemies.some(e=>e.hero===id)));
  const namedMechanism=/针对|克制|反制|敌方|对面|压制.{0,6}射速|压低.{0,6}射速|缴械|减疗|打断|限制.{1,5}(?:输出|进场|突进)/.test(reason);
  const confirmed=rows.filter(c=>ctx.cases.some(x=>x.confirmed&&c.id===x.id));
  const focused=enemies.filter(e=>ctx.trends?.against?.some(t=>t.slot===e.slot));
  const direct=Object.hasOwn(effects,item.name);
  if(!direct&&!namedMechanism&&(!confirmed.length||protection.has(item.name)))return [];
  const match=pool=>enemies.filter(e=>pool.some(c=>c.targets.includes(e.hero)));
  const known=match(confirmed),likely=match(rows);
  const matches=known.filter(e=>focused.includes(e));
  const candidates=matches.length?matches:known.length?known:focused.length?focused:likely.length?likely:enemies;
  const manual=candidates.filter(e=>ctx.trends?.against?.some(t=>t.slot===e.slot&&t.basis==='手动关注'));
  const pool=manual.length?manual:candidates;
  return [...new Set(pool.map(e=>lib.heroes[e.hero].name))]
}
export function checkCounter(lib,ctx,item,reason){
  const names=counterTargets(lib,ctx,item,reason);
  if(!names.length)return;
  if(!names.some(n=>reason.includes(n)))return 'NAME_COUNTER';
  const action=reason.replaceAll(item.name,'').split(/加点|主升|再点|再升/)[0];
  if(['减速弹','秘术缓速'].includes(item.name)&&/射速|攻速|弹抗|子弹抗性|缴械/.test(action))return 'WRONG_EFFECT';
  if(effects[item.name]&&!effects[item.name].test(action))return 'EXPLAIN_COUNTER'
}
