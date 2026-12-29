import {fileURLToPath} from 'node:url';

// Chromium leaves brackets unescaped in file URLs. Node percent-encodes
// them. Authorize the exact decoded local file, never a URL prefix.
export function sameLocalPage(href,expected){
  try{
    const url=new URL(href);
    return url.protocol==='file:'&&!url.host&&!url.search&&!url.hash&&fileURLToPath(url)===expected
  }catch{return false}
}

export function fullscreenArgs({bounds,scaleFactor}){
  // Electron rounds DIP bounds. Snap to even pixels (1707 DIP at 150% = 2560 px).
  const pixels=dip=>String(2*Math.round(dip*scaleFactor/2));
  return ['-applaunch','1422450','-condebug','-windowed','-noborder',
    '-w',pixels(bounds.width),'-h',pixels(bounds.height)]
}
export function position(bounds){
  const top=Math.round(Math.max(18,bounds.height*.085));
  const scale=Math.min((bounds.height-top)/280,(bounds.width-8)/322,
    Math.max(.72,Math.min(1.1,bounds.width/1350,bounds.height/770)));
  const width=Math.round(306*scale),height=Math.round(280*scale);
  return {x:Math.round(bounds.x+bounds.width-width-16*scale),y:Math.round(bounds.y+top),width,height}
}

// A renderer reports only the current buttons, as fractions of the client
// area. The Windows watcher supplies physical client pixels in the same space.
// This avoids DIP rounding and screen-origin assumptions on mixed-DPI setups.
const cursorLifetime=200;
function contains(button,x,y,width,height){
  return x>=button.left*width&&x<button.right*width&&y>=button.top*height&&y<button.bottom*height
}
export class OverlayInput {
  attach(hud,press,cursorPoint){
    this.hud=hud;
    hud.on('hide',()=>this.reset());
    hud.on('focus',()=>this.reset());
    hud.on('closed',()=>this.reset());
    hud.webContents.on('render-process-gone',()=>this.display(null));
    if(!hud.hookWindowMessage)return;
    // Chromium can return MA_NOACTIVATEANDEAT for a non-focusable HWND,
    // discarding the original button down. Observe this HUD's own activation
    // request only. No global input hook, keyboard polling or focus transfer.
    const WM_MOUSEACTIVATE=0x21,WM_LBUTTONDOWN=0x201,HTCLIENT=1;
    hud.hookWindowMessage(WM_MOUSEACTIVATE,(_,param)=>{
      if(param.length<4||param.readUInt32LE()!==((WM_LBUTTONDOWN<<16)|HTCLIENT)||
         !this.target||!this.visible())return;
      // The watcher is sampled. Recheck the exact click against Electron's
      // client bounds in DIP in case the pointer just left a button.
      const point=cursorPoint(),{x,y,width,height}=hud.getContentBounds();
      if(!contains(this.target,point.x-x,point.y-y,width,height))return;
      const {runId,renderId}=this.frame,{id,vote}=this.target;
      const data={runId,renderId,id,vote};
      // Dispatch after Chromium has returned from WM_MOUSEACTIVATE.
      setImmediate(()=>{if(this.accept(data))press(data)})
    })
  }
  visible(){
    return !this.hud.isDestroyed()&&this.hud.isVisible()&&!this.hud.isFocused()&&!this.hud.isFocusable()
  }
  reset(){
    clearTimeout(this.timer);
    if(this.target&&!this.hud.isDestroyed())this.hud.setIgnoreMouseEvents(true);
    this.target=null
  }
  display(data){
    this.reset();
    this.buttons=[];
    this.accepted=new Set();
    this.frame=data?.interactive===true&&data.runId&&Number.isSafeInteger(data.renderId)&&
      !data.probe&&!data.previous&&!data.draft&&data.cards.length>0&&data.cards.length<=3
      ?{runId:data.runId,renderId:data.renderId,ids:data.cards.map(c=>c.id)}:null
  }
  matches(data){
    return !!this.frame&&data?.renderId===this.frame.renderId&&data.runId===this.frame.runId
  }
  layout(data){
    if(!this.matches(data))return;
    this.reset();
    this.buttons=[];
    const {buttons}=data;
    if(!Array.isArray(buttons)||buttons.length!==this.frame.ids.length*2)return;
    // Reject stale, oversized or overlapping hit areas. Buttons are in visual
    // order: up then down, one pair for each first purchase.
    let edge=0;
    for(const [i,b] of buttons.entries()){
      if(!b||b.id!==this.frame.ids[Math.floor(i/2)]||b.vote!==(i%2?-1:1))return;
      const {left,right,top,bottom}=b;
      if(![left,right,top,bottom].every(Number.isFinite)||left<edge||left>=right||right>1||
        top<0||top>=bottom||bottom>1||right-left>.18||bottom-top>.13)return;
      edge=right
    }
    this.buttons=buttons
  }
  cursor(sample){
    const now=Date.now();
    if(!this.frame||sample?.visible!==true||!this.visible())return this.reset();
    const {x,y,width,height,at}=sample;
    if(![x,y,width,height,at].every(Number.isSafeInteger)||width<=0||height<=0||
      now<at||now-at>=cursorLifetime)return this.reset();
    const target=this.buttons.find(b=>contains(b,x,y,width,height));
    if(!target)return this.reset();
    if(!this.target)this.hud.setIgnoreMouseEvents(false);
    this.target=target;
    this.until=at+cursorLifetime;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.reset(),this.until-now);
    this.timer.unref()
  }
  accept(data){
    if(!this.target||!this.matches(data)||this.target.id!==data.id||this.target.vote!==data.vote||
       !this.visible()||Date.now()>=this.until)return false;
    this.reset();
    // The same click can also reach the DOM on Windows builds that return
    // MA_NOACTIVATE. Consume each item/direction once per render.
    const key=data.id+'/'+data.vote;
    if(this.accepted.has(key))return false;
    this.accepted.add(key);
    return true
  }
}
