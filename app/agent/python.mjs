import {launch} from './launch.mjs';
import {createInterface} from 'node:readline';
import {registry,liveSpec,liveLookups,valid,answer} from './contracts.mjs';
import {limits,checkText} from './policy.mjs';
import {toolbox} from './tools.mjs';
import {definitions,prepareMessages,executeTool,abstention,ensureFresh} from './runtime.mjs';
import {reasonRepair,slotRepair,retryPlan} from './repair.mjs';
import {compactLookup} from './lookup-context.mjs';
import {liveFacts} from './live.mjs';
import {digest} from '../knowledge/retrieve.mjs';
import {applyClarification,waitForAnswer} from './clarification.mjs';

const fail=c=>{throw Error(c)};
export class Backend {
  constructor(seed){
    this.seed=seed;
    this.ready=new Promise(resolve=>this.boot=resolve);
    const p=this.child=launch();
    const dead=()=>{
      if(this.closed)return;
      clearTimeout(this.timer);this.closed=true;this.boot(false);
      this.nested?.reject(Error('BACKEND_EXIT'));
      this.job?.reject(Error('BACKEND_EXIT'));
      this.nested=this.job=null;
      this.onExit?.()
    };
    p.on('error',dead);p.on('exit',dead);p.stdin.on('error',dead);
    this.reader=createInterface({input:p.stdout,crlfDelay:Infinity});
    this.reader.on('line',line=>{
      try{this.message(JSON.parse(line))}catch{p.kill();dead()}
    });
    this.timer=setTimeout(()=>{p.kill();dead()},12000);
    this.timer.unref();
  }
  close(){clearTimeout(this.timer);this.child.kill()}
  send(data){
    if(this.closed)fail('BACKEND_EXIT');
    this.child.stdin.write(JSON.stringify(data)+'\n')
  }
  message(row){
    if(row.ready){clearTimeout(this.timer);this.boot(true);return}
    const job=this.job;
    if(!job||job.runId!==row.runId)fail('STALE_STATE');
    if(row.native||row.done){
      const ref=row.native?this.nested:job;
      if(row.native)this.nested=null;else this.job=null;
      if(row.error)ref.reject(Error(row.error));else ref.resolve(row.data);
      return
    }
    const reply=data=>{if(this.job===job&&!this.closed)this.send({runId:job.runId,...data})};
    Promise.resolve().then(()=>job.handle(row.op,row.data)).then(data=>reply({data}),e=>
      reply({error:/^[A-Z_0-9]+$/.test(e.message)?e.message:'BACKEND_ERROR'})).catch(()=>this.close())
  }
  native(name,data){
    if(this.nested||!this.job)fail('RPC_BUSY');
    return new Promise((resolve,reject)=>{
      this.nested={resolve,reject};this.send({runId:this.job.runId,native:name,data})
    })
  }
  async run({pack,provider,ctx,updates,gateway,emit=()=>{},clarify,signal}){
    if(!await this.ready||this.closed)fail('BACKEND_EXIT');
    ensureFresh(ctx,signal);
    if(ctx.knowledgeId!==pack.lib.knowledgeId)fail('STALE_STATE');
    if(ctx.coach&&ctx.source!=='auto')fail('INVALID_TASK');
    if(ctx.source==='auto'&&!(ctx.task==='draft'&&ctx.mode==='draft'&&!ctx.coach||ctx.task==='recommend'&&ctx.mode==='standard'&&ctx.coach))fail('INVALID_TASK');
    if(this.job)fail('RPC_BUSY');
    const local=ctx.source==='auto',cap=limits(ctx.task,ctx.coach),all=registry(ctx.task);
    const live=ctx.coach?liveFacts(pack.lib,ctx):null;
    if(live&&!live.input.count&&!live.input.skillSlots.length)return {status:'abstained',reason:'没有可直接购买的候选或可用技能'};
    let specs=live?[liveSpec(all.find(t=>t.name==='validate_plan'),live.input),...liveLookups(all)]:all;
    if(local&&ctx.task==='draft'){
      specs=specs.filter(t=>!['clarify','submit'].includes(t.effect));
      const search=specs.find(t=>t.name==='search_item_knowledge');
      search.parameters=structuredClone(search.parameters);
      const scope=search.parameters.properties.scope;
      scope.enum=scope.enum.filter(v=>v!=='patch')
    }
    const {initial,input}=prepareMessages(ctx,pack,cap,specs,live,local);
    const native=(name,data)=>this.native(name,data);
    const makeBox=saved=>toolbox(pack,ctx,updates,emit,live,saved,q=>native('search',q),native);
    let box=makeBox({});
    const pending=[],repeat=new Map();
    let snapshot=ctx.task==='recommend'&&!local?digest(ctx):null;
    function checkPausedContext(){
      ensureFresh(ctx,signal);
      if(pack.lib.knowledgeId!==ctx.knowledgeId||snapshot!==digest(ctx))fail('STALE_STATE')
    }
    const handle=async(op,data)=>{
      ensureFresh(ctx,signal);
      switch(op){
        case 'event':return emit(data.event,data.detail);
        case 'model':{
          const msg=await gateway(data);
          if(data.round===1&&live)emit('knowledge.delivered',{round:1,position:input.position,coreReady:input.coreReady,hero:input.hero[0],
            items:input.items.length,skills:input.skills.length,phaseRows:input.stats.length,cases:input.battle.historicalCases.length,
            popular:input.trends?.popular.length??0,focus:input.focus,opponents:(input.trends?.against??[]).map(({hero,slot,basis,observations})=>({hero,slot,basis,rows:observations.length}))});
          for(const row of pending.splice(0))emit('knowledge.returned',{round:data.round,...row});
          return msg
        }
        case 'execute':{
          const {call,round}=data,name=call.function.name,spec=specs.find(t=>t.name===name);
          const result=await executeTool(box,spec,call,round,repeat,emit);
          if(live&&spec?.effect==='read'&&result.result.ok)pending.push({tool:name,callId:call.id,keys:result.result.evidenceIds});
          return result
        }
        case 'compact':return compactLookup(input,data,live);
        case 'repair':{
          const {round,call,code,result,base,head}=data;
          const spec=specs.find(t=>t.name==='validate_plan');
          let messages;
          if(spec.locked&&code==='INVALID_ARGS'){
            const field=spec.parameters.required[0];
            messages=[...head,{role:'user',content:'参数无效。只传 '+field+'，不要重交其他字段。'}];
            emit('tool.retry',{round,code,callId:call.id})
          }else{
            const fix=reasonRepair(spec,call,code,live,pack.lib,true)||slotRepair(spec,call,code,live);
            if(fix){
              specs=[fix.repair];messages=fix.messages;
              emit(fix.field?'slot.repair':'reason.rewrite',{round,code,callId:call.id,...(fix.field?{field:fix.field}:{})})
            }else{
              specs=[spec.original??spec];messages=retryPlan(base??compactLookup(input,initial,live),spec,call,code,result,live);
              if(spec.locked)emit('plan.reopened',{round,code})
            }
          }
          return {tools:definitions(specs),messages}
        }
        case 'pause':{
          checkPausedContext();
          if(!clarify)return null;
          const index=await waitForAnswer(clarify,data,signal);
          checkPausedContext();
          return index
        }
        case 'apply':{
          checkPausedContext();
          applyClarification(ctx,data.pending,data.index);
          snapshot=digest(ctx);
          box=makeBox({...box.snapshot(),plans:[],routes:[]});
          return {question:ctx.question,noActive:ctx.noActive,inputDigest:ctx.inputDigest}
        }
        case 'submit':{
          const terminal=box.submitLocal(data.proof,data.round);
          emit('plan.submitted',{round:data.round});
          return terminal
        }
        case 'finishText':{
          if(data?.kind==='abstain')return abstention(data);
          if(!['qa','update'].includes(ctx.task)||!valid(answer,data)||/建议(你|购买|出)|首选|优先买|下一件买|推荐(你|购买|出)|立即升级/.test(data.text))fail('INVALID_RESPONSE');
          const refs=data.evidenceIds.map(k=>box.evidence.get(k));
          if(refs.some(x=>!x)||ctx.task==='update'&&!refs.some(x=>x.entityId==='update:status'))fail('INVALID_EVIDENCE');
          const code=checkText(data.text,refs);if(code)fail(code);
          return {status:'answered',text:data.text,evidence:refs}
        }
        default:fail('INVALID_TOOL')
      }
    };
    emit('backend.started',{runtime:'python',version:'3.0-alpha.1'});
    const payload={provider,runId:ctx.runId,task:ctx.task,ctx,messages:initial,tools:definitions(specs),cap,local,live:!!live,
      effects:Object.fromEntries(specs.map(t=>[t.name,t.effect]))};
    // A regenerated index can share a knowledge ID. Only reuse the exact snapshot.
    const changed=pack.lib!==this.lib||pack.index!==this.index;
    if(changed){
      if(pack.lib===this.seed?.lib&&pack.index===this.seed.index)payload.useSeed=true;
      else payload.pack={lib:pack.lib,index:pack.index}
    }
    if(changed||pack.market!==this.market)payload.market=pack.market??null;
    return new Promise((resolve,reject)=>{
      this.job={runId:ctx.runId,handle,resolve,reject};
      try{this.send(payload)}catch(e){this.job=null;reject(e)}
    }).then(result=>{
      this.lib=pack.lib;this.index=pack.index;this.market=pack.market;
      return result
    },error=>{
      // A failed request might have switched the backend before failing.
      this.lib=this.index=this.market=undefined;
      throw error
    })
  }
}
