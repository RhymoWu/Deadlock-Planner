import {clean} from '../knowledge/retrieve.mjs';
const numeric=x=>Number.isFinite(x)?x:null;
const stage=['对线发育','中期成型','团战推进','后期决战'];
export function battleView(lib,ctx){
  const {me,players,previous}=ctx;
  const gear=id=>lib.items[id]?.name??'未知装备#'+id;
  const hero=id=>lib.heroes[id]?.name??'未知英雄#'+id;
  const side=p=>p.slot===me.slot?'本人':!(p.team>0&&me.team>0)?'未知':p.team===me.team?'友':'敌';
  const roster=players.map(p=>({slot:p.slot,side:side(p),hero:hero(p.hero),level:numeric(p.level),net:numeric(p.net),
    kda:[numeric(p.kills),numeric(p.deaths),numeric(p.assists)],damage:numeric(p.damage),
    items:p.items?.map(gear)??null}));
  const ours=roster.filter(p=>['本人','友'].includes(p.side));
  const theirs=roster.filter(p=>p.side==='敌');
  const total=rows=>rows.length===6&&rows.every(p=>p.net!==null)?rows.reduce((n,p)=>n+p.net,0):null;
  const allyNet=total(ours),enemyNet=total(theirs);
  const netLead=allyNet===null||enemyNet===null?null:allyNet-enemyNet;
  const enemyLeaders=enemyNet===null?[]:theirs.filter(p=>p.net===Math.max(...theirs.map(x=>x.net))).map(p=>p.slot);
  const cases=ctx.cases.map(({id,title,confirmed})=>{
    const row=lib.cases.find(c=>c.id===id&&c.valid);
    if(!row)return null;
    const ids=row.item_ids??[];
    const focused=ctx.trends?.against.some(target=>row.targets.includes(players.find(p=>p.slot===target.slot)?.hero));
    return {title:clean(title),confirmed,options:ids.map(gear),
      allyHolders:ours.filter(p=>p.items?.some(x=>ids.some(i=>gear(i)===x))).map(p=>p.slot),
      ...(confirmed||focused?{trigger:clean(row.trigger).slice(0,72),caution:clean(row.caveat).slice(0,60)}:{})}
  }).filter(Boolean).sort((a,b)=>Number(b.confirmed)-Number(a.confirmed));
  const known=Array.isArray(me.items)&&me.items.every(id=>lib.items[id]);
  const activeCount=known?me.items.filter(id=>lib.items[id].active).length:null;
  const space=known?{free:Math.max(0,12-me.items.length),freeActive:Math.max(0,4-activeCount),assumed:true}:null;
  return {space,stage:stage[ctx.phase],roster,allyNet,enemyNet,netLead,enemyLeaders,
    historicalCases:cases,confirmedCoverage:ctx.covered??null,activeCount,
    previous:previous?{sec:previous.sec,items:previous.items.map(gear),skillSlot:previous.skill,
      ...(previous.topic?{topic:previous.topic}:{})}:null}
}

export function phaseStats(lib,ctx,evidence){
  const table=lib.heroes[ctx.me.hero]?.phases?.[ctx.phase]??{};
  const rows=[];
  for(const [key,{itemId}] of evidence){
    const stat=table[itemId];
    if(!itemId||!stat||![stat.samples,stat.pick,stat.rate].every(Number.isFinite))continue;
    rows.push([key,stat.samples,stat.pick,stat.rate])
  }
  return rows
}

// Keep all eligible choices and player rules, shrinking secondary context before budget reservation.
export function fitAdvice(input,bytes){
  // The gateway wraps the JSON prompt in a message string and escapes it again.
  const size=()=>Buffer.byteLength(JSON.stringify(JSON.stringify(input)));
  if(size()<=bytes)return;
  // Repeated inventory names cost more than a single dictionary in large fights.
  const unique=[...new Set(input.battle.roster.flatMap(p=>p.items??[]))];
  const compressed=input.battle.roster.map(p=>({...p,items:p.items?.map(name=>unique.indexOf(name))??null}));
  if(JSON.stringify([unique,compressed]).length<JSON.stringify(input.battle.roster).length){
    input.battle.gearByIndex=unique;
    input.battle.roster=compressed
  }
  if(size()<=bytes)return;
  for(const row of input.items)row[4]=row[4].slice(0,10);
  if(size()<=bytes)return;
  input.statsPartial=true;
  input.stats.sort((a,b)=>b[1]-a[1]);
  input.stats.length=Math.min(input.stats.length,Math.max(12,input.stats.length-Math.ceil((size()-bytes)/25)));
  if(size()<=bytes)return;
  const watched=new Set((input.trends?.against??[]).flatMap(p=>p.observations.map(r=>r[0])));
  input.battle.historicalCases=input.battle.historicalCases.filter(c=>c.confirmed||c.options.some(name=>watched.has(name)));
  if(size()<=bytes)return;
  for(const row of input.items)row[4]='';
  if(size()<=bytes)return;
  for(const p of input.battle.roster){delete p.damage;delete p.level}
  input.battle.historicalCases=input.battle.historicalCases.map(({title,options,allyHolders,confirmed})=>({title,options,allyHolders,confirmed}));
}
