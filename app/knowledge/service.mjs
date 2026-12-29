import {Worker} from 'node:worker_threads';
import {Store} from './store.mjs';
import {client} from './updates.mjs';
export class Service {
  constructor(dir,enabled,push){
    this.store=new Store(dir);this.enabled=enabled;this.push=push;this.target=client();
    this.timer=setInterval(()=>this.check(),60000);this.timer.unref()
  }
  status(full=false){
    const job=this.store.get('job');
    const stamp=this.store.db.prepare('SELECT max(rowid) AS last FROM notices').get().last;
    if(this.lastNotice!==stamp){this.news=this.store.notices();this.lastNotice=stamp}
    const patches=full?this.news:this.news.slice(0,6).map(n=>({...n,body:n.body.slice(0,2000)}));
    return {clientVersion:this.target.version,activeKnowledgeId:this.store.active().lib.knowledgeId,
      status:this.enabled()?job?.status??'idle':'disabled',jobId:job?.jobId,notice:job?.notice,
      nextRetryAt:job?.nextRetryAt,checkedAt:job?.checkedAt,error:this.store.get('fault')??job?.error,
      latestNotice:patches[0]?.title,latestSource:patches[0]?.source,sources:job?.sources,latestDate:patches[0]?.date,patches}
  }
  discover(){
    const job=this.store.get('job');
    if(!this.enabled()||this.worker||job?.status==='rolled_back')return;
    this.check(!job?.at||Date.now()-job.at>=900000)
  }
  check(force=false){
    const target=client(),changed=JSON.stringify(this.target)!==JSON.stringify(target);
    this.target=target;
    if(changed)this.push();
    if(this.worker||!this.enabled())return;
    const job=this.store.get('job');
    if(!changed&&job?.version===target.version&&job.revision===target.revision){
      if(job.nextRetryAt>Date.now()||job.status==='rolled_back'&&!force)return;
      if(!force&&!job.nextRetryAt&&(['unchanged','published','unknown_client','rolled_back'].includes(job.status))&&
        Date.now()-job.at<(this.checked?21600000:900000)){this.checked=true;return}
    }
    this.checked=true;
    const w=this.worker=new Worker(new URL('worker.mjs',import.meta.url),{workerData:{target,force,dir:this.store.dir}});
    w.on('message',()=>this.push());
    w.on('error',()=>{});
    w.on('exit',code=>{
      if(this.worker!==w)return;
      this.worker=null;
      if(code)this.store.set('job',{status:'retry',version:target.version,revision:target.revision,error:'BUILD_INTERRUPTED',nextRetryAt:Date.now()+300000});
      this.push()
    })
  }
  stop(){this.worker?.terminate();this.worker=null}
}
