import '../offline.mjs';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {readSeed} from '../app/knowledge/store.mjs';
import {rebuildHistory} from './rebuild-history.mjs';
import {qualitySchedule} from './quality-cases.mjs';
import {fingerprint,distribution} from './deepseek-pairs.mjs';
import {summarizeLive} from './quality-live-metrics.mjs';
import {notes,labels,rowsDigest} from './quality-review-20261227.mjs';

const path=p=>fileURLToPath(new URL('../'+p,import.meta.url));
const read=p=>readFileSync(path(p),'utf8');
const report=JSON.parse(read('.work/quality-paid.json'));
const {rows,book,hashes,model,limits}=report;
const summary=summarizeLive(rows);
const journal=read('.work/quality-paid.jsonl').trim().split('\n').map(x=>JSON.parse(x));
assert.equal(report.mode,'deepseek-live');
assert.ok(report.complete&&!report.stopped);
assert.deepEqual(journal.shift(),{model,cap:limits,hashes});
assert.deepEqual(summary,report.summary);
assert.equal(fingerprint(JSON.stringify(rows)),rowsDigest,'The human review covers this exact run only');
assert.equal(summary.paired.strict,27);
assert.equal(rows.length,81);
assert.equal(summary.displayed,81);
assert.equal(journal.length,2*book.calls);
assert.deepEqual(journal.at(-1),book);
assert.equal(book.pending,0);
assert.equal(book.reserved,0);
assert.ok(book.calls<=limits.calls&&book.tokens<=limits.tokens);
let total=0;
rows.flatMap(row=>row.requests).forEach((q,i)=>{
  const [pending,paid]=journal.slice(2*i,2*i+2);
  assert.ok(pending.calls===i+1&&pending.pending===1&&pending.tokens===total);
  assert.ok(!q.pending&&q.input+q.output===q.tokens&&q.hit+q.miss===q.input);
  total+=q.tokens;
  assert.ok(paid.confirmed===i+1&&paid.pending===0&&paid.tokens===total);
});
assert.equal(total,book.tokens);
const history=rebuildHistory().reverse(), {lib}=readSeed();
const cases=qualitySchedule().sort((a,b)=>a.index-b.index);
const spent=q=>q.requests.reduce((n,v)=>n+v.tokens,0);
const lane=name=>rows.filter(q=>q.lane===name);
const byId=(id,name)=>lane(name).find(q=>q.index===id);
const count=(a,fn)=>a.filter(fn).length;
const fixes=lane('repair');
assert.ok(fixes.every(x=>x.actualCalls===1&&x.changedReason&&x.reason===x.display));
assert.deepEqual(cases.map(c=>c.index),Object.keys(notes).map(Number));
const pairs=cases.map(c=>[byId(c.index,'before'),byId(c.index,'after')]);
const splits=Object.fromEntries(['reason','plan'].map(t=>{
  const a=fixes.filter(q=>q.repairTarget===t);
  return [t,{n:a.length,tokens:a.map(spent).reduce((x,y)=>x+y,0),perTask:distribution(a.map(spent)),
    hudMs:distribution(a.map(r=>r.hudMs))}];
}));
const counts=Object.fromEntries(['before','after'].map(k=>{
  const a=lane(k);
  return [k,{within2s:count(a,r=>r.hudMs<=2000),within26:count(a,r=>[...r.display].length<=26),
    skillNamed:count(a,r=>r.quality.skillSlot!==null&&r.display.includes(r.skill.split(' · ')[1])),
    skillEligible:count(a,r=>r.quality.skillSlot!==null)}];
}));
const compare={
  faster:count(pairs,([b,a])=>a.hudMs<b.hudMs),
  fewerTokens:count(pairs,([b,a])=>spent(a)<spent(b)),
  fewerCalls:count(pairs,([b,a])=>a.actualCalls<b.actualCalls),
  moreCalls:count(pairs,([b,a])=>a.actualCalls>b.actualCalls),
  sameCalls:count(pairs,([b,a])=>a.actualCalls===b.actualCalls),
  tokenDeltaWhereNewUsedOneCall:pairs.filter(([,a])=>a.actualCalls===1).reduce((s,[b,a])=>s+spent(a)-spent(b),0)
};
const assessment=Object.fromEntries(Object.keys(labels).map(k=>[k,cases.filter(c=>notes[c.index][0]===k).map(c=>c.index)]));
const aggregate={model,hashes,limits,book,rowsDigest,assessment,counts,compare,splits,summary};

const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const fmt=n=>n.toLocaleString('en-US');
const sec=n=>(n/1000).toFixed(3)+' 秒';
const explain={WRONG_UPGRADE:'升级收益',WRONG_SKILL_REASON:'满级加点',WRONG_EFFECT:'装备效果',UNKNOWN_DAMAGE_SOURCE:'伤害依据'};
const cards=cases.map(({index,known,code})=>{
  const {record,ctx,matchNumber}=history[index], d=record.decision;
  const [tag,repairNote,pairNote]=notes[index];
  const repair=byId(index,'repair'), before=byId(index,'before'), after=byId(index,'after');
  const hero=lib.heroes[ctx.me.hero],skillName=slot=>hero.skills[slot]?.name??null;
  const old={items:d.routes.map(r=>lib.items[r.steps[0]].name),weights:d.weights,
    imbues:d.routes.map(r=>skillName(r.imbueTarget)),quality:{skillSlot:d.skill?.slot??null},display:d.reason};
  assert.equal(hero.name,record.hero);
  assert.equal(repair.code,code);
  assert.equal(repair.known,known);
  for(const row of [repair,before,after]){
    assert.equal(row.hero,hero.name);
    assert.equal(row.gameSec,ctx.gameSec);
    assert.ok(row.quality.legal&&row.displayQuality.legal);
    assert.equal(row.weights.reduce((a,b)=>a+b),100);
    assert.deepEqual(row.items,row.quality.itemIds.map(id=>lib.items[id].name));
  }
  if(repair.repairTarget==='reason'){
    for(const k of ['items','weights','imbues'])assert.deepEqual(repair[k],old[k]);
    assert.equal(repair.quality.skillSlot,old.quality.skillSlot);
  }
  function tile(title,r){
    const slot=r.quality.skillSlot, level=ctx.me.levels[slot];
    const skill=slot==null?'已全部点满':skillName(slot)+' '+(level===-1?'解锁':level+'→'+(level+1));
    const items=r.items.map((v,i)=>(i===0?'<b>'+esc(v)+'</b>':esc(v))+(r.imbues[i]?' → '+esc(r.imbues[i]):'')+' '+r.weights[i]+'%').join('　');
    const time=r===old?'历史记录':sec(r.hudMs)+'　'+fmt(spent(r))+' Token　'+r.actualCalls+' 次';
    return `<section><div class="top"><b>${title}</b><small>${time}</small></div>
      <p class="choice">${items}</p><div class="skill">加点　${esc(skill)}</div>
      <p class="why">${esc(r.display)}</p>${r.localTip?'<small>模型原句　'+esc(r.reason)+'</small>':''}</section>`;
  }
  const stamp=Math.floor(ctx.gameSec/60)+':'+String(ctx.gameSec%60).padStart(2,'0');
  const delta=Math.round(after.hudMs-before.hudMs),tok=spent(after)-spent(before);
  const plus=x=>(x>0?'+':'')+fmt(x);
  return `<article id="q${index}" class="${tag}" data-known="${known}" data-plan="${repair.repairTarget==='plan'}" data-slow="${delta>0}">
    <div class="top"><h2>#${index}　${esc(hero.name)}　<small>第 ${matchNumber} 场　${stamp}</small></h2>
    <span>${known?'★　':''}${explain[code]}　·　${labels[tag]}</span></div>
    <div class="grid fix">${tile('历史原答',old)}${tile(repair.repairTarget==='plan'?'重新选装':'重写理由',repair)}</div>
    <p class="note fix">${esc(repairNote)}</p>
    <div class="grid fresh">${tile('优化前 · 重新生成',before)}${tile('优化后 · 重新生成',after)}</div>
    <p class="note fresh"><b>${plus(delta)} ms　${plus(tok)} Token</b>　${esc(pairNote)}</p></article>`;
}).join('\n');
const html=read('scripts/quality-review.template.html').replace('<!--CASES-->',()=>cards);
assert.ok(!/(?:sk-[a-z0-9_-]{12,}|Bearer\s+|\b7656119\d{10}\b|https?:\/\/|[a-z]:[\\/]Users[\\/])/i.test(html));
mkdirSync(path('docs/auto/quality-live'),{recursive:true});
writeFileSync(path('docs/auto/quality-live/summary.json'),JSON.stringify(aggregate,null,2)+'\n');
writeFileSync(path('.work/quality-live-review.html'),html);
console.log({scenarios:cases.length,confirmed:book.confirmed,total,compare,counts,splits});
