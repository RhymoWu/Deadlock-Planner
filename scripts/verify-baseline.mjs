import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {summary} from '../eval-metrics.mjs';
import {preview} from '../export-langsmith.mjs';

// Verify the saved release data locally. Never load a credential or submit a run.
const root=new URL('../',import.meta.url);
const read=name=>readFileSync(new URL('docs/baseline/'+name,root),'utf8');
const manifest=JSON.parse(read('manifest.json'));
const runs=read('runs.jsonl').trim().split(/\r?\n/).map(line=>JSON.parse(line));
const report=JSON.parse(read('summary.json'));
for(const [name,expected] of Object.entries(manifest.inputs)){
  assert.match(name,/^[\w/-]+\.(?:json|mjs|gz)$/);
  const actual=createHash('sha256').update(readFileSync(new URL(name,root))).digest('hex');
  assert.equal(actual,expected,'Input changed since baseline: '+name);
}
assert.equal(manifest.provider,'fixture');
assert.deepEqual([...new Set(runs.map(r=>r.id))],manifest.cases);
assert.ok(runs.every(r=>r.pass));
assert.deepEqual(summary(runs,report.retrieval),report);
const {requests,cases,digest}=preview(manifest,runs,'offline-preview');
assert.deepEqual(requests,JSON.parse(read('langsmith/preview.json')));
assert.equal(requests.filter(r=>!r.parent_run_id).length,runs.length);
console.log({cases,runs:runs.length,nodes:requests.length,digest,sent:0});
