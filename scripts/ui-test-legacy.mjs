import { _electron as electron } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const dist=process.argv.includes('--pack');
fs.mkdirSync('.work',{recursive:true});
const dir=fs.mkdtempSync(path.resolve('.work/ui-'));
const archive=path.join(dir,'matches/123456789');
fs.mkdirSync(archive,{recursive:true});
for(const f of ['broadcast.jsonl','broadcast-latest.json','match.json'])fs.copyFileSync('m0/matches/123456789/'+f,path.join(archive,f));
import {executable} from './release-path.mjs';
const instance=await electron.launch({executablePath:dist?path.resolve(executable):undefined,
 args:[...dist?[]:['.'],'--studio','--user-data-dir='+dir],timeout:20000});
const errors=[];
try{
 const win=await instance.firstWindow({timeout:10000});
 await new Promise(r=>setTimeout(r,700));
 console.log(instance.windows().map(w=>w.url()));
 const page=instance.windows().find(w=>w.url().endsWith('/index.html'))??win;
 page.setDefaultTimeout(4500);
 page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 const click=(a,v)=>page.locator('[data-act="'+a+'"]'+(v!=null?'[data-val="'+v+'"]':'')).first().click();
 const tab=k=>page.locator('nav [data-val="'+k+'"]').click();
 const shot=async key=>{await page.waitForTimeout(200);await page.screenshot({path:'.work/'+key+'.png',fullPage:true})};
 page.on('console',e=>console.log(e.text().slice(0,160)));
 if(!await page.locator('.card').count()){
   console.log('initial',page.url(),await page.evaluate(()=>[typeof window.planner,document.body.innerText.slice(0,80)]));
   await page.reload()
 }
 await page.waitForSelector('.card');
 await shot('desktop');
 await click('overlay');
 await page.waitForTimeout(350);
 const hud=instance.windows().find(w=>w.url().endsWith('overlay.html'));
 await hud.locator('article').first().waitFor();
 const checkPanel=async(mode,name)=>{
   await hud.locator('header b').filter({hasText:mode}).waitFor();
   await hud.evaluate(()=>document.fonts.ready.then(()=>true));
   await hud.waitForTimeout(300);
   const view=await hud.evaluate(()=>({
     labels:[...document.querySelectorAll('label')].map(e=>e.textContent),
     weights:[...document.querySelectorAll('output')].map(e=>parseInt(e.textContent)),
     icons:[...document.querySelectorAll('canvas')].map(c=>c.width),
     fonts:[...document.fonts].map(f=>f.status),
     reason:document.querySelector('#reason').textContent,
     fits:document.querySelector('#reason').scrollHeight<=document.querySelector('#reason').clientHeight+1&&
       document.querySelector('footer').getBoundingClientRect().bottom<=innerHeight,
     footer:document.querySelector('footer').textContent
   }));
   console.log(mode,view);
   assert.deepEqual(view.icons,[200,200,200]);
   assert.deepEqual(view.fonts,['loaded','loaded']);
   assert.deepEqual(view.weights,[...view.weights].sort((a,b)=>b-a));
   assert.equal(view.weights.reduce((x,y)=>x+y),100);
   assert.ok(view.footer.startsWith('推荐下一步技能加点：'));
   assert.ok(view.fits&&view.reason.includes(view.labels[0]));
   await hud.screenshot({path:'.work/'+name+'.png',omitBackground:true});
 };
 await checkPanel('标准模式','hud-standard');
 await click('overlay');
 await tab(1);await click('archive','123456789');await click('select',7);
 await page.evaluate(()=>window.planner.send('seek',547));
 await page.getByText('没有可验证的购买路线，请核对栏位').waitFor();
 await tab(1);await click('source','demo');await click('seek',1);await click('seek',2);
 await page.locator('.best').getByText('铜皮铁骨').waitFor();
 await click('overlay');await checkPanel('标准模式','hud-counter');await click('overlay');
 await shot('demo');
 if(process.argv.includes('--hud-only')){
   await tab(1);await click('source','draft');await click('overlay');await checkPanel('街头乱斗','hud-draft');
   assert.deepEqual(errors,[]);
   console.log('HUD smoke passed');
 }else{
 await click('evidence');await page.locator('[name="risk"][value="01"]').uncheck();
 await click('confirm');await page.locator('.best').getByText('毒弹').waitFor();
 await click('like');await tab(4);await shot('trace');
 await tab(5);await click('undo');
 await page.locator('#key').fill('fake-key-PLANNER-test');await page.check('#remember');await click('key');
 await page.getByText(/已加密保存/).waitFor();assert.ok(!fs.readFileSync(path.join(dir,'key.bin')).includes('fake-key-PLANNER-test'));
 await click('deleteKey');assert.ok(!fs.existsSync(path.join(dir,'key.bin')));
 await tab(3);await click('book','item');await page.fill('#search','铜皮铁骨');await click('read',1378931225);
 await tab(1);await click('source','draft');await shot('draft');await click('overlay');await checkPanel('街头乱斗','hud-draft');await click('overlay');
 await click('seek',1);assert.equal(await page.locator('.card').count(),3);
 await tab(2);await click('deal');await page.getByText('手动乱斗',{exact:true}).waitFor();
 await tab(1);await click('auto');await page.waitForTimeout(4000);
 console.log('monitor',await page.locator('.strip').innerText(),await page.locator('.empty').innerText());
 assert.ok(fs.existsSync(path.join(dir,'matches/probe.jsonl')));
 await tab(1);await click('stop');
 await tab(1);await click('source','sample');await click('select',2);await page.waitForTimeout(300);
 assert.deepEqual(errors,[]);
 for(const f of ['decisions.jsonl','settings.json','matches/probe.jsonl'])assert.ok(!fs.readFileSync(path.join(dir,f),'utf8').includes('fake-key-PLANNER-test'));
 console.log('UI smoke passed',dist?'portable':'dev')
 }
}finally{await instance.close()}
