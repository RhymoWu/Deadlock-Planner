const str=(maxLength=100)=>({type:'string',minLength:1,maxLength});
const choice=(...values)=>({type:'string',enum:values});
const int=(minimum=1,maximum=4294967295)=>({type:'integer',minimum,maximum});
const array=(items,maxItems=8,minItems=1)=>({type:'array',items,minItems,maxItems});
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const id=int(),ids=array(id),slot=int(0,3),items=array(id,3),ref=str(100),refs=array(ref,12);
const list=array(str(90),4,0),tags=array(choice('weapon','spirit','vitality','active','passive'),5,0);
const common={objective:str(),reason:str(50),limitations:list,replanOn:list};
const routeFields={routes:array(object({steps:items,evidenceIds:refs,imbueTarget:slot},['steps','evidenceIds']),3),...common};
const plans={
  recommend:object({kind:choice('build'),...routeFields,weights:array(int(1,100),3)},['kind',...Object.keys(routeFields)]),
  draft:object({kind:choice('draft'),dealId:str(40),cardIndex:int(0,2),itemId:id,evidenceIds:refs,...common}),
  skill:object({kind:choice('skill'),slot,targetLevel:int(0,3),action:choice('direction','upgrade'),evidenceIds:refs,...common})
};
export const skillPlan=plans.skill;
export const duo=object({...plans.recommend.properties,skill:plans.skill},plans.recommend.required);
export const answer=object({kind:choice('answer'),text:str(450),evidenceIds:refs});
export const decline=object({kind:choice('abstain'),reason:str(150)});
const match=['recommend','draft','skill'],all=[...match,'qa','update'];
const outputs={
  get_match_state:['stateRef','roster','phase','mode','gameSec','receivedAgeMs','tick','draft','missing'],
  get_player_build:['heroId','buildRef','itemIds','eventItems','levels','skillPoints','categoryTotals','activeSlots','cashVerified'],
  analyze_threats:['hits','enemies','cases','covered'],search_item_knowledge:['hits','retrievalMode','missing'],
  get_item_statistics:['hits','window','warning'],simulate_purchase:['steps','before','after','activeSlots','listTotal','actualCost','assumptions','pathRef','step','error'],
  search_build_paths:['rows','truncated'],compare_builds:['rows','unknown'],retrieve_player_memory:['style','execution','passive','votes','disabled'],
  validate_plan:['valid','violations','validationRef','digest','expiresAt','correction'],request_clarification:['terminal'],
  submit_recommendation:['terminal'],check_deadlock_updates:['info','hits']
};
export const specs=[];
function tool(name,description,parameters,tasks=match,effect='read',timeoutMs=200){
  if(specs.some(s=>s.name===name)||!parameters||!effect)throw Error('INVALID_SPEC');
  const fields=outputs[name];
  if(!fields?.length)throw Error('MISSING_OUTPUT_SCHEMA');
  const outputSchema=object(Object.fromEntries(fields.map(k=>[k,{}])),['simulate_purchase','retrieve_player_memory'].includes(name)?[]:[fields[0]]);
  specs.push({name,description,parameters,outputSchema,tasks,effect,timeoutMs,version:1,maxBytes:6800})
}
tool('get_match_state','时钟、槽位、牌面和缺失项，牌位和技能从 0 起。',object({include:array(choice('clock','roster','mode','events'),4,0)},[]));
tool('get_player_build','槽位填 self 或本局槽位的数字字符串。获取 buildRef、装备、技能等级。',object({slot:str(4),includeSkills:{type:'boolean'}}));
tool('analyze_threats','区分阵容可能性和已确认交火。空数组表示全部。',object({enemySlots:array(int(1,12),12,0),signals:array(choice('kills','items','damage','cases'),4,0)}),['recommend','draft']);
tool('search_item_knowledge','查名称、别名、ID、合成及机制。引用 hits 中的 evidenceId。',object({query:str(160),scope:choice('item','hero','skill','scenario','rule','patch','all'),topK:int(1,5)}),all,'read',800);
tool('get_item_statistics','查英雄平均购买时间和胜率用 view=timing，对阵该英雄的装备观察用 view=against，可省 itemIds。查旧分阶段数据填 itemIds 和 phase 或乱斗 round。三种查询互斥。',object({heroId:id,itemIds:ids,phase:int(0,3),round:int(1,5),view:choice('timing','against')},['heroId']),['recommend','draft','qa']);
tool('simulate_purchase','按顺序模拟自拟路线，返回 pathRef。',object({buildRef:ref,itemIds:items,imbueTarget:slot},['buildRef','itemIds']),['recommend'],'compute');
tool('search_build_paths','仅枚举给定候选的合法前缀。',object({buildRef:ref,candidateIds:ids,requiredTags:tags,forbiddenTags:tags,depth:int(1,3),limit:int(1,6),orderBy:choice('input','cost','steps'),imbueTarget:slot},['buildRef','candidateIds','requiredTags','forbiddenTags','depth','limit','orderBy']),['recommend'],'compute',800);
tool('compare_builds','并排比较同一任务的方案。',object({pathRefs:array(ref,4,2),metrics:array(choice('cost','components','slots','investment'),4)}),['recommend'],'compute');
tool('retrieve_player_memory','读取显式偏好，玩家本次要求优先。',object({keys:array(choice('style','execution','passive','votes'),4),limit:int(1,5)}));
tool('validate_plan','验证自拟方案。引用每件装备或技能的检索证据。技能和牌位从 0 起。',task=>object({draftDecision:plans[task]}),match,'compute');
tool('request_clarification','单独调用，等待玩家确认。',object({field:str(40),question:str(120),choices:array(str(60),4,2),allowUnknown:{type:'boolean'}}),match,'clarify');
tool('submit_recommendation','单独提交上轮验证通过的凭据。',object({validationRef:ref,digest:ref}),match,'submit');
tool('check_deadlock_updates','单独查询官方公告、本机版本与同步状态。',object({action:choice('status','check_and_sync')}),['qa','update'],'enqueue',3000);
export function registry(task){
  return specs.filter(t=>t.tasks.includes(task)).map(t=>({...t,parameters:typeof t.parameters==='function'?t.parameters(task):t.parameters}))
}
export function valid(schema,v){
  if(!Object.keys(schema).length)return true;
  if(schema.enum)return schema.enum.includes(v);
  switch(schema.type){
    case 'object':return v!==null&&typeof v==='object'&&!Array.isArray(v)&&schema.required.every(k=>Object.hasOwn(v,k))&&
      Object.keys(v).every(k=>Object.hasOwn(schema.properties,k)&&valid(schema.properties[k],v[k]));
    case 'array':return Array.isArray(v)&&v.length>=schema.minItems&&v.length<=schema.maxItems&&v.every(x=>valid(schema.items,x));
    case 'integer':return Number.isSafeInteger(v)&&v>=schema.minimum&&v<=schema.maximum;
    case 'string':return typeof v==='string'&&v.trim().length>0&&v.length<=schema.maxLength;
    case 'boolean':return typeof v==='boolean';
    default:return false
  }
}

export function liveLookups(specs){
  const search=specs.find(t=>t.name==='search_item_knowledge');
  const stats=specs.find(t=>t.name==='get_item_statistics');
  return [
    {...search,parameters:object({query:str(160),scope:choice('item','hero','skill','scenario','rule','all'),topK:int(1,3)})},
    {...stats,description:'查询标准局购买时间与胜率。使用该英雄选 timing，对阵该英雄选 against。指定装备只用 items 首列引用键，如 i12，省略则查热门。',
      parameters:object({heroId:id,view:choice('timing','against'),itemKeys:array(str(12))},['heroId','view'])}
  ]
}
export function liveSpec(spec,{count,skillSlots,skills}){
  const args={itemKeys:array(str(10),count,count),reason:str(36),imbueSlot:slot,citations:array(str(8),3,0)};
  const required=['itemKeys','reason'];
  if(count){args.weights=array(int(1,100),count,count);required.push('weights')}
  const unlocked=skills.filter(r=>r[2]!=null&&r[2]>=0).map(r=>r[0]);
  if(unlocked.length)args.imbueSlot={type:'integer',enum:unlocked,description:'灌注技能，可选 '+unlocked.map(i=>i+'='+skills[i][1]).join('、')};
  else delete args.imbueSlot;
  if(skillSlots.length){args.skillSlot={type:'integer',enum:skillSlots,description:'加点只能选 '+skillSlots.map(i=>i+'='+skills[i][1]).join('、')};required.push('skillSlot')}
  return {...spec,description:'单独提交。itemKeys 填 i 开头的键，skillSlot 与 imbueSlot 从 0 起，reason 只解释首选与加点。',parameters:object(args,required)}
}

// Keep legacy validated plans readable. Only advertise comparisons to the model.
export function modelParameters({name,parameters}){
  if(name!=='validate_plan')return parameters;
  const inner=parameters.properties.draftDecision;
  const schema=inner??parameters;
  if(!schema.properties.weights)return parameters;
  const {weights,...other}=schema.properties;
  const pairs=weights.maxItems-1;
  const comparisons={...array(array(int(-4,4),3,3),pairs,inner?0:pairs),
    description:'逐对比较第一与第二、第二与第三。每对填[眼前交火,发育节奏,成装配合]三项差值，整数 -4 到 4，前者占优为正，每对合计不得为负。单件填空数组。'};
  const required=[...schema.required.filter(k=>k!=='weights'),'comparisons'];
  const input=object({...other,comparisons},required);
  return inner?object({draftDecision:input}):input
}
