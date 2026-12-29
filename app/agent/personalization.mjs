import {LongMemory} from './long-memory.mjs';

// Keep database handles and match/profile identifiers on the desktop.
// A read-only or damaged preferences database must never block live advice.
export class Personalization {
  settling=new Map();
  constructor(file){
    try{this.db=new LongMemory(file)}catch{this.failed=true}
  }
  call(method,arg){
    try{return this.db?.[method](arg)}catch{this.failed=true;return null}
  }
  close(){
    for(const {timer} of this.settling.values())clearTimeout(timer);
    this.settling.clear();
    this.call('close')
  }
  view(profile){
    const recent=this.call('recent',profile)??[];
    return {...this.call('stats',profile),recent,failed:!!this.failed}
  }
  identity(s){
    const {snapshot:f,me,store:{settings}}=s;
    if(!settings.localLearning||s.source!=='live'||!s.fresh()||f.mode!=='standard'||
       !me?.slot||f.selfSlot!==me.slot||!s.lib.heroes[me.hero]||!Number.isFinite(f.sec))return;
    return {profile:settings.profile,matchId:s.id,hero:me.hero,gameSec:f.sec}
  }
  observe(s){
    const key=this.identity(s);
    if(!key)return;
    const {items,levels}=s.me;
    if(!Array.isArray(items)||items.some(id=>!s.lib.items[id]))return;
    const mark=JSON.stringify([key.profile,key.matchId,key.hero,items,levels]);
    if(mark===this.last)return;
    if(this.call('observe',{...key,tick:s.snapshot.tick,items,levels})!=null)this.last=mark
  }
  vote(s,{id,vote,runId}){
    const key=this.identity(s);
    return !!key&&this.call('vote',{...key,itemId:id,value:vote,runId})
  }
  // A disconnect also produces a drain. Wait for the post-game report
  // or the collector's drain timeout, cancelling if the same match resumes.
  resume(id){
    const key=String(id),pending=this.settling.get(key);
    if(pending){clearTimeout(pending.timer);this.settling.delete(key)}
    return pending
  }
  drain(s,wake){
    if(s.source!=='live'||!s.store.settings.localLearning)return;
    const matchId=String(s.id),profile=s.store.settings.profile;
    this.resume(matchId);
    const timer=setTimeout(()=>{this.saved(matchId);wake()},180000);
    timer.unref();
    this.settling.set(matchId,{profile,timer})
  }
  saved(id,s){
    const matchId=String(id),pending=this.resume(matchId);
    const profile=pending?.profile??(s?.source==='live'&&s.store.settings.localLearning&&String(s.id)===matchId?s.store.settings.profile:null);
    if(profile!=null)this.call('finish',{profile,matchId})
  }
  clear(profile){
    for(const [id,p] of this.settling)if(p.profile===profile)this.resume(id);
    this.last=null;
    return this.call('clear',profile)
  }
  recall(s,allowedIds){
    if(!s.store.settings.memory)return;
    const key=this.identity(s);
    if(key)return this.call('recall',{...key,allowedIds})
  }
}
