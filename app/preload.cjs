const {contextBridge,ipcRenderer}=require('electron');
if(location.pathname.endsWith('/index.html')){
 contextBridge.exposeInMainWorld('planner',{send:(cmd,data)=>ipcRenderer.invoke('planner',cmd,data),listen:fn=>ipcRenderer.on('view',(_,v)=>fn(v))});
}else if(location.pathname.endsWith('/quick.html')){
 contextBridge.exposeInMainWorld('pick',{load:fn=>ipcRenderer.on('options',(_,v)=>fn(v)),submit:v=>ipcRenderer.send('pick',v)});
}else{
 contextBridge.exposeInMainWorld('display',fn=>ipcRenderer.on('overlay',async(_,v)=>{
   await fn(v);
   // The renderer had a frame to paint. This is not a physical display timestamp.
   if(v.renderId)requestAnimationFrame(()=>requestAnimationFrame(()=>ipcRenderer.send('overlay-frame',v.renderId)))
 }));
}
