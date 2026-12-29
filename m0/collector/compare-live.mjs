// node m0/collector/compare-live.mjs <match ID> <connection timestamp> <verified player slot>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {stamp,write} from './timeline.mjs';
import {fileURLToPath} from 'node:url';

const [id,session,slot]=process.argv.slice(2).map(Number);
assert([id,session,slot].every(x=>Number.isSafeInteger(x)&&x>0),'Expected match ID, session timestamp and local player slot');
const base=path.resolve(process.env.PLANNER_MATCH_DIR||fileURLToPath(new URL('../matches/',import.meta.url)),String(id));
const read=name=>fs.readFileSync(path.join(base,name),'utf8');
const m=JSON.parse(read('match.json'));
const {players,coverage}=JSON.parse(read('timeline.json'));
const me=players.find(p=>p.slot===slot);
assert(me && m.match_id===id && coverage.matchId===id && coverage.exactCatalog);
assert(Math.abs(m.start_time-session)<=3 && !m.match_pauses?.length,'Check connection time and pauses before aligning');
assert.equal(players.length,12);
for(const team of [0,1])assert.equal(players.filter(p=>p.team===team).length,6);
const times=me.stats.map(s=>s.time_stamp_s);
for(const p of players)assert.deepEqual(p.stats.map(s=>s.time_stamp_s),times);
assert.equal(times.at(-1),m.duration_s);
const trace=read('../live/'+session+'.jsonl').trim().split(/\r?\n/).map(line=>JSON.parse(line));
assert(trace.every((r,i)=>r.version===coverage.client && r.session===String(session) && (!i||r.utc>trace[i-1].utc)));
const frames=trace.filter(r=>r.status==='frame').map(r=>({
  ...r.hud,utc:r.utc,checked:r.clockCheck?.clock!=null,
  sec:r.hud.clock==null?null:r.hud.clock.split(':').reduce((v,n)=>60*v+Number(n),0)
}));
assert(frames.every((r,i)=>Number.isFinite(r.frameMs)&&(!i||r.frameMs>frames[i-1].frameMs)));

// Calibrate once. No later OCR values, purchases or gold readings can move the time axis.
const first=frames.find(r=>r.sec!=null);
const cutoff=first.frameMs+60000;
const origins=frames.filter(r=>r.sec!=null&&r.frameMs<cutoff).map(r=>r.frameMs-1000*r.sec-500).sort((a,b)=>a-b);
assert(origins.length>=5);
const start=origins[Math.floor(origins.length/2)];
for(const r of frames)r.t=(r.frameMs-start)/1000;
const rows=frames.filter(r=>r.t>=0 && r.t<m.duration_s);
assert(Math.abs(rows.at(-1).t-m.duration_s)<5,'Recording ends too early for this report');
const readClock=r=>r.sec!=null;
const correct=r=>readClock(r)&&Math.abs(Math.floor(r.t)-r.sec)<=1;
const cash=r=>r.soulsText!=null;
const both=r=>r.teamGold.amberK!=null&&r.teamGold.blueK!=null;
const n=(a,fn)=>a.filter(fn).length;
const pct=(x,y)=>y?(100*x/y).toFixed(1)+'%':'—';
const score=(x,y)=>y?x+' / '+y+' · '+pct(x,y):'—';
function metrics(a){
  const reads=n(a,readClock),good=n(a,correct),checked=a.filter(r=>r.checked);
  return {frames:a.length,clock:score(reads,a.length),aligned:score(good,reads),usable:score(good,a.length),
    accepted:score(n(checked,correct),checked.length),cash:score(n(a,cash),a.length),teams:score(n(a,both),a.length)};
}
const phases=[];
for(let t=0;t<m.duration_s;t+=600){
  const end=Math.min(t+600,m.duration_s);
  phases.push({range:stamp(t)+' – '+stamp(end),...metrics(rows.filter(r=>r.t>=t&&r.t<end))});
}
const wrong=rows.filter(r=>readClock(r)&&!correct(r));
const offsets=Object.entries(Object.groupBy(wrong,r=>Math.round((r.t-r.sec)/60))).map(([m,a])=>[Number(m),a.length]).sort((a,b)=>b[1]-a[1]);
const prices=new Map(JSON.parse(read('../../catalog-'+coverage.client+'.json')).items.map(i=>[i.id,i.cost]));
const inventory=me.events.filter(e=>['购入','离开背包'].includes(e.kind));
const buys=inventory.filter(e=>e.kind==='购入');
const itemValue=t=>inventory.filter(e=>e.time<=t).reduce((total,e)=>{
  assert(Number.isFinite(prices.get(e.itemId)));
  return total+(e.kind==='购入'?1:-1)*prices.get(e.itemId);
},0);
const nearest=(t,fn,window)=>rows.filter(r=>Math.abs(r.t-t)<=window&&fn(r)).sort((a,b)=>Math.abs(a.t-t)-Math.abs(b.t-t))[0];
function compare(t,expected,field){
  const frame=nearest(t,r=>field(r)!=null,2);
  const seen=frame?field(frame):null;
  return {expected,seen,delta:frame?+(frame.t-t).toFixed(2):null,diff:frame?seen-expected:null};
}
const checks=times.map((t,i)=>{
  const team=(key,j)=>{
    const net=players.filter(p=>p.team===j).reduce((v,p)=>v+p.stats[i].net_worth,0);
    return {...compare(t,Math.floor(net/1000),r=>r.teamGold[key]),net};
  };
  const net=me.stats[i].net_worth,items=itemValue(t);
  return {t:stamp(t),amber:team('amberK',0),blue:team('blueK',1),cash:{...compare(t,net-items,r=>r.soulsText),net,items}};
});
const economy=checks.flatMap(x=>[x.amber,x.blue]);
const balance=checks.map(x=>x.cash);
function summarize(list,margin){
  const found=list.filter(x=>x.seen!=null);
  return {available:score(found.length,list.length),equal:score(n(found,x=>x.diff===0),found.length),
    close:score(n(found,x=>Math.abs(x.diff)<=margin),found.length)};
}
const shop=buys.map(e=>({at:e.at,name:e.name,delta:nearest(e.time,r=>r.shopHint===true,3)?.t-e.time}));
const deaths=m.players.find(p=>p.player_slot===slot).death_details;
const damage=rows.filter(r=>r.damageTotal!=null);
const matchesDeath=(r,d)=>r.t>=d.game_time_s-1&&r.t<=d.game_time_s+d.death_duration_s+1;
const result={id,hero:me.hero,duration:stamp(m.duration_s),first:stamp(Math.floor(rows[0].t)),last:stamp(Math.floor(rows.at(-1).t)),
  rows:trace.length,preGame:frames.length-rows.length,gaps:trace.length-frames.length,
  total:metrics(rows),afterCalibration:metrics(rows.filter(r=>r.frameMs>=cutoff)),phases,offsets,
  economy:summarize(economy,1),balance:summarize(balance,100),shop:score(n(shop,s=>Number.isFinite(s.delta)),shop.length),
  deaths:score(n(deaths,d=>damage.some(r=>matchesDeath(r,d))),deaths.length),damageFrames:score(n(damage,r=>deaths.some(d=>matchesDeath(r,d))),damage.length)};
console.log(JSON.stringify(result,null,2));

const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const seconds=x=>(x>=0?'+':'')+x.toFixed(2)+' s';
const value=x=>x.seen==null?'—':x.seen+' <small>('+seconds(x.delta)+')</small>';
const table=(headers,data)=>'<div class="wrap"><table><thead><tr>'+headers.map(x=>'<th>'+x+'</th>').join('')+
  '</tr></thead><tbody>'+data.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const ok=x=>x==null?'—':x===0?'<b>一致</b>':(x>0?'+':'')+x;
const summary=result.total;
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>局内采集核对 · ${id}</title><style>
body{background:#f5f4ed;color:#173b36;margin:0;font:16px/1.65 "Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1060px;margin:auto;padding:3vw}header{background:#123d37;color:white;padding:25px 30px;border-bottom:5px solid #dbab64}
h1{font-size:28px;margin:4px 0}h2{margin:28px 0 6px;font-size:21px}small,p{color:#4e6763}small{font-size:12px}
.wrap{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap;background:white;text-align:left;font-size:14px}
td,th{padding:8px 11px;border-bottom:1px solid #dce6df}th{background:#dce8e0}b,a{color:#126956}
.bar{display:flex;height:8px;background:#d5d8d3}.bar i{background:#218370}.bar em{background:#d98a38}
</style><main><header>DEADLOCK PLANNER　 /　 ${id}　 ·　 ${result.duration}　 ·　 客户端 ${coverage.client}
<h1>${esc(me.hero)} · 局内采集核对</h1>有效画面 ${rows.length} 帧　 ·　 估计覆盖 ${result.first} 至 ${result.last}　 ·　 KDA ${esc(me.kda)}</header>
<p><a href="index.html">赛后时间线</a>　<a href="../live/${session}.jsonl">局内原始记录</a>　<a href="stats.csv">赛后采样表</a>　<a href="match.json">对局详情</a></p>
<h2>时钟读数</h2>
<p>以本局第一个时钟读数起的 60 秒为校准段，取画面时间戳减去所读秒数及半秒的中位数，按画面时间推算后续秒数。赛后记录无暂停，时长用于检查终点。相差不超过 1 秒算吻合。此项为估计，缺少逐帧独立真值。</p>
${table(['比赛阶段','读到时钟 / 画面','吻合 / 读到','吻合 / 画面','灵魂可读','两队均可读'],[...phases,{range:'全程',...summary}].map(s=>[s.range,s.clock,s.aligned,s.usable,s.cash,s.teams]))}
<p>排除校准段后的时钟吻合率为 ${result.afterCalibration.aligned}。全程通过原有连续性检查的时钟中，吻合数为 ${summary.accepted}。${offsets.length?'最常见的偏差是'+(offsets[0][0]>0?'少读':'多读')+'约 '+Math.abs(offsets[0][0])+' 分钟，占 '+wrong.length+' 个偏差读数中的 '+offsets[0][1]+' 个。':''}</p>
<p>下图每格为一分钟，绿色为吻合，橙色为偏差超过 1 秒，灰色为未读到。悬停查看数量。</p>
<div style="display:grid;grid-template-columns:repeat(10,1fr);gap:9px">${Array.from({length:Math.ceil(m.duration_s/60)},(_,i)=>{
  const part=rows.filter(r=>Math.floor(r.t/60)===i),good=n(part,correct),bad=n(part,readClock)-good;
  return '<div title="吻合 '+good+'，偏差 '+bad+'，缺失 '+(part.length-good-bad)+'"><small>'+stamp(i*60)+'</small><div class="bar"><i style="width:'+100*good/(part.length||1)+'%"></i><em style="width:'+100*bad/(part.length||1)+'%"></em></div></div>';
}).join('')}</div>
<h2>队伍经济</h2><p>每个采样点独立选择前后 2 秒内时间最近的非空读数，括号为相对秒数。以各队六人净资产之和向下取整到千为参考。可配对 ${result.economy.available}，同档 ${result.economy.equal}，相差不超过 1 千档 ${result.economy.close}。HUD 刷新延迟和实际经济变化也会造成差异。</p>
${table(['赛后时刻','橙方净资产','橙方读数 K','档差','蓝方净资产','蓝方读数 K','档差'],checks.map(x=>[x.t,x.amber.net,value(x.amber),ok(x.amber.diff),x.blue.net,value(x.blue),ok(x.blue.diff)]))}
<h2>个人灵魂</h2><p>以本人净资产减去当时在背包中的装备目录总价估算余额，采用相同配对规则。可配对 ${result.balance.available}，完全相同 ${result.balance.equal}，相差不超过 100 灵魂 ${result.balance.close}。赛后接口没有直接记录可花余额，不能据此计算真实数字识别准确率。</p>
${table(['赛后时刻','本人净资产','装备总价','估算余额','局内读数','读数减估算'],checks.map(x=>[x.t,x.cash.net,x.cash.items,x.cash.expected,value(x.cash),ok(x.cash.diff)]))}
<h2>商店与伤害面板</h2><p>购买前后 3 秒内出现商店提示的比例为 ${result.shop}。同一提示可覆盖连续购买，不能用来确定买了哪件装备。死亡时段前后各放宽 1 秒，有伤害总额读数的死亡占 ${result.deaths}，落在这些时段的伤害读数占 ${result.damageFrames}，只核对时机。</p>
${table(['赛后购买时刻','装备','最近商店提示与购买的时间差'],shop.map(s=>[s.at,esc(s.name),Number.isFinite(s.delta)?seconds(s.delta):'未遇到']))}
<p>仅使用连接文件 ${session}.jsonl。共 ${trace.length} 条，排除 ${result.preGame} 帧计时范围外的画面、${result.gaps} 条无画面记录。横线表示没有可比较的读数。</p></main></html>`;
write(path.join(base,'live-check.html'),html);
