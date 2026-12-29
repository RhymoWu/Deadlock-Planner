import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {clean,digest} from './retrieve.mjs';
import {build,normalize} from './normalize.mjs';
import {gameRoot} from '../game-assets.mjs';

export function client(){
  try{
    const text=fs.readFileSync(path.join(gameRoot,'steam.inf'),'utf8');
    return {version:Number(text.match(/ClientVersion\s*=\s*(\d+)/i)?.[1])||null,revision:text.match(/SourceRevision\s*=\s*(\d+)/i)?.[1]??null}
  }catch{return {version:null}}
}
async function get(url,json=true){
  const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(14000)});
  if(!r.ok){
    const retry=r.headers.get('retry-after');
    throw Object.assign(Error('HTTP_'+r.status),{status:r.status,retry:Number(retry)*1000||Date.parse(retry)-Date.now()||0})
  }
  return json?r.json():r.text()
}
export function parseFeed(xml){
  const entries=xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi)??[];
  const rows=entries.map(row=>{
    function field(key){
      return clean(row.match(new RegExp('<'+key+'[^>]*>([\\s\\S]*?)</'+key+'>','i'))?.[1]?.replace(/<!\[CDATA\[|\]\]>/g,'').replaceAll('&lt;','<').replaceAll('&gt;','>'))
    }
    const link=row.match(/<link>\s*(https:\/\/forums\.playdeadlock\.com\/threads\/[^<\s]+)\s*<\/link>/i)?.[1];
    const title=field('title'),body=field('content:encoded')||field('description');
    return {link,title,body:body.slice(0,2000),date:field('pubDate'),hash:digest([link,title,body]),source:'forum'}
  }).filter(n=>n.link&&n.title);
  if(!rows.length)throw Error('UNVERIFIED_FEED');
  return rows
}
export const feed=async()=>parseFeed(await get('https://forums.playdeadlock.com/forums/changelog.10/index.rss',false));
const steam='https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=1422450&count=20&maxlength=0&feeds=steam_community_announcements';
const plain=text=>clean(String(text??'').replace(/\[(img|previewyoutube)[^\]]*\][\s\S]*?\[\/\1\]/gi,' ')
  .replace(/\[\/?[^\]]{1,500}\]/g,' ').replaceAll('&amp;','&').replaceAll('&#39;',"'"));
export function parseSteam(data){
  if(data?.appnews?.appid!==1422450||!Array.isArray(data.appnews.newsitems))throw Error('UNVERIFIED_STEAM');
  const rows=[];
  for(const n of data.appnews.newsitems.slice(0,20)){
    if(n?.feedname!=='steam_community_announcements'||typeof n.gid!=='string'||!/^\d{1,20}$/.test(n.gid)||
       !Number.isSafeInteger(n.date)||n.date<1||n.date>9999999999||n.appid!=null&&n.appid!==1422450)continue;
    const title=plain(n.title).slice(0,240),body=plain(n.contents).slice(0,48000);
    if(!title||!body)continue;
    const link='https://store.steampowered.com/news/app/1422450/view/'+n.gid;
    const date=new Date(n.date*1000).toISOString();
    rows.push({title,body,date,link,source:'steam',hash:digest([link,date,title,body])})
  }
  if(!rows.length)throw Error('UNVERIFIED_STEAM');
  return rows
}
export async function officialNews(sources={steam:async()=>parseSteam(await get(steam)),forum:feed}){
  const entries=Object.entries(sources);
  const settled=await Promise.allSettled(entries.map(async([,read])=>read()));
  const rows=[],status={};
  for(const [i,result] of settled.entries()){
    const name=entries[i][0];
    if(result.status==='fulfilled'&&result.value.length){
      rows.push(...result.value);status[name]='ok'
    }else status[name]='unverified'
  }
  return {rows,status}
}
export async function download({version,revision}){
  const asset=(k,lang)=>get('https://api.deadlock-api.com/v1/assets/'+k+'?client_version='+version+
    (lang?'&language='+lang:'')+(k==='heroes'?'&only_active=true':''));
  const info=await asset('steam-info');
  if(info.client_version!==version||revision&&info.source_revision&&String(info.source_revision)!==revision)throw Error('VERSION_CONFLICT');
  const raw={info,rules:await asset('generic-data')};
  for(const k of ['items','heroes']){
    raw[k]=await asset(k,'schinese');raw[k+'En']=await asset(k,'english')
  }
  return raw
}
function difference(prev,next){
  const changes={};
  for(const kind of ['items','heroes']){
    const a=prev[kind],b=next[kind];
    changes[kind]={added:Object.keys(b).filter(k=>!a[k]),removed:Object.keys(a).filter(k=>!b[k]),
      changed:Object.keys(b).filter(k=>a[k]&&digest(a[k])!==digest(b[k]))}
  }
  return changes
}
export async function sync(store,target,{notices=officialNews,assets=download,progress=()=>{},force=false,now=Date.now()}={}){
  const {version,revision}=target,old=store.get('job');
  const same=!!old&&old.version===version&&old?.revision===revision;
  if(same&&(old.nextRetryAt>now||!force&&old.status==='rolled_back'||!force&&now-old.at<900000&&['published','unchanged'].includes(old.status)))return old;
  const job={jobId:same&&old.nextRetryAt?old.jobId:randomUUID(),version,revision,at:now};
  function step(status){
    job.status=status;store.set('job',job);progress(job);return job
  }
  step('checking');
  try{
    let changed=false;
    try{
      const result=await notices();
      const rows=Array.isArray(result)?result:result.rows;
      if(result.status)job.sources=result.status;
      for(const n of [...rows].reverse())if(store.notice(n))changed=true;
      job.notice=!rows.length?'unverified':Object.values(job.sources??{}).includes('unverified')?'partial':'unmapped';
      if(rows.length)job.checkedAt=now
    }catch(e){job.notice='unverified';if(e.status===429)throw e}
    if(!Number.isSafeInteger(version)||version<=0)return step('unknown_client');
    const previous=store.active(),base=previous.lib;
    if(!changed&&same&&!force&&['published','unchanged'].includes(old.status)&&base.version===version)
      return step('unchanged');
    step('downloading');
    const raw=await assets(target);
    step('indexing');
    const lib=raw.lib??normalize(raw,store.seed.lib);
    if(lib.version!==version)throw Error('VERSION_CONFLICT');
    if(!raw.lib){
      const sha=digest(raw);
      fs.writeFileSync(path.join(store.dir,version+'-'+sha+'.json.gz'),gzipSync(JSON.stringify(raw)));
      lib.rawDigest=sha
    }
    job.changes=difference(base,lib);
    if(Object.keys(lib.heroes).length<Object.keys(base.heroes).length*.8||
       Object.keys(lib.items).length<Object.keys(base.items).length*.8)throw Error('INCOMPLETE_ASSETS');
    step('validating');
    const pack=build(lib,previous.index);
    job.knowledgeId=pack.lib.knowledgeId;
    if(job.knowledgeId===base.knowledgeId)return step('unchanged');
    job.status='published';store.publish(pack,job);return job
  }catch(e){
    job.error=/^[A-Z0-9_]+$/.test(e.message)?e.message:'SYNC_FAILED';
    job.attempt=(same?old.attempt??0:0)+1;
    job.nextRetryAt=now+Math.max(e.retry||0,[300000,900000,3600000][job.attempt-1]??21600000);
    return step(e.status===404?'waiting_assets':e.status||job.status==='downloading'&&job.error==='SYNC_FAILED'?'retry':'quarantined')
  }
}
