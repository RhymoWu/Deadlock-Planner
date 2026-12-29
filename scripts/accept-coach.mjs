import {historyFolder} from '../app/agent/profile-path.mjs';
// Offline acceptance of the packaged automatic coach. Run with Electron from v2.
// Only historical model messages are replayed. No new answer is supplied for a repair.
import '../offline.mjs';
import { app, BrowserWindow, utilityProcess } from 'electron';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { loadBuilds } from './live-builds.mjs';
import { rebuildHistory } from './rebuild-history.mjs';
import { prepareRecord } from './replay-auto-history.mjs';
import { runOne } from './bench-coach-optimizations.mjs';
import { inspectRequest, newSession, question } from './deepseek-pairs.mjs';
import { quality } from './live-quality.mjs';

const work = fileURLToPath(new URL('../.work/', import.meta.url));
mkdirSync(work, {recursive:true});
const profile = mkdtempSync(join(work,'accept-coach-'));
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
process.env.PLANNER_MATCH_DIR = join(process.env.APPDATA,historyFolder,'matches');
const deny = () => { throw Error('OFFLINE_ONLY'); };
globalThis.fetch = deny;
const widths = [220,306,337];
const check = (ok,code) => { if (!ok) throw Error(code); };
const counts = values => Object.fromEntries([...Map.groupBy(values,x=>x)].map(([k,v])=>[k,v.length]));
const clock = sec => Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
let current = -1;

async function openHUD(dir,width,fonts) {
  const win = new BrowserWindow({width,height:Math.round(width*245/306),show:false,frame:false,
    transparent:true,webPreferences:{preload:join(dir,'preload.cjs'),backgroundThrottling:false,
      contextIsolation:true,sandbox:true}});
  const page=win.webContents;
  page.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(_,reply)=>reply({cancel:true}));
  await win.loadFile(join(dir,'overlay.html'));
  page.send('overlay',{fonts});
  return {win,page,width};
}

// Acknowledge a fresh DOM update even for identical consecutive suggestions.
function readHUD() {
  const nodes=s=>[...document.querySelectorAll(s)];
  const clipped=nodes('label,output,#notice,#reason,header b,time,footer strong').filter(n=>
    n.scrollWidth>n.clientWidth+1||n.scrollHeight>n.clientHeight+1);
  const box=s=>document.querySelector(s).getBoundingClientRect();
  const main=document.querySelector('main');
  return {width:innerWidth,visible:!main.hidden,clipped:clipped.map(n=>n.id||n.localName),
    fits:box('main').bottom<=innerHeight+.5 && box('main').right<=innerWidth+.5 &&
      nodes('article').every(n=>n.getBoundingClientRect().bottom<=box('footer').top+.5),
    labels:nodes('label').map(n=>n.textContent), weights:nodes('output').map(n=>n.textContent),
    skill:document.querySelector('strong').textContent, reason:document.querySelector('#reason').textContent,
    time:document.querySelector('time').textContent, notice:document.querySelector('#notice').textContent,
    compat:document.querySelector('header b').textContent.includes('兼容'),
    previous:document.querySelector('header b').textContent.includes('上次建议'),
    icons:nodes('figure canvas').length,
    font:[...document.fonts].some(f=>f.family==='CitadelCN'&&f.status==='loaded')};
}
async function render({page,width},data) {
  await page.executeJavaScript("document.querySelector('main').hidden=true");
  page.send('overlay',data);
  const hud=await page.executeJavaScript(
    '(async()=>{for(let i=0;i<150 && document.querySelector("main").hidden;i++)'+
    'await new Promise(r=>setTimeout(r,10));return ('+readHUD.toString()+')()})()');
  const number=n=>Math.abs(n).toLocaleString('en-US');
  const diff=data.teamDiff;
  const expected=data.notice||'个人经济 '+number(data.net)+'  ·  '+
    (diff===0?'双方持平':(diff>0?'我方领先 ':'我方落后 ')+number(diff));
  check(hud.visible&&Math.abs(hud.width-width)<=2,'VIEWPORT');
  check(hud.reason===data.reason&&hud.time===clock(data.gameSec)&&hud.skill===data.skill,'HUD_TEXT');
  check(hud.notice===expected&&hud.compat===!!data.referenceVersion&&hud.previous===!!data.previous,'HUD_STATUS');
  check(same(hud.labels,data.cards.map(c=>c.name))&&same(hud.weights,data.cards.map(c=>c.label))&&
    hud.icons===data.cards.filter(c=>c.icon).length,'HUD_CARDS');
  return {width,fit:hud.fits&&!hud.clipped.length,clipped:hud.clipped,font:hud.font};
}

async function desktop(build,agent,audit,huds,assets,sample,result,last) {
  const {lib}=build.pack;
  const {session,ctx}=newSession(build,sample);
  // Restore the exact 1.x model input. Only the display history of contiguous
  // successful replays is new. Never use future tips or skip a missing answer.
  if(last && session.lastPlan && last.sec===session.lastPlan.sec &&
    last.epoch===session.epoch && last.slot===session.slot && last.hero===session.me.hero &&
    last.knowledgeId===ctx.knowledgeId && last.version===ctx.clientVersion &&
    last.items[0]===session.lastPlan.items[0])session.lastPlan.tips=last.tips;
  agent.session=session;
  check(await agent.warmAuto(),'WORKER');
  let n=0;
  globalThis.fetch=async(url,opts)=>{
    const body=inspectRequest(url,opts);
    const offered=body.tools.map(t=>t.function.name);
    check(!offered.includes('submit_recommendation'),'REMOTE_SUBMIT');
    const message=structuredClone(result.replayed[n]);
    check(message?.tool_calls.every(c=>offered.includes(c.function.name)),'HISTORY_ROUND');
    const round=sample.record.rounds[n++];
    return {ok:true,json:async()=>({usage:{total_tokens:round.completed.used},choices:[{message}]})};
  };
  try {
    await new Promise(resolve=>{
      agent.push=()=>{if(!agent.active)resolve()};
      if(!agent.start('recommend',question,'auto'))resolve();
    });
  } finally { globalThis.fetch=deny; }
  const {code,engine,runId}=agent.state;
  const events=audit.rows().filter(e=>e.runId===runId);
  const started=events.find(e=>e.event==='run.started');
  const graph=events.find(e=>e.event==='graph.completed');
  check(code==='published'&&engine==='graph'&&!started?.fallback&&started?.inputDigest===ctx.inputDigest,'CONTROLLER');
  check(graph?.status==='validated'&&graph.nodes.at(-1)==='submit'&&graph.rounds===n&&
    result.replayed.length===n&&sample.replies.length===n+1,'GRAPH');
  for(const tag of ['plan.validated','plan.submitted','decision.published'])
    check(events.filter(e=>e.event===tag).length===1,'EVENT_COUNT');
  const d=session.decisions.build;
  check(d?.runId===runId&&['routes','weights','skill','reason'].every(k=>same(d[k],sample.record.decision[k])),'REPLAY_CHANGED');
  const {me}=ctx;
  const q=quality({lib,ctx,decision:d});
  const {input}=build.liveFacts(lib,ctx);
  check(d.routes.length===input.count,'CHOICE_COUNT');
  const skills=lib.heroes[me.hero].skills;
  const names=q.itemIds.map(id=>lib.items[id].name);
  const targets=d.routes.filter(r=>lib.items[r.steps[0]].imbue).map(r=>r.imbueTarget);
  const weights=d.weights;
  const data=build.panel(lib,session.decisions,session.current,session.me);
  const skill=d.skill;
  check(q.legal&&targets.every(i=>me.levels[i]>=0),'LEGALITY');
  check(weights.length===names.length&&weights.reduce((a,b)=>a+b,0)===100&&
    weights.every((w,i)=>Number.isInteger(w)&&w>=0&&(!i||w<=weights[i-1])),'WEIGHTS');
  check(d.reason.length<=36&&/^[^。！？!?；;\r\n]+[。！!]?$/.test(d.reason),'SENTENCE');
  const expectedSkill=skill?(skill.slot+1)+' · '+skills[skill.slot].name:'已全部点满';
  check(events.find(e=>e.event==='decision.published').hudTip===d.hudTip,'TIP_AUDIT');
  check(data?.skill===expectedSkill&&data.reason===(d.hudTip??d.reason)&&data.gameSec===ctx.gameSec&&
    same(data.cards.map(c=>c.name),names)&&same(data.cards.map(c=>c.label),weights.map(w=>w+'%')),'PANEL');
  check(data.reason.length<=36&&/^[^。！？!?；;\r\n]+[。！!]?$/.test(data.reason),'HUD_SENTENCE');
  if(d.hudTip)check(d.hudTip.startsWith('用法 · '+names[0]+'，')&&!namedInReason(ctx,lib,d.reason),'UNSAFE_TIP');
  check(ctx.clientVersion===lib.version?!data.referenceVersion:data.referenceVersion===lib.version,'VERSION');
  for(const card of data.cards) {
    try {card.icon=assets.icon(card.id)} catch {card.icon=null}
  }
  data.net=session.me.net;
  data.teamDiff=session.intel.diff;
  check(Number.isFinite(data.net)&&Number.isFinite(data.teamDiff),'ECONOMY');
  const views=await Promise.all(huds.map(win=>render(win,data)));
  // Exercise the packaged last-advice UI independently of the successful replay.
  // This simulated notice is not a real timeout or another historical decision.
  const history=new build.LastAdvice();
  history.show(data,'','local',me);
  const fallback=history.show(null,'AI 响应超时','local',me);
  check(fallback?.previous&&!fallback.runId,'LAST_ADVICE');
  const notices=await Promise.all(huds.map(win=>render(win,fallback)));
  check(!history.show(null,'','local',{...me,items:[...me.items,data.cards[0].id]}),'STALE_ADVICE');
  const opponents=ctx.players.filter(p=>p.team!==me.team);
  const named=opponents.filter(p=>d.reason.includes(lib.heroes[p.hero].name));
  return {names,weights,skill:skill?skills[skill.slot].name:null,
    from:skill?me.levels[skill.slot]:null,to:skill?.targetLevel??null,
    imbue:targets.map(i=>skills[i].name),reason:d.reason,chars:d.reason.length,hudTip:d.hudTip,
    display:data.reason,displayChars:data.reason.length,
    topNamed:d.reason.includes(names[0]),skillNamed:skill?d.reason.includes(skills[skill.slot].name):null,
    enemyNamed:named.length>0,leaderNamed:named.some(p=>p.net===Math.max(...opponents.map(x=>x.net))),
    timingActionCue:q.actionable,icons:data.cards.filter(c=>c.icon).length,views,notices};
}

const namedInReason=(ctx,lib,reason)=>ctx.players.some(p=>lib.heroes[p.hero]?.name&&reason.includes(lib.heroes[p.hero].name));

// Diagnostic only. Keep every other argument and the game state fixed. Never
// merge these changed texts into the historical publication or quality counts.
async function probeWording(build,sample) {
  const reason=sample.record.decision.reason;
  const replacements=[
    ['耀光奇迹强化减速与弹跳','耀光奇迹强化弹跳与减速'],
    ['耀光奇迹强化弹跳与减速','耀光奇迹强化减速与弹跳'],
    ['小睡片刻延长控场','小睡片刻升级延长控场'],
    ['小睡片刻升级延长控场','小睡片刻延长控场'],
  ];
  const change=replacements.find(([from])=>reason.includes(from));
  if(!change)return;
  const replies=structuredClone(sample.replies);
  const call=replies.flatMap(m=>m.tool_calls).findLast(c=>c.function.name==='validate_plan');
  if(!call)return;
  const args=JSON.parse(call.function.arguments);
  if(!args.reason?.includes(change[0]))return;
  args.reason=args.reason.replace(...change);
  call.function.arguments=JSON.stringify(args);
  const result=await runOne(build,{...sample,replies});
  return {change,status:result.status};
}

async function run() {
  await app.whenReady();
  const {optimized:b,beforeQuality:previous}=await loadBuilds({quality:true});
  const {GameAssets}=await import(pathToFileURL(join(b.dir,'game-assets.mjs')).href);
  const {LastAdvice}=await import(pathToFileURL(join(b.dir,'agent/panel.mjs')).href);
  const {liveFacts}=await import(pathToFileURL(join(b.dir,'agent/live.mjs')).href);
  Object.assign(b,{LastAdvice,liveFacts});
  const assets=new GameAssets();
  const huds=await Promise.all(widths.map(width=>openHUD(b.dir,width,assets.fonts())));
  const audit=new b.Audit(':memory:');
  const agent=new b.Controller({audit,key:()=> 'offline-only',seed:b.pack,pack:()=>b.pack,
    fork:(...args)=>utilityProcess.fork(...args),push:()=>{}});
  const rows=[],diagnostics=[];
  try {
    let last;
    for(const [index,sample] of rebuildHistory().reverse().entries()) {
      current=index;
      const {ctx,record,matchNumber}=sample;
      if(rows.at(-1)?.matchNumber!==matchNumber||rows.at(-1)?.status!=='published')last=null;
      sample.id='history-'+index;
      newSession(b,sample);
      const row={index,matchNumber,hero:record.hero,time:clock(ctx.gameSec),version:ctx.clientVersion};
      rows.push(row);
      try {sample.replies=prepareRecord(record)}
      catch(e) {check(e.message==='MISSING_TOOL_PAYLOAD','RECEIPTS');row.status=e.message;continue}
      const old=await runOne(previous,sample), now=await runOne(b,sample,true);
      row.previous=old.status;
      row.status=now.status;
      const probe=await probeWording(b,sample);
      if(probe){
        const prior=await probeWording(previous,sample);
        diagnostics.push({index,previous:old.status,previousModified:prior.status,original:row.status,...probe});
      }
      if(now.status!=='published')continue;
      Object.assign(row,await desktop(b,agent,audit,huds,assets,sample,now,last));
      last=agent.session.lastPlan;
    }
    const ok=rows.filter(r=>r.status==='published'), views=ok.flatMap(r=>r.views);
    const alerts=ok.flatMap(r=>r.notices);
    check(ok.length>0,'EMPTY_REPLAY');
    const consecutive=ok.filter(r=>r.matchNumber===rows[r.index-1]?.matchNumber&&r.names[0]===rows[r.index-1]?.names?.[0]);
    const summary={release:b.sha256,before:previous.sha256,reference:b.pack.lib.version,versions:counts(rows.map(r=>r.version)),
      samples:rows.length,byMatch:counts(rows.map(r=>r.matchNumber)),heroes:counts(rows.map(r=>r.hero)),
      outcomes:counts(rows.map(r=>r.status)),previous:counts(rows.map(r=>r.previous??'excluded')),
      lost:rows.filter(r=>r.previous==='published'&&r.status!=='published').length,
      unchanged:ok.filter(r=>r.previous==='published').length,
      wording:{pairs:diagnostics.length,before:diagnostics.filter(p=>p.previous!==p.previousModified).length,
        after:diagnostics.filter(p=>p.original!==p.status).length},
      localTips:ok.filter(r=>r.hudTip).length,shortDisplay:ok.filter(r=>r.displayChars<=26).length,
      consecutiveSameFirst:consecutive.length,identicalDisplay:consecutive.filter(r=>r.display===rows[r.index-1].display).length,
      identicalRaw:consecutive.filter(r=>r.reason===rows[r.index-1].reason).length,
      byHero:counts(ok.map(r=>r.hero)),bySize:counts(ok.map(r=>r.names.length)),
      routes:ok.flatMap(r=>r.names).length,icons:ok.reduce((a,b)=>a+b.icons,0),imbue:ok.flatMap(r=>r.imbue).length,
      skills:ok.filter(r=>r.skill).length,short:ok.filter(r=>r.chars<=26).length,max:Math.max(...ok.map(r=>r.chars)),
      cues:Object.fromEntries(['topNamed','skillNamed','enemyNamed','leaderNamed','timingActionCue']
        .map(k=>[k,ok.filter(r=>r[k]).length])),
      displays:views.length,withGameFont:views.filter(r=>r.font).length,layoutFailures:views.filter(r=>!r.fit).length,
      simulatedNotices:alerts.length,noticeFailures:alerts.filter(r=>!r.fit).length};
    // Private local inspection only. Never feed the text to the LangSmith exporter.
    writeFileSync(join(work,'accept-quality.json'),JSON.stringify({summary,rows,diagnostics},null,2)+'\n');
    console.log(JSON.stringify(summary));
    if(summary.layoutFailures||summary.noticeFailures)process.exitCode=1;
  } finally {
    agent.active?.finish('CANCELLED');
    agent.autoWorker?.stop();
    huds.forEach(({win})=>win.destroy());
    audit.db.close();
  }
}
run().then(()=>app.quit()).catch(e=>{
  console.error('Offline acceptance failed',current,/^[A-Z_]+$/.test(e.message)?e.message:'UNEXPECTED',
    e.stack?.match(/accept-coach.mjs:\d+:\d+/)?.[0]);
  app.exit(1);
});
