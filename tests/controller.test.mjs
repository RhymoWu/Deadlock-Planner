import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {Controller} from '../app/agent/controller.mjs';
import {exportMetrics} from '../app/agent/export.mjs';
import {context,forbidsActive} from '../app/agent/policy.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {defaults,Session} from '../app/session.mjs';
import {scenario} from './agent/phase1.mjs';
import {run} from '../app/agent/runtime.mjs';

const pack=readSeed();
function create(t,engine='graph'){
  let agent;
  const workers=[],events=[];
  const settings={...defaults(),agentConsent:true,engine};
  const session=new Session(pack.lib,[],{settings,profiles:{}},()=>agent?.reset(),'demo');
  const fork=()=>{
    const worker=Object.assign(new EventEmitter(),{
      sent:[],postMessage(m){this.sent.push(structuredClone(m))},kill(){this.killed=true}
    });
    workers.push(worker);return worker
  };
  const audit={log:(runId,event,detail)=>events.push({runId,event,...detail})};
  agent=new Controller({session,seed:pack,pack:()=>pack,key:()=>'fixture-only',fork,push:()=>{},audit});
  t.after(()=>agent.reset());
  return {session,agent,workers,events}
}
const prompt={questionId:'first',field:'装备',question:'能用主动装备吗？',choices:['不用','能用']};
function pause({agent,workers}){
  assert.ok(agent.start('recommend','下一件'));
  const runId=agent.state.runId;
  workers.at(-1).emit('message',{type:'pause',data:{...prompt,runId}});
  assert.equal(agent.state.code,'waiting_user');
  return {runId,questionId:prompt.questionId,index:0}
}

test('only one matching answer reaches the paused worker and auto never interrupts it',t=>{
  const c=create(t),answer=pause(c),{agent,workers,session}=c;
  for(const extra of [{runId:'old'},{questionId:'old'},{index:2},{index:'0'}])
    assert.equal(agent.clarify({...answer,...extra}),false);
  assert.equal(agent.start('recommend','auto','auto'),false);
  assert.equal(agent.clarify(answer),true);
  assert.equal(agent.clarify(answer),false);
  assert.equal(session.noActive,true);
  assert.equal(workers.length,1);
  assert.deepEqual(workers[0].sent.slice(1),[{type:'resume',data:answer}]);
});
for(const reason of ['switch','revocation','expiry','worker exit','cancel','new task']){
  test('blocked late clarification after '+reason,t=>{
    const c=create(t),answer=pause(c),{agent,workers,session,events}=c;
    const worker=workers[0];
    switch(reason){
      case 'switch':session.select(session.current.players.find(p=>p.slot!==session.slot).slot);break;
      case 'revocation':session.store.settings.agentConsent=false;break;
      case 'expiry':agent.pending.expiresAt=0;agent.expirePending();break;
      case 'worker exit':worker.emit('exit',1);break;
      case 'cancel':agent.active.finish('CANCELLED');break;
      case 'new task':agent.start('recommend','再问');break
    }
    assert.equal(agent.clarify(answer),false);
    assert.ok(worker.killed);
    assert.equal(worker.sent.length,1);
    worker.emit('message',{type:'done',data:{status:'validated'}});
    assert.ok(!events.some(e=>e.event==='decision.published'));
    assert.deepEqual(session.decisions,{});
    assert.ok(!agent.pending)
  })
}

test('fallback starts another turn with the player constraint',t=>{
  const {agent,workers}=create(t,'legacy');
  agent.start('recommend','下一件');
  workers[0].emit('message',{type:'done',data:{...prompt,status:'waiting_user'}});
  const runId=agent.state.runId;
  assert.ok(agent.clarify({runId,questionId:prompt.questionId,index:0}));
  assert.ok(workers[0].killed);
  assert.equal(workers[1].sent[0].ctx.noActive,true);
  assert.notEqual(agent.state.runId,runId)
});
test('manual questions, auto advice and strategy share the active item restriction',t=>{
  const {session}=create(t);
  for(const q of ['不新增主动装','排除主动装备','只用被动','仅被动','不用主动装']){
    assert.ok(context(session,'recommend',q).noActive,q);
    session.source='live';session.snapshot.at=Date.now();
    assert.ok(context(session,'recommend',q,'auto').noActive,q);
    session.strategy={enabled:true,heroes:{},personal:q};
    assert.ok(context(session,'recommend','','auto').noActive,q);
    session.strategy=null
  }
  for(const q of ['不排除主动装备','允许主动','不用禁用主动','不要限制主动装备'])
    assert.equal(forbidsActive(q),false,q)
});
test('same citation ID cannot authenticate a substituted reference',async()=>{
  for(const field of ['excerpt','clientVersion','cost','missing']){
    await assert.rejects(scenario('B02','下一件',{execute:async options=>{
      const result=await run(options);
      if(field==='missing')result.evidence=[];
      else result.evidence[0][field]='changed';
      return result
    }}),/INVALID_VALIDATION/)
  }
});
test('desktop export drops arbitrary texts, raw IDs and unconfirmed token counts',()=>{
  const raw={runId:'private',question:'private',code:'private',node:'private',tool:'private',args:{text:'private'}};
  const out=exportMetrics([{...raw,event:'private'},{...raw,event:'model.completed',pending:true,used:450},
    {...raw,event:'model.completed',pending:false,used:79,elapsedMs:99999999}]);
  assert.doesNotMatch(JSON.stringify(out),/private|99999999|450/);
  assert.equal(out.runs,1);
  assert.equal(out.events.length,2);
  assert.equal(out.events[1].tokens,79)
});
