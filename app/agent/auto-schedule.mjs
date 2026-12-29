// Coalesce a burst of purchases and ability upgrades. Wake the collector, not
// the model, so the latest frame and consent are rechecked before every start.
export class AutoSchedule {
  constructor(wake,now=Date.now){
    this.wake=wake;this.now=now;this.limitedUntil=0
  }
  reset(){
    clearTimeout(this.timer);this.timer=null;this.job=null
  }
  due(session){
    const key=[session.epoch,session.revision,session.serial].join('/');
    const now=this.now(),tick=session.snapshot.tick;
    if(this.job?.key!==key){
      this.reset();
      this.job={key,sent:false,retried:false,ready:now+(session.snapshot.mode==='draft'?0:180)}
    }
    const j=this.job;
    if(j.sent)return false;
    const remaining=Math.max(j.ready,this.limitedUntil)-now;
    if(remaining>0){
      if(!this.timer){
        this.timer=setTimeout(()=>{this.timer=null;this.wake()},Math.min(remaining,2147483647));
        this.timer.unref()
      }
      return false
    }
    if(j.retried&&!j.preempted&&!(tick>j.tick))return false;
    clearTimeout(this.timer);this.timer=null;
    j.sent=true;j.tick=tick;return true
  }
  ended(code,{preempted,requested,retryAfterMs=0}){
    const j=this.job,now=this.now();
    if(code==='HTTP_429'||retryAfterMs>0)this.limitedUntil=now+Math.max(code==='HTTP_429'?30000:0,retryAfterMs);
    if(!j||j.retried)return;
    const transient=['NETWORK','TIMEOUT','HTTP_408','HTTP_429','HTTP_500','HTTP_502','HTTP_503','HTTP_504'].includes(code);
    if(!transient&&!preempted&&!(['WORKER_EXIT','BACKEND_EXIT'].includes(code)&&!requested))return;
    j.retried=true;j.sent=false;j.preempted=preempted;
    j.ready=now+(preempted?180:Math.max(3000,retryAfterMs))
  }
}
