import fs from 'node:fs';
import path from 'node:path';

export const stamp=t=>Number.isInteger(t)&&t>=0?String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0'):'—';
const types={65536:0,196608:1,458752:2,983040:3};
export function decode(match,cat){
  const items=new Map(cat.items.map(i=>[i.id,i]));
  return match.players.map(p=>{
    const h=cat.heroes.find(h=>h.id===p.hero_id);
    const keys=[1,2,3,4].map(slot=>h?.items?.['signature'+slot]);
    const events=[];
    const levels=[-1,-1,-1,-1];
    const source=(p.items??[]).map((v,index)=>({...v,index})).sort((a,b)=>a.game_time_s-b.game_time_s||a.index-b.index);
    for(const x of source){
      const def=items.get(x.item_id);
      const slot=def?.class_name?keys.indexOf(def.class_name)+1:0;
      const t=x.game_time_s;
      const base={time:t,at:stamp(t),source:x.index,itemId:x.item_id,name:def?.name||'#'+x.item_id,upgradeId:x.upgrade_id,upgradeInfo:x.upgrade_info};
      if(def?.type==='upgrade'){
        events.push({...base,kind:'购入'});
        if(x.sold_time_s>0)events.push({...base,kind:'离开背包',time:x.sold_time_s,at:stamp(x.sold_time_s)});
      }else if(def?.type==='ability'&&slot){
        const tier=types[x.upgrade_info];
        const valid=tier!==undefined && levels[slot-1]+1===tier && (tier===0)===(x.upgrade_id===0);
        if(valid)levels[slot-1]=tier;
        events.push({...base,slot,kind:valid?(tier===0?'解锁':'升级'):'待核技能',tier:valid?tier:null});
      }else events.push({...base,kind:def?.type==='ability'?'附属技能':'未识别'});
    }
    events.sort((a,b)=>a.time-b.time||a.source-b.source);
    return {slot:p.player_slot,team:p.team,heroId:p.hero_id,hero:h?.name||'#'+p.hero_id,
      kda:[p.kills,p.deaths,p.assists].join('/'),net:p.net_worth,levels,events,stats:p.stats??[]};
  }).sort((a,b)=>a.slot-b.slot);
}
function csv(rows){
  const cell=x=>'"'+String(x??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
  return '\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
export function write(file,data){
  const tmp=file+'.tmp-'+process.pid;
  fs.writeFileSync(tmp,typeof data==='string'?data:JSON.stringify(data,null,2)+'\n');
  fs.renameSync(tmp,file);
}
export function exportMatch(dir,m,cat,version){
  const rows=decode(m,cat),raw=rows.flatMap(p=>p.events);
  const head=['槽位','阵营','英雄','时间秒','分秒','事件','名称','技能键位','强化档','物品或技能ID','upgrade_id','upgrade_info','原始序号从0开始'];
  const lines=rows.flatMap(p=>p.events.map(e=>[p.slot,p.team,p.hero,e.time,e.at,e.kind,e.name,e.slot,e.tier,e.itemId,e.upgradeId,e.upgradeInfo,e.source]));
  const coverage={matchId:m.match_id,client:version,catalog:cat.version,exactCatalog:Number.isSafeInteger(version)&&version===cat.version,
    duration:m.duration_s,slots:rows.length,uniqueSlots:new Set(rows.map(p=>p.slot)).size,
    rawRows:m.players.reduce((n,p)=>n+(p.items?.length||0),0),
    counts:Object.fromEntries([...new Set(raw.map(e=>e.kind))].map(k=>[k,raw.filter(e=>e.kind===k).length])),
    statRows:rows.reduce((n,p)=>n+p.stats.length,0)};
  write(path.join(dir,'timeline.json'),{coverage,players:rows});
  write(path.join(dir,'timeline.csv'),csv([head,...lines]));
  const keys=['time_stamp_s','net_worth','level','ability_points','kills','deaths','assists','player_damage','player_damage_taken','player_healing','self_healing','teammate_healing'];
  write(path.join(dir,'stats.csv'),csv([['槽位','英雄',...keys],...rows.flatMap(p=>p.stats.map(s=>[p.slot,p.hero,...keys.map(k=>s[k])]))]));
  const body=fs.readFileSync(new URL('viewer.html',import.meta.url),'utf8');
  const data=JSON.stringify({coverage,players:rows.map(({stats,...p})=>p)}).replaceAll('<','\\u003c');
  write(path.join(dir,'index.html'),body.replace('/*MATCH*/null',()=>data));
  return coverage;
}
