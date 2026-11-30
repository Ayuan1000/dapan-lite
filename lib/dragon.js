/* ================================================================
   龙空龙战法 · 主线总龙与两类买点
   ----------------------------------------------------------------
   判定顺序（用户口径）：
     催化 → 板块容量与梯队 → 资金流向 → 赚钱效应 → 抗跌/穿越 → 隔日验证
   一票否决：没有板块梯队、没有批量涨停，直接不是主线。

   输出分类：主线 / 分支题材 / 一日游脉冲 / 混沌无主线
   主线内部角色：总龙、中军、分支龙头、补涨。

   两类选股池（用户口径）：
     ① 连板≥2、本轮仍未分歧 → 等下一交易日首次开板放量回封再买
     ② 连板≥2、今日首次分歧回封 → 等下一交易日弱转强
   午后板、尾盘烂板、已多次分歧后的追高一律淘汰。
   ================================================================ */
'use strict';

const AM_CUT = 100000;
const AM_LATE = 113000;
const MAX_CAND = 3;

const fnum = x => { const n = +x; return Number.isFinite(n) ? n : 0; };
const codeOf = x => String((x && (x.code || x.c)) || '');
const nameOf = x => String((x && (x.name || x.n)) || '');
const boardsOf = x => fnum(x && (x.boards != null ? x.boards : x.lbc)) || 1;

function sealTime(x) {
  const t = fnum(x != null && x.fbt != null ? x.fbt : x);
  return t > 0 && t < 240000 ? t : 0;
}
function finalSealTime(x) {
  const t = fnum(x != null && x.lbt != null ? x.lbt : (x && x.fbt));
  return t > 0 && t < 240000 ? t : 0;
}
function isMorning(x) { const t = sealTime(x); return t > 0 && t <= AM_LATE; }
function isEarly(x) { const t = sealTime(x); return t > 0 && t <= AM_CUT; }
function hasDiv(x) { return !!(x && (fnum(x.zbc) > 0 || fnum(x.hs) >= 15)); }
function isLuanBan(x) {
  return hasDiv(x) && (finalSealTime(x) > AM_LATE || fnum(x.zbc) >= 2
    || (fnum(x.hs) >= 20 && finalSealTime(x) > AM_CUT));
}
function streakAtLeast(counts, need) {
  let n = 0;
  for (let i = 0; i < counts.length; i++) { if (counts[i] >= need) n++; else break; }
  return n;
}
/* HHMMSS 是十进制时间，不能直接 +3600（9:35 会变成 9:71）。 */
function timeMin(t) {
  const n = fnum(t);
  return Math.floor(n / 10000) * 60 + Math.floor((n % 10000) / 100);
}
const brief = x => x ? { code: codeOf(x), name: nameOf(x), boards: boardsOf(x) } : null;

/* ---------------- 主线六步判定 ----------------
   scopeGroups/scopeMap 严格限定主营概念族；未命中不再回退行业。 */
function pickMainline(daily, opts) {
  const o = Object.assign({
    minTop: 3, minFirst: 3, minSecond: 1, minMid: 1,
    minPerDay: 5, minStreak: 2, days: 3, minMv: 5e9,
    fundRankMax: 100, maxZbcRate: 4.0
  }, opts || {});
  const days = (daily || []).filter(d => d && d.length).slice(0, o.days);
  if (days.length < o.days) {
    return { ok: false, why: '混沌无主线：历史涨停数据不足 ' + o.days + ' 天', list: [] };
  }
  const scopeMap = o.scopeMap || null;
  const scopeGroups = o.scopeGroups || null;
  const groupsOf = x => {
    const code = codeOf(x);
    if (scopeGroups) {
      const gs = [];
      Object.keys(scopeGroups).forEach(k => { if (scopeGroups[k] && scopeGroups[k][code]) gs.push(k); });
      return gs;
    }
    if (scopeMap) { const g = scopeMap[code]; return g ? [g] : []; }
    return [x && x.hybk ? x.hybk : '其他'];
  };
  const inGroup = (x, k) => groupsOf(x).indexOf(k) >= 0;
  const market = days.map(d => d.length);

  const keys = [];
  if (scopeGroups) keys.push(...Object.keys(scopeGroups));
  if (scopeMap) Object.values(scopeMap).forEach(k => { if (keys.indexOf(k) < 0) keys.push(k); });
  days[0].forEach(x => groupsOf(x).forEach(k => { if (keys.indexOf(k) < 0) keys.push(k); }));

  const list = [];
  keys.forEach(k => {
    const s = days[0].filter(x => inGroup(x, k));
    if (!s.length) return;
    const boards = s.map(boardsOf);
    const top = Math.max.apply(null, boards);
    const first = boards.filter(b => b === 1).length;
    const second = boards.filter(b => b === 2).length;
    const mid = boards.filter(b => b >= 2 && b < top).length;
    const hasZhongjun = s.some(x => fnum(x.ltsz) >= o.minMv);
    const zjRow = s.slice().sort((a, b) => fnum(b.amount) - fnum(a.amount))[0] || null;
    const zhongjunStock = zjRow ? {
      code: codeOf(zjRow), name: nameOf(zjRow), amount: fnum(zjRow.amount)
    } : null;

    // 二、梯队：批量涨停 + 高/中/低位齐全，一票否决项
    const counts = days.map(d => d.filter(x => inGroup(x, k)).length);
    const streak = streakAtLeast(counts, o.minPerDay);
    const ladderOk = counts[0] >= o.minPerDay && top >= o.minTop
      && mid >= o.minMid && second >= o.minSecond && first >= o.minFirst && hasZhongjun;
    const ratios = days.map((d, i) => d.length ? +(counts[i] / d.length * 100).toFixed(1) : 0);

    // 五、抗跌：市场整体退潮时，题材占比不塌
    const antiWeak = market[0] >= market[1] || ratios[0] >= ratios[1] * 0.9;

    // 四、赚钱效应：分歧后修复 + 炸板率可控 + 有低位扩散
    const divFlags = days.map(d => d.some(x => inGroup(x, k) && hasDiv(x)));
    const topRows = s.filter(x => boardsOf(x) === top).sort((a, b) => sealTime(a) - sealTime(b));
    const topSealedMorning = !!topRows[0] && isMorning(topRows[0])
      && finalSealTime(topRows[0]) <= AM_LATE;
    let repaired = false;
    for (let i = days.length - 1; i >= 1; i--) {
      if (divFlags[i] && counts[i - 1] >= o.minPerDay) repaired = true;
    }
    if (divFlags[0] && topSealedMorning) repaired = true;
    const zbcRate = counts[0] ? s.reduce((a, x) => a + fnum(x.zbc), 0) / counts[0] : 9;

    // 六、隔日验证：前一日批量涨停后，今日仍有晋级/新首板
    const firstToday = s.filter(x => boardsOf(x) === 1);
    const firstYestCodes = new Set(days[1].filter(x => inGroup(x, k) && boardsOf(x) === 1).map(codeOf));
    const newFirst = firstToday.filter(x => !firstYestCodes.has(codeOf(x))).length;
    const nextOk = counts[1] >= o.minPerDay && (newFirst >= 1 || first >= 5);

    // 三、资金：板块成交额持续放大 + 全市场概念板块成交额排名靠前
    let amt = o.amountTrend && o.amountTrend[k];
    let amountSource = amt ? 'boardKline' : 'ztAmount';
    if (!amt) amt = days.map(d => d.filter(x => inGroup(x, k)).reduce((a, x) => a + fnum(x.amount), 0));
    const hasAmount = amt.some(n => n > 0);
    const amountUp = !hasAmount
      || (fnum(amt[0]) > fnum(amt[1]) * 1.02 && fnum(amt[1]) >= fnum(amt[2]) * 0.8);
    const fund = o.fundRank && o.fundRank[k];
    const fundOk = amountUp && (!fund || fnum(fund.rank) <= o.fundRankMax);

    // 一、催化代理：连续活跃 + 量能放大 + 不断有新首板挖掘，非一次性兑现
    const catalystOk = streak >= o.minStreak && amountUp && (newFirst >= 1 || counts[0] >= counts[1]);

    const moneyOk = repaired && zbcRate <= o.maxZbcRate && (newFirst >= 1 || first >= 5);
    let status = 'main';
    const reasons = [];
    if (!ladderOk) {
      status = streak === 1 ? 'pulse' : 'branch';
      reasons.push('一票否决：无批量涨停/高心中低梯队不完整');
    }
    if (!catalystOk) { if (status === 'main') status = 'branch'; reasons.push('催化不连续或量能非持续放大'); }
    if (!fundOk) { if (status === 'main') status = 'branch'; reasons.push('资金排名靠后或成交额未持续放大'); }
    if (!moneyOk) { if (status === 'main') status = 'branch'; reasons.push('赚钱效应弱：炸板率高/分歧无修复/无扩散'); }
    if (!antiWeak) { if (status === 'main') status = 'branch'; reasons.push('抗跌穿越不足：退潮日板块占比下滑'); }
    if (!nextOk) { status = streak === 1 ? 'pulse' : (status === 'main' ? 'branch' : status); reasons.push('隔日延续不足：无晋级或无新首板'); }
    if (!reasons.length) reasons.push('梯队完整、量能放大、分歧可修复、隔日有延续');

    list.push({
      name: k, status, reasons,
      checks: { ladder: ladderOk, catalyst: catalystOk, fund: fundOk,
        money: moneyOk, antiWeak, next: nextOk },
      top, second, mid, first, hasZhongjun, zhongjunStock,
      continuous: counts[0] >= o.minPerDay && streak >= o.minStreak,
      resistant: repaired, resilient: repaired, countStreak: streak,
      newFirst, zbcRate: +zbcRate.toFixed(2), marketTrend: market,
      amountUp, amountSource, amountTrend: amt, fund,
      catalyst: '行情代理：连续' + streak + '天活跃 + 新首板' + newFirst
        + '只 + 量能' + (amountUp ? '放大' : '不足') + '；政策/事件催化需人工确认',
      counts, ratios,
      score: top * 20 + mid * 10 + Math.min(first, 20) * 2 + (hasZhongjun ? 15 : 0)
        + streak * 25 + Math.min(counts[0], 200) + (amountUp ? 20 : 0) + (repaired ? 20 : 0),
      stocks: s
    });
  });

  // 涨停家数需相对其他题材断层领先；否则即使单项达标也降为分支
  const ranked = list.slice().sort((a, b) => b.counts[0] - a.counts[0]);
  const threshold = ranked.length > 1
    ? Math.max(o.minPerDay, ranked[1].counts[0] * 1.2) : o.minPerDay;
  list.forEach(x => {
    x.leadCount = x.counts[0] >= o.minPerDay && (x === ranked[0] || x.counts[0] >= threshold);
    if (x.status === 'main' && !x.leadCount) {
      x.status = 'branch';
      x.reasons.push('涨停家数未相对其他题材断层领先');
    }
  });

  const rankOf = s => s === 'main' ? 0 : s === 'branch' ? 1 : s === 'pulse' ? 2 : 3;
  list.sort((a, b) => rankOf(a.status) - rankOf(b.status) || b.score - a.score
    || b.top - a.top || b.counts[0] - a.counts[0]);
  const mains = list.filter(x => x.status === 'main');
  if (!mains.length) {
    return {
      ok: false,
      why: '混沌无主线：无题材同时满足梯队/催化/资金/赚钱效应/抗跌/隔日延续',
      list, main: null
    };
  }
  return { ok: true, main: mains[0], list };
}

function isMainBoard(x) {
  const c = codeOf(x), n = nameOf(x).toUpperCase();
  return /^(600|601|603|605|000|001|002|003)/.test(c)
    && !/ST|退/.test(n) && !/^(N|C)/.test(n);
}

/* 主线内角色：总龙 / 中军 / 分支龙头 / 补涨。
   eligible 为已通过买点资格过滤的标的；已分歧票不能再挂到角色上误导。 */
function rolesOf(main, leader, eligible) {
  const s = main.stocks || [];
  const ok = Array.isArray(eligible) && eligible.length
    ? eligible : s.filter(x => isMainBoard(x) && boardsOf(x) >= 2);
  const others = ok.filter(x => isMainBoard(x) && boardsOf(x) >= 2
    && codeOf(x) !== codeOf(leader));
  others.sort((a, b) => boardsOf(b) - boardsOf(a) || sealTime(a) - sealTime(b));
  const fills = s.filter(x => boardsOf(x) === 1).sort((a, b) => sealTime(a) - sealTime(b));
  return {
    dragon: brief(leader),
    zhongjun: main.zhongjunStock || null,
    branch: brief(others[0]),
    fill: brief(fills[0])
  };
}

/* 两类池：
   ① consistent：本轮连板从未分歧，今日依旧一致 → 等次日首次分歧回封
   ② first_div ：今日本轮首次开板放量回封 → 等次日弱转强 */
function pickDragons(main, history, opts) {
  const o = Object.assign({ max: MAX_CAND, amLate: AM_LATE }, opts || {});
  const out = { pool1: [], pool2: [], removed: [], leaders: [] };
  if (!main || !main.stocks || !main.stocks.length) return out;
  const today = main.stocks;
  const days = (history || []).filter(d => d && d.length);
  const candidates = [];

  /* 顺序很关键：先按"买点资格"过滤（是否首次分歧），再按龙头地位排序。
     旧版先选最高板当总龙再淘汰其余，一旦总龙已过分歧，整条主线全空。 */
  today.filter(x => isMainBoard(x) && boardsOf(x) >= 2).forEach(x => {
    const t = sealTime(x), ft = finalSealTime(x), code = codeOf(x);
    const row = {
      code, name: nameOf(x), boards: boardsOf(x), fbt: t, finalSeal: ft,
      zbc: fnum(x.zbc), hs: +fnum(x.hs).toFixed(1), amount: fnum(x.amount),
      main: main.name, mainScore: fnum(main.score)
    };
    if (t === 0 || t > o.amLate) {
      out.removed.push(Object.assign({}, row, { why: '封板时间不明/午后板，按套利跟风淘汰' }));
      return;
    }
    if (ft > o.amLate) {
      out.removed.push(Object.assign({}, row, { why: '早封但尾盘才封死，烂板按套利淘汰' }));
      return;
    }
    const divIdx = [];
    days.slice(1).forEach((d, i) => {
      if (d.some(y => codeOf(y) === code && hasDiv(y))) divIdx.push(i + 1);
    });
    row.priorDivCount = divIdx.length;
    const todayDiv = hasDiv(x);
    if (todayDiv && divIdx.length > 0) {
      out.removed.push(Object.assign({}, row, { why: '今日非本轮首次分歧，已过买点，剔除' }));
      return;
    }
    if (!todayDiv && divIdx.length > 0) {
      out.removed.push(Object.assign({}, row, { why: '本轮此前已分歧，今日转强属错过买点，剔除' }));
      return;
    }

    const leadMin = timeMin(t);
    row.followers = today.filter(y => {
      const sm = timeMin(sealTime(y));
      return codeOf(y) !== code && sm > leadMin && sm <= leadMin + 60 && isMorning(y);
    }).length;
    row.leadership = row.followers >= 2; // 展示用，不再硬杀候选
    row.recognized = !!(row.amount >= 1e8 && fnum(x.ltsz) >= 2e9);
    row.statusScore = row.boards * 100000 + row.followers * 4000
      + (isEarly(x) ? 1000 : 0) + (row.recognized ? 1000 : 0);
    if (todayDiv) {
      candidates.push(Object.assign({}, row, {
        type: 'first_div', title: '首次分歧转一致',
        why: '本轮连板第一次开板放量后强势回封；带动 ' + row.followers + ' 只小弟封板',
        entry: '今日回封瞬间为买点；收盘后入池等明日弱转强'
      }));
    } else {
      candidates.push(Object.assign({}, row, {
        type: 'consistent', title: '一致未分歧',
        why: '连板至今未出现首次大分歧，今日一致锁筹；带动 ' + row.followers + ' 只小弟封板',
        entry: '只看不买；等下一交易日首次开板放量回封瞬间打板'
      }));
    }
  });

  candidates.sort((a, b) => b.statusScore - a.statusScore || a.fbt - b.fbt);
  out.leaders = candidates;
  out.pool1 = candidates.filter(x => x.type === 'consistent');
  out.pool2 = candidates.filter(x => x.type === 'first_div');
  return out;
}

function buildDragonPool(daily, opts) {
  const o = opts || {};
  const ml = pickMainline(daily, o);
  const zt = ((daily && daily[0]) || []).length;
  const mainLines = ml.ok
    ? (ml.list || []).filter(x => x.status === 'main').slice(0, o.topN || MAX_CAND)
    : [];
  if (!mainLines.length) {
    return {
      ok: false, why: ml.why || '混沌无主线', main: null, mains: ml.list || [],
      classification: 'chaos', pool1: [], pool2: [], leaders: [], removed: [],
      funnel: { zt, main: 0, leader: 0 }
    };
  }
  const max = o.max || MAX_CAND;
  const p1 = [], p2 = [], allRemoved = [], mains = [];
  const seen = {};

  // 所有题材都输出分类，但只有主线参与选股
  (ml.list || []).forEach(x => {
    if (mainLines.some(m => m.name === x.name)) return;
    mains.push({
      name: x.name, status: x.status, reasons: x.reasons, checks: x.checks,
      top: x.top, second: x.second, first: x.first, zhongjun: x.zhongjunStock,
      counts: x.counts, countStreak: x.countStreak, newFirst: x.newFirst,
      zbcRate: x.zbcRate, amountUp: x.amountUp, amountSource: x.amountSource,
      amountTrend: x.amountTrend, fund: x.fund, catalyst: x.catalyst,
      resilient: x.resilient, score: x.score, stocks: x.stocks.length
    });
  });

  mainLines.forEach(m => {
    const dg = pickDragons(m, daily, o);
    const roles = rolesOf(m, (dg.leaders[0] && { code: dg.leaders[0].code, name: dg.leaders[0].name, boards: dg.leaders[0].boards })
      || m.stocks.slice().sort((a, b) => boardsOf(b) - boardsOf(a))[0], dg.leaders);
    mains.push({
      name: m.name, status: m.status, reasons: m.reasons, checks: m.checks,
      top: m.top, second: m.second, mid: m.mid, first: m.first,
      zhongjun: m.hasZhongjun, zhongjunStock: m.zhongjunStock, roles,
      counts: m.counts, ratios: m.ratios, countStreak: m.countStreak,
      newFirst: m.newFirst, zbcRate: m.zbcRate, marketTrend: m.marketTrend,
      amountUp: m.amountUp, amountSource: m.amountSource,
      amountTrend: m.amountTrend, fund: m.fund, catalyst: m.catalyst,
      resilient: m.resilient, leadCount: m.leadCount,
      score: m.score, stocks: m.stocks.length
    });
    [['pool1', p1], ['pool2', p2]].forEach(([key, arr]) => {
      dg[key].forEach(x => {
        const row = Object.assign({}, x, { main: m.name, mainScore: m.score, roles });
        if (seen[x.code]) return;
        seen[x.code] = 1; arr.push(row);
      });
    });
    dg.removed.forEach(x => {
      if (!allRemoved.some(r => r.code === x.code)) allRemoved.push(Object.assign({}, x, { main: m.name }));
    });
  });

  const cmp = (a, b) => (b.boards - a.boards) || (b.followers - a.followers)
    || (b.mainScore - a.mainScore) || (a.fbt - b.fbt);
  p1.sort(cmp); p2.sort(cmp);
  const pool1 = p1.slice(0, max), pool2 = p2.slice(0, max);
  const mainTotal = mainLines.reduce((n, m) => n + m.stocks.length, 0);
  const mainObj = mainLines[0];
  return {
    ok: true,
    why: '',
    classification: 'main',
    main: {
      name: mainObj.name, top: mainObj.top, second: mainObj.second,
      first: mainObj.first, zhongjun: mainObj.hasZhongjun,
      zhongjunStock: mainObj.zhongjunStock, counts: mainObj.counts,
      countStreak: mainObj.countStreak, newFirst: mainObj.newFirst,
      zbcRate: mainObj.zbcRate, amountUp: mainObj.amountUp,
      amountSource: mainObj.amountSource, catalyst: mainObj.catalyst,
      resilient: mainObj.resilient, reasons: mainObj.reasons, score: mainObj.score
    },
    mains,
    pool1, pool2,
    leaders: pool1.concat(pool2),
    removed: allRemoved,
    funnel: { zt, main: mainTotal, leader: pool1.length + pool2.length }
  };
}

module.exports = {
  buildDragonPool, pickMainline, pickDragons, rolesOf,
  sealTime, finalSealTime, isMorning, isEarly, hasDiv, isLuanBan,
  AM_CUT, AM_LATE, MAX_CAND
};
