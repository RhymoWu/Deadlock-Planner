import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {LongMemory} from '../app/agent/long-memory.mjs';

const frame={profile:1,matchId:'111000876',hero:7,mode:'standard',gameSec:100};
const feedback={...frame,runId:'recommendation-1',itemId:103,value:-1};
const day=86400000,start=1800000000000;
function local(t){
  let at=start;
  const memory=new LongMemory(':memory:',{now:()=>at});
  t.after(()=>memory.close());
  return {memory,advance:days=>at+=days*day}
}

test('only changes after the first known item and skill baselines enter the model at settlement',t=>{
  const {memory:m}=local(t);
  assert.equal(m.observe({...frame,items:null,levels:[null,null,null,null]}),false);
  assert.ok(m.observe({...frame,items:null,levels:[0,-1,null,1]}));
  assert.ok(m.observe({...frame,items:[101,102],levels:[0,-1,1,1]}));
  assert.equal(m.observe({...frame,items:[102,101],levels:[0,-1,1,1]}),false);
  assert.equal(m.observe({...frame,items:[],levels:[null,-1,null,0]}),false);
  assert.ok(m.observe({...frame,gameSec:539,tick:500,items:[101,103],levels:[0,0,1,3]}));
  assert.equal(m.observe({...frame,gameSec:538,tick:499,items:[104]}),false);
  assert.equal(m.observe({...frame,gameSec:539,tick:501,items:[103,102]}),false);
  assert.ok(m.observe({...frame,gameSec:540,items:[103,0xffffffff],levels:[1,0,1,3]}));
  assert.equal(m.recall(frame),null);
  assert.ok(m.finish(frame));
  assert.deepEqual(m.stats(1),{matches:1,pending:0,votes:0});
  const early=m.recall(frame);
  assert.deepEqual(early.items.map(i=>i.id),[103]);
  assert.deepEqual(early.skills.map(s=>s.slot),[3,1]);
  assert.ok(early.skills[0].score>early.skills[1].score);
  const mid=m.recall({...frame,gameSec:540});
  assert.deepEqual(mid.items.map(i=>i.id),[0xffffffff]);
  assert.deepEqual(mid.skills.map(s=>s.slot),[0]);
  assert.deepEqual(m.recall({...frame,allowedIds:[101]}).items,[]);
  assert.equal(m.recall({...frame,gameSec:1200}),null);
  assert.equal(m.finish(frame),false);
  assert.equal(m.observe({...frame,items:[104]}),false);
  assert.equal(m.vote(feedback),false);
  assert.deepEqual(m.recall(frame),early)
});

test('interrupted match resumes from disk and settles once when the next match is confirmed',t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'planner-本地 记忆-'));
  const file=join(dir,'personal.sqlite');
  const initial={...frame,profile:'PRIVATE-ACCOUNT-105713',matchId:'PRIVATE-MATCH-207635',items:[101]};
  let m=new LongMemory(file);
  t.after(()=>{
    m.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
  });
  assert.ok(m.observe(initial));
  assert.ok(m.observe({...initial,items:[101,102],levels:[2,1,1,0]}));
  assert.ok(m.vote({...feedback,...initial,runId:'PRIVATE-RUN-ID-684932'}));
  m.close();
  const data=fs.readFileSync(file);
  for(const secret of [initial.profile,initial.matchId,'PRIVATE-RUN-ID-684932']){
    assert.equal(data.includes(secret),false);
    assert.equal(data.includes(Buffer.from(secret,'utf16le')),false)
  }
  m=new LongMemory(file);
  assert.equal(m.observe({...initial,items:[101,102]}),false);
  assert.ok(m.observe({...initial,items:[102,104],levels:[2,1,1,1]}));
  assert.deepEqual(m.stats(initial.profile),{matches:0,pending:1,votes:1});
  assert.deepEqual(m.recall(initial).items.map(i=>i.id),[103]);
  assert.ok(m.observe({...initial,matchId:'new'}));
  assert.equal(m.finish(initial),false);
  assert.equal(m.observe(initial),false);
  assert.deepEqual(m.stats(initial.profile),{matches:1,pending:1,votes:1});
  assert.deepEqual(m.recall(initial).items.map(i=>i.id).sort(),[102,103,104]);
  assert.deepEqual(m.recall(initial).skills.map(s=>s.slot),[3])
});

test('profile, mode and hero guards isolate learning, reset, feedback and pending matches',t=>{
  const {memory:m}=local(t);
  for(const invalid of [{hero:0},{profile:''},{matchId:null},{gameSec:null},{gameSec:-1},{mode:'draft'}]){
    assert.equal(m.observe({...frame,items:[],...invalid}),false);
    assert.equal(m.vote({...feedback,...invalid}),false)
  }
  for(const invalid of [{itemId:0},{itemId:'103'},{runId:''},{value:2}])assert.equal(m.vote({...feedback,...invalid}),false);
  assert.ok(m.observe({...frame,items:[]}));
  assert.equal(m.observe({...frame,hero:8,items:[104]}),false);
  assert.equal(m.vote({...feedback,hero:8}),false);
  assert.ok(m.vote(feedback));
  assert.equal(m.recall({...frame,profile:2}),null);
  assert.equal(m.recall({...frame,hero:8}),null);
  assert.equal(m.recall({...frame,mode:'draft'}),null);
  assert.ok(m.vote({...feedback,profile:2,value:1}));
  assert.ok(m.observe({...frame,items:[104]}));
  assert.ok(m.finish(frame));
  assert.ok(m.clear(1));
  assert.equal(m.recall(frame),null);
  assert.deepEqual(m.stats(1),{matches:0,pending:0,votes:0});
  assert.deepEqual(m.recent(1),[]);
  assert.deepEqual(m.stats(2),{matches:0,pending:1,votes:1});
  assert.ok(m.recall({...frame,profile:2}).items[0].score>0);
  assert.ok(m.clear(2));
  assert.equal(m.finish({...frame,profile:2}),false)
});

test('sparse choices shrink, repeated purchases reinforce, explicit dislike dominates habit and stale evidence fades',t=>{
  const {memory:m,advance}=local(t);
  const train=matchId=>{
    const state={...frame,matchId};
    m.observe({...state,items:[]});
    m.observe({...state,items:[103]});
    m.finish(state);
    return m.recall(frame).items[0]
  };
  const once=train(1);
  assert.ok(once.score>0&&once.score<0.2);
  for(let i=2;i<10;i++)train(i);
  const many=train(10);
  assert.ok(many.score>once.score&&many.confidence>once.confidence&&many.confidence<1);
  assert.ok(m.vote(feedback));
  const disliked=m.recall(frame).items[0];
  assert.ok(disliked.score<0&&disliked.score>=-1&&disliked.confidence>many.confidence);
  assert.equal(m.vote(feedback),false);
  assert.equal(m.stats(1).votes,1);
  assert.ok(m.undo(1));
  assert.equal(m.undo(1),false);
  assert.deepEqual(m.recall(frame).items[0],many);
  advance(45);
  assert.ok(m.recall(frame).items[0].score<many.score);
  advance(365);
  assert.equal(m.recall(frame),null)
});

test('feedback uses the recommendation ID, ranks current stage first, limits recall and supports undo after settlement',t=>{
  const {memory:m}=local(t);
  assert.ok(m.vote(feedback));
  const later=m.recall({...frame,gameSec:1800}).items[0];
  assert.ok(later.score<0&&later.score>m.recall(frame).items[0].score);
  for(let i=1;i<=11;i++)assert.ok(m.vote({...feedback,itemId:i,value:1}));
  assert.equal(m.recent(1).length,10);
  assert.deepEqual(m.recent(1)[0],{hero:7,id:11,vote:1,at:start});
  assert.equal(m.recall(frame).items.length,6);
  assert.equal(m.recall(frame).items[0].id,103);
  assert.equal(m.recall({...frame,allowedIds:[]}),null);
  assert.deepEqual(m.recall({...frame,allowedIds:new Set([10])}).items.map(i=>i.id),[10]);
  assert.ok(m.finish(frame));
  assert.ok(m.undo(1));
  assert.equal(m.recall({...frame,allowedIds:[11]}),null);
  assert.equal(m.recent(1)[0].id,10)
});

test('changing the same recommendation replaces its last vote while a retry never resets age',t=>{
  const {memory:m,advance}=local(t);
  assert.ok(m.vote({...feedback,value:1}));
  assert.ok(m.vote({...feedback,itemId:101,value:1}));
  advance(1);
  assert.ok(m.vote(feedback));
  assert.deepEqual(m.recent(1),[{hero:7,id:103,vote:-1,at:start+day},{hero:7,id:101,vote:1,at:start}]);
  assert.equal(m.stats(1).votes,2);
  assert.equal(m.recall(frame).items[0].score,-0.5);
  advance(45);
  assert.equal(m.vote(feedback),false);
  assert.equal(m.recent(1)[0].at,start+day);
  assert.equal(m.recall(frame).items[0].score,-0.333);
  assert.ok(m.undo(1));
  assert.deepEqual(m.recent(1),[{hero:7,id:101,vote:1,at:start}]);
  assert.equal(m.recall({...frame,allowedIds:[103]}),null)
});

test('invalid actions never delete another profile, clear is repeatable and close tolerates shutdown twice',t=>{
  const {memory:m}=local(t);
  assert.ok(m.vote(feedback));
  for(const profile of [null,undefined,{},' ',NaN]){
    assert.equal(m.undo(profile),false);
    assert.equal(m.clear(profile),false);
    assert.equal(m.vote({...feedback,profile}),false);
    assert.deepEqual(m.recent(profile),[])
  }
  assert.equal(m.stats(1).votes,1);
  assert.ok(m.clear(1));
  assert.ok(m.clear(1));
  assert.equal(m.undo(1),false);
  m.close();
  m.close()
});
