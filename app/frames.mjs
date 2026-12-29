import {snapshot,catalogFor,enrich} from '../m0/collector/api-state.mjs';

import {eventUpgrade,referenceCatalog} from '../m0/collector/catalog.mjs';

export function frame(s,roster){
  const cat=catalogFor(s.version),raw=snapshot(s,cat);
  const fallback=cat?null:referenceCatalog(s.version);
  const players=Object.values(raw.players).map(p=>{
    const entry=roster?.players?.find(x=>x.player_slot===p.slot&&x.hero_id===p.hero);
    const rawItems=Array.isArray(p.items)?[...p.items]:null;
    const items=rawItems?[]:null,eventItems=[],itemLabels={};
    for(const id of rawItems??[]){
      const def=cat?.definitions.get(id);
      // Never discard a new shop ID just because the local knowledge pack lacks it.
      if((!cat||def)&&eventUpgrade(id,def))eventItems.push(id);
      else items.push(id);
      if(cat?.names.get(id))itemLabels[id]=cat.names.get(id)
    }
    const levels=fallback?enrich(p,fallback).levels:p.levels;
    return {slot:p.slot,hero:p.hero,heroName:p.heroName,team:p.team??(entry?entry.team+2:null),
      level:p.level,net:p.net,kills:p.kills,deaths:p.deaths,assists:p.assists,
      rawItems,items,eventItems,itemLabels,levels,balance:p.balance??null,alive:p.alive,
      damage:p.heroDamage,healing:p.healing,lane:p.lane}
  });
  return {players,exactCatalog:!!cat,skillCatalogVersion:cat?.version??fallback?.version??null,
    mode:s.mode??(roster?.game_mode===4?'draft':undefined),selfSlot:s.selfSlot,draft:s.draft,
    sec:Number.isFinite(s.gameSec)?Math.floor(s.gameSec):null,at:s.at,tick:s.tick,version:s.version}
}
export function replay(text,roster,version){
  const result=[],players={};
  let session;
  for(const line of text.split('\n')){
    if(!line.trim())continue;
    let x;try{x=JSON.parse(line)}catch{continue}
    if(x.session!==session){
      for(const k in players)delete players[k];
      session=x.session
    }
    if(x.player)players[x.player.slot]=x.player;
    if(!x.snapshot||x.warmup||x.paused||!(x.gameSec>=0)||x.gameSec==null||x.tick<= (result.at(-1)?.tick??-1))continue;
    if(roster?.duration_s&&x.gameSec>roster.duration_s)continue;
    result.push(frame({...x,players,version},roster))
  }
  return result
}
export function scenarios(lib,kind){
  const id=name=>Object.values(lib.items).find(i=>i.name===name).id;
  const common=['毒弹','跳弹射击','武器防护','铜皮铁骨'].map(id);
  const create=(sec,change={})=>({
    sec,version:lib.version,players:[1,2,6,10,20,60,13,15,3,64,18,25].map((hero,k)=>({
      slot:k+1,hero,team:k<6?2:3,level:17,kills:k===6&&sec>=1110?14:4,deaths:3,assists:5,
      net:k===6?23800:18000+200*k,levels:[1,2,2,1],items:[],...(!k?{balance:2800,...change}: {})
    })),capacity:12,activeCap:4,pool:common,ap:0,
    evidence:sec>=1122&&sec<1124&&kind==='demo'?['01']:[],covered:0,verified:true
  });
  if(kind==='draft'){
    return [['扩容弹匣','快手连发','刚毅'],['猎怪弹','高速弹','扩容弹匣'],['巨型弹匣','应急屏障','先发强袭']].map((a,k)=>({
      ...create(60+k,k===2?{items:[id('高速弹')]}:{}),pool:null,mode:'draft',draft:{cards:a.map(id),deal:k+1,page:k===2?2:1,round:1,rerolls:k===0?1:0,
      // Explicit toy pool for testing, never attached to manual drafts.
      pool:k===0?['猎怪弹','高速弹','扩容弹匣','快手连发','刚毅'].map(id):null}
    }))
  }
  return [create(1080),create(1110),create(1122),create(1123,{balance:3200}),
    create(1124,{items:[id('铜皮铁骨')],balance:0}),
    {...create(1127,{items:[id('铜皮铁骨')],balance:0,levels:[1,2,3,1]}),ap:2}]
}
export function delta(prev,now){
  if(!prev)return ['初次观测'];
  const changes=[];
  for(const [k,v] of Object.entries({hero:'英雄',items:'背包',levels:'技能',balance:'余额',kills:'击杀',deaths:'阵亡',level:'等级'}))
    if(JSON.stringify(prev[k])!==JSON.stringify(now?.[k]))changes.push(v);
  return changes
}
