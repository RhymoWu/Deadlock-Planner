// Single uninterrupted standard match only. Restart at match boundaries.
// Retain raw readings separately. These guards do not confirm a purchase.
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
export function standardClock(){
  let last=null, pending=null;
  function follows(a,b){
    const dt=(b.at-a.at)/1000;
    return dt>0 && dt<=20 && b.sec>=a.sec && b.sec-a.sec<=Math.ceil(dt)+1;
  }
  return ({hud,elapsedMs:at})=>{
    if(!hud || hud.round!=null || hud.draft || !Number.isFinite(at)){
      pending=last=null;
      return {clock:null,reason:'outside_standard'};
    }
    if(!/^\d{1,2}:[0-5]\d$/.test(hud.clock))return {clock:null,reason:'missing'};
    const [m,s]=hud.clock.split(':').map(Number);
    const now={at,sec:60*m+s};
    if(last && at-last.at>20000)last=null;
    if(last && !follows(last,now))return {clock:null,reason:'jump'};
    if(!last && (!pending || !follows(pending,now))){
      pending=now;return {clock:null,reason:'baseline'};
    }
    last=now;
    return {clock:hud.clock,reason:'plausible'};
  };
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const check=standardClock();
  for await(const line of createInterface({input:process.stdin})){
    const row=JSON.parse(line.replace(/^\uFEFF/,''));
    console.log(JSON.stringify({elapsedMs:row.elapsedMs,...check(row)}));
  }
}
