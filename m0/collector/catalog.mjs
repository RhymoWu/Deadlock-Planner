import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const base=fileURLToPath(new URL('../',import.meta.url));
const cache=new Map();
// Optional classification metadata must never prevent the relay from starting.
function readEvents(){
  try{return JSON.parse(fs.readFileSync(new URL('event-items.json',import.meta.url)))??{}}catch{return {}}
}
const seasonal=readEvents();
const eventNames=new Set(Object.values(seasonal));
export const validVersion=v=>Number.isSafeInteger(v)&&v>0;
export function eventUpgrade(id,definition){
  if(!definition)return Object.hasOwn(seasonal,id);
  if(definition.type!=='upgrade'||definition.is_event_item===false)return false;
  if(definition.is_event_item===true)return true;
  return eventNames.has(definition.class_name)&&(definition.shopable!==true||seasonal[id]===definition.class_name)
}
export function readCatalog(file,version){
  try{
    const cat=JSON.parse(fs.readFileSync(file,'utf8'));
    const valid=rows=>Array.isArray(rows)&&rows.length&&rows.every(x=>Number.isSafeInteger(x?.id)&&x.id>0)
      &&new Set(rows.map(x=>x.id)).size===rows.length;
    if(cat?.version===version&&valid(cat.heroes)&&valid(cat.items))return cat
  }catch{}
  return null
}
export function catalogFiles(version,dir=process.env.PLANNER_MATCH_DIR){
  const name='catalog-'+version+'.json';
  return dir?[path.join(dir,name),path.join(base,name)]:[path.join(base,name)]
}
export function catalogFor(version){
  if(!validVersion(version))return null;
  for(const file of catalogFiles(version)){
    let stat;
    try{stat=fs.statSync(file)}catch{continue}
    const stamp=stat.mtimeMs+':'+stat.size;
    let entry=cache.get(file);
    if(entry?.stamp!==stamp){
      const cat=readCatalog(file,version);
      entry={stamp,data:null};
      if(cat){
        const abilities=new Map(cat.items.filter(i=>i.type==='ability'&&typeof i.class_name==='string').map(i=>[i.class_name,i.id]));
        const name=x=>typeof x.name==='string'?x.name.slice(0,100):null;
        entry.data={version,definitions:new Map(cat.items.map(i=>[i.id,i])),
          names:new Map(cat.items.filter(i=>i.type==='upgrade').map(i=>[i.id,name(i)])),
          heroes:new Map(cat.heroes.map(h=>[h.id,name(h)])),
          signatures:new Map(cat.heroes.map(h=>[h.id,[1,2,3,4].map(n=>abilities.get(h.items?.['signature'+n]))]))}
      }
      cache.set(file,entry)
    }
    if(entry.data)return entry.data
  }
  return null
}
const bundled=fs.readdirSync(base).flatMap(name=>{
  const m=/^catalog-(\d+)\.json$/.exec(name);
  return m?[Number(m[1])]:[]
}).sort((a,b)=>b-a);
export function referenceCatalog(version){
  if(!validVersion(version))return null;
  for(const v of bundled)if(v<version){
    const cat=catalogFor(v);if(cat)return cat
  }
  return null
}
