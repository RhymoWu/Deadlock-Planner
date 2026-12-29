export const providers={
  deepseek:{url:'https://api.deepseek.com/chat/completions',model:'deepseek-v4-flash'},
  openai:{url:'https://api.openai.com/v1/chat/completions',model:'gpt-4.1-mini'}
};
export function preview(lib,me,result){
  if(!me||!result?.routes?.length)return null;
  return {hero:lib.heroes[me.hero].name,phase:result.phase,
    routes:result.routes.map((r,k)=>({id:k,items:r.steps.map(s=>lib.items[s.id].name),scores:r.steps[0].parts,
      evidence:r.steps[0].why??'build',reason:r.steps[0].reason}))}
}
export function checkProposal(p,context){
  const row=Number.isInteger(p?.route)&&context.routes[p.route];
  return !!row&&p.evidence===row.evidence&&['build','safety','style','execution'].includes(p.focus)
    &&(p.focus!=='safety'||p.evidence!=='build')
}
export class Reviewer{
  constructor(persist,request=fetch){this.persist=persist;this.request=request}
  stop(){this.controller?.abort();this.pending=null}
  async run(task){
    if(this.controller){this.pending=task;return}
    if(!task.current())return;
    const {ledger,settings,context,report}=task;
    const provider=providers[settings.provider];
    const body=JSON.stringify({model:provider.model,max_tokens:160,
      ...(settings.provider==='deepseek'?{thinking:{type:'disabled'}}:{}),
      response_format:{type:'json_object'},messages:[
        {role:'system',content:'Review Deadlock routes for a beginner. Scores are hero fit, stats, situation, synergy, preference, execution. Respond only as JSON {"route":0,"evidence":"build","focus":"build"}. Choose an existing route index and copy its evidence. focus is build, safety (only for numbered evidence), style or execution. Abstain with {} if uncertain.'},
        {role:'user',content:JSON.stringify(context)}]});
    const reserve=Buffer.byteLength(body)+416;
    if(ledger.calls>=settings.calls||ledger.tokens+reserve>settings.tokens||settings.strict)return report('budget');
    const ctrl=this.controller=new AbortController();
    try{
      ledger.calls++;ledger.tokens+=reserve;
      try{this.persist()}catch{
        ledger.calls--;ledger.tokens-=reserve;
        return report('storage')
      }
      const r=await this.request(provider.url,{method:'POST',redirect:'error',
        signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(2500)]),
        headers:{Authorization:'Bearer '+task.key,'Content-Type':'application/json'},body});
      if(!r.ok){await r.body?.cancel();return report('http_'+r.status)}
      const data=await r.json(),usage=data.usage;
      if(Number.isSafeInteger(usage?.total_tokens)&&usage.total_tokens>0){
        ledger.tokens+=usage.total_tokens-reserve;
        ledger.input+=(usage.prompt_tokens||0);ledger.output+=(usage.completion_tokens||0);this.persist()
      }
      if(ctrl.signal.aborted)return report('cancelled');
      if(!task.current())return report('stale');
      const p=JSON.parse(data.choices[0].message.content);
      if(!checkProposal(p,context))return report('invalid');
      report('shadow',{route:p.route,focus:p.focus})
    }catch(e){report(ctrl.signal.aborted?'cancelled':e.name==='TimeoutError'?'timeout':'failed')}
    finally{this.controller=null;const next=this.pending;this.pending=null;if(next)void this.run(next)}
  }
}
