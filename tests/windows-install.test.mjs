import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {resolveInstall,installedVersion} from '../m0/collector/install.mjs';
import {GameLog} from '../m0/collector/game-log.mjs';

function sandbox(t){
  fs.mkdirSync('.work',{recursive:true});
  const dir=fs.mkdtempSync(path.resolve('.work/portable-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir
}
function write(file,body=''){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,body)
}
function fixture(game){
  write(path.join(game,'game/bin/win64/deadlock.exe'));
  write(path.join(game,'game/citadel/steam.inf'),'ClientVersion=7001\n')
}
test('Steam registry paths and another library with escaped backslashes, spaces and Unicode',t=>{
  const dir=sandbox(t),steam=path.join(dir,'Program Files','Steam');
  const other=fs.mkdtempSync(path.join(tmpdir(),'游戏 库[2]-'));
  t.after(()=>fs.rmSync(other,{recursive:true,force:true}));
  const game=path.join(other,'steamapps/common/Deadlock 测试');
  write(path.join(steam,'steam.exe'));
  write(path.join(steam,'steamapps/libraryfolders.vdf'),'"libraryfolders"\n{\n "1"\n {\n  "path" '+JSON.stringify(other)+'\n }\n}');
  write(path.join(other,'steamapps/appmanifest_1422450.acf'),'"installdir" "Deadlock 测试"');
  fixture(game);
  const lookup={steam:[null,'',steam]};
  assert.deepEqual(resolveInstall(lookup),{game,steam});
  assert.equal(installedVersion(game),7001);
  const running=path.join(dir,'刚移动的游戏');
  fixture(running);
  assert.deepEqual(resolveInstall({...lookup,game:running}),{game:running,steam});
  assert.equal(resolveInstall({game:running}).game,running);
  assert.equal(installedVersion(undefined),null)
});
test('default library works without manifest, missing installation is not a relative game path',t=>{
  const steam=sandbox(t),game=path.join(steam,'steamapps/common/Deadlock');
  assert.equal(resolveInstall({steam:[steam]}).game,undefined);
  fixture(game);
  assert.equal(resolveInstall({steam:[steam]}).game,game)
});
const now=new Date(2026,11,29,13,5,45).getTime()/1000;
const ticket='12/29 13:05:44 [SteamNetSockets] Received Steam datagram ticket for server. match_id=123456789';
const leave='12/29 13:05:44 [Client] Disconnected from server: NETWORK_DISCONNECT_REMOTE_TIMEOUT';
const connection='12/29 13:05:44 [Client] CL:  Connected to server';
const transition='12/29 13:05:44 [Client] Disconnecting from server: NETWORK_DISCONNECT_LOOPDEACTIVATE';
const game=()=>new GameLog({since:now-60});
test('log watcher recognizes only recent tickets and suppresses already finished matches',()=>{
  const g=game(),update=(lines,marker=0)=>g.update(lines,marker,now).map(r=>r.type+(r.id??''));
  assert.deepEqual(update([ticket,transition,connection,leave]),[]);
  assert.deepEqual(update([ticket.replace('13:05','12:05'),ticket.replace('[SteamNetSockets]','[Client] Chat')]),[]);
  assert.deepEqual(update([ticket,transition,connection,ticket]),['window','ticket123456789']);
  assert.deepEqual(update([ticket]),[]);
  assert.deepEqual(update([leave]),['end']);
  assert.deepEqual(update([],now-1),['window']);
  assert.deepEqual(update([ticket],now-1),['ticket123456789']);
  assert.deepEqual(update([transition,connection]),[]);
  assert.deepEqual(update([transition]),['end']);
  assert.deepEqual(update([ticket.replace('SteamNetSockets','SteamNetworkingSockets').replace('match_id=','matchId : ')]),['window','ticket123456789']);
  assert.deepEqual(update([ticket.replace('123456789','123456780')]),['end','window','ticket123456780'])
});
test('log tail follows actual process, including partial writes, truncation and New Year',t=>{
  const root=path.join(sandbox(t),'蒸汽 库 [D]'),file=path.join(root,'game/citadel/console.log');
  fixture(root);
  const g=new GameLog({root,since:now-60});
  assert.deepEqual(g.read(),[]);
  write(file,ticket.slice(0,-3));
  assert.deepEqual(g.read(),[]);
  fs.appendFileSync(file,'789\r\n');
  assert.deepEqual(g.update(g.read(),0,now).at(-1),{type:'ticket',version:7001,id:'123456789'});
  assert.deepEqual(g.read(),[]);
  write(file,leave+'\n');
  assert.equal(g.update(g.read(),0,now)[0].type,'end');
  const n=new Date(2027,0,1,0,0,2).getTime()/1000;
  assert.equal(new GameLog({since:n-60}).update([ticket.replace('12/29 13:05:44','12/31 23:59:58')],0,n).at(-1).id,'123456789')
});
