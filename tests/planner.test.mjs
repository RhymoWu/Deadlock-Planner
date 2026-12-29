import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {scenarios} from '../app/frames.mjs';
import {Session,defaults,memory,profileFor} from '../app/local-test.mjs';
import {plan,phase,simulatePurchase} from '../app/planner.mjs';
import {preview,Reviewer,checkProposal} from '../app/reviewer.mjs';
import {panel} from '../app/hud.mjs';

const data=k=>JSON.parse(gunzipSync(fs.readFileSync('app/'+k+'.gz')));
const lib=data('library'),sample=data('sample');
const id=n=>Object.values(lib.items).find(i=>i.name===n).id;
const first=r=>r.routes[0].steps[0];
const session=()=>new Session(lib,sample,{settings:defaults(),profiles:{}},()=>{});
test('catalog coverage, knowledge expiration and clock boundaries',()=>{
 assert.equal(Object.keys(lib.heroes).length,44);
 for(const h of Object.values(lib.heroes)){
  assert.equal(h.skills.length,4);assert.ok(Object.keys(h.plans).length);
  assert.ok([...h.phases,...h.draft].every(a=>Object.keys(a).length>0))
 }
 assert.equal(lib.cases.filter(c=>c.valid).length,26);
 assert.ok(plan(lib,{...sample[0],version:6917},1).error);
 assert.deepEqual([null,539,540,1200,1800].map(phase),[null,0,1,2,3])
});
test('explicit compatibility uses labelled reference rules without rewriting observed versions or accepting unknown gear',()=>{
 for(const kind of ['demo','draft']){
   const s=scenarios(lib,kind)[0];
   assert.equal(panel(lib,plan(lib,s,1),kind==='draft').referenceVersion,undefined);
   for(const version of [6947,6948]){
     s.version=version;
     assert.equal(panel(lib,plan(lib,s,1,{allowNewer:true}),kind==='draft').referenceVersion,6916);
     assert.equal(s.version,version);
   }
   if(s.draft){
     s.draft.cards[0]=-1;
     assert.ok(plan(lib,s,1,{allowNewer:true}).error)
   }
   s.players[0].items=[-1];assert.match(plan(lib,s,1,{allowNewer:true}).error,/背包/);
   s.players[0].hero=-1;assert.equal(plan(lib,s,1,{allowNewer:true}).issue,'hero')
 }
});
test('allow newer versions for this session only, never missing or old versions',()=>{
 const x=session(),s={...scenarios(lib,'demo')[0],version:7000};
 x.change('live');x.slot=1;x.ingest(s);assert.equal(x.result.issue,'version');
 x.allowNewer=true;x.refresh();assert.equal(x.result.referenceVersion,6916);
 assert.equal(x.history[0].version,7000);assert.equal(x.history[0].referenceVersion,6916);
 x.allowNewer=false;x.refresh();assert.equal(x.result.issue,'version');
 for(const version of [null,undefined,0,6900,'7000'])assert.equal(plan(lib,{...s,version},1,{allowNewer:true}).issue,'version')
});
test('positive, negative, coverage, full active slot, acquisition and quote',()=>{
 const s=session();s.change('demo');
 s.seek(1);assert.equal(first(s.result).id,id('毒弹'));
 s.seek(2);assert.equal(first(s.result).id,id('铜皮铁骨'));
 assert.equal(first(s.result).gap,400);
 for(const opts of [{activeCap:0},{covered:1},{evidence:[]}]){
   assert.notEqual(first(plan(lib,{...s.current,...opts},1)).id,id('铜皮铁骨'))
 }
 s.seek(3);assert.equal(first(s.result).gap,0);
 s.seek(4);assert.ok(s.result.routes.every(r=>!r.steps.some(x=>x.id===id('铜皮铁骨'))));
 s.seek(5);assert.ok(s.history[0].diff.includes('技能'));
 s.change('negative');s.seek(2);assert.equal(first(s.result).id,id('毒弹'));
});
test('composition consumes exactly one component and cannot mutate parent',()=>{
 const part=id('扩容弹匣'),base={bag:[part],used:[],cash:1000,capacity:1,activeCap:4,credit:true};
 const out=simulatePurchase(lib,base,id('巨型弹匣'));
 assert.equal(out.cash,200);assert.deepEqual(out.spent,[part]);assert.deepEqual(base.bag,[part]);
 assert.equal(simulatePurchase(lib,out,part),null);
 assert.equal(simulatePurchase(lib,base,id('铜皮铁骨')),null);
 assert.equal(simulatePurchase(lib,{...base,credit:false},id('巨型弹匣')).price,1600)
});
test('live duplicate, immediate replan, sell, partial data, expiring evidence, no future skill arrows',()=>{
 const s=session();s.change('live',[],'12345678');
 const raw=scenarios(lib,'negative')[1];
 s.ingest({...raw,tick:1});s.select(1);
 const n=s.serial;s.ingest({...raw,tick:1});assert.equal(s.serial,n);
 s.confirm(['01'],0,10);assert.equal(first(s.result).id,id('铜皮铁骨'));
 assert.ok(s.result.skill.arrow);
 s.ingest({...raw,tick:2,sec:raw.sec+20});assert.ok(!s.result.skill.arrow);
 s.ingest({...raw,tick:3,sec:raw.sec+95});assert.ok(!s.result.intel.threats.length);
 const buy=structuredClone(raw);buy.players[0].items=[id('毒弹')];
 s.ingest({...buy,tick:4});assert.ok(s.history[0].diff.includes('背包'));
 s.ingest({...raw,tick:5});assert.ok(s.history[0].diff.includes('背包'));
 s.invalidate('断流');assert.equal(s.result,null);s.ingest({...raw,tick:6});assert.ok(s.result);
 const r=plan(lib,{...raw,players:raw.players.slice(0,8)},1);
 assert.equal(r.intel.diff,null);
 assert.ok(plan(lib,{...raw,players:[{...raw.players[0],items:null}]},1).error)
});
test('draft identity, weights, partial cards and unknown pool',()=>{
 const s=session();s.change('draft');
 const old=s.result.draft;assert.equal(old.rows.length,4);
 s.seek(1);assert.notEqual(s.result.draft.deal,old.deal);
 const now=s.result.draft;assert.equal(now.rows.length,3);
 assert.deepEqual(now.rows.map(x=>x.id),s.current.draft.cards);
 for(const r of [old,now])assert.equal(r.rows.reduce((n,x)=>n+x.pct,0),100);
 const change=d=>plan(lib,{...s.current,draft:{...s.current.draft,...d}},1).draft;
 assert.equal(change({rerolls:1}).rows.length,3);assert.ok(change({cards:[1]}).error)
});
test('profile scope, expiration and explicit reversal',()=>{
 const s=session(),p=profileFor(s.store),event={at:Date.now(),hero:20,mode:'standard',id:1,vote:-1};
 p.events.push(event);assert.equal(memory(p.events,20,'standard')[1],-1);
 assert.deepEqual(memory(p.events,1,'standard'),{});assert.deepEqual(memory(p.events,20,'draft'),{});
 assert.deepEqual(memory(p.events,20,'standard',event.at+91*86400000),{});
 s.store.settings.profile=2;assert.equal(profileFor(s.store).events.length,0);
 p.events.pop();assert.deepEqual(memory(p.events,20,'standard'),{})
});
test('model privacy, allowlist, budget reservation, malformed output, stale and cancellation',async()=>{
 const s=session();const context=preview(lib,s.me,s.result);
 assert.ok(!JSON.stringify(context).match(/slot|account|key|steam|123456789/i));
 assert.ok(!checkProposal({route:55,evidence:'build',focus:'style'},context));
 const ledger={calls:0,tokens:0,input:0,output:0},codes=[];
 const task={context,ledger,key:'fake-secret',settings:defaults(),current:()=>true,report:k=>codes.push(k)};
 const ok={route:0,evidence:context.routes[0].evidence,focus:'build'};
 const resp=p=>({ok:true,json:async()=>({usage:{total_tokens:50,prompt_tokens:40,completion_tokens:10},choices:[{message:{content:JSON.stringify(p)}}]})});
 const r=new Reviewer(()=>{},async(url,req)=>{
   assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(req.redirect,'error');
   assert.equal(req.headers.Authorization,'Bearer fake-secret');assert.ok(!req.body.includes('fake-secret'));return resp(ok)
 });
 await r.run(task);assert.deepEqual(codes,['shadow']);assert.equal(ledger.tokens,50);
 await r.run({...task,settings:{...task.settings,tokens:60}});assert.equal(codes.at(-1),'budget');
 await r.run({...task,settings:{...task.settings,strict:true}});assert.equal(codes.at(-1),'budget');assert.equal(ledger.calls,1);
 r.request=async()=>resp({...ok,evidence:'invented'});
 await r.run(task);assert.equal(codes.at(-1),'invalid');
 let rev=s.revision;
 r.request=async()=>{s.seek(s.index+1);return resp(ok)};
 await r.run({...task,current:()=>rev===s.revision});assert.equal(codes.at(-1),'stale');
 r.request=async()=>{r.stop();return resp(ok)};await r.run(task);assert.equal(codes.at(-1),'cancelled');
 r.request=async()=>{throw new DOMException('fake-secret','TimeoutError')};
 await r.run(task);assert.equal(codes.at(-1),'timeout');assert.ok(ledger.tokens>200);
 await r.run(task);assert.equal(codes.at(-1),'budget');assert.ok(!JSON.stringify(codes).includes('fake-secret'))
});
test('melee preference changes legal options; decisions bounded',()=>{
 const s=session();const personalized=plan(lib,s.current,s.slot,{style:'melee',strategy:'style'});
 assert.notEqual(first(personalized).id,first(s.result).id);
 assert.ok(personalized.expanded<=156);assert.equal(first(personalized).gap,null);
});
test('offline replay is ordered, redacted and cut at settlement',()=>{
 assert.ok(sample.at(-1).sec<=2032);
 assert.ok(sample.every((x,k)=>!k||x.tick>sample[k-1].tick));
 assert.doesNotMatch(JSON.stringify(sample),/steam|account|nickname|ticket|winning_team/i)
})
