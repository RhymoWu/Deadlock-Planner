import {reasonRepair,slotRepair,retryPlan} from './repair.mjs';
import {compactLookup} from './lookup-context.mjs';
import {battleView,fitAdvice} from './battle.mjs';
import {modelParameters,registry,liveSpec,liveLookups,valid,answer,decline} from './contracts.mjs';
import {limits,checkText} from './policy.mjs';
import {toolbox} from './tools.mjs';
import {systemPrompt,submitPrompt} from './prompts.mjs';
import {liveFacts} from './live.mjs';
import {createRetriever} from '../knowledge/retrieve.mjs';
const fail=code=>{throw Error(code)};
export function definitions(specs){
  return specs.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:modelParameters(t)}}))
}
export function prepareMessages(ctx,pack,cap,specs,live,localSubmit=false){
  const {question,task,noActive,clientVersion,knowledgeId,mode,gameSec}=ctx;
  const standard=['recommend','skill'].includes(task);
  const prompt=systemPrompt(task,!!live,localSubmit)+
    (live?.input.replacement?' 玩家已点踩，旧装备已排除。必须保留 replacement.keep 中的全部键，从剩余装备补入 add 件。对完整候选重新排序、逐对填写 comparisons 并说明新首选。':'')+
    (live?.input.preferences?.learned?' preferences.learned 中每行是装备键或技能槽、偏好分和置信度。分数为正表示偏好，为负表示少推。仅在战术收益相近时参考，不作事实或胜率证据。':'');
  const input={question,task,noActive,clientVersion,knowledgeId,mode,gameSec,...live?.input,
    ...(standard?{strategy:ctx.strategy,trends:ctx.trends,battle:live?.input.battle??battleView(pack.lib,ctx)}:{}),
    heroId:ctx.me?.hero,slot:ctx.me?.slot,confirmedThreat:ctx.cases.some(c=>c.confirmed),budget:cap};
  if(live){
    const overhead=Buffer.byteLength(JSON.stringify({tools:definitions(specs),messages:[{role:'system',content:prompt},{role:'user',content:''}]}));
    fitAdvice(input,(ctx.trends?36000:30000)-overhead-cap.output-400)
  }
  const initial=[{role:'system',content:prompt},{role:'user',content:JSON.stringify(input)}];
  return {initial,input}
}
export function ensureFresh(ctx,signal){
  if(signal?.aborted)fail('CANCELLED');
  if(Date.now()>=ctx.expiresAt)fail('TIMEOUT')
}
export function abstention(result){
  if(valid(decline,result))return {status:'abstained',reason:/(建议|优先|首选|推荐|买入|购买|升级)/.test(result.reason)?'缺少可靠证据，未给出建议':result.reason}
}
export function checkBatch(calls,specs,seen,remaining){
  if(calls.length>remaining)fail('BUDGET_EXHAUSTED');
  return calls.map(c=>{
    if(!/^[\w.:-]{1,128}$/.test(c?.id??'')||typeof c.id!=='string'||seen.has(c.id)||typeof c.function?.arguments!=='string'||
       c.function.arguments.length>5000||!/^[a-z_]{1,64}$/.test(c.function.name))fail('INVALID_CALL');
    seen.add(c.id);
    const spec=specs.find(t=>t.name===c.function.name);
    if(calls.length>1&&['submit','clarify','enqueue'].includes(spec?.effect))fail('INVALID_BATCH');
    return spec
  })
}
export function assistantMessage(calls){
  return {role:'assistant',content:null,tool_calls:calls.map(({id,function:f})=>({id,type:'function',function:{name:f.name,arguments:f.arguments}}))}
}
export async function executeTool(box,spec,call,round,repeat,emit){
  const tool=call.function.name,t=performance.now(),meta={tool,round,callId:call.id,toolVersion:1};
  const key=tool+call.function.arguments;
  repeat.set(key,(repeat.get(key)||0)+1);
  if(repeat.get(key)>2)fail('LOOP_DETECTED');
  emit('tool.started',{...meta,args:call.function.arguments});
  const result=await box.execute(spec,call,round);
  const code=result.error?.code??result.data?.violations?.[0];
  emit(code?'tool.failed':'tool.completed',{...meta,durationMs:Math.round(performance.now()-t),code,
    result:result.terminal?{status:result.terminal.status}:result});
  return {result,code}
}
// The warmed worker reuses immutable knowledge snapshots. Cache only the derived
// postings and vectors. Scores, hit objects and evidence keys belong to each run.
const searchIndexes=new WeakMap();
function autoSearch({lib,index}){
  const saved=searchIndexes.get(lib);
  if(saved&&saved.index===index&&saved.knowledgeId===lib.knowledgeId)return saved.retrieve;
  const retrieve=createRetriever(lib,index);
  searchIndexes.set(lib,{index,knowledgeId:lib.knowledgeId,retrieve});
  return retrieve
}

// Shared turn operations for the loop and the live graph. A run owns its tool
// environment, counters and conversation. Only the orchestration is different.
export function prepareRun({ctx,pack,gateway,updates,emit=()=>{},signal,localSubmit=false}){
  const cap=limits(ctx.task,ctx.coach),all=registry(ctx.task),seen=new Set(),errors=new Set(),repeat=new Map();
  const live=ctx.coach?liveFacts(pack.lib,ctx):null;
  if(live&&!live.input.count&&!live.input.skillSlots.length)return {terminal:{status:'abstained',reason:'没有可直接购买的候选或可用技能'}};
  // Avoid all index work unless a model actually requests a search. Hits can
  // contain arrays from the catalog, so detach them before tools add citations.
  let retrieve;
  const lazySearch=query=>structuredClone((retrieve??=autoSearch(pack))(query));
  const box=toolbox(pack,ctx,updates,emit,live,{},ctx.source==='auto'?lazySearch:undefined);
  let specs=live?[liveSpec(all.find(t=>t.name==='validate_plan'),live.input),...liveLookups(all)]:all;
  if(ctx.source==='auto'&&ctx.task==='draft'){
    specs=specs.filter(t=>t.effect!=='clarify'&&(!localSubmit||t.effect!=='submit'));
    // Automatic workers cannot query update status. Keep the normal manual
    // schema intact, including when a fallback and an interactive task overlap.
    const search=specs.find(t=>t.name==='search_item_knowledge');
    search.parameters=structuredClone(search.parameters);
    const scope=search.parameters.properties.scope;
    scope.enum=scope.enum.filter(value=>value!=='patch')
  }
  const {initial,input}=prepareMessages(ctx,pack,cap,specs,live,localSubmit),{task}=ctx;
  let messages=initial.slice(),fullHistory,lookupMessages,proof;
  const fresh=()=>ensureFresh(ctx,signal);
  let count=0,lookups=0,repairs=0,formatRetry=false;
  const pending=[];
  const summary=live?{position:input.position,coreReady:input.coreReady,hero:input.hero[0],items:input.items.length,skills:input.skills.length,phaseRows:input.stats.length,
    cases:input.battle.historicalCases.length,popular:input.trends?.popular.length??0,
    focus:input.focus,opponents:(input.trends?.against??[]).map(({hero,slot,basis,observations})=>({hero,slot,basis,rows:observations.length}))}:null;
  async function model(round){
    if(round>cap.rounds)fail('BUDGET_EXHAUSTED');
    fresh();
    const msg=await gateway({messages,tools:definitions(specs),round,localSubmit});fresh();
    if(round===1&&summary)emit('knowledge.delivered',{round,...summary});
    for(const result of pending.splice(0))emit('knowledge.returned',{round,...result});
    const calls=msg?.tool_calls??[];
    if(!Array.isArray(calls))fail('INVALID_RESPONSE');
    if(!calls.length){
      let result;try{result=JSON.parse(msg?.content)}catch{if(!live)fail('INVALID_RESPONSE')}
      const skipped=abstention(result);if(skipped)return {terminal:skipped};
      if(live&&!formatRetry&&round<cap.rounds){
        formatRetry=true;
        emit('tool.retry',{round,code:'MISSING_TOOL_CALL'});
        messages.push({role:'user',content:'上次未收到工具调用。只调用 '+specs[0].name+'，按当前字段定义传参，不要输出普通文本。'});
        return {queue:null}
      }
      if(!['qa','update'].includes(task)||!valid(answer,result)||/建议(你|购买|出)|首选|优先买|下一件买|推荐(你|购买|出)|立即升级/.test(result.text))fail('INVALID_RESPONSE');
      const refs=result.evidenceIds.map(k=>box.evidence.get(k));
      if(refs.some(x=>!x)||task==='update'&&!refs.some(x=>x.entityId==='update:status'))fail('INVALID_EVIDENCE');
      const error=checkText(result.text,refs);if(error)fail(error);
      return {terminal:{status:'answered',text:result.text,evidence:refs}}
    }

    const batch=checkBatch(calls,specs,seen,cap.tools-count);
    count+=calls.length;
    if(localSubmit&&!live&&calls.length>1&&batch.some(t=>t?.name==='validate_plan'))fail('INVALID_BATCH');
    const parallel=live&&calls.length>1;
    if(parallel&&batch.some(t=>!t||!['read','compute'].includes(t.effect)))fail('INVALID_BATCH');
    if(parallel)emit('batch.split',{count:calls.length,round});
    if(parallel&&batch.every(t=>t.effect==='compute')&&++repairs>3)fail('INVALID_BATCH');
    messages.push(assistantMessage(calls));
    return {queue:{batch,calls,parallel}}
  }

  async function perform(round,{batch,calls,parallel}){
    for(const [i,call] of calls.entries()){
      fresh();
      const tool=call.function.name;
      if(parallel&&(batch[i].effect!=='read'||lookups>=2)){
        const error={code:'SEPARATE_PLAN',message:'只读查询已分开处理，等待结果后仅调用一次 validate_plan。'};
        emit('tool.deferred',{tool,round,callId:call.id,toolVersion:1,code:error.code});
        messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify({ok:false,error})});
        continue
      }
      const {result,code}=await executeTool(box,batch[i],call,round,repeat,emit);
      fresh();
      if(code){
        if(code==='NOT_ALLOWED'||(!live&&errors.has(code))||(live&&++repairs>3))fail(code);
        errors.add(code)
      }
      if(result.terminal)return {terminal:result.terminal};
      if(live&&batch[i]?.effect==='read'){
        if(++lookups>=2)specs=specs.slice(0,1);
        if(result.ok)pending.push({tool,callId:call.id,keys:result.evidenceIds})
      }
      if(localSubmit&&tool==='validate_plan'&&result.ok&&result.data?.valid===true){
        const {validationRef,digest}=result.data;
        proof={validationRef,digest};
        return {ready:true}
      }
      if(live&&result.data?.valid){
        specs=all.filter(t=>t.name==='submit_recommendation');
        const {validationRef,digest}=result.data;
        messages=[{role:'system',content:submitPrompt},{role:'user',content:JSON.stringify({validationRef,digest})}];
        continue
      }
      if(live&&code&&batch[i]?.effect==='compute'){
        // Live computation in a multi-call batch was deferred above.
        return {retry:{spec:batch[i],call,code,result}}
      }
      messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)})
    }
    if(localSubmit&&live&&batch.some(t=>t?.effect==='read')){
      messages=compactLookup(input,messages,live);
      lookupMessages=messages.slice()
    }
    return {}
  }

  // No model turn, tool RPC, or provider charge. The proof stays inside this
  // run. The main process independently verifies the result before publication.
  function submit(round){
    fresh();
    if(!localSubmit||!proof)fail('INVALID_VALIDATION');
    const terminal=box.submitLocal(proof,round);
    proof=null;
    emit('plan.submitted',{round});
    fresh();
    return terminal
  }

  function repair(round,{spec,call,code,result}){
    if(localSubmit&&spec.locked&&code==='INVALID_ARGS'){
      // Never reopen the plan merely because a patch tried to edit a locked field.
      const field=spec.parameters.required[0];
      messages=[...messages.slice(0,2),{role:'user',content:'参数无效。只传 '+field+'，不要重交其他字段。'}];
      emit('tool.retry',{round,code,callId:call.id});
      return
    }
    const fix=reasonRepair(spec,call,code,live,pack.lib,localSubmit)||
      (localSubmit&&slotRepair(spec,call,code,live));
    if(fix){
      if(!localSubmit&&!spec.locked)fullHistory=[...messages,{role:'tool',tool_call_id:call.id,content:JSON.stringify(result)}];
      specs=[fix.repair];messages=fix.messages;
      emit(fix.field?'slot.repair':'reason.rewrite',{round,code,callId:call.id,...(fix.field?{field:fix.field}:{})});
      return
    }
    specs=[spec.original??spec];
    if(localSubmit){
      // Discard stale failed attempts, keeping the latest proposal, all legal
      // choices and the complete paired tool messages for any lookup citations.
      const base=lookupMessages??compactLookup(input,initial,live);
      messages=retryPlan(base,spec,call,code,result,live);
      if(spec.locked)emit('plan.reopened',{round,code});
      return
    }
    const choices=input.skills.filter(r=>input.skillSlots.includes(r[0])).map(r=>r[0]+'='+r[1]);
    const imbue=input.skills.filter(r=>r[2]!=null&&r[2]>=0).map(r=>r[0]+'='+r[1]);
    result.retry={instruction:'只调用一次 validate_plan，重交完整方案。加点和灌注是不同参数，满级可以灌注但不能加点。按下列槽位填写，用口语说清首选怎么用，不用重复加点。',skillSlot:choices,imbueSlot:imbue};
    if(spec.locked){
      messages=[...(fullHistory??initial),{role:'user',content:JSON.stringify({code,...result.retry})}];
      emit('plan.reopened',{round,code});
      return
    }
    messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)})
  }
  return {rounds:cap.rounds,model,perform,repair,submit}
}

export async function run(options){
  const job=prepareRun(options);
  if(job.terminal)return job.terminal;
  for(let round=1;round<=job.rounds;round++){
    const next=await job.model(round);
    if(next.terminal)return next.terminal;
    if(!next.queue)continue;
    const result=await job.perform(round,next.queue);
    if(result.terminal)return result.terminal;
    if(result.retry)job.repair(round,result.retry)
  }
  fail('BUDGET_EXHAUSTED')
}
