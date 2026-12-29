import {development,forbidden,utility,offensive} from './roles.mjs';
import {colors as color,totals,focusFacts} from './tactics.mjs';
import {simulate} from '../rules/paths.mjs';
import {investment} from '../rules/purchase.mjs';
import {catalogFor,eventUpgrade} from '../../m0/collector/catalog.mjs';
import {clean} from '../knowledge/retrieve.mjs';
import {battleView,phaseStats} from './battle.mjs';
import {investmentRule} from './prompts.mjs';
import {upgradeHint} from './skill-upgrade.mjs';

// A current collector catalog verifies identity and list prices, never old effects.
export function referenceItems(lib,version,me){
  if(!Number.isSafeInteger(version)||version<=lib.version||!me||!Array.isArray(me.items))return null;
  const cat=catalogFor(version),hero=lib.heroes[me.hero];
  if(!cat?.heroes.has(me.hero)||hero?.skills?.length!==4||
     hero.skills.some((s,n)=>s.id!==cat.signatures.get(me.hero)?.[n]))return null;
  const ids=Object.values(lib.items).filter(i=>{
    const d=cat.definitions.get(i.id);
    return d?.type==='upgrade'&&d.shopable===true&&!eventUpgrade(i.id,d)&&d.cost===i.cost
  }).map(i=>i.id);
  return ids.length&&me.items.every(id=>ids.includes(id))?ids:null
}

const brief=item=>clean(item.desc||item.attributes?.filter(a=>parseFloat(a.value)>0).map(a=>a.label).slice(0,3).join('、')||'').slice(0,20);
export function liveFacts(lib,ctx){
  const {me,noActive,allowedIds}=ctx,hero=lib.heroes[me.hero],bag=me.items;
  const skills=hero.skills.slice(0,4).map((s,n)=>{
    const level=me.levels?.[n]??null;
    return [n,s.name,level,clean(s.desc).slice(0,48),upgradeHint(s,level,ctx.clientVersion!==lib.version)]
  });
  const skillSlots=skills.filter(([, ,n])=>Number.isInteger(n)&&n>=-1&&n<3).map(([slot])=>slot);
  const target=skills.findIndex(([, ,n])=>Number.isInteger(n)&&n>=0);
  const evidence=new Map(),items=[];
  const cite=(evidenceId,entityId,excerpt,extra={})=>evidence.set(evidenceId,{evidenceId,entityId,excerpt,
    clientVersion:lib.version,source:lib.knowledgeId,compatibleOnly:ctx.clientVersion!==lib.version,...extra});
  for(const slot of skillSlots)cite('s'+slot,'skill:'+hero.skills[slot].id,skills[slot].join(' '),{field:'skill'});
  const confirmed=ctx.cases.filter(c=>c.confirmed).map(c=>c.title);
  if(confirmed.length)cite('threat','state:threat',confirmed.join('、'),{source:'observation'});
  const profile=development(lib,ctx);
  const held=totals(investment(lib,bag));
  cite('goal','rule:investment',investmentRule+' 当前投入 '+JSON.stringify(held),{source:'player'});
  for(const i of Object.values(lib.items)){
    if(forbidden(i,profile))continue;
    if((allowedIds&&!allowedIds.includes(i.id))||(noActive&&i.active))continue;
    const sim=simulate(lib,ctx,[i.id],target);
    if(sim.error)continue;
    const key='i'+(items.length+1);
    const row=[key,i.name,color[i.type]+(i.active?'主动':'')+(i.imbue?'灌注':'')+(utility(i)?'功能':''),i.cost,brief(i)];
    if(sim.steps[0].consumed.length)row.push(totals(sim.after),sim.steps[0].consumed.map(id=>lib.items[id].name));
    items.push(row);
    cite(key,'item:'+i.id,JSON.stringify(row),{field:'item',itemId:i.id,name:i.name,cost:i.cost,active:i.active})
  }
  const keys=new Map(items.map(([k])=>[evidence.get(k).itemId,k]));
  const keep=(ctx.feedback?.keep??[]).filter(id=>keys.has(id));
  if(ctx.feedback&&keep.length===2&&['carry','secondary'].includes(profile.role)){
    // Only one slot is free. Remove replacements that would necessarily
    // violate the team utility cap or the damage requirement.
    const held=keep.map(id=>lib.items[id]);
    const needDamage=!held.some(offensive)&&[...keys.keys()].some(id=>offensive(lib.items[id]));
    const full=held.filter(utility).length>=profile.limit;
    for(let n=items.length-1;n>=0;n--){
      const key=items[n][0],id=evidence.get(key).itemId,i=lib.items[id];
      if(!keep.includes(id)&&(needDamage&&!offensive(i)||full&&utility(i))){
        items.splice(n,1);keys.delete(id);evidence.delete(key)
      }
    }
  }
  const count=Math.min(items.length,3);
  const preferences=ctx.memory&&{...ctx.memory};
  if(preferences?.learned){
    const learned=preferences.learned;
    preferences.learned={matches:learned.matches,
      items:learned.items.filter(i=>keys.has(i.id)).map(i=>[keys.get(i.id),i.score,i.confidence]),
      skills:learned.skills.filter(s=>skillSlots.includes(s.slot)).map(s=>[s.slot,s.score,s.confidence])}
  }
  const damageKeys=[...keys].filter(([id])=>offensive(lib.items[id])).map(([,key])=>key);
  const battle=battleView(lib,ctx),stats=phaseStats(lib,ctx,evidence);
  return {context:ctx,evidence,damageKeys,input:{hero:[hero.name,hero.role,hero.gun,hero.style],bag:bag.map(id=>lib.items[id].name),
    held,gap4800:Object.fromEntries(Object.entries(held).map(([k,v])=>[k,Math.max(0,4800-v)])),
    position:profile.position,coreReady:profile.core,utilityLimit:profile.limit,utilityHeld:profile.held,
    ...(ctx.feedback?{replacement:{keep:keep.map(id=>keys.get(id)),add:count-keep.length}}:{}),
    skills,skillSlots,items,count,confirmed,battle,focus:focusFacts(lib,ctx),stats,statsWindow:lib.window??null,preferences,referenceOnly:lib.version!==ctx.clientVersion}}
}

export const oneSentence=text=>text.length<=36&&/^[^。！？!?；;\r\n]+[。！!]?$/.test(text);

// Expand only model-selected row keys. No ranking or local selection.
export function liveDecision(lib,ctx,facts,a){
  const {input,evidence}=facts;
  const {itemKeys,skillSlot,imbueSlot,reason,citations=[]}=a;
  if(citations.some(k=>!/^k\d+$/.test(k)||!evidence.has(k)))throw Error('INVALID_EVIDENCE');
  if(!oneSentence(reason))throw Error('ONE_SENTENCE');
  if(itemKeys.length!==input.count||new Set(itemKeys).size!==input.count)throw Error('INVALID_RANKING');
  const routes=itemKeys.map(key=>{
    const id=evidence.get(key)?.itemId;
    if(!id||!/^i\d+$/.test(key))throw Error('INVALID_EVIDENCE');
    if(lib.items[id].imbue&&(!Number.isInteger(imbueSlot)||!(ctx.me.levels?.[imbueSlot]>=0)))throw Error('NEED_IMBUE_TARGET');
    const refs=[key,'goal'];
    if(evidence.has('threat'))refs.push('threat');
    return {steps:[id],evidenceIds:refs,...(lib.items[id].imbue?{imbueTarget:imbueSlot}:{})}
  });
  const common={reason,limitations:['余额、抵扣和技能点以游戏为准'],replanOn:['装备或技能变化']};
  if(input.skillSlots.length?!input.skillSlots.includes(skillSlot):skillSlot!=null)throw Error('INVALID_SKILL');
  const skill=skillSlot==null?null:{kind:'skill',slot:skillSlot,targetLevel:ctx.me.levels[skillSlot]+1,
    action:'direction',evidenceIds:['s'+skillSlot,'goal'],objective:'下一次加点',...common};
  (routes[0]??skill).evidenceIds.push(...new Set(citations));
  if(!routes.length)return skill;
  return {kind:'build',routes,weights:a.weights,...common,objective:'下一件装备',...(skill?{skill}:{})}
}
