import {watcherPath} from '../m0/collector/install.mjs';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {dir as target,folder,mainBuild,portableFix,version as displayVersion} from './release-path.mjs';
import {bundleGraph} from './bundle-graph.mjs';
if(process.argv.includes('--pack')||target!=='release/'+folder||!/^Deadlock Planner [a-z0-9.-]+$/i.test(folder))throw Error('Invalid pack arguments');
// Never zip an existing unpacked application. It may contain obsolete DLLs,
// local diagnostics or files added after the previous build.
fs.mkdirSync('.work',{recursive:true});
fs.mkdirSync('release',{recursive:true});
const stage=fs.mkdtempSync('.work/package-'),dir=stage+'/'+folder;
const dst=dir+'/resources/app';
const pkg=JSON.parse(fs.readFileSync('package.json'));
const copy=(a,b)=>{fs.mkdirSync(path.dirname(b),{recursive:true});fs.copyFileSync(a,b)};
const pythonDir='backend/dist/planner';
if(!process.argv.includes('--reuse-python')){
  execFileSync('backend/.venv/Scripts/python.exe', ['-m','PyInstaller','--noconfirm','--clean','--onedir','--name','planner',
    '--log-level','WARN','--paths','backend','--distpath','backend/dist','--workpath','.work/pybuild','--specpath','.work',
    '--copy-metadata','langgraph','--copy-metadata','langchain-core','--copy-metadata','langsmith','backend/entry.py'],{stdio:'inherit'})
}
if(!fs.existsSync(pythonDir+'/planner.exe'))throw Error('Missing Python agent');
const runtime='node_modules/electron/dist';
if(process.arch!=='x64'||process.platform!=='win32')throw Error('Build on Windows x64');
if(fs.readFileSync(runtime+'/version','utf8').trim()!==pkg.devDependencies.electron)throw Error('Unexpected Electron version');
copy(runtime+'/electron.exe',dir+'/Deadlock Planner.exe');
for(const entry of fs.readdirSync(runtime)){
  if(entry==='resources'||entry==='electron.exe')continue;
  if(entry==='locales')for(const name of ['zh-CN.pak','en-US.pak'])copy(runtime+'/locales/'+name,dir+'/locales/'+name);
  else copy(runtime+'/'+entry,dir+'/'+entry)
}
fs.cpSync(pythonDir,dst+'/backend',{recursive:true});
for(const f of ['main.mjs','ui.mjs','frames.mjs','health.mjs','session.mjs','worker.mjs','preload.cjs','window.mjs','game-assets.mjs','icons.json','quick.html','quick.js','overlay.js','overlay.html','overlay.css','index.html','theme.css','city.svg','paper.svg','seed.gz','trends.gz','sample.gz'])copy('app/'+f,dst+'/app/'+f);
for(const f of ['collector.mjs','broadcast.mjs','broadcast-report.mjs','api-state.mjs','catalog.mjs','event-items.json','install.mjs','game-log.mjs','timeline.mjs','viewer.html'])copy('m0/collector/'+f,dst+'/m0/collector/'+f);
for(const sub of ['rules','knowledge','agent'])for(const f of fs.readdirSync('app/'+sub))if(f.endsWith('.mjs')&&!['graph.mjs','auto-graph.mjs'].includes(f))copy('app/'+sub+'/'+f,dst+'/app/'+sub+'/'+f);
copy('app/replay-export.mjs',dst+'/app/replay-export.mjs');
await bundleGraph(dst,dir);
fs.appendFileSync(dir+'/THIRD-PARTY.txt',execFileSync('backend/.venv/Scripts/python.exe',['backend/notices.py'],{maxBuffer:8000000}));
copy(watcherPath(),dst+'/app/PlannerWatch.exe');
const version=JSON.parse(gunzipSync(fs.readFileSync('app/seed.gz'))).lib.version;
if(!Number.isSafeInteger(version))throw Error('Invalid seed version');
const catalog='m0/catalog-'+version+'.json';
copy(catalog,dst+'/'+catalog);
fs.writeFileSync(dst+'/package.json',JSON.stringify({name:pkg.name,version:pkg.version,displayVersion,type:'module',main:pkg.main}));
copy('docs/agent-release.md',dir+'/README.txt');
copy('docs/agent-prompt.md',dir+'/Agent-Prompt.txt');

const zip='Deadlock-Planner-'+displayVersion+(portableFix?'-portable-fix':'')+'-win-x64.zip';
if(!mainBuild&&!process.argv.includes('--quick')){
  execFileSync('tar.exe',['-a','-cf',zip,folder],{cwd:stage});
  const list=execFileSync('tar.exe',['-tf',zip],{cwd:stage,encoding:'utf8'});
  const trust=folder+'/resources/app/backend/_internal/certifi/cacert.pem';
  for(const entry of list.split(/\r?\n/)){
    if(entry===trust){
      const pem=fs.readFileSync(stage+'/'+entry,'utf8');
      if(!pem.includes('-----BEGIN CERTIFICATE-----')||/-----BEGIN (?!CERTIFICATE-----)/.test(pem))
        throw Error('Invalid public CA bundle');
    }else if(/\.sqlite|\.db(?:$|[-.])|\.env(?:$|\.)|\.pem$|\.key$|\.pfx$|\.jsonl$|\.log$/i.test(entry))
      throw Error('Unexpected private or runtime file: '+entry)
  }
  for(const name of ['coach-guidance','effect-claims','long-memory','personalization'])
    if(!list.includes('/app/agent/'+name+'.mjs'))throw Error('Missing '+name);
  for(const part of ['m0/collector/install.mjs','m0/collector/game-log.mjs','backend/planner.exe','app/agent/graph.mjs','app/agent/auto-graph.mjs','app/agent/auto-worker.mjs','app/agent/auto-schedule.mjs','app/agent/commit.mjs','app/agent/clarification.mjs','app/agent/export.mjs','app/agent/skill-upgrade.mjs','app/agent/lookup-context.mjs','app/agent/repair.mjs','app/replay-export.mjs','THIRD-PARTY.txt'])
    if(!list.includes('/'+part))throw Error('Missing '+part);
  if(!list.includes(folder+'/Deadlock Planner.exe')||!list.includes('resources/app/app/PlannerWatch.exe')||!list.includes('m0/collector/event-items.json')||!list.includes('app/trends.gz')||!list.includes('app/city.svg')||!list.includes('app/paper.svg')||!list.includes('app/health.mjs')||!list.includes('app/agent/strategy.mjs')||!list.includes('app/agent/battle.mjs')||!list.includes('app/agent/preference.mjs')||/matches\/|broadcast-latest|agent\.sqlite|planner\.mjs|reviewer\.mjs|reason\.mjs|local-test\.mjs|settings.json|coach-strategy\.json|key.bin|\.jsonl|\.work|node_modules|userdata/i.test(list))throw Error('Unexpected archive content');
  const hash=createHash('sha256').update(fs.readFileSync(stage+'/'+zip)).digest('hex');
  fs.writeFileSync(stage+'/'+zip+'.sha256',hash+'  '+zip+'\n');console.log(zip,hash)
}
if(fs.existsSync(target))fs.renameSync(target,stage+'/previous');
fs.renameSync(dir,target);
if(fs.existsSync(stage+'/'+zip)){
  for(const suffix of ['','.sha256'])fs.renameSync(stage+'/'+zip+suffix,'release/'+zip+suffix)
}
