import {launch} from '../../app/agent/launch.mjs';
import {createInterface} from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import {report} from './broadcast-report.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {write} from './timeline.mjs';
import {snapshot} from './api-state.mjs';

// Use the public controller's identity only in memory to locate the local slot.
// Neither the SQL text nor the persisted player rows contain account values.
const extra={
  team:'m_iTeamNum',lane:'m_nAssignedLane',balance:'m_iGold',apNet:'m_iAPNetWorth',
  lastHits:'m_iLastHits',denies:'m_iDenies',alive:'m_bAlive',heroDamage:'m_iHeroDamage',
  healing:'m_iHeroHealing',selfHealing:'m_iSelfHealing',objectiveDamage:'m_iObjectiveDamage',
  ultimateTrained:'m_bUltimateTrained',ultimateStart:'m_flUltimateCooldownStart',ultimateEnd:'m_flUltimateCooldownEnd'
};
const projection=Object.entries(extra).map(([k,v])=>'"'+(['team','lane'].includes(k)?'':'m_PlayerDataGlobal__')+v+'" as "api_'+k+'"').join(', ');
const queries={
  players:'SELECT tick, "m_unLobbyPlayerSlot" as slot, "m_PlayerDataGlobal__m_nHeroID" as hero, "m_PlayerDataGlobal__m_iLevel" as lvl, "m_PlayerDataGlobal__m_iGoldNetWorth" as gold, "m_PlayerDataGlobal__m_iPlayerKills" as kills, "m_PlayerDataGlobal__m_iDeaths" as deaths, "m_PlayerDataGlobal__m_iPlayerAssists" as assists, "m_PlayerDataGlobal__m_vecUpgrades" as items, "m_PlayerDataGlobal__m_vecAbilityUpgradeState__m_ItemID" as skills, "m_PlayerDataGlobal__m_vecAbilityUpgradeState__m_nUpgradeInfo" as upgrades, '+projection+' FROM CCitadelPlayerController',
  clock:'SELECT tick, "m_pGameRules__m_nMatchClockUpdateTick" as ref, "m_pGameRules__m_flMatchClockAtLastUpdate" as clock, "m_pGameRules__m_bGamePaused" as paused FROM CCitadelGameRulesProxy'
};
const basicQuery=queries.players.replace(', '+projection,'');
const baseClock=queries.clock;
const minimalPlayers='SELECT tick, "m_unLobbyPlayerSlot" as slot, "m_PlayerDataGlobal__m_nHeroID" as hero, "m_PlayerDataGlobal__m_iGoldNetWorth" as gold, "m_PlayerDataGlobal__m_vecUpgrades" as items FROM CCitadelPlayerController';
const minimalRoster='SELECT tick, "m_unLobbyPlayerSlot" as slot, "m_PlayerDataGlobal__m_nHeroID" as hero FROM CCitadelPlayerController';
queries.players=queries.players.replace(' FROM ', ', "m_steamID" as local_identity FROM ');
queries.clock=baseClock.replace(' FROM ', ', "m_pGameRules__m_eGameMode" as game_kind, "m_pGameRules__m_tStreetBrawl__m_iRound" as round_no FROM ');
queries.draft='SELECT tick, "m_nHeroID" as hero, "m_ItemDraftRoundState__m_vecOptions__m_unItemID" as cards, "m_ItemDraftRoundState__m_vecOptions__m_bHasBeenDrafted" as taken, "m_ItemDraftRoundState__m_nID" as deal_no, "m_ItemDraftRoundState__m_nRoundsRemaining" as left_count, "m_ItemDraftRoundState__m_nRoundsTotal" as total_count FROM CCitadelPlayerPawn';
const decode=h=>typeof h==='string' && /^[0-9a-f]{8}(00000000)?$/i.test(h)?Buffer.from(h,'hex').readUInt32LE():Number.isSafeInteger(h)?h:null;
export function decodeMode(raw){
  const n=typeof raw==='string'&&/^[0-9a-f]{2}(?:00){0,7}$/i.test(raw)?parseInt(raw.slice(0,2),16):raw;
  return n===4?'draft':n===1?'standard':null
}
// The Windows registry exposes ActiveUser (REG_DWORD) as a signed Int32.
// The API and SteamID64 use the unsigned account number. Never persist it.
export function steamAccount(raw){
  if(typeof raw==='string'&&/^-?\d{1,10}$/.test(raw))raw=Number(raw);
  return Number.isInteger(raw)&&raw!==0&&raw>=-2147483648&&raw<=4294967295?raw>>>0:null
}
export function matchIdentity(identity,owner){
  const account=steamAccount(owner);
  if(!account||typeof identity!=='string'||!/^\d{17}$/.test(identity))return false;
  return BigInt(identity)===76561197960265728n+BigInt(account)
}
export function decodeDraft(row){
  if(!Number.isInteger(row.hero)||!Array.isArray(row.cards)||row.cards.length!==3)return null;
  const cards=row.cards.map(decode);
  if(cards.some(i=>!(i>0)))return null;
  if(row.taken!=null&&(!Array.isArray(row.taken)||row.taken.length!==3||row.taken.some(x=>x!==false)))return null;
  const page=row.total_count-row.left_count+1;
  return {cards,deal:decode(row.deal_no),page:[1,2,3].includes(page)?page:null,rerolls:null}
}
export function player(row){
  const slot=decode(row.slot),hero=typeof row.hero==='string'&&/^[1-9]\d{0,9}$/.test(row.hero)?Number(row.hero):row.hero;
  if(!(slot>=1&&slot<=12&&Number.isSafeInteger(hero)&&hero>0&&Number.isInteger(row.tick)))return;
  const ids=a=>Array.isArray(a)?a.map(decode):null;
  return {slot,hero,level:row.lvl,net:row.gold,kills:row.kills,deaths:row.deaths,assists:row.assists,
     ...Object.fromEntries(Object.keys(extra).map(k=>{const x=row['api_'+k];return [k,Number.isFinite(x)||typeof x==='boolean'?x:null]})),
    items:ids(row.items),skills:ids(row.skills),upgrades:ids(row.upgrades)};
}
export function clockAt(ref,tick,liveStandard=false){
  // The rules stream emits changes only. Stable running clocks can be silent
  // for over a minute while player ticks keep advancing at 64 Hz.
  const limit=liveStandard&&!ref?.paused?120:20;
  if(!ref||![tick,ref.tick,ref.ref,ref.clock].every(Number.isFinite)||typeof ref.paused!=='boolean'
     ||ref.ref<=0||ref.ref>ref.tick+1||tick<ref.ref||tick-ref.tick>64*limit||ref.tick-tick>64*20)return null;
  return ref.clock+(ref.paused?0:(tick-ref.ref)/64);
}

const queryFor=(kind,basic)=>basic==='roster'?minimalRoster:basic==='inventory'?minimalPlayers:basic?(kind==='clock'?baseClock:basicQuery):queries[kind];

// A missing interpreter can fall back only before opening a subscription.
export async function pythonStream(id,kind,signal,emit,basic=false){
  if(signal.aborted)return;
  const child=launch(['--collect']);
  let ready=false,done=false,error;
  child.on('error',()=>{});
  child.stdin.on('error',()=>{});
  const cancel=()=>child.kill();
  const timer=setTimeout(cancel,5000);
  signal.addEventListener('abort',cancel,{once:true});
  try{
    child.stdin.write(JSON.stringify({id:String(id),kind,query:queryFor(kind,basic)})+'\n');
    for await(const line of createInterface({input:child.stdout,crlfDelay:Infinity})){
      if(signal.aborted)return;
      const msg=JSON.parse(line);
      if(msg.ready){clearTimeout(timer);ready=true}
      if(msg.row)emit(msg.row);
      if(msg.done||msg.error){done=true;error=msg.error;break}
    }
  }finally{
    signal.removeEventListener('abort',cancel);
    clearTimeout(timer);cancel()
  }
  if(signal.aborted)return;
  if(!ready)return stream(id,kind,signal,emit,basic);
  if(error||!done)throw Object.assign(Error('relay_error'),error)
}
export async function stream(id,kind,signal,emit,basic=false){
  const timeout=new AbortController();
  let timer,reader;
  const cancel=()=>{reader?.cancel().catch(()=>{})};
  const combined=AbortSignal.any([signal,timeout.signal]);
  combined.addEventListener('abort',cancel,{once:true});
  const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>timeout.abort(),60000)};
  reset();
  try{
    const url='https://api.deadlock-api.com/v1/matches/demo/live/query?'+new URLSearchParams({query:queryFor(kind,basic),match_id:id});
    const r=await fetch(url,{signal:combined,redirect:'error'});
    reader=r.body?.getReader();
    if(!r.ok)throw Object.assign(Error(),{status:r.status,retry:Number(r.headers.get('retry-after'))||0});
    const decoder=new TextDecoder();
    let event='',parts=[],tail='',waiting=false;
    while(!combined.aborted){
      const {done,value}=await reader.read();
      if(done)break;
      const lines=(tail+decoder.decode(value,{stream:true})).split(/\r?\n/);
      tail=lines.pop();
      for(const line of lines){
        if(line.startsWith('event:'))event=line.slice(6).trim();
        if(line.startsWith('data:'))parts.push(line.slice(5).trimStart());
        if(line!=='')continue;
        if(parts.length){
          let row;try{row=JSON.parse(parts.join('\n').replace(/("local_identity"\s*:\s*)(\d{17})\b/g,'$1"$2"'))}catch{parts=[];event='';continue}
          if(event==='error')throw Object.assign(Error(),{status:Number(row.status)||0});
          if(event==='status'&&/not ready|not started/i.test(row.message))waiting=true;
          if(Number.isInteger(row.tick)){reset();emit(row)}
        }
        parts=[];event='';
      }
    }
    if(waiting&&!signal.aborted)throw Object.assign(Error(),{code:'relay_not_ready'});
  }finally{clearTimeout(timer);cancel();timeout.abort();combined.removeEventListener('abort',cancel)}
}

export class Broadcast{
  constructor(out,note,open=stream){
    this.out=out;this.note=note;this.open=open;
  }
  signal(s){
    if(s.type==='local'){
      const next=steamAccount(s.value);
      if(next!==this.owner){this.owner=next;this.clearIdentity?.()}
    }
    if(s.type==='game'){
      this.running=s.running;this.version=s.version;
      if(!s.running)this.end();
    }
    if(s.type==='window'&&this.running&&s.start!==this.start){
      this.stop();this.id=null;this.start=s.start;
      this.note('broadcast_wait_id',{start:this.start});
      if(this.pending&&Date.now()-this.pending.at<90000)this.candidate(this.pending.id,this.pending.source);
      this.pending=null;
    }
    if(s.type==='ticket'){
      if(this.ctrl&&['active','index'].includes(this.source)&&this.id!==String(s.id)&&/^[1-9]\d{6,10}$/.test(String(s.id))){
        const start=this.start;this.stop();this.start=start
      }
      if(this.ctrl&&this.id===String(s.id))this.source='ticket';
      this.candidate(s.id,'ticket')
    }
    if(s.type==='end')this.end();
  }
  end(){
    this.pending=null;
    if(!this.start)return;
    if(!this.ctrl)this.note('broadcast_no_id',{start:this.start});
    this.start=null;
    if(this.ctrl){
      this.lastEnded=this.id;
      this.note('broadcast_drain',{id:this.id,seconds:180});
      this.drain=setTimeout(()=>this.stop(),180000);
    }
  }
  stop(){
    clearTimeout(this.drain);
    this.ctrl?.abort();this.ctrl=null;this.start=null;
  }
  candidate(id,source){
    id=String(id);
    if(!this.running||!/^[1-9]\d{6,10}$/.test(id)||fs.existsSync(path.join(this.out,id,'done.json')))return;
    if(!this.start){this.pending={id,source,at:Date.now()};return}
    if(this.ctrl)return;
    this.id=id;this.source=source;
    const dir=path.join(this.out,id);
    fs.mkdirSync(dir,{recursive:true});
    const session=this.start;
    const ctrl=this.ctrl=new AbortController();
    const state={id,session,connection:Date.now(),source,version:this.version,players:{},received:0,samples:0};
    const file=path.join(dir,'broadcast.jsonl');
    const append=data=>fs.appendFileSync(file,JSON.stringify({at:Date.now(),session,...data})+'\n');
    const note=(status,extra={})=>{this.note('broadcast_'+status,{id,...extra});append({status,...extra})};
    note('subscribing',{source,version:this.version,session,connection:state.connection});
    let ref,lastTick=-1,lastSave=0,lastReport=0,clockStarted=false,connected=0,lastReceived=0;
    const choices=new Map();
    this.clearIdentity=()=>{
      delete state.selfSlot;delete state.draft;choices.clear();
      if(state.at)write(path.join(dir,'broadcast-latest.json'),snapshot(state));
      this.note('broadcast_identity_reset',{id})
    };
    let draftStarted=false,clockOnline=false;
    const onClock=r=>{
      if(ctrl.signal.aborted)return;
      if(ref&&r.tick<ref.tick)return;
      if(ref&&(r.game_kind!==ref.game_kind||r.round_no!==ref.round_no))choices.clear();
      ref=r;clockOnline=true;append({clock:r});
      state.mode=decodeMode(r.game_kind);
      if(state.mode==='draft'&&!draftStarted){
        draftStarted=true;
        startStream('draft',row=>{
          if(ctrl.signal.aborted||!Number.isInteger(row.tick))return;
          if(row.tick<(choices.get(row.hero)?.tick??-1))return;
          const cards=decodeDraft(row);
          if(cards)choices.set(row.hero,{tick:row.tick,cards});
          else choices.delete(row.hero)
        })
      }
    };
    const save=()=>{
      const now=lastReceived;
      if(now===lastSave&&state.tick===lastTick&&state.savedRows===state.received)return;
      state.savedRows=state.received;
      state.at=now;
      state.gameSec=clockAt(ref,lastTick,clockOnline&&state.mode==='standard');
      state.estimatedClock=state.gameSec!=null&&lastTick-ref.tick>64*20;
      state.paused=ref?.paused===true;
      delete state.draft;
      const mine=state.players[state.selfSlot],choice=choices.get(mine?.hero);
      if(state.mode==='draft'&&mine&&choice&&Math.abs(choice.tick-lastTick)<=320&&
        Object.values(state.players).filter(x=>x.hero===mine.hero).length===1){
        state.draft={...choice.cards,hero:mine.hero,round:Math.max(1,Math.min(5,Number(ref.round_no)||1))}
      }
      state.localSec=null;
      state.warmup=now-connected<15000;
      state.delaySec=null; // The relay alone cannot measure the local in-game clock.
      state.tick=lastTick;state.samples++;
      append({snapshot:true,warmup:state.warmup,tick:lastTick,gameSec:state.gameSec,localSec:state.localSec,delaySec:state.delaySec,ref,
        mode:state.mode,selfSlot:state.selfSlot,draft:state.draft,paused:state.paused,estimatedClock:state.estimatedClock});
      write(path.join(dir,'broadcast-latest.json'),snapshot(state));
      if(now-lastReport>=30000){
        lastReport=now;
        this.note('broadcast_data',{id,players:Object.keys(state.players).length,tick:lastTick,delaySec:state.delaySec?.toFixed(1)??null});
      }
      lastSave=now;
    };
    const receive=row=>{
      if(ctrl.signal.aborted)return;
      const p=this.open===pythonStream&&row.player?row.player:player(row);
      if(!p||row.tick<lastTick)return;
      if(matchIdentity(row.local_identity,this.owner))state.selfSlot=p.slot;
      else if(p.slot===state.selfSlot&&row.local_identity!=null)delete state.selfSlot;
      if(!clockStarted){clockStarted=true;startStream('clock',onClock)}
      state.received++;
      lastReceived=Date.now();
      lastTick=row.tick;
      const prev=state.players[p.slot];
      if(!prev||JSON.stringify(prev)!==JSON.stringify(p)){
        state.players[p.slot]=p;append({tick:lastTick,player:p});
      }
      // A periodic save can land on another player's row just before our
      // purchase. Flush our new build immediately, even within the same tick.
      const buildChanged=prev&&p.slot===state.selfSlot&&(
        JSON.stringify([prev.hero,prev.items,prev.skills,prev.upgrades])!==
        JSON.stringify([p.hero,p.items,p.skills,p.upgrades]));
      if(lastSave&&buildChanged){
        save();
        this.note('broadcast_self_update',{id,tick:lastTick,connection:state.connection})
      }else if(lastReceived-lastSave>=2000&&(lastSave||Object.keys(state.players).length===12||lastReceived-connected>=3000))save();
    };
    const run=async(kind,fn)=>{
      let failures=0,basic=false;
      while(!ctrl.signal.aborted){
        let status=0,got=false;
        let retry=0;
        try{
          await this.open(id,kind,ctrl.signal,row=>{
            if(!got&&kind==='players')connected=Date.now();
            got=true;fn(row);
          },basic);
        }catch(e){status=e.status||e.code||e.name;retry=e.retry||0}
        if(ctrl.signal.aborted)return;
        if(kind==='clock')clockOnline=false;
        if(got)failures=0;
        note('disconnect',{kind,status,got});
        if(status===400&&kind!=='draft'&&(!basic||kind==='players'&&basic!=='roster')){
          basic=!basic?true:basic===true?'inventory':'roster';note('basic_fields',{kind,level:basic===true?'basic':basic});continue;
        }
        if([400,401,403].includes(status)){note('stream_unavailable',{kind,status});return}
        failures=Math.min(failures+1,4);
        if(!this.start&&!got)return;
        const wait=status===429?Math.max(300,retry)*1000:[15000,45000,90000,180000][failures-1];
        await sleep(wait,null,{signal:ctrl.signal}).catch(()=>{});
      }
    };
    ctrl.signal.addEventListener('abort',()=>{
      try{
        if(state.received){save();report(dir)}
        this.clearIdentity=null;
        note('stopped',{received:state.received});
      }catch(e){this.note('broadcast_write_error',{id,code:e.code??e.name})}
    },{once:true});
    const startStream=(kind,fn)=>run(kind,fn).catch(e=>this.note('broadcast_error',{id,kind,code:e.code??e.name}));
    startStream('players',receive);
  }
}
