// Conditional tactics derived from the bundled Chinese descriptions.
// These are hypotheses for evaluating a threat, never verified interaction claims.
const profiles=[
 [10,'动力卡宾枪','卡宾枪蓄力命中后反复吃到高额元灵伤害','burst'],
 [14,'神枪手','爆头减速后难以撤回掩体','slow'],
 [16,'跃进爪击','连续爪击回血使近身换血吃亏','heal'],
 [20,'葛根连结','连结后复制治疗，集火目标反复回满','heal'],
 [35,'浓浆滚滚','连续撞击眩晕使后排无法脱离','control'],
 [52,'烈焰圣甲虫','寄生带来的回复反复扭转换血','heal'],
 [58,'突刺匕首','被匕首减速后频繁遭到追击','slow'],
 [60,'乱心雷矢','远距离雷矢造成高额元灵爆发','burst'],
 [63,'夜晚霸主','蝙蝠集中命中造成高额元灵爆发','burst'],
 [64,'撕裂','近距离撕裂造成高额元灵伤害','burst'],
 [65,'主的愤怒','多次木桩命中造成高额武器伤害','weapon'],
 [67,'集结冲锋','骑士冲锋的群体治疗使残血目标逃生','heal'],
 [69,'呼叫铃','铃铛和延迟爆炸接连造成元灵伤害','burst'],
 [72,'锁链囚徒','锁链持续减速，难以走到能遮断视线的位置','slow'],
 [76,'精华转移','持续命中后属性被吸取，正面换枪明显吃亏','gun'],
 [77,'无瑕突进','对手反复突刺切入，需要在起手前限制其施法','deny'],
 [78,'抛洒燃料','燃料削弱子弹抗性后受到集中的武器伤害','weapon'],
 [79,'紧跟同伴','附身治疗反复救回集火目标','heal'],
 [80,'火力凶猛','强化射击窗口内敌人持续输出','gun'],
 [81,'耀光奇迹','光球命中后承受高额元灵伤害','burst'],
 [84,'鼠群','鼠群造成持续元灵消耗并压低血线','spirit'],
 [85,'车阵','车阵定身后被敌方集火','control'],
 [86,'静物','持续元灵伤害压低血线，素描完成后难以幸存','spirit'],
 [88,'喂鸟','叠加减速让自己留在轰炸范围内','slow']
];
const families={
 burst:['元灵防护','破咒护符','比较短时累计伤害与单次爆发，分别考虑触发屏障或降低单次伤害。'],
 spirit:['元灵护体','元灵防护','持续受伤时关注元灵抗性，若伤害集中再考虑短时屏障。'],
 weapon:['武器防护','子弹坚甲','短时武器爆发考虑屏障，低血线持续受击考虑子弹抗性。'],
 slow:['疾速不怠','减益缩短','考虑抵抗减速或缩短减益，不能据此保证免疫强制位移。'],
 control:['势不可挡','减益缩短','能预判时考虑提前开启保护，不能等到被眩晕再开。'],
 heal:['毒弹','不治魔咒','按武器命中或元灵伤害的覆盖能力选择减疗，对实际受治疗者施加。'],
 gun:['缴械魔咒','武器防护','能把握时机则限制开火，否则考虑针对武器爆发的被动防护。'],
 deny:['沉默之潮','沉默子弹','在对方施法前争取沉默窗口，不假设沉默能中断已开始的突刺。']
};
export function addCounters(lib){
  for(const [id,skill,trigger,group] of profiles){
    const h=lib.heroes[id],s=h?.skills.find(s=>s.name===skill);
    if(!s)throw Error('Check hero and skill '+id);
    const [a,b,action]=families[group];
    const ids=[a,b].map(n=>Object.values(lib.items).find(i=>i.name===n)?.id);
    if(!ids.every(Boolean))throw Error('Check counter items '+id);
    lib.cases.push({id:'t'+id,skill_side:'enemy',group:'条件反制',title:h.name+' · '+skill,
      trigger,action:a+' / '+b+'。'+action,caveat:'基于历史技能与装备描述的战术推测，具体交互请在当前版本核对。',
      skill_ids:[s.id],item_ids:ids,targets:[id],valid:true,reference:lib.version})
  }
}
