export function fullscreenArgs({bounds,scaleFactor}){
  // Electron rounds DIP bounds. Snap to even pixels (1707 DIP at 150% = 2560 px).
  const pixels=dip=>String(2*Math.round(dip*scaleFactor/2));
  return ['-applaunch','1422450','-condebug','-windowed','-noborder',
    '-w',pixels(bounds.width),'-h',pixels(bounds.height)]
}
export function position(bounds){
  const scale=Math.max(.72,Math.min(1.1,bounds.width/1350,bounds.height/770));
  const width=Math.round(306*scale),height=Math.round(245*scale);
  return {x:Math.round(bounds.x+bounds.width-width-16*scale),y:Math.round(bounds.y+Math.max(18,bounds.height*.085)),width,height}
}
