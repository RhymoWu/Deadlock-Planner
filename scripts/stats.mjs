import {load,file,windowQuery} from './fetch.mjs';
import {setTimeout as delay} from 'node:timers/promises';
const heroes=await load('heroes');
for (const h of heroes){
 for(const [k,r] of [['tree','ability-order-tree?game_mode=normal&hero_id='+h.id+'&min_matches=60'],['flow','item-flow-stats?game_mode=normal&hero_ids='+h.id+'&min_matches=20']]){
  try{await load(k+h.id,'analytics/'+r+windowQuery)}
  catch(e){console.log(h.id,k,e.message);if([429,401,403].includes(e.status))process.exit(1)}
  await delay(1050)
 }
 console.log(h.id)
}
