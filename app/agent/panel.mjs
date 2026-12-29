import {hudReason} from './coach-guidance.mjs';
export function panel(lib,decisions,current,me){
  const live=d=>d?.source==='agent'&&d.expiresAt>Date.now()&&d.knowledgeId===lib.knowledgeId?d:null;
  const draft=current.mode==='draft',main=live(draft?decisions.draft:decisions.build),skill=live(decisions.skill);
  const d=main??skill;
  if(!d)return null;
  const ids=main?draft?[main.itemId]:main.routes.map(r=>r.steps[0]):[];
  const cards=ids.map((id,i)=>({id,name:lib.items[id].name,label:draft?'选中':(main.weights?.[i]??100)+'%',slot:draft?['左','中','右'][d.cardIndex]:null}));
  const full=me?.levels?.length===4&&me.levels.every(n=>n===3);
  const empty=full?'已全部点满':!me?.levels?.some(Number.isInteger)?'等待技能等级':'—';
  return {runId:d.runId,draft,cards,reason:hudReason(lib,d,me),referenceVersion:d.referenceVersion,gameSec:d.gameSec,
    skill:skill?(skill.slot+1)+' · '+(lib.heroes[me?.hero]?.skills[skill.slot]?.name??'')+(skill.action==='upgrade'?' ↑':''):empty}
}

// Display-only history. Never reinsert expired decisions in the session or audit them as new.
export class LastAdvice {
  clear(){this.saved=null}
  show(fresh,notice,scope,me,expiresAt){
    const levels=JSON.stringify(me?.levels);
    if(!scope||this.saved?.scope!==scope||this.saved?.expiresAt<=Date.now()||
       this.saved?.levels!==levels||this.saved?.panel.cards.some(c=>me?.items?.includes(c.id)))this.clear();
    if(fresh){
      if(fresh.cards.length&&scope&&!fresh.draft)
        this.saved={scope,panel:structuredClone(fresh),levels,expiresAt:expiresAt??Date.now()+90000};
      else this.clear();
      return {...fresh,notice}
    }
    if(!this.saved)return null;
    const {runId,...old}=structuredClone(this.saved.panel);
    return {...old,previous:true,notice:notice||'等待更新'}
  }
}
