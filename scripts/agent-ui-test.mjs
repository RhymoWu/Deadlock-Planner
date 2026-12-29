import {_electron as electron} from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {executable} from './release-path.mjs';
const dist=process.argv.includes('--pack');
fs.mkdirSync('.work',{recursive:true});
const dir=fs.mkdtempSync(path.resolve('.work/agent-ui-'));
fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({schema:1,settings:{profile:1,provider:'deepseek',agentConsent:false,auto:false,publicSync:false,calls:24,tokens:96000},profiles:{},ledgers:{}}));
const app=await electron.launch({executablePath:dist?path.resolve(executable):undefined,
  args:[...dist?[]:['.'],'--studio','--disable-gpu','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-features=CalculateNativeWinOcclusion','--user-data-dir='+dir],timeout:14000});
app.process().stderr.on('data',d=>console.log(String(d).slice(0,500)));
try{
  await app.firstWindow();
  await new Promise(r=>setTimeout(r,900));
  const page=app.windows().find(w=>w.url().endsWith('/index.html'));
  assert.ok(page);
  assert.match(await page.title(),/^Deadlock Planner /);
  assert.equal(await page.locator('.brand strong').textContent(),'PLANNER');
  await app.evaluate(({dialog},dir)=>{
    dialog.showSaveDialog=async(_,opt)=>({canceled:false,filePath:dir+'/'+opt.defaultPath})
  },dir);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  const cmd=(name,v)=>page.evaluate(([n,v])=>window.planner.send(n,v),[name,v]);
  const waitState=async (predicate,timeout=8000)=>{
    const until=Date.now()+timeout;
    do{
      const state=(await cmd('init')).state;
      if(predicate(state))return state;
      if(Date.now()>=until)throw Error('Timed out waiting for desktop state '+JSON.stringify(state.agent));
      await new Promise(resolve=>setTimeout(resolve,80))
    }while(true)
  };
  const tab=k=>page.locator('nav [data-val="'+k+'"]').click();
  await page.waitForSelector('#question');
  assert.ok((await cmd('init')).state,'renderer should pass the installed path check');
  await page.waitForSelector('.statsRow');
  assert.equal(await page.locator('.investments progress').count(),3);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body,'::after').opacity),'0.05');
  const budget=(await cmd('init')).state.settings;
  assert.equal(budget.calls,480);assert.equal(budget.tokens,1920000);
  assert.equal(budget.engine,'graph');
  assert.equal(budget.autoEngine,'graph');
  await page.screenshot({timeout:20000,path:'.work/agent-home.png',scale:'css',fullPage:true});
  await tab(1);
  await page.click('[data-act="previewReplay"]');
  await page.waitForSelector('dialog[open] [data-act="exportReplay"]');
  assert.match(await page.locator('dialog').innerText(),/580 帧/);
  await page.click('[data-act="exportReplay"]');
  await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('已保存到本机'));
  const replay=JSON.parse(fs.readFileSync(path.join(dir,'deadlock-replay.json')));
  assert.equal(replay.frames.length,580);
  assert.doesNotMatch(JSON.stringify(replay),/123456789|steamId|accountId|"tick"|"at"|"strategy"/);
  for(const k of [1,2,3,4,5,0])await tab(k);
  await tab(5);
  await page.mouse.move(20,106);
  await page.screenshot({timeout:20000,path:'.work/planner-settings.png',fullPage:true,scale:'css'});
  await page.check('[data-setting="memory"]');
  await waitState(s=>s.settings.localLearning&&s.settings.memory);
  await page.uncheck('[data-setting="localLearning"]');
  await waitState(s=>!s.settings.localLearning&&!s.settings.memory);
  await page.selectOption('[data-setting="autoEngine"]','legacy');
  assert.equal((await waitState(s=>s.settings.autoEngine==='legacy')).settings.engine,'graph');
  await page.selectOption('[data-setting="autoEngine"]','graph');
  await waitState(s=>s.settings.autoEngine==='graph');
  assert.equal(await page.locator('.usageGrid progress').count(),4);
  assert.equal(await page.locator('[data-setting="tokens"]').inputValue(),'1920000');
  const desktop=await app.browserWindow(page);
  const bounds=await desktop.evaluate(w=>w.getBounds());
  await desktop.evaluate(w=>{if(w.isMaximized())w.unmaximize();w.setSize(1030,730)});
  // Keep the responsive layout check deterministic on scaled Windows monitors.
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:1030,height:730,deviceScaleFactor:1,mobile:false});
  await page.waitForFunction(()=>innerWidth===1030);
  for(const k of [5,6,0,1,2,3,4]){
    await tab(k);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow '+k)
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await cdp.detach();
  await desktop.evaluate((w,b)=>w.setBounds(b),bounds);
  await tab(3);
  await page.click('#list [data-val="13"]');
  await page.waitForSelector('#trendHost[data-hero="13"] .trendPlot g');
  assert.equal(await page.locator('.trendPlot g').count(),28);
  assert.ok(await page.locator('.trendTable tbody tr').count()>100);
  const cleanShot=await page.addStyleTag({content:'header{position:static} .trends{padding:16px 24px 16px 12px}'});
  await page.locator('.trends').screenshot({timeout:20000,path:'.work/trend-haze.png',scale:'css'});
  await page.selectOption('#trendSort','time');
  const sorted=await page.locator('.trendTable td:nth-child(2)').allTextContents();
  const secs=sorted.map(t=>t.split(':').reduce((n,d)=>n*60+Number(d),0));
  assert.ok(secs.length>1&&secs.every((t,i)=>!i||t>=secs[i-1]));
  await page.click('[data-act="trendMode"][data-val="against"]');
  await page.waitForSelector('.counters details');
  assert.ok(await page.locator('.counters details').count()>=1);
  await page.selectOption('#trendType','vitality');
  await page.locator('.trends').screenshot({timeout:20000,path:'.work/trend-counter.png',scale:'css'});
  await cleanShot.evaluate(el=>el.remove());
  await page.locator('.trendPlot g').first().focus();
  await page.keyboard.press('Enter');await page.waitForSelector('dialog[open]');await page.keyboard.press('Escape');
  await page.locator('.trendPlot g').last().click();await page.waitForSelector('dialog[open]');await page.keyboard.press('Escape');
  await tab(6);
  await page.fill('#rule-general','优先沿用已有组件');
  await page.fill('#rule-personal','兼顾团战保护');
  await page.selectOption('#ruleHero','1');
  await page.selectOption('#rulePosition','secondary');
  await page.fill('#rule-hero','结合点燃效果提高持续伤害');
  await page.selectOption('#ruleHero','20');
  assert.equal(await page.inputValue('#rulePosition'),'auto');
  assert.equal(await page.inputValue('#rule-hero'),'');
  await page.fill('#rule-hero','优先保护队友');
  await page.selectOption('#ruleHero','1');
  assert.equal(await page.inputValue('#rulePosition'),'secondary');
  assert.equal(await page.inputValue('#rule-hero'),'结合点燃效果提高持续伤害');
  await page.click('[data-act="saveRules"]');
  await page.waitForFunction(()=>document.querySelector('#saveStatus')?.textContent==='已与本机同步');
  assert.equal((await cmd('strategy')).rules.heroes[20],'优先保护队友');
  await page.mouse.move(20,110);
  await page.screenshot({timeout:20000,path:'.work/coach-strategy.png',fullPage:true,scale:'css'});
  await page.fill('#rule-general','不保存这段');
  await page.click('[data-act="discardRules"]');
  assert.equal(await page.inputValue('#rule-general'),'优先沿用已有组件');
  await page.reload();await page.waitForSelector('#question');await tab(6);
  assert.equal(await page.inputValue('#rule-personal'),'兼顾团战保护');
  await tab(0);
  assert.equal((await cmd('init')).state.settings.agentConsent,false);
  await cmd('source','demo');
  await cmd('ask',{task:'recommend',question:'想提高生存能力'});
  assert.deepEqual((await cmd('init')).state.decisions,{});
  // Override the main-process gateway transport before installing the dummy credential.
  await app.evaluate(()=>{
    globalThis.fetch=async(url,opts)=>{
      const {messages}=JSON.parse(opts.body);
      const prev=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content).data);
      const i=prev.length;
      const [name,args]=i===0?['search_item_knowledge',{scope:'item',query:'武器防护',topK:1}]:
        i===1?['request_clarification',{field:'主动装备',question:'能否使用主动装备？',choices:['不用','能用'],allowUnknown:false}]:
        i===2?['validate_plan',{draftDecision:{kind:'build',routes:[{steps:[805079544],evidenceIds:[prev[0].hits[0].evidenceId]}],
          objective:'抵挡爆发',reason:'防范岚梦，受击时触发屏障',limitations:['余额未知'],replanOn:['inventory_changed']}}]:
          ['submit_recommendation',{validationRef:prev[2].validationRef,digest:prev[2].digest}];
      return {ok:true,json:async()=>({usage:{total_tokens:2300},choices:[{message:{tool_calls:[{id:'c'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]})}
    }
  });
  await cmd('key',{key:'offline-test-fixture',remember:false});
  assert.equal((await cmd('init')).state.settings.agentConsent,false);
  await cmd('settings',{agentConsent:true,auto:true});
  assert.ok(await cmd('key',{key:'offline-initial',remember:true}));
  assert.ok(await cmd('key',{key:'offline-replacement',remember:true}));
  let state=(await cmd('init')).state;
  assert.ok(state.settings.agentConsent&&state.settings.auto&&state.remember);
  assert.ok(await cmd('key',{key:'offline-session-key',remember:false}));
  state=(await cmd('init')).state;
  assert.ok(state.settings.agentConsent&&state.settings.auto&&!state.remember);
  assert.ok(!fs.existsSync(path.join(dir,'key.bin')));
  await cmd('overlay');
  // Wait for the credential change to render before focusing the input.
  await page.waitForSelector('[data-act="ask"]',{timeout:10000});
  await page.fill('#question','想提高生存能力');
  await page.click('[data-act="ask"]');
  await page.waitForSelector('#pendingAnswer',{timeout:10000});
  const pause=(await cmd('init')).state.agent;
  assert.equal(pause.engine,'graph');
  assert.equal(pause.code,'waiting_user');
  const answer={runId:pause.runId,questionId:pause.clarification.questionId,index:0};
  assert.equal(await cmd('clarify',{...answer,questionId:'old'}),false);
  await page.locator('#pendingAnswer').scrollIntoViewIfNeeded();
  await page.screenshot({timeout:20000,path:'.work/agent-clarify.png',fullPage:true});
  await page.locator('#pendingAnswer button').first().click();
  assert.equal(await cmd('clarify',answer),false);
  try{await page.waitForSelector('.card.best',{timeout:8000})}catch(e){
    console.log((await cmd('init')).state.agent,(await cmd('trace')).slice(0,5));throw e
  }
  await page.screenshot({timeout:20000,path:'.work/agent-decision.png'});
  const overlay=app.windows().find(w=>w.url().endsWith('/overlay.html'));
  await overlay.waitForSelector('article output');
  assert.equal(await overlay.locator('output').textContent(),'100%');
  await tab(4);await page.waitForSelector('#timeline details');
  const rows=await cmd('trace');
  assert.equal(rows.filter(r=>r.event==='model.completed').length,4);
  assert.equal(rows.filter(r=>r.event==='tool.started'&&r.tool==='search_item_knowledge').length,1);
  assert.equal(rows.filter(r=>r.event==='decision.published'&&r.runId===pause.runId).length,1);
  assert.equal(rows.filter(r=>r.event==='clarification.resumed').length,1);
  assert.equal((await cmd('init')).state.noActive,true);
  assert.ok(rows.some(r=>r.event==='overlay.frame'));
  assert.ok(await cmd('export'));
  const metrics=fs.readFileSync(path.join(dir,'Planner-metrics.json'),'utf8');
  assert.doesNotMatch(metrics,/提高生存|主动装备|武器防护|offline-session-key|123456789|questionId|runId|validationRef/);
  assert.equal(JSON.parse(metrics).events.filter(e=>e.event==='decision.published').length,1);
  await tab(5);
  await cmd('ask',{task:'recommend',question:'暂停后回退'});
  const {agent:paused}=await waitState(s=>s.agent.engine==='graph'&&s.agent.clarification?.questionId);
  await page.selectOption('[data-setting="engine"]','legacy');
  await waitState(s=>s.settings.engine==='legacy');
  assert.equal(await cmd('clarify',{runId:paused.runId,questionId:paused.clarification.questionId,index:0}),false);
  assert.equal((await cmd('init')).state.settings.auto,true);
  await cmd('ask',{task:'recommend',question:'切换流程'});
  const {agent:old}=await waitState(s=>s.agent.code==='waiting_user'&&s.agent.clarification?.questionId);
  assert.equal(old.engine,'legacy');
  assert.ok(await cmd('clarify',{runId:old.runId,questionId:old.clarification.questionId,index:-1}));
  assert.equal((await cmd('init')).state.agent.clarification,undefined);
  await page.selectOption('[data-setting="engine"]','graph');
  await waitState(s=>s.settings.engine==='graph');
  console.log('PASS replay preview, graph resume, redacted metrics and engine switch');
  await cmd('ask',{task:'recommend',question:'等待回答超时'});
  const {agent:pending}=await waitState(s=>s.agent.engine==='graph'&&s.agent.clarification?.questionId);
  const late={runId:pending.runId,questionId:pending.clarification.questionId,index:1};
  const timedOut=await waitState(s=>s.agent.runId===late.runId&&s.agent.code==='TIMEOUT',24000);
  assert.equal(timedOut.agent.clarification,null);
  assert.deepEqual(timedOut.decisions,{});
  assert.equal(await cmd('clarify',late),false);
  assert.equal((await cmd('trace')).filter(r=>r.event==='decision.published').length,1);
  console.log('PASS expired question rejects a late answer and never publishes');
  await cmd('settings',{provider:'openai'});
  state=(await cmd('init')).state;
  assert.ok(!state.hasKey&&!state.settings.agentConsent&&!state.settings.auto);
  await cmd('settings',{agentConsent:false});
  assert.deepEqual((await cmd('init')).state.decisions,{});
  assert.deepEqual(errors,[]);
  console.log('Desktop, worker, tool calls, overlay receipt and consent revocation passed.')
}finally{await app.close()}

const restarted=await electron.launch({executablePath:dist?path.resolve(executable):undefined,
  args:[...dist?[]:['.'],'--studio','--disable-gpu','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-features=CalculateNativeWinOcclusion','--user-data-dir='+dir],timeout:14000});
try{
  await restarted.firstWindow();await new Promise(r=>setTimeout(r,950));
  const page=restarted.windows().find(w=>w.url().endsWith('/index.html'));
  await page.waitForSelector('#question');
  const stored=await page.evaluate(()=>window.planner.send('strategy'));
  assert.equal(stored.rules.roles[1],'secondary');
  assert.equal(stored.rules.general,'优先沿用已有组件');
  assert.equal(stored.rules.heroes[1],'结合点燃效果提高持续伤害');
  assert.equal(stored.rules.heroes[20],'优先保护队友');
  console.log('PASS policy restart and credential replacement')
}finally{await restarted.close()}
