import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {readSeed,Store} from '../app/knowledge/store.mjs';
import {parseSteam,officialNews} from '../app/knowledge/updates.mjs';
import {checkCounter,checkDevelopment,development,forbidden} from '../app/agent/roles.mjs';
import {emptyRules,readStrategy,saveStrategy,forHero} from '../app/agent/strategy.mjs';
import {toolbox} from '../app/agent/tools.mjs';
import {registry} from '../app/agent/contracts.mjs';

const pack=readSeed(),{lib}=pack;
const item=name=>Object.values(lib.items).find(i=>i.name===name);
const id=n=>item(n).id;
const me={hero:13,slot:1,team:1,items:[],levels:[0,2,3,0]};
const ctx={me,players:[me,{slot:2,team:2,hero:7},{slot:3,team:2,hero:1}],trends:{against:[{slot:2}]},cases:[]};
const plan=(...names)=>({kind:'build',routes:names.map(n=>({steps:[id(n)]}))});
function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'planner-role-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir
}
test('per-hero position survives restart and old strategies still load',t=>{
  const file=path.join(temp(t),'rules.json');
  const rules={...emptyRules(),heroes:{13:'优先发育'}};
  saveStrategy(file,rules);
  assert.deepEqual(readStrategy(file).rules,rules);
  saveStrategy(file,{...rules,roles:{13:'support'}});
  const saved=readStrategy(file).rules;
  assert.deepEqual(forHero(saved,13,v=>v),{role:'support',hero:'优先发育'});
  assert.equal(forHero(saved,1,v=>v),null);
  assert.throws(()=>saveStrategy(file,{...rules,roles:{13:'bogus'}}),/INVALID_STRATEGY/);
  assert.deepEqual(readStrategy(file).rules,saved);
});
test('carry needs a same-color core and an uncovered confirmed threat before costly utility',()=>{
  const threat={valid:true,skill_side:'enemy',id:'test',item_ids:['缴械魔咒','天谴圣物'].map(id)};
  const kb={...lib,cases:[threat]};
  const urgent={...ctx,cases:[{id:'test',confirmed:true}]};
  const ready={...urgent,me:{...me,items:[id('跳弹射击')]}};
  const deny=(c,n='缴械魔咒')=>forbidden(item(n),development(kb,c));
  assert.equal(development(lib,ctx).role,'carry');
  assert.ok(deny(urgent));
  assert.ok(!deny(ready));
  assert.ok(deny(ready,'天谴圣物'));
  assert.ok(deny({...ready,covered:1}));
  assert.ok(deny({...ready,cases:[]}));
  assert.ok(deny({...ready,players:[...ctx.players,{team:1,slot:6,items:[id('缴械魔咒')]}]}));
  for(const n of ['护卫结界','营救光束','神圣屏障','天谴圣物','锈蚀枪管']){
    assert.ok(deny({...ready,me:{...me,items:[id('跳弹射击'),id('缴械魔咒')]}},n))
  }
  const triple=plan('缴械魔咒','天谴圣物','神圣屏障');
  assert.equal(checkDevelopment(lib,ctx,triple),'TOO_MUCH_UTILITY');
  assert.equal(checkDevelopment(lib,ctx,plan('护卫结界')),'PROTECT_CORE');
  assert.equal(checkDevelopment(lib,{...ctx,strategy:{role:'support'}},triple),undefined);
  assert.equal(checkDevelopment(lib,ctx,plan('耐力补给','疾跑靴','子弹坚甲')),'NEED_DAMAGE_OPTION')
});
test('specific counter requires the focus name and an actual effect',()=>{
  const check=(s,n='元灵压制')=>checkCounter(lib,ctx,item(n),s);
  assert.equal(check('降低敌方射速'),'NAME_COUNTER');
  assert.equal(check('降低其他人射速'),'NAME_COUNTER');
  assert.equal(check('元灵压制针对灵魅'),'EXPLAIN_COUNTER');
  assert.equal(check('元灵压制降低灵魅射速'),undefined);
  assert.equal(check('减速弹削弱灵魅射速','减速弹'),'WRONG_EFFECT');
  assert.equal(check('减速弹对灵魅叠加移动减速','减速弹'),undefined);
  assert.equal(check('补持续输出','巨型弹匣'),undefined);
  const two={...ctx,trends:{against:[{slot:2,basis:'手动关注'},{slot:3,basis:'交火确认'}]}};
  assert.equal(checkCounter(lib,two,item('减速弹'),'减速弹让炽焱移动减速'),'NAME_COUNTER');
  assert.equal(checkCounter(lib,two,item('减速弹'),'减速弹让灵魅移动减速'),undefined)
});
test('Steam and forum failures are independent, latest edit wins, missing queries give no hits',async t=>{
  const n={appid:1422450,gid:'516',title:'New update',date:1798062874,feedname:'steam_community_announcements',contents:'[b]Balance[/b][img]bad[/img]'};
  const source=rows=>parseSteam({appnews:{appid:1422450,newsitems:rows}});
  assert.throws(()=>source([{...n,appid:1}]),/UNVERIFIED/);
  assert.throws(()=>source([{...n,feedname:'blog'}]),/UNVERIFIED/);
  const [news]=source([n]);
  assert.equal(news.body,'Balance');
  const forum={...news,source:'forum',link:'old',title:'Older',hash:'old',date:'2025-01-01'};
  const failed=()=>{throw Error('offline')};
  for(const [steam,forumFetch] of [[()=>[news],failed],[failed,()=>[forum]]]){
    const {status,rows}=await officialNews({steam,forum:forumFetch});
    assert.equal(rows.length,1);
    assert.equal(status[rows[0].source],'ok');
    assert.ok(Object.values(status).includes('unverified'))
  }
  const store=new Store(temp(t),pack);
  try{
    store.notice(news);store.notice({...news,hash:'edit',body:'Revised'});store.notice(forum);
    assert.deepEqual(store.notices().map(n=>n.hash),['edit','old']);
    const ctx={knowledgeId:lib.knowledgeId,task:'update',stateRevision:1,runId:'update-test'};
    const box=toolbox(pack,ctx,()=>({patches:store.notices()}),()=>{});
    const name='search_item_knowledge',spec=registry('update').find(t=>t.name===name);
    const search=async query=>(await box.execute(spec,{id:'test',function:{name,arguments:JSON.stringify({scope:'patch',query,topK:1})}},1)).data;
    assert.equal((await search('revised')).hits[0].source,'steam');
    assert.equal((await search('older')).hits[0].source,'forum');
    const missing=await search('absent');assert.deepEqual(missing.hits,[]);
    assert.deepEqual(missing.missing,['NO_MATCHING_PATCH'])
  }finally{store.db.close()}
});
