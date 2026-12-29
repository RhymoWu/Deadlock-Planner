import {createHmac} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {phase} from '../session.mjs';

const day=86400000;
const decay=(now,at)=>2**(-Math.max(0,now-at)/(45*day));
const entity=id=>Number.isInteger(id)&&id>0&&id<=0xffffffff;
const key=value=>typeof value==='string'?value.trim().length>0&&value.length<=256:
  Number.isSafeInteger(value)&&value>=0;
const valid=({mode='standard',hero,gameSec})=>mode==='standard'&&entity(hero)&&Number.isFinite(gameSec)&&gameSec>=0;
const level=n=>Number.isInteger(n)&&n>=-1&&n<=3;
const round=n=>Math.round(n*1000)/1000;

// Beta(2,2) prior for affinity. Implicit behaviour is weaker than explicit
// votes. Bound its total mass so a recent dislike can outweigh habit alone.
// Confidence is the fraction of posterior mass supplied by the evidence.
function estimate({implicit=0,up=0,down=0}){
  const positive=3*implicit/(3+implicit)+2*up,negative=4*down;
  const total=4+positive+negative;
  return {score:round((positive-negative)/total),confidence:round(1-4/total)}
}

// Only the current game's checkpoint retains the inventory baseline. Settling
// discards it and atomically folds the changes into decaying sufficient stats.
export class LongMemory {
  constructor(file,{now=Date.now}={}){
    this.now=now;
    const db=this.db=new DatabaseSync(file);
    try{
      db.exec(`PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS seed(id INTEGER PRIMARY KEY, salt BLOB NOT NULL);
        INSERT OR IGNORE INTO seed VALUES(1,randomblob(32));
        CREATE TABLE IF NOT EXISTS games(
          owner TEXT, game TEXT, hero INTEGER, at INTEGER, state TEXT,
          PRIMARY KEY(owner,game));
        CREATE UNIQUE INDEX IF NOT EXISTS pending ON games(owner) WHERE state IS NOT NULL;
        CREATE TABLE IF NOT EXISTS learned(
          owner TEXT, hero INTEGER, stage INTEGER, kind TEXT, target INTEGER, weight REAL, at INTEGER,
          PRIMARY KEY(owner,hero,stage,kind,target));
        CREATE TABLE IF NOT EXISTS votes(
          seq INTEGER PRIMARY KEY, owner TEXT, hero INTEGER, stage INTEGER, target INTEGER,
          value INTEGER, at INTEGER, token TEXT UNIQUE);
        CREATE INDEX IF NOT EXISTS recent ON votes(owner,seq)`);
      this.salt=db.prepare('SELECT salt FROM seed WHERE id=1').get().salt
    }catch(e){db.close();throw e}
  }
  close(){if(this.db.isOpen)this.db.close()}
  hash(...parts){
    return createHmac('sha256',this.salt).update(JSON.stringify(parts.map(String))).digest('hex')
  }
  atomic(write){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=write();
      this.db.exec('COMMIT');
      return result
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
  // A missed end notification (crash, lost stream) is recovered only on
  // observing a different confirmed match. Reconnects keep the same baseline.
  open(owner,game,hero,at){
    const pending=this.db.prepare('SELECT * FROM games WHERE owner=? AND state IS NOT NULL').get(owner);
    if(pending)this.settle(pending);
    this.db.prepare("INSERT INTO games VALUES(?,?,?,?,'{}')").run(owner,game,hero,at)
  }
  observe(input){
    const {profile,matchId,hero,gameSec,items,levels,tick}=input;
    if(!valid(input)||!key(profile)||!key(matchId))return false;
    const bag=Array.isArray(items)&&items.length<=32&&items.every(entity)?items:null;
    const skills=Array.isArray(levels)&&levels.length===4&&levels.some(level)?levels:null;
    if(!bag&&!skills)return false;
    const owner=this.hash(profile),game=this.hash(owner,matchId),stage=phase(gameSec);
    const row=this.db.prepare('SELECT hero,state FROM games WHERE owner=? AND game=?').get(owner,game);
    if(row&&(row.state===null||hero!==row.hero))return false;
    const state=JSON.parse(row?.state??'{}');
    if(gameSec<state.sec||Number.isSafeInteger(tick)&&tick<state.tick)return false;
    let changed=false;
    if(bag){
      // Reordering, a transient empty inventory, sales and rebuying the same
      // item do not produce additional evidence. Ignore the entire first bag.
      if(!state.seen){state.seen=[...new Set(bag)];changed=true}
      for(const id of bag){
        if(state.seen.includes(id))continue;
        state.seen.push(id);
        (state.buys??=[]).push([stage,id]);
        changed=true
      }
    }
    if(skills){
      const last=state.levels??=[null,null,null,null];
      skills.forEach((n,slot)=>{
        if(!level(n)||last[slot]!=null&&n<=last[slot])return;
        if(last[slot]!=null)(state.points??=[]).push([stage,slot,n-last[slot]]);
        last[slot]=n;changed=true
      })
    }
    if(!changed)return false;
    state.sec=gameSec;
    if(Number.isSafeInteger(tick))state.tick=tick;
    const at=this.now();
    return this.atomic(()=>{
      if(!row)this.open(owner,game,hero,at);
      return !!this.db.prepare('UPDATE games SET at=?,state=? WHERE owner=? AND game=? AND state IS NOT NULL')
        .run(at,JSON.stringify(state),owner,game).changes
    })
  }
  settle({owner,game,hero,state,at}){
    const {buys=[],points=[]}=JSON.parse(state);
    const get=this.db.prepare('SELECT weight,at FROM learned WHERE owner=? AND hero=? AND stage=? AND kind=? AND target=?');
    const put=this.db.prepare('INSERT OR REPLACE INTO learned VALUES(?,?,?,?,?,?,?)');
    const add=(kind,[stage,target,count=1])=>{
      const keys=[owner,hero,stage,kind,target],prev=get.get(...keys);
      const carry=prev?decay(at,prev.at)*prev.weight:0;
      put.run(...keys,count+carry,at)
    };
    for(const purchase of buys)add('item',purchase);
    for(const upgrade of points)add('skill',upgrade);
    this.db.prepare('UPDATE games SET state=NULL WHERE owner=? AND game=?').run(owner,game)
  }
  finish({profile,matchId}){
    if(!key(profile)||!key(matchId))return false;
    const owner=this.hash(profile),game=this.hash(owner,matchId);
    return this.atomic(()=>{
      const row=this.db.prepare('SELECT * FROM games WHERE owner=? AND game=? AND state IS NOT NULL').get(owner,game);
      if(!row)return false;
      this.settle(row);
      return true
    })
  }
  vote(input){
    const {profile,matchId,hero,gameSec,itemId,value,runId}=input;
    if(!valid(input)||!key(profile)||!key(matchId)||!entity(itemId)||![1,-1].includes(value)||!key(runId))return false;
    const owner=this.hash(profile),game=this.hash(owner,matchId);
    const token=this.hash(game,runId,itemId),at=this.now();
    return this.atomic(()=>{
      const row=this.db.prepare('SELECT hero,state FROM games WHERE owner=? AND game=?').get(owner,game);
      if(row&&(row.hero!==hero||row.state===null))return false;
      if(!row)this.open(owner,game,hero,at);
      // A changed vote replaces the row, including its position in recents.
      // Retrying the same action neither refreshes the age nor adds evidence.
      const added=this.db.prepare(`INSERT OR REPLACE INTO votes(owner,hero,stage,target,value,at,token)
        SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM votes WHERE token=? AND value=?)`)
        .run(owner,hero,phase(gameSec),itemId,value,at,token,token,value).changes;
      if(added)this.db.prepare(`DELETE FROM votes WHERE owner=? AND seq IN
        (SELECT seq FROM votes WHERE owner=? ORDER BY seq DESC LIMIT -1 OFFSET 300)`).run(owner,owner);
      return !!added
    })
  }
  undo(profile){
    if(!key(profile))return false;
    return !!this.db.prepare('DELETE FROM votes WHERE seq=(SELECT max(seq) FROM votes WHERE owner=?)')
      .run(this.hash(profile)).changes
  }
  recent(profile){
    if(!key(profile))return [];
    return this.db.prepare('SELECT hero,target AS id,value AS vote,at FROM votes WHERE owner=? ORDER BY seq DESC LIMIT 10')
      .all(this.hash(profile)).map(row=>({...row}))
  }
  recall(input){
    const {profile,hero,gameSec,allowedIds}=input;
    if(!key(profile)||!valid(input))return null;
    const owner=this.hash(profile),now=this.now(),stage=phase(gameSec);
    const allowed=allowedIds==null?null:new Set(allowedIds);
    const evidence=new Map(),skills=[];
    const item=id=>{
      if(!evidence.has(id))evidence.set(id,{up:0,down:0});
      return evidence.get(id)
    };
    const rows=this.db.prepare('SELECT * FROM learned WHERE owner=? AND hero=? AND stage=?').all(owner,hero,stage);
    for(const {kind,target,at,weight} of rows){
      const implicit=weight*decay(now,at);
      if(kind==='item')item(target).implicit=implicit;
      else skills.push({slot:target,...estimate({implicit})})
    }
    const votes=this.db.prepare('SELECT target,stage,value,at FROM votes WHERE owner=? AND hero=?').all(owner,hero);
    for(const v of votes){
      item(v.target)[v.value>0?'up':'down']+=decay(now,v.at)*(v.stage===stage?1:0.2)
    }
    const items=[];
    for(const [id,values] of evidence)if(!allowed||allowed.has(id))items.push({id,...estimate(values)});
    const rank=rows=>rows.filter(r=>Math.abs(r.score)>=0.02).sort((a,b)=>Math.abs(b.score)-Math.abs(a.score));
    const ranked=rank(items).slice(0,6),points=rank(skills);
    if(!ranked.length&&!points.length)return null;
    const {matches}=this.db.prepare('SELECT count(*) matches FROM games WHERE owner=? AND hero=? AND state IS NULL').get(owner,hero);
    return {matches,items:ranked,skills:points}
  }
  stats(profile){
    if(!key(profile))return {matches:0,pending:0,votes:0};
    const owner=this.hash(profile);
    return {...this.db.prepare(`SELECT count(*)-count(state) matches,count(state) pending,
      (SELECT count(*) FROM votes WHERE owner=?) votes FROM games WHERE owner=?`).get(owner,owner)}
  }
  clear(profile){
    if(!key(profile))return false;
    const owner=this.hash(profile);
    this.atomic(()=>{
      for(const table of ['games','learned','votes'])this.db.prepare('DELETE FROM '+table+' WHERE owner=?').run(owner)
    });
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return true
  }
}
