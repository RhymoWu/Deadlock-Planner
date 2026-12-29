import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {Backend} from '../app/agent/python.mjs';
import {context} from '../app/agent/policy.mjs';
import {Session,defaults} from '../app/session.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {fixtures,scenario} from './agent/phase1.mjs';

const pack=readSeed();
let backend;
before(async()=>{
  backend=new Backend(pack);
  assert(await backend.ready,'Python 3.12 backend missing. Run uv sync --project backend --python 3.12 --locked');
});
after(()=>backend.close());
const run=opts=>backend.run({pack,...opts});
function session(source){
  return new Session(pack.lib,[],{settings:{...defaults(),auto:true,agentConsent:true},profiles:{}},()=>{},source)
}
const manual=()=>context(session('demo'),'recommend','下一件买什么？');
const draft=()=>context(session('draft'),'draft','选择当前牌面','auto');
function call(name,args={}){
  return {tool_calls:[{id:'c1',function:{name,arguments:JSON.stringify(args)}}]}
}
const decline={content:JSON.stringify({kind:'abstain',reason:'缺少证据'})};
const question=call('request_clarification',{field:'主动装备',question:'需要排除主动装备吗？',
  choices:['排除主动装备','允许主动装备'],allowUnknown:true});

test('Python forbids a model-initiated auto submit and clarification without entering a manual node',async()=>{
  for(const name of ['submit_recommendation','request_clarification']){
    let requests=0;
    await assert.rejects(run({ctx:draft(),gateway:()=>{requests++;return call(name)}}),/NOT_ALLOWED/);
    assert.equal(requests,1)
  }
  const ctx=manual();
  for(const [override,code] of [[{coach:true},/INVALID_TASK/],[{knowledgeId:'old'},/STALE_STATE/],[{expiresAt:0},/TIMEOUT/]]){
    await assert.rejects(run({ctx:{...ctx,...override},gateway:()=>assert.fail('unexpected request')}),code)
  }
});

test('Python resume checks the original snapshot, deadline, choice and cancellation before any new request',
  {timeout:6000},async()=>{
    for(const [act,error] of [
      [ctx=>{ctx.stateRevision++;return 0},/STALE_STATE/],
      [ctx=>{ctx.me.hero++;return 0},/STALE_STATE/],
      [ctx=>{ctx.expiresAt=0;return 0},/TIMEOUT/],
      [()=>false,/INVALID_ANSWER/],[()=>-1,/CANCELLED/],
      [(_,ctrl)=>{ctrl.abort();return new Promise(()=>{})},/CANCELLED/]
    ]){
      const ctx=manual(),ctrl=new AbortController();
      let requests=0;
      await assert.rejects(run({ctx,signal:ctrl.signal,clarify:()=>act(ctx,ctrl),
        gateway:()=>{requests++;return question}}),error);
      assert.equal(requests,1)
    }
    const paused=await run({ctx:manual(),gateway:()=>question});
    assert.equal(paused.status,'waiting_user');
    const ctx=manual();
    const result=await run({ctx,clarify:()=>0,gateway:({round})=>round===1?question:decline});
    assert.equal(result.status,'abstained');
    assert.equal(ctx.noActive,true)
  });

test('Python refreshes a replaced search index even with the same knowledge ID and restores the seed',async()=>{
  const name='巨型弹匣',row=pack.index.docs.find(d=>d.name===name);
  const lookup=async catalog=>{
    let excerpt;
    await run({ctx:draft(),pack:catalog,gateway:({round})=>round===1?
      call('search_item_knowledge',{query:name,scope:'item',topK:1}):decline,
      emit:(e,d)=>{if(e==='tool.completed')excerpt=d.result.data.hits[0]?.excerpt}});
    return excerpt
  };
  const initial=await lookup(pack);
  assert(initial?.includes(name));
  for(const excerpt of ['第一次刷新','第二次刷新']){
    assert.equal(await lookup({...pack,index:{docs:[{...row,excerpt}]}}),excerpt)
  }
  assert.equal(await lookup(pack),initial)
});

test('Python invalidates unavailable market data instead of reusing another run’s statistics',async()=>{
  const itemId=Object.values(pack.lib.items).find(i=>i.tier<=4).id;
  const heroId=Number(Object.keys(pack.lib.heroes)[0]);
  const market={start:1,end:2,hero:{[heroId]:[[itemId,99,300,150]]},base:{[itemId]:[300,150]}};
  const lookup=async data=>{
    let result;
    await run({ctx:context(session('demo'),'qa','购买时间？'),pack:{...pack,market:data},
      gateway:({round})=>round===1?call('get_item_statistics',{heroId,view:'timing'}):decline,
      emit:(e,d)=>{if(e==='tool.completed'||e==='tool.failed')result=d}});
    return result
  };
  assert.equal((await lookup(market)).result.data.hits[0].samples,300);
  assert.equal((await lookup(undefined)).code,'NO_STATISTICS')
});

test('Python completes desktop QA, build, skill, draft and repair fixtures',async()=>{
  for(const [id,q] of fixtures.filter(([id])=>['A01','A03','A05','B01','B02','B07','B08','D02','D04'].includes(id))){
    await scenario(id,q,{execute:opts=>run({...opts,pack})})
  }
});

test('a prewarmed worker exits when its idle Python child disappears',{timeout:15000},async t=>{
  const adapter=new URL('../app/agent/python.mjs',import.meta.url);
  const workerEntry=new URL('../app/agent/worker.mjs',import.meta.url);
  // Terminate only the isolated worker’s own test child after the actual ready signal.
  const bootstrap=`import {parentPort} from 'node:worker_threads';
    import {Backend} from ${JSON.stringify(adapter.href)};
    const proto=Backend.prototype;
    const message=proto.message;
    let child;
    proto.message=function(row){
      if(row.ready)child=this.child;
      return message.call(this,row)
    };
    process.parentPort={
      postMessage:m=>{parentPort.postMessage(m);if(m.type==='ready')child.kill()},
      on:(type,fn)=>parentPort.on(type,data=>fn({data}))
    };
    await import(${JSON.stringify(workerEntry.href)});`;
  const worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(bootstrap)));
  t.after(()=>worker.terminate());
  const ready=once(worker,'message'),exit=once(worker,'exit');
  worker.postMessage({type:'warm'});
  assert.equal((await ready)[0].type,'ready');
  assert.deepEqual(await exit,[1])
});
