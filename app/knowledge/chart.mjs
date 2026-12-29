const clock=sec=>Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
const pct=x=>x.toFixed(1)+'%';
const delta=x=>x===null?'—':(x>0?'+':'')+x.toFixed(2);
const fmt=n=>n.toLocaleString('en-US');
const date=n=>new Date(n*1000).toISOString().slice(0,10);
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const colors={weapon:'#daa45e',spirit:'#c4a3cc',vitality:'#a6bf89'};
const summary=(r,items)=>items[r.id].name+'　'+clock(r.sec)+'　胜率 '+pct(r.rate)+'　样本 '+fmt(r.n);
function scatter(rows,items,icons){
  if(!rows.length)return '<p>筛选范围内暂无可用样本。</p>';
  const points=rows.slice(0,28);
  const left=55,top=19,width=680,height=212;
  const minutes=Math.max(20,Math.ceil(Math.max(...points.map(r=>r.sec))/300)*5);
  const low=Math.floor(Math.min(45,...points.map(r=>r.rate))/5)*5,high=Math.ceil(Math.max(55,...points.map(r=>r.rate))/5)*5;
  const x=m=>left+width*m/minutes,y=r=>top+height*(high-r)/(high-low);
  const parts=[`<svg viewBox="0 0 764 271" aria-label="横轴为平均购买时间，纵轴为购买者胜率" class="trendPlot">
  <rect x="${left}" y="${top}" width="${width}" height="${y(50)-top}" fill="#354738" opacity=".6"/>
  <rect x="${left}" y="${y(50)}" width="${width}" height="${top+height-y(50)}" fill="#463932" opacity=".48"/>`];
  for(let t=0;t<=minutes;t+=minutes>45?10:5)parts.push(`<path d="M${x(t)} ${top}v${height}" stroke="#aec1b026"/><text x="${x(t)}" y="256" text-anchor="middle">${t}分</text>`);
  for(let r=low;r<=high;r+=high-low>40?10:5)parts.push(`<path d="M${left} ${y(r)}h${width}" stroke="${r===50?'#cacaba88':'#aec1b026'}" stroke-dasharray="${r===50?'5 4':'none'}"/><text text-anchor="end" x="44" y="${y(r)+4}">${r}%</text>`);
  const used=[],markers=[];
  for(const r of points){
    const a=x(r.sec/60),b=y(r.rate);
    let cx=a,cy=b;
    // Icons may be nudged apart. A leader marks the true data coordinate.
    for(let k=0;k<800;k++){
      const theta=k*2.4,dist=4*Math.sqrt(k);
      const px=Math.max(left+12,Math.min(left+width-12,a+Math.cos(theta)*dist));
      const py=Math.max(top+11,Math.min(top+height-11,b+Math.sin(theta)*dist));
      if(!used.some(([u,v])=>Math.abs(px-u)<30&&Math.abs(py-v)<30)){cx=px;cy=py;break}
    }
    used.push([cx,cy]);
    const item=items[r.id],color=colors[item.type]??'#ccc',tip=esc(summary(r,items));
    if(Math.hypot(cx-a,cy-b)>12)parts.push(`<path d="M${a} ${b}L${cx} ${cy}" stroke="${color}" opacity=".8"/><circle cx="${a}" cy="${b}" r="2.4" fill="${color}"/>`);
    markers.push(`<g tabindex="0" role="button" data-trend-item="${r.id}" aria-label="${tip}" transform="translate(${cx},${cy})"><title>${tip}</title>
    <rect x="-13" y="-13" width="26" height="26" rx="4" fill="#13201c" stroke="${color}" stroke-width="1.6"/>
    ${icons[r.id]?`<image href="${icons[r.id]}" x="-12" y="-12" width="24" height="24"/>`:`<text text-anchor="middle" y="5">${esc(item.name[0])}</text>`}</g>`)
  }
  return parts.join('')+markers.join('')+'</svg>'
}

export function trendChart(data,items,icons,cases,settings,status){
  const {against,sort,min,type}=settings;
  const source=against?data.against:data.own;
  const list=source.filter(r=>items[r.id]&&r.n>=min&&(!type||items[r.id].type===type));
  list.sort((a,b)=>sort==='time'?a.sec-b.sec:sort==='win'?b.rate-a.rate:sort==='delta'?(b.delta??-101)-(a.delta??-101):b.n-a.n);
  const options=(entries,k)=>entries.map(([key,title])=>`<option value="${key}" ${k===key?'selected':''}>${title}</option>`).join('');
  const risks=cases.filter(c=>c.valid&&c.skill_side!=='ally'&&c.targets.includes(data.hero));
  const heading=against?'对阵该英雄':'使用该英雄';
  return `<div class="trends">
  <div class="row"><h2>装备时机与胜率</h2><div class="modeSwitch">
    <button data-act="trendMode" data-val="own" class="${against?'':'active'}">使用该英雄</button>
    <button data-act="trendMode" data-val="against" class="${against?'active':''}">对阵与反制</button></div></div>
  <div class="trendSource">Deadlock API　·　标准模式　·　${data.start?date(data.start)+' 至 '+date(data.end)+' UTC':'暂无统计'}　${esc(status.error|| (status.busy?'正在更新':''))}</div>
  ${against?`<div class="counters"><b>按机制反制</b>${risks.length?risks.map(c=>`<details><summary>${esc(c.title)}</summary><p>${esc(c.trigger)}</p>${c.item_ids.filter(id=>items[id]).map(id=>`<button class="chip" data-act="item" data-val="${id}">${esc(items[id].name)}</button>`).join('')}<p>${esc(c.action)}</p><small>${esc(c.caveat)}</small></details>`).join(''):'<p>暂无专项机制案例，下方仅列对阵统计。</p>'}</div>`:''}
  <div class="row trendFilters"><select aria-label="统计排序" id="trendSort">${options([['sample','样本从多到少'],['time','购买时间从早到晚'],['win','胜率从高到低'],...(against?[['delta','胜率差从高到低']]:[])],sort)}</select>
  <select aria-label="装备类别" id="trendType">${options([['','全部类别'],['weapon','武器'],['vitality','活力'],['spirit','元灵']],type)}</select>
  <select aria-label="最小样本" id="trendMin">${options([20,200,1000,10000].map(n=>[n,'样本 ≥ '+fmt(n)]),min)}</select>
  <small>${list.length} 件 · 图中前 ${Math.min(28,list.length)} 件</small></div>
  ${scatter(list,items,icons)}
  <div class="trendTip" id="trendTip">${list.length?esc(summary(list[0],items)):'暂无统计'}</div>
  <small>${heading}时的平均购买时间和购买者胜率。悬停看数值，点击看机制。${against?'差值为对阵胜率减同件装备总体胜率，单位为百分点。':''}晚买、经济优势和阵容都会影响结果，不能推断购买收益。</small>
  <div class="trendTable"><table><thead><tr><th>装备</th><th>平均购买</th><th>胜率</th>${against?'<th>差值</th>':''}<th>样本</th></tr></thead>
  <tbody>${list.map(r=>`<tr data-row="${r.id}"><td><button class="plain" data-act="item" data-val="${r.id}">${icons[r.id]?`<img src="${icons[r.id]}" alt="">`:''}${esc(items[r.id].name)}</button></td><td>${clock(r.sec)}</td><td class="${r.rate>=50?'mint':''}">${pct(r.rate)}</td>${against?`<td>${delta(r.delta)}</td>`:''}<td>${fmt(r.n)}</td></tr>`).join('')}</tbody></table></div>
  </div>`
}
