import {run} from './runtime.mjs';
import {readSeed} from '../knowledge/store.mjs';

import {Backend} from './python.mjs';
let backend;
const port=process.parentPort;
let reply,waiting,started=false,runId,automatic,catalog,seed,market;
const send=(type,data)=>port.postMessage({type,data,runId});
const rpc=(type,data)=>new Promise((resolve,reject)=>{
  if(reply||waiting)throw Error('RPC_BUSY');
  reply={resolve,reject};send(type,data)
});
const clarify=pending=>new Promise(resolve=>{
  if(reply||waiting)throw Error('RPC_BUSY');
  waiting={pending,resolve};send('pause',pending)
});
port.on('message',async({data:m})=>{
  if(m.type==='warm'&&!started&&!automatic){
    started=true;
    try{
      if(!m.jsOnly)backend=new Backend();
      seed=catalog=readSeed();
      if(m.jsOnly){
        automatic=(await import('./auto-graph.mjs')).runAutoGraph;
      }else{
        backend.seed=seed;
        // Do not keep an apparently warm utility process after losing its idle child.
        backend.onExit=()=>{if(automatic&&!started)process.exit(1)};
        if(!await backend.ready)throw Error('BACKEND_EXIT');
        automatic=opts=>backend.run(opts)
      }
      started=false;
      send('ready')
    }catch{send('unavailable')}
    return
  }
  if(m.type==='result'){
    if(automatic&&m.runId!==runId)return;
    const current=reply;reply=null;
    return m.error?current?.reject(Error(m.error)):current?.resolve(m.data)
  }
  if(m.type==='resume'){
    if(!waiting)return;
    const {pending,resolve}=waiting,{runId,questionId,index}=m.data??{};
    if(runId!==pending.runId||questionId!==pending.questionId||
      !Number.isInteger(index)||index< -1||index>=pending.choices.length)return;
    waiting=null;resolve(index);return
  }
  if(started||!m.ctx)return;
  started=true;runId=m.ctx.runId;
  try{
    if(automatic){
      if(m.ctx.source!=='auto'||m.engine!=='graph')throw Error('INVALID_TASK');
      if(m.pack)catalog=m.pack;
      if(catalog.lib.knowledgeId!==m.ctx.knowledgeId)catalog=seed;
      if(catalog.lib.knowledgeId!==m.ctx.knowledgeId)throw Error('STALE_STATE');
      if(!m.sameMarket)market=m.market
    }
    const pack=automatic?{...catalog,market}:{...(m.pack??readSeed()),market:m.market};
    const usePython=!m.jsOnly&&(m.engine==='graph'||['qa','update','skill','draft'].includes(m.ctx.task)&&!automatic&&m.ctx.source!=='auto');
    if(usePython&&!backend){
      backend=new Backend(m.pack?undefined:pack);
      if(!await backend.ready){
        // Manual compatibility fallback happens before the first model request.
        send('event',{event:'backend.unavailable',detail:{runtime:'python'}});
        backend=null
      }
    }
    const execute=usePython&&backend?opts=>backend.run(opts):automatic??(m.engine==='graph'?(await import('./graph.mjs')).runGraph:run);
    const result=await execute({provider:m.provider,ctx:m.ctx,pack,clarify,gateway:data=>rpc('model',data),updates:action=>rpc('update',action),
      emit:(event,detail)=>send('event',{event,detail})});
    send('done',result)
  }catch(e){send('error',e.message)}
  finally{waiting=reply=null;runId=null;if(automatic)started=false}
})
