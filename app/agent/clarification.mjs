import {forbidsActive,redact} from './policy.mjs';
import {digest} from '../knowledge/retrieve.mjs';

function restrictsActive({field,question},choice){
  const answer=choice.replace(/[\s。！!，,]+/g,'');
  if(/^(不用|不必|无需|不要|不)(排除|禁用|禁止|限制)/.test(answer))return false;
  if(forbidsActive(answer))return true;
  // Prefer the question the player saw. "否" has opposite meanings for exclusion and permission.
  const topic=/主动/.test(question)?question:field;
  if(!/主动/.test(topic))return false;
  if(/^(禁用|排除|禁止|不带|不买|不允许)$/.test(answer))return true;
  const excludes=/(排除|禁用|禁止|避免|拒绝|不买|不带|不用|不能|不允许|限制).{0,8}主动|主动.{0,8}(排除|禁用|禁止)/.test(topic);
  if(/^(是|是的|对|需要|要|可以|好|yes)$/i.test(answer))return excludes;
  if(/^(不|否|不是|不需要|不必|不要|不用|不能|不可以|不行|no)$/i.test(answer))return !excludes;
  return false
}

// The main process and worker each hold their own copy of the original request.
// Bind the answer to that request without extending its deadline or changing its identity.
export function applyClarification(ctx,pending,index){
  if(pending.runId!=null&&pending.runId!==ctx.runId)throw Error('STALE_STATE');
  if(index===-1)throw Error('CANCELLED');
  if(!Number.isInteger(index)||typeof pending.choices?.[index]!=='string')throw Error('INVALID_ANSWER');
  const answer=redact(pending.choices[index]).trim(),field=redact(pending.field);
  // A generated choice cannot silently lift a player's explicit restriction.
  ctx.noActive=!!(ctx.noActive||restrictsActive(pending,answer));
  const suffix='。补充：'+field+' '+answer;
  ctx.question=ctx.question.slice(0,Math.max(0,320-suffix.length))+suffix;
  ctx.inputDigest=digest([ctx.inputDigest,pending.questionId,field,answer,ctx.noActive,ctx.question]);
  return ctx
}

// A pause must also expire in standalone replay tests, which have no Electron controller.
export async function waitForAnswer(clarify,pending,signal){
  if(signal?.aborted)throw Error('CANCELLED');
  let timer,cancel;
  try{
    const deadline=new Promise((_,reject)=>{
      cancel=()=>reject(Error('CANCELLED'));
      signal?.addEventListener('abort',cancel,{once:true});
      timer=setTimeout(()=>reject(Error('TIMEOUT')),Math.max(0,pending.expiresAt-Date.now()))
    });
    const index=await Promise.race([deadline,clarify(structuredClone(pending))]);
    if(index===-1||signal?.aborted)throw Error('CANCELLED');
    if(Date.now()>=pending.expiresAt)throw Error('TIMEOUT');
    if(!Number.isInteger(index)||index<0||index>=pending.choices.length)throw Error('INVALID_ANSWER');
    return index
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel)
  }
}
