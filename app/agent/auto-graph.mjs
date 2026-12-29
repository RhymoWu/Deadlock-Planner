import '../../offline.mjs';
import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {ensureFresh,prepareRun} from './runtime.mjs';

// This graph never pauses. Keep the graph small and pass each invocation its own
// runtime via context. Catalogs, indexes and model history never enter a channel.
const State=Annotation.Root({
  round:Annotation(),queue:Annotation(),retry:Annotation(),ready:Annotation(),terminal:Annotation()
});
async function model(state,{context}){
  context.nodes.push('model');
  const round=state.round+1;
  return {round,...await context.job.model(round)}
}
function afterModel({terminal,queue}){
  if(terminal)return END;
  if(!queue)return 'model'; // single bounded retry on missing tool_calls
  if(queue.calls.length===1&&queue.calls[0].function.name==='validate_plan')return 'validate';
  // A batch is a single unit. Preserve tool order and defer mixed-in live plans.
  return 'tools'
}
function execute(node){
  return async({round,queue},{context})=>{
    context.nodes.push(node);
    return {queue:null,...await context.job.perform(round,queue)}
  }
}
function repair({round,retry},{context}){
  context.nodes.push('repair');
  context.job.repair(round,retry);
  return {retry:null}
}
function submit({round},{context}){
  context.nodes.push('submit');
  return {terminal:context.job.submit(round)}
}

// Compile on import, once per worker, before it receives any chargeable request.
const graph=new StateGraph(State)
  .addNode('model',model)
  .addNode('tools',execute('tools'))
  .addNode('validate',execute('validate'))
  .addNode('repair',repair)
  .addNode('submit',submit)
  .addEdge(START,'model')
  .addConditionalEdges('model',afterModel,['model','tools','validate',END])
  .addEdge('tools','model')
  .addConditionalEdges('validate',s=>s.ready?'submit':s.retry?'repair':'model',['repair','model','submit'])
  .addEdge('repair','model')
  .addEdge('submit',END)
  .compile({checkpointer:false});

export async function runAutoGraph({ctx,pack,gateway,updates,emit=()=>{},signal}){
  const standard=ctx.task==='recommend'&&ctx.mode==='standard'&&ctx.coach;
  const draft=ctx.task==='draft'&&ctx.mode==='draft'&&!ctx.coach;
  if(ctx.source!=='auto'||!(standard||draft))throw Error('INVALID_TASK');
  ensureFresh(ctx,signal);
  if(ctx.knowledgeId!==pack.lib.knowledgeId)throw Error('STALE_STATE');
  const job=prepareRun({ctx,pack,gateway,updates,emit,signal,localSubmit:true}),nodes=[];
  const state=job.terminal?{round:0,terminal:job.terminal}:
    await graph.invoke({round:0,queue:null,retry:null,terminal:null},
      {context:{job,nodes},recursionLimit:job.rounds*3+3});
  ensureFresh(ctx,signal);
  if(!state.terminal)throw Error('INVALID_RESPONSE');
  // One summary per suggestion avoids a synchronous SQLite write for each node.
  emit('graph.completed',{nodes,rounds:state.round,status:state.terminal.status});
  return state.terminal
}
