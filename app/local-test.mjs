import {scenarios,delta} from './frames.mjs';
import {plan,phase} from './planner.mjs';
export const defaults=()=>({strategy:'balanced',style:'none',execution:'normal',passive:false,memory:true,refresh:30,
  provider:'deepseek',tokens:12000,calls:5,strict:false,auto:false,position:'right',profile:1});
export function memory(events,hero,mode,now=Date.now()){
  const weights={};
  for(const e of events)if(e.hero===hero&&e.mode===mode&&now-e.at<=90*86400000){
    weights[e.id]=Math.max(-2,Math.min(2,(weights[e.id]??0)+e.vote))
  }
  return weights
}
export function profileFor(store){
  const k=store.settings.profile;
  return store.profiles[k]??={events:[],prefs:{}}
}
export class Session{
  mode='local_test';
  constructor(lib,sample,store,record,source='sample'){
    Object.assign(this,{lib,sample,store,record,serial:0,epoch:0,history:[],revision:0});
    this.change(source)
  }
  change(source,frames,id){
    this.epoch++;this.source=source;this.id=id??source;
    this.frames=frames??(source==='sample'?this.sample:source==='live'?[]:scenarios(this.lib,source));
    this.slot=source==='sample'?6:source==='live'?0:source==='archive'?(this.frames.find(f=>f.selfSlot)?.selfSlot??1):1;
    this.index=source==='sample'?Math.max(0,this.frames.findIndex(f=>f.sec>=1080)):0;
    this.playing=false;this.overrides={};this.current=null;this.me=null;this.result=null;
    this.status='';this.shadow=null;this.paused=false;this.last=null;this.revision++;
    if(this.frames.length)this.seek(this.index)
  }
  seek(i){
    if(!this.frames.length||!Number.isInteger(i))return;
    if(i<this.index){this.me=null;this.result=null;this.overrides={};this.epoch++}
    this.index=Math.max(0,Math.min(i,this.frames.length-1));
    this.ingest(this.frames[this.index],true);
    if(this.index===this.frames.length-1)this.playing=false
  }
  invalidate(message){
    if(this.current||this.result)this.revision++;
    this.current=null;this.me=null;this.result=null;this.shadow=null;this.last=null;this.status=message;this.overrides={}
  }
  select(slot){
    if(!this.current?.players.some(p=>p.slot===slot))return;
    this.slot=slot;this.me=null;this.result=null;this.overrides={};this.refresh()
  }
  refresh(){if(this.current)this.ingest(this.current,true)}
  confirm(ids,covered,ap){
    if(!this.me)return;
    this.overrides={ids:ids.filter(id=>this.result?.intel?.cases.some(c=>c.id===id)).slice(0,3),
      covered:[0,.6,1].includes(covered)?covered:0,ap:Number.isInteger(ap)&&ap>=0&&ap<=30?ap:null,
      sec:this.current.sec,levels:JSON.stringify(this.me.levels),at:Date.now()};
    this.refresh()
  }
  ingest(raw,force=false){
    const age=Date.now()-this.overrides.at;
    if(!force&&raw.tick!=null&&this.current?.tick>=raw.tick){
      if(this.current.tick>raw.tick||this.source!=='live')return;
      const expired=this.overrides.ap!=null&&age>=15000||this.overrides.ids&&age>=90000;
      const mine=raw.players.find(p=>p.slot===this.slot);
      const build=p=>JSON.stringify([p?.hero,p?.items,p?.levels]);
      if(!expired&&this.current.mode===raw.mode&&JSON.stringify(this.current.draft)===JSON.stringify(raw.draft)
        &&build(mine)===build(this.me))return
    }
    if(this.source==='live'&&this.slot&&this.me&&raw.players.find(x=>x.slot===this.slot)?.hero!==this.me.hero){
      this.slot=0;this.overrides={}
    }
    const me=raw.players.find(p=>p.slot===this.slot);
    const o=this.overrides,d=delta(this.me,me);
    const confirmed=o.ids&&Math.abs(raw.sec-o.sec)<90&&(this.source!=='live'||Date.now()-o.at<90000);
    if(o.ids&&!confirmed)this.overrides={};
    const validAP=confirmed&&JSON.stringify(me?.levels)===o.levels&&Math.abs(raw.sec-o.sec)<15&&(this.source!=='live'||age<15000);
    if(!validAP&&o.ap!=null)o.ap=null;
    const s={...raw,...(o.ids?{evidence:confirmed?o.ids:[],covered:confirmed?o.covered:0,
      ap:validAP?o.ap:null}:{})};
    const previous=this.result?.routes?.[0]?.steps[0]?.id;
    this.current=raw;this.me=me;
    const prefs=this.store.settings,mode=raw.mode??'standard';
    const key=JSON.stringify([s.version,s.evidence,s.ap,s.mode,phase(s.sec),this.slot,me?.items,me?.levels,me?.team,me?.balance,s.draft,s.players.map(x=>[x.slot,x.hero,x.team,x.kills,x.deaths])]);
    if(!force&&this.result&&this.last===key&&s.sec-this.lastSec<prefs.refresh)return;
    this.last=key;this.lastSec=s.sec;
    const feedback=prefs.memory?memory(profileFor(this.store).events,me?.hero,mode):{};
    const start=performance.now();
    this.result=plan(this.lib,s,this.slot,{...prefs,feedback,allowNewer:this.allowNewer===true},previous);
    this.revision++;this.shadow=null;
    const steps=this.result.routes?.[0]?.steps??[];
    const why=previous&&steps[0]?.id!==previous?(me?.items?.includes(previous)?'已购入上次首选':steps[0]?.why?'确认威胁后调整路线':'局势或构筑变化'):'';
    const entry={seq:++this.serial,source:this.source,version:s.version,sec:s.sec,hero:me?.hero,slot:this.slot,
      referenceVersion:this.result.referenceVersion,
      ...(this.source==='live'?{matchId:this.id,snapshotAt:s.at}:{}),
      diff:d,reason:why,ms:+(performance.now()-start).toFixed(2),previous,items:me?.items,levels:me?.levels,
      tick:s.tick,net:me?.net,teamGap:this.result.intel?.diff,phase:this.result.phase,weights:this.result.weights,
      evidence:this.result.intel?.threats.map(x=>x.id),route:steps.map(x=>x.id),scores:steps[0]?.parts,
      investment:steps[0]?.investment,
      alternatives:this.result.routes?.slice(1).map(x=>x.steps.map(y=>y.id)),draft:this.result.draft?.rows?.map(x=>[x.id,x.pct]),
      skill:this.result.skill?.k,greedy:this.result.greedy,error:this.result.error};
    this.trace(entry)
  }
  trace(entry){
    this.history.unshift(entry);this.history.length=Math.min(this.history.length,180);
    this.record(entry)
  }
  view(){
    const {source,slot,index,current,result,history,status,playing,shadow}=this;
    return {mode:'本地测试',source,slot,index,current,result,history:history.slice(0,50),status,playing,shadow,
      length:this.frames.length,label:['live','archive'].includes(source)?this.id:'',settings:this.store.settings,
      votes:profileFor(this.store).events.slice(-10).reverse()}
  }
}
