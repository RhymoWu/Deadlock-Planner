import {trendChart} from './knowledge/chart.mjs';
const $=q=>document.querySelector(q);
const {send,listen}=window.planner;
const init=await send('init');
const {items,heroes,cases,rounds,version,statsWindow}=init;
const byHero=Object.fromEntries(heroes.map(h=>[h.id,h]));
const title={sample:'实战回放  /  内置样例',demo:'战术演练  /  子弹爆发',negative:'对照演练  /  仅击杀领先',draft:'乱斗演练  /  模拟发牌',manual:'手动乱斗',archive:'本机回放',live:'API 监听'};
const types={weapon:'武器',vitality:'活力',spirit:'元灵'};
const stages=['0–9 分钟','9–20 分钟','20–30 分钟','30 分钟后'];
const fields=['英雄','统计','局势','构筑','意愿','操作'];
const tabs=['对局','采集与回放','街头乱斗','知识库','执行记录','设置','AI 教练策略'];
const names=ids=>ids?.map(id=>items[id]?.name??'#'+(id??'?')).join(' → ')||'—';
let v=init.state,tab=0,heroId=20,itemId=1378931225,query='',book='hero',timer;
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const fmt=n=>Number.isFinite(n)?n.toLocaleString('en-US'):'—';
const time=n=>n==null?'—:—':[Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');
const btn=(text,a,x='',cls='')=>`<button class="${cls}" data-act="${a}" data-val="${x}">${text}</button>`;
const opts=(list,val)=>list.map(([k,n])=>`<option value="${k}" ${k==val?'selected':''}>${esc(n)}</option>`).join('');
const itemList=Object.values(items).sort((a,b)=>a.cost-b.cost||a.name.localeCompare(b.name,'zh'));
const heroOptions=heroes.map(h=>[h.id,h.name]);
const current=()=>v.current?.players.find(p=>p.slot===v.slot);
const skillTier=n=>n==null?'未知':n<0?'未解锁':n===0?'已解锁':'强化 '+n;
function toast(msg){clearTimeout(timer);$('#toast').hidden=false;$('#toast').textContent=msg;timer=setTimeout(()=>$('#toast').hidden=true,3100)}
function icon(t){
 const mark={weapon:'M31 14L39 26V45H23V26Z M23 26H39M23 39H39 M14 19L17 29M48 19L45 29M18 46H44',vitality:'M31 12L48 19L45 37L31 50L17 37L14 19Z M31 19V41 M22 29H40 M25 44L31 50L37 44',spirit:'M31 10L35 25L49 31L35 36L31 52L27 36L13 31L27 25Z M18 16L23 21 M44 16L39 21 M18 46L23 41 M44 46L39 41'}[t]??'M12 28L30 12L48 28L30 48Z';
 return `<svg class="emblem" viewBox="0 0 62 62" fill="none" stroke="currentColor"><circle cx="31" cy="31" r="28" opacity=".22"/><circle cx="31" cy="31" r="25" opacity=".48" stroke-dasharray="1 3"/><path stroke-width="2.5" d="${mark}"/></svg>`
}
let question='',task='recommend',events=[],filter='';
const stamp=n=>n?new Date(n).toLocaleString('zh-CN',{hour12:false}):'—';
function collectionStatus(){
 const h=v.health;
 if(!h||!['live','archive'].includes(v.source))return '';
 const cells=[['比赛号',h.matchId??'等待识别'],['转播',h.signal],['本人',h.identity],['比赛时钟',h.clock],['资料',h.kb]];
 const gaps=[['英雄',h.gaps.heroes],['装备',h.gaps.items],['牌面',h.gaps.cards]].filter(([,ids])=>ids.length)
   .map(([name,ids])=>name+' '+ids.map(id=>'#'+(id??'?')).join('、')).join('　');
 const catalog=h.exactCatalog?'精确目录':h.exactCatalog===false?'暂无精确目录':'等待目录';
 return '<section class="collection"><div class="health">'+cells.map(([name,status])=>'<div><small>'+name+'</small><b>'+esc(status)+'</b></div>').join('')+'</div>'+
 '<small>'+esc([h.source,h.version?'客户端 '+h.version:'',catalog,'规则 '+version,h.players+' 人',h.tick!=null?'Tick '+h.tick:'',h.events?'活动物品 '+h.events+' 件':'',h.inventoryCheck,h.reduced].filter(Boolean).join('　·　'))+'</small>'+
 (gaps?'<details><summary>待识别资料 · 原始 ID 已保留</summary><p>'+esc(gaps)+'</p><small>本人背包有未知装备时暂停出装建议，采集继续。资料同步后可在知识库重新绑定。</small></details>':'')+
 (h.fallback?'<details><summary>最近一次转播数据 · 暂停建议</summary>'+h.fallback.players.map(p=>'<p>'+esc([p.slot+' 号位',byHero[p.hero]?.name??p.heroName??'#'+p.hero,'经济 '+fmt(p.net),names(p.rawItems)].join('　'))+'</p>').join('')+'</details>':'')+'</section>'
}
function tile(i){
 return thumbs?.[i.id]?`<img class="itemIcon" src="${thumbs[i.id]}" alt="">`:icon(i.type)
}
function scoreboard(me){
 if(!me||v.current?.mode==='draft')return '';
 const enemies=v.current.players.filter(p=>p.team>0&&me.team>0&&me.team!==p.team);
 const chosen=enemies.find(p=>p.slot===v.focusEnemy?.slot);
 const rival=chosen??(enemies.length===6&&enemies.every(p=>Number.isFinite(p.net))?enemies.reduce((p,q)=>p.net>q.net?p:q):null);
 const name=rival?byHero[rival.hero]?.name??rival.heroName??'#'+rival.hero:'';
 const diff=Number.isFinite(me.net)&&Number.isFinite(rival?.net)?me.net-rival.net:null;
 const signed=n=>(n>0?'+':'')+fmt(n);
 const score=[['个人经济',fmt(me.net)],['击杀 / 死亡 / 助攻',[me.kills,me.deaths,me.assists].map(n=>n??'–').join(' / ')],
   ['我方经济差',signed(v.intel.diff)],[rival?'对比'+(chosen?'关注目标':'敌方最高')+' · '+name:'个人经济差',signed(diff)]];
 return `<div class="statsRow">${score.map(([label,val],i)=>`<div><small>${esc(label)}</small><b class="${i>=2&&val.startsWith('+')?'mint':''}">${val}</b></div>`).join('')}</div>`
}
function investments(me){
 if(v.current?.mode==='draft'||!me.items?.length||me.items.some(id=>!Number.isFinite(items[id]?.cost)))return '';
 const amounts=Object.entries(types).map(([type,name])=>[type,name,me.items.reduce((v,id)=>v+(items[id].type===type?items[id].cost:0),0)]);
 return `<div class="row gearTitle"><b>背包装备 · ${me.items.length}</b><small>按目录价计算 · 目标 4,800</small></div>
 <div class="investments">${amounts.map(([type,name,n])=>`<div class="${type}"><div class="row">${name}<b>${fmt(n)}</b></div><progress aria-label="${name}投入" max="4800" value="${Math.min(4800,n)}"></progress></div>`).join('')}</div>`
}
function inventory(me){
 const gear=me.items?.map(id=>items[id]?btn(tile(items[id])+esc(items[id].name),'item',id,'chip'):'<span class="chip">'+esc(me.itemLabels?.[id]??'待识别装备')+' #'+esc(id)+'</span>').join('');
 const events=me.eventItems?.length?'<details><summary>活动物品 '+me.eventItems.length+' 件 · 单独记录</summary><p>'+me.eventItems.map(id=>esc(me.itemLabels?.[id]??'活动物品')+' #'+esc(id)).join('、')+'</p></details>':'';
 return investments(me)+'<div class="wrap inventory">'+(gear||(me.items?'背包为空':'暂无背包数据'))+'</div>'+events
}

function routes(){
 const a=v.agent,d=v.decisions,me=current(),h=byHero[me?.hero],draft=v.current?.mode==='draft';
 const choices=draft?[['draft','乱斗三选一']]:[['recommend','出装路线'],['skill','技能方向']];
 if(draft&&['skill','recommend'].includes(task))task='draft';
 if(!draft&&task==='draft')task='recommend';
 const ready=v.hasKey&&v.settings.agentConsent;
 const main=draft?d.draft:d.build;
 const plans=main?.routes??(main?[{steps:[main.itemId]}]:[]);
 const kb=v.knowledge;
 const q=a.clarification;
 return `<section class="console">${heading('eye',draft?'乱斗选牌':'对局教练','<small>'+esc(!ready?(!v.hasKey?'未配置密钥':'等待授权'):a.message||(v.settings.auto&&v.source==='live'?'自动建议已开启':'手动查询'))+'</small>')}
 <div class="row ask"><select id="task" aria-label="任务">${opts([...choices,['qa','知识问答'],['update','检查更新']],task)}</select>
 <input class="grow" id="question" aria-label="玩家目标" maxlength="260" placeholder="${({recommend:'不新增主动装，下一件如何应对敌方枪手？',skill:'下一级强化哪个技能能更快清线？',qa:'疾速不怠需要哪些组件？',draft:'这轮优先护甲和续航',update:'检查客户端版本与最新官方公告'})[task]}" value="${esc(question)}">
 ${a.busy?btn('取消','cancel'):ready?btn('发送','ask','','primary'):btn('配置 AI','tab',5,'primary')}</div>

 ${v.noActive?'<div class="callout">本局限制 · 禁止新增主动装备　'+btn('解除限制','releaseConstraint','','plain')+'</div>':''}
 ${q?'<div class="callout" id="pendingAnswer"><div class="row"><b>'+esc(q.prompt)+'</b><small id="remaining">'+remaining(q)+'</small></div><div class="wrap">'+
   [...q.choices,'不回答'].map((x,i)=>btn(esc(x),'clarify',esc(JSON.stringify({runId:q.runId,questionId:q.questionId,index:i===q.choices.length?-1:i})),i===q.choices.length?'plain':'')).join('')+'</div></div>':''}
 ${a.answer?'<div class="callout">'+esc(a.answer)+'</div>'+a.evidence.map(r=>'<details><summary>'+esc(r.name??r.field)+'</summary>'+esc(r.excerpt)+'<p>'+esc(r.evidenceId)+'</p></details>').join(''):''}
 <div class="row"><small>${esc(v.goal||(draft?'本轮三选一':'标准模式 · '+(v.settings.passive?'偏好被动装备':'出装与加点')))}　·　${fmt((['qa','update'].includes(task)||!me?v.daily:v.ledger).calls)} / ${fmt(v.settings.calls)} 请求</small>${btn('执行记录 ↗','tab',4,'plain')}</div></section>
 ${v.current?.version&&v.current.version!==version?'<div class="callout">对局 '+v.current.version+'　·　资料 '+version+'　·　跨版本数值待核实</div>':''}
 ${main?`<section><div class="row"><h2>${esc(main.objective)}</h2><small>AI · ${stamp(main.generatedAt)}</small></div>
 <div class="cards">${plans.map((p,k)=>{
   const i=items[p.steps[0]];
   return `<article class="card ${i.type} ${k?'':'best'}"><div class="row"><small>${draft?['左侧','中间','右侧'][main.cardIndex]:'推荐度 '+(main.weights?.[k]??100)+'%'}</small><span class="tag">${i.active?'主动':'被动'}</span></div>
   <div class="row face">${tile(i)}<h2>${esc(i.name)}</h2></div><p>${p.steps.length>1?esc(names(p.steps)):types[i.type]+' · T'+i.tier+'　'+fmt(i.cost)+' 灵魂'}</p>
   <div class="foot">${btn('详情','item',i.id,'plain')}${v.settings.memory?btn('偏好','like',i.id,'plain')+btn('少推','dislike',i.id,'plain'):''}</div></article>`
 }).join('')}</div><b>${esc(main.reason)}</b><p>${esc(main.limitations.join(' · '))}${draft?'　仅限当前牌面':''}</p></section>`:''}
 ${draft?'<section><h2>当前牌面</h2><p>'+esc(names(v.current.draft?.cards))+'</p>'+btn('录入新牌面','tab',2)+'</section>':''}
 ${h?`<section>${heading('gear','技能与背包',btn('确认交火与技能点','evidence'))}
 <div class="skills">${h.skills.map((s,k)=>'<div class="'+(d.skill?.slot===k?'pick':'')+'"><strong>'+(k+1)+'</strong><span>'+esc(s.name)+'<small>'+skillTier(me.levels?.[k])+'</small></span></div>').join('')}</div>
 ${d.skill&&d.skill.reason!==main?.reason?'<p>'+esc(d.skill.reason)+' · '+esc(d.skill.limitations.join(' '))+'</p>':''}
 ${inventory(me)}
 <small>${esc(v.intel.threats.map(x=>x.title).join(' / ')||'未确认交火')}　·　${esc(v.diff?.filter(t=>t!=='初次观测').join('、')||'已解锁 '+(me.levels?.length===4&&me.levels.every(Number.isInteger)?me.levels.filter(n=>n>=0).length:'—')+' / 4 个技能')}</small></section>`:me?'<section><h2>英雄资料待同步 · #'+esc(me.hero)+'</h2>'+inventory(me)+'</section>':''}
 <section class="row"><div><small>本机 ${kb.clientVersion??'未知'}　/　当前资料 ${version}</small><h2>${esc(kb.latestNotice||(v.settings.publicSync?'官方公告尚未核实':'公开资料同步已关闭'))}</h2></div>${btn('知识与更新','tab',3)}</section>`
}
function roster(){
 const r=v.intel,players=v.current?.players??[];
 const teams=[...new Set(players.map(x=>x.team))];
 const watched=r?.watch?.map(p=>p.slot)??[],allies=r?.allies?.map(p=>p.slot)??[];
 return `<section class="roster">${heading('team','双方阵容','<small>'+players.length+' / 12</small>')}
 ${current()?.team>0?'<label>重点敌人<select id="focusEnemy">'+opts([[0,'自动关注'],...players.filter(p=>p.team>0&&p.team!==current().team).map(p=>[p.slot,byHero[p.hero]?.name??'未知英雄 '+p.slot])],v.focusEnemy?.slot??0)+'</select></label>':''}
 ${teams.map((t,j)=>`<div class="team t${j}"><div class="row"><b>${t==null?'未分队':!current()?'阵营 '+t:current().team===t?'我方':'敌方'}</b><small>击杀 / 死亡 / 助攻　　　经济</small></div>
 ${players.filter(x=>x.team===t).map(p=>`<button class="player ${p.slot===v.slot?'selected':''}" data-act="select" data-val="${p.slot}" title="等级 ${p.level??'—'}　${esc(names(p.items))}">
 <span>${String(p.slot).padStart(2,'0')}</span><b>${esc(byHero[p.hero]?.name??p.heroName??'#'+p.hero)}${watched.includes(p.slot)||allies.includes(p.slot)?' ◆':''}</b><span>${p.kills??'–'} / ${p.deaths??'–'} / ${p.assists??'–'}</span><span>${fmt(p.net)}</span></button>`).join('')}</div>`).join('')}
 <small>点击英雄切换视角，关注敌人只影响分析。</small></section>`
}
function match(){
 const me=current();
 return `<div class="row strip mast"><div><small class="mint">${title[v.source]} ${esc(v.label)}</small><h1>${esc(byHero[me?.hero]?.name??me?.heroName??(me?'英雄 #'+me.hero:'等待对局'))} <span>${v.current?.mode==='draft'?'街头乱斗':v.current?'标准模式':''}　${me?.level?'Lv. '+me.level:''}</span></h1></div>
 <div class="grow"></div>${v.length>1?`<div class="play"><div class="row">${btn('‹','seek',v.index-1)}${btn(v.playing?'暂停':'播放','play')}${btn('›','seek',v.index+1)}<input aria-label="时间线" type="range" id="seek" min="0" max="${v.length-1}" value="${v.index}"><strong>${time(v.current.sec)}</strong></div><small>${v.index+1} / ${v.length}　逐帧回放　${v.source==='sample'?'历史转播 · 赛后名册补阵营':'合成或本地数据'}</small></div>`:`<div>${time(v.current?.sec)}<small> ${esc(v.liveStatus)} ${v.current?.at?' · '+Math.max(0,Math.floor((Date.now()-v.current.at)/1000))+' 秒前接收':''}</small></div>`}
 ${btn('切换来源','tab',1)}</div>${collectionStatus()}<div class="layout"><div>${scoreboard(me)}${routes()}</div>${v.current?.mode==='draft'?'<section><h2>选择方式</h2><p>保留原始位置。模型只可选择本轮三张牌中的一张。手动牌面 20 秒后失效。</p></section>':roster()}</div>`
}
function sources(){
 return `<h1>采集与回放</h1>${collectionStatus()}<div class="two"><section><small class="mint">LIVE　/　DEADLOCK API</small><h2>监听本机对局</h2>
 <p>${esc(v.liveStatus||'尚未开启')}　${esc(v.label)}</p>
 <p>从新增游戏日志识别比赛号，订阅公开转播和赛后数据。仅在本机核对账号，启动游戏时临时添加 -condebug。</p>
 <div class="wrap">${v.monitoring?btn('停止监听','stop'):btn('开启监听','auto','','primary')+btn('启动游戏并监听','launch')}</div>
 <div class="separator"></div>
 <h2>按比赛号订阅转播</h2><p>输入进行中的比赛号。结算后继续采集约 3 分钟。</p>
 <div class="wrap"><input id="matchid" placeholder="7–11 位比赛号" maxlength="11">${btn('连接','connect')}</div>
 <p>直播只提供延迟参考。请在对局页核对本人英雄和装备。目录或知识库滞后时继续采集。客户端较新时可在托盘临时开启兼容，跨版本数值待核实。断流或标准模式无有效时钟时暂停建议。</p></section>
 <section><small class="mint">OFFLINE　/　离线可用</small><h2>回放与演练</h2>
 ${['sample','demo','negative','draft'].map(k=>btn(title[k]+'　↗','source',k,'wide')).join('')}
 <p>演练使用合成数据。切换来源会停止当前监听。</p>
 <div class="separator"></div><div class="row"><h2>本机转播存档</h2>${btn('查看目录','folder')}</div>
 <div class="wrap">${v.archives.map(x=>btn(x,'archive',x)).join('')||'<small>暂无本机转播存档</small>'}</div>
 ${['archive','sample'].includes(v.source)?'<div class="separator"></div><div class="row"><div><h2>当前回放</h2><small>'+esc(v.source==='sample'?'内置样例':'本机存档')+' · '+fmt(v.length)+' 帧</small></div>'+btn('导出复盘数据','previewReplay')+'</div>':''}</section></div>`
}
function draft(){
 const d=v.current?.draft;
 return `<h1>街头乱斗</h1><section><small class="mint">MANUAL　/　手动录入</small><h2>按游戏中的顺序选择三件装备</h2>
 <p>API 暂未验证自动发牌和重选。每次确认都会生成新发牌序号。真实牌池未知，重选不分配权重。提交将停止标准模式监听。</p>
 <div class="wrap">英雄<select id="hero">${opts(heroOptions,current()?.hero)}</select>
 回合<select id="round">${opts([1,2,3,4,5].map(k=>[k,k]),d?.round)}</select>页<select id="page">${opts([1,2,3].map(k=>[k,k]),d?.page)}</select>剩余重选<select id="roll">${opts([[1,1],[0,0]],d?.rerolls)}</select></div>
 <div class="cards">${['左','中','右'].map((n,k)=>`<div class="card"><h2>${n}侧装备</h2><select id="card${k}"><option value="">选择装备</option>${opts(itemList.map(i=>[i.id,'T'+i.tier+' · '+i.name]),d?.cards[k])}</select></div>`).join('')}</div>
 <p>可选填当前背包。按住 Ctrl 多选，选择下一页前请核对上一页实际获得的装备。</p>
 <select id="draftbag" multiple size="5">${itemList.map(i=>`<option value="${i.id}" ${v.source==='manual'&&current()?.items.includes(i.id)?'selected':''}>${esc(i.name)}</option>`).join('')}</select>
 ${btn('确认牌面','deal','','primary')} ${btn('播放重选示例','source','draft')}</section><section><h2>各回合常规 / 稀有档位</h2>${rounds.map((a,k)=>`<p>第 ${k+1} 回合　　 ${a.map(x=>'T'+x.normal_mod_tier+' / T'+x.rare_mod_tier).join('　　　 ')}</p>`).join('')}</section>`
}
function itemView(i){
 return `<small class="mint">${types[i.type]}　/　T${i.tier}　/　${i.active?'主动':'被动'}</small><h1>${esc(i.name)}　<span>${i.tier<=4?'◈ '+fmt(i.cost):'特殊档位'}</span></h1><p>${esc(i.desc)}</p><div class="wrap">${i.props.map(t=>`<span class="chip">${esc(t)}</span>`).join('')}</div>
 <p>${i.parts.length?'组件　'+esc(names(i.parts)):''} ${i.imbue?'须核对附魔目标':''}</p>
 ${cases.filter(c=>c.item_ids.includes(i.id)).map(entry).join('')}`
}
function entry(c){return `<details><summary>${c.id}　${esc(c.title)}</summary><p>${esc(c.trigger)}</p><b>${esc(c.action)}</b><p>${esc(c.caveat)}</p><small>${c.reference??6913} 策略假设 · 仅供历史参考</small></details>`}
let trendData,thumbs,trendSeq=0;
const images=send('thumbs').then(data=>thumbs=data||{}).catch(()=>thumbs={});
const filters={against:false,sort:'sample',min:200,type:''};
async function drawTrends(){
 const host=$('#trendHost');
 if(!host)return;
 const id=Number(host.dataset.hero),seq=++trendSeq;
 if(!thumbs)await images;
 if(seq!==trendSeq)return;
 if(!trendData||trendData.hero!==id||trendData.end!==v.trends?.end){
   const data=await send('trends',id);
   if(seq!==trendSeq)return;
   trendData=data
 }
 if(!trendData){host.textContent='统计资料暂不可用';return}
 host.innerHTML=trendChart(trendData,items,thumbs,cases,filters,v.trends??{})
}
function inspectPoint(e){
 const g=e.target.closest('[data-trend-item]');
 if(!g||!$('#trendTip'))return;
 $('#trendTip').textContent=g.getAttribute('aria-label')
}
document.addEventListener('mouseover',inspectPoint);
document.addEventListener('focusin',inspectPoint);
document.addEventListener('click',e=>{
 const g=e.target.closest('[data-trend-item]');
 if(g)act('item',g.dataset.trendItem)
});
function heroView(h){
 return `<small class="mint">${esc(h.gun)}　/　${esc(h.role)}</small><h1>${esc(h.name)}</h1><div id="trendHost" data-hero="${h.id}">读取装备统计…</div><p>${esc(h.style)}</p>
 <div class="wrap">基础生命 ${h.stats.max_health}　耐力 ${h.stats.stamina}　移动速度 ${h.stats.max_move_speed}　重击 ${h.stats.heavy_melee_damage}</div>
 ${h.skills.map((s,k)=>`<details><summary>${k+1}　${esc(s.name)}</summary><p>${esc(s.desc)}</p><p>${esc(s.props.join('　'))}</p>${s.upgrades?.map((u,j)=>`<p>强化 ${j+1}　${esc(u)}</p>`).join('')??''}</details>`).join('')}
 <h2>各阶段常见装备</h2><p>按阶段购买占比排列，显示调整胜率和样本量。${statsWindow?statsWindow.map(n=>new Date(n*1000).toISOString().slice(0,10)).join(' 至 ')+' UTC，跨版本统计':'本版暂无统计'}</p>
 ${h.phases.map((a,n)=>`<details><summary>${stages[n]}　${Object.keys(a).length} 件</summary>${Object.entries(a).sort((a,b)=>b[1].pick-a[1].pick).map(([id,f])=>`<div class="row">${btn(esc(items[id].name),'item',id,'plain')}<span>${f.pick}% 购买　 ${f.rate}% 胜率　 ${fmt(f.samples)} 样本</span></div>`).join('')}</details>`).join('')}
 <h2>相关战术</h2>${cases.filter(c=>c.targets.includes(h.id)).map(entry).join('')||'<p>尚无专项核验记录。</p>'}`
}
function bookList(){
 return (book==='hero'?heroes:itemList).filter(x=>[x.name,...x.aliases??[]].some(n=>n.toLowerCase().includes(query.toLowerCase()))).map(x=>btn(esc(x.name),'read',x.id,'wide '+(x.id===(book==='hero'?heroId:itemId)?'active':''))).join('')
}
function library(){
 return `<div class="row"><h1>知识库</h1><small>DEADLOCK API　/　版本 ${version}　·　${heroes.length} 英雄　${heroes.length*4} 技能　${itemList.length} 装备</small></div><details class="syncDetails"><summary>版本与同步　·　${v.settings.publicSync?'已开启公开同步':'使用本地统计，展开设置同步'}</summary>${versionView()}</details>
 <div class="library"><section><div class="wrap">${btn('英雄','book','hero')}${btn('装备','book','item')}${btn('战术','book','case')}</div><input id="search" value="${esc(query)}" placeholder="中文名、别名或内部名"><div id="list">${bookList()}</div></section>
 <section>${book==='case'?'<h2>历史局势</h2>'+cases.map(entry).join(''):book==='hero'?heroView(byHero[heroId]??heroes[0]):itemView(items[itemId]??itemList[0])}</section></div>`
}
function versionView(){
 const k=v.knowledge,j=k.job??{};
 const labels={checking:'检查公告',downloading:'正在下载',indexing:'构建索引',validating:'校验中',published:'新对局可用',unchanged:'资源未变化',disabled:'公开同步已关闭',rolled_back:'已回滚',waiting_assets:'等待精确目录',quarantined:'异常包已隔离',retry:'稍后重试',unknown_client:'未识别本机版本'};
 return `<section><div class="row"><h2>${esc(labels[k.status]??k.status)}</h2><small>上次公告核实　${stamp(k.checkedAt)}</small></div>
 <p>本机　${k.clientVersion??'未检测'}　　 可用　${esc(k.activeKnowledgeId)}　　 本次绑定　${esc(v.knowledgeId)}</p>
 <div class="wrap">${v.settings.publicSync?btn('立即检查','sync','','primary'):btn('同步设置','tab',5)}${btn('重新绑定资料','refreshKB')}${btn('回滚上次发布','rollback')}</div>
 ${k.error?'<p>'+esc(k.error)+'　重试时间 '+stamp(k.nextRetryAt)+'</p>':''}
 <p>Steam 公告 ${k.sources?.steam==='ok'?'已核实':'未核实'}　·　论坛 ${k.sources?.forum==='ok'?'已核实':'未核实'}　·　公告日期不代表客户端版本号</p>
 <details><summary>更新任务与差异</summary><pre>${esc(JSON.stringify(j,null,2))}</pre></details>
 ${k.patches.length?k.patches.slice(0,6).map(n=>'<details><summary>'+(n.source==='steam'?'Steam':'论坛')+' · '+esc(n.title)+' · '+esc(n.date)+'</summary><p>'+esc(n.body)+'</p><small>'+esc(n.link)+'</small></details>').join(''):'<small>未核实官方公告。资料按对局固定，重新绑定会清除当前建议。</small>'}</section>`
}
function knowledgeSummary(rows){
 const info=rows.find(r=>r.event==='knowledge.delivered');
 if(!info)return '';
 const searches=rows.filter(r=>r.event==='tool.started'&&['get_item_statistics','search_item_knowledge'].includes(r.tool));
 const returned=rows.filter(r=>r.event==='knowledge.returned').flatMap(r=>r.keys);
 const cited=rows.find(r=>r.event==='live.evidence')?.hits.filter(h=>returned.includes(h.evidenceId))??[];
 const opponents=info.opponents.map(p=>p.hero+'（'+p.basis+'）'+p.rows+' 条').join('、');
 const first=rows.find(r=>r.event==='purchase.checked')?.routes[0];
 const checked=first?first.item+'　'+Object.keys(first.before).map(k=>k+' '+first.before[k]+' → '+first.after[k]).join(' · ')+(first.consumed.length?'　消耗 '+first.consumed.join('、'):''):'';
 const refs=cited.map(h=>h.evidenceId+' '+(h.name||h.excerpt)).join('、');
 return `<p><b>已发送给 AI</b>　${esc(info.hero)} · 装备 ${info.items} · 技能 ${info.skills} · 阶段统计 ${info.phaseRows} · 常用装备 ${info.popular} · 反制案例 ${info.cases}
 ${opponents?'<br>对阵统计　'+esc(opponents):''}<br><b>主动查询</b>　${searches.length} 次 · 回传 ${returned.length} 条 · 校验通过的方案引用 ${cited.length} 条
 ${refs?'<br>'+esc(refs):''}${checked?'<br><b>首选投入核算</b>　'+esc(checked):''}</p>`
}
function comparisonSummary(rows){
 const event=rows.find(r=>r.event==='recommendation.compared');
 const decision=rows.find(r=>r.event==='decision.published')?.decision;
 if(!event||!decision?.routes||event.comparisons.length!==decision.routes.length-1)return '';
 const labels=decision.routes.map((r,i)=>(items[r.steps[0]]?.name??'#'+r.steps[0])+' '+decision.weights[i]+'%');
 return '<details><summary>推荐度对比　'+esc(labels.join(' / '))+'</summary><p>依次为交火、发育和装备配合。正数偏向前一件，负数偏向后一件。'+
 event.comparisons.map((pair,i)=>'<br>'+esc(labels[i].split(' ')[0]+' 对 '+labels[i+1].split(' ')[0]+'　'+pair.map(n=>n>0?'+'+n:n).join(' / '))).join('')+'</p></details>'
}
function timeline(){
 const map=new Map();
 for(const e of events){if(!map.has(e.runId))map.set(e.runId,[]);map.get(e.runId).unshift(e)}
 return [...map].filter(([id,rows])=>JSON.stringify(rows).toLowerCase().includes(filter.toLowerCase())).map(([id,rows],k)=>{
   const first=rows[0],end=rows.find(x=>x.event==='run.ended'),adapt=rows.find(x=>x.event==='plan.adapted');
   return `<section><div class="row"><h2>${esc(first.task)}　·　${esc(end?.code||'进行中')}</h2><small>${stamp(first.at)}　${esc(id)}</small></div>
   <p>${esc(first.question)}　·　${esc(first.knowledgeId)}　·　${esc(first.model)}　${first.engine==='graph'?'LangGraph　':first.fallback?'启动超时或失败，已回退　':''}${end?.elapsedMs??'—'} ms</p>
   ${adapt?'<p>本轮参考 '+adapt.itemHints+' 条装备偏好、'+adapt.skillHints+' 条技能偏好'+(adapt.retained||adapt.additions?' · 保留 '+adapt.retained+' 件，补选 '+adapt.additions+' 件':'')+'</p>':''}
   ${knowledgeSummary(rows)}${comparisonSummary(rows)}
   ${rows.map(r=>'<details><summary>+'+(r.elapsedMs??'—')+' ms　'+esc(r.event)+'　'+esc(r.tool??r.code)+'</summary><pre>'+esc(JSON.stringify(r,null,2))+'</pre></details>').join('')}</section>`
 }).join('')||'<section><h2>暂无匹配记录</h2><p>自动建议和手动查询的装备依据、用量与耗时会记录在这里。</p></section>'
}
function trace(){
 return `<div class="row"><h1>执行记录</h1><div class="wrap"><input id="filter" value="${esc(filter)}" placeholder="运行 ID、任务、版本或错误">${btn('刷新','reloadTrace')}${btn('导出脱敏 JSON','export')}${btn('清空','clearTrace')}</div></div>
 <p>显示最近 1,500 条事件，保留 7 天或约 100 MiB。导出仅含匿名运行序号、步骤、状态与用量，不含问答原文。文件只保存在本机。</p><div id="timeline">${timeline()}</div>`
}
function setting(k,n,list){
 return `<label>${n}<select data-setting="${k}">${opts(list,v.settings[k])}</select></label>`
}
function check(k,n,disabled=false){return `<label><span>${n}</span><input type="checkbox" data-setting="${k}" ${disabled?'disabled':''} ${v.settings[k]?'checked':''}></label>`}

let coachInfo,editor,selectedHero,dirty=false;
function strategyPage(){
 const {ruleLimits,principles,warning,locked,roleLabels,defaultRoles}=coachInfo;
 const heroesForRules=heroOptions.slice().sort((a,b)=>a[1].localeCompare(b[1],'zh'));
 for(const id of new Set([...Object.keys(editor.heroes),...Object.keys(editor.roles??{})]))if(!byHero[id])heroesForRules.push([id,'待同步英雄 #'+id]);
 const field=(id,label,text,example)=>`<div class="policyField">
  <div class="row"><label for="rule-${id}">${label}</label><small id="count-${id}">${text.length} / ${ruleLimits[id]}</small></div>
  <textarea id="rule-${id}" data-rule="${id}" maxlength="${ruleLimits[id]}" placeholder="${esc(example)}">${esc(text)}</textarea></div>`;
 return `<div class="row policyTitle"><div><h1>AI 教练策略</h1><small>标准模式　/　出装与加点</small></div>
 <div class="wrap"><small id="saveStatus" role="status">${dirty?'有未保存的修改':warning?'请检查策略文件':'已与本机同步'}</small>
 ${btn('撤销修改','discardRules')}${locked?'':btn('保存策略','saveRules','','primary')}</div></div>
 ${warning?'<p class="callout">'+esc(warning)+'</p>':''}
 <div class="policyGrid"><section class="policyForm">
 <fieldset ${locked?'disabled':''}><div class="row"><h2>我的策略</h2><label class="mint">启用自定义规则<input id="ruleEnabled" type="checkbox" ${editor.enabled?'checked':''}></label></div>
 ${field('general','通用出装规则',editor.general,'前期优先购买核心装组件，留一个空位应对敌方强控。')}
 ${field('personal','个人偏好',editor.personal,'主动装已占两格时，优先被动装。')}
 <div class="row heroBar"><h2>英雄专属规则</h2><select aria-label="选择英雄" id="ruleHero">${opts(heroesForRules.map(([id,n])=>[id,n+(editor.heroes[id]||editor.roles?.[id]?'　•':'')]),selectedHero)}</select></div>
 <div class="row"><label for="rulePosition">本英雄定位</label><select id="rulePosition">${opts([['auto','自动 · '+(roleLabels[defaultRoles[selectedHero]]??'副输出')],...Object.entries(roleLabels)],editor.roles?.[selectedHero]??'auto')}</select></div>
 <small>主力输出优先发育，限制高价辅助装与连续购买。前排和辅助可承担更多保护任务。</small>
 ${field('hero','仅在使用该英雄时生效',editor.heroes[selectedHero]??'','优先强化清线技能。武器流不强求元灵投入达到 4,800。')}
 <small>切换英雄会保留草稿。保存时一并写入所有修改，清空某项可移除该规则。</small></fieldset>
 </section><aside><section class="policyGuide"><div class="row"><h2>内置出装原则</h2><small class="mint">随版本更新</small></div>
 <p class="guideOrder"><b>本次目标</b>　›　英雄规则　›　个人偏好　›　通用规则　›　内置原则<span>禁用条件始终生效。</span></p>
 ${principles.map(([title,body],i)=>'<details '+(i===0?'open':'')+'><summary>'+esc(title)+'</summary><p>'+esc(body)+'</p></details>').join('')}
 </section><section class="policyNote"><h2>保存与外发</h2><p>自定义规则保存在本机，所有档案共用，升级安装目录时保留。只在已授权的标准模式任务中发送通用规则、个人偏好和当前英雄规则。请勿填写密钥或个人信息。</p>
 <small>本机应用数据目录 · coach-strategy.json</small></section></aside></div>`
}
function updateDraft(target){
 const k=target.dataset.rule;
 if(k){
   if(k==='hero'){
     if(target.value)editor.heroes[selectedHero]=target.value;
     else delete editor.heroes[selectedHero]
   }else editor[k]=target.value;
   $('#count-'+k).textContent=target.value.length+' / '+coachInfo.ruleLimits[k]
 }else if(target.id==='rulePosition'){
   editor.roles??={};
   if(target.value==='auto')delete editor.roles[selectedHero];
   else editor.roles[selectedHero]=target.value
 }else if(target.id==='ruleEnabled')editor.enabled=target.checked;
 else return;
 dirty=true;$('#saveStatus').textContent='有未保存的修改'
}

function statusDot(label,on){
 return `<span class="signal ${on?'on':''}">${label} ${on?'已开启':'未开启'}</span>`
}
function heading(symbol,name,extra=''){
 const paths={
  key:'M15 15a6 6 0 1 0-6-6 6 6 0 0 0 6 6ZM11 13l-8 8M6 18l2 2M16 8h.1',
  meter:'M4 19a10 10 0 1 1 16 0H4ZM12 14l5-6M5 12h1M18 12h1M12 5v1',
  hud:'M3 4h18v14H3ZM8 21h8M12 18v3M13 7h5v5h-5Z',
  user:'M6 21H3a9 8 0 0 1 18 0H6ZM12 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Z',
  gear:'M4 9l8-6 8 6v11H4ZM8 20v-8h8v8M4 9h16',
  eye:'M1 12Q12-3 23 12 12 27 1 12ZM16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  team:'M2 5h7l3 5 3-5h7L12 21ZM12 10v11M2 5l10 11L22 5'
 };
 return `<div class="row groupHead"><h2><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[symbol]}"/></svg>${name}</h2>${extra}</div>`
}
function budgets(){
 const {ledger,daily,settings:s}=v;
 const usage=(label,book,key)=>`<div class="usage"><div class="row"><span>${label}</span><span><b>${fmt(book[key])}</b> / ${fmt(s[key])}</span></div><progress aria-label="${label}" max="${s[key]}" value="${book[key]}"></progress></div>`;
 return `<div class="usageGrid">${usage('对局请求',ledger,'calls')}${usage('对局 Token',ledger,'tokens')}${usage('今日问答',daily,'calls')}${usage('问答 Token',daily,'tokens')}</div>
 ${ledger.pending||daily.pending?`<small>待对账 ${fmt(ledger.pending+daily.pending)} 次，暂计预估用量。</small>`:''}`
}
function settings(){
 const s=v.settings,ready=v.hasKey&&s.agentConsent;
 const keyState=v.hasKey?(v.remember?'本机加密保存':'仅本次使用'):'未配置密钥';
 const provider=s.provider==='deepseek'?'api.deepseek.com/chat/completions':'api.openai.com/v1/chat/completions';
 return `<div class="mast settingsHead"><div><h1>设置</h1><div class="signals">${statusDot('AI 授权',s.agentConsent)}${statusDot('自动建议',ready&&s.auto)}${statusDot('悬浮窗',v.overlay)}</div></div></div>
 <div class="settingsGrid">
 <section class="access">${heading('key','模型与授权',`<small class="${v.hasKey?'mint':''}">${keyState}</small>`)}
 ${setting('provider','模型服务',[['deepseek','DeepSeek V4 Flash'],['openai','OpenAI GPT-4.1 mini']])}
 <div class="row credentials"><input id="key" type="password" aria-label="API 密钥" maxlength="512" placeholder="${v.hasKey?'输入新密钥以替换':'输入 API 密钥'}" autocomplete="off">
 ${btn('使用密钥','key','','primary')}${v.hasKey?btn('删除密钥','deleteKey'):''}</div>
 <label>使用当前 Windows 账户加密保存<input type="checkbox" id="remember" ${v.remember?'checked':''}></label>
 <details><summary>连接地址与密钥管理</summary><p>HTTPS · ${provider}<br>更换服务商会清除本机密钥和授权。同一服务商更换密钥保留授权。删除本机密钥后，服务商端的密钥仍有效。</p></details>
 <div class="privacy">出装和加点会发送问题、版本、临时槽位、英雄、时钟、经济、战绩、装备、技能、交火确认、工具结果、已授权的偏好和策略。问答和更新不读取背包与偏好。请勿输入私人信息。费用按服务商实际用量结算。</div>
 ${check('agentConsent','同意以上数据外发与费用，启用 AI 建议')}
 ${check('auto','自动推荐出装、加点和乱斗选牌',!ready&&!s.auto)}
 <small>${ready?'装备或技能变化时重算，建议满 90 秒后刷新。':'配置密钥并授权后，可开启自动建议。'}</small>
 ${setting('autoEngine','局内自动推荐',[['graph','LangGraph · 实时'],['v2','2.0 · JavaScript'],['legacy','原有流程']])}
 ${setting('engine','手动出装',[['graph','LangGraph · 可续答'],['v2','2.0 · JavaScript'],['legacy','原有流程']])}
 <small>自动推荐无需回答。网络异常时最多重试一次，计入用量。切换会结束当前任务。</small></section>
 <section class="limits">${heading('meter','用量与上限',btn('执行记录 ↗','tab',4,'plain'))}
 <div id="usage">${budgets()}</div>
 ${setting('calls','请求上限',[1,5,10,24,48,96,240,480].map(n=>[n,fmt(n)+' 次']))}
 ${setting('tokens','Token 上限',[4000,12000,24000,48000,96000,192000,384000,960000,1920000].map(n=>[n,fmt(n)]))}
 <small>对局按场计，非对局任务按日计。一次建议最多 8 轮付费请求，问答 4 轮，更新 3 轮。提高上限可能增加费用。</small></section>
 <section class="displayPrefs">${heading('hud','游戏内显示',btn(v.overlay?'关闭悬浮窗':'开启悬浮窗','overlay'))}
 <p>右上角显示三件候选、加点和理由。左侧推荐度最高，百分比来自交火、发育和配合三项对比，不能当作胜率。转播有延迟，建议使用无边框窗口。</p>
 <div class="row keyline">游戏前台置顶自检<kbd>Alt + Shift + P</kbd></div>
 <small id="windowStatus">${esc(v.windowStatus)} · ${esc(v.liveStatus)}</small>
 <small>自检可见但没有比赛号时，可用托盘的「通过 Steam 启动游戏」开启日志，或在 Steam 启动选项添加 -condebug。</small>
 <div class="row keyline">切换悬浮窗<kbd>Alt + Shift + B</kbd></div>
 <div class="row keyline">英雄、模式与乱斗牌面<kbd>Alt + Shift + H</kbd></div>
 ${check('publicSync','允许同步公开资料')}
 <small>从 Steam、官方论坛和 Deadlock API 获取公告、版本目录与近 7 日装备统计。仅查询公开资料及本机版本，不发送对局。</small></section>
 <section class="prefs">${heading('user','操作与偏好',btn('AI 教练策略 ↗','tab',6,'plain'))}
 ${setting('profile','本地档案',[[1,'档案 A'],[2,'档案 B'],[3,'档案 C']])}
 ${setting('style','偏好玩法',[['none','跟随英雄'],['melee','近战冲锋'],['weapon','武器射击'],['spirit','元灵输出'],['vitality','生存防护']])}
 ${setting('execution','主动装熟练度',[['normal','一般'],['easy','熟练'],['hard','容易错过时机']])}
 ${check('passive','尽量少用主动装备')}
 ${check('localLearning','在本机学习我的出装、加点和赞踩')}
 <small>${v.learning.failed?'本地记忆库不可用，本次推荐仍可正常使用。':'已结算 '+v.learning.matches+' 局 · '+v.learning.votes+' 条赞踩'+(v.learning.pending?' · 有对局待结算':'')}<br>标准局确认本人后学习。按 Esc 显示光标，点踩会补选并重算，可能消耗模型额度。</small>
 ${check('memory','允许模型参考偏好摘要和已有反馈')}
 <small>开启后同时启用本地学习。自动推荐仅参考当前英雄和阶段的偏好，不发送记忆库文件。</small>
 <div class="wrap">${v.votes.map(e=>`<span class="chip">${esc(byHero[e.hero]?.name)} · ${esc(items[e.id]?.name)} ${e.vote>0?'＋':'－'}</span>`).join('')}</div>
 <div class="row">${btn('撤销上次反馈','undo')}${btn('重置当前档案','erase','','plain')}</div></section></div>`
}
const remaining=q=>'剩余 '+Math.max(0,Math.ceil((q.expiresAt-Date.now())/1000))+' 秒';
setInterval(()=>{
 const el=$('#remaining');
 if(el&&v.agent.clarification)el.textContent=remaining(v.agent.clarification)
},500);
function render(){
 const y=window.scrollY;
 $('#main').dataset.tab=tab;
 $('#hud').setAttribute('aria-pressed',String(!!v.overlay));
 $('#tabs').innerHTML=tabs.map((n,k)=>btn(n,'tab',k,tab===k?'active':'')).join('');
 $('#hud').textContent=v.overlay?'关闭悬浮窗':'开启悬浮窗';
 $('#main').innerHTML=[match,sources,draft,library,trace,settings,strategyPage][tab]();
 if(tab===3)drawTrends();
 window.scrollTo(0,y)
}
function modal(html){
 $('#detail').innerHTML=`<div class="row"><small>PLANNER　/　${version}</small>${btn('关闭','close')}</div>`+html;
 $('#detail').showModal()
}
function evidence(){
 if(v.playing)send('pause');
 const intel=v.intel;
 modal(`<h2>确认本次交火</h2><p>只勾选你已确认满足的条件，最多三项。90 秒后清除。历史案例仅供对照，请按实际交火确认。</p>
 ${intel.cases.map(c=>`<label><b>${esc(c.title)}</b><input name="risk" value="${c.id}" type="checkbox" ${intel.threats.some(x=>x.id===c.id)?'checked':''}></label><p>${esc(c.trigger)}</p>`).join('')||'<p>这套阵容暂无匹配的专项策略。</p>'}
 <label>已有有效保护<select id="coverage"><option value="0">未确认</option><option value="0.6">部分覆盖</option><option value="1">已充分覆盖</option></select></label>
 <label>当前剩余技能点（选填）<input id="ap" type="number" min="0" max="30"></label><p>只在已解锁、点数足够时提示箭头。15 秒或技能变化后失效。</p>
 ${btn('保存确认','confirm','','primary')}`)
}
const value=k=>Number($('#'+k).value);
async function act(a,x){
 if(a==='tab'){
   if(v.playing&&+x!==0)send('pause');

   if(+x===6&&!coachInfo){
     coachInfo=await send('strategy');
     if(!coachInfo)return toast('无法读取策略');
     editor=structuredClone(coachInfo.rules);
     selectedHero=byHero[current()?.hero]?current().hero:heroes[0].id
   }
   if(+x===4)events=await send('trace');
   tab=Number(x);render();window.scrollTo(0,0);return
 }
 if(a==='saveRules'||a==='discardRules'){
   if(a==='saveRules'){
     if(!dirty&&!coachInfo.warning)return toast('策略没有变化');
     const snapshot=JSON.stringify(editor);
     const saved=await send('saveStrategy',editor);
     if(!saved)return toast('保存失败，请检查内容和文件权限，勿填写密钥');
     coachInfo.rules=saved;coachInfo.warning='';
     if(JSON.stringify(editor)!==snapshot)return toast('已保存上次提交的内容，仍有新修改待保存');
     toast('策略已保存，下次建议时生效')
   }
   editor=structuredClone(coachInfo.rules);dirty=false;render();return
 }
 if(a==='trendMode'){
   filters.against=x==='against';filters.sort=filters.against?'delta':'sample';drawTrends();return
 }
 if(a==='item'){modal(itemView(items[x]));return}
 if(a==='close')return $('#detail').close();
 if(a==='previewReplay'){
   const data=await send(a);
   if(!data)return toast('请先选择一份有效回放');
   return modal('<h2>导出当前回放</h2>'+data.summary.split('\n').map(line=>'<p>'+esc(line)+'</p>').join('')+
     btn('保存到本机','exportReplay',data.epoch,'primary'))
 }
 if(a==='exportReplay'){x=Number(x);$('#detail').close()}
 if(a==='evidence')return evidence();
 if(a==='read'||a==='book'){
   if(a==='book'){book=x;query=''}else if(book==='hero')heroId=+x;else itemId=+x;
   return render()
 }
 if(a==='confirm'){
   x={ids:[...document.querySelectorAll('[name=risk]:checked')].map(y=>y.value),ap:$('#ap').value===''?null:value('ap'),covered:value('coverage')};
   $('#detail').close()
 }
 if(a==='key'){x={key:$('#key').value.trim(),remember:$('#remember').checked};$('#key').value=''}
 if(a==='erase'&&!window.confirm('清除本档案的所有偏好、长期记忆和反馈？此操作无法撤销。'))return;
 if(a==='like'||a==='dislike'){x={id:+x,vote:a==='like'?1:-1};a='vote'}
 if(a==='seek'||a==='select')x=+x;
 if(a==='auto'||a==='launch'||a==='connect'){
   const id=$('#matchid').value.trim();
   if(a==='connect'&&!/^[1-9]\d{6,10}$/.test(id))return toast('请输入 7 至 11 位比赛号');
   x={mode:a==='connect'?'id':a,id};a='monitor'
 }
 if(a==='deal'){a='draft';x={cards:[0,1,2].map(k=>value('card'+k)),bag:[...$('#draftbag').selectedOptions].map(o=>+o.value),hero:value('hero'),page:value('page'),round:value('round'),rerolls:value('roll')}}
 if(a==='ask')x={question,task};
 if(a==='releaseConstraint')question='';
 if(a==='clarify'){
   x=JSON.parse(x);
   document.querySelectorAll('#pendingAnswer button').forEach(b=>b.disabled=true)
 }
 if(a==='reloadTrace'){events=await send('trace');render();return}
 if(a==='clearTrace'&&!window.confirm('清空所有执行记录？用量账本将保留。'))return;
 if(a==='rollback'&&!window.confirm('回滚到上一份资料？当前对局仍保留原版本。'))return;
 const ok=await send(a,x);
 if(ok==='canceled')return;
 if(a==='export'||a==='exportReplay')return toast(ok?'已保存到本机':'未能导出，请核对回放和保存位置');
 if(!ok&&a==='clarify'){render();return toast('这条提问已失效，请查看当前局面')}
 if(a==='clearTrace'){events=await send('trace');render()}
 if(!ok)return toast('操作未完成，请检查输入、网络或采集状态');
 if(['monitor','draft','source','archive'].includes(a)){tab=0;render();window.scrollTo(0,0)}
 if(['key','deleteKey','vote','undo','erase'].includes(a))toast('本地设置已更新')
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button[data-act]');if(b)act(b.dataset.act,b.dataset.val)
});
document.addEventListener('change',e=>{
 const t=e.target,k=t.dataset.setting;
 if(t.id==='focusEnemy'){act('focusEnemy',+t.value);return}
 if(t.id==='trendSort'||t.id==='trendType'||t.id==='trendMin'){
   filters.sort=$('#trendSort').value;filters.type=$('#trendType').value;filters.min=value('trendMin');drawTrends();return
 }
 if(t.id==='rulePosition'){updateDraft(t);return}
 if(t.id==='ruleHero'){selectedHero=+t.value;render();return}
 if(t.id==='task'){task=t.value;render()}
 if(k)act('settings',{[k]:t.type==='checkbox'?t.checked:['profile','refresh','calls','tokens'].includes(k)?+t.value:t.value});
 if(t.id==='seek')act('seek',t.value)
});
document.addEventListener('input',e=>{
 if(tab===6)updateDraft(e.target);
 if(e.target.id==='question')question=e.target.value;
 if(e.target.id==='filter'){filter=e.target.value;$('#timeline').innerHTML=timeline()}
 if(e.target.id==='search'){query=e.target.value;$('#list').innerHTML=bookList()}
});
document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.dataset.trendItem){e.preventDefault();act('item',e.target.dataset.trendItem);return}if(e.key==='Enter'&&!e.isComposing&&e.target.id==='question'&&!v.agent.busy)act('ask')});
listen(async next=>{
 const prev=v;v=next;
 if(tab===5&&$('#windowStatus'))$('#windowStatus').textContent=[v.windowStatus,v.liveStatus].filter(Boolean).join(' · ');
 if(prev.source!==v.source||prev.label!==v.label||prev.settings.profile!==v.settings.profile)question='';
 if(tab===5&&$('#usage')&&JSON.stringify([prev.ledger,prev.daily])!==JSON.stringify([v.ledger,v.daily]))$('#usage').innerHTML=budgets();
 if(tab===6){
   $('#hud').setAttribute('aria-pressed',String(!!v.overlay));
   $('#hud').textContent=v.overlay?'关闭悬浮窗':'开启悬浮窗';
   return
 }
 if(prev.knowledgeId!==v.knowledgeId){location.reload();return}
 if(tab===4){if(prev.agent.busy!==v.agent.busy){events=await send('trace');render()}return}
 if(tab===1&&JSON.stringify(prev.health)!==JSON.stringify(v.health)){
   const panel=$('.collection');if(panel&&['live','archive'].includes(v.source))panel.outerHTML=collectionStatus();else render()
 }
 if(tab===3&&JSON.stringify(prev.trends)!==JSON.stringify(v.trends)){drawTrends()}
 if(tab===3&&JSON.stringify(prev.knowledge)!==JSON.stringify(v.knowledge)){render();return}
 if(tab===0&&document.activeElement?.id==='question'){
   const field=$('#question'),start=field.selectionStart,end=field.selectionEnd;
   render();$('#question').focus({preventScroll:true});$('#question').setSelectionRange(start,end);return
 }
 if([1,2,3,5].includes(tab)&&v.monitoring===prev.monitoring&&v.overlay===prev.overlay&&v.hasKey===prev.hasKey&&v.remember===prev.remember&&
   JSON.stringify([prev.settings,prev.votes,prev.learning,prev.liveStatus,prev.archives])===JSON.stringify([v.settings,v.votes,v.learning,v.liveStatus,v.archives]))return;
 if(document.activeElement?.id==='seek'&&document.activeElement.matches(':active'))return;
 render()
});
await images;
render()
