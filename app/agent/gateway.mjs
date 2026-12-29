import {limits,redact} from './policy.mjs';
import {DatabaseSync} from 'node:sqlite';
export const providers={
  deepseek:{url:'https://api.deepseek.com/chat/completions',model:'deepseek-v4-flash'},
  openai:{url:'https://api.openai.com/v1/chat/completions',model:'gpt-4.1-mini'}
};
const publicRef=value=>/^kb-\d+-zh-[0-9a-f]{12}(?:\/(?:item|hero|skill|scenario|rule):[\w-]{1,16})?$/.test(value);
const fail=code=>{throw Error(code)};
export class Audit {
  constructor(file){
    this.db=new DatabaseSync(file);
    this.db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS usage(id TEXT PRIMARY KEY,body TEXT); CREATE TABLE IF NOT EXISTS trace(seq INTEGER PRIMARY KEY,run TEXT,at INTEGER,body TEXT)');
    this.trim()
  }
  trim(){
    this.trimAt=Date.now()+300000;this.newBytes=0;
    this.db.prepare('DELETE FROM trace WHERE at < ?').run(Date.now()-7*86400000);
    this.db.exec('DELETE FROM trace WHERE seq IN (SELECT seq FROM (SELECT seq,sum(length(CAST(body AS BLOB))) OVER (ORDER BY seq DESC) AS n FROM trace) WHERE n>104857600)')
  }
  book(id){
    const row=this.db.prepare('SELECT body FROM usage WHERE id=?').get(id);
    return row?JSON.parse(row.body):{calls:0,input:0,output:0,tokens:0,pending:0}
  }
  save(id,book){this.db.prepare('INSERT OR REPLACE INTO usage VALUES(?,?)').run(id,JSON.stringify(book))}
  log(run,event,data={}){
    const at=Date.now();
    const body=JSON.stringify({at,runId:run,event,...data},(k,v)=>{
      if(['apiKey','authorization','accountId','steamId','reasoning_content'].includes(k))return undefined;
      if(typeof v!=='string')return v;
      if(k==='args'){
        try{return JSON.parse(v,(key,val)=>typeof val==='string'&&!publicRef(val)&&!['validationRef','digest'].includes(key)?redact(val):val)}catch{return '[参数无效]'}
      }
      return ['digest','inputDigest','runId','validationRef','evidenceId','entityId','knowledgeId','callId','parent','questionId','dealId'].includes(k)||publicRef(v)?v:redact(v)
    });
    this.db.prepare('INSERT INTO trace(run,at,body) VALUES(?,?,?)').run(run,at,body);
    this.newBytes+=Buffer.byteLength(body);
    // Avoid a synchronous scan of up to 100 MiB on each HUD refresh.
    if(event==='run.ended'&&(at>=this.trimAt||this.newBytes>=1048576))this.trim()
  }
  rows(limit=500){
    return this.db.prepare('SELECT seq,body FROM trace ORDER BY seq DESC LIMIT ?').all(limit).map(r=>({seq:r.seq,...JSON.parse(r.body)}))
  }
  clear(){this.db.exec('DELETE FROM trace')}
}
export function gateway({audit,budgetId,settings,key,ctx,signal,request=fetch,emit}){
  const cap=limits(ctx.task,ctx.coach),provider=providers[settings.provider];
  let spent=0,requests=0;
  return async({messages,tools,round,localSubmit=false,policy})=>{
    if(!settings.agentConsent||!key||!provider)fail('DISABLED');
    if(signal.aborted)fail('CANCELLED');
    const timeout=Math.min(8000,ctx.expiresAt-Date.now());
    if(timeout<=0)fail('TIMEOUT');
    const book=audit.book(budgetId);
    // Keep enough turns for validation and, only on the old loop, a remote submit.
    const local=localSubmit===true&&ctx.source==='auto';
    const required=ctx.coach&&!local&&tools.some(t=>t.function.name==='validate_plan')?2:1;
    if(ctx.coach&&book.calls+required+1>settings.calls)tools=tools.filter(t=>!['search_item_knowledge','get_item_statistics'].includes(t.function.name));
    const expected={model:provider.model,max_tokens:cap.output,...(ctx.coach?{temperature:0}:{}),...(settings.provider==='deepseek'?{thinking:{type:'disabled'}}:{})};
    if(policy&&JSON.stringify(policy)!==JSON.stringify(expected))fail('INVALID_PROVIDER');
    const body=JSON.stringify({...(policy??expected),tools,messages});
    const reserve=Buffer.byteLength(body)+cap.output+128;
    if(++requests>cap.rounds||spent+reserve>cap.tokens||book.calls+required>settings.calls||book.tokens+reserve>settings.tokens)fail('BUDGET_EXHAUSTED');
    const started=performance.now();
    try{
      emit('model.requested',{round,reserve});
      audit.save(budgetId,{...book,calls:book.calls+1,tokens:book.tokens+reserve,pending:book.pending+1})
    }catch{
      try{emit('model.failed',{round,code:'STORAGE',pending:false})}catch{}
      fail('STORAGE')
    }
    let settled=false;
    try{
      const r=await request(provider.url,{method:'POST',body,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)]),
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'}});
      if(!r.ok){
        const retry=r.headers?.get?.('retry-after');
        const delay=Number.isFinite(Number(retry))?Number(retry)*1000:Date.parse(retry)-Date.now();
        await r.body?.cancel();
        throw Object.assign(Error('HTTP_'+r.status),{retryAfterMs:Number.isSafeInteger(delay)&&delay>0?delay:0})
      }
      const data=await r.json(),u=data.usage;
      const billed=Number.isSafeInteger(u?.total_tokens)&&u.total_tokens>0;
      const used=billed?u.total_tokens:reserve;
      spent+=used;
      if(billed){
        const b=audit.book(budgetId);
        try{audit.save(budgetId,{...b,tokens:b.tokens+used-reserve,input:b.input+(u.prompt_tokens||0),
          output:b.output+(u.completion_tokens||0),pending:b.pending-1})}catch{fail('STORAGE')}
      }
      settled=true;emit('model.completed',{round,used,pending:!billed,durationMs:Math.round(performance.now()-started)});
      if(signal.aborted)fail('CANCELLED');
      if(spent>cap.tokens||audit.book(budgetId).tokens>settings.tokens)fail('BUDGET_EXHAUSTED');
      const msg=data.choices?.[0]?.message;
      if(!msg)fail('INVALID_RESPONSE');
      return {content:msg.content,tool_calls:msg.tool_calls,...(policy?{billedTokens:used}:{})}
    }catch(e){
      const code=signal.aborted?'CANCELLED':e.name==='TimeoutError'?'TIMEOUT':/^(HTTP_\d+|STORAGE|BUDGET_EXHAUSTED|INVALID_RESPONSE)$/.test(e.message)?e.message:'NETWORK';
      if(!settled)emit('model.failed',{round,code,pending:true});
      throw Object.assign(Error(code),{retryAfterMs:e.retryAfterMs})
    }
  }
}
