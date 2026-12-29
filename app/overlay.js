const main=document.querySelector('main');
let targets=[];
function reportButtons(){
 if(!targets.length||!innerWidth||!innerHeight)return;
 const {renderId,runId}=targets[0];
 const buttons=targets.map(({el,id,vote})=>{
   const r=el.getBoundingClientRect();
   return {id,vote,left:r.left/innerWidth,right:r.right/innerWidth,top:r.top/innerHeight,bottom:r.bottom/innerHeight}
 });
 window.hudInput.layout({renderId,runId,buttons})
}
window.addEventListener('resize',reportButtons);
function feedback({interactive,renderId,runId},card){
 const group=document.querySelector('#feedback').content.firstElementChild.cloneNode(true);
 group.setAttribute('aria-label',card.name+'的推荐反馈');
 for(const el of group.querySelectorAll('button')){
   const vote=Number(el.dataset.vote),id=card.id;
   el.setAttribute('aria-label',(vote===1?'赞 ':'踩 ')+card.name);
   if(vote===1)el.setAttribute('aria-pressed',String(card.vote===1));
   el.disabled=!interactive;
   if(el.disabled)continue;
   targets.push({el,id,vote,renderId,runId});
   el.addEventListener('mousedown',event=>event.preventDefault());
   el.addEventListener('click',event=>{
     // A second click at the same spot must not skip the replacement.
     if(event.detail<=1)window.hudInput.vote({renderId,runId,id,vote})
   })
 }
 return group
}
function showReason(data){
 const box=main.querySelector('#reason');
 box.classList.remove('tight','long');
 box.replaceChildren();
 if(!data.reason)return;
 const name=data.cards[0]?.name;if(!name){box.textContent=data.reason;return}
 const at=data.reason.indexOf(name);
 if(at<0){box.textContent=data.reason;return}
 const item=document.createElement('span');
 item.textContent=name;
 const before=data.reason.slice(0,at),after=data.reason.slice(at+name.length);
 // Prefer a clause boundary when both halves fit on their own lines.
 const split=before.lastIndexOf('，')+1;
 if(split>=9&&split<=19&&data.reason.length-split<=19){
   box.append(before.slice(0,split),document.createElement('br'),before.slice(split),item,after)
 }else box.append(before,item,after)
}
let fonts;
window.display(async data=>{
 if(data.fonts){
   fonts=Promise.all(data.fonts.map(async buf=>{
     if(!buf)return;
     const face=new FontFace('CitadelCN',new Uint8Array(buf),{weight:'700'});
     document.fonts.add(await face.load())
   })).catch(()=>{});
   return
 }
 await fonts;
 targets=[];
 const withFeedback=!!data.runId&&!data.draft&&!data.previous&&!data.probe&&data.cards.length>0;
 main.classList.toggle('withFeedback',withFeedback);
 showReason(data);
 main.classList.toggle('probe',!!data.probe);
 const empty=!data.cards.length&&!data.runId;
 main.classList.toggle('onlySkill',!data.cards.length&&!!data.runId);
 main.classList.toggle('waiting',empty);
 main.classList.toggle('previous',!!data.previous);
 main.classList.toggle('alert',!!data.notice);
 const summary=[];
 if(Number.isFinite(data.net))summary.push('个人经济 '+data.net.toLocaleString('en-US'));
 if(Number.isFinite(data.teamDiff))summary.push(data.teamDiff===0?'双方持平':(data.teamDiff>0?'我方领先 ':'我方落后 ')+Math.abs(data.teamDiff).toLocaleString('en-US'));
 main.querySelector('#notice').textContent=data.notice||summary.join('  ·  ');
 const cards=main.querySelector('#cards');
 cards.replaceChildren();
 if(data.probe){
   main.querySelector('b').textContent=data.detected?'已检测到游戏 · 等待比赛':'Planner · 置顶自检';
   main.hidden=false;
   return
 }
 main.classList.toggle('draft',!!data.draft);
 main.querySelector('b').textContent=data.draft?'街头乱斗':data.previous?'上次建议':empty?'Deadlock Planner':
   data.spike?'标准模式 · '+data.spike+' 4800':'标准模式';
 if(data.referenceVersion)main.querySelector('b').textContent+=' · 兼容';
 main.querySelector('time').textContent=data.gameSec==null?'':Math.floor(data.gameSec/60)+':'+String(data.gameSec%60).padStart(2,'0');
 if(empty){
   cards.textContent='等待本局建议';
   main.querySelector('strong').textContent='—';
   main.hidden=false;
   return
 }
 for(const x of data.cards){
   const el=document.createElement('article');
   const figure=document.createElement('figure'),canvas=document.createElement('canvas');
   const label=document.createElement('label'),weight=document.createElement('output');
   if(x.icon){
     const {width,height,pixels}=x.icon;canvas.width=width;canvas.height=height;
     canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels),width,height),0,0);
     figure.append(canvas)
   }
   if(!x.icon){figure.textContent=x.name[0];figure.className='placeholder'}
   if(x.slot){const pos=document.createElement('em');pos.textContent=x.slot;figure.append(pos)}
   label.textContent=x.name;label.classList.toggle('long',x.name.length>6);
   weight.textContent=x.label;el.append(figure,label,weight);
   if(/^\d+%$/.test(x.label)){
     const progress=document.createElement('progress');
     progress.max=100;progress.value=parseInt(x.label,10);
     progress.setAttribute('aria-hidden','true');el.append(progress)
   }
   if(withFeedback)el.append(feedback(data,x));
   cards.append(el)
 }
 main.querySelector('strong').textContent=data.skill;
 main.hidden=false;
 if(main.getBoundingClientRect().bottom>innerHeight){
   main.querySelector('#reason').classList.add('tight');
   if(main.getBoundingClientRect().bottom>innerHeight)main.querySelector('#reason').classList.add('long')
 }
 reportButtons()
});
