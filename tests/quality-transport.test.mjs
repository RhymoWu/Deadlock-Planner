import {test} from 'node:test';
import assert from 'node:assert/strict';
import {endpoint,model,limits,Meter} from '../scripts/deepseek-pairs.mjs';
import {inspectQualityRequest,mode,repairShape,replayPrefix,trials} from '../scripts/quality-transport.mjs';

test('only explicit full live mode increases the shared request budget',()=>{
  assert.deepEqual(mode([]),{live:false,cap:limits});
  assert.deepEqual(mode(['--check']),mode([]));
  assert.deepEqual(mode(['--live']),{live:true,cap:limits});
  assert.deepEqual(mode(['--live','--full']),{live:true,cap:{calls:240,tokens:2000000}});
  for(const args of [['--full'],['--live','--check'],['--live','--live'],['--cloud']])
    assert.throws(()=>mode(args),/BAD_FLAGS/);
  const cap={calls:2,tokens:900};
  const m=new Meter(undefined,cap);
  cap.calls=3;
  const settle=m.reserve(100,650);
  assert.throws(()=>m.reserve(1,1),/GLOBAL_BUDGET/);
  settle({total_tokens:20});
  m.reserve(100,650)({total_tokens:100});
  assert.throws(()=>m.reserve(1,1),/GLOBAL_BUDGET/);
  assert.equal(m.book.tokens,120);
  assert.throws(()=>new Meter(undefined,{calls:0,tokens:100}),/INVALID_BUDGET/);
});

const tool=(name='validate_plan',properties={reason:{}})=>({function:{name,parameters:{properties}}});
const body=(data,tools=[tool()])=>({model,temperature:0,max_tokens:650,thinking:{type:'disabled'},
  messages:[{content:'system'},{content:JSON.stringify(data)}],tools});
const inspect=(data,options={})=>inspectQualityRequest(endpoint,{
  method:'POST',redirect:'error',body:JSON.stringify(data),headers:{Authorization:'Bearer test-secret'},...options
},'test-secret');

test('only sanitized requests for a known tool set and the expected credential can be forwarded',()=>{
  const good=body({item:'a',fix:'b'});
  assert.deepEqual(inspect(good),good);
  assert.throws(()=>inspect(good,{headers:{}}),/UNEXPECTED_CONTENT/);
  for(const bad of [body({},[]),body({},[tool('submit_recommendation')]),body({validationRef:'x'}),
    body({sessionEpoch:3}),body({desc:'test-secret'}),body({desc:'76561191234567890'}),
    body({account_id:1}),body({nested:{inputDigest:'x'}})])
    assert.throws(()=>inspect(bad),/UNEXPECTED_(CONTENT|BODY)/);
});

test('historical calls are rebound, preserve usage for the graph only and cannot submit',()=>{
  const call=name=>({id:'old-id',function:{name,arguments:'{}'}});
  const sample={prefix:[{tool_calls:[call('get_item_statistics'),call('search_item_knowledge')]}],
    record:{rounds:[{completed:{used:231}}]}};
  const input=body({},[tool('get_item_statistics'),tool('search_item_knowledge')]);
  const q=replayPrefix(sample,0,input);
  assert.equal(q.usage.total_tokens,231);
  assert.deepEqual(q.choices[0].message.tool_calls.map(c=>c.id),['history_0_0','history_0_1']);
  assert.equal(sample.prefix[0].tool_calls[0].id,'old-id');
  assert.throws(()=>replayPrefix(sample,0,body({})),/HISTORY_MISMATCH/);
  sample.prefix[0].tool_calls=[call('submit_recommendation')];
  assert.throws(()=>replayPrefix(sample,0,body({},[tool('submit_recommendation')])),/HISTORY_MISMATCH/);
});

test('repair boundary must match the last failure and be a new, limited validation',()=>{
  const sample={code:'WRONG_EFFECT'};
  const events=['ALTERNATIVE_REASON',sample.code].map(code=>({event:'tool.failed',tool:'validate_plan',code}));
  const reason=body({item:'x',fix:'y'});
  const plan=body({retry:sample},[tool('validate_plan',{itemKeys:{},comparisons:{},reason:{}})]);
  assert.equal(repairShape(sample,reason,events),'reason');
  assert.equal(repairShape(sample,plan,events),'plan');
  assert.throws(()=>repairShape(sample,reason,events.slice(0,1)),/WRONG_CORRECTION/);
  assert.throws(()=>repairShape(sample,body({item:'x'}),events),/BAD_REPAIR_SHAPE/);
  assert.throws(()=>repairShape(sample,body({},[tool(),tool()]),events),/WRONG_CORRECTION/);
});

test('run every correction before balanced, independent pair trials',()=>{
  assert.deepEqual(trials([1,2],true),[['repair',1],['repair',2],['before',1],['after',1],['after',2],['before',2]]);
  assert.deepEqual(trials([1],false),[['before',1],['repair',1]]);
});
