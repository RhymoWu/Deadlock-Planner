import test from 'node:test';
import assert from 'node:assert/strict';
import {runAutoGraph} from '../app/agent/auto-graph.mjs';
import {run,prepareRun} from '../app/agent/runtime.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {context,validatePlan} from '../app/agent/policy.mjs';
import {registry} from '../app/agent/contracts.mjs';
import {Session,defaults} from '../app/session.mjs';
import {Audit,gateway} from '../app/agent/gateway.mjs';

const pack=readSeed(),{lib}=pack;
const id=name=>Object.values(lib.items).find(i=>i.name===name).id;
const names=['巨型弹匣','高速弹','武器防护'];
const store=()=>({settings:{...defaults(),agentConsent:true,auto:true},profiles:{}});
function standard(){
  const s=new Session(lib,[],store());
  s.slot=1;
  s.ingestObservation({tick:7,version:lib.version,sec:400,mode:'standard',at:Date.now(),players:[
    {slot:1,team:2,hero:1,items:['特异供奉','扩容弹匣'].map(id),levels:[0,1,2,3]},
    {slot:2,team:3,hero:13,kills:0,items:[]}
  ]});
  return context(s,'recommend','不要主动装','auto')
}
const draft=()=>context(new Session(lib,[],store(),()=>{},'draft'),'draft','选择当前牌面，不提问。','auto');
const calls=(round,...rows)=>({tool_calls:rows.map(([name,args],i)=>({
  id:'c'+round+'_'+i,function:{name,arguments:JSON.stringify(args)}
}))});
const plan=messages=>({
  itemKeys:names.map(name=>JSON.parse(messages[1].content).items.find(row=>row[1]===name)[0]),
  skillSlot:2,comparisons:[[3,2,1],[1,-1,2]],reason:'扩大弹匣，持续压制。'
});
const search=query=>['search_item_knowledge',{scope:'item',topK:1,query}];
const submit=messages=>['submit_recommendation',JSON.parse(messages[1].content)];
const validated=(ctx,result)=>{
  assert.equal(result.status,'validated');
  assert.equal(validatePlan(lib,ctx,result.decision,new Map(result.evidence.map(e=>[e.evidenceId,e]))),null)
};

test('one automatic model call and local submission match the two-call fallback without an index',async()=>{
  const ctx=standard(),fastPack={lib,get index(){throw Error('unnecessary index read')}};
  const runOne=async execute=>{
    const requests=[],events=[],summaries=[];
    const result=await execute({ctx,pack:fastPack,
      emit:(name,data)=>name==='graph.completed'?summaries.push(data):events.push(name),
      gateway:async({round,messages,tools})=>{
        requests.push({round,tools:tools.map(t=>t.function.name),input:round===1?messages[1].content:Object.keys(JSON.parse(messages[1].content))});
        return calls(round,round===1?['validate_plan',plan(messages)]:submit(messages))
      }});
    validated(ctx,result);
    return {requests,events,summaries,decision:result.decision,evidence:result.evidence}
  };
  const {summaries,...actual}=await runOne(runAutoGraph),{summaries:legacy,...expected}=await runOne(run);
  assert.deepEqual(actual.decision,expected.decision);
  assert.deepEqual(actual.evidence,expected.evidence);
  assert.deepEqual(actual.requests,expected.requests.slice(0,1));
  assert.deepEqual(actual.events,[...expected.events.slice(0,-2),'plan.submitted']);
  assert.deepEqual(legacy,[]);
  assert.deepEqual(summaries,[{nodes:['model','validate','submit'],rounds:1,status:'validated'}]);
  assert.deepEqual(expected.requests[1].tools,['submit_recommendation']);
  assert.deepEqual(actual.decision.weights,[62,22,16])
});

test('automatic split lookups, correction and a missing tool response preserve all evidence and choices',async()=>{
  const ctx=standard(),events=[];
  let args;
  const result=await runAutoGraph({ctx,pack,emit:(event,d)=>events.push({event,...d}),
    gateway:async({round,messages,tools})=>{
      assert.ok(tools.every(t=>t.function.name!=='request_clarification'));
      if(round===1){
        args=plan(messages);
        return calls(round,search(names[0]),['validate_plan',args],search(names[1]))
      }
      assert.equal(tools.length,1);
      if(round===2){
        const rows=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
        assert.equal(rows[1].error.code,'SEPARATE_PLAN');
        assert.deepEqual([rows[0].evidenceIds,rows[2].evidenceIds],[['k1'],['k2']]);
        return calls(round,['validate_plan',{...args,reason:'长'.repeat(48),citations:['k1']}])
      }
      if(round===3)return {content:'无工具'};
      if(round===4){
        assert.deepEqual(Object.keys(tools[0].function.parameters.properties),['reason']);
        return calls(round,['validate_plan',{reason:args.reason}])
      }
      assert.fail('local submission cannot call the provider')
    }});
  validated(ctx,result);
  assert.deepEqual(result.decision.routes.map(r=>r.steps[0]),names.map(id));
  assert.deepEqual(result.evidence.filter(e=>e.sourceRef).map(e=>e.evidenceId),['k1']);
  assert.equal(events.filter(e=>e.event==='knowledge.returned').length,2);
  assert.equal(events.filter(e=>e.event==='tool.retry').length,1);
  assert.deepEqual(events.at(-1).nodes,['model','tools','model','validate','repair','model','model','validate','submit'])
});

test('automatic draft uses the current deal, requires proof and never offers player questions',async()=>{
  const ctx=draft(),itemId=ctx.draft.cards[0],events=[];
  const result=await runAutoGraph({ctx,pack,emit:(event,d)=>events.push({event,...d}),
    gateway:async({round,messages,tools})=>{
      assert.ok(tools.every(t=>!['request_clarification','submit_recommendation'].includes(t.function.name)));
      assert.ok(!tools.find(t=>t.function.name==='search_item_knowledge').function.parameters.properties.scope.enum.includes('patch'));
      if(round===1)return calls(round,search(lib.items[itemId].name));
      const row=JSON.parse(messages.at(-1).content);
      if(round===2)return calls(round,['validate_plan',{draftDecision:{
        kind:'draft',dealId:ctx.draft.dealId,cardIndex:0,itemId,evidenceIds:row.evidenceIds,
        objective:'提高生存',reason:'针对岚梦的爆发提升生存',limitations:['余额待核实'],replanOn:['inventory_changed']
      }}]);
      assert.fail('automatic draft cannot ask the model to submit')
    }});
  validated(ctx,result);
  assert.deepEqual(events.at(-1).nodes,['model','tools','model','validate','submit']);
  await assert.rejects(runAutoGraph({ctx,pack,gateway:async()=>calls(1,search(names[0]),['validate_plan',{}])}),/INVALID_BATCH/);
  for(const execute of [run,runAutoGraph]){
    await assert.rejects(execute({ctx,pack,gateway:async()=>calls(1,['request_clarification',{}])}),/NOT_ALLOWED/);
    const patch=['search_item_knowledge',{scope:'patch',query:'test',topK:1}];
    await assert.rejects(execute({ctx,pack,updates:()=>assert.fail('no update RPC'),
      gateway:async({round})=>calls(round,patch)}),/INVALID_ARGS/)
  }
  assert.ok(registry('draft').find(t=>t.name==='search_item_knowledge').parameters.properties.scope.enum.includes('patch'))
});

test('warm searches share only an unchanged index and never retain modified hits or cross snapshots',async()=>{
  const row=pack.index.docs.find(d=>d.id===id(names[0]));
  let builds=0;
  const index={get docs(){builds++;return [row]}};
  const lookup=async(lib,index)=>{
    const ctx={...standard(),knowledgeId:lib.knowledgeId};
    let hit;
    await runAutoGraph({ctx,pack:{lib,index},
      emit:(event,d)=>{if(event==='tool.completed')hit=d.result.data.hits[0]},
      gateway:async({round})=>round===1?calls(round,search(names[0])):{content:JSON.stringify({kind:'abstain',reason:'证据不足'})}
    });
    return hit
  };
  const isolated={...lib},first=await lookup(isolated,index);
  first.parts.push(-100);
  const second=await lookup(isolated,index);
  assert.equal(builds,1);
  assert.ok(!second.parts.includes(-100));
  assert.equal(second.evidenceId,'k1');
  const other=await lookup({...isolated,knowledgeId:'other'},index);
  assert.equal(builds,2);
  assert.equal(other.sourceRef,'other/'+row.field);
  const replaced=await lookup(isolated,{docs:[{...row,excerpt:'新版描述'}]});
  assert.equal(replaced.excerpt,'新版描述')
});

test('overlapping requests with identical call IDs cannot reuse one another’s lookup evidence',async()=>{
  const results=await Promise.all(names.slice(0,2).map(async(name,index)=>{
    const ctx=standard(),summaries=[];
    const result=await runAutoGraph({ctx,pack,emit:(event,d)=>{if(event==='graph.completed')summaries.push(d)},
      gateway:async({round,messages})=>{
        await new Promise(resolve=>setImmediate(resolve));
        if(round===1)return calls(round,search(name));
        if(round===2)return calls(round,['validate_plan',{...plan(messages),citations:['k1'],skillSlot:index}]);
        return calls(round,submit(messages))
      }});
    validated(ctx,result);
    assert.equal(summaries.length,1);
    assert.equal(result.decision.skill.slot,index);
    return result.evidence.find(e=>e.evidenceId==='k1').name
  }));
  assert.deepEqual(results,names.slice(0,2))
});

test('the last call can fund validation without lookups, but expired and unsupported requests stay free',async t=>{
  const ctx=standard(),audit=new Audit(':memory:'),signal=new AbortController().signal;
  t.after(()=>audit.db.close());
  const call=gateway({ctx,audit,signal,budgetId:'auto',settings:{...store().settings,calls:1},key:'fixture',
    request:async(_,opts)=>{
      const {messages,tools}=JSON.parse(opts.body);
      assert.deepEqual(tools.map(t=>t.function.name),['validate_plan']);
      assert.doesNotMatch(messages[0].content,/submit_recommendation/);
      return Response.json({usage:{total_tokens:321},choices:[{message:calls(1,['validate_plan',plan(messages)])}]})
    },emit:()=>{}});
  validated(ctx,await runAutoGraph({ctx,pack,gateway:call}));
  assert.equal(audit.book('auto').tokens,321);
  await assert.rejects(runAutoGraph({ctx,pack,gateway:call}),/BUDGET_EXHAUSTED/);
  assert.equal(audit.book('auto').calls,1);
  const unused=()=>assert.fail('no model request');
  for(const [overrides,reason] of [[{expiresAt:0},/TIMEOUT/],[{source:'user'},/INVALID_TASK/],
    [{knowledgeId:'unrelated'},/STALE_STATE/],[{coach:false},/INVALID_TASK/]]){
    await assert.rejects(runAutoGraph({ctx:{...ctx,...overrides},pack,gateway:unused}),reason)
  }
  const empty={...ctx,allowedIds:[],me:{...ctx.me,levels:[3,3,3,3]}};
  assert.equal((await runAutoGraph({ctx:empty,pack,gateway:unused})).status,'abstained')
});

test('cancellation, forged credentials and duplicate IDs cannot publish or start a new run',async()=>{
  const ctx=standard(),ctrl=new AbortController(),events=[];
  await assert.rejects(runAutoGraph({ctx,pack,signal:ctrl.signal,emit:event=>events.push(event),
    gateway:async({messages})=>{ctrl.abort();return calls(1,['validate_plan',plan(messages)])}}),/CANCELLED/);
  assert.ok(!events.includes('plan.validated'));
  let attempts=0;
  await assert.rejects(runAutoGraph({ctx,pack,gateway:async({round})=>{
    attempts++;
    return calls(round,['submit_recommendation',{validationRef:'forged',digest:'wrong'+round}])
  }}),/NOT_ALLOWED/);
  assert.equal(attempts,1);
  await assert.rejects(runAutoGraph({ctx,pack,gateway:async({round,messages})=>
    calls(1,round===1?search(names[0]):['validate_plan',plan(messages)])}),/INVALID_CALL/);
  const late=new AbortController();
  await assert.rejects(runAutoGraph({ctx,pack,signal:late.signal,
    emit:event=>{if(event==='plan.validated')late.abort();assert.notEqual(event,'plan.submitted')},
    gateway:async({messages})=>calls(1,['validate_plan',plan(messages)])}),/CANCELLED/)
});

test('local submission consumes only the same-round proof once, and checks expiry again',async()=>{
  const prepared=async()=>{
    const ctx=standard();
    const job=prepareRun({ctx,pack,localSubmit:true,
      gateway:async({messages})=>calls(1,['validate_plan',plan(messages)])});
    assert.throws(()=>job.submit(1),/INVALID_VALIDATION/);
    const {queue}=await job.model(1);
    assert.deepEqual(await job.perform(1,queue),{ready:true});
    return {job,ctx}
  };
  const {job,ctx}=await prepared();
  assert.throws(()=>job.submit(2),/INVALID_VALIDATION/);
  validated(ctx,job.submit(1));
  assert.throws(()=>job.submit(1),/INVALID_VALIDATION/);
  const expired=await prepared();
  expired.ctx.expiresAt=0;
  assert.throws(()=>expired.job.submit(1),/TIMEOUT/);
  const stale=await prepared();
  stale.ctx.stateRevision++;
  assert.throws(()=>stale.job.submit(1),/INVALID_VALIDATION/)
});

test('a missing imbue takes a small, slot-only request and cannot rewrite locked choices',async()=>{
  const ctx=standard(),events=[];
  let original,imbue,firstSize;
  const result=await runAutoGraph({ctx,pack,emit:(event,d)=>events.push({event,...d}),
    gateway:async({round,messages,tools})=>{
      if(round===1){
        const input=JSON.parse(messages[1].content);
        firstSize=Buffer.byteLength(JSON.stringify({messages,tools}));
        imbue=input.items.find(row=>row[2].includes('灌注'));
        original=plan(messages);original.itemKeys[1]=imbue[0];
        return calls(round,['validate_plan',original])
      }
      assert.ok(round<=3);
      const schema=tools[0].function.parameters;
      assert.deepEqual(Object.keys(schema.properties),['imbueSlot']);
      assert.deepEqual(schema.required,['imbueSlot']);
      assert.ok(schema.properties.imbueSlot.enum.includes(3));
      assert.ok(Buffer.byteLength(JSON.stringify({messages,tools}))<firstSize/3);
      assert.equal(JSON.parse(messages[1].content).selected[1][0],imbue[0]);
      return calls(round,['validate_plan',round===2?{imbueSlot:3,skillSlot:0}:{imbueSlot:3}])
    }});
  validated(ctx,result);
  assert.equal(result.decision.routes[1].imbueTarget,3);
  assert.equal(result.decision.skill.slot,2);
  assert.equal(result.decision.reason,original.reason);
  assert.deepEqual(result.decision.weights,[62,22,16]);
  assert.equal(events.filter(e=>e.event==='plan.submitted').length,1);
  assert.deepEqual(events.filter(e=>e.event==='tool.failed').map(e=>e.code),['NEED_IMBUE_TARGET','INVALID_ARGS'])
});

test('a slot fix can expose a false reason, requiring a second restricted repair',async()=>{
  const ctx=standard(),events=[];
  const result=await runAutoGraph({ctx,pack,emit:(event,d)=>events.push({event,...d}),
    gateway:async({round,tools,messages})=>{
      if(round===1)return calls(round,['validate_plan',{...plan(messages),skillSlot:9,reason:'黄已达标，直接换血。'}]);
      assert.deepEqual(Object.keys(tools[0].function.parameters.properties),[round===2?'skillSlot':'reason']);
      return calls(round,['validate_plan',round===2?{skillSlot:1}:{reason:'扩大弹匣，持续压制。'}])
    }});
  validated(ctx,result);
  assert.equal(result.decision.skill.slot,1);
  assert.deepEqual(events.filter(e=>e.event==='tool.failed').map(e=>e.code),['INVALID_ARGS','FALSE_INVESTMENT']);
  assert.equal(events.filter(e=>e.event==='plan.validated').length,1)
});

test('full-plan retries preserve retrieved evidence and every candidate without accumulating errors',async()=>{
  const ctx=standard();
  let args,keys;
  const result=await runAutoGraph({ctx,pack,gateway:async({round,messages})=>{
    const input=JSON.parse(messages[1].content);
    if(round===1){
      args=plan(messages);keys=input.items.map(r=>r[0]);
      return calls(round,search(names[0]))
    }
    assert.deepEqual(input.items.map(r=>r[0]),keys);
    assert.equal(messages.length,4);
    assert.equal(JSON.parse(messages.at(-1).content).data.hits[0].evidenceId,'k1');
    if(round>2)assert.equal(input.retry.code,'INVALID_EVIDENCE');
    return calls(round,['validate_plan',{...args,citations:[round===4?'k1':'k'+(100+round)]}])
  }});
  validated(ctx,result);
  assert.ok(result.decision.routes[0].evidenceIds.includes('k1'))
});
