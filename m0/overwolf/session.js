// Native GEP can send a full getInfo snapshot, nested updates, or single keys.
// Retain numeric/boolean gameplay fields only. Never serialize native envelopes.
globalThis.PlannerGep = (() => {
  function parse(x) {
    if (typeof x !== 'string') return x;
    try { return JSON.parse(x); } catch { return x; }
  }
  const number = v => Number.isSafeInteger(v) && v >= 0 ? v :
    typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : null;
  const flag = v => v === true || v === 'true' || v === 1 ? true :
    v === false || v === 'false' || v === 0 ? false : null;
  const stats = ['hero_id','team_id','level','kills','deaths','assists','souls','health',
    'hero_damage','object_damage','hero_healing','assigned_lane'];
  const phases = ['Init','WaitingForPlayersToJoin','PreGameWait','GameInProgress','PostGame'];
  const deadlock=id=>number(id)===24482||Math.floor(number(id)/10)===24482;
  const known=/^(?:roster_\d{1,2}|items_\d{1,2}|match_id|phase|match_clock|game_mode|shop_open|match_start|match_end|kill|death|assist|game_paused|tower_destroyed|team_score|incoming_damage|item_draft|shop_tab)$/;
  function cleanRoster(x,old={}) {
    if (!x || typeof x !== 'object') return null;
    const data = {};
    for (const k of stats) {
      const n = number(k==='assists' ? x.assists ?? x.assist : x[k]);
      if (n != null) data[k] = n;
    }
    for (const k of ['is_local','ultimate_ready','ultimate_trained']) {
      const v = flag(x[k]);
      if (v != null) data[k] = v;
    }
    return Object.keys(data).length ? {...old,...data} : null;
  }
  function cleanItems(x) {
    const list = Array.isArray(x) ? x : parse(x?.items);
    if (!Array.isArray(list) || list.length > 100) return null;
    const items = list.map(v=>({id:number(v?.id ?? v?.item_id ?? v),enhanced:flag(v?.enhanced)}));
    return items.every(i=>i.id>0) ? items : null;
  }
  function flatten(input) {
    const pairs = [];
    function visit(obj,depth=0) {
      if (depth > 5) return;
      obj=parse(obj);
      if (!obj || typeof obj!=='object' || (obj.gameId!=null && !deadlock(obj.gameId))) return;
      if (Array.isArray(obj)) { for(const part of obj) visit(part,depth+1); return; }
      if(obj.feature!=null&&!['game_info','match_info'].includes(obj.feature))return;
      const key=String(obj.key??obj.name??'').trim();
      if(known.test(key))pairs.push([key,parse(obj.data??obj.value)]);
      for(const [k,v] of Object.entries(obj)) {
        if(['res','info','game_info','match_info','events','features'].includes(k)) visit(v,depth+1);
        else if(known.test(k.trim())) pairs.push([k.trim(),parse(v)]);
      }
    }
    visit(input);
    return pairs;
  }
  function create(now=Date.now) {
    let state,seq=0;
    function reset() {
      state={session:now()+'-'+(++seq),matchId:null,mode:null,phase:null,clock:null,shop:null,
        roster:{},items:{},changes:[],ended:false,invalid:0,received:null,
        events:{},teamScore:null,paused:null,receipts:{info:0,events:0,snapshot:0},itemUpdates:0};
    }
    reset();
    function accept(input,source='info') {
      const pairs=flatten(input);
      if(!pairs.length)return false;
      const get=k=>pairs.find(([key])=>key===k)?.[1];
      const match=number(get('match_id'));
      const phase=get('phase');
      const starts=pairs.some(([k])=>k==='match_start')||['PreGameWait','GameInProgress','WaitingForPlayersToJoin'].includes(phase);
      if((match&&state.matchId&&match!==state.matchId)||(state.ended&&starts)||
        (state.phase==='GameInProgress'&&['PreGameWait','WaitingForPlayersToJoin'].includes(phase))) reset();
      if(state.ended)return false;
      if(Object.hasOwn(state.receipts,source))state.receipts[source]++;
      if(match)state.matchId=match;
      if(phases.includes(phase))state.phase=phase;
      const mode=get('game_mode')?.game_mode??get('game_mode');
      if(['Normal','StreetBrawl'].includes(mode))state.mode=mode;
      for(const [key,data] of pairs) {
        const field=/^(roster|items)_(\d{1,2})$/.exec(key);
        if(field){
          const slot=Number(field[2]);
          const group=field[1],old=state[group][slot];
          const clean=group==='roster'?cleanRoster(data,old):cleanItems(data);
          if(!clean){ state.invalid++;continue; }
          if(group==='items'&&JSON.stringify(old)!==JSON.stringify(clean)){
            if(old!==undefined)state.itemUpdates++;
            state.changes.push({at:now(),slot,initial:old===undefined,items:clean});
            if(state.changes.length>128)state.changes.shift();
          }
          state[group][slot]=clean;
        }else if(key==='match_clock'&&typeof data==='string'&&/^\d{1,3}:[0-5]\d$/.test(data))state.clock=data;
        else if(key==='shop_open'&&flag(data)!=null)state.shop=flag(data);
        else if(key==='game_paused'&&flag(data)!=null)state.paused=flag(data);
        else if(key==='team_score'&&number(data?.amber)!=null&&number(data?.sapphire)!=null){
          state.teamScore={amber:number(data.amber),sapphire:number(data.sapphire)};
        }
        else if(['kill','death','assist','tower_destroyed'].includes(key)&&source!=='snapshot'){
          state.events[key]=(state.events[key]??0)+1;
        }
        else if(!['match_start','match_end','phase','match_id','game_mode'].includes(key))continue;
        state.received=now();
      }
      if(phase==='PostGame'||pairs.some(([k])=>k==='match_end')) state.ended=true;
      return true;
    }
    return {accept,reset,get state(){return state}};
  }
  function summary(s) {
    const heroes=Object.keys(s.roster).filter(k=>s.roster[k].hero_id>0);
    const locals=heroes.filter(k=>s.roster[k].is_local);
    const all=Object.keys(s.items), populated=all.filter(k=>s.items[k].length>0);
    return {heroes:heroes.length,expected:s.mode==='StreetBrawl'?8:s.mode==='Normal'?12:null,
      itemSlots:all.length,nonempty:populated.length,paired:heroes.filter(k=>populated.includes(k)).length,
      local:locals.length===1?locals[0]:null,changes:s.itemUpdates??s.changes.filter(c=>!c.initial).length};
  }
  return {create,summary,cleanItems,cleanRoster,flatten,deadlock};
})();
