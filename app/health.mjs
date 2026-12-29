export function knowledgeGaps(lib,observation){
  const items=new Set(),heroes=new Set(),cards=new Set();
  if(observation){
    for(const p of observation.players){
      if(!lib.heroes[p.hero])heroes.add(p.hero);
      for(const id of p.items??[])if(!lib.items[id])items.add(id)
    }
    for(const id of observation.draft?.cards??[])if(!lib.items[id])cards.add(id)
  }
  return {items:[...items],heroes:[...heroes],cards:[...cards]}
}
export function checkCapture(obs){
  if(!obs?.players?.length)return '等待数据';
  let missing=false;
  for(const p of obs.players){
    if(!Array.isArray(p.rawItems)){missing=true;continue}
    if(!Array.isArray(p.items)||!Array.isArray(p.eventItems))return '分类异常';
    const remaining=new Map();
    for(const id of p.rawItems)remaining.set(id,(remaining.get(id)??0)+1);
    for(const id of [...p.items,...p.eventItems]){
      if(!remaining.get(id))return '分类异常';
      remaining.set(id,remaining.get(id)-1)
    }
    if([...remaining.values()].some(Boolean))return '分类异常'
  }
  return missing?'背包字段缺失':'背包记录完整'
}
export function captureHealth({session,relay,monitoring,currentId,lastTickAt,chosenHero,now=Date.now()}){
  const live=session.source==='live';
  const obs=live?(currentId&&relay.frame)||session.current:session.current;
  const matchId=live?currentId:session.source==='archive'?session.id:null;
  const me=obs?.players.find(p=>p.slot===session.slot);
  const fresh=!live||!!obs&&now-obs.at<15000&&lastTickAt>0&&now-lastTickAt<=15000;
  const source=live?({active:'公开列表',ticket:'日志票据',manual:'手动输入',index:'比赛索引'})[relay.source]:'回放';
  const signal=!live?'本地回放':!monitoring?'未监听':!currentId?'等待比赛号':
    relay.error||(!obs?'等待首帧':relay.warmup?'同步中':!fresh?'数据停滞':'接收中');
  const version=obs?.version??(live?relay.version:null);
  const clock=!obs?'等待数据':live&&relay.paused?'已暂停':obs.mode==='draft'?'乱斗牌面':
    !Number.isFinite(obs.sec)?'缺少时钟':!fresh?'已过期':'正常';
  const gaps=knowledgeGaps(session.lib,obs);
  const identity=me?(live&&chosenHero?'手动':'已识别')+' · '+me.slot+' 号位':
    obs?.selfSlot?'转播 '+obs.selfSlot+' 号位':'待确认';
  const kb=version===session.lib.version?'版本一致':!version?'版本待确认':
    (session.allowNewer||session.decisions.build?.referenceVersion)&&version>session.lib.version?'兼容参考':'版本不匹配';
  return {matchId,source,signal,clock,identity,version,kb,inventoryCheck:checkCapture(obs),players:obs?.players.length??0,
    tick:obs?.tick,observedAt:obs?.at,exactCatalog:obs?.exactCatalog,skillCatalogVersion:obs?.skillCatalogVersion,
    reduced:live?relay.reduced:null,gaps,events:obs?.players.reduce((n,p)=>n+(p.eventItems?.length??0),0)??0,
    fallback:live&&currentId&&!session.current?obs:null}
}
