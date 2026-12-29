// Dedicated pipe per utility process. Only the desktop gateway sees credentials.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const base=fileURLToPath(new URL('../../backend/',import.meta.url));

// The utility process also starts the Python child. Keep both environments
// independent of PATH, inherited Python virtualenvs and provider credentials.
const systemKeys=['SystemRoot','windir','TEMP','TMP','APPDATA','LOCALAPPDATA','ProgramData',
  'USERPROFILE','ProgramFiles','ProgramFiles(x86)','ProgramW6432'];
export function runtimeEnv(source=process.env){
  const values=new Map(Object.entries(source).map(([key,value])=>[key.toLowerCase(),value]));
  const env={};
  for(const key of systemKeys){
    const value=values.get(key.toLowerCase());
    if(value)env[key]=value
  }
  if(env.SystemRoot||env.windir){env.SystemRoot??=env.windir;env.windir??=env.SystemRoot}
  if(env.TEMP||env.TMP){env.TEMP??=env.TMP;env.TMP??=env.TEMP}
  return env
}

export function launch(args=[]){
  const exe=join(base,'planner.exe'),entry=join(base,'entry.py');
  // Missing portable files must trigger the normal pre-request fallback.
  // Only a source checkout may start its own local virtualenv.
  const packed=existsSync(exe)||!existsSync(entry);
  const python=packed?exe:join(base,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  return spawn(python,packed?args:[entry,...args],{windowsHide:true,cwd:base,
    stdio:['pipe','pipe','ignore'],env:{...runtimeEnv(),PYTHONUTF8:'1',PYTHONNOUSERSITE:'1'}})
}
