import {load,file,windowQuery} from './fetch.mjs';
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
for(const h of await load('heroes')){
 if(fs.existsSync(file('round'+h.id)))continue;
 try{
  const data=await load('round'+h.id,'analytics/item-flow-stats?game_mode=street_brawl&phase_count=5&hero_ids='+h.id+'&min_matches=20'+windowQuery);
  console.log(h.id,data.nodes.length)
 }catch(e){console.log(e.message,'retry after',e.retry);if([401,403,429].includes(e.status))break}
 await delay(1200)
}
