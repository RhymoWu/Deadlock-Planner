import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Meter, limits, endpoint, model, inspectRequest, summarizePairs,
  benchmarkMode, pairLabels, scenarioFingerprint} from '../scripts/deepseek-pairs.mjs';

test('shared live budget accounts for both lanes, including pending reservations',()=>{
  const journal=[];
  const meter=new Meter(b=>journal.push({...b}));
  const finish=meter.reserve(2000,650);
  assert.deepEqual(journal[0],{calls:1,confirmed:0,pending:1,reserved:2778,tokens:0});
  assert.deepEqual(finish({total_tokens:987,prompt_tokens:947,completion_tokens:40,prompt_cache_hit_tokens:512}),
    {input:947,output:40,tokens:987,hit:512,miss:null});
  assert.throws(()=>finish({total_tokens:987}),/DUPLICATE_RECEIPT/);
  const unconfirmed=meter.reserve(1024,650);
  assert.throws(()=>unconfirmed({}),/MISSING_USAGE/);
  assert.equal(meter.book.tokens,987);
  assert.equal(meter.book.reserved,1802);
  assert.equal(meter.book.pending,1);
  assert.throws(()=>meter.reserve(limits.tokens-987-1802-128-650+1,650),/GLOBAL_BUDGET/);
  assert.equal(meter.book.calls,2);
  for(let i=2;i<limits.calls;i++) meter.reserve(10,650)({total_tokens:3});
  assert.throws(()=>meter.reserve(10,650),/GLOBAL_BUDGET/);
  assert.equal(meter.book.calls,60);
});

test('guard fixes model, endpoint and parameters and rejects embedded identity data',()=>{
  const body={model,max_tokens:650,temperature:0,thinking:{type:'disabled'},messages:[],tools:[]};
  const opts={method:'POST',redirect:'error',body:JSON.stringify(body)};
  assert.deepEqual(inspectRequest(endpoint,opts),body);
  assert.throws(()=>inspectRequest(endpoint+'.invalid',opts),/UNEXPECTED_ENDPOINT/);
  assert.throws(()=>inspectRequest(endpoint,{...opts,redirect:'follow'}),/UNEXPECTED_ENDPOINT/);
  for (const patch of [{model:'other'},{temperature:.5},{thinking:{type:'enabled'}},{max_tokens:2000},
    {messages:[{content:JSON.stringify({account_id:1234})}]},{messages:[{content:JSON.stringify({steamId:1234})}]}])
    assert.throws(()=>inspectRequest(endpoint,{...opts,body:JSON.stringify({...body,...patch})}),/UNEXPECTED_BODY/);
});

test('live summaries separate full-pair deltas from all-request usage and failed attempts',()=>{
  const row=(engine,hudMs,tokens)=>({engine,hudMs,tokens,code:'published',calls:1,requests:[{tokens}],
    quality:{legal:true,itemIds:[4,5,6],skillSlot:2,focusNamed:null}});
  const valid={sameInput:true,sameFirstRequest:true,legacy:row('legacy',100,1000),graph:row('graph',92,1030)};
  const fail={...valid,graph:{...row('graph',null,100),code:'TIMEOUT'}};
  const mismatch={...valid,sameFirstRequest:false};
  const fallback={...valid,graph:row('legacy',8,10)};
  const incomplete={legacy:valid.legacy};
  const summary=summarizePairs([valid,fail,mismatch,fallback,incomplete],true);
  assert.equal(summary.paired,1);
  assert.equal(summary.graph.attempted,4);
  assert.equal(summary.graph.published,2);
  assert.equal(summary.graph.confirmedTokens,2170);
  assert.equal(summary.legacy.confirmedTokens,5000);
  assert.equal(summary.graphMinusLegacy.hudMs.p50,-8);
  assert.equal(summary.graphMinusLegacy.tokens.p50,30);
  assert.equal(summary.graph.quality.focusNamed.n,0);
  assert.equal(summary.sameSkill.mean,1);
  assert.equal(summary.graphMinusLegacy.hit.n,0);
  const check=summarizePairs([valid],false);
  assert.ok(!('tokens' in check.graph)&&!('quality' in check.graph)&&!('sameFirst' in check));
});

test('optimized mode has distinct lanes and requires an unambiguous live flag for paid transport',()=>{
  assert.deepEqual(pairLabels(false),['legacy','graph']);
  assert.deepEqual(pairLabels(true),['graph','optimized']);
  for (const args of [[],['--optimized'],['--history'],['--optimized','--history'],['--check','--optimized']]) {
    const mode=benchmarkMode(args);
    assert.equal(mode.valid,true);
    assert.equal(mode.live,false);
    assert.equal(mode.history,args.includes('--history'));
    assert.equal(mode.optimized,args.includes('--optimized'));
  }
  for (const args of [['--live'],['--live','--optimized'],['--optimized','--live']])
    assert.equal(benchmarkMode(args).live,true);
  for (const args of [['--live','--live'],['--live','--history'],['--live','--bad'],
    ['--optimized','--optimized','--live'],['--check','--optimized','--live']]) {
    assert.equal(benchmarkMode(args).valid,false);
    assert.equal(benchmarkMode(args).live,false);
  }
});

test('scenario comparison permits prompt and gear encoding changes but catches different choices or game state',()=>{
  const raw={task:'recommend',mode:'standard',gameSec:300,heroId:1,slot:1,
    skills:[[0,'A',1,'text','old']],skillSlots:[0],items:[['i1','防护','绿',500,'brief']],
    battle:{roster:Array.from({length:12},(_,i)=>({slot:i+1,hero:i,items:['护盾'],net:1000}))}};
  const id=input=>scenarioFingerprint({messages:[{role:'system'},{role:'user',content:JSON.stringify(input)}]});
  const compact=structuredClone(raw);
  compact.battle.gearByIndex=['护盾'];
  for (const p of compact.battle.roster) p.items=[0];
  compact.skills[0][4]='new';
  compact.items[0][4]='';
  assert.equal(id(raw),id(compact));
  for (const edit of [x=>x.gameSec++, x=>x.heroId++, x=>x.skills[0][2]++, x=>x.skillSlots.pop(),
    x=>x.items[0][1]='变更', x=>x.items[0][3]++, x=>x.battle.roster[11].net++,
    x=>x.battle.gearByIndex[0]='其他',x=>x.noActive=true]) {
    const altered=structuredClone(compact);
    edit(altered);
    assert.notEqual(id(raw),id(altered));
  }
  compact.battle.gearByIndex=[];
  assert.throws(()=>id(compact),/UNEXPECTED_SCENARIO/);
});

test('both optimized lanes run graph, with one local submit and pairing on input plus scenario',()=>{
  const row=(localSubmission,hudMs,calls,bytes)=>({engine:'graph',code:'published',localSubmission,
    hudMs,calls,bytes,requests:[],quality:{legal:true,itemIds:[4,5,6],skillSlot:2}});
  const pair={sameInput:true,sameFirstRequest:false,sameScenario:true,
    graph:row(false,3000,3,70000),optimized:row(true,2100,2,60500)};
  const other=patch=>({...pair,optimized:{...pair.optimized,...patch}});
  const report=summarizePairs([pair,{...pair,sameScenario:false},{...pair,sameInput:false},
    other({engine:'legacy'}),other({localSubmission:false}),other({code:'TIMEOUT'}),
    {...pair,graph:{...pair.graph,localSubmission:true}}],false,true);
  assert.equal(report.paired,1);
  assert.equal(report.optimizedMinusGraph.hudMs.p50,-900);
  assert.equal(report.optimizedMinusGraph.calls.p50,-1);
  assert.equal(report.optimizedMinusGraph.bytes.p50,-9500);
  assert.ok(!('tokens' in report.optimized));
  assert.equal(summarizePairs([pair],true,true).sameSkill.mean,1);
});
