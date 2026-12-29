import fs from 'node:fs';
import path from 'node:path';
import {standardClock} from '../validate.mjs';
import {write} from './timeline.mjs';

// Never persist the worker's local account signal, arbitrary OCR text or pixels.
function observation(h){
  const number=v=>Number.isSafeInteger(v)&&v>=0?v:null;
  const layout=h.layout;
  return {
    status:['hud_candidate','unconfirmed','no_frame','not_foreground','capture_error','scoreboard','unsupported_size'].includes(h.status)?h.status:'unconfirmed',
    frameMs:number(h.frameMs),
    clock:/^\d{1,2}:[0-5]\d$/.test(h.clock)?h.clock:null,
    round:number(h.round),soulsText:number(h.soulsText),damageTotal:number(h.damageTotal),
    teamGold:{blueK:number(h.teamGold?.blueK),amberK:number(h.teamGold?.amberK)},
    shopHint:typeof layout?.shopHint==='boolean'?layout.shopHint:null,
    slotColorHint:/^[01]{8}$/.test(layout?.slotColorHint)?layout.slotColorHint:null,
    draft:h.draft===true,rerolls:number(h.rerolls),
    // The window reader only emits names matched twice against its item dictionary.
    offers:h.draft && Array.isArray(h.offers)?h.offers.slice(0,3).map(x=>typeof x==='string'?x:null):[]
  };
}

export class LiveRecorder {
  constructor(out,{quiet=false}={}){
    this.dir=path.join(out,'live');
    this.latest=path.join(this.dir,'latest.json');
    this.quiet=quiet;
    this.session=null;
    this.pending=null;
    this.lastReport=0;
    fs.mkdirSync(this.dir,{recursive:true});
  }
  begin(session){
    this.session=session;
    this.pending=null;
    this.lastFrame=null;
    this.check=standardClock();
    this.lastReport=0;
    if(!this.quiet)console.log('开始局内记录 '+path.join(this.dir,session+'.jsonl'));
  }
  stop(status='stopped',at=Date.now()){
    write(this.latest,{utc:new Date(at).toISOString(),status,session:this.session,hud:null});
    this.session=null;
    this.pending=null;
    this.waitReason=null;
  }
  signal(s){
    if(s.type==='game'){
      this.enabled=s.ocr&&s.running;
      this.stop(!s.ocr?'capture_unavailable':s.running?'waiting_for_match':'waiting_for_game');
      return;
    }
    if(!this.enabled)return;
    if(s.type==='window' && Number.isSafeInteger(s.start) && s.start>0){
      if(this.session!==String(s.start))this.begin(String(s.start));
      return;
    }
    if(s.type==='end'||(s.type==='screen'&&(!this.session||this.session.startsWith('hud-')))){
      this.stop('ended');
      return;
    }
    if(s.type!=='hud'||!s.hud||!Number.isSafeInteger(s.at))return;
    const hud=observation(s.hud);
    // A missing reconnect.dat must not disable local capture. Keep these sessions
    // separate from verified matches and require two recent HUD observations.
    const candidate=hud.status==='hud_candidate'&&hud.frameMs!=null;
    if(!this.session){
      if(!candidate){
        if(this.waitReason!==hud.status){
          this.waitReason=hud.status;
          write(this.latest,{utc:new Date(s.at).toISOString(),status:'waiting_for_match',reason:hud.status,session:null,hud:null});
          if(!this.quiet&&hud.status==='unsupported_size')console.error('局内识别需要 2560×1600 游戏窗口。');
        }
        return;
      }
      const prev=this.pending;
      this.pending={at:s.at,version:s.version,hud};
      if(!prev||s.at<=prev.at||s.at-prev.at>6000||prev.hud.frameMs===hud.frameMs)return;
      this.begin('hud-'+prev.at);
      this.append(prev.at,prev.version,prev.hud);
    }
    if(candidate)this.lastCandidateAt=s.at;
    if(this.session.startsWith('hud-') && s.at-this.lastCandidateAt>60000){
      this.stop('ended',s.at);
      return;
    }
    this.append(s.at,s.version,hud);
  }
  append(at,version,hud){
    if(hud.frameMs!=null && hud.frameMs===this.lastFrame)return;
    this.lastFrame=hud.frameMs;
    const checked=this.check({hud,elapsedMs:at});
    const row={utc:new Date(at).toISOString(),session:this.session,version,
      status:hud.frameMs==null?'gap':'frame',hud,clockCheck:checked};
    fs.appendFileSync(path.join(this.dir,this.session+'.jsonl'),JSON.stringify(row)+'\n');
    write(this.latest,row);
    if(!this.quiet && at-this.lastReport>=15000){
      this.lastReport=at;
      console.log(row.utc,'局内',hud.status,'时钟',checked.clock??hud.clock??'—','灵魂',hud.soulsText??'—',
        '蓝/橙 (千)',hud.teamGold.blueK??'—','/',hud.teamGold.amberK??'—');
    }
  }
}
