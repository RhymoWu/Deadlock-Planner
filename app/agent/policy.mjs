import {checkDevelopment,checkCounter} from './roles.mjs';
import {checkAdvice} from './tactics.mjs';
import {trendContext} from '../knowledge/trends.mjs';
import {forHero} from './strategy.mjs';
import {randomUUID} from 'node:crypto';
import {digest} from '../knowledge/retrieve.mjs';
import {phase,profileFor} from '../session.mjs';
import {simulate} from '../rules/paths.mjs';
import {referenceItems,liveFacts,oneSentence} from './live.mjs';
import {registry,valid,duo,skillPlan} from './contracts.mjs';
export function limits(task,coach=false){
  const [rounds,tools,tokens,output,ms]=task==='qa'?[4,6,12000,450,15000]:task==='update'?[3,4,8000,400,10000]:[8,14,32000,650,20000];
  return {rounds,tools,tokens:coach?128000:tokens,output,ms}
}
export function redact(x){
  return String(x).replace(/(?:sk-|Bearer\s+|api[_ -]?key\s*[=:]\s*)[^\s，。]+|(?:[a-z]:[\\/]|\\\\|\/(?:home|Users|tmp)\/)\S+|https?:\/\/\S+|(?:steam|账号|account)\s*[:=]?\s*\S+|\b\d{7,}\b/gi,'[已隐藏]')
}
export function forbidsActive(q){
  const text=String(q).replace(/(?:不需要|无需|不用|不要|不必|不|别)(?:排除|禁用|禁止|限制)[^，。！？,]{0,6}?主动(?:装备|装)?/g,'');
  return /(不要|别|拒绝|禁用|禁止|排除|不买|不能|不想|不带|不允许|不用|不选|不新增|不考虑|避免|按不出|来不及按)[^，。！？,]{0,8}主动|no active|only passive|(?:只要|只用|只买|仅用|仅限|仅)被动/i.test(text)
}
export function citedEvidenceDigest(decision,evidence){
  const rows=[...(decision.routes??[decision]),...decision.skill?[decision.skill]:[]];
  return digest(rows.flatMap(row=>row.evidenceIds.map(id=>evidence.get(id))))
}
export function context(session,task,question,source='user',secret=''){
  const {lib,store,snapshot:s,me}=session;
  const personal=['recommend','draft','skill'].includes(task);
  if(!registry(task).length)throw Error('INVALID_TASK');
  const coach=source==='auto'&&task==='recommend'&&session.source==='live';
  let allowedIds;
  if(personal){
    if(!session.fresh()||!['standard','draft'].includes(s.mode))throw Error('NO_STATE');
    if(!lib.heroes[me.hero])throw Error('UNKNOWN_HERO');
    if(task==='draft'?(s.mode!=='draft'||s.draft?.cards?.length!==3||s.draft.cards.some(id=>!lib.items[id])||
        s.draft.deal==null||s.draft.selected||s.draft.taken?.some(Boolean)||s.draft.hero&&s.draft.hero!==me.hero||s.selfSlot&&s.selfSlot!==me.slot):
        s.mode!=='standard'||!Number.isFinite(s.sec)||s.sec<0)throw Error('INVALID_MODE');

    if(task==='recommend'&&(!Array.isArray(me.items)||me.items.some(id=>!lib.items[id])))throw Error('UNKNOWN_INVENTORY');
    if(coach&&s.version!==lib.version)allowedIds=referenceItems(lib,s.version,me);
    if(!allowedIds&&s.version!==lib.version&&!(session.allowNewer===true&&Number.isSafeInteger(s.version)&&s.version>lib.version))throw Error('VERSION_MISMATCH')
  }
  const runId=randomUUID(),settings=store.settings;
  const feedback=coach&&session.feedback;
  if(feedback)allowedIds=(allowedIds??Object.values(lib.items).map(i=>i.id)).filter(id=>!feedback.skip.includes(id));
  const players=personal?s.players.map(({slot,hero,team,items,eventItems,levels,level,kills,deaths,assists,net,damage})=>
    ({slot,hero,team,items,eventItems,levels,level,kills,deaths,assists,net,damage})):[];
  const draft=personal&&s.draft?{cards:s.draft.cards,round:s.draft.round,dealId:String(s.draft.deal)}:null;
  const {style,execution,passive}=settings;
  const memory=personal&&settings.memory?{style,execution,passive,votes:profileFor(store).events.filter(e=>
    e.hero===me.hero&&e.mode===s.mode&&Date.now()-e.at<90*86400000).slice(-5)}:null;
  if(coach&&memory){
    const learned=session.personal?.recall(session,allowedIds);
    if(learned)memory.learned=learned
  }
  const standard=['recommend','skill'].includes(task);
  const strategy=standard?forHero(session.strategy,me.hero,x=>redact(secret?x.replaceAll(secret,'[已隐藏]'):x)):null;
  const last=session.lastPlan;
  const previous=standard&&last&&last.epoch===session.epoch&&last.slot===me.slot&&last.hero===me.hero&&
    last.version===s.version&&last.knowledgeId===lib.knowledgeId&&s.sec>=last.sec&&s.sec-last.sec<=300?
    {sec:last.sec,items:last.items,skill:last.skill}:null;
  if(coach&&previous&&last.topic&&!me.items.includes(previous.items[0]))previous.topic=last.topic;
  const input={strategy,previous,coach,allowedIds,question:redact(question).slice(0,320),task,knowledgeId:lib.knowledgeId,clientVersion:s?.version??null,
    noActive:personal&&(session.noActive||forbidsActive(question)||Object.values(strategy??{}).some(forbidsActive)),mode:personal?s.mode:null,
    gameSec:personal?s.sec:null,phase:personal?phase(s.sec):null,players,me:players.find(p=>p.slot===me?.slot),draft,memory,
    ap:personal?s.ap??null:null,covered:personal?s.covered:null,
    cases:personal?session.intel.cases.map(({id,title})=>({id,title,confirmed:session.intel.threats.some(t=>t.id===id)})):[]};
  if(feedback)input.feedback=feedback;
  if(standard)input.trends=trendContext(session.trends?.data,lib,input,session.focusEnemy);
  return structuredClone({...input,runId,source,sessionEpoch:session.epoch,stateRevision:session.revision,tick:personal?s.tick:null,
    receivedAt:personal?s.at:null,inputDigest:digest(input),expiresAt:Math.min(Date.now()+limits(task).ms,personal?session.limit():Infinity)})
}
export function checkText(text,refs){
  if(/(?:现在|马上|直接)(?:买|购买|购入)|可以立即买|现在(能买|可以买|买得起|可购买)|余额足够|立即购买|实付|稳赚|一定获胜|导致你阵亡|击杀了你|杀死了你/.test(text))return 'UNVERIFIED_CLAIM';
  for(const ref of refs){
    if(ref.field!=='item'||!ref.name||!text.includes(ref.name))continue;
    const sentence=text.split(/[。；]/).find(s=>s.includes(ref.name))??'';
    const price=sentence.match(/(\d+)\s*魂/);
    if(price&&+price[1]!==ref.cost)return 'WRONG_PRICE';
    if(sentence.includes(ref.name+'是'+(ref.active?'被动':'主动')))return 'WRONG_ACTIVE';
  }
  const facts=refs.map(r=>[r.excerpt,r.cost,r.clientVersion,r.samples,r.rate,r.pick].join(' ')).join(' ');
  const values=new Set(facts.match(/\d+(?:\.\d+)?/g));
  if((text.match(/\d+(?:\.\d+)?/g)??[]).some(n=>!values.has(n)))return 'UNVERIFIED_NUMBER';
  if(refs.some(r=>r.compatibleOnly)&&/\d+\s*(魂|秒|%)/.test(text))return 'VERSION_CONFLICT';
  return null
}
export function validatePlan(lib,ctx,d,evidence){
  if(ctx.coach){
    const {input,evidence:trusted}=liveFacts(lib,ctx);
    for(const [key,hit] of evidence??[])if(/^k\d+$/.test(key)&&hit.evidenceId===key&&hit.sourceRef)trusted.set(key,hit);
    if(!valid(input.count?duo:skillPlan,d))return 'INVALID_ARGS';
    const skill=d.kind==='skill'?d:d.skill;
    if(!oneSentence(d.reason))return 'ONE_SENTENCE';
    if(input.count&&(d.routes.length!==input.count||d.routes.some(r=>r.steps.length!==1)))return 'INVALID_RANKING';
    if(ctx.feedback&&input.count){
      const ids=d.routes.map(r=>r.steps[0]);
      if(ctx.feedback.skip.some(id=>ids.includes(id))||
         input.replacement.keep.some(k=>!ids.includes(trusted.get(k).itemId)))return 'KEEP_CANDIDATES'
    }
    if(input.skillSlots.length?!input.skillSlots.includes(skill?.slot):!!skill)return 'INVALID_SKILL';
    if(skill){
      if(skill.action!=='direction'||skill.reason!==d.reason)return 'INVALID_SKILL';
      const error=validatePlan(lib,{...ctx,coach:false,task:'skill'},skill,trusted);
      if(error)return error;
      if(!input.count)return checkAdvice(lib,ctx,skill)??null
    }
    evidence=trusted
  }else{
    const schema=registry(ctx.task).find(t=>t.name==='validate_plan');
    if(!schema||!valid(schema.parameters,{draftDecision:d}))return 'INVALID_ARGS'
  }
  if(d.kind==='build'&&(d.weights||d.routes.length>1||ctx.coach)){
    const w=d.weights;
    if(!w||w.length!==d.routes.length||w.some((v,i)=>i>0&&v>w[i-1])||w.reduce((a,b)=>a+b,0)!==100)return 'INVALID_WEIGHTS'
  }
  const {me}=ctx,rows=d.routes??[d],first=new Set();
  for(const row of rows){
    const refs=row.evidenceIds.map(k=>evidence.get(k));
    if(refs.some(x=>!x))return 'INVALID_EVIDENCE';
    const cites=key=>refs.some(x=>x.entityId===key);
    if(d.kind==='build'){
      if(first.has(row.steps[0]))return 'DUPLICATE_FIRST';
      first.add(row.steps[0]);
      const sim=simulate(lib,ctx,row.steps,row.imbueTarget);
      if(sim.error)return sim.error;
      if(row.steps.some(id=>!cites('item:'+id)))return 'MISSING_ITEM_EVIDENCE';
      if(ctx.cases.some(c=>c.confirmed)&&!cites('state:threat'))return 'MISSING_THREAT_EVIDENCE'
    }else if(d.kind==='skill'){
      const level=me.levels?.[d.slot],skill=lib.heroes[me.hero].skills[d.slot];
      if(!Number.isInteger(level)||level< -1||level>=3||d.targetLevel!==level+1||!cites('skill:'+skill.id))return 'INVALID_SKILL';
      if(d.action==='upgrade'&&(ctx.ap==null||level<0||ctx.ap<[1,2,5][level]||ctx.clientVersion!==lib.version||lib.source==='assets'||!lib.rawDigest))return 'UNKNOWN_POINTS'
    }else{
      if(!ctx.draft||ctx.draft.dealId!==d.dealId||ctx.draft.cards.length!==3||ctx.draft.cards[d.cardIndex]!==d.itemId||
        !cites('item:'+d.itemId))return 'INVALID_DEAL';
      if(ctx.noActive&&lib.items[d.itemId].active)return 'FORBIDDEN_ACTIVE'
    }
  }
  if(d.kind==='build'){
    const roleError=checkDevelopment(lib,ctx,d);if(roleError)return roleError
  }
  const issue=checkAdvice(lib,ctx,d);if(issue)return issue;
  if(d.kind==='build'){
    const counterError=checkCounter(lib,ctx,lib.items[d.routes[0].steps[0]],d.reason);
    if(counterError)return counterError
  }
  const text=[d.reason,d.objective,...d.limitations].join(' ');
  if(d.action!=='upgrade'&&/(立即|现在|马上)(强化|升级|加点)/.test(text))return 'UNKNOWN_POINTS';
  return checkText(text,[...rows,...d.skill?[d.skill]:[]].flatMap(row=>row.evidenceIds.map(k=>evidence.get(k))))
}
