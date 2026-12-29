const $=id=>document.getElementById(id),fields=[...document.querySelectorAll('input')];
const mode=$('mode'),hero=$('hero'),form=document.querySelector('form');
const update=()=>{
 $('draft').hidden=mode.value!=='draft';
 for(const f of fields)f.disabled=$('draft').hidden
};
mode.onchange=update;
const cancel=()=>window.pick.submit(null);
form.querySelector('button').onclick=cancel;
window.onkeydown=e=>{if(e.key==='Escape')cancel()};
window.pick.load(data=>{
 hero.replaceChildren(new Option('本人英雄','0'));
 for(const h of data.heroes)hero.add(new Option(h.name,h.id));
 hero.value=data.hero||0;
 mode.value=data.mode;update();
 for(let i=1;i<=5;i++)$('round').add(new Option('第'+i+'轮',i));
 $('round').value=data.round??1;
 const names=new Map(data.items.map(i=>[i.name,i.id]));
 $('items').replaceChildren(...data.items.map(i=>new Option(i.name,i.name)));
 fields.forEach(f=>f.oninput=()=>f.setCustomValidity(''));
 form.onsubmit=e=>{
   e.preventDefault();
   if(mode.value==='draft'){
     if(!+hero.value){hero.focus();return}
     for(const f of fields)if(!names.has(f.value.trim())){f.setCustomValidity('请选择装备名称');f.reportValidity();return}
   }
   window.pick.submit({hero:+hero.value,mode:mode.value,round:+$('round').value,cards:fields.map(f=>names.get(f.value.trim()))})
 }
})
