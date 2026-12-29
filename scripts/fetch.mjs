import fs from 'node:fs';
import {api} from '../m0/collector/collector.mjs';
import {client} from '../app/knowledge/updates.mjs';
const arg=(name,defaultValue)=>process.argv.includes(name)?process.argv[process.argv.indexOf(name)+1]:defaultValue;
export const version=Number(arg('--client-version',client().version));
export const lang=arg('--language','schinese');
if(!Number.isSafeInteger(version)||version<=0||!['schinese','english'].includes(lang))throw Error('Provide --client-version and supported --language');
export const end=Number(arg('--end',Math.floor(Date.now()/86400000)*86400-1)),start=Number(arg('--start',end-7*86400+1));
if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=0||end<=start)throw Error('Invalid window');
export const cache='.work/assets/'+version+'/'+lang;
export const windowQuery='&min_unix_timestamp='+start+'&max_unix_timestamp='+end;
export function file(key){
  const group=key.startsWith('round')?'draft':/^(tree|flow)/.test(key)?'standard':'';
  return cache+(group?'/'+group+'/'+start+'-'+end:'')+'/'+key+'.json'
}
export async function load(key,route){
  const f=file(key);
  if(fs.existsSync(f))return JSON.parse(fs.readFileSync(f));
  if(!route||process.argv.includes('--offline'))throw Error('Missing cache '+key);
  const data=await api(route);
  if(key==='info'&&data.client_version!==version)throw Error('Version mismatch');
  fs.mkdirSync(f.slice(0,f.lastIndexOf('/')),{recursive:true});
  fs.writeFileSync(f,JSON.stringify(data));return data
}
if(process.argv[1]?.endsWith('fetch.mjs')){
  const v='client_version='+version;
  for(const [k,r] of Object.entries({info:'steam-info?'+v,heroes:'heroes?language='+lang+'&only_active=true&'+v,
    items:'items?language='+lang+'&'+v,rules:'generic-data?'+v})){
    await load(k,'assets/'+r);console.log(file(k))
  }
}
