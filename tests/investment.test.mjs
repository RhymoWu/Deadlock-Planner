import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import {plan,simulatePurchase,investment} from '../app/planner.mjs';
import {panel} from '../app/hud.mjs';
const lib=JSON.parse(gunzipSync(fs.readFileSync('app/library.gz')));
const id=name=>Object.values(lib.items).find(x=>x.name===name).id;
const inventory=(...names)=>({bag:names.map(id),used:[],capacity:12,activeCap:4,target:true,credit:true});
const frame=(items,pool)=>({version:lib.version,mode:'standard',sec:776,pool,
  players:[{hero:65,slot:6,items,levels:[0,2,0,3]}]});
test('all catalog upgrades block every component on a new inventory snapshot',()=>{
  let checked=0;
  for(const item of Object.values(lib.items).filter(x=>x.tier<=4)){
    const seen=new Set(),stack=[...item.parts];
    while(stack.length){
      const part=stack.pop();
      if(seen.has(part))continue;
      seen.add(part);checked++;
      assert.equal(simulatePurchase(lib,inventory(item.name),part),null,item.name+' / '+lib.items[part].name);
      stack.push(...lib.items[part].parts)
    }
  }
  assert.ok(checked>=60)
});
test('after buying Enduring Speed no route can buy Sprint Boots again, even in a later step',()=>{
  const bag=inventory('近身决斗','疗愈子弹','猎怪弹','战斗背心','坚毅之心','疾速不怠').bag;
  const result=plan(lib,frame(bag),6,{},id('疾跑靴'));
  assert.equal(result.routes.length,3);
  for(const r of result.routes)assert.ok(!r.steps.some(x=>x.id===id('疾跑靴')||x.id===id('额外生命')));
  assert.ok(simulatePurchase(lib,inventory(),id('疾跑靴')));
  const second=simulatePurchase(lib,inventory('疾跑靴'),id('破阵之势'));
  assert.deepEqual(second.bag,[id('破阵之势')]);
  assert.equal(simulatePurchase(lib,inventory('破阵之势'),id('疾跑靴')),null)
});
test('a same-type upgrade contributes only its net value and crosses 4800 once',()=>{
  const me=inventory('特异供奉','扩容弹匣');
  const r=plan(lib,frame(me.bag,[id('巨型弹匣'),id('疗愈子弹')]),6);
  const step=r.routes.find(x=>x.steps[0].id===id('巨型弹匣')).steps[0];
  assert.deepEqual(step.investment,{type:'weapon',from:4000,to:4800,reached:true,lost:[],points:12});
  const after=simulatePurchase(lib,me,id('巨型弹匣'));
  assert.equal(after.totals.weapon,4800);assert.equal(after.price,800);
  const next=plan(lib,frame(after.bag,[id('疗愈子弹')]),6);
  assert.equal(next.routes[0].steps[0].investment.points,0);
  assert.equal(panel(lib,next).spike,undefined)
});
test('the breakpoint changes route ordering, including the HUD hint',()=>{
  const pool=['战斗背心','巨型弹匣'].map(id);
  const empty=plan(lib,frame([],pool),6);
  assert.equal(empty.routes[0].steps[0].id,pool[0]);
  const near=plan(lib,frame([id('特异供奉')],pool),6);
  assert.equal(near.routes[0].steps[0].id,pool[1]);
  assert.equal(panel(lib,near).spike,'武器')
});
test('changing item category can lose a previous breakpoint',()=>{
  const me=inventory('耐力补给','坚毅之心','疾跑靴','特异供奉');
  assert.equal(investment(lib,me.bag).vitality,4800);
  const after=simulatePurchase(lib,me,id('动能冲刺'));
  assert.deepEqual(after.totals,{weapon:4800,vitality:4000,spirit:0});
  const r=plan(lib,frame(me.bag,[id('动能冲刺')]),6);
  const b=r.routes[0].steps[0].investment;
  assert.deepEqual(b.lost,['vitality']);assert.equal(b.points,0)
});
test('spirit uses the same threshold and the shop bonus never changes a brawl hand',()=>{
  const spirit=Object.values(lib.items).filter(x=>x.type==='spirit'&&x.cost===1600&&!x.active&&!x.imbue);
  const s=frame(spirit.slice(0,2).map(x=>x.id),[spirit[2].id]);
  const r=plan(lib,s,6);
  assert.equal(panel(lib,r).spike,'元灵');
  const d=plan(lib,{...s,mode:'draft',draft:{hero:65,round:2,cards:spirit.slice(2,5).map(x=>x.id)}},6);
  assert.equal(panel(lib,d,true).spike,undefined)
});
