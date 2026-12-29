import {limits,inspectRequest} from './deepseek-pairs.mjs';

export function mode(flags){
  const live=flags.includes('--live'),full=flags.includes('--full');
  if(new Set(flags).size!==flags.length||flags.some(x=>!['--check','--live','--full'].includes(x))||
    (live&&flags.includes('--check'))||(full&&!live))throw Error('BAD_FLAGS');
  return {live,cap:full?{calls:240,tokens:2000000}:{...limits}}
}

export function inspectQualityRequest(url,opts,key){
  const body=inspectRequest(url,opts);
  // These builds submit locally. Do not send old validation receipts or identifiers.
  if(!body.tools.length||body.tools.some(t=>!['validate_plan','get_item_statistics','search_item_knowledge'].includes(t.function.name))||
    opts.headers.Authorization!=='Bearer '+key||opts.body.includes(key)||
    /"(?:validationRef|inputDigest|runId|sessionEpoch|stateRevision|matchId|match_id|userId|profileId|accountId|steamId|playerName)"\s*:/i.test(opts.body.replaceAll('\\"','"'))||
    /(?:sk-[a-zA-Z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|[A-Za-z]:[\\/]+Users[\\/]+|\b7656119\d{10}\b)/i.test(opts.body))
    throw Error('UNEXPECTED_CONTENT');
  return body
}

export function replayPrefix(sample,i,body){
  const message=structuredClone(sample.prefix[i]);
  const used=sample.record.rounds[i]?.completed?.used;
  const tools=body.tools.map(t=>t.function.name);
  if(!message?.tool_calls?.length||!Number.isSafeInteger(used)||used<=0||
    message.tool_calls.some(c=>!tools.includes(c.function.name)||c.function.name==='submit_recommendation'))
    throw Error('HISTORY_MISMATCH');
  // Fresh IDs maintain tool-call linkage without exporting identifiers from an old run.
  for(const [j,c] of message.tool_calls.entries())c.id='history_'+i+'_'+j;
  return {usage:{total_tokens:used},choices:[{message}]}
}

export function repairShape(sample,body,events){
  const last=events.filter(e=>e.event==='tool.failed').at(-1);
  const tool=body.tools[0]?.function;
  if(last?.tool!=='validate_plan'||last.code!==sample.code||body.tools.length!==1||tool?.name!=='validate_plan')
    throw Error('WRONG_CORRECTION');
  const keys=Object.keys(tool.parameters.properties);
  const input=JSON.parse(body.messages[1].content);
  if(keys.length===1&&keys[0]==='reason'&&input.item&&input.fix)return 'reason';
  if(keys.includes('itemKeys')&&keys.includes('comparisons')&&input.retry?.code===sample.code)return 'plan';
  throw Error('BAD_REPAIR_SHAPE')
}

export function trials(samples,live){
  // The entire current cohort has priority over fresh, order-balanced pairs.
  if(!live)return samples.flatMap(s=>[['before',s],['repair',s]]);
  return [...samples.map(s=>['repair',s]),...samples.flatMap((s,i)=>
    (i%2?['after','before']:['before','after']).map(name=>[name,s]))]
}
