import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {plan} from '../app/planner.mjs';
import {panel} from '../app/hud.mjs';
import {scenarios} from '../app/frames.mjs';
import {preview} from '../app/reviewer.mjs';
const lib=JSON.parse(gunzipSync(fs.readFileSync('app/library.gz')));
const id=name=>Object.values(lib.items).find(x=>x.name===name).id;
const frame=(item,bag=[],levels=[0,0,0,0])=>({version:lib.version,sec:120,mode:'standard',
  pool:[id(item)],players:[{hero:65,slot:1,items:bag.map(id),levels}]});
const ui=f=>panel(lib,plan(lib,f,1),f.mode==='draft');
test('a confirmed threat explains the actual winner and disappears when no longer confirmed',()=>{
 const f=scenarios(lib,'demo')[2];
 const r=plan(lib,f,1),before=preview(lib,f.players[0],r);
 const p=panel(lib,r);
 assert.match(p.reason,/岚梦.*铜皮铁骨/);
 assert.deepEqual(preview(lib,f.players[0],r),before);
 assert.ok(!JSON.stringify(before).includes(p.reason));
 assert.doesNotMatch(ui({...f,evidence:[]}).reason,/岚梦|子弹之舞/);
 assert.equal(panel(lib,{error:'stale'}),null)
});
test('the reason uses learned skills, existing parts and net category investment',()=>{
 assert.match(ui(frame('近身决斗')).reason,/诛邪者前期.*重创一击/);
 assert.doesNotMatch(ui(frame('近身决斗',[],[0,-1,0,0])).reason,/重创一击/);
 assert.match(ui(frame('巨型弹匣',['扩容弹匣'])).reason,/扩容弹匣.*巨型弹匣/);
 assert.match(ui(frame('巨型弹匣',['特异供奉','扩容弹匣'])).reason,/4000.*巨型弹匣.*4800/);
 assert.match(ui(frame('动能冲刺',['耐力补给','坚毅之心','疾跑靴','特异供奉'])).reason,/活力会跌破/)
});
test('brawl follows the sorted visible card, not the leftmost original offer or a reroll',()=>{
 const f=scenarios(lib,'draft')[0],r=plan(lib,f,1);
 r.draft.rows.forEach((x,k)=>x.pct=[3,8,39,50][k]);
 const p=panel(lib,r,true);
 assert.equal(p.cards[0].slot,'右');
 assert.ok(p.reason.includes('第1轮')&&p.reason.includes(p.cards[0].name));
 assert.doesNotMatch(p.reason,/4800|undefined|刷野/);
 assert.equal(p.reason.split('。').length,2)
});
test('economy claim needs complete team totals and a defensive choice',()=>{
 const f=scenarios(lib,'negative')[1];
 f.pool=[id('额外生命')];
 f.players.forEach(p=>p.net=p.team===2?2000:4000);
 assert.match(ui(f).reason,/落后约12000魂/);
 f.players[5].net=null;
 assert.doesNotMatch(ui(f).reason,/落后/)
});
