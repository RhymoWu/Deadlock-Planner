import {strict as assert} from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

import {fileURLToPath} from 'node:url';
import {Collector,sanitized,complete} from './collector.mjs';
import {decode} from './timeline.mjs';
import {LiveRecorder} from './live.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const dir=path.join(root,'matches','123456780');
const m=read(path.join(dir,'match.json'));
const scores=read(path.join(root,'bot-scoreboard.json'));
const cat=read(path.join(root,'catalog-6913.json'));
const rows=decode(m,cat);
assert.equal(m.duration_s,scores.durationSeconds);
assert.equal(rows.length,12);
assert.equal(new Set(rows.map(p=>p.slot)).size,12);
assert(complete(m));
assert(!complete({...m,players:m.players.slice(0,6)}));
assert(!/account_id|steam_id|player_name/.test(JSON.stringify(m)));
for(const p of rows){
  const names=scores.rows.filter(r=>r.slice(3,6).join('/')===p.kda);
  assert.equal(names.length,1);
  const r=names[0];
  if(p.slot!==1)assert.equal(p.hero,r[1]);
  assert.equal(p.team===0?'橙方':'蓝方',r[0]);
  assert.equal(Math.round(p.net/1000)+'k',r[2]);
  assert.equal(p.stats.length,9);
  assert.equal(p.stats.at(-1).time_stamp_s,1853);
  let last=-1;
  for(const e of p.events){
    assert(e.time>=last&&e.time<=m.duration_s&&Number.isInteger(e.time));
    last=e.time;
    assert(!['待核技能','未识别'].includes(e.kind));
  }
  assert.deepEqual(p.events.filter(e=>e.kind==='解锁').map(e=>e.slot).sort(),[1,2,3,4]);
}
assert.equal(rows[0].hero,'青藤');
assert.deepEqual(rows[0].levels,[3,3,3,3]);
assert.equal(rows[0].events[0].time,35);
assert.equal(rows.flatMap(r=>r.events).filter(e=>e.kind==='附属技能').length,2);
assert.equal(rows.flatMap(r=>r.events).filter(e=>e.kind==='购入').length,231);
assert.equal(rows.flatMap(r=>r.events).filter(e=>e.kind==='升级').length,132);
assert.equal(rows.flatMap(r=>r.events).filter(e=>e.kind==='离开背包').length,95);
const sample=structuredClone(m);
sample.players[0].account_id=987654321;
sample.players[0].player_name='test-player';
sample.players[1].stats[0].steam_id=987654321;
assert(!/987654321|test-player/.test(JSON.stringify(sanitized(sample))));
const out=fs.mkdtempSync(path.join(root,'planner-test-'));
try{
  const live=new LiveRecorder(out,{quiet:true});
  const stream=session=>fs.readFileSync(path.join(live.dir,session+'.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const at=m.start_time*1000;
  const feed=(ms,hud)=>live.signal({type:'hud',at:at+ms,version:6916,hud});
  const game={type:'game',running:true,ocr:true};
  live.signal(game);
  feed(0,{status:'not_foreground'});
  assert.equal(read(live.latest).reason,'not_foreground');
  assert.deepEqual(fs.readdirSync(live.dir),['latest.json']);
  live.signal({type:'window',start:m.start_time});
  // Replay an actual WGC trace without any account or API. Check the file before end.
  const frames=fs.readFileSync(path.join(root,'session-f.jsonl'),'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s));
  for(const f of frames)feed(f.elapsedMs,f.hud);
  const trace=stream(m.start_time);
  assert.equal(trace.length,frames.length);
  assert(trace.some(r=>r.clockCheck.clock==='6:59'));
  assert(trace.some(r=>r.hud.clock==='1:20'&&r.clockCheck.reason==='jump'&&r.clockCheck.clock===null));
  assert.deepEqual(trace.at(-1),read(live.latest));
  feed(25000,frames.at(-1).hud);
  assert.equal(stream(m.start_time).length,trace.length);
  feed(26500,{status:'not_foreground'});
  assert.equal(read(live.latest).status,'gap');
  assert.equal(read(live.latest).hud.soulsText,null);
  live.signal({type:'end',start:m.start_time});
  assert.equal(read(live.latest).status,'ended');
  const example={status:'hud_candidate',frameMs:30000,clock:'0:01',soulsText:0,teamGold:{blueK:33,amberK:39},
    player_name:'test-player',account_id:987654321,layout:{shopHint:false,slotColorHint:'10000000'}};
  feed(30000,example);
  assert.equal(live.session,null);
  feed(31200,{...example,frameMs:31200,clock:'0:02'});
  const fallback='hud-'+(at+30000);
  assert.equal(live.session,fallback);
  const current=stream(fallback);
  assert.equal(current.length,2);
  assert.equal(current[0].clockCheck.reason,'baseline');
  assert.equal(current[1].hud.soulsText,0);
  assert.deepEqual(current[1].hud.teamGold,example.teamGold);
  assert.equal(current[1].hud.shopHint,false);
  assert(!/test-player|987654321/.test(JSON.stringify(current)));
  feed(93000,{status:'no_frame'});
  assert.equal(live.session,null);
  const next=m.start_time+120;
  live.signal({type:'window',start:next});
  feed(120000,{status:'hud_candidate',frameMs:120000,round:2,draft:true,offers:['粉碎重拳',null,'巫师护甲'],rerolls:0});
  assert.equal(stream(next)[0].clockCheck.reason,'outside_standard');
  assert.equal(read(live.latest).hud.offers[1],null);
  live.signal({...game,running:false});
  assert.equal(live.session,null);
  assert.equal(stream(m.start_time).length,trace.length+1);
  assert(!fs.existsSync(path.join(out,'pending.json')));

  let t=1797740650,attempts=0,owner=987654321;
  const request=async route=>{
    assert(!route.includes(String(owner)));
    if(route==='matches/active')return [];
    if(route.startsWith('matches/metadata?'))return [sample];
    assert.equal(route,'matches/123456780/metadata');
    if(++attempts===1)throw Object.assign(Error('not ready'),{status:404});
    return {match_info:sample};
  };
  const start=()=>new Collector({request,out,now:()=>t,quiet:true});
  let app=start();
  app.signal({type:'local',value:owner});
  app.signal({type:'window',start:t,version:6913});
  t+=61;await app.tick();await app.tick();
  assert.equal(attempts,1);
  app=start();
  app.signal({type:'local',value:owner});t+=20;await app.tick();
  assert.equal(attempts,2);
  assert(fs.existsSync(path.join(out,'123456780','index.html')));
  assert(!fs.existsSync(path.join(out,'123456780','live.json')));
  assert.deepEqual(app.jobs,{});
  app.signal({type:'screen',id:'123456780',version:6913});
  app.signal({type:'ticket',id:'123456780',version:6913});
  assert.deepEqual(app.jobs,{});
  app.signal({type:'local',value:88});
  assert.equal(await app.pull(123456780,6913),false);
  for(const f of ['probe.jsonl','pending.json','123456780/match.json','123456780/timeline.json'])
    assert(!/987654321|test-player/.test(fs.readFileSync(path.join(out,f),'utf8')));
} finally {
  assert.equal(path.dirname(out),path.resolve(root));
  assert(path.basename(out).startsWith('planner-test-'));
  fs.rmSync(out,{recursive:true,force:true});
}
console.log('PASS: live WGC replay, gaps, fallback, session isolation, scoreboard, retry, ownership and redaction');
