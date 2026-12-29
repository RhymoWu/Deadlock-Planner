// Render the local replay without publishing the text or any personal IDs.
// Run from v2 immediately after accept-coach.mjs, on the same retained archive.
import '../offline.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {readSeed} from '../app/knowledge/store.mjs';
import {rebuildHistory} from './rebuild-history.mjs';

const {lib}=readSeed();
const {summary:s,rows,diagnostics}=JSON.parse(readFileSync('.work/accept-quality.json','utf8'));
const history=rebuildHistory().reverse();
assert.equal(rows.length,history.length);
const outcomes={published:'通过',STIFF_REASON:'表达待改',WRONG_UPGRADE:'升级收益冲突',WRONG_EFFECT:'装备效果冲突',
  UNKNOWN_DAMAGE_SOURCE:'伤害类型不明',WRONG_SKILL_REASON:'加点表述不符',MISSING_TOOL_PAYLOAD:'缺原始参数',
  MISSING_REPAIR_FIELD:'缺纠错字段',INCOMPLETE_REPLAY:'流程提前结束'};
const label=s=>outcomes[s]??'未复现';
const escape=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const games=new Map();
const body=rows.map(r=>{
  const {ctx,record,matchNumber}=history[r.index],d=record.decision;
  assert.equal(matchNumber,r.matchNumber);
  assert.equal(record.hero,r.hero);
  assert.equal(ctx.gameSec,r.time.split(':').reduce((a,n)=>60*a+Number(n),0));
  if(r.reason)assert.equal(r.reason,d.reason);
  games.set(r.matchNumber,r.hero);
  const items=d.routes.map((a,j)=>lib.items[a.steps[0]].name+' '+d.weights[j]+'%').join(' · ');
  const spell=n=>lib.heroes[ctx.me.hero].skills[n].name;
  const skill=d.skill?spell(d.skill.slot)+' '+(ctx.me.levels[d.skill.slot]===-1?'解锁':
    ctx.me.levels[d.skill.slot]+'→'+d.skill.targetLevel):'已全部点满';
  const imbue=d.routes.flatMap(a=>Number.isInteger(a.imbueTarget)?[lib.items[a.steps[0]].name+' → '+spell(a.imbueTarget)]:[]);
  const held=r.previous==='published'&&r.status!=='published';
  const diagnostic=diagnostics.find(p=>p.index===r.index);
  const filters=[held?'held':'',r.hudTip?'tip':'',r.display?'shown':'pending',diagnostic?'pair':'',
    ['WRONG_EFFECT','WRONG_UPGRADE','UNKNOWN_DAMAGE_SOURCE'].includes(r.status)?'flag':''].join(' ');
  return '<tr data-game="'+matchNumber+'" data-kind="'+filters+'"><td><b>#'+r.index+'　'+escape(r.hero)+
    '</b><small>第 '+matchNumber+' 场　'+r.time+'</small></td><td><span class="'+(r.display?'ok':held?'bad':'wait')+
    '">'+label(r.previous)+' → '+label(r.status)+'</span>'+
    (diagnostic?'<small>改写对照　'+(diagnostic.original===diagnostic.status?'判定一致':'结果翻转')+'</small>':'')+
    '</td><td>'+escape(items)+'<small>'+escape(skill)+(imbue.length?'　灌注 '+escape(imbue.join('、')):'')+
    '</small></td><td>'+escape(d.reason)+'</td><td>'+(r.display?escape(r.display):
     '<span class="muted">'+(r.status==='INCOMPLETE_REPLAY'?'校验提前结束，未纳入显示对照':r.status==='MISSING_TOOL_PAYLOAD'?
     '缺原始调用参数，无法回放':'待模型给出新答复')+'</span>')+'</td></tr>'
}).join('\n');
const filters={held:'旧版能发，新版未完整复现',tip:'显示本地用法',shown:'新版已发布',pending:'新版未完整复现',pair:'措辞对照',flag:'机制或伤害来源待核对','':'全部历史'};
const options=entries=>entries.map(([v,t])=>'<option value="'+v+'">'+escape(t)+'</option>').join('');
const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'">'+
  '<title>自动推荐复测 · Deadlock Planner</title><style>'+
  '*{box-sizing:border-box}body{background:#191c1b;color:#fff1d6;font:14px/1.65 "Microsoft YaHei UI",sans-serif;margin:2.5vw}'+
  'h1{font-size:26px;margin:8px 0}aside,small,.muted{color:#b8c2bb}small{display:block;margin-top:6px}'+
  'nav{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:18px 0}select,input{padding:7px;background:#282f29;color:#fff1d6;font:inherit;border:1px solid #50574e;border-radius:4px}input{flex:1}'+
  'div{overflow:auto;max-height:70vh;border:1px solid #40483f}table{width:100%;min-width:1090px;border-collapse:separate;border-spacing:0;text-align:left}'+
  'th,td{padding:14px 12px;vertical-align:top;border-bottom:1px solid #393f38}th{position:sticky;top:0;background:#34382f;color:#efcd8c}'+
  'th:first-child{width:141px}th:nth-child(2){width:182px}th:nth-child(3){width:26%}th:nth-child(4){width:24%}tr:nth-child(odd){background:#202421}tbody tr:hover{background:#2a302a}'+
  '.ok{color:#acd6bc}.bad{color:#ffab8c}.wait,output,header{color:#efcd8c}</style></head><body>'+
  '<header>DEADLOCK PLANNER　·　2.0-alpha.0　/　本地回放</header><h1>自动推荐复测</h1><aside>'+
  games.size+' 场对局，'+s.samples+' 条历史建议。旧版完整复现 '+s.previous.published+' 条，新版 '+s.outcomes.published+
  ' 条。版本 '+Object.keys(s.versions).join('、')+'，机制参考 '+s.reference+'。<br>候选和原句来自历史答复，未请求新模型。带“用法 · ”的文字来自本机资料。未完整复现行只展示历史方案。</aside>'+
  '<nav><select id="kind" aria-label="复核范围">'+options(Object.entries(filters))+
  '</select><select id="game" aria-label="对局"><option value="">全部场次</option>'+
  options([...games].map(([k,v])=>[k,'第 '+k+' 场 · '+v]))+
  '</select><input id="query" type="search" placeholder="在所选范围内搜索装备、技能或编号" aria-label="搜索建议"><output id="count"></output></nav>'+
  '<div id="grid"><table><thead><tr><th>时点</th><th>上版 → 新版</th><th>历史候选和加点</th><th>历史模型理由</th><th>新版右上角显示</th></tr></thead><tbody>'+
  body+'</tbody></table></div><script>'+
  'const get=id=>document.getElementById(id),rows=[...document.querySelectorAll("tbody tr")];'+
  'function filter(){const k=get("kind").value,m=get("game").value,q=get("query").value.trim();let n=0;'+
  'for(const row of rows){row.hidden=!!((k&&!row.dataset.kind.split(" ").includes(k))||(m&&m!==row.dataset.game)||!row.textContent.includes(q));if(!row.hidden)n++}'+
  'get("count").textContent=n+" 条";get("grid").scrollTop=0}document.querySelector("nav").addEventListener("input",filter);filter();</script></body></html>';
writeFileSync('.work/quality-review.html',html);
console.log({rows:rows.length,games:games.size});
