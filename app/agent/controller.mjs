import {fileURLToPath} from 'node:url';
import {context,forbidsActive,redact} from './policy.mjs';
import {currentTask,commitValidated} from './commit.mjs';
import {applyClarification} from './clarification.mjs';
import {gateway,providers} from './gateway.mjs';
import {AutoWorker} from './auto-worker.mjs';
import {digest} from '../knowledge/retrieve.mjs';
const statuses={DISABLED:'未启用 AI 建议',STALE_STATE:'局面已变，旧建议已撤销',VERSION_MISMATCH:'版本不匹配 · 请检查托盘新版兼容',
  UNKNOWN_HERO:'英雄资料待同步，仍在采集',NO_STATE:'请先核对本人和对局状态',INVALID_MODE:'请核对模式、时钟或完整牌面',UNKNOWN_INVENTORY:'背包不完整或有未知装备',
  BUDGET_EXHAUSTED:'预算不足 · 请查看设置',CANCELLED:'已取消',TIMEOUT:'AI 响应超时',STORAGE:'账本或追踪写入失败',
  HTTP_429:'模型请求限流',HTTP_401:'请核对模型密钥',NETWORK:'模型连接失败',INVALID_EVIDENCE:'引用未通过验证'};
const label=code=>statuses[code]??'AI 暂不可用 · '+(/^[A-Z_0-9]+$/.test(code)?code:'FAILED');
export class Controller {
  constructor(options){
    Object.assign(this,options);this.state={};
    this.autoWorker=new AutoWorker(()=>this.spawnWorker(),12000)
  }
  spawnWorker(){
    return this.fork(fileURLToPath(new URL('./worker.mjs',import.meta.url)),[],{
      env:{SystemRoot:process.env.SystemRoot??'C:\\Windows',TEMP:process.env.TEMP??''}
    })
  }
  warmAuto(){
    const s=this.session,settings=s.store.settings;
    if(s.source==='live'&&settings.auto&&settings.agentConsent&&settings.autoEngine!=='legacy'&&this.key())
      return this.autoWorker.warm(settings.autoEngine==='v2')
  }
  budgetId(task){
    return this.session.me&&!['qa','update'].includes(task)?digest(['match',this.session.id]):'qa-'+new Date().toISOString().slice(0,10)
  }
  reset(){
    this.active?.finish('STALE_STATE');this.state={};this.pending=null
  }
  expirePending(){
    const p=this.pending;
    if(p&&Date.now()>=p.expiresAt)this.clarify({runId:p.runId,questionId:p.questionId,index:-1})
  }
  clarify(answer){
    const p=this.pending;
    if(!p||answer?.runId!==p.runId||answer.questionId!==p.questionId)return false;
    const {index}=answer;
    if(!Number.isInteger(index)||index< -1||index>=p.choices.length)return false;
    this.pending=null;
    const expired=Date.now()>=p.expiresAt;
    if(expired||index===-1||p.revision!==this.session.revision){
      if(this.active)this.active.finish(expired?'TIMEOUT':index===-1?'CANCELLED':'STALE_STATE');
      else this.state={message:'已结束澄清，未确认任何信息'};
      return true
    }
    if(p.engine==='graph')return this.active?.resume(p,index)??false;
    const answerCtx={runId:p.runId,question:p.question,noActive:this.session.noActive};
    applyClarification(answerCtx,{...p,question:p.prompt},index);
    if(answerCtx.noActive)this.session.noActive=true;
    return this.start(p.task,answerCtx.question,'clarification',p.runId)
  }
  start(task,q,source='user',parent=null){
    const {session:s,audit}=this,settings=s.store.settings;
    if(source==='auto'&&(this.active||this.pending))return false;
    this.active?.finish('CANCELLED',{preempted:true});this.pending=null;
    const personal=['recommend','skill','draft'].includes(task);
    const question=redact(this.key()?q.replaceAll(this.key(),'[已隐藏]'):q).slice(0,260);
    if(personal)s.manualAdvice=source!=='auto';
    if(personal&&source!=='auto'){
      const previousRestriction=s.noActive;
      s.noActive=forbidsActive(question)||s.noActive&&(source==='clarification'||!/允许主动|可以主动|解除限制/.test(question));
      if(s.noActive!==previousRestriction||task!=='skill')s.revoke();
      if(task!=='skill')s.goal=question
    }
    if(personal)delete s.decisions[task==='recommend'?'build':task];
    let ctx;
    try{
      if(!settings.agentConsent||!this.key())throw Error('DISABLED');
      ctx=context(s,task,question,source,this.key())
    }catch(e){this.state={task,source,code:e.message,message:label(e.message)};return false}
    const autoGraph=source==='auto'&&(ctx.coach||task==='draft')&&settings.autoEngine!=='legacy';
    let engine=autoGraph||task==='recommend'&&source==='user'&&settings.engine!=='legacy'?'graph':'legacy';
    const {runId}=ctx,ctrl=new AbortController(),start=performance.now(),budgetId=this.budgetId(task);
    const retrieved=new Map();
    let worker,timer,closed=false,validated,slot,onMessage,requested=false;
    const onExit=()=>finish('WORKER_EXIT');
    const emit=(event,data={})=>{
      try{
        audit.log(runId,event,{task,knowledgeId:ctx.knowledgeId,stateRevision:ctx.stateRevision,elapsedMs:Math.round(performance.now()-start),...data})
      }catch{throw Error('STORAGE')}
    };
    const finish=(code,result={})=>{
      if(closed)return;
      closed=true;clearTimeout(timer);ctrl.abort();this.active=null;
      if(worker){
        worker.off('exit',onExit);worker.off('message',onMessage);
        if(!slot)worker.kill();
        else if(!['published','abstained'].includes(code))this.autoWorker.stop()
      }
      if(code!=='waiting_user')this.pending=null;
      try{
        emit('run.ended',{code,text:result.text,reason:result.reason,evidence:result.evidence});
        this.state={runId,task,source,engine,code,message:result.message??label(code),answer:result.text,evidence:result.evidence,clarification:this.pending}
      }catch{this.state={task,source,code:'STORAGE',message:label('STORAGE')};s.decisions={}}
      if(source==='auto')this.onAutoEnd?.(this.state.code,{requested,preempted:!!result.preempted,retryAfterMs:result.retryAfterMs});
      this.push()
    };
    const resume=(p,index)=>{
      if(closed||p.runId!==runId||!this.key()||!currentTask(s,ctx)){
        finish('STALE_STATE');return false
      }
      try{
        applyClarification(ctx,p,index);
        validated=undefined;
        s.noActive=ctx.noActive;s.goal=ctx.question;
        emit('clarification.resumed',{questionId:p.questionId,waitMs:Date.now()-p.pausedAt,inputDigest:ctx.inputDigest});
        this.state={runId,task,source,engine,message:'已收到补充，正在继续分析',busy:true};
        worker.postMessage({type:'resume',data:{runId,questionId:p.questionId,index}});
        this.push();return true
      }catch(e){finish(e.message);return false}
    };
    this.active={finish,resume};
    this.state={runId,task,source,engine,message:ctx.coach?'AI 正在选择装备与加点':'AI 正在检索',busy:true};
    const call=gateway({audit,budgetId,settings,key:this.key(),ctx,signal:ctrl.signal,emit});
    timer=setTimeout(()=>finish('TIMEOUT'),Math.max(1,ctx.expiresAt-Date.now()));
    onMessage=async({type,data,runId:from})=>{
        if(closed||slot&&from!==runId)return;
        try{
          if(!currentTask(s,ctx))return finish('STALE_STATE');
          if(type==='pause'){
            if(source==='auto'||engine!=='graph'||this.pending||!data.questionId||!Array.isArray(data.choices)||
               (data.runId&&data.runId!==runId))return finish('INVALID_RESPONSE');
            const pausedAt=Date.now(),expiresAt=Math.min(ctx.expiresAt,pausedAt+30000,s.limit());
            validated=undefined;
            emit('clarification.requested',{questionId:data.questionId,expiresAt});
            this.pending={...data,engine,task,runId,prompt:data.question,pausedAt,expiresAt,revision:s.revision};
            this.state={runId,task,source,engine,busy:true,code:'waiting_user',message:'等待你补充信息',clarification:this.pending};
            this.push()
          }else if(type==='event'){
            emit(data.event,data.detail);
            if(ctx.coach&&data.event==='tool.completed'&&['search_item_knowledge','get_item_statistics'].includes(data.detail.tool)){
              for(const hit of data.detail.result.data.hits)retrieved.set(hit.evidenceId,hit)
            }
            if(data.event==='plan.validated'){validated=data.detail;this.state.message='正在校验';this.push()}
          }else if(type==='model'||type==='update'){
            if(this.pending||source==='auto'&&type==='update')return finish('INVALID_RESPONSE');
            if(type==='model')requested=true;
            const reply=type==='model'?await call(data):this.updates(data);
            if(!closed)worker.postMessage({type:'result',runId,data:reply})
          }else if(type==='error')finish(/^[A-Z_0-9]+$/.test(data)?data:'WORKER_ERROR');
          else if(type==='done'){
            if(this.pending)return finish('INVALID_RESPONSE');
            if(data.status==='validated'){
              commitValidated({session:s,ctx,result:data,validated,retrieved,emit});
              finish('published',{message:'建议已更新'})
            }else if(data.status==='waiting_user'){
              if(source==='auto'||engine==='graph')return finish('INVALID_RESPONSE');
              emit('clarification.requested',data);
              this.pending={...data,engine,prompt:data.question,question,task,runId,revision:s.revision,expiresAt:Date.now()+30000};
              finish(data.status,{message:'等待你补充信息'})
            }else finish(data.status,{...data,message:data.reason||'已回答'})
          }
        }catch(e){finish(e.message,{retryAfterMs:e.retryAfterMs})}
    };
    const dispatch=ready=>{
      if(closed)return false;
      try{
        if(!currentTask(s,ctx)||!this.key()||source==='auto'&&!settings.auto){finish('STALE_STATE');return false}
        slot=ready&&this.autoWorker.slot===ready?ready:null;
        // A cold-start failure can only fall back before this run has made a request.
        if(autoGraph&&!slot)this.state.engine=engine='legacy';
        emit('run.started',{question,source,parent,engine,model:providers[settings.provider].model,provider:settings.provider,
          ...(autoGraph?{workerReused:!!slot?.uses,workerWaitMs:Math.round(performance.now()-start),fallback:!slot}:{}),
          inputDigest:ctx.inputDigest,promptVersion:ctx.coach?8:autoGraph&&slot?7:6,schemaVersion:autoGraph&&slot?7:ctx.coach?6:1,statsWindow:ctx.trends?.window,focusSlots:ctx.trends?.against.map(e=>e.slot),strategyFields:Object.keys(ctx.strategy??{}),gameSec:ctx.gameSec,noActive:ctx.noActive,diff:personal?s.diff:[]});
        worker=slot?.child??this.spawnWorker();
        worker.on('exit',onExit);worker.on('message',onMessage);
        const pack=this.pack(),market=['qa','recommend'].includes(ctx.task)?s.trends?.data:undefined;
        const sameMarket=!!slot&&market===slot.market;
        worker.postMessage({ctx,engine,provider:settings.provider,jsOnly:(source==='auto'?settings.autoEngine:settings.engine)==='v2',pack:pack===this.seed||pack===slot?.pack?undefined:pack,
          sameMarket,market:sameMarket?undefined:market});
        if(slot){slot.uses++;slot.pack=pack;slot.market=market}
        return true
      }catch(e){finish(e.message);return false}
    };
    if(!autoGraph)return dispatch(null);
    // Preserve the original deadline even when the Python process is still starting.
    const warm=this.autoWorker.warm(settings.autoEngine==='v2');
    let dispatched=false;
    const timeout=setTimeout(()=>{dispatched=true;dispatch(null)},950);
    warm.then(ready=>{clearTimeout(timeout);if(!dispatched)dispatch(ready)});
    return true
  }
}
