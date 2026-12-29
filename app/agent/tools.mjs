import {expandComparisons} from './preference.mjs';
import {normalizeCall,correction} from './repair.mjs';
import {itemRows} from '../knowledge/trends.mjs';
import {liveDecision} from './live.mjs';
import {randomUUID} from 'node:crypto';
import {createRetriever,digest} from '../knowledge/retrieve.mjs';
import {investment} from '../rules/purchase.mjs';
import {paths,simulate} from '../rules/paths.mjs';
import {citedEvidenceDigest,validatePlan} from './policy.mjs';
import {valid} from './contracts.mjs';
const fail=code=>{throw Error(code)};
export function toolbox(pack,ctx,updates,emit,live,saved={},retrieve=createRetriever(pack.lib,pack.index),native=null){
  const {lib}=pack,{me}=ctx;
  const evidence=live?.evidence??new Map(saved.evidence),plans=new Map(saved.plans),routes=new Map(saved.routes);
  let {selfRef,patches=[],lookupId=0,pathSerial=0}=saved;
  // Persist only per-run records. The catalog and search index stay outside checkpoints.
  const snapshot=()=>({selfRef,patches,lookupId,pathSerial,evidence:[...evidence],plans:[...plans],routes:[...routes]});
  // Only a validated plan from this toolbox can be consumed. The automatic
  // graph owns its local transition. A model still needs a later turn.
  function takePlan({validationRef,digest:hash},round,local){
    const p=plans.get(validationRef);
    if(!p||(local?p.round!==round:p.round>=round)||p.hash!==hash||
       digest([ctx.runId,ctx.inputDigest,ctx.stateRevision,ctx.knowledgeId,p.draft])!==hash)
      fail('INVALID_VALIDATION');
    plans.delete(validationRef);
    return {status:'validated',decision:p.draft,validationRef,digest:hash,evidence:[...evidence.values()]}
  }
  function submitLocal(proof,round){
    if(ctx.source!=='auto'||!(ctx.coach||ctx.task==='draft')||!proof)fail('INVALID_VALIDATION');
    return takePlan(proof,round,true)
  }
  function path(row){
    if(row.error)return row;
    const pathRef='p'+(++pathSerial);
    routes.set(pathRef,row);return {...row,pathRef}
  }
  function fact(entityId,excerpt,extra={}){
    return {entityId,evidenceId:entityId+'/'+digest([ctx.runId,excerpt]).slice(0,10),source:'observation',
      field:entityId,clientVersion:ctx.clientVersion,applicability:'本任务',excerpt,...extra}
  }
  async function run(name,a,round){
    if(a.buildRef&&a.buildRef!==selfRef)fail('INVALID_BUILD_REF');
    switch(name){
      case 'get_match_state':{
        if(native)return native(name,a);
        const has=x=>!a.include?.length||a.include.includes(x);
        return {stateRef:'r'+ctx.stateRevision,mode:ctx.mode,phase:ctx.phase,gameSec:ctx.gameSec,tick:ctx.tick,
          receivedAgeMs:ctx.receivedAt?Date.now()-ctx.receivedAt:null,draft:ctx.draft,
          roster:has('roster')?ctx.players.map(({slot,hero,team,kills,deaths,net})=>({slot,hero,team,kills,deaths,net})):undefined,
          missing:['cash',...ctx.ap==null?['skillPoints']:[]]}
      }
      case 'get_player_build':{
        if(native){const b=await native(name,a);if(b.buildRef)selfRef=b.buildRef;return b}
        const p=a.slot==='self'?me:ctx.players.find(p=>String(p.slot)===a.slot);
        if(!p)fail('UNKNOWN_SLOT');
        if(p.slot===me.slot)selfRef??='b'+ctx.stateRevision;
        const known=Array.isArray(p.items)&&p.items.every(id=>lib.items[id]);
        return {buildRef:p.slot===me.slot?selfRef:null,heroId:p.hero,itemIds:p.items,eventItems:p.eventItems,
          levels:a.includeSkills?p.levels:undefined,skillPoints:p.slot===me.slot?ctx.ap:null,
          categoryTotals:known?investment(lib,p.items):null,activeSlots:known?p.items.filter(id=>lib.items[id].active).length:null,cashVerified:false}
      }
      case 'analyze_threats':{
        if(native){
          const data=await native(name,a);
          return {...data,hits:[fact('state:threat','已确认交火 '+data.cases.filter(c=>c.confirmed).map(c=>c.title).join('、')+'。击杀数不能证实伤害来源。')]}
        }
        const enemies=ctx.players.filter(p=>p.team&&me.team&&p.team!==me.team&&(!a.enemySlots.length||a.enemySlots.includes(p.slot)));
        if(a.enemySlots.some(k=>!enemies.some(e=>e.slot===k)))fail('UNKNOWN_SLOT');
        return {enemies:enemies.map(({slot,hero,kills,items,damage})=>({slot,hero,kills,items,damage})),
          cases:ctx.cases,covered:ctx.covered,hits:[fact('state:threat','已确认交火 '+ctx.cases.filter(c=>c.confirmed).map(c=>c.title).join('、')+'。击杀数不能证实伤害来源。')]}
      }
      case 'search_item_knowledge':{
        if(a.scope==='patch'){
          if(!patches.length)patches=(await updates('status')).patches??[];
          const q=a.query.trim().toLowerCase();
          const matches=patches.filter(p=>(p.title+' '+p.body).toLowerCase().includes(q));
          return {missing:matches.length?[]:['NO_MATCHING_PATCH'],hits:matches.slice(0,a.topK).map(n=>{
            const offset=Math.max(0,n.body.toLowerCase().indexOf(q)-100);
            return fact('patch:'+n.hash.slice(0,12),n.title+' '+n.body.slice(offset,offset+420),
              {source:n.source,date:n.date,clientVersion:null,applicability:'版本未映射'})
          })}
        }
        return retrieve({...a,version:ctx.clientVersion,noActive:ctx.noActive&&a.scope==='all'})
      }
      case 'get_item_statistics':{
        if(a.view){
          if(ctx.mode==='draft'||a.phase!=null||a.round!=null)fail('INVALID_ARGS');
          const enemy=a.view==='against',data=pack.market;
          const rows=native?await native('market',a):itemRows(data,lib,a.heroId,enemy).filter(r=>a.itemIds?a.itemIds.includes(r.id):r.n>=200);
          if(!rows.length)fail('NO_STATISTICS');
          rows.sort((a,b)=>enemy?(b.delta??-101)-(a.delta??-101):b.n-a.n);
          return {window:[data.start,data.end],warning:'标准模式历史购买者胜率。胜率差为相对同件装备的百分点差，不能证明因果。',
            hits:rows.slice(0,8).map(r=>fact('stats:'+a.view+':'+a.heroId+':'+r.id,
              (enemy?'对阵':'使用')+lib.heroes[a.heroId].name+'，'+lib.items[r.id].name+' 平均购买 '+r.sec+'秒，胜率 '+r.rate+'%，样本 '+r.n+
              (enemy&&r.delta!=null?'，相对总体 '+r.delta+' 个百分点':''),
              {source:'Deadlock API /analytics/item-stats',itemId:r.id,clientVersion:null,rate:r.rate,samples:r.n,lowSample:r.n<200}))}
        }
        if(!a.itemIds)fail('INVALID_ARGS');
        if((a.round==null)===(a.phase==null)||ctx.mode==='draft'&&a.phase!=null||ctx.mode==='standard'&&a.round!=null)fail('INVALID_ARGS');
        const h=lib.heroes[a.heroId],table=a.phase!=null?h?.phases[a.phase]:h?.draft[a.round-1];
        if(!table)fail('NO_STATISTICS');
        return {window:lib.window??null,warning:'跨版本观察，不能推断购买收益。分母未记录时不可反推。',
          hits:a.itemIds.filter(id=>table[id]).map(id=>{
            const {samples,pick,rate,denominator=null}=table[id];
            return fact('stats:'+a.heroId+':'+id,lib.items[id].name+' 购买占比 '+pick+'% 调整胜率 '+rate+'%',
              {source:'analytics',clientVersion:lib.version,samples,pick,rate,denominator,lowSample:samples<100})
          })}
      }
      case 'simulate_purchase':return path(native?await native('simulate',a):simulate(lib,ctx,a.itemIds,a.imbueTarget));
      case 'search_build_paths':{
        const result=native?await native('paths',a):paths(lib,ctx,a);return {...result,rows:result.rows.map(path)}
      }
      case 'compare_builds':return {rows:a.pathRefs.map(k=>routes.get(k)??fail('INVALID_PATH_REF')),unknown:['DPS','实际支付','胜率收益']};
      case 'retrieve_player_memory':return native?native('memory',a):ctx.memory?Object.fromEntries(a.keys.map(k=>[k,k==='votes'?ctx.memory.votes.slice(-a.limit):ctx.memory[k]])):{disabled:true};
      case 'validate_plan':{
        const checked=native?await native('validate',{args:a,evidence:Object.fromEntries(evidence),count:live?.input.count,slots:live?.input.skillSlots}):null;
        const draft=checked?.draft??(live?liveDecision(lib,ctx,live,a):a.draftDecision);
        const violation=checked?.issue??validatePlan(lib,ctx,draft,evidence);
        if(violation)return {valid:false,violations:[violation]};
        const validationRef=randomUUID(),hash=digest([ctx.runId,ctx.inputDigest,ctx.stateRevision,ctx.knowledgeId,draft]);
        plans.set(validationRef,{hash,round,draft:structuredClone(draft)});
        if(live){
          const refs=[...(draft.routes??[draft]),...draft.skill?[draft.skill]:[]].flatMap(r=>r.evidenceIds);
          for(const key of evidence.keys())if(!refs.includes(key))evidence.delete(key);
          emit('live.evidence',{hits:[...evidence.values()]})
        }
        emit('plan.validated',{validationRef,digest:hash,evidenceDigest:citedEvidenceDigest(draft,evidence)});
        return {valid:true,validationRef,digest:hash,expiresAt:ctx.expiresAt}
      }
      case 'submit_recommendation':return {terminal:takePlan(a,round,false)};
      case 'request_clarification':return {terminal:{status:'waiting_user',questionId:randomUUID(),...a}};
      case 'check_deadlock_updates':{
        const {patches:list=[],...info}=await updates(a.action);patches=list;
        return {info,hits:[fact('update:status',JSON.stringify(info),{source:'registry'})]}
      }
    }
    fail('UNKNOWN_TOOL')
  }
  async function execute(spec,call,round){
    const base={tool:call.function.name,callId:call.id,knowledgeId:ctx.knowledgeId,stateRevision:ctx.stateRevision};
    let timer,args,comparisons=spec?.comparisons;
    try{
      if(!spec)fail('NOT_ALLOWED');
      args=JSON.parse(call.function.arguments);
      if(spec.name==='validate_plan'&&ctx.task==='recommend'&&!spec.locked){
        const converted=native&&(args?.draftDecision??args)?.comparisons!==undefined?await native("normalize",{data:args}):expandComparisons(args);
        if(converted!==args){
          comparisons=(args.draftDecision??args).comparisons;
          args=converted
        }
      }
      if(live){
        const normalized=normalizeCall(spec.name,args,live);
        if(JSON.stringify(normalized)!==JSON.stringify(args))emit('tool.normalized',{tool:spec.name,callId:call.id});
        args=normalized;
        if(spec.name==='validate_plan'&&typeof args?.reason==='string'&&args.reason.length>36)fail('ONE_SENTENCE')
      }
      if(!valid(spec.parameters,args))fail('INVALID_ARGS');
      if(spec.locked){
        // Only the narrow, closed patch schema above can supply these fields.
        args={...spec.locked,...args};
        if(!valid(spec.original.parameters,args))fail('INVALID_ARGS')
      }
      if(live&&spec.name==='get_item_statistics'&&args.itemKeys){
        args.itemIds=args.itemKeys.map(k=>live.evidence.get(k).itemId)
      }
      const data=await Promise.race([run(spec.name,args,round),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('TOOL_TIMEOUT')),spec.timeoutMs)
      })]);
      if(live&&data.violations?.length)data.correction=correction(data.violations[0],args,live);
      if(!valid(spec.outputSchema,data))fail('INVALID_TOOL_RESULT');
      if(data.valid&&comparisons?.length)emit('recommendation.compared',{callId:call.id,comparisons,weights:(args.draftDecision??args).weights});
      if(data.terminal)return {...base,ok:true,...data};
      if(live&&data.hits)for(const hit of data.hits){
        hit.sourceRef=hit.evidenceId;
        hit.evidenceId='k'+(++lookupId)
      }
      let truncated=false;
      while(Buffer.byteLength(JSON.stringify(data))>spec.maxBytes){
        if(!data.hits?.length)fail('RESULT_TOO_LARGE');
        data.hits.pop();truncated=true
      }
      for(const hit of data.hits??[])evidence.set(hit.evidenceId,hit);
      return {...base,ok:true,data,evidenceIds:data.hits?.map(e=>e.evidenceId)??[],truncated}
    }catch(e){
      const code=/^[A-Z_]+$/.test(e.message)?e.message:'INVALID_ARGS';
      let message=code;
      if(live&&spec){
        message=correction(code,args,live);
        if(code==='INVALID_ARGS'&&args&&typeof args==='object'){
          const {properties,required}=spec.parameters;
          const wrong=[...required.filter(k=>!Object.hasOwn(args,k)),...Object.keys(args).filter(k=>!Object.hasOwn(properties,k)||!valid(properties[k],args[k]))];
          message+=' 需修正字段 '+wrong.slice(0,8).map(k=>Object.hasOwn(properties,k)?(k==='weights'?'comparisons':k):'额外字段').join('、')
        }
      }
      if(code==='INVALID_COMPARISONS')message=correction(code);
      return {...base,ok:false,error:{code,retryable:code!=='NOT_ALLOWED',message}}
    }finally{clearTimeout(timer)}
  }
  return {execute,evidence,snapshot,submitLocal}
}
