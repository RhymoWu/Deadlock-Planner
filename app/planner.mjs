const weights={
  balanced:[25,20,20,15,10,10],emergency:[20,10,40,15,5,10],style:[20,15,20,15,20,10],
  stats:[25,25,25,15,0,10],learn:[25,15,20,15,10,15]
};
const clamp=(n,a=0,b=100)=>Math.max(a,Math.min(b,n));
export const phase=s=>s==null?null:s<540?0:s<1200?1:s<1800?2:3;
const round=n=>Math.round(n*10)/10;
const melee=i=>/拳|近战|近身|重击/.test(i.name+i.desc);
export function observe(lib,s,me){
  const own=me.team>0?s.players.filter(p=>p.team===me.team):[];
  const other=me.team>0?s.players.filter(p=>p.team>0&&p.team!==me.team):[];
  const total=a=>a.length===6&&a.every(p=>Number.isFinite(p.net))?a.reduce((t,p)=>t+p.net,0):null;
  const a=total(own),b=total(other);
  const cases=lib.cases.filter(c=>c.valid&&(c.skill_side==='ally'?[me]:other).some(p=>c.targets.includes(p.hero)));
  const threats=cases.filter(c=>s.evidence?.includes(c.id));
  const rank=list=>list.map(p=>({slot:p.slot,hero:p.hero,
    score:round((p.kills??0)*2+(p.net??0)/2500+(p.damage??0)/6000+(p.healing??0)/9000)
  })).sort((x,y)=>y.score-x.score);
  return {own:a,enemy:b,diff:a!=null&&b!=null?a-b:null,watch:rank(other).slice(0,3),
    allies:rank(own.filter(p=>p!==me)).slice(0,2),cases,threats}
}
import {components,investment,categories,simulatePurchase} from './rules/purchase.mjs';
export {investment,categories,simulatePurchase};
const spike=4800;
function milestone(before,after,item,emergency){
  const type=item.type,from=before[type],to=after[type];
  const reached=from<spike&&to>=spike;
  const lost=Object.keys(categories).filter(k=>before[k]>=spike&&after[k]<spike);
  // A bounded preference, never a purchase requirement. Favor efficient
  // crossings, and charge for losing an existing bonus on a cross-type upgrade.
  const progress=from>=1600&&from<spike&&to<spike?clamp((to-from)/800,0,2):0;
  const efficiency=clamp(3200/(to-from),.25,1);
  // A lone 6400 purchase is a poor way to rush the first breakpoint.
  const reward=reached?(from===0?2:(12-clamp((to-spike)/800,0,5))*efficiency):progress;
  const points=round((reward-12*lost.length)*(emergency ? .2 : 1));
  return {type,from,to,reached,lost,points}
}
function nextSkill(hero,me,s){
  const levels=me.levels;
  if(levels?.length!==4||levels.some(x=>!Number.isInteger(x)||x< -1||x>3))return null;
  const freq=hero.plans[levels.map(x=>x+1).join('')];
  const choices=levels.map((level,k)=>({k,level,count:freq?.[k]??0,name:hero.skills[k].name,cost:[1,2,5][level]}))
    .filter(x=>x.level<3).sort((a,b)=>b.count-a.count||a.level-b.level||a.k-b.k);
  const best=choices[0];
  if(!best)return null;
  return {...best,arrow:best.level>=0&&s.ap>=best.cost&&s.ap!=null,
    action:best.level<0?'下一次解锁':'优先强化',basis:best.count?'同档历史顺序':'均衡培养参考'}
}
function context(lib,s,me,pref,intel){
  const h=lib.heroes[me.hero],n=phase(s.sec),draft=s.mode==='draft';
  const stats=draft?h.draft?.[s.draft?.round-1]??{}:n==null?{}:h.phases[n],popular=draft||n==null?{}:h.popular[n];
  const risks=intel.threats;
  const w=weights[risks.length?'emergency':pref.strategy]??weights.balanced;
  const score=(i,bag)=>{
    const f=stats[i.id],pop=f?.pick??popular[i.id]??0;
    const taste=pref.style==='melee'?melee(i):pref.style===i.type;
    const gun=/速射|连发|远程/.test(h.gun)&&i.type==='weapon';
    const H=clamp(47+Math.min(40,Math.sqrt(pop)*6)+(gun?7:0)+(s.pool?.[0]===i.id?32:s.pool?.[1]===i.id?24:0));
    const S=f?clamp(50+f.lift*4,20,80):50;
    const counts=bag.filter(x=>lib.items[x]?.type===i.type).length;
    const C=clamp(52+(!draft&&i.parts.some(x=>bag.includes(x))?28:0)-Math.max(0,counts-2)*5+(i.type==='weapon'&&me.levels?.[2]>=2&&h.id===1?6:0));
    const P=clamp(50+(taste?42:0)+(pref.feedback?.[i.id]??0)*14-(i.active&&pref.passive?30:0));
    const A=i.active?({easy:80,hard:8}[pref.execution]??50):50;
    let B=50,why=null;
    const gains=new Map();
    for(const c of risks){
      const effect=id=>[.96,.62,.45][c.item_ids.indexOf(id)]??0;
      const existing=Math.max(s.covered??0,...bag.map(effect));
      // A single activation only covers one simultaneous target.
      const gain=Math.max(0,effect(i.id)-existing);
      const source=c.targets.find(id=>s.players.some(p=>p.hero===id&&p.team!==me.team))??c.id;
      if(gain>(gains.get(source)?.gain??0))gains.set(source,{gain,id:c.id});
    }
    const hits=[...gains.values()].sort((a,b)=>b.gain-a.gain);
    if(hits.length){
      why=hits[0].id;
      B=clamp(50+50*hits[0].gain+(i.active?0:10*(hits[1]?.gain??0)))
    }
    if(intel.diff!=null&&intel.diff< -5000&&i.type==='vitality'&&B===50)B+=8;
    const parts=[H,s.pool?50:S,B,C,P,A].map(round);
    const score=round(parts.reduce((t,x,k)=>t+x*w[k]/100,0));
    return {id:i.id,score,parts,why,stats:s.pool?null:f,reason:why?'应对 · '+risks.find(c=>c.id===why).title:s.pool?'演练预设路线':
      C>=70?'沿用背包组件':taste?'符合偏好玩法':f?((draft?'同轮':'同阶段')+'购买占比 '+(f.pick||'<1')+'%'):pop?'英雄常见构筑':i.active?'留意主动释放时机':'补充基础属性'}
  };
  return {score,w,stats,popular,n}
}
export function draftPlan(lib,d,bag,score){
  if(d?.cards?.length!==3||!d.cards.every(x=>lib.items[x]))return {error:'等待三张完整的装备牌'};
  const evaluate=id=>score(lib.items[id],bag);
  const rows=d.cards.map(evaluate);
  if(d.rerolls>0&&d.pool?.length>=3&&d.pool.every(x=>lib.items[x])){
    const a=d.pool.map(id=>evaluate(id).score).sort((a,b)=>a-b);
    const n=a.length;
    const expected=a.reduce((sum,v,k)=>sum+v*3*k*(k-1)/(n*(n-1)*(n-2)),0);
    rows.push({id:0,score:round(expected-2),reason:'模拟牌池最优期望减去重选成本'})
  }
  // Fixed-seed sensitivity analysis. Sparse evidence gets a wider utility perturbation.
  // These are planner weights, not observed pick probabilities.
  const exp=rows.map(()=>0),sum=4096;
  let seed=0x199811;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
  for(let n=0;n<sum;n++){
    const samples=rows.map(x=>{
      const scale=3+6/Math.sqrt(1+(x.stats?.samples??0)/1000);
      return x.score+(rand()+rand()+rand()-1.5)*scale*2
    });
    exp[samples.indexOf(Math.max(...samples))]++
  }
  for(const id of new Set(rows.map(x=>x.id))){
    const indexes=rows.flatMap((x,k)=>x.id===id?[k]:[]);
    const mean=indexes.reduce((n,k)=>n+exp[k],0)/indexes.length;
    for(const k of indexes)exp[k]=mean
  }
  const pct=exp.map(x=>Math.floor(100*x/sum));
  const order=exp.map((x,k)=>k).sort((a,b)=>(100*exp[b]/sum-pct[b])-(100*exp[a]/sum-pct[a]));
  const remaining=100-pct.reduce((a,b)=>a+b,0);
  for(let i=0;i<remaining;i++)pct[order[i]]++;
  return {deal:d.deal,rows:rows.map((r,k)=>({...r,pct:pct[k]})),
    note:rows.length===4?'合成牌池 · 含重选试算':d.rerolls?'重选价值未知 · 仅比较三张':'无重选 · 仅比较三张'}
}
export function plan(lib,s,slot,pref={},previous){
  const me=s.players.find(x=>x.slot===slot);
  if(!me)return {error:'请在阵容里选择自己的英雄'};
  const override=pref.allowNewer===true&&Number.isSafeInteger(s.version)&&s.version>lib.version;
  if(s.version!==lib.version&&!override)return {error:'游戏版本与知识库不匹配，已暂停建议',issue:'version'};
  if(!lib.heroes[me.hero])return {error:'知识库未收录当前英雄',issue:'hero'};
  const intel=observe(lib,s,me),ctx=context(lib,s,me,pref,intel);
  const result={intel,weights:ctx.w,phase:ctx.n,heroId:me.hero,round:s.draft?.round,
    levels:me.levels?.slice(),skill:nextSkill(lib.heroes[me.hero],me,s)};
  if(s.version!==lib.version)result.referenceVersion=lib.version;
  if(!Array.isArray(me.items)||me.items.some(x=>!lib.items[x]))return {...result,error:'背包不完整，等待目录匹配'};
  if(s.mode==='draft'){
    if((s.selfSlot&&s.selfSlot!==slot)||(s.draft?.hero&&s.draft.hero!==me.hero))
      return {...result,error:'当前牌面与所选英雄不匹配'};
    const draft=draftPlan(lib,s.draft,me.items,ctx.score);
    return {...result,draft,error:draft.error??null}
  }
  if(ctx.n==null)return {...result,error:'等待有效比赛时钟'};
  const start={bag:me.items,totals:investment(lib,me.items),cash:s.verified?me.balance:null,used:[],capacity:s.capacity??12,activeCap:s.activeCap??4,credit:s.credit,
    target:me.levels?.some(x=>x>=0)};
  const noStats=!Object.keys(ctx.stats).length;
  const ids=s.pool??Object.values(lib.items).filter(i=>i.tier<=4&&(
    ctx.stats[i.id]?.samples>=60||ctx.popular[i.id]||me.items.some(id=>components(lib,i.id).has(id))||
    intel.threats.some(c=>c.item_ids.includes(i.id))||pref.feedback?.[i.id]>0||
    pref.style==='melee'&&melee(i)||noStats&&i.tier<=ctx.n+1)).map(i=>i.id);
  let beam=[{value:0,state:start,steps:[]}],greedy,expanded=0;
  for(let depth=0;depth<3;depth++){
    const all=[];
    for(const path of beam){
      const options=[];
      for(const id of ids){
        const state=simulatePurchase(lib,path.state,id);
        if(!state)continue;
        const x=ctx.score(lib.items[id],path.state.bag);
        if(s.pool&&s.pool.indexOf(id)>=2&&(!x.why||path.steps.some(step=>step.why)))continue;
        const wait=state.gap==null?state.price/[550,1000,1600,2200][ctx.n]:state.gap/(s.income??800);
        const penalty=!depth&&previous&&previous!==id&&ids.includes(previous)&&!me.items.includes(previous)?1.6:0;
        const bonus=milestone(path.state.totals,state.totals,lib.items[id],intel.threats.length>0);
        const value=path.value+(x.score+bonus.points-50-wait)*(.62**depth)-penalty;
        const step={...x,price:state.price,gap:state.gap,spent:state.spent,investment:bonus};
        if(bonus.reached)step.reason+=' · '+categories[bonus.type]+' '+bonus.from+'→'+bonus.to+'，达 4800';
        if(bonus.lost.length)step.reason+=' · '+bonus.lost.map(t=>categories[t]).join('、')+'跌破 4800';
        options.push({value,steps:[...path.steps,step],state})
      }
      options.sort((a,b)=>b.value-a.value);
      const top=options.slice(0,12);
      expanded+=top.length;
      if(!depth)greedy=top[0]?.steps[0].id;
      if(!top.length&&path.steps.length)all.push(path);
      else all.push(...top)
    }
    all.sort((a,b)=>b.value-a.value);
    const distinct=new Map();
    for(const x of all)if(!distinct.has(x.steps[0].id))distinct.set(x.steps[0].id,x);
    beam=[...distinct.values()].slice(0,6);
    if(!beam.length)break
  }
  const routes=beam.slice(0,3).map(x=>({value:round(x.value),steps:x.steps}));
  return {...result,routes,greedy,expanded,error:routes.length?null:'没有可验证的购买路线，请核对栏位'}
}
