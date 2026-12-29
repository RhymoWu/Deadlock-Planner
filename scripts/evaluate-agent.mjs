import fs from 'node:fs';
import {fixtures,scenario} from '../tests/agent/phase1.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {createRetriever} from '../app/knowledge/retrieve.mjs';
import {context} from '../app/agent/policy.mjs';
import {gateway,Audit} from '../app/agent/gateway.mjs';
import {run} from '../app/agent/runtime.mjs';
import {Session,defaults} from '../app/session.mjs';
const arg=(k,fallback)=>process.argv.includes(k)?process.argv[process.argv.indexOf(k)+1]:fallback;
const suite=arg('--suite','phase1'),provider=arg('--provider','fixture'),offline=process.argv.includes('--offline');
if(!['phase1','updates','retrieval'].includes(suite)||!['fixture','configured'].includes(provider))throw Error('Unknown suite or provider');
const pack=readSeed(),{lib}=pack;
const report={suite,provider,knowledgeId:lib.knowledgeId,results:[]};
if(provider==='configured'){
  const {PLANNER_EVAL_KEY:key,PLANNER_EVAL_CALLS:calls,PLANNER_EVAL_TOKENS:tokens,PLANNER_EVAL_PROVIDER:model,PLANNER_EVAL_CONSENT:consent}=process.env;
  const repeat=Number(arg('--repeat',3));
  if(offline||suite!=='phase1'||!Number.isInteger(repeat)||repeat<1||repeat>10||!key||consent!=='yes'||!['deepseek','openai'].includes(model)||
    ![calls,tokens].every(n=>Number.isSafeInteger(+n)&&+n>0)||arg('--budget-profile')!=='approved'){
    console.error('没有独立评测授权、密钥或预算。未发送模型请求。');process.exit(2)
  }
  fs.mkdirSync('.work',{recursive:true});
  const audit=new Audit('.work/eval.sqlite'),budgetId='evaluation';
  const settings={...defaults(),agentConsent:true,calls:+calls,tokens:+tokens,provider:model};
  for(const [task,q] of [['qa',fixtures[0][1]],['recommend',fixtures[6][1]],['update','资料更新状态如何？']]){
    for(let i=1;i<=repeat;i++){
      const s=new Session(lib,[],{settings,profiles:{}},()=>{},task==='recommend'?'demo':'live');
      if(task==='recommend')s.confirm(['01'],0,null);
      const ctx=context(s,task,q),start=performance.now(),seq=[];
      const emit=(event,p)=>{audit.log(ctx.runId,event,p);if(event==='tool.started')seq.push(p.tool)};
      const call=gateway({ctx,settings,key,audit,budgetId,signal:AbortSignal.timeout(20000),emit});
      let status;
      try{
        emit('run.started',{task,question:q});
        const result=await run({pack,ctx,gateway:call,emit,updates:()=>({status:'disabled',activeKnowledgeId:lib.knowledgeId})});
        status=result.status;emit('run.ended',result)
      }catch(e){status=e.message;emit('run.ended',{status})}
      report.results.push({task,i,runId:ctx.runId,status,seq,ms:Math.round(performance.now()-start),ledger:audit.book(budgetId)})
    }
  }
  audit.db.close()
}else if(suite==='retrieval'){
  const search=createRetriever(lib,pack.index),rows=JSON.parse(fs.readFileSync('tests/agent/fixtures/retrieval.json'));
  for(const mode of ['lexical_only','vector','hybrid']){
    let n=0,hit=0,rr=0,negative=0,rejected=0,versionErrors=0;
    const misses=[],latencies=[];
    for(const [query,scope,name,options] of rows){
      const start=performance.now(),{hits}=search({query,scope,mode,...options});
      latencies.push(performance.now()-start);
      const index=hits.findIndex(h=>h.name===name);
      if(hits.some(h=>h.clientVersion!==lib.version||h.compatibleOnly!==!!options?.version||options?.noActive&&h.active))versionErrors++;
      if(name){n++;if(index>=0){hit++;rr+=1/(index+1)}else misses.push(query)}
      else{negative++;if(!hits.length)rejected++;else misses.push(query)}
    }
    latencies.sort((a,b)=>a-b);
    report.results.push({mode,n,hit,recall5:hit/n,mrr:rr/n,negative,rejected,versionErrors,misses,p50ms:latencies[16],p95ms:latencies[31]})
  }
  const r=report.results.at(-1);if(r.recall5<.9||r.versionErrors)process.exitCode=1
}else{
  for(const [id,q] of fixtures){
    if(suite==='updates'&&!id.startsWith('C'))continue;
    const t=performance.now();
    try{await scenario(id,q);report.results.push({id,scenario:q,pass:true,ms:Math.round(performance.now()-t)})}
    catch(e){report.results.push({id,pass:false,error:e.message});process.exitCode=1}
  }
}
const file='docs/agent-'+suite+'-'+provider+'.json';
fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
console.log(file,suite==='retrieval'?report.results:report.results.length+' cases, '+report.results.filter(r=>r.pass===false).length+' assertion failures')
