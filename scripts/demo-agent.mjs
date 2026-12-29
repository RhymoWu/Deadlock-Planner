import fs from 'node:fs';
import {fixtures,fixtureRun} from '../tests/agent/phase1.mjs';
import {readSeed} from '../app/knowledge/store.mjs';
import {Session,defaults} from '../app/session.mjs';
import {Audit} from '../app/agent/gateway.mjs';
import {panel} from '../app/agent/panel.mjs';
import {plan} from '../app/planner.mjs';
const {lib}=readSeed(),s=new Session(lib,[],{settings:{...defaults(),agentConsent:true},profiles:{}},()=>{},'demo');
s.confirm(['01'],0,null);
const q=fixtures.find(([id])=>id==='B01')[1],audit=new Audit(':memory:');
const active=1378931225,passive=805079544;
const lookup=query=>['search_item_knowledge',{scope:'item',query,topK:1}];
const validate=id=>rows=>{
  const refs=rows.flatMap(r=>r.data?.hits??[]).filter(e=>e.entityId==='state:threat'||e.entityId==='item:'+id).map(e=>e.evidenceId);
  return [['validate_plan',{draftDecision:{kind:'build',objective:'避免新增主动操作',routes:[{steps:[id],evidenceIds:refs}],
    reason:id===active?'尝试免疫子弹伤害':'短时间受到高额武器伤害时，武器防护能触发屏障。',
    limitations:['未确认余额，请在商店核对'],replanOn:['inventory_changed','threat_expired']}}]]
};
const {events,ctx}=await fixtureRun(s,'recommend',q,[
  [['get_player_build',{slot:'self',includeSkills:true}],['analyze_threats',{enemySlots:[],signals:['cases']}]],
  [lookup('铜皮铁骨'),lookup('武器防护')],
  validate(active),validate(passive),
  rows=>{const {validationRef,digest}=rows.at(-1).data;return [['submit_recommendation',{validationRef,digest}]]}
]);
audit.log(ctx.runId,'run.started',{question:q,task:ctx.task,inputDigest:ctx.inputDigest,knowledgeId:ctx.knowledgeId,source:'fixture'});
for(const {event,...data} of events)audit.log(ctx.runId,event,data);
audit.log(ctx.runId,'decision.published',{decision:s.decisions.build});
audit.log(ctx.runId,'run.ended',{code:'published'});
const cards=panel(lib,s.decisions,s.current,s.me).cards;
// Separately run the baseline only after the fixed agent transcript has ended.
const baseline=plan(lib,s.snapshot,s.slot).routes.map(r=>lib.items[r.steps[0].id].name);
const report={note:'离线协议演示。所有模型调用均为固定回包，未产生模型费用。基线独立执行，仅作为对照。',cards,baseline,events:audit.rows().reverse()};
fs.writeFileSync('docs/agent-demo.json',JSON.stringify(report,null,2)+'\n');
audit.db.close();
console.log(report.cards,report.baseline)
