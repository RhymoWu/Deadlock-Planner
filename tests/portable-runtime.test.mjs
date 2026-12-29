import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {runtimeEnv} from '../app/agent/launch.mjs';
import {Broadcast,steamAccount,matchIdentity} from '../m0/collector/broadcast.mjs';
import {Collector} from '../m0/collector/collector.mjs';
import {localPath,resolveInstall} from '../m0/collector/install.mjs';

function sandbox(t){
  fs.mkdirSync('.work',{recursive:true});
  const dir=fs.mkdtempSync(path.resolve('.work/portable-runtime-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  return path.join(dir,'便携 版 # [2]')
}
function write(file,data=''){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,data)
}

test('runtime keeps native Windows paths across both child processes without dev settings or credentials',()=>{
  const system='W:\\系统',tmp='E:\\临时 目录';
  const env=runtimeEnv({WINDIR:system,tmp,UserProfile:'E:\\玩家',PROGRAMFILES:'F:\\Apps',
    'PROGRAMFILES(X86)':'F:\\Apps 32',LocalAppData:'G:\\数据',AppData:'G:\\漫游',
    PATH:'tools',LANGSMITH_API_KEY:'private',DEEPSEEK_API_KEY:'private',PLANNER_EVAL_KEY:'private',
    PYTHONPATH:'unrelated',PYTHONHOME:'dev',NODE_OPTIONS:'dev',VIRTUAL_ENV:'dev'});
  assert.deepEqual(env,{SystemRoot:system,windir:system,TEMP:tmp,TMP:tmp,USERPROFILE:'E:\\玩家',
    ProgramFiles:'F:\\Apps','ProgramFiles(x86)':'F:\\Apps 32',LOCALAPPDATA:'G:\\数据',APPDATA:'G:\\漫游'});
  assert.deepEqual(runtimeEnv(env),env);
  assert.deepEqual(runtimeEnv({}),{})
});

test('stale manifests fall back to the local game and relative Steam paths are ignored',t=>{
  const steam=sandbox(t),game=path.join(steam,'steamapps/common/Deadlock');
  write(path.join(steam,'steam.exe'));
  write(path.join(steam,'steamapps/appmanifest_1422450.acf'),'"installdir" "已移动"');
  write(path.join(game,'game/bin/win64/deadlock.exe'));
  const relative=path.relative(process.cwd(),steam);
  assert.deepEqual(resolveInstall({steam:[relative]}),{steam:undefined,game:undefined});
  assert.deepEqual(resolveInstall({steam:[steam]}),{steam,game});
  if(process.platform==='win32'){
    assert.ok(localPath('S:/游戏 库/Steam'));
    for(const p of ['S:Steam','\\Steam','\\\\server\\share','//server/share','\\\\?\\GLOBALROOT','S:\\bad\0'])
      assert.equal(localPath(p),false)
  }
});

test('a damaged portable copy still reads the active game and falls back before opening a relay', {timeout:10000}, async t=>{
  const dir=sandbox(t),load=file=>import(pathToFileURL(path.join(dir,file)));
  for(const file of ['app/game-assets.mjs','app/icons.json','app/agent/launch.mjs',
    'app/knowledge/updates.mjs','app/knowledge/retrieve.mjs','app/knowledge/normalize.mjs',
    ...['install','catalog','api-state','timeline','broadcast','broadcast-report'].map(name=>'m0/collector/'+name+'.mjs')])
    write(path.join(dir,file),fs.readFileSync(file));
  fs.mkdirSync(path.join(dir,'backend'));
  const {watcherPath}=await load('m0/collector/install.mjs');
  assert.equal(watcherPath(),path.join(dir,'app/PlannerWatch.exe'));
  const {GameAssets}=await load('app/game-assets.mjs');
  const assets=new GameAssets(null);
  assert.equal(assets.useGame('.'),false);
  assert.equal(assets.icon(1),null);
  assert.deepEqual(assets.fonts(),[null]);
  const game=path.join(dir,'游戏 新位置'),citadel=path.join(game,'game/citadel');
  write(path.join(citadel,'steam.inf'),'clientversion = 7312\r\nSourceRevision = 123\r\n');
  write(path.join(citadel,'pak01_dir.vpk'),'corrupted');
  assert.ok(assets.useGame(game));
  assert.equal(assets.icon(1),null);
  const {client}=await load('app/knowledge/updates.mjs');
  assert.deepEqual(client(),{version:7312,revision:'123'});
  const {launch}=await load('app/agent/launch.mjs');
  const child=launch();
  assert.equal(child.spawnfile,path.join(dir,'backend/planner.exe'));
  const [err]=await once(child,'error');
  assert.equal(err.code,'ENOENT');
  const {pythonStream}=await load('m0/collector/broadcast.mjs');
  const fetch=t.mock.method(globalThis,'fetch',async()=>new Response('data: {"tick":13}\n\n'));
  const rows=[];
  await pythonStream('123456789','players',AbortSignal.timeout(3000),r=>rows.push(r));
  assert.equal(fetch.mock.callCount(),1);
  assert.deepEqual(rows,[{tick:13}])
});

test('signed registry accounts identify the player, stay private and reset after switching users',async t=>{
  const out=sandbox(t),signed=-123456789,account=signed>>>0,id='123456788';
  for(const raw of [null,0,'','0',false,[],{},1.5,-2147483649,4294967296,'2e5'])
    assert.equal(steamAccount(raw),null);
  assert.equal(steamAccount(signed),account);
  assert.equal(steamAccount(String(account)),account);
  assert.equal(matchIdentity(String(76561197960265728n+BigInt(account)),signed),true);
  const c=new Collector({out,quiet:true,now:()=>10000,request:async route=>{
    assert.equal(route,'matches/active');
    return [{match_id:Number(id),start_time:9900,players:[{account_id:account,hero_id:10}]}]
  }});
  const b=c.broadcast=new Broadcast(out,()=>{},async(_id,_kind,signal)=>once(signal,'abort'));
  t.after(()=>b.stop());
  const signal=event=>{b.signal(event);c.signal(event)};
  signal({type:'local',value:signed});
  signal({type:'game',running:true,version:7001});
  await c.discoverActive();
  assert.equal(b.id,id);
  assert.equal(b.owner,account);
  signal({type:'local',value:null});
  assert.equal(b.owner,null);
  assert.equal(c.owner,null);
  for(const file of ['probe.jsonl','pending.json',id+'/active.jsonl',id+'/broadcast.jsonl']){
    const text=fs.readFileSync(path.join(out,file),'utf8');
    assert.ok(!text.includes(String(signed))&&!text.includes(String(account)))
  }
});

test('bad rows in a copied pending queue cannot address paths outside the match folder',t=>{
  const out=sandbox(t),times={due:1,until:50};
  write(path.join(out,'pending.json'),JSON.stringify({
    m123456789:{...times,id:123456789},w12:{...times,start:12},
    invalid:null,bad:{...times,id:'../outside'},w10:{...times,start:10,id:'../outside'},w11:{start:11}
  }));
  const c=new Collector({out,quiet:true});
  assert.deepEqual(c.jobs,{m123456789:{...times,id:'123456789',tries:0},w12:{...times,start:12}})
});
