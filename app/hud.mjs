import {categories} from './planner.mjs';
import {explainFirst} from './reason.mjs';
// Relative recommendation weights conditional on the visible options, never win rates.
function distribute(xs){
  const total=xs.reduce((a,b)=>a+b,0);
  const pct=xs.map(x=>100*x/total);
  const result=pct.map(Math.floor);
  const order=pct.map((_,i)=>i).sort((a,b)=>(pct[b]-result[b])-(pct[a]-result[a]));
  const rest=100-result.reduce((a,b)=>a+b,0);
  for(let i=0;i<rest;i++)result[order[i]]++;
  return result
}
export function panel(lib,result,draft=false){
  if(!result||result.error)return null;
  const rows=draft?result.draft?.rows?.filter(r=>r.id!==0).map((r,i)=>({...r,slot:['左','中','右'][i]})):
    result.routes?.map(r=>({id:r.steps[0].id,score:r.value}));
  if(!rows?.length||draft&&rows.length!==3)return null;
  const peak=Math.max(...rows.map(x=>x.score));
  const weights=draft&&rows.some(r=>r.pct>0)?rows.map(r=>r.pct):rows.map(r=>Math.exp((r.score-peak)/3));
  const pct=distribute(weights);
  const cards=rows.map((r,i)=>({id:r.id,name:lib.items[r.id].name,type:lib.items[r.id].type,pct:pct[i],slot:r.slot}))
    .sort((a,b)=>b.pct-a.pct);
  const s=result.skill;
  const bonus=!draft&&result.routes.find(r=>r.steps[0].id===cards[0].id)?.steps[0].investment;
  return {draft,cards,referenceVersion:result.referenceVersion,reason:explainFirst(lib,result,cards,draft),skill:s?(s.k+1)+' · '+s.name:'—',
    spike:bonus?.reached?categories[bonus.type]:undefined}
}
export {fullscreenArgs,position} from './window.mjs';
