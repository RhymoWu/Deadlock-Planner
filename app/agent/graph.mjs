import '../../offline.mjs';
import {Command, END, interrupt, MemorySaver, START, StateGraph, StateSchema} from '@langchain/langgraph';
import {z} from 'zod';
import {createRetriever,digest} from '../knowledge/retrieve.mjs';
import {applyClarification} from './clarification.mjs';
import {registry} from './contracts.mjs';
import {limits} from './policy.mjs';
import {abstention,assistantMessage,checkBatch,definitions,ensureFresh,executeTool,prepareMessages} from './runtime.mjs';
import {toolbox} from './tools.mjs';

// Only records belonging to this request enter MemorySaver. Each transition replaces
// the channels it writes. In particular, invalidated plan references are never merged back.
const State=new StateSchema({
  runId:z.string(),sessionEpoch:z.int(),stateRevision:z.int(),knowledgeId:z.string(),
  inputDigest:z.string(),snapshot:z.string(),round:z.int(),count:z.int(),
  seen:z.array(z.string()),errors:z.array(z.string()),repeat:z.array(z.tuple([z.string(),z.int()])),
  messages:z.array(z.unknown()),calls:z.array(z.unknown()),records:z.unknown(),
  pending:z.unknown(),answer:z.int().nullable(),terminal:z.unknown()
});

// A pause must also expire in standalone replay tests, which have no Electron controller.
async function waitForAnswer(clarify,pending,signal){
  let timer,cancel;
  try{
    const deadline=new Promise((_,reject)=>{
      cancel=()=>reject(Error('CANCELLED'));
      signal?.addEventListener('abort',cancel,{once:true});
      timer=setTimeout(()=>reject(Error('TIMEOUT')),Math.max(0,pending.expiresAt-Date.now()))
    });
    const index=await Promise.race([deadline,clarify(structuredClone(pending))]);
    if(index===-1||signal?.aborted)throw Error('CANCELLED');
    if(Date.now()>=pending.expiresAt)throw Error('TIMEOUT');
    if(!Number.isInteger(index)||index<0||index>=pending.choices.length)throw Error('INVALID_ANSWER');
    return index
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel)
  }
}

function route({terminal,pending,calls}){
  if(terminal)return END;
  if(pending)return 'wait';
  if(!calls.length)return 'model';
  switch(calls[0].function.name){
    case 'request_clarification':return 'prepareQuestion';
    case 'validate_plan':return 'validate';
    case 'submit_recommendation':return 'submit';
    default:return 'tools'
  }
}

export async function runGraph({ctx,pack,gateway,updates,emit=()=>{},signal,clarify}){
  if(ctx.task!=='recommend'||ctx.source!=='user'||ctx.coach)throw Error('INVALID_TASK');
  const {runId,sessionEpoch,stateRevision,knowledgeId,inputDigest}=ctx;
  const cap=limits(ctx.task),specs=registry(ctx.task);
  function fresh(state){
    ensureFresh(ctx,signal);
    if(pack.lib.knowledgeId!==knowledgeId||state.snapshot!==digest(ctx))throw Error('STALE_STATE')
  }
  const start={runId,sessionEpoch,stateRevision,knowledgeId,inputDigest,snapshot:digest(ctx)};
  fresh(start);
  const retrieve=createRetriever(pack.lib,pack.index);
  const {initial}=prepareMessages(ctx,pack,cap,specs);

  async function model(state){
    fresh(state);
    const round=state.round+1;
    if(round>cap.rounds)throw Error('BUDGET_EXHAUSTED');
    emit('graph.node',{node:'model',round});
    const msg=await gateway({messages:state.messages,tools:definitions(specs),round});
    fresh(state);
    const calls=msg?.tool_calls??[];
    if(!Array.isArray(calls))throw Error('INVALID_RESPONSE');
    if(!calls.length){
      let terminal;
      try{terminal=abstention(JSON.parse(msg?.content))}catch{}
      if(!terminal)throw Error('INVALID_RESPONSE');
      return {round,terminal}
    }
    const seen=new Set(state.seen);
    checkBatch(calls,specs,seen,cap.tools-state.count);
    const assistant=assistantMessage(calls);
    return {round,seen:[...seen],count:state.count+calls.length,calls:assistant.tool_calls,
      messages:[...state.messages,assistant]}
  }

  // One tool per step, including when the model requested several reads in one turn.
  // Validation and submission have their own graph edges but share the tool contract.
  async function execute(state){
    fresh(state);
    const {round,errors}=state,[call,...calls]=state.calls;
    const spec=specs.find(t=>t.name===call.function.name),repeat=new Map(state.repeat);
    emit('graph.node',{node:route(state),round});
    const box=toolbox(pack,ctx,updates,emit,null,state.records,retrieve);
    const {result,code}=await executeTool(box,spec,call,round,repeat,emit);
    fresh(state);
    if(code&&(code==='NOT_ALLOWED'||errors.includes(code)))throw Error(code);
    const next={calls,repeat:[...repeat],records:box.snapshot(),errors:code?[...errors,code]:errors};
    if(result.terminal?.status==='waiting_user'){
      const pending={...result.terminal,runId,callId:call.id,expiresAt:Math.min(ctx.expiresAt,Date.now()+30000)};
      return {...next,pending}
    }
    if(result.terminal)return {...next,terminal:result.terminal};
    const response={role:'tool',tool_call_id:call.id,content:JSON.stringify(result)};
    return {...next,messages:[...state.messages,response]}
  }

  function resume(state){
    fresh(state);
    const {pending,answer,records}=state;
    if(Date.now()>=pending.expiresAt)throw Error('TIMEOUT');
    applyClarification(ctx,pending,answer);
    const {question,noActive,inputDigest}=ctx;
    const data={field:pending.field,answer:pending.choices[answer],noActive,revalidate:true};
    const messages=[...state.messages];
    messages[1]={role:'user',content:JSON.stringify({...JSON.parse(messages[1].content),question,noActive})};
    messages.push({role:'tool',tool_call_id:pending.callId,content:JSON.stringify({ok:true,data})});
    emit('graph.node',{node:'resume',round:state.round});
    // Facts, buildRef, seen call IDs and costs survive. Never reuse route serial numbers.
    return {messages,records:{...records,plans:[],routes:[]},pending:null,answer:null,
      inputDigest,snapshot:digest(ctx)}
  }

  const builder=new StateGraph(State)
    .addNode('model',model)
    .addNode('tools',execute)
    .addNode('prepareQuestion',execute)
    // LangGraph re-enters this node on resume. No side effects before interrupt().
    .addNode('wait',state=>({answer:interrupt(state.pending)}))
    .addNode('resume',resume)
    .addNode('validate',execute)
    .addNode('submit',execute)
    .addEdge(START,'model')
    .addEdge('wait','resume')
    .addEdge('resume','model');
  for(const node of ['model','tools','prepareQuestion','validate','submit'])builder.addConditionalEdges(node,route);
  const graph=builder.compile({checkpointer:new MemorySaver()});
  // Nothing can resume after this worker exits. Only checkpoint at an interrupt
  // or graph exit, avoiding a copy of the entire tool history after each node.
  const config={configurable:{thread_id:runId},durability:'exit',recursionLimit:cap.rounds+3*cap.tools+2};
  let state=await graph.invoke({...start,round:0,count:0,seen:[],errors:[],repeat:[],
    messages:initial,calls:[],records:{},pending:null,answer:null,terminal:null},config);
  while(state.__interrupt__?.length){
    fresh(state);
    const pending=state.__interrupt__[0].value;
    if(!clarify)return pending;
    emit('graph.node',{node:'wait',round:state.round});
    const index=await waitForAnswer(clarify,pending,signal);
    fresh(state);
    state=await graph.invoke(new Command({resume:index}),config)
  }
  fresh(state);
  if(!state.terminal)throw Error('INVALID_RESPONSE');
  return state.terminal
}
