// The model supplies the ranking and all adjacent comparisons. No item lookup,
// local tactical bonuses or random jitter. Four net steps double relative support.
export function shares(comparisons,count){
  const invalid=()=>{throw Error('INVALID_COMPARISONS')};
  if(!Number.isInteger(count)||count<1||count>3||!Array.isArray(comparisons)||comparisons.length!==count-1)invalid();
  const mass=[1];
  for(const row of comparisons){
    if(!Array.isArray(row)||row.length!==3||!row.every(x=>Number.isInteger(x)&&Math.abs(x)<=4))invalid();
    const gap=row[0]+row[1]+row[2];
    if(gap<0)invalid();
    mass.push(mass.at(-1)*2**(-gap/4))
  }
  const total=mass.reduce((sum,x)=>sum+x,0);
  const exact=mass.map(x=>100*x/total);
  const weights=exact.map(Math.floor);
  const order=weights.map((n,i)=>({i,rem:exact[i]-n})).sort((a,b)=>b.rem-a.rem||a.i-b.i);
  const left=100-weights.reduce((sum,x)=>sum+x,0);
  for(let i=0;i<left;i++)weights[order[i].i]++;
  return weights
}

// Normalize before validation so the published plan and its digest use the
// same percentages throughout the renderer, replay and correction paths.
export function expandComparisons(args){
  if(!args||typeof args!=='object')return args;
  const nested=Object.hasOwn(args,'draftDecision');
  const plan=nested?args.draftDecision:args;
  if(!plan||!Object.hasOwn(plan,'comparisons'))return args;
  const {comparisons,...rest}=plan;
  if(Object.hasOwn(rest,'weights'))throw Error('INVALID_COMPARISONS');
  rest.weights=shares(comparisons,(nested?plan.routes:plan.itemKeys)?.length);
  return nested?{...args,draftDecision:rest}:rest
}
