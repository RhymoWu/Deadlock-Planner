import fs from 'node:fs';
import {gunzipSync,gzipSync} from 'node:zlib';
const endpoint='https://api.deadlock-api.com/v1/analytics/item-stats';
const groups=['hero','enemy_hero'];
const validId=x=>Number.isSafeInteger(x)&&x>0&&x<=4294967295;
export function aggregate(hero,enemy){
  if(hero.bucket!==groups[0]||enemy.bucket!==groups[1]||!Number.isSafeInteger(hero.start)||
    hero.end-hero.start!==604799||enemy.start!==hero.start||enemy.end!==hero.end)throw Error('INVALID_WINDOW');
  const result={start:hero.start,end:hero.end,hero:{},enemy_hero:{},base:{}};
  for(const {bucket,rows} of [hero,enemy]){
    if(!Array.isArray(rows)||!rows.length||rows.length>100000)throw Error('INVALID_STATS');
    const seen=new Set();
    for(const {item_id:id,bucket:h,wins,losses,matches,avg_buy_time_s:sec} of rows){
      if(!validId(id)||!validId(h)||!Number.isSafeInteger(matches)||matches<20||
        !Number.isSafeInteger(wins)||!Number.isSafeInteger(losses)||wins<0||losses<0||wins+losses!==matches||
        !Number.isFinite(sec)||sec<0||sec>86400||seen.has(h+'/'+id))throw Error('INVALID_STATS');
      seen.add(h+'/'+id);
      (result[bucket][h]??=[]).push([id,Math.round(sec),matches,wins]);
      if(bucket==='hero'){
        const total=result.base[id]??=[0,0];
        total[0]+=matches;total[1]+=wins
      }
    }
  }
  return result
}
const round=n=>Math.round(n*100)/100;
export function itemRows(data,lib,hero,against=false){
  if(!data||!lib.heroes[hero])return [];
  const list=data[against?'enemy_hero':'hero'][hero]??[];
  return list.filter(([id])=>lib.items[id]?.tier<=4).map(([id,sec,n,wins])=>{
    const [count,total]=data.base[id]??[0,0];
    return {id,sec,n,rate:round(wins*100/n),delta:count?round(100*(wins/n-total/count)):null}
  })
}
export function unpackTrends(file){
  try{
    const x=JSON.parse(gunzipSync(fs.readFileSync(file),{maxOutputLength:16000000}));
    if(!Number.isSafeInteger(x.start)||x.end-x.start!==604799||!x.base)return;
    for(const name of groups){
      if(!Object.keys(x[name]).length)return;
      for(const [key,list] of Object.entries(x[name])){
        if(!validId(+key)||!Array.isArray(list)||!list.length||list.some(r=>!Array.isArray(r)||r.length!==4||
          !validId(r[0])||!r.slice(1).every(Number.isSafeInteger)||r[1]<0||r[1]>86400||r[2]<20||r[3]<0||r[3]>r[2]))return
      }
    }
    for(const v of Object.values(x.base))if(!Array.isArray(v)||v.length!==2||!validId(v[0])||!Number.isSafeInteger(v[1])||v[1]<0||v[1]>v[0])return;
    return x
  }catch{return null}
}
export class Trends {
  constructor(file,enabled,push,request=fetch){
    Object.assign(this,{file,enabled,push,request});
    const seed=unpackTrends(new URL('../trends.gz',import.meta.url)),saved=unpackTrends(file);
    this.data=saved&&(!seed||saved.end>=seed.end)?saved:seed
  }
  status(){return {start:this.data?.start,end:this.data?.end,busy:!!this.ctrl,error:this.error,retry:this.retry}}
  stop(){this.ctrl?.abort()}
  async update(force=false){
    if(!this.enabled()||this.ctrl||Date.now()<this.retry)return;
    const end=Math.floor(Date.now()/86400000)*86400-1,start=end-604799;
    if(end<=this.data?.end&&!force)return;
    if(Date.now()-this.last<3600000)return;
    this.last=Date.now();
    const ctrl=this.ctrl=new AbortController();
    this.error=null;this.push();
    try{
      const parts=[];
      for(const bucket of groups){
        const url=endpoint+'?game_mode=normal&bucket='+bucket+'&min_matches=20&min_unix_timestamp='+start+'&max_unix_timestamp='+end;
        const r=await this.request(url,{redirect:'error',signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(45000)])});
        if(!r.ok){
          this.retry=Date.now()+Math.max(3600000,Number(r.headers.get('retry-after')||0)*1000||0);
          throw Error('HTTP_'+r.status)
        }
        parts.push({bucket,start,end,rows:await r.json()})
      }
      const next=aggregate(...parts);
      for(const k of groups){
        const old=this.data?.[k]??{};
        if(Object.keys(next[k]).length<Math.max(1,Object.keys(old).length*.8)||
          Object.values(next[k]).flat().length<Object.values(old).flat().length*.7)throw Error('INCOMPLETE')
      }
      if(ctrl.signal.aborted||!this.enabled())return;
      fs.writeFileSync(this.file+'.tmp',gzipSync(JSON.stringify(next)));
      fs.renameSync(this.file+'.tmp',this.file);
      this.data=next;this.retry=null
    }catch(e){
      if(!ctrl.signal.aborted)this.error=/^HTTP_\d+$/.test(e.message)?e.message:'统计更新未通过，保留缓存'
    }finally{this.ctrl=null;this.push()}
  }
}

// Observations only. No local advice, no attribution from economic rank.
export function trendContext(data,lib,ctx,focus){
  if((!data&&!focus)||!ctx.me||!['recommend','skill'].includes(ctx.task))return null;
  const enemies=ctx.players.filter(p=>p.team>0&&ctx.me.team>0&&p.team!==ctx.me.team);
  const selected=enemies.find(p=>p.slot===focus?.slot&&p.hero===focus.hero);
  const risks=lib.cases.filter(c=>c.valid&&c.skill_side!=='ally'&&ctx.cases.some(a=>a.id===c.id&&a.confirmed));
  const confirmed=enemies.filter(p=>risks.some(c=>c.targets.includes(p.hero)));
  const richest=enemies.length===6&&enemies.every(x=>Number.isFinite(x.net))?
    [...enemies].sort((a,b)=>b.net-a.net)[0]:null;
  const targets=[...new Set([selected,...confirmed,richest].filter(Boolean))].slice(0,2);
  const allowed=id=>!ctx.noActive||!lib.items[id].active;
  const own=itemRows(data,lib,ctx.me.hero).filter(r=>allowed(r.id)).sort((a,b)=>b.n-a.n).slice(0,14);
  return {window:data?[data.start,data.end]:null,popular:own.map(r=>[lib.items[r.id].name,r.sec,r.rate,r.n]),
    against:targets.map(p=>{
      const mechanism=lib.cases.filter(c=>c.valid&&c.skill_side!=='ally'&&c.targets.includes(p.hero));
      const rows=itemRows(data,lib,p.hero,true).filter(r=>allowed(r.id)&&r.n>=200&&r.delta!==null);
      const byId=new Map(rows.map(r=>[r.id,r]));
      const ids=new Set(mechanism.flatMap(c=>c.item_ids));
      const stats=[...new Set([...ids].map(id=>byId.get(id)).filter(Boolean).concat(rows.sort((a,b)=>b.delta-a.delta)))].slice(0,8);
      return {slot:p.slot,heroId:p.hero,hero:lib.heroes[p.hero]?.name??'未知',basis:p===selected?'手动关注':confirmed.includes(p)?'交火确认':'经济领先',
        observations:stats.map(r=>[lib.items[r.id].name,r.sec,r.rate,r.n,r.delta])}
    })}
}
