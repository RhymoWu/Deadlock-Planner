import {eventUpgrade} from '../../m0/collector/catalog.mjs';
import {clean,digest,makeIndex,createRetriever} from './retrieve.mjs';
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const table=rows=>Object.fromEntries(rows.map(x=>[x.id,x]));
const aliases=(x,en)=>[...new Set([x.class_name,x.class_name?.replace(/^[^_]+_/,'').replaceAll('_',' '),en,...(x.search_name??'').split(' ')].filter(Boolean).map(clean))];
export function normalize(raw,seed){
  const {info,items,heroes,rules,itemsEn=[],heroesEn=[]}=raw;
  const byName=new Map(items.map(i=>[i.class_name,i])),en=table(itemsEn),hEn=table(heroesEn);
  check(Object.keys(table(items)).length===items.length&&Object.keys(table(heroes)).length===heroes.length,'DUPLICATE_ID');
  function detail(x){
    check(x,'MISSING_ENTITY');
    const attributes=Object.entries(x.properties??{}).flatMap(([key,p])=>!p.label||p.value==null||typeof p.value==='object'?[]:
      [{key,label:clean(p.label),value:clean(p.value),unit:clean(p.postfix)}]);
    return {id:x.id,name:clean(x.name),aliases:aliases(x,en[x.id]?.name),desc:clean(x.description?.desc),
      attributes,props:attributes.map(p=>p.label+' '+p.value+p.unit)}
  }
  const shop=table(items.filter(i=>i.shopable&&!i.disabled&&i.cost>0&&!eventUpgrade(i.id,i)).map(i=>{
    check(rules.item_price_per_tier[i.item_tier]===i.cost,'PRICE_CONFLICT');
    return {...detail(i),cost:i.cost,active:!!i.is_active_item,type:i.item_slot_type,tier:i.item_tier,imbue:!!i.imbue,
      parts:(i.component_items??[]).map(c=>byName.get(c)?.id)}
  }));
  const roster=table(heroes.map(h=>({
    id:h.id,name:clean(h.name),aliases:aliases(h,hEn[h.id]?.name),role:clean(h.description?.role),style:clean(h.description?.playstyle),
    gun:clean(h.gun_tag),stats:Object.fromEntries(Object.entries(h.starting_stats??{}).map(([k,p])=>[k,clean(p.value)])),
    skills:[1,2,3,4].map(n=>{
      const s=byName.get(h.items['signature'+n]);
      return {...detail(s),upgrades:s.upgrades?.map(t=>clean(t.property_upgrades?.map(a=>a.name+' '+a.bonus).join(' / ')))}
    }),phases:[{},{},{},{}],draft:[{},{},{},{},{}],plans:{},popular:[{},{},{},{}]
  })));
  const cases=seed.cases.map(c=>({...c,valid:c.item_ids.every(id=>shop[id])&&c.skill_ids.every(id=>c.targets.some(h=>roster[h]?.skills.some(s=>s.id===id)))}));
  return {version:info.client_version,source:'assets',items:shop,heroes:roster,cases,
    rounds:rules.street_brawl.item_draft_rounds_per_game_round.map(x=>x.item_draft_rounds)}
}
export function build(lib,previous){
  const seen=new Set(),done=new Set(),skills=new Set();
  function walk(id){
    if(done.has(id))return;
    check(!seen.has(id),'COMPONENT_CYCLE');seen.add(id);
    const i=lib.items[id];
    check(i&&i.id===id&&i.name&&Number.isSafeInteger(i.cost)&&i.cost>0&&typeof i.active==='boolean'&&
      ['weapon','spirit','vitality'].includes(i.type)&&Number.isInteger(i.tier)&&i.tier>0&&i.tier<=5,'INVALID_ITEM');
    i.parts.forEach(walk);done.add(id)
  }
  Object.keys(lib.items).forEach(id=>walk(+id));
  for(const [id,h] of Object.entries(lib.heroes)){
    check(h.id===+id&&h.name&&h.skills.length===4,'INVALID_HERO');
    for(const s of h.skills){
      check(Number.isSafeInteger(s.id)&&s.name&&!skills.has(s.id),'INVALID_SKILL');skills.add(s.id)
    }
  }
  check(done.size&&skills.size&&lib.rounds.length&&Number.isSafeInteger(lib.version),'INVALID_CATALOG');
  const {knowledgeId:old,...body}=lib;
  const knowledgeId='kb-'+lib.version+'-zh-'+digest(body).slice(0,12);
  lib={...body,knowledgeId};
  const index=makeIndex(lib,previous?.vectors);
  const search=createRetriever(lib,index);
  const item=Object.values(lib.items).find(i=>i.parts.length),hero=Object.values(lib.heroes)[0];
  check(item&&search({query:String(item.id),scope:'item'}).hits[0]?.cost===item.cost&&
    search({query:item.name,version:lib.version+1}).hits[0]?.compatibleOnly&&
    search({query:hero.aliases?.[0]??hero.name,scope:'skill'}).hits.some(h=>h.heroId===hero.id)&&
    !search({query:'zzzxxyyzz0000'}).hits.length,'INDEX_CHECK');
  return {lib,index}
}
