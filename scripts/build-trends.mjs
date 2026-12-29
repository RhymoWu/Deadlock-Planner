// Build the bundled offline tables from two public item-stats responses.
import fs from 'node:fs';
import {gzipSync} from 'node:zlib';
import {aggregate,itemRows} from '../app/knowledge/trends.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
const {lib}=readSeed();
const end=Math.floor(Date.now()/86400000)*86400-1,start=end-604799;
const inputs=[];
for(const bucket of ['hero','enemy_hero']){
  const file='.work/bucket-'+bucket+'.json';
  if(process.argv.includes('--offline')){
    inputs.push(JSON.parse(fs.readFileSync(file)));
    continue
  }
  const r=await fetch('https://api.deadlock-api.com/v1/analytics/item-stats?game_mode=normal&bucket='+bucket+
    '&min_matches=20&min_unix_timestamp='+start+'&max_unix_timestamp='+end,{redirect:'error',signal:AbortSignal.timeout(45000)});
  if(!r.ok)throw Error('HTTP_'+r.status);
  inputs.push({bucket,start,end,rows:await r.json()})
}
const data=aggregate(...inputs);
for(const hero of Object.values(lib.heroes))for(const side of [true,false]){
  if(!itemRows(data,lib,hero.id,side).length)throw Error('Incomplete coverage for '+hero.id)
}
fs.writeFileSync('app/trends.gz',gzipSync(JSON.stringify(data)));
console.log('UTC',new Date(data.start*1000),new Date(data.end*1000),inputs.map(p=>p.rows.length))
