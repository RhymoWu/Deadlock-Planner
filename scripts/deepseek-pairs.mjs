import { createHash } from 'node:crypto';
import { compareQuality } from './live-quality.mjs';

export const question = '按局面推荐下一件装备及加点方向。';
export const model = 'deepseek-v4-flash';
export const endpoint = 'https://api.deepseek.com/chat/completions';
export const limits = { calls: 60, tokens: 600000 };
export const fingerprint = body => createHash('sha256').update(body).digest('hex');
export const sum = xs => xs.reduce((a,b) => a+b,0);
export const pairLabels = optimized => optimized ? ['graph','optimized'] : ['legacy','graph'];
export function benchmarkMode(flags) {
  const optimized = flags.includes('--optimized');
  const modes = flags.filter(flag => flag !== '--optimized');
  const valid = new Set(flags).size === flags.length && modes.length <= 1 &&
    (modes.length === 0 || ['--check','--history','--live'].includes(modes[0]));
  return { valid, optimized, live: valid && modes[0] === '--live', history: valid && modes[0] === '--history' };
}

// Compare the game state and every legal choice independently of prompt text,
// next-upgrade descriptions, and the optional roster compression dictionary.
// The controller's inputDigest is checked separately, before transport.
export function scenarioFingerprint({messages}) {
  const x = JSON.parse(messages[1].content);
  const { battle, items, skills, skillSlots } = x;
  if (!Array.isArray(battle?.roster) || battle.roster.length !== 12 || !Array.isArray(items) ||
      !Array.isArray(skills) || !Array.isArray(skillSlots) || !Number.isFinite(x.gameSec) ||
      x.mode !== 'standard' || x.task !== 'recommend') throw Error('UNEXPECTED_SCENARIO');
  const gear = value => {
    if (typeof value === 'string') return value;
    const name = Number.isInteger(value) && battle.gearByIndex?.[value];
    if (typeof name !== 'string') throw Error('UNEXPECTED_SCENARIO');
    return name;
  };
  const roster = battle.roster.map(p => [p.slot,p.side,p.hero,p.net,p.kda,p.items?.map(gear) ?? null]);
  return fingerprint(JSON.stringify([
    x.question,x.knowledgeId,x.clientVersion,x.gameSec,x.slot,x.heroId,x.noActive,x.bag,x.held,x.count,
    x.position,x.coreReady,x.utilityLimit,x.utilityHeld,x.focus,x.strategy,battle.stage,battle.previous,roster,
    skills.map(row => row.slice(0,3)),skillSlots,
    items.map(([key,name,kind,cost,description,...effects]) => [key,name,kind,cost,...effects]),
  ]));
}
const round = n => Math.round(n*100)/100;
export function distribution(values) {
  const a = values.filter(Number.isFinite).sort((a,b)=>a-b);
  const n = a.length;
  return n ? {n,mean:round(sum(a)/n),p50:round(a[Math.ceil(n/2)-1]),p95:round(a[Math.ceil(.95*n)-1])} : {n};
}

export function inspectRequest(url, opts) {
  if (url !== endpoint || opts.method !== 'POST' || opts.redirect !== 'error') throw Error('UNEXPECTED_ENDPOINT');
  const body = JSON.parse(opts.body);
  if (body.model !== model || body.thinking?.type !== 'disabled' || body.temperature !== 0 ||
      body.max_tokens !== 650 || !Array.isArray(body.tools) || !Array.isArray(body.messages) ||
      /"(?:steam_?id|account_?id|match_?id|player_?name|nickname|api_?key|authorization)"\s*:/i.test(opts.body.replaceAll('\\"','"')))
    throw Error('UNEXPECTED_BODY');
  return body;
}

// Requests run serially. Keep an unconfirmed reservation on interruption,
// missing usage, or HTTP failure. Never use it as reported token consumption.
export class Meter {
  constructor(save=()=>{},cap=limits) {
    if(!Number.isSafeInteger(cap.calls)||cap.calls<1||!Number.isSafeInteger(cap.tokens)||cap.tokens<1)
      throw Error('INVALID_BUDGET');
    this.limits={calls:cap.calls,tokens:cap.tokens};
    this.save=save;
    this.book={calls:0,confirmed:0,pending:0,tokens:0,reserved:0};
  }
  reserve(bytes, output) {
    const b = this.book, lock = bytes + output + 128;
    if (b.calls >= this.limits.calls || b.tokens + b.reserved + lock > this.limits.tokens)
      throw Error('GLOBAL_BUDGET');
    b.calls++; b.pending++; b.reserved+=lock;
    this.save(b);
    let done = false;
    return usage => {
      if (done) throw Error('DUPLICATE_RECEIPT');
      done = true;
      const tokens = usage?.total_tokens;
      if (!Number.isSafeInteger(tokens) || tokens <= 0) throw Error('MISSING_USAGE');
      b.confirmed++; b.tokens+=tokens; b.pending--; b.reserved-=lock;
      this.save(b);
      if (tokens > lock) throw Error('USAGE_EXCEEDS_RESERVE');
      const safe = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
      return {tokens, input:safe(usage.prompt_tokens),output:safe(usage.completion_tokens),
        hit:safe(usage.prompt_cache_hit_tokens),miss:safe(usage.prompt_cache_miss_tokens)};
    };
  }
}

export function newSession(build,sample) {
  const {pack,Session,defaults} = build;
  const session = new Session(pack.lib,[],{settings:{...defaults(),agentConsent:true,auto:true},profiles:{}});
  session.slot=sample.slot;
  session.id=sample.id;
  session.trends={data:pack.market};
  // A historical scenario can include the earlier build direction. No old
  // explanation or future state belongs in the first prompt.
  if (sample.ctx) {
    session.noActive=sample.ctx.noActive;
    const focus=sample.record.knowledge?.opponents?.find(p=>p.basis==='手动关注');
    if (focus) session.focusEnemy={slot:focus.slot,hero:focus.hero};
  }
  session.ingestObservation({...structuredClone(sample.frame),at:Date.now()});
  if (sample.ctx) {
    const old=sample.ctx;
    session.epoch=old.sessionEpoch;
    session.revision=old.stateRevision;
    if (old.previous) session.lastPlan={...old.previous,epoch:session.epoch,hero:session.me.hero,
      slot:sample.slot,version:old.clientVersion,knowledgeId:old.knowledgeId};
  }
  const ctx=build.context(session,'recommend',question,'auto');
  if (sample.ctx&&ctx.inputDigest!==sample.ctx.inputDigest) throw Error('HISTORY_INPUT_MISMATCH');
  if (!ctx.coach || ctx.memory || Object.keys(ctx.strategy??{}).length || ctx.players.length!==12)
    throw Error('UNEXPECTED_CONTEXT');
  return {session,ctx};
}

// A fixture is used only by the local transport smoke test. No model quality
// or token measurements may be inferred from it.
export function fixture({tools,messages},n) {
  const input=JSON.parse(messages[1].content), name=tools[0].function.name;
  let args;
  if (n===1 && name==='validate_plan') {
    const itemKeys=input.items.filter(row=>!/[灌注功能]/.test(row[2]) && /黄|紫/.test(row[2]))
      .slice(0,3).map(row=>row[0]);
    args={itemKeys,skillSlot:input.skillSlots[0],comparisons:[[3,2,1],[1,-1,2]],reason:'本地回放，仅测试界面刷新。'};
  } else if (n===2 && name==='submit_recommendation') args=input;
  else throw Error('FIXTURE_REJECTED');
  return {usage:{total_tokens:1},choices:[{message:{tool_calls:[{type:'function',id:'check'+n,
    function:{name,arguments:JSON.stringify(args)}}]}}]};
}

export function summarizePairs(pairs,live,optimized=false) {
  const labels=pairLabels(optimized), [before,after]=labels;
  const published=(row,label)=>row?.engine===(optimized?'graph':label) && row.code==='published' &&
    (!optimized||row.localSubmission===(label==='optimized'));
  const eligible=pairs.filter(p=>p.sameInput && (optimized?p.sameScenario:p.sameFirstRequest) &&
    labels.every(k=>published(p[k],k) && Number.isFinite(p[k].hudMs)));
  const latency=['firstRequestMs','modelMs','publishMs','hudMs','localMs'];
  const metrics=[...latency,...(live||optimized?['calls']:[]),...(optimized?['bytes']:[]),
    ...(live?['tokens','input','output','hit','miss']:[])];
  const summary={attempted:pairs.length,paired:eligible.length};
  for (const engine of labels) {
    const trials=pairs.map(p=>p[engine]).filter(Boolean);
    const successes=trials.filter(t=>published(t,engine));
    const lane=summary[engine]={attempted:trials.length,published:successes.length};
    for (const name of metrics) lane[name]=distribution(eligible.map(p=>p[engine][name]));
    if (live) {
      lane.allCalls=trials.reduce((n,t)=>n+t.calls,0);
      lane.confirmedTokens=sum(trials.flatMap(t=>t.requests.map(q=>q.tokens??0)));
      lane.quality={};
      for (const name of ['legal','actionable','mechanismCue','contextCue','focusNamed']) {
        const values=eligible.map(p=>p[engine].quality[name]).filter(v=>typeof v==='boolean');
        lane.quality[name]={n:values.length,yes:values.filter(Boolean).length};
      }
    }
  }
  const delta=summary[optimized?'optimizedMinusGraph':'graphMinusLegacy']={};
  for (const name of metrics) delta[name]=distribution(eligible
    .filter(p=>Number.isFinite(p[before][name])&&Number.isFinite(p[after][name]))
    .map(p=>p[after][name]-p[before][name]));
  if (live) {
    const comparisons=eligible.map(p=>compareQuality(p[before].quality,p[after].quality));
    for (const name of ['sameFirst','sameSkill','sharedPicks'])
      summary[name]=distribution(comparisons.map(c=>c[name]===null?null:Number(c[name])));
  }
  return summary;
}
