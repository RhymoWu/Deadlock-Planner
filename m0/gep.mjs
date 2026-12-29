// One GEP callback per line. Offline input never enters the live collector.
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import './overwolf/session.js';
export const {create:createReceiver,flatten,summary,cleanItems,cleanRoster,deadlock}=globalThis.PlannerGep;
const keys = {
  roster: 'hero_id is_local team_id level kills deaths assist assists hero_damage object_damage hero_healing souls assigned_lane health ultimate_trained ultimate_ready',
  items: 'items',
  item_draft:'active draft_id selection_screen selection_screens_total picks_remaining rerolls reroll_available offers',
  incoming_damage:'time_filter total_damage damages'
};
function summarizeKey([key,payload]){
  if(!/^(?:roster_\d{1,2}|items_\d{1,2}|item_draft|incoming_damage)$/.test(key)) return null;
  const group=key.replace(/_\d+$/,'');
  if(group==='items'&&Array.isArray(payload))payload={items:payload};
  if(!payload || typeof payload!=='object'||Array.isArray(payload))return null;
  const fields=keys[group].split(' ').filter(k=>Object.hasOwn(payload,k)&&payload[k]!=null).sort();
  const result={key,fields};
  const list={items:'items',item_draft:'offers',incoming_damage:'damages'}[group];
  if(list && Array.isArray(payload[list])) result.count=payload[list].length;
  return result;
}
export function summaries(row){
  if(row?.gameId==null&&!row?.info&&!row?.res&&!row?.events)return [];
  return flatten(row).map(summarizeKey).filter(Boolean);
}
export function summarize(row){return summaries(row)[0]??null}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const receiver=createReceiver();
  for await(const line of createInterface({input:process.stdin})){
    let row;
    try{row=JSON.parse(line)}catch{continue}
    if(process.argv.includes('--state')){
      const source=row?.res?'snapshot':row?.events||row?.name?'events':'info';
      if(receiver.accept(row,source)){
        const {changes,...state}=receiver.state;
        console.log(JSON.stringify({source:'offline',...state,counts:summary(receiver.state)}));
      }
    }else for(const safe of summaries(row))console.log(JSON.stringify(safe));
  }
}
