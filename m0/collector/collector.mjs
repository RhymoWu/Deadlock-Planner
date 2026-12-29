import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {GameLog} from './game-log.mjs';
import {installation,installedVersion,watcherPath} from './install.mjs';
import {runtimeEnv} from '../../app/agent/launch.mjs';
import {exportMatch,write} from './timeline.mjs';
import {catalogFiles,readCatalog,validVersion} from './catalog.mjs';
import {Broadcast,pythonStream,steamAccount} from './broadcast.mjs';
import {report as broadcastReport} from './broadcast-report.mjs';

const base='https://api.deadlock-api.com/v1/';
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.dirname(here);
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const valid=id=>/^[1-9]\d{6,10}$/.test(String(id));
const emptyCatalog=()=>({version:null,heroes:[],items:[]});
const seconds=()=>Math.floor(Date.now()/1000);
const allowed=['match_id','start_time','duration_s','match_mode','game_mode','game_mode_version','winning_team','objectives','mid_boss','match_pauses','bot_difficulty','damage_matrix','team_score'];
const playerKeys=['player_slot','hero_id','team','kills','deaths','assists','level','net_worth','ability_points','last_hits','denies','assigned_lane','items','stats','ability_stats','death_details'];
const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
export function sanitized(m){
  const obj={...pick(m,allowed),players:m.players.map(p=>pick(p,playerKeys))};
  return JSON.parse(JSON.stringify(obj,(k,v)=>/account|steam|player_name|nickname|token|salt/i.test(k)?undefined:v));
}
export async function api(route){
  const r=await fetch(base+route,{signal:AbortSignal.timeout(18000),redirect:'error'});
  if(!r.ok){
    const e=new Error('HTTP '+r.status);
    e.status=r.status;e.retry=Number(r.headers.get('retry-after'))||0;
    await r.body?.cancel();throw e;
  }
  return r.json();
}
export function complete(m){
  return m?.duration_s>0 && m.winning_team!=null && Array.isArray(m.players) &&
    m.players.length>0 && (m.game_mode!==1 || m.players.length===12) &&
    new Set(m.players.map(p=>p.player_slot)).size===m.players.length &&
    m.players.every(p=>Number.isInteger(p.player_slot)&&Array.isArray(p.items)&&Array.isArray(p.stats)) &&
    m.players.some(p=>p.stats.length>0);
}
export class Collector{
  constructor({out=path.join(root,'matches'),request=api,now=seconds,quiet=false}={}){
    this.out=out;this.request=request;this.now=now;this.quiet=quiet;
    fs.mkdirSync(out,{recursive:true});
    this.queue=path.join(out,'pending.json');
    this.jobs={};
    try{
      const saved=fs.existsSync(this.queue)?read(this.queue):{};
      for(const [key,job] of Object.entries(saved)){
        if(!Number.isFinite(job?.due)||!Number.isFinite(job.until))continue;
        if(job.id!=null){
          if(!valid(job.id)||key!=='m'+job.id)continue;
          job.id=String(job.id);
          if(!Number.isSafeInteger(job.tries)||job.tries<0)job.tries=0
        }else if(!Number.isSafeInteger(job.start)||key!=='w'+job.start)continue;
        this.jobs[key]=job
      }
    }catch{this.note('queue_unreadable')}
    this.catalogJobs=new Map();this.retryCatalog=new Map();
    this.owner=null;this.running=false;this.version=0;this.nextLive=0;
  }
  save(){write(this.queue,this.jobs)}
  note(type,data={}){
    const row={utc:new Date(this.now()*1000).toISOString(),type,...data};
    fs.appendFileSync(path.join(this.out,'probe.jsonl'),JSON.stringify(row)+'\n');
    if(!this.quiet) console.log(row.utc,type,JSON.stringify(data));
  }
  signal(s){
    if(s.type==='local'){
      this.owner=steamAccount(s.value);this.nextLive=0;
      this.note('local_filter',{available:!!this.owner});
      return
    }
    if(s.type==='game'){
      this.running=s.running;this.version=s.version;this.nextLive=0;
      this.note('game',{running:s.running,version:s.version,source:'deadlock-api'});return
    }
    if(s.type==='warning'){this.note('warning',{code:s.code});return}
    if(s.type==='window' && Number.isInteger(s.start)){
      this.nextLive=0;
      const key='w'+s.start;
      this.jobs[key]??={start:s.start,due:this.now()+60,version:s.version,until:this.now()+9000};
      this.save();this.note('session_hint',{start:s.start});return
    }
    if(s.type==='end'){
      const job=this.jobs['w'+s.start];
      if(job){job.due=this.now();job.until=this.now()+1800}
      for(const j of Object.values(this.jobs))if(j.id)j.due=this.now();
      this.save();this.note('session_ended');return
    }
    if(s.type==='ticket')this.add(s.id,s.type,s.version);
  }
  add(id,source,version){
    if(!valid(id))return;
    const k='m'+id;
    if(fs.existsSync(path.join(this.out,String(id),'done.json')))return;
    if(this.jobs[k])return;
    this.jobs[k]={id:String(id),source,version,due:this.now(),tries:0,until:this.now()+9000};
    this.save();this.note('id_candidate',{id:String(id),source});
  }
  async catalog(v){
    if(!validVersion(v))return emptyCatalog();
    if(this.catalogJobs.has(v))return this.catalogJobs.get(v);
    const files=catalogFiles(v,this.out);
    for(const f of files){
      const cat=readCatalog(f,v);
      if(cat)return cat
    }
    if(this.retryCatalog.get(v)>this.now())return emptyCatalog();
    const job=this.downloadCatalog(v,files[0]);
    this.catalogJobs.set(v,job);
    try{return await job}finally{this.catalogJobs.delete(v)}
  }
  async downloadCatalog(v,file){
    try{
      const info=await this.request('assets/steam-info?client_version='+v);
      if(info.client_version!==v)throw Error('wrong version');
      const suffix='?language=schinese&client_version='+v;
      const [heroes,items]=await Promise.all([this.request('assets/heroes'+suffix+'&only_active=true'),this.request('assets/items'+suffix)]);
      if(!heroes.length||!items.length)throw Error('empty catalog');
      const pack={version:v,heroes:heroes.map(h=>pick(h,['id','name','items'])),items:items.map(i=>pick(i,['id','name','class_name','type','cost','shopable','is_event_item']))};
      if([heroes,items].some(rows=>rows.some(r=>!validVersion(r?.id))||new Set(rows.map(r=>r.id)).size!==rows.length))throw Error('invalid catalog');
      write(file,pack);this.retryCatalog.delete(v);this.note('catalog_ready',{version:v});return pack;
    }catch(e){
      this.retryCatalog.set(v,this.now()+Math.max(300,e.retry||0));
      this.note('fallback_catalog',{requested:v,status:e.status??0});
      return {version:null,heroes:[],items:[]};
    }
  }
  startManual(id,version){
    this.broadcast.signal({type:'game',running:true,version});
    this.broadcast.signal({type:'window',start:this.now()});
    this.broadcast.candidate(id,'manual');
    // The asset service may be offline long before the live relay goes down.
    void this.catalog(version).catch(()=>{})
  }
  async discoverActive(){
    const owner=this.owner,version=this.version;
    const rows=await this.request('matches/active');
    if(!owner||owner!==this.owner||version!==this.version||!this.running)return;
    const mine=rows.filter(x=>valid(x.match_id)&&x.players?.some(p=>!p.abandoned&&Number(p.account_id)===this.owner));
    this.note('active',{rows:rows.length,matched:mine.length});
    for(const m of mine){
      const age=this.now()-m.start_time;
      if(!Number.isInteger(m.start_time)||age< -60||age>7200||fs.existsSync(path.join(this.out,String(m.match_id),'done.json')))continue;
      const snapshot=pick(m,['match_id','start_time','duration_s','match_score','net_worth_team_0','net_worth_team_1','objectives_mask_team0','objectives_mask_team1']);
      snapshot.players=m.players.map(p=>pick(p,['hero_id','team','abandoned']));
      const dir=path.join(this.out,String(m.match_id));fs.mkdirSync(dir,{recursive:true});
      fs.appendFileSync(path.join(dir,'active.jsonl'),JSON.stringify({at:this.now(),...snapshot})+'\n');
      this.add(m.match_id,'active',this.version);
      const b=this.broadcast;
      if(mine.length!==1||!b||b.ctrl||!b.running||b.lastEnded===String(m.match_id))continue;
      if(!b.start)b.signal({type:'window',start:m.start_time});
      if(Math.abs(m.start_time-b.start)<=210)b.candidate(m.match_id,'active');
    }
  }
  async discoverWindow(job){
    const owner=this.owner;
    if(!owner)return;
    const params=new URLSearchParams({min_unix_timestamp:job.start-210,max_unix_timestamp:job.start+210,
      match_mode:'coop_bot,private_lobby,ranked,unranked',game_mode:'normal,street_brawl',
      include_info:'true',include_player_info:'true',limit:'1000'});
    const rows=await this.request('matches/metadata?'+params);
    if(owner!==this.owner)return;
    const mine=rows.filter(x=>x.players?.some(p=>Number(p.account_id)===owner));
    this.note('index',{rows:rows.length,matched:mine.length,atLimit:rows.length>=1000});
    for(const m of mine)this.add(m.match_id,'index',job.version);
    if(mine.length===1&&this.running&&this.broadcast?.start===job.start&&!this.broadcast.ctrl&&
       Math.abs(mine[0].start_time-job.start)<=210&&mine[0].winning_team==null)
      this.broadcast.candidate(mine[0].match_id,'index');
  }
  async pull(id,v,manual=false){
    if(!valid(id))throw Error('Invalid match ID');
    const dir=path.join(this.out,String(id));
    const data=await this.request('matches/'+id+'/metadata');
    const m=data.match_info;
    if(!m||String(m.match_id)!==String(id)||!Array.isArray(m.players))throw Error('Unexpected match response');
    if(!manual&&(!this.owner||!m.players.some(p=>Number(p.account_id)===this.owner))){
      this.note('ownership_not_verified',{id});return false
    }
    fs.mkdirSync(dir,{recursive:true});
    const safe=sanitized(m);
    if(!complete(safe)){
      write(path.join(dir,'partial.json'),safe);
      this.note('partial',{id,rows:m.players.length});return false
    }
    write(path.join(dir,'match.json'),safe);
    const report=exportMatch(dir,safe,await this.catalog(v),v);
    write(path.join(dir,'done.json'),{...report,fetched:this.now()});
    if(fs.existsSync(path.join(dir,'broadcast-latest.json'))){
      try{broadcastReport(dir)}catch(e){this.note('broadcast_report_error',{id,code:e.code??e.name})}
    }
    this.note('saved',report);
    if(!this.quiet)console.log('已保存 '+path.join(dir,'index.html'));
    if(manual)return true;
    for(const [k,j] of Object.entries(this.jobs)){
      if(j.id===String(id)||Math.abs(j.start-m.start_time)<=210)delete this.jobs[k];
    }
    this.save();return true;
  }
  async tick(){
    const now=this.now();
    if(this.running&&this.retryCatalog.get(this.version)<=now){
      this.retryCatalog.delete(this.version);void this.catalog(this.version).catch(()=>{})
    }
    if(!this.owner)return;
    if(this.running&&this.broadcast&&!this.broadcast.ctrl&&this.nextLive<=now){
      this.nextLive=now+(this.broadcast.start?45:90);
      try{await this.discoverActive()}catch(e){if(e.status===429)this.nextLive=now+Math.max(300,e.retry||0);this.note('active_error',{status:e.status??0})}
    }
    for(const [key,j] of Object.entries(this.jobs)){
      if(!this.jobs[key])continue;
      if(j.id && fs.existsSync(path.join(this.out,j.id,'done.json'))){delete this.jobs[key];this.save();continue}
      if(j.until<now){delete this.jobs[key];this.note('expired',{key});this.save();continue}
      if(j.due>now)continue;
      // Wait for the match to end before querying post-match metadata.
      const b=this.broadcast,discovered=b?.id===j.id&&j.id&&['active','index'].includes(b.source);
      if(b?.start&&(j.id===b.id&&!discovered||j.start===b.start&&b.ctrl))continue;
      if(discovered)j.due=now+300;
      else j.due=now+(j.id?[15,30,60,120][Math.min(j.tries++,3)]:120);
      try{
        if(j.id){if(await this.pull(j.id,j.version)&&discovered&&b.id===j.id)b.end()}
        else await this.discoverWindow(j)
      }catch(e){
        this.note('query_error',{key,status:e.status??0,reason:e.name});
        if(e.status===429)j.due=now+Math.max(300,e.retry||0);
      }
      this.save();
    }
  }
}
export async function main(args){
  const opt=k=>args.includes(k)?args[args.indexOf(k)+1]:undefined;
  if(args.includes('--live-only')||args.includes('--overwolf'))throw Error('旧采集模式已停用，请使用启动API实时采集.cmd');
  const out=process.env.PLANNER_MATCH_DIR||path.join(root,'matches');
  const collector=new Collector({out});
  const id=opt('--match'),manual=opt('--live-id'),v=Number(opt('--version'))||null;
  if(['--match','--live-id'].some(k=>args.includes(k)&&!valid(opt(k))) || (id&&manual))throw Error('请输入一个有效的比赛号');
  if(id){
    const version=v||installedVersion(opt('--game')||installation().game);
    if(!v)console.warn('历史版本未指定，按本机资料尝试解析。可用 --version 指定历史版本。');
    if(!await collector.pull(id,version,true))throw Error('Not finalized. Partial snapshot only.');
    return;
  }
  const broadcast=collector.broadcast=new Broadcast(out,(type,data)=>collector.note(type,data),pythonStream);
  process.on('exit',()=>broadcast.stop());
  process.on('SIGINT',()=>process.exit(0));
  process.parentPort?.on('message',e=>{if(e.data==='stop')process.exit(0)});
  process.parentPort?.start?.();
  if(opt('--seconds'))setTimeout(()=>process.exit(0),Number(opt('--seconds'))*1000).unref();
  if(manual){
    if(fs.existsSync(path.join(out,manual,'done.json')))throw Error('本场已有赛后报告');
    const version=v||installedVersion(opt('--game')||installation().game);
    collector.startManual(manual,version);
    // No local game signals. Stop after metadata becomes available and the relay drains.
    let busy=false;
    const poll=setInterval(async()=>{
      if(busy)return;
      busy=true;
      try{
        if(await collector.pull(manual,version,true)){
          clearInterval(poll);broadcast.end();
        }
      }catch(e){collector.note('metadata_pending',{id:manual,status:e.status??0})}
      finally{busy=false}
    },300000);
    return;
  }
  const flags=['signals',String(process.pid)];
  if(opt('--game'))flags.push(path.resolve(opt('--game')));
  const worker=spawn(watcherPath(),flags,{env:runtimeEnv(),windowsHide:true,stdio:['ignore','pipe','inherit']});
  let log;
  worker.on('error',()=>{collector.note('warning',{code:'watcher_failed'});process.exitCode=1;clearInterval(timer)});
  console.log('Deadlock API 直播与赛后采集。赛后保留至少 3 分钟并等待已保存，按 Ctrl+C 停止。',out);
  const input=createInterface({input:worker.stdout});
  let launch=args.includes('--launch-game') && !!collector?.broadcast;
  function handle(s){
    if(s.type==='warning'&&s.code==='already_running'){
      collector.note('warning',{code:s.code});
      console.error('局内采集已经运行。切换模式请先关闭原采集窗口。');
      return;
    }
    if(s.type==='game'&&s.running&&s.version)collector.catalog(s.version).catch(e=>console.error(e.message));
    if(s.type==='game'&&launch){
      launch=false;
      if(s.running) console.warn('游戏已运行，若没有新日志请退出游戏后重新用此脚本启动。');
      else {
        const steamPath=opt('--steam')||installation().steam;
        if(!steamPath)collector.note('warning',{code:'steam_missing'});
        else{
          const steam=spawn(path.join(steamPath,'steam.exe'),['-applaunch','1422450','-condebug'],{stdio:'ignore',detached:true});
          steam.on('error',()=>collector.note('warning',{code:'steam_missing'}));
          steam.unref();
        }
      }
    }
    try{collector?.broadcast?.signal(s)}catch(e){console.error('直播记录失败',e.code??e.name)}
    try{collector.signal(s)}catch(e){console.error('接口监听异常',e.code??e.name)}
  }
  input.on('line',line=>{
    let s;
    try{s=JSON.parse(line)}catch{return}
    if(s.type==='client'){
      if(log?.start)handle({type:'end',start:log.start});
      log=new GameLog(s.game);
      handle({type:'game',running:!!s.game.pid,version:log.version})
    }else if(s.type==='tick'){
      for(const event of log?.tick()??[])handle(event)
    }else if(s.type==='local'||s.type==='warning')handle(s)
  });
  let busy=false;
  const timer=collector&&setInterval(async()=>{
    if(busy)return;
    busy=true;
    try{await collector.tick()}catch(e){console.error('采集异常',e.name)}finally{busy=false}
  },1500);
  worker.on('exit',code=>{clearInterval(timer);collector?.broadcast?.stop();process.exitCode=code||0});
  process.on('exit',()=>worker.kill());
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1});
