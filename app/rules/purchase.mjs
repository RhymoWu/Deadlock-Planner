// An actual inventory snapshot has no purchase history. Reconstruct every
// consumed prerequisite from the catalog, including indirect upgrades.
const trees=new WeakMap();
export function components(lib,id){
  let cache=trees.get(lib);
  if(!cache){cache=new Map();trees.set(lib,cache)}
  if(cache.has(id))return cache.get(id);
  const seen=new Set(),queue=[...(lib.items[id]?.parts??[])];
  while(queue.length){
    const part=queue.pop();
    if(part===id||seen.has(part)||!lib.items[part])continue;
    seen.add(part);queue.push(...lib.items[part].parts)
  }
  cache.set(id,seen);
  return seen
}
export const categories={weapon:'武器',spirit:'元灵',vitality:'活力'};

export function investment(lib,bag){
  const total={weapon:0,spirit:0,vitality:0};
  for(const id of bag){
    const item=lib.items[id];
    if(item&&Object.hasOwn(total,item.type))total[item.type]+=item.cost
  }
  return total
}
export function simulatePurchase(lib,s,id){
  const item=lib.items[id];
  if(!item||item.tier>4||s.bag.includes(id)||s.used?.includes(id)||item.imbue&&!s.target)return null;
  const parts=components(lib,id),bag=[],spent=[];
  for(const owned of s.bag){
    if(components(lib,owned).has(id))return null;
    if(parts.has(owned))spent.push(owned);
    else bag.push(owned)
  }
  if(bag.length>=s.capacity||item.active&&bag.filter(id=>lib.items[id]?.active).length>=s.activeCap)return null;
  bag.push(id);
  // Directory only unless the user/test has verified component credit.
  const price=item.cost-(s.credit?spent.reduce((v,p)=>v+lib.items[p].cost,0):0);
  const gap=s.cash==null?null:Math.max(0,price-s.cash);
  const totals=investment(lib,bag);
  return {...s,bag,spent,price,gap,totals,cash:gap==null?null:Math.max(0,s.cash-price),used:[...s.used,id,...spent]}
}
