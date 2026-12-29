import fs from 'node:fs';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {file,start,end,version,cache} from './fetch.mjs';
function read(p){return JSON.parse(fs.readFileSync(p+'.json','utf8'))}
function save(p,x){fs.writeFileSync(cache+'/'+p+'-'+start+'-'+end+'.gz',gzipSync(JSON.stringify(x)))}
const data=k=>JSON.parse(fs.readFileSync(file(k)));
assert.equal(data('info').client_version,version);
const clean=s=>String(s??'').replace(/<svg[\s\S]*?<\/svg>/gi,'').replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim();
const raw=data('items'), rule=data('rules').street_brawl;
const lookup=c=>raw.find(x=>x.class_name===c);
const index=arr=>Object.fromEntries(arr.map(x=>[x.id,x]));
function detail(x){
  const props=Object.entries(x.properties??{}).flatMap(([k,p])=>{
    if(!p.label||p.value==null||p.value===0||typeof p.value==='object')return [];
    return [clean(p.label)+' '+clean(p.value)+clean(p.postfix)]
  });
  return {id:x.id,name:x.name,desc:clean(x.description?.desc),props:[...new Set(props)]}
}
const items=index(raw.filter(i=>i.shopable&&!i.disabled&&i.cost>0).map(i=>({
  ...detail(i),cost:i.cost,active:!!i.is_active_item,type:i.item_slot_type,tier:i.item_tier,
  imbue:!!i.imbue,parts:(i.component_items??[]).map(c=>lookup(c)?.id)
})));
let flows=0,trees=0;
const heroes=index(data('heroes').map(h=>{
  const skills=[1,2,3,4].map(n=>lookup(h.items['signature'+n])).map(s=>({
    ...detail(s),upgrades:s.upgrades?.map(t=>t.property_upgrades?.map(a=>a.name+' '+a.bonus).join(' / '))
  }));
  const popular=['early_game','mid_game','mid_game','late_game'].map(k=>
    Object.fromEntries(h.popular_items[k].filter(x=>items[x.item_id]).map(x=>[x.item_id,Math.round(x.pick_pct)])));
  const phases=popular.map(()=>({})),draft=Array.from({length:5},()=>({}));
  for(const [prefix,columns] of [['flow',phases],['round',draft]]){
    if(!fs.existsSync(file(prefix+h.id)))continue;
    const f=data(prefix+h.id);
    for(const x of f.nodes){
      if(!items[x.item_id]||!x.matches||!Number.isFinite(x.adjusted_win_rate))continue;
      const n=x.column,base=f.reached_wins_per_column[n]/f.reached_per_column[n];
      columns[n][x.item_id]={samples:x.matches,denominator:f.reached_per_column[n],rate:+(100*x.adjusted_win_rate).toFixed(2),
        lift:+((x.adjusted_win_rate-base)*100*x.matches/(x.matches+1000)).toFixed(2),
        pick:Math.round(x.matches/f.reached_per_column[n]*100)};
    }
    flows++
  }
  const plans={};
  if(fs.existsSync(file('tree'+h.id))){
    // Marginalize over all known prefixes that give the same observed levels.
    for(const row of data('tree'+h.id)){
      const order=row.abilities.map(id=>skills.findIndex(s=>s.id===id));
      if(order.includes(-1))continue;
      const next=order.pop(),count=skills.map((_,k)=>order.filter(x=>x===k).length);
      const key=count.join('');
      const options=plans[key]??=[0,0,0,0];
      options[next]+=row.matches
    }
    trees++
  }
  return {id:h.id,name:h.name,role:clean(h.description.role),style:clean(h.description.playstyle),
    gun:h.gun_tag,tags:h.tags,stats:Object.fromEntries(Object.entries(h.starting_stats).map(([k,p])=>[k,p.value])),
    popular,skills,plans,phases,draft}
}));
const legacy=read('research/situational-items-6913');
const cases=legacy.cases.map(c=>{
  const targets=[...new Set(c.skill_ids.map(id=>legacy.skills.find(s=>s.id===id).hero_id))];
  const valid=c.item_ids.every(id=>items[id])&&c.skill_ids.every(id=>targets.some(h=>heroes[h]?.skills.some(s=>s.id===id)));
  return {...c,targets,valid}
});
assert.ok(Object.keys(heroes).length);
assert.equal(new Set(Object.values(heroes).flatMap(h=>h.skills.map(s=>s.id))).size,Object.keys(heroes).length*4);
console.log('catalog',Object.keys(items).length,'flows',flows,'trees',trees,'disabled cases',cases.filter(c=>!c.valid).map(c=>c.id));
save('library',{version,window:[start,end],items,heroes,cases,rounds:rule.item_draft_rounds_per_game_round.map(x=>x.item_draft_rounds)});
