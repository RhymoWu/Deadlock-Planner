// A projection for the next model request only. The toolbox, validator and audit
// keep the original results, including full excerpts and exact source references.
function compactHit(hit){
  const {evidenceId,entityId,field,name,heroId,slot,cost,active,imbue,itemId,
    samples,pick,rate,lowSample,denominator,clientVersion,compatibleOnly,applicability,historical}=hit;
  let excerpt=hit.excerpt;
  if(field==='item'&&excerpt){
    const header=name+' '+(active?'主动':'被动')+' '+cost+' 魂 ';
    if(excerpt.startsWith(header))excerpt=excerpt.slice(header.length);
    // The generated catalog appends these empty attributes after the description.
    excerpt=excerpt.replace(/ (?:冷却 0秒|持续时间 0秒|施法距离 0米|施法延迟 0秒|施法持续时间 0秒|充能数 0|充能冷却 -1\.0秒)(?= |$)/g,'');
  }
  if(excerpt?.length>120){
    // Avoid turning an incomplete number at the cutoff into a different value.
    const prefix=excerpt.slice(0,119).replace(/[+\-\d.]+$|[\uD800-\uDBFF]$/,'');
    excerpt=prefix+'…'
  }
  return {evidenceId,entityId,field:field===entityId?undefined:field,name,heroId,slot,excerpt,
    cost,active,imbue,itemId,samples,pick,rate,lowSample,denominator,clientVersion,
    compatibleOnly,applicability,historical}
}

function compactInput(input,hits,live){
  const {battle,items,stats,trends}=input;
  const watched=new Set((trends?.against??[]).flatMap(p=>p.observations.map(row=>row[0])));
  const historicalCases=battle.historicalCases.filter(c=>c.confirmed||c.trigger||
    c.allyHolders?.length||c.options.some(name=>watched.has(name)));
  const relevant=new Set([...watched,...(battle.previous?.items??[]),
    ...historicalCases.flatMap(c=>c.options),...(input.focus??[]).flatMap(f=>f.cover.map(row=>row[0])),
    ...(trends?.popular??[]).map(row=>row[0]),...hits.map(h=>h.name)]);
  const requested=new Set(hits.map(h=>h.itemId).filter(Number.isInteger));
  const rules=[input.question,...Object.values(input.strategy??{})].join('\n');
  const keepStats=new Set([...stats].sort((a,b)=>b[1]-a[1]).slice(0,16).map(row=>row[0]));
  // Preserve every legal choice in its original order. Empty summaries have
  // the same meaning and column position as in fitAdvice.
  const choices=items.map(row=>{
    const [key,name,,,brief]=row;
    if(row[6]?.length||relevant.has(name)||rules.includes(name)||requested.has(live.evidence.get(key)?.itemId)){
      keepStats.add(key);
      return row
    }
    const copy=row.slice(),first=brief.split('、',1)[0];
    copy[4]=first.length<=5?first:'';
    return copy
  });
  const phase=stats.filter(row=>keepStats.has(row[0]));
  return {...input,items:choices,battle:{...battle,historicalCases},stats:phase,
    ...(phase.length<stats.length?{statsPartial:true}:{})}
}

export function compactLookup(input,messages,live){
  const hits=[];
  const history=messages.slice(2).filter(m=>m.role!=='user'||!m.content.startsWith('上次未收到工具调用。')).map(m=>{
    if(m.role!=='tool')return m;
    const r=JSON.parse(m.content);
    if(!r.ok||!Array.isArray(r.data?.hits))return m;
    const {window,warning,missing}=r.data;
    const data={window,warning,missing,hits:r.data.hits.map(compactHit)};
    hits.push(...data.hits);
    const {tool,callId,ok,evidenceIds,truncated}=r;
    return {...m,content:JSON.stringify({tool,callId,ok,data,evidenceIds,truncated})}
  });
  const content=JSON.stringify(compactInput(input,hits,live));
  return [messages[0],{...messages[1],content},...history]
}
