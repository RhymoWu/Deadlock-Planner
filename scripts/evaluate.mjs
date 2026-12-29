import {gunzipSync} from 'node:zlib';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {plan} from '../app/planner.mjs';
import {preview,checkProposal} from '../app/reviewer.mjs';
const read=k=>JSON.parse(gunzipSync(fs.readFileSync('app/'+k+'.gz')));
const lib=read('library'),frames=read('sample');
const times=[],issues={},focus=new Map();
let changed=0,legal=0,equal=0,short=0,missing=0,greedySwitch=0,multiSwitch=0,same=0;
let simulated=0,blocked=0,proposed=0,firstFailure;
for(const f of frames){
 for(const p of f.players){
   const last=focus.get(p.slot);
   const start=performance.now();
   const r=plan(lib,f,p.slot,{},last?.first);
   times.push(performance.now()-start);
   if(r.error){
     issues[r.error]=(issues[r.error]||0)+1;missing++;
     firstFailure??={slot:p.slot,sec:f.sec,tick:f.tick,bag:p.items,error:r.error};continue
   }
   legal++;
   const ids=r.routes[0].steps.map(x=>x.id);
   if(ids.length<3)short++;
   for(const path of r.routes){
    const used=new Set(p.items);
    for(const x of path.steps){
      assert.ok(!used.has(x.id)&&lib.items[x.id].tier<=4);
      assert.equal(x.gap,null);
      used.add(x.id)
    }
   }
   if(ids[0]===r.greedy)equal++;else changed++;
   if(last&&last.bag===JSON.stringify(p.items)){
     same++;
     if(last.greedy!==r.greedy)greedySwitch++;
     if(last.first!==ids[0])multiSwitch++
   }
   focus.set(p.slot,{first:ids[0],greedy:r.greedy,bag:JSON.stringify(p.items)});
   if(p.slot===6){
     const input=preview(lib,p,r),choice=simulated%3===0?999:simulated%3===1?0:1;
     const proposal={route:choice,evidence:'build',focus:'build'};
     if(!checkProposal(proposal,input))blocked++;
     else if(choice>0)proposed++;
     simulated++
   }
 }
}
times.sort((a,b)=>a-b);
const pct=n=>+times[Math.floor(times.length*n)].toFixed(3);
const summary={sample:"bundled",frames:frames.length,slots:12,attempts:times.length,legal,missing,issues,short,firstFailure,
 greedyAgreement:equal,different:changed,unchangedInventoryPairs:same,greedySwitch,multiSwitch,
 latencyMs:{p50:pct(.5),p95:pct(.95),p99:pct(.99)},shadowFixture:{simulated,blocked,proposed,applied:0},
 catalog:{version:lib.version,heroes:Object.keys(lib.heroes).length,items:Object.keys(lib.items).length,
 standard:Object.values(lib.heroes).filter(h=>h.phases.every(x=>Object.keys(x).length)).length,
 draft:Object.values(lib.heroes).filter(h=>h.draft.every(x=>Object.keys(x).length)).length}};
console.log(summary);
fs.writeFileSync('docs/evaluation.json',JSON.stringify(summary,null,2)+'\n')
