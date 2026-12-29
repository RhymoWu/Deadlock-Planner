import {categories} from './planner.mjs';

// Use only the confirmed case that scored the winning item. The presence of
// a particular hero on the enemy team does not prove any combat event.
const situations={
  '01':'岚梦的子弹之舞正威胁后排，先用$扛过这一轮爆发',
  '02':'敌方枪手持续追着核心打，先用$压低这轮火力',
  '03':'炽焱的灼烧让你撤退后仍有危险，先用$保命',
  '04':'灰爪反复用蓄力射击压低你血量，先补$再接团',
  '05':'麦金妮的炮塔封住了据点，先补$再进场',
  '06':'比波普的粘性炸弹反复命中你，优先用$应对引爆',
  '07':'被比波普钩中后容易遭集火，先补$撑到队友接应',
  '08':'柒的静态电荷容易连晕队友，选$后仍要及时散开',
  '09':'沃督的束缚让你难以撤离，优先用$拉开距离',
  '10':'劳什常把你摔进人群，先备$应对落地后的集火',
  '11':'口袋的大招让你战后难以恢复，先补$再打下一轮',
  '12':'希弗靠流血压低你的血线，优先用$避免被追击收尾',
  '13':'对手持续从空中压制你，优先用$反打空中目标',
  '14':'敌方引导大招封住团战区，优先留$打断引导',
  '15':'己方核心屡遭长时间控制，先备$应对下一次先手',
  '16':'沃督开大后靠吸血站场，优先用$限制他的续航',
  '17':'大和常在残血时开大反杀，留$抢在她开大前出手',
  '18':'对手总靠位移脱身，先用$给队友留出追击时间',
  '19':'开尔文的光束让你难以脱身，优先用$拉开距离',
  '20':'盖斯特夫人正等近身换血，留$防她残血反打',
  '21':'敌方前排边打边回血，优先用$让集火更有效',
  '22':'对方治疗让集火难以收尾，先用$压低回复',
  '23':'敌方前排血量高，先用$缩短集火时间',
  '24':'亚伯兰撞墙后接重拳，优先备$应对这套连招',
  '25':'队友被集火而你站位安全，优先用$保住核心',
  '26':'对手专门留控制打断你，进场前先备好$'
};
const goals={
  近身决斗:'贴身换血时能把距离优势变成伤害',
  近身猛击:'贴身开打后更容易黏住想撤退的对手',
  疗愈子弹:'换血后能靠下一枪回血，减少回家次数',
  猎怪弹:'清完兵线后可以更快刷野补经济',
  特异供奉:'转线途中收野，能更快攒出下一件核心装',
  战斗背心:'保持高血线就能在换血前抢到火力优势',
  先发强袭:'趁对手血量高时抢先压低血线',
  跳弹射击:'对手抱团时能同时压低多人的血线',
  毒弹:'集火前排时能削弱对手的回复',
  坚毅之心:'打完一轮先拉开回血，再回头接团',
  疾速不怠:'追击时不容易被减速拖住',
  疾跑靴:'清完线能更快赶去支援队友',
  耐力补给:'进场后能多留一次位移撤退',
  额外生命:'换血时多留一点扛住反击的余量',
  高速弹:'远距离消耗时更容易命中对手',
  扩容弹匣:'追击时不易因换弹错过收尾机会',
  巨型弹匣:'持续压制时不容易因换弹丢掉击杀机会',
  冷却压缩:'拉扯一轮后能更快接上第二套技能',
  超速冷却:'拉扯一轮后能更快接上第二套技能',
  超凡冷却:'拉扯一轮后能更快接上第二套技能'
};
const gain={weapon:'武器伤害',vitality:'生命值',spirit:'元灵力量'};
const stages=['前期','中期','中后期','后期'];

export function explainFirst(lib,result,cards,draft){
  const item=lib.items[cards[0].id],name=item.name;
  const route=!draft&&result.routes.find(r=>r.steps[0].id===item.id);
  const step=draft?result.draft.rows.find(x=>x.id===item.id):route.steps[0];
  const profile=lib.heroes[result.heroId],hero=profile?.name??'你';
  const lead=draft?(result.round?'第'+result.round+'轮':'本轮')+hero:hero+stages[result.phase];
  const threat=result.intel?.threats?.find(c=>c.id===step.why&&c.item_ids.includes(item.id));
  if(threat&&situations[threat.id])return situations[threat.id].replace('$',name)+'。';
  const b=step.investment;
  if(b?.lost.length){
    const lost=categories[b.lost[0]];
    return b.reached?name+'能让'+categories[b.type]+'达4800魂，但'+lost+'会跌破这档。':
      lead+'选'+name+'要消耗组件，'+lost+'会跌破4800魂。'
  }
  if(b?.reached){
    const start=b.from?categories[b.type]+'已投'+b.from+'魂，':lead+'选'+name+'，';
    const action=b.from?(step.spent?.length?'升成':'买')+name:'';
    return start+action+(b.to===4800?'正好凑满':'可跨过')+'4800魂，提升'+gain[b.type]+'。'
  }
  if(!draft&&result.intel?.diff< -5000&&item.type==='vitality'&&step.parts[2]>50){
    return '全队落后约'+Math.round(-result.intel.diff/1000)*1000+'魂，'+hero+'先补'+name+'撑过第一轮集火。'
  }
  if(step.spent?.length){
    const part=lib.items[step.spent[0]].name;
    return lead+'已有'+part+'，升成'+name+'不多占装备栏。'
  }
  const learned=k=>Number.isInteger(result.levels?.[k])&&result.levels[k]>=0;
  if((name==='近身决斗'||name==='近身猛击')&&learned(1)){
    if(hero==='诛邪者')return lead+'选'+name+'，贴身先开火，再用重创一击击退对手。';
    if(hero==='亚伯兰')return lead+'选'+name+'，冲锋撞墙后能贴身补一轮霰弹。'
  }
  if(profile?.gun==='速射'&&/^(扩容弹匣|巨型弹匣)$/.test(name)){
    if(hero==='岚梦'&&learned(2))return lead+'选'+name+'，少换弹就能更连贯地叠加锁定。';
    return lead+'速射耗弹快，选'+name+'能把一轮压制打得更久。'
  }
  if(hero==='炽焱'&&learned(2)&&name==='毒弹')return lead+'选毒弹，叠复燃时还能压住对手的回血。';
  if(name==='不治魔咒')return lead+'选不治魔咒，留到队友集火时再压制目标回血。';
  if(goals[name]&&!(draft&&/兵线|收野|清完线|回家/.test(goals[name])))return lead+'选'+name+'，'+goals[name]+'。';
  const upgrade=route&&route.steps.slice(1).find(x=>x.spent?.includes(item.id));
  if(upgrade)return lead+'先买'+name+'，后续能直接合成'+lib.items[upgrade.id].name+'。';
  const stats=step.stats;
  if(stats?.samples>=100&&stats.lift>0){
    return lead+'选'+name+'，历史样本的调整胜率高于'+(draft?'同轮':'同阶段')+'基准。'
  }
  if(b&&b.from<b.to&&b.to<4800){
    return lead+'先补'+name+'，'+categories[b.type]+'距4800魂还差'+(4800-b.to)+'魂。'
  }
  if(stats?.pick>0)return lead+'可选'+name+'，同类样本中有'+stats.pick+'%选择了它。';
  const goal={weapon:'强化普攻，抓住对手技能冷却的空档',vitality:'保住血线，给下一轮交手留余地',spirit:'为下一轮技能交锋做准备'};
  return lead+'选'+name+'，'+goal[item.type]+'。'
}
