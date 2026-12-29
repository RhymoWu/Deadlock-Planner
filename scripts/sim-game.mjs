// Test-only Electron entry. Simulate OS focus events and public relay snapshots,
// without a game, IPC server, desktop capture or network.
import {app,utilityProcess,BrowserWindow,globalShortcut,screen} from 'electron';
import child from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {catalogFor} from '../m0/collector/catalog.mjs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {dir as releaseDir} from './release-path.mjs';
import assert from 'node:assert/strict';
const mock=()=>Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),postMessage(){},kill(){}});
const watcher=mock(),relay=mock(),hotkeys={};
globalShortcut.register=(key,cb)=>{hotkeys[key]=cb;return true};
const spawn=child.spawn;
let focusArgs;
child.spawn=(cmd,...args)=>{
 if(path.basename(cmd)!=='PlannerWatch.exe'||args[0][0]!=='focus')return spawn(cmd,...args);
 focusArgs=args[0];return watcher
};
syncBuiltinESMExports();
const fork=utilityProcess.fork.bind(utilityProcess);
const coldFallback=process.argv.includes('--check-fallback');
const warmed=Promise.withResolvers();
utilityProcess.fork=(file,...args)=>{
 if(path.basename(file)!=='worker.mjs'||path.basename(path.dirname(file))!=='agent')return relay;
 const child=fork(file,...args);
 child.on('message',m=>{if(m.type==='ready')warmed.resolve()});
 if(coldFallback){
   const send=child.postMessage.bind(child);
   child.postMessage=m=>{if(m.type!=='warm')send(m)}
 }
 return child
};
fs.mkdirSync('.work',{recursive:true});
const dir=fs.mkdtempSync(path.resolve('.work/sim-'));
const bench=process.argv.includes('--bench-auto'),previous=process.argv.includes('--previous');
app.setPath('userData',dir);
setTimeout(()=>app.exit(5),66000).unref();
if(process.argv.includes('--quiet-windows'))app.on('browser-window-created',(_,w)=>{
 w.setFocusable(false);w.setOpacity(0.01);
});
async function run(){
await import(process.argv.includes('--pack')?pathToFileURL(path.resolve(releaseDir,'resources/app/app/main.mjs')).href:'../app/main.mjs');
await app.whenReady();await sleep(1500);
try{
 const windows=BrowserWindow.getAllWindows();
 const hud=windows.find(w=>w.webContents.getURL().endsWith('/overlay.html'));
 const desktop=windows.find(w=>w.webContents.getURL().endsWith('/index.html'));
 const view=()=>desktop.webContents.executeJavaScript("window.planner.send('init').then(x=>x.state)");
 const waiting=async()=>{
   assert.ok(hud.isVisible()&&!hud.isFocused());
   const status=await hud.webContents.executeJavaScript(`[document.body.innerText,document.querySelectorAll('article').length,
     document.querySelector('main').offsetHeight / innerHeight]`);
   assert.doesNotMatch(status[0],/%/);assert.equal(status[1],0);assert.ok(status[2]>.22&&status[2]<.5,'idle notice uses compact layout')
   assert.equal(await hud.webContents.executeJavaScript("document.querySelector('#reason').textContent"),'')
 };
 assert.deepEqual(focusArgs.slice(-2),[String(process.pid),String(hud.getNativeWindowHandle().readBigUInt64LE())]);
 const send=s=>watcher.stdout.write(JSON.stringify(s)+'\n');
 if(!bench){
 hotkeys['Alt+Shift+P']();await sleep(200);assert.ok(!hud.isVisible());
 send([0,0,1920,1080]);await sleep(350);
 assert.ok(hud.isVisible()&&!hud.isFocused());
 assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/置顶自检/);
 send(null);await sleep(200);assert.ok(!hud.isVisible());
 send([0,0,1920,1080]);await sleep(4600);assert.ok(!hud.isVisible(),'probe must expire');
 send(null);
 console.log('PASS overlay probe, background and 5s expiry');
 relay.stdout.write('utc game '+JSON.stringify({running:true,version:6948})+'\n');
 send([0,0,1920,1080]);await sleep(450);
 assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/已检测到游戏/);
 send(null);await sleep(250);
 }
 const id='123456789';
 // Reassemble the wire fields from the bundled reference instead of a private match folder.
 const sample=JSON.parse(gunzipSync(fs.readFileSync('app/sample.gz'))).at(-1);
 const catalog=catalogFor(sample.version),upgrades=[0,65536,196608,458752,983040];
 const raw={id,version:sample.version,tick:sample.tick,players:Object.fromEntries(sample.players.map(p=>[
   p.slot,{...p,skills:catalog.signatures.get(p.hero),upgrades:p.levels.map(k=>upgrades[k+1])}
 ]))};
 const dest=path.join(dir,'matches',id);fs.mkdirSync(dest,{recursive:true});
 relay.stdout.write('utc broadcast_subscribing '+JSON.stringify({id})+'\n');
 const snap=(extra={})=>fs.writeFileSync(path.join(dest,'broadcast-latest.json'),JSON.stringify({...raw,
   id,at:Date.now(),tick:raw.tick++,mode:'standard',selfSlot:6,warmup:false,gameSec:1550,...extra}));
 if(!bench){
 snap();await sleep(800);assert.ok(!hud.isVisible());
 send([50,75,1600,900]);await sleep(700);
 assert.ok(hud.isVisible());assert.ok(!hud.isFocused());
 console.log('active',hud.getBounds());
 const full=screen.getPrimaryDisplay().bounds;
 const px=screen.dipToScreenRect(null,full);
 send([px.x,px.y,px.width,px.height]);await sleep(350);
 const box=hud.getBounds(),margin=full.x+full.width-box.x-box.width;
 assert.ok(margin>=8&&margin<=24&&box.y>full.y&&box.y<full.y+full.height*.15);
 assert.ok(hud.isVisible()&&hud.isAlwaysOnTop()&&!hud.isFocused());
 console.log('fullscreen',full,box);
 await waiting();assert.deepEqual((await view()).decisions,{});
 let hides=0;
 hud.on('hide',()=>hides++);
 for(const [extra,pattern] of [[{gameSec:null},/同步比赛时钟/],[{paused:true},/对局暂停/],
    [{stalled:true},/等待转播恢复/],[{warmup:true},/同步转播中/],[{},/未启用 AI 建议/]]){
   const now=Date.now;
   if(extra.stalled)Date.now=()=>now()+17000;
   else snap(extra);
   await sleep(800);Date.now=now;
   assert.ok(hud.isVisible()&&!hud.isFocused());
   const content=await hud.webContents.executeJavaScript('document.body.innerText');
   assert.match(content,pattern);
   if(Object.keys(extra).length)assert.doesNotMatch(content,/%/)
 }
 assert.equal(hides,0);
 const newer=raw.version+100000;
 const foreign=structuredClone(raw.players);
 foreign[6].hero=900001;foreign[6].items=[2238059955,4294967294,805079544];
 snap({version:newer,players:foreign});await sleep(1400);
 const observed=await view();
 assert.equal(observed.health.matchId,id);
 assert.equal(observed.health.signal,'接收中');
 assert.ok(observed.health.gaps.heroes.includes(900001));
 assert.ok(observed.health.gaps.items.includes(4294967294));
 assert.deepEqual(observed.current.players.find(p=>p.slot===6).eventItems,[2238059955]);
 const pageText=await desktop.webContents.executeJavaScript('document.body.innerText');
 assert.match(pageText,/900001/);assert.match(pageText,/4294967294/);
 assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/英雄资料待同步/);
 snap({version:newer});await sleep(1550);
 console.log('PASS unknown hero, item, event separation and healthy relay after version change');
 assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/未启用 AI 建议/);
 snap();await sleep(850);
 console.log('PASS no hide on sparse clock, pause or recovery');
 const patchBuild=async (change,check)=>{
   const players=structuredClone(raw.players);
   change(players[6]);
   const tick=raw.tick-1;
   snap({tick,players});
   const start=Date.now();
   relay.stdout.write('utc broadcast_self_update '+JSON.stringify({id,tick})+'\n');
   await sleep(150);
   const state=await view(),updated=state.current.players.find(p=>p.slot===6);
   assert.equal(state.current.tick,tick);assert.ok(check(updated));assert.deepEqual(state.decisions,{});
   assert.ok(updated&&!updated.error,'same-tick event did not refresh');
   console.log('same-tick observation checked after',Date.now()-start,'ms');
   raw.players=players;
   raw.tick=tick+1;
 };
 await patchBuild(me=>me.items.push(1342610602),d=>d.items.includes(1342610602));
 await patchBuild(me=>me.upgrades[0]=983040,d=>d.levels.every(x=>x===3));
 await sleep(300);
 snap({selfSlot:null});await sleep(800);await waiting();
 snap();await sleep(800);assert.ok(hud.isVisible());
 send(null);await sleep(300);assert.ok(!hud.isVisible());
 hud.setAlwaysOnTop(false);
 send([50,75,1600,900]);await sleep(300);assert.ok(hud.isVisible());
 assert.ok(hud.isAlwaysOnTop()&&!hud.isFocused());
 snap({at:Date.now()-17000,selfSlot:null});await sleep(800);await waiting();
 snap({mode:'draft'});await sleep(800);await waiting();
 snap({mode:'draft',draft:{hero:raw.players[6].hero,cards:[1378931225,1548066885,668299740],round:2,deal:9}});
 await sleep(850);assert.ok(hud.isVisible());
 const text=await hud.webContents.executeJavaScript('document.body.innerText');
 assert.match(text,/未启用 AI 建议/);assert.equal((await view()).current.mode,'draft');
 hotkeys['Alt+Shift+H']();await sleep(800);
 const quick=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/quick.html'));
 assert.ok(quick?.isVisible());assert.ok(!hud.isVisible());
 const size=await quick.webContents.executeJavaScript(`(()=>{
   document.getElementById('mode').value='draft';document.getElementById('mode').dispatchEvent(new Event('change'));
   const fs=[...document.querySelectorAll('input')];
   fs.forEach((f,i)=>f.value=['扩容弹匣','高速弹','毒弹'][i]);
   return [document.querySelector('button[type=submit]').getBoundingClientRect().bottom,innerHeight]
 })()`);
 console.log('quick form bottom / viewport',size);
 assert.ok(size[0]<=size[1]);
 await quick.webContents.executeJavaScript("document.querySelector('form').requestSubmit()");
 await sleep(900);
 assert.ok(hud.isVisible());assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/未启用 AI 建议/);assert.equal((await view()).current.draft.cards.length,3);
 hotkeys['Alt+Shift+B']();await sleep(250);assert.ok(!hud.isVisible());
 hotkeys['Alt+Shift+B']();await sleep(250);assert.ok(hud.isVisible());
 relay.stdout.write('utc broadcast_drain {}\n');await sleep(250);assert.ok(!hud.isVisible());
 relay.stdout.write('utc broadcast_wait_id {}\n');await sleep(300);await waiting();
 assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/等待比赛编号/);
 relay.stdout.write('utc broadcast_subscribing '+JSON.stringify({id,connection:99})+'\n');
 snap();await sleep(850);await waiting();
 snap({connection:99});await sleep(850);assert.ok(hud.isVisible());
 console.log('PASS background, foreground, switching windows, stale data, draft gating and settlement');
 }else{
   send([0,0,1920,1080]);
   relay.stdout.write('utc broadcast_subscribing '+JSON.stringify({id,connection:99})+'\n');
 }
 const cmd=(name,value)=>desktop.webContents.executeJavaScript('window.planner.send('+JSON.stringify(name)+','+JSON.stringify(value)+')');
 const reason='先扩个弹匣，追着打就不用老换弹了。';
 let requests=0;
 const names=['巨型弹匣','高速弹','武器防护'];
 const plans=[];
 globalThis.fetch=async(_,opts)=>{
   const {tools,messages}=JSON.parse(opts.body);
   if(bench)await sleep(30);
   const input=JSON.parse(messages[1].content),name=!bench&&requests===1?'search_item_knowledge':tools[0].function.name;
   assert.ok(tools.some(t=>t.function.name===name));
   if(name==='validate_plan'){
     plans.push(input);
     if(!bench&&plans.length===2){
       const interim=await hud.webContents.executeJavaScript(`[document.querySelector('header b').textContent,
         document.querySelector('#notice').textContent,document.querySelectorAll('article').length,document.querySelector('strong').textContent]`);
       assert.match(interim[0],/上次建议/);assert.match(interim[1],/AI 正在/);assert.equal(interim[2],3);assert.ok(interim[3].includes('1 · '))
     }
   }
   const chosen=input.replacement?[names[0],names[1],'元灵防护']:names;
   const args=name==='search_item_knowledge'?{query:names[0],scope:'item',topK:1}:name==='validate_plan'?{comparisons:input.replacement?[[1,0,0],[0,0,0]]:[[3,2,1],[1,-1,2]],itemKeys:chosen.map(n=>input.items.find(r=>r[1]===n)[0]),skillSlot:input.skillSlots[0],reason}:input;
   if(!bench&&requests===2){
     const hit=JSON.parse(messages.at(-1).content).data.hits[0];
     assert.equal(hit.name,names[0]);args.citations=[hit.evidenceId]
   }
   return {ok:true,json:async()=>({usage:{total_tokens:2000},choices:[{message:{tool_calls:[{id:'mock'+(++requests),type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]})}
 };
 const players=structuredClone(raw.players);
 players[6].items=[];players[6].upgrades[0]=458752;
 snap({players,connection:99});await sleep(800);
 const rules=(await cmd('strategy')).rules;
 rules.general='优先利用已有组件';rules.heroes[players[6].hero]='优先团队控制';
 assert.ok(await cmd('saveStrategy',rules));
 await cmd('key',{key:'test-offline-only',remember:false});
 await cmd('settings',{agentConsent:true,auto:false});await sleep(200);
 assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/直播自动建议/);
 const changed=()=>{
   snap({connection:99,players});
   relay.stdout.write('utc broadcast_self_update '+JSON.stringify({id,connection:99,tick:raw.tick-1})+'\n')
 };
 // In normal play, the subscription arrives before a valid first snapshot.
 if(process.argv.includes('--prewarm')){
   snap({connection:99,players,paused:true});
   await cmd('settings',{auto:true});
   relay.stdout.write('utc broadcast_subscribing '+JSON.stringify({id,connection:99})+'\n');
   await Promise.race([warmed.promise,sleep(12000).then(()=>{throw Error('worker did not warm')})]);
   assert.equal(requests,0);
   snap({connection:99,players});
 }
 const enabledAt=Date.now();
 await cmd('settings',{auto:true});
 if(coldFallback){
   assert.ok(bench);
   for(let i=0;i<65&&!(await view()).decisions.build;i++)await sleep(100);
   const state=await view(),trace=await cmd('trace');
   assert.ok(state.decisions.build&&state.decisions.skill&&hud.isVisible(),JSON.stringify(state.agent));
   assert.ok(trace.find(e=>e.event==='run.started').fallback);
   assert.equal(requests,2);
   assert.equal(state.agent.engine,'legacy');
   assert.equal(trace.filter(e=>e.event==='decision.published').length,1);
   console.log('PASS cold fallback published once with equipment and skill');
   app.quit();return
 }
 if(bench){
   const rows=[];
   for(let i=0;i<=12;i++){
     const at=i?Date.now():enabledAt;
     if(i){players[6].items=i%2?[1342610602]:[];changed()}
     const until=Date.now()+4200;
     let receipt,trace;
     do{
       await sleep(100);
       if(requests!==(previous?2:1)*(i+1))continue;
       trace=await cmd('trace');
       receipt=trace.find(r=>r.event==='overlay.frame'&&r.tick===raw.tick-1);
     }while(!receipt&&Date.now()<until);
     assert.ok(receipt,'missing HUD receipt '+i+' / '+JSON.stringify((await view()).agent));
     const events=trace.filter(r=>r.runId===receipt.runId);
     const first=events.find(r=>r.event==='run.started');
     assert.equal(first.engine,previous?'legacy':'graph');
     if(!previous){
       assert.equal(first.workerReused,i>0);
       assert.deepEqual(events.find(r=>r.event==='graph.completed')?.nodes,['model','validate','submit']);
       assert.equal(events.filter(r=>r.event==='plan.submitted').length,1)
     }
     assert.equal(events.filter(r=>r.event==='decision.published').length,1);
     assert.equal(events.filter(r=>r.event==='model.requested').length,previous?2:1);
     rows.push({firstRequestMs:events.find(r=>r.event==='model.requested'&&r.round===1).at-at,
       publishedMs:events.find(r=>r.event==='decision.published').at-at,hudMs:receipt.at-at});
   }
   const samples=rows.slice(1),sorted=samples.map(s=>s.hudMs).sort((a,b)=>a-b);
   const profile=previous?'previous':'graph';
   const summary={profile,modelDelayPerCallMs:30,requests,cold:rows[0],p50:sorted[5],p95:sorted[11],samples};
   fs.writeFileSync('.work/desktop-'+profile+'.json',JSON.stringify(summary,null,2)+'\n');
   console.log('PASS automatic desktop latency',JSON.stringify(summary));
   if(!previous){
     const waitFor=async check=>{
       const until=Date.now()+6500;
       do{
         const state=await view();
         if(check(state))return state;
         if(Date.now()>until)throw Error('unexpected agent state '+JSON.stringify(state.agent));
         await sleep(80)
       }while(true)
     };
     const reply=globalThis.fetch;
     let failed=0;
     globalThis.fetch=async(...args)=>{
       if(!failed){failed=Date.now();throw Error('offline')}
       return reply(...args)
     };
     players[6].items=[1342610602];changed();
     await waitFor(s=>s.agent.code==='NETWORK');
     changed(); // same build, higher tick
     const retried=await waitFor(s=>s.decisions.build);
     assert.ok(Date.now()-failed>=3000);
     assert.equal(retried.agent.engine,'graph');
     assert.equal(retried.ledger.pending,1);
     assert.equal(requests,14);
     console.log('PASS a newer tick recovers a temporary failure once, retaining its unsettled reservation');

     // Simulate a provider ignoring cancellation and completing after the next build.
     let release,signal;
     globalThis.fetch=async(...args)=>{
       if(!signal){
         signal=args[1].signal;
         await new Promise(resolve=>{release=resolve})
       }
       return reply(...args)
     };
     players[6].items=[];changed();
     const delayed=await waitFor(s=>signal&&s.agent.busy);
     players[6].items=[1342610602];changed();
     const next=await waitFor(s=>s.decisions.build&&s.agent.runId!==delayed.agent.runId);
     assert.ok(signal.aborted);
     release();await sleep(350);
     assert.equal((await view()).decisions.build.runId,next.agent.runId);
     const late=(await cmd('trace')).filter(e=>e.runId===delayed.agent.runId);
     assert.ok(late.some(e=>e.event==='run.ended'&&e.code==='STALE_STATE'));
     assert.ok(!late.some(e=>['decision.published','overlay.frame'].includes(e.event)));
     console.log('PASS a delayed response cannot overwrite a newer build');
     globalThis.fetch=reply;
     await cmd('settings',{autoEngine:'legacy'});
     const fallback=await waitFor(s=>s.decisions.build&&s.agent.engine==='legacy');
     assert.equal(fallback.settings.engine,'graph');
     await cmd('settings',{auto:false});await sleep(150);
     assert.equal(await hud.webContents.executeJavaScript("document.querySelectorAll('article').length"),0);
     console.log('PASS live rollback leaves manual graph enabled, disabling auto removes cached cards')
   }
   app.quit();return
 }
 const published=async count=>{
   for(let i=0;i<35;i++){
     await sleep(150);
     const v=await view();
     if(v.ledger.calls===count&&v.decisions.build&&v.decisions.skill){await sleep(200);return}
   }
   throw Error(JSON.stringify((await view()).agent))
 };
 await published(1);
 const check=await hud.webContents.executeJavaScript(`(()=>{
   const nodes=['#cards','footer','#reason'].map(q=>document.querySelector(q));
   return {labels:[...document.querySelectorAll('article label')].map(e=>e.textContent),
     ranks:[...document.querySelectorAll('article output')].map(e=>e.textContent),
     reason:nodes[2].textContent,skill:nodes[1].textContent,
     ordered:nodes.every((e,i)=>!i||e.offsetTop>=nodes[i-1].offsetTop+nodes[i-1].offsetHeight-1),
     fits:nodes[2].scrollHeight<=nodes[2].clientHeight+1}
 })()`);
 assert.deepEqual(check.labels,names);assert.deepEqual(check.ranks,['62%','22%','16%']);
 assert.match(check.skill,/1 · /);assert.equal(check.reason,reason);assert.ok(check.ordered&&check.fits);
 assert.ok(await hud.webContents.executeJavaScript("document.querySelector('main').getBoundingClientRect().bottom <= innerHeight+1"));
 assert.match(await hud.webContents.executeJavaScript("document.querySelector('#notice').textContent"),/经济|我方|持平/);
 fs.writeFileSync('.work/coach-hud.png',(await hud.webContents.capturePage()).toPNG());
 players[1].kills++;snap({connection:99,players});await sleep(850);
 assert.equal(requests,1);assert.ok((await view()).decisions.skill);
 players[6].items=[1342610602];snap({connection:99,players});await published(3);
 const trace=await cmd('trace',null);
 assert.equal(trace.filter(e=>e.event==='graph.completed').length,2);
 const starts=trace.filter(e=>e.event==='run.started');
 assert.deepEqual(starts.map(e=>e.engine),['graph','graph']);
 assert.deepEqual(starts.map(e=>e.workerReused),[true,false]);
 assert.ok(trace.find(e=>e.event==='knowledge.delivered').items>0);
 assert.deepEqual(trace.find(e=>e.event==='knowledge.returned').keys,['k1']);
 assert.ok(trace.find(e=>e.event==='live.evidence').hits.some(h=>h.evidenceId==='k1'&&h.name===names[0]));
 await desktop.webContents.executeJavaScript(`document.querySelector('nav [data-val="4"]').click()`);
 await sleep(450);
 const summary=await desktop.webContents.executeJavaScript("document.querySelector('#timeline')?.innerText");
 assert.match(summary,/已发送给 AI/);assert.match(summary,/回传 1 条 · 校验通过的方案引用 1 条/);
 assert.match(summary,/k1 巨型弹匣/);
 assert.match(summary,/推荐度对比.*巨型弹匣 62%/);
 console.log('PASS worker retrieval delivered to mock gateway and cited by validated plan');
 assert.equal(requests,3);
 assert.equal(plans.length,2);
 assert.equal(plans[0].battle.roster.length,12);
 assert.ok(plans[0].trends.popular.length>0);
 assert.equal(plans[0].strategy.hero,'优先团队控制');
 assert.equal(plans[0].strategy.general,'优先利用已有组件');
 assert.deepEqual(plans[1].battle.previous.items,names);
 if(process.argv.includes('--feedback')){
   const click=async (index,vote,visible=true)=>{
     const selector='article:nth-of-type('+index+') button[data-vote="'+vote+'"]';
     const point=await hud.webContents.executeJavaScript(`(()=>{
       const b=document.querySelector('${selector}'),r=b.getBoundingClientRect();
       return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),width:innerWidth,height:innerHeight,disabled:b.disabled}
     })()`);
     assert.ok(!point.disabled);
     send({type:'cursor',visible,...point,at:Date.now()});await sleep(28);
     await hud.webContents.executeJavaScript(`document.querySelector('${selector}').click()`);
     send({type:'cursor',visible:false});await sleep(80)
   };
   assert.equal(await hud.webContents.executeJavaScript("document.querySelectorAll('article button').length"),6);
   await click(1,1,false);
   assert.equal((await view()).learning.votes,0);
   await click(1,1);
   assert.equal((await view()).learning.votes,1);
   assert.equal(requests,3);
   assert.equal(await hud.webContents.executeJavaScript('document.querySelectorAll(\'article button[aria-pressed="true"]\').length'),1);
   await click(3,-1);
   assert.doesNotMatch(await hud.webContents.executeJavaScript('document.body.innerText'),/武器防护/);
   await published(4);
   const state=await view(),plan=plans.at(-1);
   assert.equal(state.learning.votes,2);
   assert.deepEqual(state.decisions.build.routes.map(r=>r.steps[0]),[2356412290,3077079169,112198670]);
   assert.equal(plan.replacement.add,1);
   assert.equal(plan.preferences,null);
   assert.ok(!plan.items.some(r=>r[1]==='武器防护'));
   assert.deepEqual(state.decisions.build.weights,[37,32,31]);
   assert.ok((await cmd('trace')).some(e=>e.event==='plan.adapted'&&e.retained===2&&e.additions===1));
   assert.ok(!hud.isFocused());
   relay.stdout.write('utc broadcast_drain '+JSON.stringify({id})+'\n');
   relay.stdout.write('utc saved '+JSON.stringify({matchId:id})+'\n');
   await sleep(200);
   assert.equal((await view()).learning.pending,0);
   assert.equal((await view()).learning.matches,1);
   console.log('PASS visible cursor only, six buttons, no focus, one replacement, new weights, persisted votes and settled match');
   app.quit();return
 }
 const retained=async pattern=>{
   const state=await hud.webContents.executeJavaScript(`({
     heading:document.querySelector('header b').textContent,
     notice:document.querySelector('#notice').textContent,
     skill:document.querySelector('footer').textContent,
     names:[...document.querySelectorAll('article label')].map(e=>e.textContent),
     rank:[...document.querySelectorAll('article output')].map(e=>e.textContent)
   })`);
   assert.match(state.heading,/上次建议/);
   assert.match(state.notice,pattern);
   assert.deepEqual(state.names,check.labels);assert.deepEqual(state.rank,check.ranks);assert.equal(state.skill,check.skill);
   assert.deepEqual((await view()).decisions,{})
 };
 snap({connection:99,players,gameSec:null});await sleep(920);
 await retained(/同步比赛时钟/);
 fs.writeFileSync('.work/coach-notice.png',(await hud.webContents.capturePage()).toPNG());
 await cmd('settings',{calls:1});
 snap({connection:99,players});await sleep(3300);await retained(/预算不足/);
 assert.equal(requests,3);
 snap({connection:99,players,selfSlot:1});await sleep(900);
 assert.equal(await hud.webContents.executeJavaScript("document.querySelectorAll('article').length"),0);
 console.log('PASS retained cards and skill during clock loss and budget exhaustion, reset on identity change');
 console.log('PASS automatic top three, skill, final sentence, teammate stability and self refresh');
 app.quit()
}catch(e){console.error(e);app.exit(1)}
}
run().catch(e=>{console.error(e);app.exit(2)})
