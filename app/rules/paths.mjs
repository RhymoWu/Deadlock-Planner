import {investment,simulatePurchase} from './purchase.mjs';
export function simulate(lib,ctx,ids,target){
  const {me,noActive}=ctx,fail=(error,step=0)=>({error,step});
  if(!Array.isArray(me.items)||me.items.some(id=>!lib.items[id]))return fail('UNKNOWN_INVENTORY');
  let state={bag:[...me.items],used:[],capacity:12,activeCap:4,cash:null,credit:false,
    target:target!=null&&me.levels?.[target]>=0};
  const steps=[],before=investment(lib,state.bag);
  for(const id of ids){
    const item=lib.items[id];
    if(!item)return fail('UNKNOWN_ITEM',steps.length);
    if(noActive&&item.active)return fail('FORBIDDEN_ACTIVE',steps.length);
    if(item.imbue&&!state.target)return fail('NEED_IMBUE_TARGET',steps.length);
    state=simulatePurchase(lib,state,id);
    if(!state)return fail('ILLEGAL_PURCHASE',steps.length);
    steps.push({id,listPrice:item.cost,consumed:state.spent,remaining:state.capacity-state.bag.length})
  }
  return {steps,before,after:state.totals,activeSlots:state.bag.filter(id=>lib.items[id].active).length,
    listTotal:steps.reduce((n,s)=>n+s.listPrice,0),actualCost:null,assumptions:'12 格 / 4 主动位，抵扣未知，栏位为历史规则假设'}
}
export function paths(lib,ctx,a){
  const rows=[];
  function visit(ids){
    if(ids.length>=a.depth)return;
    for(const id of new Set(a.candidateIds)){
      const i=lib.items[id];
      if(!i||ids.includes(id))continue;
      const tags=[i.type,i.active?'active':'passive'];
      if(a.forbiddenTags.some(t=>tags.includes(t))||a.requiredTags.some(t=>!tags.includes(t)))continue;
      const next=[...ids,id],row=simulate(lib,ctx,next,a.imbueTarget);
      if(!row.error){rows.push(row);visit(next)}
    }
  }
  visit([]);
  if(a.orderBy==='cost')rows.sort((a,b)=>a.listTotal-b.listTotal);
  if(a.orderBy==='steps')rows.sort((a,b)=>a.steps.length-b.steps.length);
  return {rows:rows.slice(0,a.limit),truncated:rows.length>a.limit}
}
