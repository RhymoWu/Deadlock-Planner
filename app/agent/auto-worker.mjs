// A single prewarmed process per live coach. Never queue a second recommendation.
// Only code and read-only catalogs survive a successful run. Abort kills the worker.
export class AutoWorker {
  constructor(spawn,timeout=950){this.spawn=spawn;this.timeout=timeout;this.retryAt=new Map()}
  warm(jsOnly=false){
    if(this.slot&&this.slot.jsOnly!==jsOnly)this.stop();
    if(this.slot)return this.slot.ready;
    if(Date.now()<(this.retryAt.get(jsOnly)??0))return Promise.resolve(null);
    let child;
    try{child=this.spawn()}catch{this.retryAt.set(jsOnly,Date.now()+30000);return Promise.resolve(null)}
    let resolve;
    const ready=new Promise(r=>{resolve=r});
    const slot=this.slot={jsOnly,child,ready,resolve,uses:0};
    const failed=()=>{
      if(this.slot!==slot)return;
      this.retryAt.set(jsOnly,Date.now()+30000);
      this.stop()
    };
    slot.onBoot=({type})=>{
      if(type!=='ready')return failed();
      clearTimeout(slot.timer);
      child.off('message',slot.onBoot);
      resolve(slot)
    };
    child.once('exit',()=>{
      if(this.slot!==slot)return;
      this.slot=null;clearTimeout(slot.timer);resolve(null);
      this.retryAt.set(jsOnly,Date.now()+30000)
    });
    slot.timer=setTimeout(failed,this.timeout);
    child.on('message',slot.onBoot);
    try{child.postMessage({type:'warm',...(jsOnly?{jsOnly}: {})})}catch{failed()}
    return ready
  }
  stop(){
    const slot=this.slot;
    if(!slot)return;
    this.slot=null;clearTimeout(slot.timer);slot.resolve(null);
    slot.child.off('message',slot.onBoot);
    slot.child.kill()
  }
}
