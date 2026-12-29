import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {runGraph} from '../app/agent/graph.mjs';
import {applyClarification} from '../app/agent/clarification.mjs';
import {gateway,Audit} from '../app/agent/gateway.mjs';
import {context,validatePlan} from '../app/agent/policy.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {defaults,Session} from '../app/session.mjs';

const pack=readSeed(),active=1378931225,passive=805079544;
const freshContext=question=>context(new Session(pack.lib,[],{
  settings:{...defaults(),agentConsent:true},profiles:{}
},()=>{},'demo'),'recommend',question??'下一件买什么？');
const ask=['request_clarification',{field:'主动装备',question:'需要排除主动装备吗？',
  choices:['排除主动装备','允许主动装备'],allowUnknown:true}];
const abstain={content:JSON.stringify({kind:'abstain',reason:'缺少证据'})};
const calls=(round,...batch)=>({tool_calls:batch.map(([name,args],i)=>({
  id:'c'+round+'_'+i,function:{name,arguments:JSON.stringify(args)}
}))});
const search=query=>['search_item_knowledge',{scope:'item',topK:1,query}];
const check=(id,evidenceIds)=>['validate_plan',{draftDecision:{
  kind:'build',routes:[{steps:[id],evidenceIds}],objective:'提高生存',
  reason:'针对岚梦的爆发提升生存',limitations:['余额待核实'],replanOn:['inventory_changed']
}}];
const submit=({validationRef,digest})=>['submit_recommendation',{validationRef,digest}];
const replies=messages=>messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));

test('resume retains evidence and build, invalidates paths and validation, and repairs within eight rounds',async()=>{
  const ctx=freshContext(),main=structuredClone(ctx),events=[];
  let pauses=0,requests=0;
  const result=await runGraph({ctx,pack,emit:(event,data)=>events.push({event,...data}),
    clarify:async pending=>{
      assert.equal(pending.runId,ctx.runId);
      assert.equal(pending.callId,'c3_0');
      assert.equal(pending.expiresAt,ctx.expiresAt);
      applyClarification(main,pending,0);
      pauses++;
      return 0
    },
    gateway:async({round,messages})=>{
      assert.equal(round,++requests);
      const rows=replies(messages);
      const simulate=id=>['simulate_purchase',{buildRef:rows[2].data.buildRef,itemIds:[id]}];
      switch(round){
        case 1:return calls(round,search('铜皮铁骨'),search('武器防护'),['get_player_build',{slot:'self',includeSkills:false}]);
        case 2:return calls(round,simulate(active),check(active,rows[0].evidenceIds));
        case 3:
          assert.equal(rows[4].data.valid,true);
          return calls(round,ask);
        case 4:
          assert.equal(messages.at(-1).tool_call_id,'c3_0');
          assert.equal(messages.filter(m=>m.tool_call_id==='c3_0').length,1);
          assert.equal(JSON.parse(messages[1].content).noActive,true);
          assert.equal(rows[5].data.answer,'排除主动装备');
          return calls(round,submit(rows[4].data));
        case 5:
          assert.equal(rows.at(-1).error.code,'INVALID_VALIDATION');
          return calls(round,simulate(passive),['compare_builds',{pathRefs:['p1','p2'],metrics:['cost']}]);
        case 6:
          assert.equal(rows[7].data.pathRef,'p2');
          assert.equal(rows[8].error.code,'INVALID_PATH_REF');
          return calls(round,check(active,rows[0].evidenceIds));
        case 7:
          assert.deepEqual(rows.at(-1).data.violations,['FORBIDDEN_ACTIVE']);
          return calls(round,check(passive,rows[1].evidenceIds));
        case 8:return calls(round,submit(rows.at(-1).data));
        default:assert.fail('extra model request')
      }
    }});
  assert.deepEqual(ctx,main);
  assert.equal(pauses,1);
  assert.equal(requests,8);
  assert.equal(events.filter(e=>e.event==='tool.started'&&e.tool==='search_item_knowledge').length,2);
  assert.equal(events.filter(e=>e.event==='graph.node'&&e.node==='resume').length,1);
  assert.equal(result.status,'validated');
  assert.equal(result.decision.routes[0].steps[0],passive);
  assert.equal(validatePlan(pack.lib,ctx,result.decision,new Map(result.evidence.map(hit=>[hit.evidenceId,hit]))),null)
});

test('clarification refuses stale answers and never weakens an explicit restriction',()=>{
  const ctx=freshContext('不要主动装备'),before=structuredClone(ctx);
  const pending={...ask[1],runId:ctx.runId,questionId:'q'};
  assert.throws(()=>applyClarification(ctx,{...pending,runId:'old'},0),/STALE_STATE/);
  assert.throws(()=>applyClarification(ctx,pending,2),/INVALID_ANSWER/);
  assert.deepEqual(ctx,before);
  applyClarification(ctx,pending,1);
  assert.equal(ctx.noActive,true);
  assert.equal(ctx.expiresAt,before.expiresAt);
  assert.notEqual(ctx.inputDigest,before.inputDigest)
});

test('yes and no mean different things for exclusion and permission questions',()=>{
  for(const [field,question,choices,expected] of [
    ['主动装备','是否排除主动装备？',['是','否','不用排除主动装备'],[true,false,false]],
    ['主动装备','能否使用主动装备？',['是','否','不用','能用'],[false,true,true,false]],
    ['是否排除主动装备','请确认',['是','否'],[true,false]],
    ['能否使用主动装备','请确认',['不用','能用'],[true,false]],
    ['是否排除主动装备','主动装备可以用吗？',['是','否'],[false,true]],
    ['目标','需要额外防护吗？',['是','否'],[false,false]]
  ]){
    const actual=choices.map((_,i)=>applyClarification(freshContext(),{questionId:'q',field,question,choices},i).noActive);
    assert.deepEqual(actual,expected,question)
  }
});

test('stale context, cancellation and out-of-range replies never resume a model request',async()=>{
  for(const [act,error] of [
    [ctx=>{ctx.stateRevision++;return 0},/STALE_STATE/],
    [ctx=>{ctx.me.hero++;return 0},/STALE_STATE/],
    [ctx=>{ctx.expiresAt=0;return 0},/TIMEOUT/],
    [()=>-1,/CANCELLED/],[()=>2,/INVALID_ANSWER/],[()=>false,/INVALID_ANSWER/],
    [(_,ctrl)=>{ctrl.abort();return new Promise(()=>{})},/CANCELLED/]
  ]){
    let requests=0;
    const ctx=freshContext(),ctrl=new AbortController();
    await assert.rejects(runGraph({ctx,pack,signal:ctrl.signal,
      gateway:async()=>calls(++requests,ask),clarify:()=>act(ctx,ctrl)}),error);
    assert.equal(requests,1)
  }
});

test('request IDs, repetition guards and tool budgets persist across checkpoints',async()=>{
  const read=['get_match_state',{}],invalid=['get_match_state',{sql:'x'}];
  const batch=Array.from({length:7},(_,i)=>['get_match_state',{include:['clock','roster','mode','events'].filter((_,j)=>(i+1)&(1<<j))}]);
  for(const [first,third,error] of [
    [calls(1,read),calls(1,read),/INVALID_CALL/],
    [calls(1,read,read),calls(3,read),/LOOP_DETECTED/],
    [calls(1,invalid),calls(3,invalid),/INVALID_ARGS/],
    [calls(1,...batch),calls(3,...batch),/BUDGET_EXHAUSTED/]
  ]){
    const script=[first,calls(2,ask),third,abstain];
    await assert.rejects(runGraph({ctx:freshContext(),pack,clarify:async()=>1,gateway:async()=>script.shift()}),error);
    assert.equal(script.length,1)
  }
});

test('the eighth model turn cannot buy another round by interrupting',async()=>{
  const ids=new Set();
  let n=0;
  await assert.rejects(runGraph({ctx:freshContext(),pack,
    clarify:async p=>{ids.add(p.questionId);return 1},
    gateway:async({round})=>{n++;return calls(round,[ask[0],{...ask[1],field:'需求'+round}])}
  }),/BUDGET_EXHAUSTED/);
  assert.equal(n,8);
  assert.equal(ids.size,8)
});

test('the same metered gateway accounts for both sides of the interruption',async t=>{
  const ctx=freshContext(),audit=new Audit(':memory:'),ctrl=new AbortController();
  t.after(()=>audit.db.close());
  let requests=0,pauses=0;
  const call=gateway({ctx,audit,settings:{...defaults(),agentConsent:true},key:'fixture',budgetId:'one',
    signal:ctrl.signal,emit:()=>{},request:async()=>{
      requests++;
      return {ok:true,json:async()=>({usage:{total_tokens:31999},choices:[{message:calls(1,ask)}]})}
    }});
  await assert.rejects(runGraph({ctx,pack,gateway:call,clarify:async()=>{pauses++;return 1}}),/BUDGET_EXHAUSTED/);
  assert.deepEqual([requests,pauses,audit.book('one').calls,audit.book('one').tokens],[1,1,1,31999])
});

test('worker accepts only the outstanding run and question, consuming the answer once',{timeout:12000},async t=>{
  // Use a separate Node worker as the Electron parentPort bridge. No game or credentials.
  const url=new URL('../app/agent/worker.mjs',import.meta.url);
  const bootstrap=`import {parentPort} from 'node:worker_threads';
    process.parentPort={postMessage:v=>parentPort.postMessage(v),on:(event,fn)=>parentPort.on(event,data=>fn({data}))};
    await import(${JSON.stringify(url.href)});`;
  const worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(bootstrap)));
  t.after(()=>worker.terminate());
  const ctx=freshContext(),requests=[];
  const done=new Promise((resolve,reject)=>{
    worker.on('error',reject);
    worker.on('message',({type,data})=>{
      if(type==='model'){
        requests.push(data);
        worker.postMessage({type:'result',data:data.round===1?calls(1,ask):abstain})
      }else if(type==='pause'){
        const good={runId:ctx.runId,questionId:data.questionId,index:0};
        for(const answer of [{...good,runId:'old',index:1},{...good,questionId:'old',index:1},
          {...good,index:4},good,{...good,index:1}])worker.postMessage({type:'resume',data:answer})
      }else if(type==='done')resolve(data);
      else if(type==='error')reject(Error(data))
    })
  });
  worker.postMessage({ctx,engine:'graph'});
  assert.equal((await done).status,'abstained');
  assert.equal(requests.length,2);
  assert.equal(replies(requests[1].messages).at(-1).data.noActive,true)
});
