import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {dir,folder,mainBuild,version as displayVersion} from './release-path.mjs';
import {bundleGraph} from './bundle-graph.mjs';
if(process.argv.includes('--pack')||dir!=='release/'+folder)throw Error('Invalid pack arguments');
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
// A running Windows desktop locks its executable. Check this before replacing any app files.
copy(runtime+'/electron.exe',dir+'/Deadlock Planner.exe');
for(const entry of fs.readdirSync(runtime)){
  if(entry==='resources'||entry==='electron.exe')continue;
  if(entry==='locales')for(const name of ['zh-CN.pak','en-US.pak'])copy(runtime+'/locales/'+name,dir+'/locales/'+name);
  else copy(runtime+'/'+entry,dir+'/'+entry)
}
fs.cpSync(pythonDir,dst+'/backend',{recursive:true});
for(const f of ['main.mjs','ui.mjs','frames.mjs','health.mjs','session.mjs','worker.mjs','preload.cjs','window.mjs','game-assets.mjs','icons.json','focus.ps1','Viewport.cs','quick.html','quick.js','overlay.js','overlay.html','overlay.css','index.html','theme.css','city.svg','paper.svg','seed.gz','trends.gz','sample.gz'])copy('app/'+f,dst+'/app/'+f);
for(const f of ['collector.mjs','broadcast.mjs','broadcast-report.mjs','api-state.mjs','catalog.mjs','event-items.json','signals.ps1','timeline.mjs','viewer.html'])copy('m0/collector/'+f,dst+'/m0/collector/'+f);
for(const sub of ['rules','knowledge','agent'])for(const f of fs.readdirSync('app/'+sub))if(f.endsWith('.mjs')&&!['graph.mjs','auto-graph.mjs'].includes(f))copy('app/'+sub+'/'+f,dst+'/app/'+sub+'/'+f);
copy('app/replay-export.mjs',dst+'/app/replay-export.mjs');
await bundleGraph(dst,dir);
fs.appendFileSync(dir+'/THIRD-PARTY.txt',execFileSync('backend/.venv/Scripts/python.exe',['backend/notices.py'],{maxBuffer:8000000}));
copy('m0/collector/match-signals.ps1',dst+'/m0/collector/match-signals.ps1');
const version=JSON.parse(gunzipSync(fs.readFileSync('app/seed.gz'))).lib.version;
if(!Number.isSafeInteger(version))throw Error('Invalid seed version');
const catalog='m0/catalog-'+version+'.json';
copy(catalog,dst+'/'+catalog);
fs.writeFileSync(dst+'/package.json',JSON.stringify({name:pkg.name,version:pkg.version,displayVersion,type:'module',main:pkg.main}));
copy('docs/agent-release.md',dir+'/README.txt');
copy('docs/agent-prompt.md',dir+'/Agent-Prompt.txt');

const zip='Deadlock-Planner-'+displayVersion+'-win-x64.zip';
if(!mainBuild&&!process.argv.includes('--quick')){
  execFileSync('tar.exe',['-a','-cf',zip,folder],{cwd:'release'});
  const list=execFileSync('tar.exe',['-tf',zip],{cwd:'release',encoding:'utf8'});
  for(const name of ['coach-guidance','effect-claims'])
    if(!list.includes('/app/agent/'+name+'.mjs'))throw Error('Missing '+name);
  for(const part of ['backend/planner.exe','app/agent/graph.mjs','app/agent/auto-graph.mjs','app/agent/auto-worker.mjs','app/agent/auto-schedule.mjs','app/agent/commit.mjs','app/agent/clarification.mjs','app/agent/export.mjs','app/agent/skill-upgrade.mjs','app/agent/lookup-context.mjs','app/agent/repair.mjs','app/replay-export.mjs','THIRD-PARTY.txt'])
    if(!list.includes('/'+part))throw Error('Missing '+part);
  if(!list.includes(folder+'/Deadlock Planner.exe')||!list.includes('resources/app/app/Viewport.cs')||!list.includes('m0/collector/event-items.json')||!list.includes('app/trends.gz')||!list.includes('app/city.svg')||!list.includes('app/paper.svg')||!list.includes('app/health.mjs')||!list.includes('app/agent/strategy.mjs')||!list.includes('app/agent/battle.mjs')||!list.includes('app/agent/preference.mjs')||/matches\/|broadcast-latest|agent\.sqlite|planner\.mjs|reviewer\.mjs|reason\.mjs|local-test\.mjs|settings.json|coach-strategy\.json|key.bin|\.jsonl|\.work|node_modules|userdata/i.test(list))throw Error('Unexpected archive content');
  const hash=createHash('sha256').update(fs.readFileSync('release/'+zip)).digest('hex');
  fs.writeFileSync('release/'+zip+'.sha256',hash+'  '+zip+'\n');console.log(zip,hash)
}
