import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {records,summarize} from '../scripts/historical-calls.mjs';

test('read-only historical calls retain complete rounds but only aggregates leave the report',t=>{
  const file=path.join(os.tmpdir(),'planner-trace-'+randomUUID()+'.sqlite');
  const db=new DatabaseSync(file);
  t.after(()=>fs.unlinkSync(file));
  try{
    db.exec('CREATE TABLE trace(seq INTEGER PRIMARY KEY, run TEXT, at INTEGER, body TEXT)');
    const insert=db.prepare('INSERT INTO trace(run,at,body) VALUES(?,?,?)');
    const add=(run,at,event,fields={})=>insert.run(run,at,JSON.stringify({runId:run,event,at,...fields}));
    const start={provider:'deepseek',model:'deepseek-v4-flash',source:'auto',task:'recommend',
      promptVersion:6,schemaVersion:6,question:'private-test',gameSec:310};
    add('private-test-a',100,'run.started',start);
    add('private-test-a',101,'model.requested',{round:1,reserve:2000});
    add('private-test-a',108,'model.completed',{round:1,used:125,pending:false,durationMs:7});
    add('private-test-a',109,'tool.started',{round:1,tool:'validate_plan',callId:'c1',args:{reason:'private-test'}});
    add('private-test-a',110,'plan.validated',{digest:'private-test',validationRef:'first'});
    add('private-test-a',111,'tool.completed',{round:1,tool:'validate_plan',callId:'c1'});
    add('private-test-a',112,'model.requested',{round:2,reserve:1500});
    add('private-test-a',116,'model.completed',{round:2,used:75,pending:false,durationMs:4});
    add('private-test-a',118,'decision.published',{decision:{kind:'build',routes:[{evidenceIds:['k1']}]}});
    add('private-test-a',119,'run.ended',{code:'published'});
    add('private-test-a',130,'overlay.frame',{sentAt:125});
    add('private-test-a',150,'overlay.frame',{sentAt:147});
    add('private-test-b',200,'run.started',start);
    add('private-test-b',201,'model.requested',{round:1,reserve:9000});
    add('private-test-b',202,'run.ended',{code:'STALE_STATE'});
    add('private-test-b',203,'model.failed',{round:1,pending:true});
    add('private-test-c',300,'run.started',{...start,schemaVersion:2});
    add('private-test-c',301,'model.requested',{round:1,reserve:7000});
    add('private-test-c',302,'model.completed',{round:1,used:7000,pending:true});
    add('private-test-d',400,'run.started',{...start,source:'user'});
    add('private-test-e',500,'run.started',{...start,provider:'other'});
    add('private-test-f',600,'run.started',{...start,task:'qa'})
  }finally{db.close()}
  const before=fs.statSync(file).mtimeMs;
  const result=records(file);
  assert.equal(fs.statSync(file).mtimeMs,before);
  assert.deepEqual(result.map(x=>x.at),[300,200,100]);
  const first=result.at(-1);
  assert.equal(first.rounds.length,2);
  assert.equal(first.rounds[0].tools[0].args.reason,'private-test');
  assert.equal(first.rounds[0].validations[0].validationRef,'first');
  assert.equal(first.overlay.at,130);
  const report=summarize(result);
  assert.doesNotMatch(JSON.stringify(report),/private-test/);
  assert.equal(report.groups.length,2);
  const current=report.groups.find(g=>g.schemaVersion===6);
  assert.equal(current.model,'deepseek-v4-flash');
  assert.equal(current.runs,2);
  assert.equal(current.calls.confirmedTokens,200);
  assert.equal(current.calls.unconfirmed,1);
  assert.equal(current.calls.tokensPerFullyBilledPublication.p95,200);
  assert.equal(current.hud.startToFirstFrameMs.p50,30);
  assert.equal(current.hud.publishToFirstFrameMs.p50,12);
  assert.equal(current.hud.publicationsWithFrame,1);
  assert.equal(current.checks.publishedWithLookupCitation,1);
  assert.equal(report.groups.find(g=>g.schemaVersion===2).calls.confirmedTokens,0)
});

test('the reader cannot create a missing database',()=>{
  const file=path.join(os.tmpdir(),'planner-missing-'+randomUUID()+'.sqlite');
  assert.throws(()=>records(file));
  assert.equal(fs.existsSync(file),false);
  assert.deepEqual(summarize([]),{runs:0,groups:[]})
});
