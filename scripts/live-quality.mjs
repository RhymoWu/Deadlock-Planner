import { simulate } from '../app/rules/paths.mjs';

// These are review prompts, not an item ranking, factual verdict or win-rate estimate.
// A lexical match can still have the wrong polarity. Read the blinded reasons as well.
const timing = /对线|对枪|换血|团战|开团|开大|交大|进场|贴脸|突脸|近身|追击|追人|撤退|残血|被集火|被控|中招|命中后|捏到|敌人靠近|开火前|开火后|弹尽|空弹|清线|刷野|转线|[时后前]再/;
const action = /开盾|套盾|给盾|补盾|挡枪|挡弹|挡.{0,3}子弹|躲开|躲掉|拉开|拉走|拉回|后撤|撤出|撤离|脱身|打断|缴械|净化|解控|留住|黏住|粘住|保护|保住|集火|少换弹|换弹药|续射|开火|扫射|点射|平射|补枪|补刀|追击|追上|风筝|反打|换血|压低|封路|消耗|(?:先|再|就|及时|立刻|提前|直接|记得|主动)(?:开|用|按|放|交|撤|退|逃|打|贴|冲|追|拉|扫|射|切|接|控|躲|清|收|跑|扔|挂|套|救|保)/;
const mechanisms = [
  /弹匣|换弹|装填|弹药/, /射速|攻速|开枪变慢/, /弹速|子弹速度/,
  /弹射|跳弹|反弹/, /子弹抗性|弹抗|挡枪|挡弹|挡.{0,3}子弹|免疫子弹|对子弹的免疫/,
  /屏障|护盾|给盾|套盾|开盾|补盾/, /元灵抗性|元灵抗|法抗/, /减伤|伤害减免/,
  /移速|移动速度|疾跑|跑速/, /减速|缓速|降速/, /耐力|冲刺/,
  /减疗|抑制治疗|治疗减少|降低.{0,3}治疗/, /吸血|吸取生命/, /回血|治疗|抬血|恢复生命/,
  /沉默|缄默/, /缴械/, /眩晕|击晕|晕住/, /净化|解除减益|移除.{0,8}减益|解控/,
  /技能冷却|减冷却|冷却缩减|减CD/i, /武器伤害|枪伤/, /元灵伤害|法伤/,
  /持续伤害|灼烧|点燃|燃烧/, /射程|攻击距离/, /拉向自己|拉回|拉走/
];

function mechanismCue(item, reason) {
  // The catalog includes many zero-valued properties even on unrelated items.
  const facts = [item.desc, ...(item.props ?? []).filter(p => !/\s0(?:\.0+)?(?:[%秒米]|m米)?$/.test(p))].join(' ');
  const cues = mechanisms.filter(pattern => pattern.test(facts));
  return cues.length ? cues.some(pattern => pattern.test(reason)) : null;
}

function legalSkill(me, skill) {
  if (!skill) return !me.levels?.some(n => Number.isInteger(n) && n >= -1 && n < 3);
  const level = me.levels?.[skill.slot];
  return Number.isInteger(skill.slot) && skill.slot >= 0 && skill.slot < 4 &&
    Number.isInteger(level) && level >= -1 && level < 3 && skill.targetLevel === level + 1 &&
    skill.action === 'direction';
}

// Recalculate purchase and skill feasibility only. The controller owns publication,
// evidence validation and budgets. Do not give a reason credit just for passing it.
export function quality({ lib, ctx, decision }) {
  const result = {
    itemIds: [], skillSlot: null, legal: null, actionable: null,
    mechanismCue: null, contextCue: null, focusNamed: null
  };
  if (!decision) return result;
  const skill = decision.kind === 'skill' ? decision : decision.skill;
  if (Number.isInteger(skill?.slot) && skill.slot >= 0 && skill.slot < 4) result.skillSlot = skill.slot;
  result.legal = legalSkill(ctx.me, skill);
  if (decision.kind === 'skill') return result;
  const routes = decision.routes;
  if (decision.kind !== 'build' || !Array.isArray(routes) || !routes.length || routes.length > 3) {
    return { ...result, legal: false };
  }
  let first;
  for (const route of routes) {
    const id = route?.steps?.[0];
    if (!Array.isArray(route?.steps) || route.steps.length !== 1 || !Number.isInteger(id) ||
        !lib.items[id] || result.itemIds.includes(id) || (ctx.allowedIds && !ctx.allowedIds.includes(id))) {
      return { ...result, legal: false };
    }
    result.itemIds.push(id);
    const target = route.imbueTarget;
    if (lib.items[id].imbue && (!Number.isInteger(target) || !Number.isInteger(ctx.me.levels?.[target]))) {
      result.legal = false;
    }
    const purchase = simulate(lib, ctx, route.steps, target);
    if (purchase.error) result.legal = false;
    first ??= purchase;
  }
  if (!result.legal) return result;

  const reason = typeof decision.reason === 'string' ? decision.reason : '';
  const enemies = (ctx.players ?? []).filter(p => p.team > 0 && ctx.me.team > 0 && p.team !== ctx.me.team);
  const focus = enemies.filter(p => ctx.trends?.against?.some(t =>
    t.slot === p.slot && (t.heroId == null || p.hero === t.heroId)));
  const named = p => !!lib.heroes[p.hero]?.name && reason.includes(lib.heroes[p.hero].name);
  const selected = lib.heroes[ctx.me.hero]?.skills[skill?.slot]?.name;
  // A named component must be in the actual inventory and consumed by the top choice.
  result.contextCue = enemies.some(named) || !!(selected && reason.includes(selected)) ||
    first.steps[0].consumed.some(id => reason.includes(lib.items[id].name));
  if (focus.length) result.focusNamed = focus.some(named);
  const text = result.itemIds.reduce((s, id) => s.replaceAll(lib.items[id].name, ''), reason);
  result.actionable = timing.test(text) && action.test(text.replace(timing, ''));
  result.mechanismCue = mechanismCue(lib.items[result.itemIds[0]], text);
  return result;
}

// A and B must come from the same scenario. A missing output is a coverage failure,
// never a zero-quality reason. Keep the denominator of each cue separate.
export function compareQuality(a, b) {
  const paired = !!(a?.legal && b?.legal && a.itemIds.length && b.itemIds.length);
  const delta = {};
  for (const name of ['actionable', 'mechanismCue', 'contextCue', 'focusNamed']) {
    delta[name] = paired && typeof a[name] === 'boolean' && typeof b[name] === 'boolean'
      ? Number(b[name]) - Number(a[name]) : null;
  }
  return {
    paired,
    sameFirst: paired ? a.itemIds[0] === b.itemIds[0] : null,
    sharedPicks: paired ? a.itemIds.filter(id => b.itemIds.includes(id)).length : null,
    sameSkill: paired && a.skillSlot != null && b.skillSlot != null ? a.skillSlot === b.skillSlot : null,
    delta
  };
}
