import {run} from './runtime.mjs';
import {readSeed} from '../knowledge/store.mjs';

const port=process.parentPort;
let reply,waiting,started=false,runId,automatic,catalog,market;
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
      const module=await import('./auto-graph.mjs');
      if(typeof module.runAutoGraph!=='function')throw Error();
      automatic=module.runAutoGraph;
      catalog=readSeed();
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
      if(catalog.lib.knowledgeId!==m.ctx.knowledgeId)catalog=readSeed();
      if(catalog.lib.knowledgeId!==m.ctx.knowledgeId)throw Error('STALE_STATE');
      if(!m.sameMarket)market=m.market
    }
    const pack=automatic?{...catalog,market}:{...(m.pack??readSeed()),market:m.market};
    const execute=automatic??(m.engine==='graph'?(await import('./graph.mjs')).runGraph:run);
    const result=await execute({ctx:m.ctx,pack,clarify,gateway:data=>rpc('model',data),updates:action=>rpc('update',action),
      emit:(event,detail)=>send('event',{event,detail})});
    send('done',result)
  }catch(e){send('error',e.message)}
  finally{waiting=reply=null;runId=null;if(automatic)started=false}
})
