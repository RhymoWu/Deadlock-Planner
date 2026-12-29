import {historyFolder} from '../app/agent/profile-path.mjs';
import '../offline.mjs';
import {app} from 'electron';
import {readFileSync,mkdtempSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {strict as assert} from 'node:assert';
import {loadBuilds} from './live-builds.mjs';
import {selectQualityCases} from './quality-cases.mjs';
import {lane,paint} from './deepseek-desktop.mjs';
import {newSession} from './deepseek-pairs.mjs';

app.disableHardwareAcceleration();
process.env.PLANNER_MATCH_DIR=join(process.env.APPDATA,historyFolder,'matches');
const profile=mkdtempSync(resolve('.work/hud-check-'));
app.setPath('userData',profile);
app.setPath('sessionData',profile);
globalThis.fetch=()=>{throw Error('NETWORK_DENIED')};

// Reconstruct the published choices and presentation only. Never claim a second
// model run or reuse old evidence IDs, receipts, assistant messages or digests.
async function main(){
  const report=JSON.parse(readFileSync('.work/migration-paid.json'));
  assert(report.complete);
  await app.whenReady();
  const builds=await loadBuilds({quality:true,migration:true});
  const samples=await selectQualityCases(builds,true);
  const b=builds.optimized,{lib}=b.pack;
  const load=name=>import(pathToFileURL(join(b.dir,'agent',name+'.mjs')).href);
  const {liveFacts,liveDecision}=await load('live');
  const {validatePlan}=await load('policy');
  const desktop=await lane(b,'offline');
  try{
    let frames=0;
    const changed={repair:0,after:0};
    for(const row of report.rows.filter(x=>x.python)){
      const sample=samples.find(s=>s.index===row.index);
      const {ctx,session}=newSession(b,{...sample,id:sample.id+'-'+row.lane});
      const facts=liveFacts(lib,ctx);
      const itemKeys=row.quality.itemIds.map(id=>[...facts.evidence].find(([k,v])=>/^i\d+$/.test(k)&&v.itemId===id)[0]);
      const imbue=row.imbues.find(Boolean);
      const imbueSlot=imbue?lib.heroes[ctx.me.hero].skills.findIndex(s=>s.name===imbue):undefined;
      const d=liveDecision(lib,ctx,facts,{itemKeys,imbueSlot,skillSlot:row.quality.skillSlot??undefined,weights:row.weights,reason:row.reason});
      const live=x=>x&&({...x,runId:ctx.runId,source:'agent',knowledgeId:lib.knowledgeId,expiresAt:Date.now()+20000});
      const view=b.panel(lib,{build:{...live(d),hudTip:row.localTip?row.display:undefined},skill:live(d.skill)},session.current,session.me);
      assert.deepEqual(view.cards.map(c=>c.name),row.items);
      assert.deepEqual(view.cards.map(c=>parseInt(c.label)),row.weights);
      assert.equal(view.skill,row.skill);
      const reason=view.reason;
      assert(reason&&reason.length<=36);
      if(reason!==row.display){
        assert.match(reason,/^用法 · /);
        assert.equal(validatePlan(lib,ctx,{...d,reason,...d.skill?{skill:{...d.skill,reason}}:{}},new Map())??null,null,'BAD_HINT_'+row.index);
        changed[row.lane]++
      }
      if(['元灵防护','武器防护'].includes(row.items[0])){
        assert.doesNotMatch(reason,/先开屏障|解锁后|扛住他的爆发|木桩打人疼/);
      }
      assert(await paint(desktop.hud,view));
      frames++;
    }
    assert.equal(frames,54);
    console.log({frames,changed,requests:0,sha256:b.sha256});
  }finally{desktop.close()}
}
main().then(()=>app.quit()).catch(e=>{console.error(e.stack);app.exit(1)});
