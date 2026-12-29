// Dedicated pipe per utility process. Only the desktop gateway sees credentials.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const base=fileURLToPath(new URL('../../backend/',import.meta.url));

export function launch(args=[]){
  const exe=join(base,'planner.exe'),packed=existsSync(exe);
  const python=packed?exe:join(base,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(systemroot|windir|temp|tmp|localappdata|programdata|userprofile)$/i.test(k)));
  return spawn(python,packed?args:[join(base,'entry.py'),...args],{windowsHide:true,cwd:base,
    stdio:['pipe','pipe','ignore'],env:{...env,PYTHONUTF8:'1',PYTHONNOUSERSITE:'1'}})
}
