// Offline preflight for the fixed cohort in docs/coach-quality.md. History and
// the old submission remain in memory only. Only prefix belongs in a gateway.
import '../offline.mjs';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual as same} from 'node:util';
import {rebuildHistory} from './rebuild-history.mjs';
import {prepareRecord} from './replay-auto-history.mjs';
import {runOne} from './bench-coach-optimizations.mjs';

const report=JSON.parse(readFileSync(new URL('../docs/auto/quality/summary.json',import.meta.url),'utf8'));
const requireThat=(ok,code)=>{if(!ok)throw Error(code)};

// Start with all nine independently reviewed errors. Interleave matches, hero
// roles, imbues, direct answers and the earlier reason-only correction (#94).
// #189 ended early, without a failed validation or a repair request.
export function qualitySchedule(){
  const known=new Map(report.knownErrors);
  const order=[
    63,37,91,179,86,134,67,136,135,
    94,213,64,144,186,41,
    60,214,132,74,187,215,
    66,140,216,80,145,218
  ];
  const cases=order.map(index=>({
    id:'Q'+index,index,known:known.has(index),
    code:known.get(index)??(index===94?'WRONG_SKILL_REASON':index===186?'WRONG_EFFECT':
      [64,66].includes(index)?'UNKNOWN_DAMAGE_SOURCE':'WRONG_UPGRADE')
  }));
  const {published,INCOMPLETE_REPLAY,...expected}=report.previouslyPublished;
  const counts=Object.fromEntries([...Map.groupBy(cases,c=>c.code)].map(([k,v])=>[k,v.length]));
  requireThat(same(counts,expected)&&known.size===9&&order.slice(0,9).every(i=>known.has(i))&&
    !order.includes(189)&&new Set(order).size===order.length&&
    order.length+published+INCOMPLETE_REPLAY===report.previous.published,'QUALITY_COHORT_CHANGED');
  return cases
}

// runOne projects any earlier correction to the field the current tool accepts.
// Its failure result intentionally has no transcript. Capture the answers the
// graph actually received, stopping before the unanswered repair request.
export async function verifiedPrefix({beforeQuality,optimized},sample,migration=false){
  const {index,code,record,replies}=sample;
  const old=await runOne(beforeQuality,sample);
  requireThat(migration ? old.status===code&&old.lastError===code&&old.submissions===0 : old.status==='published'&&old.submissions===1&&
    ['kind','routes','weights','skill','reason'].every(k=>same(old.decision[k],record.decision[k])),
    'QUALITY_BASELINE_CHANGED');
  const prefix=[],errors=[];
  let repair;
  const probe={...optimized,execute:opts=>optimized.execute({...opts,
    emit(event,data){
      if(event==='tool.failed')errors.push(data.code);
      opts.emit(event,data)
    },
    async gateway(request){
      if(request.round===replies.length){
        const spec=request.tools.find(t=>t.function.name==='validate_plan');
        repair=Object.keys(spec?.function.parameters.properties??{})
      }
      const answer=await opts.gateway(request);
      prefix.push(structuredClone(answer));
      return answer
    }
  })};
  const result=await runOne(probe,sample);
  requireThat(result.status===code&&result.lastError===code&&result.submissions===0&&
    same(errors,index===94?['ALTERNATIVE_REASON',code]:[code])&&
    result.requests.at(-1)?.phase==='afterError'&&!result.requests.at(-1).replayed&&
    prefix.length===replies.length-1,'QUALITY_REJECTION_CHANGED');
  const full=[63,64,66,67].includes(index);
  requireThat(full?['itemKeys','comparisons','reason'].every(k=>repair?.includes(k)):same(repair,['reason']),
    'QUALITY_REPAIR_CHANGED');
  const last=prefix.at(-1)?.tool_calls;
  requireThat(last?.length===1&&last[0].function.name==='validate_plan','QUALITY_PREFIX_INCOMPLETE');
  const proof=JSON.parse(replies.at(-1).tool_calls[0].function.arguments);
  const serialized=JSON.stringify(prefix);
  requireThat(!/submit_recommendation|validationRef|digest/.test(serialized)&&
    [proof.validationRef,proof.digest].every(value=>typeof value==='string'&&value&&!serialized.includes(value)),
    'QUALITY_PREFIX_UNSAFE');
  return prefix
}

export async function selectQualityCases(builds,migration=false){
  if(!migration)requireThat(builds.beforeQuality.sha256===report.before&&builds.optimized.sha256===report.release,
    'QUALITY_RELEASE_CHANGED');
  const history=rebuildHistory().reverse();
  const counts=Object.fromEntries([...Map.groupBy(history,e=>e.matchNumber)].map(([k,v])=>[k,v.length]));
  requireThat(history.length===report.samples&&same(counts,report.byMatch),'QUALITY_HISTORY_CHANGED');
  const cases=[];
  for(const position of qualitySchedule()){
    const entry=history[position.index];
    const sample={...entry,...position,replies:prepareRecord(entry.record)};
    cases.push({...sample,prefix:await verifiedPrefix(builds,sample,migration)})
  }
  return cases
}
