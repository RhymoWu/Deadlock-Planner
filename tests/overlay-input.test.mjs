import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as nextTurn,setTimeout as sleep} from 'node:timers/promises';
import {OverlayInput,position} from '../app/window.mjs';

const key={renderId:21,runId:'live-recommendation'};
const card={id:4151000001};
const frame={...key,interactive:true,cards:[card]};
const up={...card,vote:1,left:.35,right:.48,top:.5,bottom:.59};
const down={...card,vote:-1,left:.52,right:.65,top:.5,bottom:.59};
const layout={...key,buttons:[up,down]};
const like={...key,...card,vote:1};
const sample=(extra={})=>({visible:true,x:240,y:300,width:612,height:560,at:Date.now(),...extra});
function fixture(t){
  const hud=new EventEmitter();
  hud.webContents=new EventEmitter();
  hud.isVisible=()=>true;
  hud.isFocused=()=>false;
  hud.isFocusable=()=>false;
  hud.isDestroyed=()=>false;
  hud.getContentBounds=()=>({x:-500,y:50,width:306,height:280});
  hud.hookWindowMessage=(code,handler)=>{
    assert.equal(code,0x21);
    hud.activate=(message=0x201,area=1)=>{
      const param=Buffer.alloc(8);
      param.writeUInt32LE(message<<16|area);
      handler(null,param)
    }
  };
  hud.ignored=true;
  hud.setIgnoreMouseEvents=ignore=>{hud.ignored=ignore};
  const input=new OverlayInput(),votes=[],point={x:-380,y:200};
  input.attach(hud,data=>votes.push(data),()=>point);
  input.display(frame);
  input.layout(layout);
  t.after(()=>input.reset());
  return {hud,input,votes,point}
}
test('physical cursor hit tests scale to the current client area and bind exactly one vote',t=>{
  const {hud,input}=fixture(t);
  assert.equal(input.accept(like),false);
  for(const scale of [1,1.25,1.5,2]){
    input.display(frame);
    input.layout(layout);
    input.cursor(sample({x:Math.round(120*scale),y:Math.round(150*scale),width:Math.round(306*scale),height:280*scale}));
    assert.equal(hud.ignored,false);
    for(const other of [{renderId:20},{runId:'old'},{id:1},{vote:-1},{vote:0}])
      assert.equal(input.accept({...like,...other}),false);
    assert.ok(input.accept(like));
    assert.equal(hud.ignored,true);
    assert.equal(input.accept(like),false)
  }
  input.cursor(sample({x:360}));
  assert.ok(input.accept({...like,vote:-1}))
});
test('non-activating Windows client clicks count once with or without a DOM click',async t=>{
  const {hud,input,votes,point}=fixture(t);
  hud.activate();
  await nextTurn();
  assert.deepEqual(votes,[]);
  input.cursor(sample());
  for(const code of [0x200,0x203,0x204,0x207])hud.activate(code);
  hud.activate(0x201,2);
  point.x=-330;
  hud.activate();
  await nextTurn();
  assert.deepEqual(votes,[]);
  point.x=-380;
  hud.activate();
  await nextTurn();
  assert.deepEqual(votes,[like]);
  input.cursor(sample());
  assert.equal(input.accept(like),false);
  point.x=-320;
  input.cursor(sample({x:360}));
  hud.activate();
  assert.equal(input.accept({...like,vote:-1}),true);
  await nextTurn();
  assert.deepEqual(votes,[like])
});
test('focus, missing non-activation protection and late messages disable interaction',async t=>{
  const {hud,input,votes}=fixture(t);
  input.cursor(sample());
  hud.activate();
  hud.emit('focus');
  await nextTurn();
  assert.deepEqual(votes,[]);
  hud.isFocused=()=>true;
  input.cursor(sample());
  assert.equal(hud.ignored,true);
  hud.isFocused=()=>false;
  hud.isFocusable=()=>true;
  input.cursor(sample());
  assert.equal(hud.ignored,true);
  hud.isFocusable=()=>false;
  input.cursor(sample());
  hud.activate();
  input.display(null);
  await nextTurn();
  assert.deepEqual(votes,[])
});
test('leave, timeout, hidden cursor, viewport change and renderer loss restore click-through',async t=>{
  const {hud,input}=fixture(t);
  for(const extra of [{x:306},{y:120},{visible:false},{at:Date.now()-500},{width:0},{height:NaN}]){
    input.cursor(sample());
    assert.equal(hud.ignored,false);
    input.cursor(sample(extra));
    assert.equal(hud.ignored,true)
  }
  input.cursor(sample());
  input.reset();
  assert.equal(hud.ignored,true);
  input.cursor(sample());
  hud.emit('hide');
  assert.equal(hud.ignored,true);
  input.cursor(sample());
  await sleep(230);
  assert.equal(hud.ignored,true);
  input.cursor(sample());
  hud.webContents.emit('render-process-gone');
  input.cursor(sample());
  assert.equal(hud.ignored,true)
});
test('never open a stale, malformed, oversized or disabled region',t=>{
  const {hud,input}=fixture(t);
  input.cursor(sample());
  for(const change of [{renderId:22},{draft:true},{interactive:false},{previous:true},{probe:true},{cards:[]}]){
    input.display({...frame,...change});
    input.layout(layout);
    input.cursor(sample());
    assert.equal(hud.ignored,true)
  }
  input.display(frame);
  for(const patch of [{right:1},{top:0},{left:NaN},{right:.53},{id:99},{vote:-1}]){
    input.layout({...layout,buttons:[{...up,...patch},down]});
    input.cursor(sample());
    assert.equal(hud.ignored,true)
  }
});
test('overlay stays inside a low resolution or scaled secondary display',()=>{
  for(const [width,height] of [[320,180],[427,240],[640,360],[1280,720],[1707,960],[1920,1080]]){
    const rect=position({x:-width,y:-50,width,height});
    assert.ok(rect.x>=-width&&rect.x+rect.width<0);
    assert.ok(rect.y>-50&&rect.y+rect.height<=height-50)
  }
});
