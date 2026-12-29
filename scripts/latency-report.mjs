// Offline report from the small, slot-specific output of latency.mjs.
import fs from 'node:fs';
const id=process.argv[2];
if(!/^[1-9]\d{6,10}$/.test(id))throw Error('Specify a match ID');
const data=JSON.parse(fs.readFileSync('.work/latency-'+id+'.json'));
const {events,summary,origin,replay,post}=data;
const date=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const sec=n=>Number.isFinite(n)?(n/1000).toFixed(1):'—';
const stamp=n=>n>=0&&Number.isFinite(n)?Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0'):'—';
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const subject={item:'购入装备',level:'技能升级',unlock:'技能解锁'};
const max=Math.max(10000,...events.map(e=>e.totalMs||e.localMs||0));
const visibility='.work/visibility-'+id+'.csv';
const records=fs.existsSync(visibility)?fs.readFileSync(visibility,'utf8').trim().split(/\r?\n/).map(s=>s.split(',')).filter(r=>r[2]&&(!data.stoppedAt||+r[0]<data.stoppedAt)):[];
const drops=[];
let start;
for(const row of records){
  if(row[1]==='front'){
    if(!start)start=row
  }else{
    if(start&&row[1]==='front hud')drops.push({at:+start[0],ms:+row[0]-start[0],reason:
      start[5]==='True'||+start[7]>=15000?'转播中断或预热':start[4]==='True'?'暂停':!start[3]?'缺少比赛时钟':'其他'});
    start=null
  }
}
const median=xs=>{const a=xs.filter(Number.isFinite).sort((x,y)=>x-y);return (a[(a.length-1)>>1]+a[a.length>>1])/2};
const card=([kind,v])=>`<article><b>${subject[kind]}</b><p>${sec(v.total?.median)} <small>秒</small></p>
中位估算总耗时 · 本地 ${sec(v.local?.median)} 秒<br>匹配重算 ${v.recalculated} / ${v.count} 次 · 推荐变化 ${v.changed} 次</article>`;
const grouped=events.filter(e=>e.localMs!=null);
const decisions=new Set(grouped.map(e=>e.at+e.localMs)).size;
const event=e=>`<tr data-kind="${e.type}"><td>${stamp(e.gameEventSec??e.atSec)}</td><td>${e.type==='unlock'?'解锁 '+(e.index+1)+' 技能':esc(e.name)}</td>
<td><div class="bar"><i style="width:${100*(e.relayMs||0)/max}%"></i><em style="width:${100*(e.localMs||0)/max}%"></em></div></td>
<td>${sec(e.localMs)}</td><td><strong>${sec(e.totalMs)}</strong></td>
<td>${e.localMs==null?'未单独匹配':e.changed==null?'首次生成':e.changed?'已变化':'重算后相同'}</td>
<td>${esc(e.recommended?.join(' · ')||'—')}${e.nextSkill?' / '+e.nextSkill+' 技能':''}</td></tr>`;
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Deadlock Planner · 对局 ${id} 刷新实测</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;padding:40px 4%;max-width:1350px;background:#101917;color:#edead9;font:15px/1.7 "Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
h1{font-size:30px;line-height:1.25;margin:10px 0}h2{margin:32px 0 10px;font-size:20px}b,strong{color:#f9db9c}p{color:#bacac1;margin:7px 0}section{display:flex;gap:12px;flex-wrap:wrap;margin-top:24px}
article{flex:1 1 225px;padding:18px 22px;border:1px solid #404b43;background:#192622;border-radius:10px;color:#b6c9bd;font-size:14px}article p{font:bold 30px/1.35 system-ui;color:#fff4e3}small{font-size:14px}
figure{overflow:auto;margin:16px 0 24px}table{width:100%;border-collapse:collapse;white-space:nowrap}th,td{padding:9px 12px;border-bottom:1px solid #32423d;font-size:13px;text-align:left}
th{background:#22302a;color:#cce5d5}tr:hover{background:#1b2924}.bar{width:170px;display:flex;height:9px;overflow:hidden;border-radius:3px;background:#303935}
i,em{display:inline-block;height:10px;width:12px;background:#6ac9b0}em{background:#eabc75}button{color:#c5d6cc;cursor:pointer;border:1px solid #495d50;border-radius:6px;background:transparent;padding:7px 13px;margin:4px}
button[aria-pressed=true]{background:#dde9d9;color:#192622}details{padding:14px;border:1px solid #37453c;border-radius:8px}summary{cursor:pointer}footer{color:#90a398;margin-top:24px}
</style>
<b>DEADLOCK PLANNER　 /　 ${id}　 /　 槽位 ${data.slot}</b>
<h1>购装和加点后，推荐多久刷新？</h1>
<p>标准模式 · 数据截至 ${date(data.latest.at)}（本机时间）</p>
<section>${Object.entries(summary).map(card).join('')}</section>
<h2>逐次刷新记录</h2>
<p><i></i> 服务器事件到转播抵达（估计中位 ${sec(median(events.map(e=>e.relayMs)))} 秒）　<em></em> 转播抵达到推荐生成（本机实测）</p>
<nav>${Object.entries({all:'全部',...subject}).map(([k,v])=>'<button aria-pressed="'+(k==='all')+'" value="'+k+'">'+v+'</button>').join('')}</nav>
<figure><table><thead><tr><th>局内时间</th><th>操作</th><th>时延组成</th><th>本地 / 秒</th><th>总计约 / 秒</th><th>结果</th><th>候选路线首件 / 下一技能</th></tr></thead>
<tbody>${events.map(event).join('')}</tbody></table></figure>
<p>结果按前三条路线首件的顺序与下一技能判断，不比较百分比。${grouped.length} 个事件共对应 ${decisions} 次重算，相邻操作可能由一次重算覆盖。未单独匹配表示没有找到该档位或装备对应的独立决策记录。</p>
${post?'<p>赛后时间线包含 '+post.items+' 次购装、'+post.levels+' 次升级、'+post.unlocks+' 次解锁。表内优先使用赛后局内时刻。</p>':''}
${records.length?`<h2>面板中断</h2><details><summary>${date(+records[0][0])} 至 ${date(+records.at(-1)[0])}，游戏持续在前台期间观察到 ${drops.length} 次隐藏后恢复，合计约 ${sec(drops.reduce((a,b)=>a+b.ms,0))} 秒</summary>
<p>约每 0.3 秒检查一次 Windows 窗口可见状态。只统计完整观察到的区间。原因取消失时的转播状态。</p>
${drops.map(x=>date(x.at)+'　'+sec(x.ms)+' 秒　'+x.reason).join('<br>')}</details>`:''}
${replay?`<h2>0.10.4 离线回放</h2><p>按原始接收顺序回放，${data.missingClock} 个时钟缺失的非暂停、非预热快照中有 ${data.recovered} 个恢复可用时钟。原始快照中 ${replay.cards} 个可生成装备卡片，${replay.paused} 个处于暂停，${replay.sync} 个需同步，${replay.invalid} 个未生成可用路线。模拟直接触发重算的操作有 ${replay.immediate} 次。回放采用默认推荐配置，仅用于验证逻辑。</p><p>${data.audit?'旧版 '+data.audit.checked+' 条有效重算记录中有 '+data.audit.violations+' 条前三推荐含已升级的低阶组件（'+(data.audit.examples.join('、')||'无')+'）。':''}新版可生成卡片的快照中有 ${replay.violations} 个出现同类问题，${replay.spikes} 个快照的首选可跨过同类 4800 魂档位。连续快照可能重复推荐同一件装备。</p>`:''}
<h2>测量边界</h2>
<p>${origin?'用本局 '+origin.samples+' 个本机日志时间点对齐服务器帧，按每秒 64 帧估算。整秒日志推算的起点极差为 '+origin.spreadMs+' 毫秒。':'本机时钟依据不足，省略总延迟。'}估计值起于服务器首次记录到变化的帧，终点是决策写入日志。无法直接测到鼠标点击及显示器呈现的时刻。局内时间排除了暂停，转播耗时按实际时间计算。</p>
<footer>本地分析 · 无外部资源或网络请求</footer>
<script>for(const b of document.querySelectorAll('button'))b.onclick=()=>{for(const x of document.querySelectorAll('button'))x.setAttribute('aria-pressed',String(x===b));for(const r of document.querySelectorAll('[data-kind]'))r.hidden=b.value!=='all'&&b.value!==r.dataset.kind}</script></html>`;
fs.writeFileSync('docs/latency-'+id+'.html',html);
console.log({intervals:drops.length,seconds:sec(drops.reduce((a,b)=>a+b.ms,0)),relayMedian:sec(median(events.map(e=>e.relayMs)))})
