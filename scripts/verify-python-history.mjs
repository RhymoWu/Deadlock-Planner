import '../offline.mjs';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual as same} from 'node:util';
import {Session,defaults} from '../app/session.mjs';
import {commitValidated} from '../app/agent/commit.mjs';
import {readSeed,unpack} from '../app/knowledge/store.mjs';
import {runAutoGraph} from '../app/agent/auto-graph.mjs';
import {Backend} from '../app/agent/python.mjs';
import {rebuildHistory} from './rebuild-history.mjs';
import {prepareRecord} from './replay-auto-history.mjs';
import {runOne} from './bench-coach-optimizations.mjs';
const pack=readSeed();
pack.market=unpack(readFileSync('app/trends.gz'));
const reference={pack,Session,defaults,commitValidated,execute:runAutoGraph};
const history=rebuildHistory().reverse();
const agent=new Backend();
agent.seedId=pack.lib.knowledgeId;
let skipped=0,mismatches=0,bytes=0;
const counts={},times=[];
const body=({decision,...x})=>{
  if(!decision)return x;
  const {generatedAt,expiresAt,...d}=decision;
  return {...x,decision:d}
};
try{
  if(!await agent.ready)throw Error('BACKEND_UNAVAILABLE');
  for(const [index,entry] of history.entries()){
    try{entry.replies=prepareRecord(entry.record)}catch{skipped++;continue}
    const old=await runOne(reference,entry);
    const start=performance.now();
    const current=await runOne({...reference,execute:o=>agent.run(o)},entry);
    times.push(performance.now()-start);
    counts[current.status]=(counts[current.status]??0)+1;
    if(!same(body(old),body(current))){
      if(!same(old.requests,current.requests))bytes++;
      if(++mismatches<=3)console.log(index,old.status,current.status,old.requests,current.requests,
        Object.keys(old.decision??{}).filter(k=>!same(old.decision[k],current.decision?.[k])));
    }
    if(mismatches>=5)break;
  }
}finally{agent.close()}
times.sort((a,b)=>a-b);
console.log({total:history.length,skipped,counts,mismatches,bytes,p95OfflineMs:times[Math.ceil(times.length*.95)-1]});
if(mismatches||!times.length)process.exitCode=1;
