import {historyFolder} from '../app/agent/profile-path.mjs';
// Positive controls for the historical findings in docs/coach-acceptance.md.
// These nine author-provided fixes are not model responses. Do not add them
// to the replay coverage, quality, timing or usage figures.
import '../offline.mjs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {rebuildHistory} from './rebuild-history.mjs';
import {prepareRecord} from './replay-auto-history.mjs';
import {loadBuilds} from './live-builds.mjs';
import {runOne} from './bench-coach-optimizations.mjs';

process.env.PLANNER_MATCH_DIR=join(process.env.APPDATA,historyFolder,'matches');
const build=(await loadBuilds({quality:true})).optimized;
const history=rebuildHistory().reverse();
const corrections=[
  [37,'施术之手','交战时施法叠射速，再用普攻追击。'],
  [63,'元灵防护','若诛邪者打出高额枪伤，武器防护出盾后拉开。'],
  [67,'元灵防护','若遭诛邪者枪伤爆发，等武器防护出盾再撤。'],
  [86,'灵力无边','灵力无边让你换血后脱战回血，再回场。'],
  [91,'秘术扩张','秘术扩张灌注枕头大战，敌人扎堆时再扔。'],
  [134,'元灵漫溢','元灵漫溢先朝英雄射击充能，再接技能。'],
  [135,'伤上加伤','伤上加伤对同一人叠元灵增伤，再接爆发。'],
  [136,'伤上加伤','伤上加伤叠层后，继续用元灵技能打同一人。'],
  [179,'秘术余波','把秘术余波灌注到耀光奇迹，等对手聚拢再放。']
];
let reordered=0;
for(const [index,first,reason] of corrections){
  const sample=history[index],old=sample.record.decision;
  assert.equal(build.pack.lib.items[old.routes[0].steps[0]].name,first,'Historical corpus changed');
  const replies=prepareRecord(sample.record);
  const original=await runOne(build,{...sample,replies});
  assert.ok(['WRONG_EFFECT','WRONG_UPGRADE'].includes(original.status));
  const answer=structuredClone(replies.at(-2)),call=answer.tool_calls[0];
  assert.equal(call.function.name,'validate_plan');
  const before=JSON.parse(call.function.arguments);
  call.id='control_'+index;
  let args={reason};
  if(first==='元灵防护'){
    const [a,b,c]=before.itemKeys;
    args={...before,itemKeys:[b,a,c],reason,comparisons:[[1,1,1],[1,0,1]]};
    delete args.weights;
    reordered++
  }
  call.function.arguments=JSON.stringify(args);
  replies.splice(-1,0,answer);
  const fixed=await runOne(build,{...sample,replies});
  assert.equal(fixed.status,'published','control #'+index+' '+fixed.status);
  assert.equal(fixed.submissions,1);
  assert.equal(fixed.decision.reason,reason);
  assert.equal(fixed.decision.skill.slot,old.skill.slot);
  if(first==='元灵防护'){
    assert.equal(build.pack.lib.items[fixed.decision.routes[0].steps[0]].name,'武器防护');
    assert.equal(fixed.requests.at(-1).repairTarget,undefined);
  }else{
    assert.equal(fixed.requests.at(-1).repairTarget,'reason');
    assert.deepEqual(fixed.decision.routes,old.routes);
    assert.deepEqual(fixed.decision.weights,old.weights)
  }
}
console.log({offlineControls:corrections.length,reordered,reasonOnly:corrections.length-reordered});
