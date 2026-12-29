// Verify the packaged renderer offline in a hidden, independently resizable window.
import {app,BrowserWindow} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {dir as releaseDir} from './release-path.mjs';
fs.mkdirSync('.work',{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.resolve('.work/layout-')));
app.disableHardwareAcceleration();
async function test(){
 await app.whenReady();
 // Exercise a narrow view, a full-size view and the maximum desktop scale.
 const fixture={previous:true,referenceVersion:6916,gameSec:988,notice:'预算不足 · 请查看设置',
   cards:['元灵压制','秘术脆弱','超速冷却'].map((name,k)=>({name,label:['62%','22%','16%'][k]})),skill:'3 · 明辉匕首',
   reason:'先拿明辉匕首蹭到灵魅，压下她的射速再对枪。'};
 // The live HUD is locked to the tracked window. Use the same renderer in a separate test viewport.
 const distApp=path.resolve(process.argv.includes('--pack')?path.join(releaseDir,'resources/app/app'):'app');
 const testPanel=new BrowserWindow({show:false,frame:false,transparent:true,webPreferences:{preload:path.join(distApp,'preload.cjs'),backgroundThrottling:false}});
 await testPanel.loadFile(path.join(distApp,'overlay.html'));
 for(const width of [220,306,337]){
   testPanel.setContentSize(width,Math.round(width*245/306));
   for(const reason of [fixture.reason,'元灵压制'+'测'.repeat(46)]){
     testPanel.webContents.send('overlay',{...fixture,reason});
     await sleep(120);
     const state=await testPanel.webContents.executeJavaScript(`({
       width:innerWidth,
       fits:document.querySelector('main').getBoundingClientRect().bottom<=innerHeight+.5,
       notice:document.querySelector('#notice').textContent,
       reason:document.querySelector('#reason').textContent,
       clipped:[...document.querySelectorAll('label,output,#notice,header b')].some(n=>n.scrollWidth>n.clientWidth+1||n.scrollHeight>n.clientHeight+1)
     })`);
     assert.equal(state.reason,reason);
     assert.equal(state.notice,fixture.notice);
     assert.ok(Math.abs(state.width-width)<=2&&state.fits&&!state.clipped,JSON.stringify(state))
   }
 }
 await new Promise(resolve=>{testPanel.once("closed",resolve);testPanel.close()});
 console.log('PASS compact, normal and wide HUD with long reasons, compatibility tag and notice')
}
test().then(()=>app.quit()).catch(e=>{console.error(e);app.exit(1)});
