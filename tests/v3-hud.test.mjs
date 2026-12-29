import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hudReason} from '../app/agent/coach-guidance.mjs';
const item={name:'元灵防护',active:false,desc:'受到高额元灵伤害即可获得屏障'};
const lib={items:{1:item},heroes:{2:{skills:[{name:'控制'}]}}};
const player={hero:2,levels:[0]};
const plan=reason=>({kind:'build',routes:[{steps:[1]}],reason});
test('passive guard advice requires a source and cannot imply a manual cast',()=>{
  for(const reason of ['木桩打得很痛，先补元灵防护','吃到元灵爆发先开屏障','敌人经济领先，扛住高额元灵伤害','控制解锁后用来留人，扛住元灵伤害']){
    const d=plan(reason);
    assert.match(hudReason(lib,d,player),/受到英雄高额元灵伤害.*自动出盾/);
    assert.deepEqual(d,plan(reason))
  }
  const valid='元灵爆发触发盾后拉开';
  assert.equal(hudReason(lib,plan(valid),player),valid)
});
test('never invent changed mechanics or modify a verified tip',()=>{
  const d=plan('先开屏障');
  assert.equal(hudReason({items:{1:{...item,active:true}},heroes:{}},d,player),d.reason);
  assert.equal(hudReason({...lib,items:{1:{...item,desc:'不同版本'}}},d,player),d.reason);
  assert.equal(hudReason(lib,{...d,hudTip:'已有用法'},player),'已有用法')
});
