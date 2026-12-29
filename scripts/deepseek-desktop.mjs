import {historyFolder,existingProfile} from '../app/agent/profile-path.mjs';
import {app,BrowserWindow,ipcMain,safeStorage,utilityProcess} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {endpoint,model} from './deepseek-pairs.mjs';

// Extract only the encrypted OSCrypt state required by Electron for this user.
// Do not point userData at a production profile or write keys to the test ledger.
export async function getCredential(live,profile) {
  let key=live?(process.env.DEEPSEEK_API_KEY||
    (process.env.PLANNER_EVAL_PROVIDER==='deepseek'&&process.env.PLANNER_EVAL_KEY)):null;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.PLANNER_EVAL_KEY;
  let encrypted;
  if (live&&!key) {
    for (const name of [path.basename(existingProfile(process.env.APPDATA)),historyFolder]) {
      const local=file=>path.join(process.env.APPDATA,name,file);
      if (!fs.existsSync(local('key.bin')) || !fs.existsSync(local('settings.json'))) continue;
      const {settings}=JSON.parse(fs.readFileSync(local('settings.json'),'utf8'));
      if (settings?.provider!=='deepseek'||settings.agentConsent!==true) continue;
      const {os_crypt}=JSON.parse(fs.readFileSync(local('Local State'),'utf8'));
      const state=path.join(profile,'Local State');
      fs.writeFileSync(state,JSON.stringify({os_crypt}),{flag:'wx'});
      app.once('quit',()=>{try{fs.unlinkSync(state)}catch{}});
      encrypted=fs.readFileSync(local('key.bin'));
      break;
    }
  }
  if (live&&!encrypted&&!key) throw Error('NO_DEEPSEEK_KEY');
  await app.whenReady();
  if (!live) return 'offline-check-only';
  if (encrypted) {
    try {
      const saved=JSON.parse(safeStorage.decryptString(encrypted));
      if (saved.host==='deepseek') key=saved.key;
    } catch {throw Error('CREDENTIAL_UNAVAILABLE')}
  }
  if (typeof key!=='string'||!key.trim()) throw Error('CREDENTIAL_UNAVAILABLE');
  return key.trim();
}

export async function lane(build,key) {
  const {dir,pack,Controller,Audit,providers}=build;
  if (providers.deepseek.url!==endpoint||providers.deepseek.model!==model) throw Error('PROVIDER_MISMATCH');
  const hud=new BrowserWindow({width:400,height:460,show:false,focusable:false,frame:false,
    skipTaskbar:true,opacity:0.01,alwaysOnTop:true,webPreferences:{
    preload:path.join(dir,'preload.cjs'),sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  hud.webContents.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},
    (_,reply)=>reply({cancel:true}));
  await hud.loadFile(path.join(dir,'overlay.html'));
  // Hidden Chromium windows can throttle RAF to 1 Hz despite backgroundThrottling.
  hud.setIgnoreMouseEvents(true);
  hud.showInactive();
  const audit=new Audit(':memory:');
  const agent=new Controller({audit,key:()=>key,seed:pack,pack:()=>pack,
    fork:(...a)=>utilityProcess.fork(...a),push:()=>{}});
  return {agent,audit,hud,build,close(){
    agent.active?.finish('CANCELLED');
    agent.autoWorker?.stop();hud.destroy();audit.db.close();
  }};
}
export function paint(hud,data) {
  if (!data) return Promise.resolve(null);
  return new Promise(resolve=>{
    const renderId=randomUUID();
    function done(time) {
      clearTimeout(timer);ipcMain.removeListener('overlay-frame',onFrame);resolve(time);
    }
    function onFrame(event,id) {
      if (event.sender===hud.webContents&&event.senderFrame===hud.webContents.mainFrame&&id===renderId)
        done(performance.now());
    }
    const timer=setTimeout(()=>done(null),2500);
    ipcMain.on('overlay-frame',onFrame);
    hud.webContents.send('overlay',{...data,renderId});
  });
}
