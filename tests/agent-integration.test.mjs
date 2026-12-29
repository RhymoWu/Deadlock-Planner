import test from 'node:test';
import assert from 'node:assert/strict';
import {Session,defaults} from '../app/session.mjs';
import {fixtureRun} from './agent/phase1.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {context,checkText} from '../app/agent/policy.mjs';
import {Audit,gateway} from '../app/agent/gateway.mjs';
import {sync} from '../app/knowledge/updates.mjs';
import {registry} from '../app/agent/contracts.mjs';
const {lib}=readSeed();
const session=()=>new Session(lib,[],{settings:{...defaults(),agentConsent:true},profiles:{}},()=>{},'demo');
const decline={kind:'abstain',reason:'缺少交火证据'};
test('a model can compare its own paths without accessing baseline scores',async()=>{
  const s=session();
  const out=await fixtureRun(s,'recommend','不要主动装',[
    [['get_match_state',{include:['clock','mode']}],['get_player_build',{slot:'self',includeSkills:true}]],
    rows=>{
      assert.equal(rows[1].data.cashVerified,false);
      const {buildRef}=rows[1].data;
      return [['search_build_paths',{buildRef,candidateIds:[1378931225,805079544,3399065363],requiredTags:[],forbiddenTags:[],depth:2,limit:6,orderBy:'cost'}],
        ['simulate_purchase',{buildRef,itemIds:[805079544]}]]
    },
    rows=>{
      const paths=rows[2].data.rows;
      assert.equal(paths.length,4);assert.equal(paths[0].listTotal,800);
      assert.ok(paths.every(p=>p.steps.every(i=>i.id!==1378931225)));
      return [['compare_builds',{pathRefs:[paths[0].pathRef,rows[3].data.pathRef],metrics:['slots','cost']}]]
    },
    rows=>{assert.equal(rows[4].data.rows.length,2);assert.doesNotMatch(JSON.stringify(rows),/weights|greedy|score/);return decline}
  ]);
  assert.equal(out.result.status,'abstained');assert.deepEqual(s.me.items,[])
});
test('public statistics and update tasks cannot access player tools',async()=>{
  const s=session();
  for(const task of ['qa','update'])assert.ok(registry(task).every(t=>['search_item_knowledge','get_item_statistics','check_deadlock_updates'].includes(t.name)));
  const h=lib.heroes[1],id=+Object.keys(h.phases[0])[0];
  await fixtureRun(s,'qa','历史数据',[[['get_item_statistics',{heroId:h.id,itemIds:[id],phase:0}]],rows=>{
    assert.ok(rows[0].data.hits[0].samples);return decline
  }]);
  const r=await fixtureRun(s,'update','查更新',[[['check_deadlock_updates',{action:'check_and_sync'}]],rows=>({
    kind:'answer',text:'目录尚未到齐',evidenceIds:rows[0].evidenceIds
  })]);
  assert.equal(r.result.status,'answered');assert.deepEqual(s.decisions,{})
});
test('a late request is still billed after cancellation',async()=>{
  const s=session(),ctx=context(s,'recommend',''),audit=new Audit(':memory:'),ctrl=new AbortController();
  const call=gateway({ctx,settings:s.store.settings,key:'fake',audit,budgetId:'x',signal:ctrl.signal,
    emit:(event,d)=>audit.log(ctx.runId,event,d),request:async()=>{
      ctrl.abort();return {ok:true,json:async()=>({usage:{total_tokens:372,prompt_tokens:360,completion_tokens:12}})}
    }});
  await assert.rejects(call({messages:[],tools:[],round:1}),/CANCELLED/);
  assert.equal(audit.book('x').tokens,372);assert.equal(audit.book('x').pending,0);audit.db.close()
});
test('an unauthorized personal question cannot be answered through QA',async()=>{
  await assert.rejects(fixtureRun(session(),'qa','下一件买什么？',[[['get_player_build',{slot:'self',includeSkills:false}]]]),/NOT_ALLOWED/);
  assert.equal(checkText('武器防护是主动装备',[{field:'item',name:'武器防护',active:false}]),'WRONG_ACTIVE');
  assert.equal(checkText('铜皮铁骨需 1600 魂',[{field:'item',name:'铜皮铁骨',cost:3200}]),'WRONG_PRICE')
});
test('manual confirmation expires even in paused replay',()=>{
  const s=session();s.confirm(['01'],0,5);s.overrides.at-=16000;s.expire();
  assert.equal(s.snapshot.ap,null);assert.equal(s.intel.threats.length,1);
  s.overrides.at-=90000;s.expire();assert.equal(s.intel.threats.length,0)
});
test('Retry-After applies to subsequent manual attempts',async()=>{
  const values=new Map(),store={set:(k,v)=>values.set(k,v),get:k=>values.get(k),active:()=>({lib})};
  let n=0;
  const opts={force:true,now:10,notices:async()=>[],assets:async()=>{n++;throw Object.assign(Error('HTTP_429'),{retry:900000,status:429})}};
  const job=await sync(store,{version:6965},opts);
  assert.equal(job.nextRetryAt,900010);
  assert.equal((await sync(store,{version:6965},opts)).jobId,job.jobId);assert.equal(n,1)
});
