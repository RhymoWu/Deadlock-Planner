// Display help for an already selected first item. No item ranking or skill
// choice is made here. Match the bound catalog, including after a data refresh.
// Advice describes conditions, never the player's balance, incoming damage or HP.
const positive=(item,name)=>item.props?.some(p=>p.startsWith(name+' ')&&parseFloat(p.slice(name.length+1))>0);
export function useHints(item,imbue){
  if(!item)return [];
  const desc=(item.desc??'').replace(/\s/g,'');
  switch(item.name){
    case '痛苦脉冲':
      if(/周期性.*周围最近.*敌人.*元灵伤害/.test(desc))return [
        '贴近再打，让脉冲持续命中','想打后排，先绕开更近的小兵','近身换血时让目标留在脉冲范围内',
        '追击时贴住目标，拉远就打不到','对方扎堆时，靠近想打的那个人','清线时靠近兵群，让脉冲持续清兵'
      ];
      break;
    case '施术之手':
      if(/战斗中施放技能.*射速.*叠加/.test(desc))return [
        '交战时先施法叠射速，再接普攻','对枪时穿插施法，叠起射速再扫',
        ...(/刷新持续时间/.test(desc)?['增益快结束时，交战中再施法续上']:[]),
        ...(/装填速度/.test(desc)?['交战时先施法，趁增益还在换弹']:[])
      ];
      break;
    case '强效扩张':
      if(/技能.*施放范围.*半径/.test(desc))return [
        '开团时站远些，用范围技能先手','敌人抱团时，技能瞄准人群中间',
        '守路口时用更大的技能范围封路','追击时在施法边缘出手，少往前走'
      ];
      break;
    case '伤上加伤':
      if(/元灵伤害.*叠加.*自身对目标.*元灵伤害/.test(desc))return [
        '先叠元灵增伤，再对同一人爆发','连招别急着换人，层数跟着目标走',
        '集火时，对已叠层的目标接技能'
      ];
      break;
    case '元灵漫溢':
      if(/向英雄射击充能.*射速.*元灵力量/.test(desc))return [
        '先朝英雄射击充能，再接技能爆发','对枪时瞄准英雄充能，别只打小兵',
        '充能后趁射速加快，继续对英雄开火'
      ];
      break;
    case '超速冷却':
    case '超凡冷却':
      if(/减少技能.*冷却时间/.test(desc))return [
        '交完技能先拉开，冷却转好再进场','开团前用短冷却技能打消耗',
        '守点时分批放技能，轮流等冷却'
      ];
      break;
    case '护卫结界':
      if(item.active&&/屏障.*移动速度/.test(desc))return [
        '队友被集火时给盾，帮他加速撤出','队友进场时给盾，掩护他贴近目标'
      ];
      break;
    case '治疗之环':
      if(item.active&&/附近友军.*治疗/.test(desc))return ['队友掉血时靠近再开，尽量一起治'];
      break;
    case '治疗律动':
      if(/友军.*治疗.*射速/.test(desc))return ['能主动治疗队友时，赶在对枪前给他加血'];
      break;
    case '先发强袭':
      if(/生命值高于50%的敌人.*额外.*武器伤害/.test(desc))
        return ['先打高于半血的目标，触发增伤'];
      break;
    case '高速弹':
      if(positive(item,'子弹速度'))return ['远处敌人横移时，瞄准少留些提前量'];
      break;
    case '秘术爆发':
      if(/充能.*伤害值超过.*技能.*额外元灵伤害/.test(desc))
        return ['等充能好，再用高伤技能起手'];
      break;
    case '灵力高涨':
    case '灵力无边':
      if(positive(item,'脱离战斗后恢复'))return ['换血后先脱战回血，再找机会进场'];
      break;
    case '武器防护':
    case '元灵防护': {
      const kind=item.name.slice(0,2);
      if(!item.active&&desc.includes('高额'+kind+'伤害')&&desc.includes('获得屏障'))
        return ['英雄的'+kind+'爆发触发盾后拉开'];
      break;
    }
    case '秘术扩张':
      if(imbue&&item.imbue&&/一个技能.*范围.*半径/.test(desc))
        return ['灌注'+imbue+'，敌人扎堆时利用扩大的范围'];
      break;
  }
  return []
}

const key=text=>text.replace(/[\s，,。！!·]/g,'');
// Only a fixed topic label crosses the boundary to the next model turn.
export function guidanceTopic(text){
  if(/贴住|贴近|靠近|站远|拉开|走位|后撤|范围内|绕开/.test(text))return '站位';
  if(/同一人|目标|集火|后排|前排|英雄|小兵|兵群/.test(text))return '目标';
  if(/先.*再|穿插|连招|接普攻/.test(text))return '出手顺序';
  if(/时|之前|之后|冷却转好|触发/.test(text))return '时机';
  return '机制'
}
const actionable=/打中|命中后|贴住|贴近|靠近|撤出|撤退|拉开|退回|守住|守塔|守点|封路|路口|解控|换弹|趁|留着|进场|被集火|留人|开团|追击|保护|保队友|给盾|挡住|等到|前排|后排|掩护|支援|清兵|清线|补刀|残血|留给|团战时|换血|对枪|再[打放用交进撤扫]|[时后前][打放用交开补先]|先[打放用交开扫]/;
const summary=/增伤|强化|提高|补(?:元灵|持续|射速|武器|伤害|治疗|生存|团队|冷却)|提升|扩大|放大|增加|缩短|缩减|压缩|减冷却|充能|叠|射速|冷却|范围|弹速|子弹速度|防护挡/;

// Only reuse hints from a successful publication in the same scoped five-minute
// window. No prior free text is sent back to the provider.
export function coachDisplay(lib,ctx,d,last,accept){
  if(!ctx.coach||d.kind!=='build')return;
  const first=d.routes[0],id=first.steps[0],item=lib.items[id];
  const previous=ctx.previous;
  const continued=last&&previous&&previous.items[0]===id&&last.items[0]===id&&
    last.slot===ctx.me.slot&&last.hero===ctx.me.hero&&last.epoch===ctx.sessionEpoch&&
    last.version===ctx.clientVersion&&last.knowledgeId===ctx.knowledgeId&&last.sec===previous.sec&&
    ctx.gameSec>=last.sec&&ctx.gameSec-last.sec<=300;
  const recent=continued?(last.tips??[]).filter(t=>ctx.gameSec-t.sec<=300):[];
  const original=d.reason;
  const keep=()=>({recent:[...recent,{sec:ctx.gameSec,key:key(original)}].slice(-6)});
  // A named opponent, tactical constraint, observed threat or explicit trigger
  // takes priority over varying the wording. Never replace a counter target.
  if(ctx.cases.some(c=>c.confirmed)||ctx.players.some(p=>{
    const hero=lib.heroes[p.hero]?.name;
    return hero&&original.includes(hero)
  })||/错开|分担|交替|接力|轮流|不要|别|避免|若|如果|针对|克制|反制|灌注|达标|[0-9]/.test(original))return keep();
  if(!summary.test(original)||!original.includes(item.name))return keep();
  const skills=lib.heroes[ctx.me.hero].skills;
  const hints=useHints(item,skills[first.imbueTarget]?.name);
  if(actionable.test(original)){
    // Keep the original control target and action when illustrating a repeated
    // generic slow. Never suggest a cast before the skill has been unlocked.
    const skill=skills[d.skill?.slot];
    if(recent.at(-1)?.key!==key(original)||!skill||!(ctx.me.levels[d.skill.slot]>=0)||
       !original.includes(skill.name)||!/减速留人[。！!]?$/.test(original)||!skill.desc?.includes('减速')||
       actionable.test(original.replace('减速留人',''))||!hints.length)return keep();
    const trigger=item.name==='元灵漫溢'?'射击英雄充能后接':item.name==='施术之手'?'对枪时穿插':'';
    if(!trigger)return keep();
    hints.splice(0,hints.length,trigger+skill.name+'留人')
  }
  const options=hints.map(line=>'用法 · '+item.name+'，'+line+'。');
  // Prefer unused mechanics, then the least recently shown. A single safe
  // option is never repeated immediately just to vary the original wording.
  const lastUsed=text=>recent.findLastIndex(t=>t.key===key(text));
  for(const text of options.sort((a,b)=>lastUsed(a)-lastUsed(b))){
    if(text.length>36||recent.at(-1)?.key===key(text)||!accept(text))continue;
    return {text,recent:[...recent,{sec:ctx.gameSec,key:key(text)}].slice(-6)}
  }
  return keep()
}

// A last presentation check against the bound catalog. Never feed a rewritten
// sentence into a later model turn, a signed plan, or a cost reservation.
export function hudReason(lib,decision,me){
  const text=decision.hudTip??decision.reason;
  if(decision.hudTip||decision.kind!=='build'||!text)return text;
  const first=lib.items[decision.routes[0]?.steps[0]];
  if(!first)return text;
  const skills=lib.heroes[me?.hero]?.skills??[];
  const learned=skills.find((s,i)=>Number.isInteger(me?.levels?.[i])&&me.levels[i]>=0&&
    s?.name&&text.includes(s.name+'解锁后'));
  const guard=['武器防护','元灵防护'].includes(first.name)&&useHints(first).length>0;
  if(guard){
    const kind=first.name.slice(0,2);
    const action=text.replaceAll(first.name,'');
    const grounded=kind==='元灵'?/元灵(?:伤害|爆发)|法伤/:/武器(?:伤害|爆发)|枪伤|子弹伤害/;
    const cast=/(?:先|再|手动|主动|就|提前|直接|马上|立刻)?开(?:启|出)?(?:护盾|屏障|盾|元灵防护|武器防护)/;
    if(!grounded.test(action)||cast.test(text)||learned||/经济领先|经济最高|人头最多/.test(action)&&!/出武器装|枪伤|平射/.test(action))
      return '用法 · '+first.name+'，短时间内受到英雄高额'+kind+'伤害才会自动出盾。'
  }
  if(learned&&text.includes(learned.name+'解锁后用')){
    const clean=text.replaceAll(learned.name+'解锁后',learned.name);
    if(clean.length<=31)return '用法 · '+clean
  }
  return text
}
