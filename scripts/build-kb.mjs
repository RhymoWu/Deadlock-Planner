import {addCounters} from './hero-counters.mjs';
import fs from 'node:fs';
import {gunzipSync,gzipSync} from 'node:zlib';
import {build,normalize} from '../app/knowledge/normalize.mjs';
import {digest} from '../app/knowledge/retrieve.mjs';
const option=(name,fallback)=>process.argv.includes(name)?process.argv[process.argv.indexOf(name)+1]:fallback;
const lib=JSON.parse(gunzipSync(fs.readFileSync(option('--seed','app/library.gz'))));
if(lib.version!==Number(option('--client-version',lib.version)))throw Error('Seed version mismatch');
const rawDir=option('--raw',null);
if(rawDir){
  const raw=Object.fromEntries(['heroes','items','rules'].map(k=>[k,JSON.parse(fs.readFileSync(rawDir+'/'+k+'.json'))]));
  const extra=normalize({...raw,info:{client_version:lib.version}},lib);
  for(const group of ['items','heroes']){
    for(const [id,x] of Object.entries(lib[group])){
      const y=extra[group][id];
      if(!y||x.name!==y.name||x.cost!==y.cost||JSON.stringify(x.parts)!==JSON.stringify(y.parts))throw Error('Seed mismatch');
      x.aliases=y.aliases;
      if(x.skills)x.skills.forEach((s,k)=>{
        if(s.id!==y.skills[k].id)throw Error('Skill mismatch');
        s.aliases=y.skills[k].aliases;s.attributes=y.skills[k].attributes
      });
      else x.attributes=y.attributes
    }
  }
  lib.rawDigest=digest(raw);
  const supplement=Object.fromEntries(['heroes','items'].map(group=>[group,Object.fromEntries(Object.values(lib[group]).map(x=>[x.id,
    {aliases:x.aliases,attributes:x.attributes,skills:x.skills?.map(s=>({id:s.id,aliases:s.aliases,attributes:s.attributes}))}]))]));
  fs.writeFileSync('app/seed-details.gz',gzipSync(JSON.stringify({version:lib.version,rawDigest:lib.rawDigest,...supplement})))
}else if(fs.existsSync('app/seed-details.gz')){
  const more=JSON.parse(gunzipSync(fs.readFileSync('app/seed-details.gz')));
  if(more.version===lib.version){
    lib.rawDigest=more.rawDigest;
    for(const group of ['heroes','items'])for(const x of Object.values(lib[group])){
      const y=more[group][x.id];if(!y)continue;
      x.aliases=y.aliases;
      if(x.skills)x.skills.forEach((s,k)=>{if(s.id===y.skills[k].id)Object.assign(s,y.skills[k])});
      else x.attributes=y.attributes
    }
  }
}
addCounters(lib);
const pack=build(lib);
const out=option('--out','app/seed.gz');
fs.writeFileSync(out,gzipSync(JSON.stringify(pack)));
console.log(out,pack.lib.knowledgeId,pack.index.docs.length,'documents',pack.index.encoder)
