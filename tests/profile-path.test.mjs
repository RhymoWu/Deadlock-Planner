import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {existingProfile,historyFolder} from '../app/agent/profile-path.mjs';

test('Planner reuses existing 2.x settings and keeps 1.x archives separate',t=>{
  const base=fs.mkdtempSync(join(os.tmpdir(),'planner-profile-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const current=join(base,'deadlock-planner-v2');
  const previous=join(base,historyFolder+'-v2');
  const add=folder=>{
    fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(join(folder,'settings.json'),'{}');
  };
  add(join(base,historyFolder));
  assert.equal(existingProfile(base),current);
  fs.mkdirSync(current);
  add(previous);
  assert.equal(existingProfile(base),previous);
  add(current);
  assert.equal(existingProfile(base),current);
});
