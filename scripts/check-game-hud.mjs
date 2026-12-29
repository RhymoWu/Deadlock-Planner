// Requires the game in the foreground. Use packaged app code and the real
// focus worker, but no collector, global hotkeys, live data or user profile.
import {app,utilityProcess,BrowserWindow,globalShortcut} from 'electron';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {dir} from './release-path.mjs';

const hotkeys={};
globalShortcut.register=(key,cb)=>{hotkeys[key]=cb;return true};
utilityProcess.fork=()=>Object.assign(new EventEmitter(),{
  stdout:new PassThrough(),stderr:new PassThrough(),postMessage(){}
});
fs.mkdirSync('.work',{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.resolve('.work/viewport-')));
setTimeout(()=>app.exit(5),15000).unref();
async function run(){
  await import(pathToFileURL(path.resolve(dir,'resources/app/app/main.mjs')).href);
  await app.whenReady();
  await sleep(1000);
  const [hud]=BrowserWindow.getAllWindows();
  assert.ok(!hud.isVisible());
  hud.setOpacity(0.01);
  hotkeys['Alt+Shift+P']();
  for(let i=0;i<40&&!hud.isVisible();i++)await sleep(100);
  assert.ok(hud.isVisible(),'Deadlock foreground not detected');
  await sleep(200);
  assert.ok(hud.isAlwaysOnTop()&&!hud.isFocused());
  assert.match(await hud.webContents.executeJavaScript('document.body.innerText'),/置顶自检/);
  console.log('Active viewport HUD',hud.getBounds());
  hud.setAlwaysOnTop(false);
  for(let i=0;i<12&&!hud.isAlwaysOnTop();i++)await sleep(75);
  assert.ok(hud.isVisible()&&hud.isAlwaysOnTop()&&!hud.isFocused(),'lost topmost or foreground');
  console.log('PASS real foreground and native topmost recovery');
  app.quit()
}
run().catch(e=>{console.error(e);app.exit(1)})
