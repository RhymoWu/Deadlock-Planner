import test from 'node:test';
import assert from 'node:assert/strict';
import {qualitySchedule,selectQualityCases,verifiedPrefix} from '../scripts/quality-cases.mjs';

test('the frozen quality cohort starts with the nine reviewed errors and excludes early completion',async()=>{
  const cases=qualitySchedule();
  assert.deepEqual(cases.filter(c=>c.known),cases.slice(0,9));
  assert.deepEqual(cases.slice(0,9).map(c=>c.index).sort((a,b)=>a-b),[37,63,67,86,91,134,135,136,179]);
  assert.equal(cases.length,27);
  assert.equal(new Set(cases.map(c=>c.index)).size,27);
  assert.ok(cases.every(c=>c.id==='Q'+c.index&&c.index!==189));
  assert.deepEqual(Object.fromEntries([...Map.groupBy(cases,c=>c.code)].map(([k,v])=>[k,v.length])),
    {WRONG_UPGRADE:19,WRONG_EFFECT:5,WRONG_SKILL_REASON:1,UNKNOWN_DAMAGE_SOURCE:2});
  await assert.rejects(selectQualityCases({beforeQuality:{sha256:'other'},optimized:{}}),/QUALITY_RELEASE_CHANGED/)
});

// Synthetic sessions exercise the real offline runOne gateway and its field
// projection without reading an account, saved games or an installed release.
function fixture(index=94){
  const position=qualitySchedule().find(c=>c.index===index);
  const full={itemKeys:['i1','i2'],weights:[70,30],reason:'旧说明'};
  const answer=(id,name,args)=>({tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
  const replies=[answer('a','validate_plan',full)];
  if(index===94)replies.push(answer('b','validate_plan',{...full,reason:'仅改写文字'}));
  replies.push(answer('c','submit_recommendation',{validationRef:'OLD_RECEIPT',digest:'OLD_PROOF'}));
  const decision={kind:'build',routes:[{steps:[1]},{steps:[2]}],weights:full.weights,reason:'仅改写文字'};
  const sample={...position,record:{decision},ctx:{},frame:{},slot:1,replies};
  const base={
    pack:{lib:{}},defaults:()=>({}),
    Session:class{ingestObservation(frame){this.snapshot=frame} decisions={}},
    commitValidated({session,ctx,result,emit}){
      session.decisions.build={...result.decision,runId:ctx.runId};
      emit('decision.published',{})
    }
  };
  const request=(round,reasonOnly)=>({round,messages:[],tools:[{function:{name:'validate_plan',
    parameters:{properties:reasonOnly?{reason:{}}:{itemKeys:{},reason:{},comparisons:{}}}}}]});
  const beforeQuality={...base,async execute({gateway,emit}){
    for(let round=1;round<replies.length;round++)await gateway(request(round,round>1));
    emit('plan.validated',{});
    emit('plan.submitted',{});
    return {status:'validated',decision}
  }};
  const optimized={...base,async execute({gateway,emit}){
    await gateway(request(1,false));
    if(index===94){
      emit('tool.failed',{code:'ALTERNATIVE_REASON'});
      await gateway(request(2,true))
    }
    emit('tool.failed',{code:position.code});
    await gateway(request(replies.length,index!==63))
  }};
  return {sample,builds:{beforeQuality,optimized}}
}

test('a preceding correction is projected without leaking the historical submission or changing history',async()=>{
  const {sample,builds}=fixture();
  const saved=structuredClone(sample.replies);
  const prefix=await verifiedPrefix(builds,sample);
  assert.equal(prefix.length,2);
  assert.deepEqual(prefix[0],saved[0]);
  assert.deepEqual(JSON.parse(prefix[1].tool_calls[0].function.arguments),{reason:'仅改写文字'});
  assert.doesNotMatch(JSON.stringify(prefix),/OLD_|validationRef|digest|submit_recommendation/);
  prefix[0].tool_calls[0].id='new';
  assert.deepEqual(sample.replies,saved)
});

test('a direct failed validation can lead to either a rerank or a reason-only request',async()=>{
  for(const index of [63,144]){
    const {sample,builds}=fixture(index);
    assert.deepEqual(await verifiedPrefix(builds,sample),sample.replies.slice(0,-1))
  }
});

test('stale proofs, an unexpected rejection or a changed historical choice cannot enter a prefix',async()=>{
  const {sample,builds}=fixture(144);
  const call=sample.replies[0].tool_calls[0].function;
  call.arguments=JSON.stringify({reason:'OLD_PROOF'});
  await assert.rejects(verifiedPrefix(builds,sample),/QUALITY_PREFIX_UNSAFE/);
  await assert.rejects(verifiedPrefix(builds,{...sample,code:'WRONG_EFFECT'}),/QUALITY_REJECTION_CHANGED/);
  const changed={...sample,record:{decision:{...sample.record.decision,weights:[60,40]}}};
  await assert.rejects(verifiedPrefix(builds,changed),/QUALITY_BASELINE_CHANGED/)
});
