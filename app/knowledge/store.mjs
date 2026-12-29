import {DatabaseSync} from 'node:sqlite';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const unpack=b=>JSON.parse(gunzipSync(b));
export const readSeed=()=>unpack(fs.readFileSync(new URL('../seed.gz',import.meta.url)));
export class Store {
  constructor(dir,seed=readSeed()){
    fs.mkdirSync(dir,{recursive:true});
    this.seed=seed;this.dir=dir;
    const db=this.db=new DatabaseSync(path.join(dir,'registry.sqlite'));
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY,version INTEGER,hash TEXT,data BLOB); CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT); CREATE TABLE IF NOT EXISTS notices(hash TEXT PRIMARY KEY,json TEXT)');
    this.cache=new Map([[seed.lib.knowledgeId,seed]]);
  }
  get(k){return JSON.parse(this.db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v??'null')}
  set(k,v){this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k,JSON.stringify(v))}
  notices(){
    const rows=this.db.prepare('SELECT json FROM notices ORDER BY rowid DESC').all();
    const seen=new Set(),out=[];
    for(const r of rows){
      const notice=JSON.parse(r.json),key=notice.link||notice.hash;
      if(seen.has(key))continue;
      seen.add(key);out.push(notice)
    }
    return out.sort((a,b)=>(Date.parse(b.date)||0)-(Date.parse(a.date)||0)).slice(0,40)
  }
  notice(n){return this.db.prepare('INSERT OR IGNORE INTO notices VALUES(?,?)').run(n.hash,JSON.stringify(n)).changes}
  load(id){
    if(this.cache.has(id))return this.cache.get(id);
    const r=this.db.prepare('SELECT hash,data FROM snapshots WHERE id=?').get(id);
    if(!r||hash(r.data)!==r.hash)return null;
    const pack=unpack(r.data);
    if(pack.lib.knowledgeId!==id)return null;
    this.cache.set(id,pack);
    return pack
  }
  active(version){
    const list=this.get('history')??[];
    for(const id of list){
      const pack=this.load(id);
      if(!pack){this.set('fault','快照损坏，已回退');continue}
      if(!version||pack.lib.version===version)return pack
    }
    return this.seed
  }
  publish(pack,job){
    const {knowledgeId:id,version}=pack.lib;
    const b=gzipSync(JSON.stringify(pack));
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT OR REPLACE INTO snapshots VALUES(?,?,?,?)').run(id,version,hash(b),b);
      const list=this.get('history')??[this.seed.lib.knowledgeId];
      this.set('history',[id,...list.filter(x=>x!==id)]);
      this.set('fault',null);this.set('job',job);this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
  rollback(){
    const [id,...rest]=this.get('history')??[];
    if(!id||!rest.length||!this.load(rest[0]))return false;
    const job=this.get('job');this.set('history',rest);this.set('job',{status:'rolled_back',version:job?.version,revision:job?.revision,previous:id,at:Date.now()});return true
  }
}
