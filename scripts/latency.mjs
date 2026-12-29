import {existingProfile} from '../app/agent/profile-path.mjs';
// Offline diagnostic. Filter to the local slot before summarizing. No network or raw log export.
import fs from 'node:fs';
import path from 'node:path';
import {catalogFor,enrich} from '../m0/collector/api-state.mjs';
import {clockAt} from '../m0/collector/broadcast.mjs';
import {Session,defaults} from '../app/local-test.mjs';
import {frame} from '../app/frames.mjs';
import {panel} from '../app/hud.mjs';
import {gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';

export function anchors(text,session,until){
  const offset=[];
  for(const m of text.matchAll(/^(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d) \[Client\].*?server tick (\d+) - client tick (\d+)/gmi)){
    const [,month,day,h,min,s,tick,local]=m.map(Number);
    const at=new Date(new Date(session*1000).getFullYear(),month-1,day,h,min,s).getTime()+500;
    const start=at-tick*1000/64;
    if(at>=session*1000&&at<=until+1000&&Math.abs(tick-local)<64&&Math.abs(start-session*1000)<10000)offset.push({start,at})
  }
  const times=offset.map(x=>x.start).sort((a,b)=>a-b);
  if(times.length<3||times.at(-1)-times[0]>2000)return null;
  return {start:times[Math.floor(times.length/2)],samples:times.length,spreadMs:Math.round(times.at(-1)-times[0])}
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// Audit the candidate list independently of simulatePurchase.
function locked(lib,bag){
  const blocked=new Set(),stack=bag.flatMap(id=>lib.items[id]?.parts??[]);
  while(stack.length){
    const id=stack.pop();
    if(blocked.has(id))continue;
    blocked.add(id);stack.push(...lib.items[id]?.parts??[])
  }
  return blocked
}
export function audit(lib,decisions,latest){
  let checked=0,violations=0;
  const examples=new Set();
  for(const d of decisions){
    if(d.source!=='live'||d.slot!==latest.selfSlot||d.hero!==latest.players[latest.selfSlot]?.hero||
       d.at<latest.session*1000||d.at>latest.at+15000||d.error||!d.route?.length||!d.items||
       d.matchId&&String(d.matchId)!==latest.id)continue;
    const blocked=locked(lib,d.items);
    checked++;
    const bad=[d.route,...d.alternatives??[]].map(route=>route[0]).filter(x=>blocked.has(x));
    if(bad.length)violations++;
    for(const id of bad)examples.add(lib.items[id].name)
  }
  return {checked,violations,examples:[...examples]}
}
export function timings(rows,decisions,latest,origin,post=[]){
  const {session,version,selfSlot:slot}=latest;
  const cat=catalogFor(version);
  if(!cat||!slot)throw Error('Need a known catalog and identified slot');
  const hero=latest.players[slot].hero;
  const trace=decisions.filter(d=>d.source==='live'&&d.at>=session*1000&&(!d.matchId||String(d.matchId)===String(latest.id))&&d.slot===slot&&d.hero===hero&&d.version===version&&d.at<=latest.at+15000);
  const samples=[],events=[];
  let prev,active=false,online=false,ref;
  for(const r of rows){
    if(r.session!==session)continue;
    if(r.clock){online=true;ref=r.clock}
    if(r.status==='disconnect'&&r.kind==='clock')online=false;
    if(r.snapshot){
      if(r.gameSec!=null&&r.gameSec>=0&&!r.warmup)active=true;
      if(active)samples.push({...r,replaySec:clockAt(r.ref,r.tick,online&&r.mode==='standard')})
    }
    if(r.player?.slot!==slot||r.player.hero!==hero)continue;
    const p=enrich(r.player,cat);
    if(prev){
      const add=(type,name,details)=>events.push({type,name,at:r.at,tick:r.tick,atSec:clockAt(ref,r.tick,online),...details});
      if(p.items&&prev.items)for(const id of p.items.filter(id=>!prev.items.includes(id)))add('item',cat.names.get(id)??String(id),{id});
      p.levels.forEach((tier,i)=>{
        if(tier!=null&&prev.levels[i]!=null&&tier>prev.levels[i])add(tier===0?'unlock':'level',(i+1)+'技能 '+prev.levels[i]+'→'+tier,{index:i,tier})
      })
    }
    prev=p
  }
  for(const e of events){
    const contains=d=>e.type==='item'?d.items?.includes(e.id):d.levels?.[e.index]===e.tier;
    const d=trace.find(x=>x.at>=e.at&&x.tick>=e.tick&&contains(x)&&!x.error&&(x.route?.length||x.draft?.length)&&samples.some(s=>s.tick===x.tick&&s.at>=e.at&&s.at<=x.at&&s.selfSlot===slot));
    const snapshot=d&&samples.find(s=>s.at>=e.at&&s.tick===d.tick&&s.at<=d.at);
    const before=d&&trace[trace.indexOf(d)-1];
    const display=x=>[x?.route?.[0],...x?.alternatives?.map(a=>a[0])??[],x?.skill];
    if(d){
      e.sec=d.sec;e.localMs=d.at-e.at;e.snapshotMs=snapshot.at-e.at;e.plannerMs=d.ms;
      e.changed=before?!same(display(before),display(d)):null;
      e.recommended=[d.route[0],...d.alternatives?.map(a=>a[0])??[]].map(id=>cat.names.get(id));
      e.nextSkill=d.skill==null?null:d.skill+1
      const shown=decisions.find(x=>x.type==='overlay-frame'&&x.seq===d.seq&&x.tick===d.tick&&x.matchId===latest.id&&x.at>=d.at);
      if(shown)e.frameMs=shown.at-e.at
    }
    const check=post.filter(x=>e.type==='item'?x.kind==='购入'&&x.itemId===e.id:x.slot===e.index+1&&x.tier===e.tier)
      .sort((a,b)=>Math.abs(e.atSec-a.time)-Math.abs(e.atSec-b.time))[0];
    if(check)e.gameEventSec=check.time;
    if(origin){
      const time=origin.start+e.tick*1000/64;
      e.relayMs=Math.round(e.at-time);
      if(d)e.totalMs=Math.round(d.at-time)
    }
  }
  const summary={};
  for(const type of ['item','level','unlock']){
    const group=events.filter(e=>e.type===type);
    const stats=k=>{
      const xs=group.map(e=>e[k]).filter(Number.isFinite).sort((a,b)=>a-b);
      const n=xs.length;
      return n?{min:xs[0],median:Math.round((xs[(n-1)>>1]+xs[n>>1])/2),max:xs[n-1]}:null
    };
    summary[type]={count:group.length,recalculated:group.filter(e=>e.localMs!=null).length,changed:group.filter(e=>e.changed).length,local:stats('localMs'),total:stats('totalMs')}
  }
  const noClock=samples.filter(s=>!s.paused&&!s.warmup&&s.gameSec==null);
  return {id:latest.id,slot,hero,origin,latest:{at:latest.at,tick:latest.tick,sec:latest.gameSec,paused:latest.paused},
    frames:samples.length,paused:samples.filter(s=>s.paused).length,missingClock:noClock.length,
    recovered:noClock.filter(s=>s.replaySec!=null).length,maxGapTicks:Math.max(0,...noClock.map(s=>s.tick-s.ref?.tick)),
    errors:trace.filter(x=>x.error).length,summary,events}
}
// Replay the original arrival order, including the build events between
// periodic snapshots. Never use future clock corrections to fill a past gap.
export function replayStandard(rows,latest,events,end=Infinity){
  const lib=JSON.parse(gunzipSync(fs.readFileSync(new URL('../app/library.gz',import.meta.url))));
  const session=new Session(lib,[],{settings:defaults(),profiles:{}},()=>{},'live');
  const players={},slot=latest.selfSlot;
  const count={cards:0,paused:0,sync:0,invalid:0,immediate:0,violations:0,spikes:0};
  let ref,online=false,state,active=false;
  for(const r of rows){
    if(r.session!==latest.session||r.at>end)continue;
    if(r.clock){ref=r.clock;online=true}
    if(r.kind==='clock'&&r.status==='disconnect')online=false;
    if(r.player)players[r.player.slot]=r.player;
    const pending=r.player?.slot===slot?events.filter(x=>x.tick===r.tick&&x.at===r.at):[];
    if(r.snapshot)state=r;
    if(!state||state.mode!=='standard'||!r.snapshot&&!pending.length)continue;
    const sec=clockAt(ref,r.tick,online);
    if(!active&&sec!=null&&sec>=0&&!state.warmup)active=true;
    if(!active)continue;
    if(state.warmup||ref?.paused||sec==null||sec<0||state.selfSlot!==slot){
      session.invalidate('');
      if(r.snapshot)count[ref?.paused?'paused':'sync']++;
      continue
    }
    session.slot=slot;
    const seq=session.serial;
    session.ingest(frame({at:r.at,players,version:latest.version,tick:r.tick,mode:state.mode,selfSlot:slot,gameSec:sec}));
    const render=panel(lib,session.result);
    if(r.snapshot)count[render?'cards':'invalid']++;
    if(render&&r.snapshot){
      const blocked=locked(lib,players[slot].items);
      if(render.cards.some(x=>blocked.has(x.id)))count.violations++;
      if(render.spike)count.spikes++
    }
    if(render&&session.serial>seq){
      for(const e of pending){
        e.simulatedImmediate=true;count.immediate++
      }
    }
  }
  return count
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const id=process.argv[2];
  if(!/^[1-9]\d{6,10}$/.test(id))throw Error('Specify a match ID');
  const root=existingProfile(process.env.APPDATA),dir=path.join(root,'matches',id);
  const json=file=>JSON.parse(fs.readFileSync(path.join(dir,file),'utf8'));
  const lines=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').slice(0,-1).filter(Boolean).map(JSON.parse):[];
  const latest=json('broadcast-latest.json');
  const {gameRoot}=await import('../app/game-assets.mjs');
  const log=gameRoot&&path.join(gameRoot,'console.log');
  const origin=fs.existsSync(log)?anchors(fs.readFileSync(log,'utf8'),latest.session,Date.now()):null;
  const post=fs.existsSync(path.join(dir,'timeline.json'))?json('timeline.json').players.find(p=>p.slot===latest.selfSlot&&p.heroId===latest.players[latest.selfSlot]?.hero)?.events:[];
  const rows=lines(path.join(dir,'broadcast.jsonl'));
  const decisions=['previous.jsonl','decisions.jsonl'].flatMap(f=>lines(path.join(root,f)));
  const result=timings(rows,decisions,latest,origin,post);
  const lib=JSON.parse(gunzipSync(fs.readFileSync(new URL('../app/library.gz',import.meta.url))));
  if(latest.version===lib.version)result.audit=audit(lib,decisions,latest);
  const stop=lines(path.join(root,'probe.jsonl')).find(x=>x.type==='broadcast_drain'&&String(x.id)===id&&Date.parse(x.utc)>=latest.session*1000);
  if(stop)result.stoppedAt=Date.parse(stop.utc);
  if(latest.mode==='standard')result.replay=replayStandard(rows,latest,result.events,result.stoppedAt);
  if(post?.length)result.post={items:post.filter(x=>x.kind==='购入').length,levels:post.filter(x=>x.kind==='升级').length,unlocks:post.filter(x=>x.kind==='解锁').length};
  const {events,...stats}=result;
  console.log(JSON.stringify(stats));
  console.table(events.slice(-6).map(({name,sec,localMs,totalMs,changed})=>({name,sec,localMs,totalMs,changed})));
  fs.mkdirSync('.work',{recursive:true});
  fs.writeFileSync('.work/latency-'+id+'.json',JSON.stringify(result,null,2))
}
