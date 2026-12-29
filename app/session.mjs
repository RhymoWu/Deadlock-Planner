import {scenarios,delta} from './frames.mjs';
export const defaults=()=>({profile:1,localLearning:true,memory:false,passive:false,style:'none',execution:'normal',engine:'graph',autoEngine:'graph',
  provider:'deepseek',calls:480,tokens:1920000,agentConsent:false,publicSync:false,auto:false});
export function migrateBudget(store){
  if(store.budgetRevision>=2)return false;
  if(store.settings.calls===24&&store.settings.tokens===96000){
    const {calls,tokens}=defaults();
    Object.assign(store.settings,{calls,tokens})
  }
  store.budgetRevision=2;return true
}
export function profileFor(store){
  return store.profiles[store.settings.profile]??={events:[],prefs:{}}
}
export const phase=s=>s==null?null:s<540?0:s<1200?1:s<1800?2:3;
export function observe(lib,s,me){
  const sides=ally=>s.players.filter(p=>me?.team>0&&p.team>0&&(p.team===me.team)===ally);
  const enemies=sides(false),own=sides(true);
  const cases=me?lib.cases.filter(c=>c.valid&&(c.skill_side==='ally'?[me]:enemies).some(p=>c.targets.includes(p.hero))):[];
  const total=a=>a.length===6&&a.every(p=>Number.isFinite(p.net))?a.reduce((n,p)=>n+p.net,0):null;
  const a=total(own),b=total(enemies);
  return {cases,threats:cases.filter(c=>s.evidence?.includes(c.id)),diff:a!=null&&b!=null?a-b:null}
}
export class Session {
  epoch=0; revision=0; serial=0; overrides={}; decisions={}; intel={cases:[],threats:[]};
  constructor(lib,sample,store,onChange=()=>{},source='live',bind=()=>lib){
    Object.assign(this,{lib,sample,store,onChange,bind});
    this.change(source)
  }
  revoke(){
    this.feedback=null;this.autoBuild=null;this.likes=new Set();
    this.revision++;this.decisions={};this.onChange()
  }
  canReact(runId){
    const d=this.decisions.build;
    return this.source==='live'&&this.snapshot?.mode==='standard'&&this.store.settings.auto&&
      this.store.settings.agentConsent&&this.fresh()&&!!d&&d.expiresAt>Date.now()&&
      d.runId===runId&&this.autoBuild===runId&&d.stateRevision===this.revision
  }
  react({runId,id,vote}){
    if(!this.canReact(runId)||![1,-1].includes(vote))return false;
    const ids=this.decisions.build.routes.map(r=>r.steps[0]);
    if(!ids.includes(id))return false;
    if(vote===1){
      if(this.likes.has(id))return false;
      this.likes.add(id);return true
    }
    const keep=ids.filter(i=>i!==id),skip=[...(this.feedback?.skip??[]),id];
    const likes=new Set(keep.filter(i=>this.likes.has(i)));
    // Revoke the signed plan before any new model call. Only the current
    // recommendation chain carries this exclusion across repeated clicks.
    this.lastPlan=null;
    this.revoke();
    this.likes=likes;this.feedback={keep,skip};
    return true
  }
  change(source,frames,id){
    this.focusEnemy=null;this.lastPlan=null;this.source=source;this.id=id??source;this.manualAdvice=false;this.epoch++;this.goal='';this.noActive=false;
    this.frames=frames??(source==='sample'?this.sample:source==='live'?[]:scenarios(this.bind(null,source),source));
    this.lib=this.bind(this.frames[0]?.version,source,this.id);
    this.slot=source==='sample'?6:source==='live'?0:source==='archive'?(this.frames.find(f=>f.selfSlot)?.selfSlot??1):1;
    this.index=source==='sample'?Math.max(0,this.frames.findIndex(f=>f.sec>=1080)):0;
    this.playing=false;this.bound=false;this.invalidate('');
    if(this.frames.length)this.seek(this.index)
  }
  seek(i){
    if(!this.frames.length||!Number.isInteger(i))return;
    if(i<this.index){this.epoch++;this.invalidate('')}
    this.index=Math.max(0,Math.min(i,this.frames.length-1));
    this.ingestObservation(this.frames[this.index],true);
    if(this.index===this.frames.length-1)this.playing=false
  }
  invalidate(status){
    this.current=this.me=this.snapshot=null;this.last=null;this.status=status;this.overrides={};
    this.intel={cases:[],threats:[]};this.revoke()
  }
  select(slot){
    if(!this.current?.players.some(p=>p.slot===slot))return;
    this.focusEnemy=null;this.slot=slot;this.me=null;this.overrides={};this.epoch++;this.refresh()
  }
  refresh(){if(this.current)this.ingestObservation(this.current,true);else this.revoke()}
  confirm(ids,covered,ap){
    if(!this.me)return;
    this.overrides={ids:ids.filter(id=>this.intel.cases.some(c=>c.id===id)).slice(0,3),
      covered:[0,.6,1].includes(covered)?covered:0,ap:Number.isInteger(ap)&&ap>=0&&ap<=30?ap:null,
      sec:this.current.sec,levels:JSON.stringify(this.me.levels),at:Date.now()};
    this.refresh()
  }
  ingestObservation(raw,force=false){
    if(!force&&raw.tick!=null&&raw.tick<this.current?.tick)return;
    if(!this.bound&&this.source==='live'&&raw.version){
      this.lib=this.bind(raw.version,this.source,this.id);this.bound=true
    }
    let me=raw.players.find(p=>p.slot===this.slot);
    if(this.source==='live'&&this.me&&this.me.hero!==me?.hero){
      this.focusEnemy=null;this.slot=0;this.overrides={};this.epoch++;me=null
    }
    const o=this.overrides,age=Math.max(Date.now()-o.at,Math.abs(raw.sec-o.sec)*1000);
    if(age>=15000||JSON.stringify(me?.levels)!==o.levels)o.ap=null;
    if(age>=90000)this.overrides={};
    const mode=raw.mode??'standard';
    const s={...raw,mode,...(o.ids?{evidence:age<90000?o.ids:[],covered:age<90000?o.covered:0,ap:o.ap}:{})};
    const intel=observe(this.lib,s,me);
    if(this.focusEnemy&&!s.players.some(p=>p.slot===this.focusEnemy.slot&&p.hero===this.focusEnemy.hero&&p.team>0&&me?.team>0&&p.team!==me.team))this.focusEnemy=null;
    // Only a manually focused enemy's purchases should invalidate live advice.
    const coach=this.source==='live'&&mode==='standard'&&this.store.settings.auto&&!this.manualAdvice;
    const ordered=[...s.players].sort((a,b)=>a.slot-b.slot);
    const roster=ordered.map(p=>[p.slot,p.hero,p.team]);
    const focused=this.focusEnemy&&ordered.find(p=>p.slot===this.focusEnemy.slot);
    const details=JSON.stringify(ordered.map(p=>[p.kills,p.deaths,p.items]));
    const key=JSON.stringify([s.version,s.exactCatalog,mode,phase(s.sec),this.slot,me?.items,me?.eventItems,me?.levels,
      s.ap,s.evidence,s.covered,s.draft,roster,focused?.items?.slice().sort((a,b)=>a-b)]);
    const diff=delta(this.me,me);
    Object.assign(this,{current:raw,me,snapshot:s,intel,status:''});
    const changed=force||this.last!==key||(!coach&&this.details!==details);
    this.details=details;
    if(changed){this.diff=diff;this.last=key;this.revoke()}
  }
  limit(){
    const o=this.overrides;
    return Math.min(o.ap!=null?o.at+15000:Infinity,o.ids?.length?o.at+90000:Infinity,
      this.snapshot?.draft?.expiresAt??Infinity)
  }
  fresh(){
    return this.me&&Date.now()<this.limit()&&(this.source!=='live'||this.snapshot.draft?.manual||
      Date.now()-this.snapshot.at<15000&&!this.snapshot.paused)
  }
  commitDecision(ctx,decision,audit){
    if(ctx.stateRevision!==this.revision||ctx.sessionEpoch!==this.epoch||ctx.knowledgeId!==this.lib.knowledgeId||
        !this.fresh()||Date.now()>=ctx.expiresAt||!this.store.settings.agentConsent)throw Error('STALE_STATE');
    if(this.decisions[decision.kind]?.runId===ctx.runId)return this.decisions[decision.kind];
    const now=Date.now();
    const result={...structuredClone(decision),source:'agent',runId:ctx.runId,sessionEpoch:this.epoch,
      knowledgeId:ctx.knowledgeId,stateRevision:this.revision,generatedAt:now,gameSec:ctx.gameSec,
      expiresAt:Math.min(now+90000,this.limit()),referenceVersion:ctx.clientVersion!==this.lib.version?this.lib.version:null};
    audit(result);
    if(result.kind==='build'){
      this.autoBuild=ctx.coach?ctx.runId:null;
      this.lastPlan={epoch:this.epoch,hero:this.me.hero,slot:this.slot,knowledgeId:this.lib.knowledgeId,version:ctx.clientVersion,
        sec:ctx.gameSec,items:result.routes.map(r=>r.steps[0]),skill:result.skill?.slot}
    }
    this.decisions[result.kind]=result;
    if(ctx.coach&&result.kind==='build'){
      if(result.skill){
        const {skill,routes,...meta}=result;
        this.decisions.skill={...meta,...skill}
      }else delete this.decisions.skill
    }
    this.serial++;
    return result
  }
  expire(){
    if(this.overrides.at&&this.current&&(this.overrides.ap!=null&&Date.now()-this.overrides.at>=15000||Date.now()-this.overrides.at>=90000)){this.refresh();return true}
    let changed=false;
    for(const [k,d] of Object.entries(this.decisions))if(d.expiresAt<=Date.now()||!this.fresh()){
      if(k==='build'){this.feedback=null;this.autoBuild=null;this.likes.clear()}
      delete this.decisions[k];changed=true
    }
    return changed
  }
  view(){
    const {source,slot,index,current,decisions,intel,status,playing,revision,diff,noActive,goal}=this;
    return {focusEnemy:this.focusEnemy,source,slot,index,current,decisions,intel,status,playing,revision,diff,noActive,goal,
      knowledgeId:this.lib.knowledgeId,length:this.frames.length,label:['live','archive'].includes(source)?this.id:'',
      settings:this.store.settings,votes:profileFor(this.store).events.slice(-10).reverse()}
  }
}
