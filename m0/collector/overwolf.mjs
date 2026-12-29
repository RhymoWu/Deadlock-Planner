import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {write} from './timeline.mjs';
import {summary,cleanRoster,cleanItems} from '../gep.mjs';

const app=fileURLToPath(new URL('../overwolf/',import.meta.url));
const states={waiting:'面板已连接，等你启动 Deadlock',registering:'检测到游戏，正在订阅',
  subscribed:'订阅成功',unavailable:'未返回 match_info',failed:'注册失败',error:'事件流异常',closed:'游戏已退出'};

export function configure(out){
  const dir=path.join(out,'gep');
  fs.mkdirSync(dir,{recursive:true});
  const root=path.dirname(out);
  const file=fs.readdirSync(root).filter(x=>/^catalog-\d+\.json$/.test(x))
    .sort((a,b)=>a.localeCompare(b,'en',{numeric:true})).at(-1);
  const catalog=JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
  const names=list=>Object.fromEntries(list.map(x=>[x.id,x.name]));
  const cfg={output:path.resolve(dir,'native.json'),version:catalog.version,
    heroes:names(catalog.heroes),items:names(catalog.items.filter(x=>x.type==='upgrade'))};
  const src='globalThis.PlannerConfig='+JSON.stringify(cfg)+';\n';
  const dest=path.join(app,'config.js');
  if(!fs.existsSync(dest)||fs.readFileSync(dest,'utf8')!==src)write(dest,src);
  return cfg;
}
export function readNative(out,now=Date.now()){
  // The app overwrites its own snapshot. Skip partial writes and stale heartbeats.
  try{
    const file=path.join(out,'gep','native.json');
    if(!fs.existsSync(file)||fs.statSync(file).size>1024*1024)return null;
    const s=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(s.gameId!==24482||!Object.hasOwn(states,s.status)||!/^\d{13}-\d+$/.test(s.session)||
       !Number.isSafeInteger(s.updated)||Math.abs(now-s.updated)>8000)return null;
    const pick=(obj,clean)=>Object.fromEntries(Object.entries(obj).filter(([k])=>/^\d{1,2}$/.test(k))
      .map(([k,v])=>[k,clean(v)]).filter(([,v])=>v!==null));
    const numbers=(obj,keys)=>Object.fromEntries(keys.filter(k=>Number.isSafeInteger(obj?.[k])&&obj[k]>=0).map(k=>[k,obj[k]]));
    const row={session:s.session,updated:s.updated,status:s.status,ended:s.ended===true,
      matchId:Number.isSafeInteger(s.matchId)?s.matchId:null,
      mode:['Normal','StreetBrawl'].includes(s.mode)?s.mode:null,
      phase:['Init','WaitingForPlayersToJoin','PreGameWait','GameInProgress','PostGame'].includes(s.phase)?s.phase:null,
      clock:/^\d{1,3}:[0-5]\d$/.test(s.clock)?s.clock:null,shop:typeof s.shop==='boolean'?s.shop:null,
      received:Number.isSafeInteger(s.received)?s.received:null,invalid:Number.isInteger(s.invalid)?s.invalid:0,
      events:numbers(s.events,['kill','death','assist','tower_destroyed']),
      receipts:numbers(s.receipts,['info','events','snapshot']),
      teamScore:s.teamScore?numbers(s.teamScore,['amber','sapphire']):null,
      paused:typeof s.paused==='boolean'?s.paused:null,
      itemUpdates:Number.isSafeInteger(s.itemUpdates)?s.itemUpdates:undefined,
      roster:pick(s.roster,cleanRoster),items:pick(s.items,cleanItems),
      changes:s.changes.slice(-128).filter(c=>Number.isSafeInteger(c.at)&&Number.isInteger(c.slot))
        .map(c=>({at:c.at,slot:c.slot,initial:c.initial===true,items:cleanItems(c.items)})).filter(c=>c.items)};
    return {...row,counts:summary(row)};
  }catch{return null}
}
export function describe(row){
  if(!row)return '未收到本地测试面板心跳，不能确认 GEP 已接入';
  const c=row.counts;
  return [states[row.status],row.ended?'本局结束':row.phase,row.matchId&&'比赛 '+row.matchId,
    '英雄 '+c.heroes+'/'+(c.expected??'?'),'装备列表 '+c.itemSlots,'有装备 '+c.nonempty,
    '同槽位英雄与装备 '+c.paired,'列表变更 '+c.changes,'本人槽位 '+(c.local??'未知'),
    row.invalid?'解析异常 '+row.invalid:null].filter(Boolean).join(' · ');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url&&process.argv.includes('--check')){
  const row=readNative(path.resolve(app,'../matches'));
  console.log('测试应用目录 '+app);
  console.log(describe(row));
  if(!row)console.log('先完成应用加载，当前无法用开局验证装备和全员数据。');
  else{
    console.log('有效回调统计',row.receipts);
    if(row.status==='subscribed'&&!row.counts.itemSlots)console.log('已订阅，尚未收到装备列表。');
  }
}
export function watchOverwolf(out,{required=false,log=console.log}={}){
  const dir=path.join(out,'gep');
  let lastUpdate=0,lastLabel='',lastBody='',connected=false,lastReport=0;
  if(required){
    configure(out);
    log('Overwolf 测试应用目录 '+app);
    log('请先在 Packages 中加载并启动 Deadlock Planner。看到「面板已连接」后再开游戏。');
  }
  return function poll(now=Date.now()){
    const row=readNative(out,now);
    if(!row){
      if(connected||(required&&now-lastReport>=30000)){
        log('Overwolf · '+describe(null)+'。检查开发者白名单、面板和文件权限。OCR 可独立运行。');
        lastReport=now;
      }
      connected=false;
      return;
    }
    if(row.updated===lastUpdate)return;
    const text=describe(row);
    if(!connected||lastLabel!==text||now-lastReport>=30000){log('Overwolf · '+text);lastLabel=text;lastReport=now}
    connected=true;
    const {changes,updated,received,receipts,...rest}=row;
    const body=JSON.stringify(rest);
    if(body!==lastBody){
      const record={utc:new Date(updated).toISOString(),source:'overwolf-native',...rest,received,receipts};
      if(row.received&&row.status!=='waiting'){
        const file=path.join(dir,row.session+'.jsonl');
        fs.appendFileSync(file,JSON.stringify(record)+'\n');
      }
      lastBody=body;
    }
    write(path.join(dir,'latest.json'),row);
    lastUpdate=updated;
    if(row.matchId&&row.status==='subscribed'&&!row.ended)return row.matchId;
  };
}
