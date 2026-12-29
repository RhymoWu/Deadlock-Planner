import {existingProfile} from './agent/profile-path.mjs';
import {roleLabels,defaultRole} from './agent/roles.mjs';
import {Trends,itemRows} from './knowledge/trends.mjs';
import {GameAssets} from './game-assets.mjs';
import {installation,watcherPath} from '../m0/collector/install.mjs';
import {position,fullscreenArgs,OverlayInput,sameLocalPage} from './window.mjs';
import {runtimeEnv} from './agent/launch.mjs';
import {Personalization} from './agent/personalization.mjs';
import {readStrategy,saveStrategy,ruleLimits} from './agent/strategy.mjs';
import {principles,investmentRule} from './agent/prompts.mjs';
import {panel,LastAdvice} from './agent/panel.mjs';
import {spawn} from 'node:child_process';
import {app,BrowserWindow,Tray,nativeImage,ipcMain,Menu,dialog,safeStorage,screen,utilityProcess,globalShortcut,shell} from 'electron';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {createInterface} from 'node:readline';
import {Session,defaults,profileFor,migrateBudget} from './session.mjs';
import {captureHealth,knowledgeGaps,checkCapture} from './health.mjs';
import {frame,replay} from './frames.mjs';
import {Audit,providers} from './agent/gateway.mjs';
import {Controller} from './agent/controller.mjs';
import {AutoSchedule} from './agent/auto-schedule.mjs';
import {exportMetrics} from './agent/export.mjs';
import {buildReplayExport,replayExportSummary} from './replay-export.mjs';
import {Service} from './knowledge/service.mjs';
import {write} from '../m0/collector/timeline.mjs';

// Keep existing 2.x settings and Windows encrypted keys together. Respect
// explicit test profiles, and never adopt a 1.x or unrelated directory.
const previousProfile=existingProfile(app.getPath('appData'));
const currentProfile=app.getPath('userData');
if(!app.commandLine.hasSwitch('user-data-dir')&&path.basename(currentProfile)==='deadlock-planner-v3'&&
   fs.existsSync(path.join(previousProfile,'settings.json'))&&
   previousProfile!==currentProfile){
  app.setPath('userData',previousProfile);
  app.setPath('sessionData',previousProfile);
}

const here=path.dirname(fileURLToPath(import.meta.url));
const asset=name=>JSON.parse(gunzipSync(fs.readFileSync(path.join(here,name+'.gz'))));
let lib,knowledge,audit,agent,trends;
const local=name=>path.join(app.getPath('userData'),name);
const read=(p,fallback)=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return fallback}};
const valid=id=>/^[1-9]\d{6,10}$/.test(String(id));
const adviceHistory=new LastAdvice();
const input=new OverlayInput();
let personal;
let win,hud,worker,currentId,session,store,secret,remember,root,attempted,liveStatus='',overlay=false,lastTickAt=0,liveTick;
const schedule=new AutoSchedule(poll);
const persist=()=>write(local('settings.json'),store);
const strategyFile=()=>local('coach-strategy.json');
let strategy;
const rememberFile=()=>local('key.bin');
function bind(version,source,id){
  const db=knowledge.store;
  const key='binding-'+createHash('sha256').update(String(id)).digest('hex');
  const saved=['archive','live'].includes(source)&&valid(id)&&version?db.get(key):null;
  const chosen=(saved&&db.load(saved))||(['sample','demo','negative','draft'].includes(source)?db.seed:db.active(version));
  if(source==='live'&&valid(id)&&version&&!saved)db.set(key,chosen.lib.knowledgeId);
  lib=chosen.lib;
  return lib
}
function state(){
  const view=session.view(),learning=personal.view(store.settings.profile);
  return {...view,learning,votes:[...learning.recent,...view.votes].sort((a,b)=>b.at-a.at).slice(0,10),trends:trends.status(),ledger:audit.book(agent.budgetId('recommend')),daily:audit.book(agent.budgetId('qa')),
    agent:agent.state,health:captureHealth({session,relay,monitoring:!!worker,currentId,lastTickAt,chosenHero}),knowledge:{...knowledge.status(),job:knowledge.store.get('job')},
    hasKey:!!secret,remember,overlay,monitoring:!!worker,liveStatus,windowStatus,
    archives:fs.readdirSync(root).filter(x=>valid(x)&&fs.existsSync(path.join(root,x,'broadcast-latest.json'))).sort().reverse()}
}
const thumbs=new Map();
function thumbnail(id){
  if(thumbs.has(id))return thumbs.get(id);
  let url=null;
  try{
    const {width,height,pixels}=assets.icon(id);
    const buf=Buffer.from(pixels);
    for(let i=0;i<buf.length;i+=4)[buf[i],buf[i+2]]=[buf[i+2],buf[i]];
    url=nativeImage.createFromBitmap(buf,{width,height}).resize({width:48,height:48}).toDataURL()
  }catch{}
  thumbs.set(id,url);return url
}
const assets=new GameAssets(),studio=process.argv.includes('--studio');
let streamSession,connection,blockedDeal,relay={};
let tray,viewport,focusWorker,quick,ready=false,latest='',modeOverride='auto',chosenHero=0,manual,manualTimer;
let physicalViewport,focusRetry,probeTimer,quitting=false,hudNotice='';
let renderSerial=0,pendingRender,matchOpen=false;
let announceGame=false,gameTimer;
let windowStatus=studio?'演练模式不监听游戏':'正在启动窗口检测';
function announceDetection(){
  if(!announceGame||!viewport||!overlay||session.source!=='live')return;
  announceGame=false;
  if(!matchOpen)gameTimer=setTimeout(()=>{gameTimer=null;push()},4500)
}
function probeOverlay(){
  clearTimeout(probeTimer);
  probeTimer=setTimeout(()=>{probeTimer=null;push()},5000);
  push()
}
function push(){
  tray?.setToolTip('Deadlock Planner · '+(liveStatus||'等待启动'));
  if(win&&!win.isDestroyed()&&win.isVisible())win.webContents.send('view',state());
  if(!hud||hud.isDestroyed()||!ready)return;
  const {decisions,current,source}=session;
  const previewing=studio&&source!=='live';
  const show=overlay&&(viewport||previewing)&&!quick&&current&&(source==='live'||previewing);
  const inMatch=overlay&&viewport&&!quick&&source==='live'&&matchOpen;
  const status=notice=>({notice,cards:[],draft:current?.mode==='draft'||modeOverride==='draft'});
  const detected=gameTimer&&viewport&&overlay&&!quick&&!matchOpen&&source==='live';
  const fresh=current&&panel(lib,decisions,current,session.me);
  const snapshot=current??relay.frame;
  const me=session.me??snapshot?.players?.find(p=>p.slot===session.slot);
  const scope=source==='live'&&matchOpen&&currentId&&store.settings.agentConsent&&secret&&
    snapshot?.mode==='standard'&&me&&session.slot&&
    (chosenHero?me.hero===chosenHero:snapshot.selfSlot===session.slot)?
    [currentId,session.epoch,session.slot,me.hero,snapshot.version,lib.knowledgeId].join('/'):null;
  const waiting=hudNotice||(!currentId?'等待比赛编号':session.status==='等待当前牌面'?'等待当前牌面':
    current&&!session.me?'确认本人英雄 · Alt+Shift+H':
    current&&!secret?'未启用 AI 建议 · 请配置密钥':
    current&&!store.settings.agentConsent?'未启用 AI 建议 · 请在设置中授权':
    agent.state.busy&&['recommend','skill','draft'].includes(agent.state.task)?agent.state.message:
    fresh?'':current&&!store.settings.auto?'设置中开启直播自动建议':
    current&&agent.state.source==='auto'&&agent.state.code!=='published'&&agent.state.message?agent.state.message:
    current?'准备更新建议':liveStatus.includes('限流')?'转播限流 · 等待重试':'同步对局数据');
  const display=adviceHistory.show(fresh,source==='live'?waiting:'',store.settings.auto?scope:null,me,decisions.build?.expiresAt);
  let data=probeTimer&&viewport&&!quick?{probe:true,cards:[]}:detected?{probe:true,detected:true,cards:[]}:
    inMatch?(display||status(waiting)):show&&fresh;
  if(!data){input.display(null);pendingRender=null;hud.hide();latest='';return}
  if(scope&&data.runId&&session.canReact(data.runId)&&!hudNotice){
    data.interactive=!agent.active&&!agent.pending;
    for(const c of data.cards)if(session.likes.has(c.id))c.vote=1
  }
  const key=JSON.stringify(data);
  if(key!==latest){
    latest=key;
    pendingRender=null;
    for(const c of data.cards){
      try{c.icon=assets.icon(c.id)}catch{c.icon=null}

    }
    if(data.runId){
      data.renderId=++renderSerial;
      pendingRender={runId:data.runId,renderId:data.renderId,tick:current.tick,snapshotAt:current.at,seq:session.serial,sentAt:Date.now()}
    }
    // Snapshot at the recommendation time. An economy tick alone must not re-issue a card.
    if(data.runId&&!data.draft&&!data.notice){
      data.net=session.me?.net;
      data.teamDiff=session.intel?.diff
    }
    input.display(data);
    hud.webContents.send('overlay',data)
  }
  if(!hud.isVisible()){
    hud.setAlwaysOnTop(true,'screen-saver');
    hud.showInactive()
  }
}
function react(payload){
  if(!matchOpen||!currentId||currentId!==session.id||!viewport||!overlay||quick||
     agent.active||agent.pending||!session.react(payload))return;
  personal.vote(session,payload);
  if(payload.vote===-1){
    // The original reason and percentages apply only to the complete set.
    const saved=adviceHistory.saved;
    if(saved){
      saved.panel.cards=saved.panel.cards.filter(c=>c.id!==payload.id).map(c=>({...c,label:'待重算'}));
      saved.panel.reason='已略过该装备，正在重新比较候选';
      if(!saved.panel.cards.length)adviceHistory.clear()
    }
    auto()
  }
  push()
}
function resetPick(){
  if(session)session.focusEnemy=null;
  adviceHistory.clear();
  hudNotice='';
  modeOverride='auto';chosenHero=0;manual=null;blockedDeal=null;clearTimeout(manualTimer);
  quick?.close()
}
function updateViewport(){
  input.reset();
  viewport=physicalViewport?screen.screenToDipRect(null,physicalViewport):null;
  announceDetection();
  place();push()
}
function startFocus(){
  if(quitting||hud.isDestroyed())return;
  const handle=hud.getNativeWindowHandle();
  const id=handle.length===8?handle.readBigUInt64LE().toString():String(handle.readUInt32LE());
  let watcher;
  try{
    watcher=focusWorker=spawn(watcherPath(),['focus',String(process.pid),id],
      {windowsHide:true,env:runtimeEnv(),stdio:['ignore','pipe','ignore']});
  }catch{
    windowStatus='无法启动窗口检测，请检查程序文件';push();return
  }
  createInterface({input:watcher.stdout}).on('line',line=>{
    if(quitting||focusWorker!==watcher)return;
    let rect;try{rect=JSON.parse(line)}catch{return}
    if(rect?.type==='cursor'){input.cursor(rect);return}
    if(rect?.type==='client'){
      const game=rect.game;
      windowStatus=game.pid?'已识别 Deadlock，切回游戏后可自检':'等待 Deadlock 进程';
      if(game.pid&&assets.useGame(game.root)){
        thumbs.clear();knowledge.check();
        if(ready)hud.webContents.send('overlay',{fonts:assets.fonts()})
      }
      // The game can be in the foreground even if the collector is stopped.
      announceGame=!!game.pid;
      push();return
    }
    physicalViewport=Array.isArray(rect)&&rect.length===4&&rect.every(Number.isFinite)?
      {x:rect[0],y:rect[1],width:rect[2],height:rect[3]}:null;
    updateViewport()
  });
  const lost=()=>{
    if(quitting||focusWorker!==watcher)return;
    windowStatus='窗口检测已退出，请检查 PlannerWatch.exe，正在重试';
    focusWorker=null;physicalViewport=null;updateViewport();
    focusRetry=setTimeout(startFocus,5000)
  };
  watcher.on('error',lost);
  watcher.once('exit',lost)
}
function openTools(){
  if(win&&!win.isDestroyed()){win.show();win.focus();return}
  win=windowFor('index.html',{title:'Deadlock Planner 3.0-alpha.1',width:1370,height:890,minWidth:1030,minHeight:730,backgroundColor:'#181b1b'});
  win.once('ready-to-show',()=>{win?.show();push()});
  win.on('closed',()=>{win=null;if(studio)app.quit()})
}
function shortcut(){
  if(quick){quick.close();return}
  const rect=position(viewport??screen.getPrimaryDisplay().workArea);
  const w=quick=windowFor('quick.html',{...rect,width:330,x:rect.x+rect.width-330,height:148,
    alwaysOnTop:true,frame:false,resizable:false,skipTaskbar:true,backgroundColor:'#191b16'});
  push();
  w.once('ready-to-show',()=>{
    if(w.isDestroyed())return;
    w.webContents.send('options',{mode:manual?'draft':modeOverride,
      hero:chosenHero||session.me?.hero,round:manual?.round??session.current?.draft?.round,
      heroes:Object.values(lib.heroes).map(({id,name})=>({id,name})),
      items:Object.values(lib.items).map(({id,name})=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name,'zh'))});
    w.show()
  });
  w.on('closed',()=>{quick=null;push()})
}
function pick(e,x){
  if(!quick||e.sender!==quick.webContents||e.senderFrame!==quick.webContents.mainFrame)return;
  quick.close();
  if(!x||!['auto','standard','draft'].includes(x.mode)||x.hero&&!lib.heroes[x.hero])return;
  if(x.mode==='draft'&&(!x.hero||!Array.isArray(x.cards)||x.cards.length!==3||!x.cards.every(id=>lib.items[id])||![1,2,3,4,5].includes(x.round)))return;
  resetPick();chosenHero=x.hero;modeOverride=x.mode;overlay=true;
  if(session.source!=='live')session.change('live');
  session.slot=0;session.invalidate('');
  if(x.mode==='draft'){
    manual={manual:true,expiresAt:Date.now()+20000,round:x.round,cards:x.cards,deal:Date.now(),hero:x.hero,rerolls:null};
    manualTimer=setTimeout(()=>{
      manual=null;session.invalidate('');poll();push()
    },20000)
  }
  poll();push()
}
function trayIcon(){
  const pixels=Buffer.alloc(32*32*4);
  for(let y=0;y<32;y++)for(let x=0;x<32;x++){
    const d=Math.abs(x-15.5)+Math.abs(y-15.5);
    if(d<16)pixels.set(d>=12||d<=5?[125,203,249,255]:[18,21,21,255],(y*32+x)*4)
  }
  return nativeImage.createFromBitmap(pixels,{width:32,height:32})
}
function launchGame(compatible=false){
  if(!worker)monitor('auto');
  const args=compatible?fullscreenArgs(screen.getPrimaryDisplay()):['-applaunch','1422450','-condebug'];
  const steam=installation().steam;
  const warn=()=>dialog.showErrorBox('Deadlock Planner','未能启动 Steam，请在 Steam 中为 Deadlock 添加启动选项 -condebug 并启动游戏。');
  if(!steam)return warn();
  const p=spawn(path.join(steam,'steam.exe'),args,{stdio:'ignore',detached:true});
  p.on('error',warn);
  p.unref()
}
function createTray(){
  tray=new Tray(trayIcon());tray.setToolTip('Deadlock Planner');
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'显示 / 隐藏推荐    Alt+Shift+B',click:toggle},
    {label:'英雄与模式    Alt+Shift+H',click:shortcut},
    {label:'置顶自检（5 秒）    Alt+Shift+P',click:probeOverlay},
    {label:'新版兼容（本次允许其他新版沿用旧规则）',type:'checkbox',checked:false,click:item=>{
      session.allowNewer=item.checked;
      hudNotice='';
      session.refresh();push()
    }},
    {label:'通过 Steam 启动游戏（开启日志）',click:()=>launchGame()},
    {label:'兼容全屏启动（无边框）',click:()=>launchGame(true)},
    {label:'恢复自动监听',click:()=>{if(!worker)monitor('auto')}},
    {type:'separator'},{label:'设置与回放',click:openTools},{label:'退出',click:()=>app.quit()}
  ]));
  tray.on('click',openTools)
}
function auto(){
  if(hudNotice||!store.settings.agentConsent||!store.settings.auto||session.source!=='live'||!secret||!session.me)return;
  if(!session.fresh()||agent.active||agent.pending||session.decisions.build||session.decisions.draft)return;
  const draft=session.snapshot.mode==='draft';
  if(!draft&&session.decisions.skill&&!session.manualAdvice)return;
  agent.warmAuto();
  if(!schedule.due(session))return;
  agent.start(draft?'draft':'recommend',session.goal||(draft?'选择当前牌面，不提问。':'按局面推荐下一件装备及加点方向。'),'auto')
}
function clearKey(){
  agent.reset();session.revoke();store.settings.agentConsent=false;secret=null;remember=false;store.settings.auto=false;
  for(const entry of Object.values(store.ledgers))delete entry.last;
  agent.autoWorker.stop();schedule.reset();adviceHistory.clear();
  fs.rmSync(rememberFile(),{force:true});persist()
}
function configure(x){
  const s=store.settings;
  if([1,2,3].includes(x.profile)&&x.profile!==s.profile){
    session.overrides={};session.epoch++;session.goal='';session.noActive=false;
    s.profile=x.profile;
    for(const k of ['style','passive','execution','memory','localLearning'])s[k]=profileFor(store).prefs[k]??(k==='localLearning'?profileFor(store).prefs.memory:undefined)??defaults()[k];
  }
  if(x.provider&&Object.hasOwn(providers,x.provider)&&x.provider!==s.provider){
    clearKey();s.provider=x.provider
  }
  for(const [k,allowed] of Object.entries({strategy:['balanced','style','learn','stats'],execution:['normal','hard','easy'],
    style:['none','melee','weapon','spirit','vitality'],refresh:[10,30,60],calls:[1,5,10,24,48,96,240,480],tokens:[4000,12000,24000,48000,96000,192000,384000,960000,1920000],
    engine:['graph','v2','legacy'],autoEngine:['graph','v2','legacy'],position:['top','bottom','right'],passive:[true,false],localLearning:[true,false],memory:[true,false],publicSync:[true,false],agentConsent:[true,false],auto:[true,false]})){
    if(allowed.includes(x[k]))s[k]=x[k]
  }
  if(!s.agentConsent||(!secret&&x.auto===true))s.auto=false;
  if(x.memory===true)s.localLearning=true;
  if(!s.localLearning)s.memory=false;
  if(!s.agentConsent||x.memory===false||x.localLearning===false)agent.reset();
  if(!s.publicSync){knowledge.stop();trends.stop()}
  else if(x.publicSync){knowledge.check(true);trends.update()}
  for(const k of ['style','passive','execution','memory','localLearning'])profileFor(store).prefs[k]=s[k];
  persist();session.refresh();place();
  if(!s.auto||s.autoEngine==='legacy')agent.autoWorker.stop();
  if(!s.auto)adviceHistory.clear();
  if(s.auto&&session.source==='live'&&currentId)poll()
}
function stop(){
  if(worker){
    const w=worker;worker=null;
    w.postMessage('stop');setTimeout(()=>{if(w.pid)w.kill()},2500).unref()
  }
  currentId=null;matchOpen=false;relay={};liveStatus='已停止';agent.reset();agent.autoWorker.stop();schedule.reset();resetPick()
}
function monitor(mode,id){
  if(worker)throw Error();
  if(mode==='id'&&!valid(id))throw Error();
  relay={};resetPick();session.change('live');currentId=null;matchOpen=false;attempted=Date.now();lastTickAt=0;
  liveStatus='连接采集器…';
  const args=mode==='id'?['--live-id',String(id)]:mode==='launch'?['--launch-game']:[];
  let fault;
  const w=worker=utilityProcess.fork(path.join(here,'worker.mjs'),[],{
    stdio:'pipe',env:{...runtimeEnv(),PLANNER_ARGS:JSON.stringify(args),PLANNER_MATCH_DIR:root}
  });
  w.stderr.resume();
  createInterface({input:w.stdout}).on('line',line=>{
    if(w!==worker)return;
    const m=line.match(/^\S+ (\w+) (\{.*\})$/);
    if(!m)return;
    let obj;try{obj=JSON.parse(m[2])}catch{return}
    switch(m[1]){
      case 'warning':
        if(obj.code==='already_running')fault='已有采集实例，请从托盘退出旧版再开启监听';
        if(obj.code==='watcher_failed')fault='无法启动采集，请检查 PlannerWatch.exe';
        if(obj.code==='steam_missing')liveStatus='未找到 Steam，请从 Steam 启动游戏';
        else if(fault)liveStatus=fault;
        else return;
        break;
      case 'game':
        relay={version:obj.version};
        if(obj.running&&obj.version!==knowledge.target.version)knowledge.check();
        clearTimeout(gameTimer);gameTimer=null;announceGame=obj.running;
        if(!obj.running){matchOpen=false;currentId=null;resetPick();session.invalidate('')}
        liveStatus=obj.running?'已检测到游戏 · 等待比赛':'等待 Deadlock 启动';announceDetection();break;
      case 'broadcast_identity_reset':
        resetPick();session.slot=0;session.invalidate('正在核对本人英雄');break;
      case 'broadcast_wait_id':
        resetPick();session.change('live');currentId=null;matchOpen=true;liveStatus='等待比赛编号';break;
      case 'broadcast_subscribing':
        if(!valid(obj.id))return;
        relay={source:obj.source,version:obj.version??relay.version};
        matchOpen=true;hudNotice='';
        currentId=String(obj.id);personal.resume(currentId);session.change('live',[],currentId);attempted=Date.now()-1500;
        streamSession=obj.session;connection=obj.connection;liveTick=undefined;lastTickAt=0;
        liveStatus='已订阅 · 等待转播';agent.warmAuto();break;
      case 'broadcast_self_update':
        if(String(obj.id)===currentId&&obj.connection===connection)poll();
        return;
      case 'broadcast_basic_fields':
        if(String(obj.id)!==currentId)return;
        relay.reduced=({basic:'基础字段',inventory:'背包和经济',roster:'仅阵容'})[obj.level]??'基础字段';break;
      case 'broadcast_stream_unavailable':
        if(String(obj.id)!==currentId)return;
        if(obj.kind==='players')relay.error='转播不可用 · '+obj.status;
        liveStatus=({clock:'时钟',draft:'牌面',players:'玩家数据'})[obj.kind]+'不可用 · '+obj.status;break;
      case 'broadcast_disconnect':
        if(String(obj.id)!==currentId)return;
        if(obj.kind==='players')relay.error=obj.status===429?'限流重试中':'断流重连中';
        liveStatus=obj.status===429?'转播限流 · 等待重试':'转播未就绪 / 断流 · '+(Number(obj.status)||'等待服务');break;
      case 'session_ended':
      case 'broadcast_no_id':
      case 'broadcast_drain':
        if(obj.id!=null&&String(obj.id)!==currentId)return;
        if(currentId)personal.drain(session,push);
        matchOpen=false;currentId=null;resetPick();session.invalidate('对局结束');liveStatus='正在收尾 · 等待赛后数据';break;
      case 'broadcast_stopped':if(String(obj.id)===currentId){matchOpen=false;currentId=null;resetPick();session.invalidate('转播结束')}break;
      case 'saved':personal.saved(obj.matchId,session);liveStatus='已保存赛后报告';break;
      default:return
    }
    push()
  });
  w.on('exit',code=>{
    if(w!==worker)return;
    worker=null;currentId=null;matchOpen=false;liveStatus=fault||(code?'采集退出，请检查编号、网络或其他采集实例':'采集已完成');
    resetPick();session.invalidate(liveStatus);push()
  })
}
function poll(){
  if(session.expire()||adviceHistory.saved?.expiresAt<=Date.now())push();
  if(agent.pending&&Date.now()>=agent.pending.expiresAt){agent.expirePending();push()}
  if(session.playing){session.seek(session.index+1);push();return}
  if(session.source!=='live')return;
  const raw=currentId&&worker?read(path.join(root,currentId,'broadcast-latest.json')):null;
  const matched=raw&&raw.id===currentId&&raw.at>=attempted&&
    (streamSession==null||raw.session===streamSession)&&(connection==null||raw.connection===connection)&&
    Number.isSafeInteger(raw.tick)&&raw.players&&typeof raw.players==='object';
  const valid=matched&&Date.now()-raw.at<15000&&!raw.warmup;
  const updated=matched&&(relay.frame?.at!==raw.at||relay.samples!==raw.samples||relay.frame?.tick!==raw.tick);
  if(matched){
    if(updated)relay.error=null;
    relay.frame=frame(raw);relay.paused=raw.paused;relay.warmup=raw.warmup;relay.samples=raw.samples
  }
  if(valid&&raw.tick!==liveTick){lastTickAt=Date.now();liveTick=raw.tick}
  const current=valid&&Date.now()-lastTickAt<=15000;
  const fresh=current&&!raw.paused;
  const mode=modeOverride==='auto'?raw?.mode:modeOverride;
  const previousNotice=hudNotice;
  hudNotice='';
  if(!manual&&matched&&mode==='standard'&&(!current||raw.paused||raw.gameSec==null)){
    const own=chosenHero?Object.values(raw.players).filter(p=>p.hero===chosenHero):[raw.players[raw.selfSlot]];
    if(own.length===1&&own[0]){
      hudNotice=!current?(raw.warmup?'同步转播中':'等待转播恢复'):raw.paused?'对局暂停':'同步比赛时钟';
      if(session.current||previousNotice!==hudNotice)session.invalidate(hudNotice);
      if(updated||previousNotice!==hudNotice)push();
      return
    }
  }
  if(!fresh&&!manual){
    if(session.current||previousNotice){session.invalidate('等待有效转播');push()}else if(updated)push()
    return
  }
  const s=fresh?{...relay.frame}:{version:knowledge.target.version??lib.version,sec:null,players:[]};
  const mine=s.players.filter(p=>p.hero===chosenHero);
  const candidate=chosenHero?(mine.length===1?mine[0].slot:null):raw?.selfSlot;
  if(manual&&!candidate)s.players=[{slot:1,hero:chosenHero,items:[],levels:[null,null,null,null]}];
  const slot=candidate||(manual?1:0);
  if(session.slot!==slot){session.invalidate('');session.slot=slot}
  s.mode=mode;
  if(mode==='draft'){
    const incoming=raw?.draft;
    const deal=incoming&&JSON.stringify([incoming.hero,incoming.round,incoming.deal,incoming.cards]);
    if(manual&&deal)blockedDeal=deal;
    const d=manual??(deal===blockedDeal?null:incoming);
    if(!d||d.hero!==s.players.find(p=>p.slot===slot)?.hero){if(session.current||session.status!=='等待当前牌面'){session.invalidate('等待当前牌面');push()}else if(updated)push();return}
    if(manual)s.selfSlot=slot;
    s.draft=d
  }else if(mode!=='standard'||s.sec==null||s.sec<0){
    if(session.current||session.status!=='等待确认模式或时钟'){session.invalidate('等待确认模式或时钟');push()}else if(updated)push();return
  }
  session.status='';session.ingestObservation(s);
  const gaps=knowledgeGaps(lib,s);
  const issue=JSON.stringify([s.version,lib.knowledgeId,gaps]);
  if(issue!==relay.issue&&(s.version!==lib.version||Object.values(gaps).some(ids=>ids.length))){
    relay.issue=issue;
    if(store.settings.publicSync&&!relay.requestedSync){relay.requestedSync=true;knowledge.discover()}
  }
  if(checkCapture(s)==='分类异常'){session.invalidate('背包分类异常');hudNotice='背包待核对 · 采集中';push();return}
  if(session.me&&!lib.heroes[session.me.hero])hudNotice='英雄资料待同步 · 采集中';
  else if(mode==='draft'&&gaps.cards.length)hudNotice='牌面资料待同步 · 采集中';
  else if(mode==='standard'&&session.me&&(!Array.isArray(session.me.items)||session.me.items.some(id=>!lib.items[id]))&&!session.decisions.skill)
    hudNotice='背包资料待同步 · 采集中';
  if(!liveStatus.includes('收尾')&&!liveStatus.includes('报告'))liveStatus='接收中 · 转播有延迟';
  if(updated&&!hudNotice&&s.tick===session.current?.tick)personal.observe(session);
  auto();push()
}
function place(){
  if(!hud||hud.isDestroyed())return;
  hud.setBounds(position(viewport??screen.getPrimaryDisplay().workArea))
}
function toggle(){
  clearTimeout(probeTimer);probeTimer=null;
  overlay=!overlay;push()
}
async function command(cmd,x){
  if(cmd==='trends'&&Number.isInteger(x)&&lib.heroes[x]){
    const data=trends.data;
    return {hero:x,own:itemRows(data,lib,x),against:itemRows(data,lib,x,true),start:data?.start,end:data?.end}
  }
  if(cmd==='thumbs')return Object.fromEntries(Object.values(lib.items).filter(i=>i.tier<=4).map(i=>[i.id,thumbnail(i.id)]));
  if(cmd==='focusEnemy'){
    const p=session.current?.players.find(p=>p.slot===x);
    if(x!==0&&!(p?.team>0&&session.me?.team>0&&p.team!==session.me.team))return false;
    session.focusEnemy=x?{slot:p.slot,hero:p.hero}:null;
    session.refresh();push();return true
  }
  if(cmd==='strategy')return {...strategy,ruleLimits,roleLabels,defaultRoles:Object.fromEntries(Object.keys(lib.heroes).map(k=>[k,defaultRole(k)])),principles:[['三色投入',investmentRule],...principles]};
  if(cmd==='saveStrategy'){
    if(secret&&[x.general,x.personal,...Object.values(x.heroes)].some(t=>t.includes(secret)))return false;
    strategy=saveStrategy(strategyFile(),x);
    session.strategy=strategy.rules;
    session.lastPlan=null;session.refresh();push();
    return strategy.rules
  }
  if(cmd==='init')return {state:state(),version:lib.version,statsWindow:lib.window,items:lib.items,heroes:Object.values(lib.heroes).map(({plans,popular,...h})=>h),cases:lib.cases,rounds:lib.rounds};
  if(cmd==='ask'&&['qa','update','draft','skill','recommend'].includes(x.task)&&typeof x.question==='string'){
    session.playing=false;agent.start(x.task,x.question||({draft:'选择当前牌面',skill:'选择技能方向',recommend:'下一件买什么？',update:'检查更新',qa:'介绍游戏机制'})[x.task])
  }else if(cmd==='releaseConstraint'){session.noActive=false;session.goal='';session.revoke()}
  else if(cmd==='cancel')agent.active?.finish('CANCELLED');
  else if(cmd==='clarify'){if(!agent.clarify(x))return false}
  else if(cmd==='trace')return audit.rows(1500);
  else if(cmd==='clearTrace'&&!agent.active)audit.clear();
  else if(cmd==='sync'&&store.settings.publicSync){knowledge.check(true);trends.update(true)}
  else if(cmd==='rollback'&&!knowledge.worker){if(!knowledge.store.rollback())return false}
  else if(cmd==='refreshKB'){
    session.lib=bind(session.current?.version,session.source);session.epoch++;session.refresh()
  }
  else if(cmd==='source'&&['sample','demo','negative','draft'].includes(x)){
    stop();session.change(x)
  }else if(cmd==='monitor'&&['id','auto','launch'].includes(x.mode)){
    if(worker&&x.mode==='id'&&valid(x.id))stop();
    monitor(x.mode,x.id)
  }
  else if(cmd==='stop'){stop();session.invalidate('监听已停止')}
  else if(cmd==='folder')await shell.openPath(root);
  else if(cmd==='archive'&&valid(x)){
    const p=path.join(root,String(x));
    const frames=replay(fs.readFileSync(path.join(p,'broadcast.jsonl'),'utf8'),read(path.join(p,'match.json')),read(path.join(p,'broadcast-latest.json')).version);
    if(!frames.length)throw Error();
    stop();session.change('archive',frames,x)
  }else if(cmd==='seek'){session.playing=false;session.seek(x)}
  else if(cmd==='pause'){session.playing=false}
  else if(cmd==='play'&&session.frames.length){if(session.index===session.frames.length-1)session.seek(0);session.playing=!session.playing}
  else if(cmd==='select'){
    const player=session.current?.players.find(p=>p.slot===x);
    if(session.source==='live'&&player)chosenHero=player.hero;
    session.select(x)
  }
  else if(cmd==='confirm'){session.confirm(x.ids,x.covered,x.ap);auto()}
  else if(cmd==='draft'){
    if(!lib.heroes[x.hero]||!Number.isInteger(x.round)||x.round<1||x.round>5||![1,2,3].includes(x.page)
       ||x.cards.length!==3||!x.cards.every(id=>lib.items[id])||![0,1].includes(x.rerolls))throw Error();
    stop();const deal=Date.now();
    const d={deal,hero:x.hero,expiresAt:Date.now()+20000,cards:x.cards,page:x.page,round:x.round,rerolls:x.rerolls};
    session.change('manual',[{sec:null,mode:'draft',draft:d,version:lib.version,
      players:[{slot:1,hero:x.hero,items:Array.isArray(x.bag)?x.bag.filter(i=>lib.items[i]).slice(0,15):[],levels:[null,null,null,null]}]}])
  }else if(cmd==='settings')configure(x);
  else if(cmd==='overlay')toggle();
  else if(cmd==='vote'&&session.me&&store.settings.localLearning&&lib.items[x.id]&&[1,-1].includes(x.vote)){
    if(session.source==='live'&&session.snapshot?.mode==='standard'){
      const d=session.decisions.build;
      if(!d?.routes.some(r=>r.steps[0]===x.id)||!personal.vote(session,{...x,runId:d.runId}))return false;
      push();return true
    }
    if(!store.settings.memory)return false;
    const p=profileFor(store);
    p.events.push({hero:session.me.hero,mode:session.current.mode??'standard',id:x.id,vote:x.vote,at:Date.now()});
    p.events=p.events.filter(e=>Date.now()-e.at<90*86400000).slice(-300);persist();session.refresh()
  }else if(cmd==='undo'){
    const events=profileFor(store).events,profile=store.settings.profile;
    const last=personal.call('recent',profile)?.[0];
    if(last&&last.at>=(events.at(-1)?.at??0)){
      if(!personal.call('undo',profile))return false
    }else events.pop();
    persist();session.refresh()
  }
  else if(cmd==='erase'){
    if(personal.clear(store.settings.profile)===null||personal.failed)return false;
    delete store.profiles[store.settings.profile];
    for(const k of ['style','passive','execution','memory','localLearning'])store.settings[k]=defaults()[k];
    persist();session.refresh()
  }else if(cmd==='key'){
    if(typeof x?.key!=='string'||!/^[!-~]{8,512}$/.test(x.key))throw Error();
    if(x.remember){
      if(!safeStorage.isEncryptionAvailable())return false;
      const tmp=rememberFile()+'.tmp';
      fs.writeFileSync(tmp,safeStorage.encryptString(JSON.stringify({host:store.settings.provider,key:x.key})));
      fs.renameSync(tmp,rememberFile())
    }else fs.rmSync(rememberFile(),{force:true});
    // The consent scope is the provider. Replacing its credential does not change it.
    secret=x.key;remember=!!x.remember;
    session.revoke();schedule.reset();
  }else if(cmd==='deleteKey')clearKey();

  else if(cmd==='previewReplay'){
    return {summary:replayExportSummary(buildReplayExport(session)),epoch:session.epoch}
  }else if(cmd==='exportReplay'||cmd==='export'){
    const replayFile=cmd==='exportReplay';
    if(replayFile&&x!==session.epoch)return false;
    const data=replayFile?buildReplayExport(session):exportMetrics(audit.rows(-1).reverse());
    const dest=await dialog.showSaveDialog(win,{defaultPath:replayFile?'deadlock-replay.json':'Planner-metrics.json',
      filters:[{name:'JSON',extensions:['json']}]});
    if(dest.canceled)return 'canceled';
    if(!dest.filePath?.toLowerCase().endsWith('.json')||replayFile&&x!==session.epoch)return false;
    write(dest.filePath,JSON.stringify(data))
  }
  push();return true
}
function windowFor(file,options){
  const w=new BrowserWindow({...options,show:false,webPreferences:{preload:path.join(here,'preload.cjs'),
    nodeIntegration:false,contextIsolation:true,sandbox:true,devTools:false,spellcheck:false}});
  w.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  w.webContents.on('will-navigate',e=>e.preventDefault());
  w.webContents.session.setPermissionRequestHandler((_,__,done)=>done(false));
  w.loadFile(path.join(here,file));return w
}
if(!app.requestSingleInstanceLock()){app.quit()}else{
 app.on('second-instance',()=>{if(!worker)monitor('auto')});
 app.whenReady().then(()=>{
  Menu.setApplicationMenu(null);
  root=local('matches');fs.mkdirSync(root,{recursive:true});process.env.PLANNER_MATCH_DIR=root;
  store=read(local('settings.json'),{settings:defaults(),profiles:{},ledgers:{}});
  if(fs.existsSync(rememberFile()))try{
    const v=JSON.parse(safeStorage.decryptString(fs.readFileSync(rememberFile())));
    if(v.host===store.settings.provider){secret=v.key;remember=true}
  }catch{}
  if(store.schema!==1){
    store.settings={...defaults(),provider:store.settings.provider,profile:store.settings.profile??1};
    store.schema=1;persist()
  }
  if(!['graph','v2','legacy'].includes(store.settings.engine))store.settings.engine='graph';
  if(!['graph','v2','legacy'].includes(store.settings.autoEngine))store.settings.autoEngine='graph';
  if(migrateBudget(store))persist();
  store.settings.localLearning??=!!store.settings.memory;
  personal=new Personalization(local('preferences.sqlite'));
  audit=new Audit(local('agent.sqlite'));
  knowledge=new Service(local('knowledge'),()=>store.settings.publicSync,push);
  lib=knowledge.store.seed.lib;
  overlay=!studio;session=new Session(lib,asset('sample'),store,()=>{
    agent?.reset();schedule.reset();
    if(!matchOpen)agent?.autoWorker.stop()
  },studio?'sample':'live',bind);
  trends=new Trends(local('item-stats.gz'),()=>store.settings.publicSync,push);
  session.trends=trends;
  session.personal=personal;
  strategy=readStrategy(strategyFile());session.strategy=strategy.rules;
  agent=new Controller({session,audit,key:()=>secret,push,fork:(...args)=>utilityProcess.fork(...args),
    onAutoEnd:(code,info)=>schedule.ended(code,info),
    seed:knowledge.store.seed,pack:()=>knowledge.store.load(lib.knowledgeId),
    updates:action=>{
      if(action==='check_and_sync')knowledge.check();
      return {...knowledge.status(true),boundKnowledgeId:lib.knowledgeId,queued:!!knowledge.worker}
    }});
  knowledge.check();trends.update();
  setInterval(()=>trends.update(),3600000).unref();
  hud=windowFor('overlay.html',{frame:false,transparent:true,alwaysOnTop:true,focusable:false,skipTaskbar:true,resizable:false,hasShadow:false});
  hud.setIgnoreMouseEvents(true);input.attach(hud,react,()=>screen.getCursorScreenPoint());hud.setAlwaysOnTop(true,'screen-saver');place();
  const fromHud=e=>!hud.isDestroyed()&&e.sender===hud.webContents&&e.senderFrame===hud.webContents.mainFrame;
  ipcMain.on('overlay-buttons',(e,data)=>{if(fromHud(e))input.layout(data)});
  ipcMain.on('overlay-vote',(e,data)=>{if(fromHud(e)&&input.accept(data))react(data)});
  hud.webContents.once('did-finish-load',()=>{hud.webContents.send('overlay',{fonts:assets.fonts()});ready=true;push()});
  ipcMain.on('pick',pick);
  ipcMain.on('overlay-frame',(e,id)=>{
    if(!pendingRender||pendingRender.renderId!==id||hud.isDestroyed()||e.sender!==hud.webContents||
       e.senderFrame!==hud.webContents.mainFrame||!hud.isVisible())return;
    try{audit.log(pendingRender.runId,'overlay.frame',pendingRender)}catch{session.revoke();liveStatus='追踪写入失败';push()}
    pendingRender=null
  });
  ipcMain.handle('planner',async(e,cmd,x)=>{
    if(!win||win.isDestroyed()||e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame||
        !sameLocalPage(e.senderFrame.url,path.join(here,'index.html')))return false;
    try{return await command(cmd,x)}catch{return false}
  });
  globalShortcut.register('Alt+Shift+B',toggle);
  globalShortcut.register('Alt+Shift+H',shortcut);
  if(studio)openTools();
  else{
    globalShortcut.register('Alt+Shift+P',probeOverlay);
    for(const event of ['display-metrics-changed','display-added','display-removed'])screen.on(event,updateViewport);
    createTray();startFocus();monitor('auto');if(!store.settings.agentConsent||!secret)openTools()
  }
  setInterval(poll,650)
 });
 app.on('before-quit',()=>{quitting=true;trends?.stop();knowledge?.stop();clearTimeout(focusRetry);stop();focusWorker?.kill();tray?.destroy();personal?.close()});
 app.on('will-quit',()=>globalShortcut.unregisterAll())
}
