import { _electron as electron } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const dir=fs.mkdtempSync(path.resolve('.work/idle-'));
import {executable} from './release-path.mjs';
const instance=await electron.launch({executablePath:path.resolve(executable),
 args:['--user-data-dir='+dir],timeout:15000});
try{
 await new Promise(r=>setTimeout(r,4400));
 const data=await instance.evaluate(({BrowserWindow,globalShortcut})=>({
   windows:BrowserWindow.getAllWindows().map(w=>[w.getTitle(),w.isVisible(),w.isFocusable()]),
   toggle:globalShortcut.isRegistered('Alt+Shift+B'),pick:globalShortcut.isRegistered('Alt+Shift+H'),
   probe:globalShortcut.isRegistered('Alt+Shift+P')
 }));
 console.log(data);
 assert.equal(data.windows.length,2);assert.ok(data.windows.some(([,visible,focus])=>!visible&&!focus));assert.ok(data.toggle&&data.pick&&data.probe);
 assert.ok(fs.existsSync(path.join(dir,'matches/probe.jsonl')))
}finally{await instance.close()}
