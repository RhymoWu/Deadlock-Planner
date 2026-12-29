import fs from 'node:fs';
import path from 'node:path';
import {installation,localPath} from '../m0/collector/install.mjs';
const files=JSON.parse(fs.readFileSync(new URL('icons.json',import.meta.url)));
const installed=installation().game;
export let gameRoot=installed?path.join(installed,'game','citadel'):null;
const wanted=new Set(Object.values(files));
function index(root){
  const b=fs.readFileSync(path.join(root,'pak01_dir.vpk'));
  if(b.readUInt32LE()!==0x55aa1234||b.readUInt32LE(4)!==2)throw Error('VPK version');
  const end=28+b.readUInt32LE(8);
  const map=new Map();
  let cursor=28;
  function word(){
    const nul=b.indexOf(0,cursor);
    if(nul<0||nul>=end)throw Error('VPK directory');
    const value=b.toString('utf8',cursor,nul);cursor=nul+1;return value
  }
  for(let ext;ext=word();)for(let dir;dir=word();)for(let name;name=word();){
    const start=cursor,extra=b.readUInt16LE(start+4);
    cursor+=18+extra;
    if(ext!=='vtex_c'||extra||!dir.startsWith('panorama/images/items/'))continue;
    const key=dir+'/'+name+'.'+ext;
    if(wanted.has(key))map.set(key,{chunk:b.readUInt16LE(start+6),pos:b.readUInt32LE(start+8),size:b.readUInt32LE(start+12)})
  }
  return map
}
function rgb565(x){return [(x>>11)*255/31,((x>>5)&63)*255/63,(x&31)*255/31]}
// BC3 / DXT5, 16 bytes per 4x4 tile. Read the highest-resolution mip only.
function bc3(src,width,height,out){
  let off=src.length-Math.ceil(width/4)*Math.ceil(height/4)*16;
  for(let y=0;y<height;y+=4)for(let x=0;x<width;x+=4,off+=16){
    const a=src[off],b=src[off+1],alphas=[a,b];
    const n=a>b?7:5;
    for(let k=1;k<n;k++)alphas.push(((n-k)*a+k*b)/n);
    alphas.push(0,255);
    let alpha=src.readUIntLE(off+2,6),colors=src.readUInt32LE(off+12);
    const u=rgb565(src.readUInt16LE(off+8)),v=rgb565(src.readUInt16LE(off+10));
    const rgb=[u,v,u.map((c,k)=>(2*c+v[k])/3),v.map((c,k)=>(2*c+u[k])/3)];
    for(let k=0;k<16;k++){
      const dx=x+k%4,dy=y+(k>>2),i=(dy*width+dx)*4;
      if(dx<width&&dy<height){out.set(rgb[colors&3],i);out[i+3]=alphas[alpha%8]}
      alpha=Math.floor(alpha/8);colors>>>=2
    }
  }
}
function texture(src){
  const off=src.indexOf('DATA',16)+4;
  if(off===3)throw Error('missing data block');
  const pos=off+src.readUInt32LE(off),width=src.readUInt16LE(pos+20),height=src.readUInt16LE(pos+22);
  if(!width||!height||width>512||height>512)throw Error('icon dimensions');
  const pixels=new Uint8ClampedArray(width*height*4);
  if(src[pos+26]===2)bc3(src,width,height,pixels);
  else if(src[pos+26]===28){
    const d=src.subarray(-pixels.length);
    for(let j=0;j<pixels.length;j+=4){
      pixels[j]=d[j+2];pixels[j+1]=d[j+1];pixels[j+2]=d[j];pixels[j+3]=d[j+3]
    }
  }else throw Error('unknown icon format');
  return {width,height,pixels}
}
export class GameAssets{
  cache=new Map();
  constructor(root=gameRoot){this.root=root}
  useGame(folder){
    if(!localPath(folder))return false;
    const next=path.join(folder,'game','citadel');
    if(next===this.root)return false;
    gameRoot=this.root=next;this.cache.clear();this.entries=null;this.retryAt=0;return true
  }
  fonts(){
    return ['notosanssc-bold.ttf'].map(f=>{
      try{return fs.readFileSync(path.join(this.root,'panorama/fonts',f))}catch{return null}
    })
  }
  icon(id){
    if(!this.root)return null;
    if(this.cache.has(id))return this.cache.get(id);
    // Missing, locked or updating game files should leave text advice usable.
    // Do not re-read a broken directory for every icon on every HUD update.
    if(!this.entries){
      if(this.retryAt>Date.now())return null;
      try{this.entries=index(this.root)}
      catch{this.retryAt=Date.now()+5000;return null}
    }
    const rec=this.entries.get(files[id]);
    if(!rec||rec.size>2000000)return null;
    let fd;
    try{
      fd=fs.openSync(path.join(this.root,'pak01_'+String(rec.chunk).padStart(3,'0')+'.vpk'),'r');
      const b=Buffer.alloc(rec.size);
      if(fs.readSync(fd,b,0,b.length,rec.pos)!==rec.size)return null;
      const icon=texture(b);this.cache.set(id,icon);return icon
    }catch{return null}
    finally{if(fd!==undefined)fs.closeSync(fd)}
  }
}
