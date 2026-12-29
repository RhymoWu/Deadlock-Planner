import {catalogFor} from './catalog.mjs';
export {catalogFor};
const tiers=new Map([[0,-1],[65536,0],[196608,1],[458752,2],[983040,3]]);

export function enrich(p,cat){
  const levels=(cat?.signatures.get(p.hero)??[null,null,null,null]).map(id=>{
    const i=id==null?-1:Array.isArray(p.skills)?p.skills.indexOf(id):-1;
    return i<0?null:tiers.get(p.upgrades?.[i])??null;
  });
  return {...p,heroName:cat?.heroes.get(p.hero)??null,
    itemNames:Array.isArray(p.items)?p.items.map(id=>cat?.names.get(id)??null):null??null,levels};
}

export function snapshot(state,cat=catalogFor(state.version)){
  const teams={},players={};
  for(const p of Object.values(state.players)){
    players[p.slot]=enrich(p,cat);
    if(!Number.isInteger(p.team)||p.team<=0)continue;
    const team=teams[p.team]??={slots:0,totalNet:0};
    team.slots++;
    team.totalNet=Number.isFinite(team.totalNet)&&Number.isFinite(p.net)?team.totalNet+p.net:null;
  }
  for(const t of Object.values(teams))if(t.slots!==6)t.totalNet=null;
  return {...state,provider:'deadlock-api',exactCatalog:!!cat,players,teams};
}
