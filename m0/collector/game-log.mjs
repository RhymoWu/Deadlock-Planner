import fs from 'node:fs';
import path from 'node:path';
import {installedVersion} from './install.mjs';

// Reduce a batch before publishing its final state. Do not replay intermediate
// matches when Planner starts late. Only a ticket in the Steam network log counts.
export class GameLog{
  constructor({root,since}){
    this.dir=root&&path.join(root,'game','citadel');
    this.since=since;
    this.version=installedVersion(root)||0;
    this.offset=0;this.tail='';this.start=0;this.marker=0;
    this.id='';this.ticketAt=0;this.connected=false;
  }
  read(){
    const log=path.join(this.dir,'console.log');
    let fd;
    try{
      fd=fs.openSync(log,'r');
      const {size,ino}=fs.fstatSync(fd);
      if(size<this.offset||this.ino!==ino){this.offset=0;this.tail=''}
      this.ino=ino;
      if(size===this.offset)return [];
      const from=Math.max(this.offset,size-8*1024*1024);
      if(from!==this.offset)this.tail='';
      const bytes=Buffer.alloc(size-from);
      const n=fs.readSync(fd,bytes,0,bytes.length,from);
      this.offset=from+n;
      const lines=(this.tail+bytes.toString('utf8',0,n)).split('\n');
      this.tail=lines.pop();
      if(this.tail.length>4096)this.tail='';
      return lines
    }catch{return []}
    finally{if(fd!==undefined)fs.closeSync(fd)}
  }
  tick(){
    if(!this.dir)return [];
    let marker=0;
    try{marker=Math.floor(fs.statSync(path.join(this.dir,'reconnect.dat')).mtimeMs/1000)}catch{}
    return this.update(this.read(),marker)
  }
  update(lines,marker,now=Math.floor(Date.now()/1000)){
    const before=this.start,oldId=this.id,version=this.version,events=[];
    const floor=Math.max(this.since,now-7200),year=new Date(now*1000).getFullYear();
    for(const line of lines){
      const match=/^(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d) (?:\[SteamNet(?:working)?Sockets\]\s+Received\s+Steam\s+datagram\s+ticket|\[Client\] (?:Disconnect(?:ed|ing) from server:|CL:\s+Connected to )|Loading map "dl_hideout")/i.exec(line);
      if(!match)continue;
      const [month,day,hour,minute,second]=match.slice(1).map(Number);
      const date=new Date(year,month-1,day,hour,minute,second);
      if(date.getTime()/1000>now+86400)date.setFullYear(year-1);
      if(date.getMonth()!==month-1||date.getDate()!==day||date.getHours()!==hour||date.getMinutes()!==minute||date.getSeconds()!==second)continue;
      const at=date.getTime()/1000;
      if(at<floor||at>now+2||at<this.ticketAt)continue;
      const ticket=/\[SteamNet(?:working)?Sockets\]\s+Received\s+Steam\s+datagram\s+ticket\b.*?\bmatch_?id\s*[:=]\s*([1-9]\d{6,10})\b/i.exec(line);
      if(ticket){
        if(this.id!==ticket[1])this.connected=false;
        this.id=ticket[1];this.ticketAt=at
      }else if(/CL:\s+Connected to /i.test(line)){
        if(this.id)this.connected=true
      }else if(/hideout_lobby=|Loading map "dl_hideout"|Disconnect(?:ed|ing) from server:/i.test(line)){
        if(/NETWORK_DISCONNECT_LOOPDEACTIVATE/i.test(line)&&!this.connected&&at-this.ticketAt<=15)continue;
        this.id='';this.ticketAt=0;this.connected=false
      }
    }
    if(marker<floor)marker=0;
    const changed=marker&&marker!==this.marker,removed=this.marker&&!marker;
    this.marker=marker;
    if(before&&(oldId?oldId!==this.id:removed||changed)){
      events.push({type:'end',start:before});this.start=0
    }
    if(!this.start&&(this.id||changed)){
      this.start=this.id?this.ticketAt:marker;
      events.push({type:'window',start:this.start,version})
    }
    if(this.id&&(oldId!==this.id||!before))events.push({type:'ticket',id:this.id,version});
    return events
  }
}
