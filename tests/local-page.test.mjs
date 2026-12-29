import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sameLocalPage} from '../app/window.mjs';

test('authorize only the actual installed renderer across Chromium and Node bracket encoding',()=>{
  const file=resolve('中文 QA # [组 A] 100%','index.html');
  const url=pathToFileURL(file).href;
  assert.ok(sameLocalPage(url,file));
  assert.ok(sameLocalPage(url.replace('%5B','[').replace('%5D',']'),file));
  for(const other of [url+'#other',url+'?x',url+'.bak',url.replace('index','other'),url.replace('file:///','file://remote/'),
    'https://example.org/index.html','file:///bad%zz','file:///x%2Fy/index.html','about:blank',null])
      assert.equal(sameLocalPage(other,file),false)
})
