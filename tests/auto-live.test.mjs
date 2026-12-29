import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {AutoSchedule} from '../app/agent/auto-schedule.mjs';
import {AutoWorker} from '../app/agent/auto-worker.mjs';
import {Controller} from '../app/agent/controller.mjs';
import {LastAdvice} from '../app/agent/panel.mjs';
import {exportMetrics} from '../app/agent/export.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {Audit,gateway} from '../app/agent/gateway.mjs';
import {Session,defaults} from '../app/session.mjs';

const pack=readSeed(),lib=pack.lib;
const snapshot=()=>({mode:'standard',version:lib.version,tick:12,sec:360,at:Date.now(),players:[
  {slot:1,hero:1,team:2,items:[],levels:[0,1,2,3]},
  {slot:2,hero:20,team:3,items:[],levels:[0,1,2,3]}
]});
function child(){
  return Object.assign(new EventEmitter(),{
    sent:[],kill(){this.killed=true},postMessage(m){this.sent.push(m)},
    answer(type,data,runId){this.emit('message',{type,data,runId})}
  })
}
function fixture(t){
  const settings={...defaults(),agentConsent:true,auto:true};
  let agent;
  const session=new Session(lib,[],{settings,profiles:{}},()=>agent?.reset());
  session.slot=1;session.ingestObservation(snapshot());
  const workers=[],logs=[];
  const audit={log:(runId,event,data)=>logs.push({runId,event,...data})};
  agent=new Controller({session,seed:pack,pack:()=>pack,audit,push:()=>{},key:()=>'local-fixture',
    fork:()=>{const w=child();workers.push(w);return w}});
  t.after(()=>{agent.reset();agent.autoWorker.stop()});
  const start=()=>{assert.equal(agent.start('recommend','自动建议','auto'),true);return agent.state.runId};
  return {settings,session,agent,workers,logs,start}
}

test('burst debounce runs once per observed revision and a new publication expires independently',t=>{
  let now=0;
  const {session:s}=fixture(t),a=new AutoSchedule(()=>{},()=>now);
  t.after(()=>a.reset());
  assert.ok(!a.due(s));now=130;
  s.revision++;assert.ok(!a.due(s));
  now=180;assert.ok(!a.due(s));now=310;
  assert.ok(a.due(s));s.snapshot.tick++;assert.ok(!a.due(s));
  s.serial++;assert.ok(!a.due(s));now+=180;assert.ok(a.due(s));
  s.snapshot.mode='draft';s.epoch++;assert.ok(a.due(s));assert.ok(!a.due(s))
});
test('temporary errors allow only one retry and only after backoff and another live tick',t=>{
  let now=0;
  const {session:s}=fixture(t),a=new AutoSchedule(()=>{},()=>now);
  t.after(()=>a.reset());
  for(const code of ['NETWORK','TIMEOUT','HTTP_503','HTTP_429']){
    a.reset();assert.ok(!a.due(s));now+=180;assert.ok(a.due(s));
    a.ended(code,{requested:true});
    now+=code==='HTTP_429'?29999:2999;assert.ok(!a.due(s));
    now++;assert.ok(!a.due(s));s.snapshot.tick++;assert.ok(a.due(s));
    a.ended(code,{requested:true});now+=90000;s.snapshot.tick++;assert.ok(!a.due(s))
  }
  for(const code of ['CANCELLED','HTTP_401','BUDGET_EXHAUSTED','INVALID_EVIDENCE','WORKER_EXIT','BACKEND_EXIT']){
    a.reset();assert.ok(!a.due(s));now+=180;assert.ok(a.due(s));
    a.ended(code,{requested:true});s.snapshot.tick++;now+=90000;assert.ok(!a.due(s))
  }
});
test('a server rate limit survives an inventory change and stays charged against the match budget',async t=>{
  const {session:s,settings}=fixture(t),audit=new Audit(':memory:');
  t.after(()=>audit.db.close());
  let now=0;
  const a=new AutoSchedule(()=>{},()=>now);
  t.after(()=>a.reset());
  const call=gateway({audit,budgetId:'one',settings,key:'fixture',ctx:{task:'recommend',coach:true,expiresAt:Date.now()+20000},
    signal:new AbortController().signal,emit:()=>{},request:async()=>new Response(null,{status:429,headers:{'Retry-After':'62'}})});
  assert.ok(!a.due(s));now=180;assert.ok(a.due(s));
  await assert.rejects(call({messages:[],tools:[],round:1}),e=>{
    a.ended(e.message,e);return e.message==='HTTP_429'&&e.retryAfterMs===62000
  });
  assert.equal(audit.book('one').pending,1);
  s.revision++;a.reset();assert.ok(!a.due(s));now+=61999;assert.ok(!a.due(s));now++;assert.ok(a.due(s))
});
test('preheated worker is reused without inheriting a previous reply or stale tool event',async t=>{
  const {agent,start,workers,logs}=fixture(t);
  const ready=agent.warmAuto(),worker=workers[0];
  assert.deepEqual(worker.sent,[{type:'warm'}]);
  worker.answer('ready');await ready;
  const first=start();await Promise.resolve();
  assert.equal(worker.sent[1].engine,'graph');
  worker.answer('done',{status:'abstained',reason:'信息不足'},first);
  assert.equal(worker.listenerCount('message'),0);
  const second=start();await Promise.resolve();
  assert.notEqual(first,second);assert.equal(workers.length,1);
  worker.answer('event',{event:'bad',detail:{}},first);worker.answer('error','STALE_STATE',first);
  assert.equal(agent.state.busy,true);assert.ok(!logs.some(x=>x.event==='bad'));
  worker.answer('pause',{},second);
  assert.equal(agent.state.code,'INVALID_RESPONSE');assert.ok(!agent.pending);assert.ok(worker.killed);
  assert.deepEqual(logs.filter(x=>x.event==='run.started').map(e=>e.workerReused),[false,true])
});
test('a cold worker failure uses the fallback once before the first model call',async t=>{
  const {start,agent,workers,logs}=fixture(t);
  start();workers[0].answer('unavailable');await Promise.resolve();
  assert.ok(workers[0].killed);assert.equal(workers[1].sent[0].engine,'legacy');
  assert.equal(logs.filter(e=>e.event==='run.started'&&e.fallback).length,1);
  workers[1].emit('exit',1);assert.equal(agent.state.code,'WORKER_EXIT');assert.equal(workers.length,2)
});
test('warmup timeout releases the waiting request and blocks an immediate respawn',async()=>{
  const worker=child(),pool=new AutoWorker(()=>worker,15);
  assert.equal(await pool.warm(),null);assert.ok(worker.killed);
  assert.equal(await pool.warm(),null);assert.equal(worker.sent.length,1)
});
test('revocation before ready cannot dispatch and manual fallback never starts the graph',async t=>{
  const {start,agent,settings,workers,session}=fixture(t);
  start();settings.agentConsent=false;session.revoke();workers[0].answer('ready');await Promise.resolve();
  assert.ok(!agent.active);assert.equal(workers[0].sent.length,1);
  settings.autoEngine='legacy';settings.agentConsent=true;agent.autoWorker.stop();
  assert.equal(agent.warmAuto(),undefined);
  start();assert.equal(workers[1].sent[0].engine,'legacy');assert.equal(settings.engine,'graph')
});
test('only inventory changes on a manually focused opponent invalidate a live build',t=>{
  const {session:s}=fixture(t);
  const frame=snapshot(),enemy=frame.players[1],before=s.revision;
  enemy.items=[805079544];s.ingestObservation(frame);assert.equal(s.revision,before);
  s.focusEnemy={slot:2,hero:20};s.refresh();
  enemy.kills=7;s.ingestObservation(frame);assert.equal(s.revision,before+1);
  enemy.items.push(1378931225);s.ingestObservation(frame);assert.equal(s.revision,before+2);
  enemy.items.reverse();s.ingestObservation(frame);assert.equal(s.revision,before+2)
});
test('a past HUD cannot outlive a purchase, skill change, expiry, switch or skill-only result',()=>{
  const h=new LastAdvice(),card={runId:'x',cards:[{id:42}],skill:'1'},me={items:[],levels:[0,1,1,1]};
  for(const player of [{...me,items:[42]},{...me,levels:[1,1,1,1]}]){
    h.show(card,'','scope',me);
    assert.equal(h.show(null,'更新','scope',player),null)
  }
  h.show(card,'','scope',me,Date.now()-1);
  assert.equal(h.show(null,'暂停','scope',me),null);
  h.show(card,'','scope',me);
  assert.equal(h.show(null,'',null,me),null);
  h.show(card,'','scope',me);
  assert.equal(h.show({cards:[],skill:'2'},'同步','scope',me).skill,'2');
  assert.equal(h.show(null,'等待','scope',me),null)
});
test('graph metrics only include recognized steps and bounded worker timings',()=>{
  const rows=exportMetrics([
    {event:'run.started',runId:'one',workerWaitMs:300000,workerReused:true},
    {event:'graph.completed',runId:'one',nodes:['model','private']},
    {event:'graph.completed',runId:'two',nodes:['model','repair','submit']}
  ]).events;
  assert.ok(rows[0].workerReused);assert.equal(rows[0].workerWaitMs,undefined);
  assert.equal(rows[1].nodes,undefined);assert.equal(rows[2].nodes.length,3)
});

test('auto retry needs a newer tick and the backend must have exited before any model request',t=>{
  const {session}=fixture(t);
  let now=0;
  const schedule=new AutoSchedule(()=>{},()=>now);
  t.after(()=>schedule.reset());
  assert.equal(schedule.due(session),false);
  now=180;assert.equal(schedule.due(session),true);
  schedule.ended('BACKEND_EXIT',{requested:false});
  now+=3000;assert.equal(schedule.due(session),false);
  session.snapshot.tick++;assert.equal(schedule.due(session),true);
  schedule.ended('BACKEND_EXIT',{requested:false});
  now+=3000;session.snapshot.tick++;assert.equal(schedule.due(session),false)
});

test('Python warmup backoff does not block an explicit switch to the JS graph',async t=>{
  const workers=[],pool=new AutoWorker(()=>{const w=child();workers.push(w);return w});
  t.after(()=>pool.stop());
  const ready=pool.warm();
  workers[0].answer('unavailable');
  assert.equal(await ready,null);
  assert.equal(await pool.warm(),null);
  const compatibility=pool.warm(true);
  assert.deepEqual(workers[1].sent,[{type:'warm',jsOnly:true}]);
  workers[1].answer('ready');
  assert.equal((await compatibility).child,workers[1]);
  assert.equal(await pool.warm(false),null);
  assert(workers[1].killed)
});
