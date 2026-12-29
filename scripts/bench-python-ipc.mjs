import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {dir} from './release-path.mjs';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
const base=resolve(dir,'resources/app/backend');
const t=performance.now();
const child=spawn(join(base,'planner.exe'),[],{cwd:base,windowsHide:true,
  env:{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP},stdio:['pipe','pipe','ignore']});
const lines=createInterface({input:child.stdout});
const timeout=setTimeout(()=>child.kill(),15000);
async function receive(){return JSON.parse((await once(lines,'line'))[0])}
try{
  if(!(await receive()).ready)throw Error('NOT_READY');
  const startup=performance.now()-t;
  const durations=[];
  const sample='a'.repeat(36000);
  for(let i=0;i<210;i++){
    const at=performance.now();
    const ack=receive();
    child.stdin.write(JSON.stringify({ping:true,sample})+'\n');
    const r=await ack;
    if(!r.pong||r.size!==sample.length)throw Error('BAD_ACK');
    if(i>=10)durations.push(performance.now()-at)
  }
  durations.sort((a,b)=>a-b);
  console.log({sampleBytes:sample.length,n:durations.length,coldMs:startup,p50Ms:durations[99],p95Ms:durations[189]});
  if(durations[189]>10)process.exitCode=1
}finally{clearTimeout(timeout);lines.close();child.kill()}
