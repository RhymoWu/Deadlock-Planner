import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {runtimeEnv} from '../../app/agent/launch.mjs';

const base=fileURLToPath(new URL('../../',import.meta.url));
export function watcherPath(){
  const packed=path.join(base,'app','PlannerWatch.exe');
  if(fs.existsSync(packed)||!fs.existsSync(path.join(base,'app','WindowsWatch.cs')))return packed;
  // Only source checkouts build the helper. The portable app ships the executable.
  const files=['Viewport.cs','WindowsWatch.cs'].map(f=>path.join(base,'app',f));
  const hash=createHash('sha256');
  for(const file of files)hash.update(fs.readFileSync(file));
  const dir=path.join(base,'.work','windows',hash.digest('hex').slice(0,16));
  const exe=path.join(dir,'PlannerWatch.exe');
  if(!fs.existsSync(exe)){
    fs.mkdirSync(dir,{recursive:true});
    const csc=path.join(runtimeEnv().SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
    execFileSync(csc,['/nologo','/platform:x64','/optimize+','/r:System.Web.Extensions.dll','/out:'+exe,...files],
      {windowsHide:true,stdio:['ignore','pipe','pipe']});
  }
  return exe
}

const text=file=>{try{return fs.statSync(file).size<=8*1024*1024?fs.readFileSync(file,'utf8'):''}catch{return ''}};
const file=target=>{try{return fs.statSync(target).isFile()}catch{return false}};
// Do not probe UNC shares, device paths, or resolve registry data against the
// current drive. Steam stores its own root with forward slashes on Windows.
export const localPath=p=>typeof p==='string'&&!p.includes('\0')&&
  (process.platform==='win32'?/^[a-z]:[\\/]/i.test(p):path.isAbsolute(p));
function libraries(steam){
  const data=text(path.join(steam,'steamapps','libraryfolders.vdf'));
  const paths=[steam];
  for(const [,value] of data.matchAll(/^\s*"(?:path|\d+)"\s*"([^"\r\n]+)"/gmi)){
    const folder=value.replaceAll('\\\\','\\');
    if(localPath(folder))paths.push(folder);
  }
  return new Set(paths)
}
export function resolveInstall({game,steam=[]}={}){
  const roots=[...new Set(steam.filter(localPath).map(p=>path.resolve(p)))];
  const client=roots.find(p=>file(path.join(p,'steam.exe')));
  // Steam and the game may be installed on completely different drives.
  const installed=p=>localPath(p)&&file(path.join(p,'game/bin/win64/deadlock.exe'));
  if(installed(game))return {steam:client,game};
  for(const root of roots)for(const lib of libraries(root)){
    const apps=path.join(lib,'steamapps');
    const manifest=text(path.join(apps,'appmanifest_1422450.acf'));
    const dir=manifest.match(/"installdir"\s*"([^"\\/:]+)"/i)?.[1];
    for(const name of new Set([dir,'Deadlock'])){
      if(!name||name==='.'||name==='..')continue;
      const location=path.join(apps,'common',name);
      if(installed(location))return {steam:client,game:location};
    }
  }
  return {steam:client,game:undefined}
}

export function installation(){
  if(process.platform!=='win32')return {};
  // Refresh on explicit launch as Steam can be installed or moved while the
  // desktop is running. Normal live tracking uses the watcher, never this scan.
  const env=runtimeEnv();
  let paths={};
  try{
    paths=JSON.parse(execFileSync(watcherPath(),['paths'],{env,encoding:'utf8',windowsHide:true,timeout:3000}));
  }catch{/* Settings and offline analysis must work without a Windows watcher. */}
  const defaults=[env['ProgramFiles(x86)'],env.ProgramFiles,env.ProgramW6432].filter(localPath).map(p=>path.join(p,'Steam'));
  const steam=Array.isArray(paths?.steam)?paths.steam:[];
  return resolveInstall({game:paths?.game,steam:[...steam,...defaults]})
}

export function installedVersion(game){
  if(!game)return null;
  return Number(text(path.join(game,'game/citadel/steam.inf')).match(/ClientVersion\s*=\s*(\d+)/i)?.[1])||null
}
