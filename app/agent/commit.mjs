import {digest} from '../knowledge/retrieve.mjs';
import {citedEvidenceDigest,validatePlan} from './policy.mjs';
import {routeFacts} from './tactics.mjs';
import {coachDisplay,guidanceTopic} from './coach-guidance.mjs';

// Shared by the desktop and isolated evaluation sessions. Validation by a worker
// isn't publication. Only the session below may create a decision.published event.
export function currentTask(session,ctx,now=Date.now()){
  return !!session.store.settings.agentConsent && now<ctx.expiresAt &&
    session.epoch===ctx.sessionEpoch && session.revision===ctx.stateRevision &&
    session.lib.knowledgeId===ctx.knowledgeId &&
    (['qa','update'].includes(ctx.task) || (session.fresh() && session.me?.slot===ctx.me?.slot &&
      session.me?.hero===ctx.me?.hero && session.snapshot?.version===ctx.clientVersion));
}

export function commitValidated({session,ctx,result,validated,retrieved=new Map(),emit}){
  if(!currentTask(session,ctx))throw Error('STALE_STATE');
  const d=result?.decision;
  if(result?.status!=='validated'||!d||!validated?.validationRef||
     validated.validationRef!==result.validationRef||validated.digest!==result.digest||
     result.digest!==digest([ctx.runId,ctx.inputDigest,ctx.stateRevision,ctx.knowledgeId,d]))
    throw Error('INVALID_VALIDATION');
  const evidence=new Map((result.evidence??[]).map(x=>[x.evidenceId,x]));
  if(evidence.size!==result.evidence?.length||validated.evidenceDigest!==citedEvidenceDigest(d,evidence)||
     validatePlan(session.lib,ctx,d,ctx.coach?retrieved:evidence))throw Error('INVALID_VALIDATION');
  if(session.decisions[d.kind]?.runId===ctx.runId)throw Error('ALREADY_PUBLISHED');
  if(ctx.coach&&d.routes)emit('purchase.checked',{routes:d.routes.map(r=>({
    item:session.lib.items[r.steps[0]].name,...routeFacts(session.lib,ctx,r)
  }))});
  // Validate the original first. Local usage hints cannot turn a rejected
  // decision into an accepted one and never change its signed-off contents.
  const display=coachDisplay(session.lib,ctx,d,session.lastPlan,reason=>{
    const view={...d,reason,...(d.skill?{skill:{...d.skill,reason}}:{})};
    return !validatePlan(session.lib,ctx,view,retrieved)
  });
  const resultRow=session.commitDecision(ctx,d,decision=>emit('decision.published',{
    decision,digest:result.digest,...(display?.text?{hudTip:display.text}:{})
  }));
  if(display){
    session.lastPlan.tips=display.recent;
    session.lastPlan.topic=guidanceTopic(display.text??d.reason);
    if(display.text)session.decisions.build={...resultRow,hudTip:display.text}
  }
  return resultRow;
}
