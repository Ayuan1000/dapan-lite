/* ================================================================
   龙空龙战法 · 选股与买点（职业短线口径，极简三要素）
   ----------------------------------------------------------------
   只做三件事：
     1) 出身：只认当下最强主线（五条硬标准同时达标）
        · 同概念/行业涨停家数连续 2~3 天 >= 5
        · 板块空间板 >= 3，且分歧后能修复/回封
        · 板块指数或概念成交额持续放大，不是一日游
        · 龙头 -> 跟风 -> 补涨梯队完整
        · 持续催化：行情接口无法直接判定，显式标记需人工确认
   总龙判定优先级：带动性 > 认可度 > 连板身位 > 早盘封板。
   最先涨停 / 封单最大 / 单纯涨幅最高都不算龙头；无带动性直接按孤板剔除。
     2) 地位：每条主线只选带动性最强、认可度最高的总龙
     3) 买点：只认两类模式内确认点
        · 首次分歧转一致：本轮连板第一次开板放量后强势回封
        · 强度确认加速：昨日烂板/首次分歧，今日超预期高开且早盘快速上板
   下午板一律淘汰（套利/跟风，次日溢价不确定，不符合只做最强）。
   ================================================================ */
'use strict';

const AM_CUT = 100000;      // 10:00 前封板才算超预期快速上板
const AM_LATE = 113000;     // 11:30 前尚可，午后一律淘汰
const MIN_GAP = 0.02;       // 加速买点要求至少高开 2%
const MAX_CAND = 3;         // 每类池最多 3 只，宁缺毋滥

const fnum = x => {
  const n = +x;
  return Number.isFinite(n) ? n : 0;
};
const codeOf = x => String((x && (x.code || x.c)) || '');
const nameOf = x => String((x && (x.name || x.n)) || '');
const boardsOf = x => fnum(x && (x.boards != null ? x.boards : x.lbc)) || 1;

/* 封板时间：东财 fbt = 首次封板 HHMMSS，lbt = 最后封板 HHMMSS。
   烂板识别：fbt 早但 lbt 拖到午后（反复炸板尾盘封）≠ 强势，必须看最后封板。 */
function sealTime(x) {
  const t = fnum(x != null && x.fbt != null ? x.fbt : x);
  return t > 0 && t < 240000 ? t : 0;
}
function finalSealTime(x) {
  const t = fnum(x != null && x.lbt != null ? x.lbt : (x && x.fbt));
  return t > 0 && t < 240000 ? t : 0;
}
function isMorning(x) {
  const t = sealTime(x);
  return t > 0 && t <= AM_LATE;
}
function isEarly(x) {
  const t = sealTime(x);
  return t > 0 && t <= AM_CUT;
}
function hasDiv(x) {
  return !!(x && (fnum(x.zbc) > 0 || fnum(x.hs) >= 15));
}
function isLuanBan(x) {
  // 烂板 = 反复炸板(zbc>=2) 或 拖到午后才封死；单次的首次分歧早盘回封不算烂板，
  // 否则"首次分歧后次日缩量转强"（如证通电子）会被误当成弱转强买点。
  return hasDiv(x) && (finalSealTime(x) > AM_LATE || fnum(x.zbc) >= 2
    || (fnum(x.hs) >= 20 && finalSealTime(x) > AM_CUT));
}
function streakAtLeast(counts, need) {
  let n = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] >= need) n++; else break;
  }
  return n;
}
/* HHMMSS 是十进制时间，不能直接 +3600（9:35 会变成 9:71）。 */
function timeMin(t) {
  const n = fnum(t);
  return Math.floor(n / 10000) * 60 + Math.floor((n % 10000) / 100);
}

/* ---------- 要素 1：主线（五条硬标准） ----------
   scopeGroups = { 族名: { code:true } }，由服务端从东财概念板块成分股生成。
   一旦提供 scopeGroups/scopeMap，个股只按概念族归属，未命中的票不算主线，
   不再回退到 hybk（行业），避免"利君股份这类非主线票混入"。
   离线测试未传 scope 时才退回行业字段。 */
function pickMainline(daily, opts) {
  const o = Object.assign({
    minTop: 3, minFirst: 3, minSecond: 1, minMid: 1,
    minPerDay: 5, minStreak: 2, days: 3, minMv: 5e9
  }, opts || {});
  const days = (daily || []).filter(d => d && d.length).slice(0, o.days);
  if (days.length < o.days) return { ok: false, why: '历史涨停数据不足 ' + o.days + ' 天', list: [] };
  const scopeMap = o.scopeMap || null;
  const scopeGroups = o.scopeGroups || null;

  /* 返回票所属的族名数组。严格主线口径下未命中 scope 的票返回空数组。 */
  const groupsOf = x => {
    const code = codeOf(x);
    if (scopeGroups) {
      const gs = [];
      Object.keys(scopeGroups).forEach(k => { if (scopeGroups[k] && scopeGroups[k][code]) gs.push(k); });
      return gs;
    }
    if (scopeMap) {
      const g = scopeMap[code];
      return g ? [g] : [];
    }
    return [x && x.hybk ? x.hybk : '其他'];
  };
  const inGroup = (x, k) => groupsOf(x).indexOf(k) >= 0;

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

    // ① 涨停家数：连续 2~3 天 >= 5（今天起算）
    const counts = days.map(d => d.filter(x => inGroup(x, k)).length);
    const streak = streakAtLeast(counts, o.minPerDay);
    const continuous = counts[0] >= o.minPerDay && streak >= o.minStreak;
    if (!continuous) return;
    const ratios = days.map((d, i) => d.length ? +(counts[i] / d.length * 100).toFixed(1) : 0);

    // ② 空间板：>=3 板，且最高板本身早盘封住；板块分歧后次日有修复
    const topRows = s.filter(x => boardsOf(x) === top)
      .sort((a, b) => sealTime(a) - sealTime(b));
    const topRow = topRows[0] || null;
    const topSealedMorning = !!topRow && isMorning(topRow) && finalSealTime(topRow) <= AM_LATE;
    const divFlags = days.map(d => d.some(x => inGroup(x, k) && hasDiv(x)));
    let repaired = false; // days 今天在前；分歧日后一天（更靠近今天）仍有 >=5 只涨停
    for (let i = days.length - 1; i >= 1; i--) {
      if (divFlags[i] && counts[i - 1] >= o.minPerDay) repaired = true;
    }
    if (divFlags[0] && topSealedMorning) repaired = true; // 今日分歧、最高板强势回封
    const resistant = top >= o.minTop && topSealedMorning && repaired;
    if (!resistant) return;

    // ④ 梯队：高标 -> 中位 -> 二板 -> 首板小弟 + 中军容量票
    const ladderOk = top >= o.minTop && mid >= o.minMid && second >= o.minSecond
      && first >= o.minFirst && hasZhongjun;
    if (!ladderOk) return;

    // ③ 成交额：优先用板块 K 线真实成交额；没有则用涨停额代理。
    // 完全无金额字段的离线测试数据放宽，避免误判（线上数据始终有金额）。
    let amt = o.amountTrend && o.amountTrend[k];
    let amountSource = amt ? 'boardKline' : 'ztAmount';
    if (!amt) amt = days.map(d => d.filter(x => inGroup(x, k)).reduce((a, x) => a + fnum(x.amount), 0));
    const hasAmount = amt.some(n => n > 0);
    const amountUp = !hasAmount
      || (fnum(amt[0]) > fnum(amt[1]) * 1.05 && fnum(amt[1]) >= fnum(amt[2]) * 0.8);
    if (!amountUp) return;

    // ⑤ 持续催化：政策/业绩/事件无法由行情接口直接证明，
    // 用"连续活跃 + 量能持续放大"作行情代理，并在输出中要求人工确认。
    const catalyst = '行情代理：连续' + streak + '天活跃 + 量能' + (amountUp ? '放大' : '不足')
      + '；政策/事件催化需人工确认';

    list.push({
      name: k, top, second, mid, first, hasZhongjun, zhongjunStock,
      continuous, resistant, resilient: repaired, countStreak: streak,
      amountUp, amountSource,
      amountTrend: amt, catalyst,
      counts, ratios,
      score: top * 20 + mid * 10 + Math.min(first, 20) * 2 + (hasZhongjun ? 15 : 0)
        + streak * 25 + Math.min(counts[0], 200) + (amountUp ? 20 : 0) + (resistant ? 20 : 0),
      stocks: s
    });
  });

  list.sort((a, b) => b.score - a.score || b.top - a.top || b.counts[0] - a.counts[0]);
  if (!list.length) {
    return { ok: false, why: '无达标主线：涨停家数/空间板/量能/梯队/修复未同时满足', list: [] };
  }
  return { ok: true, main: list[0], list };
}

/* ---------- 要素 2 & 3：地位 + 两类买点 ----------
   范围：主线内 + 主板 + 连板>=2 + 早盘封板（午后板一律淘汰）。
   每条主线【只选总龙】那只：
     先过带动性硬门槛（封板后小弟联动、分歧时板块回流）；
     再过认可度（分歧承接、资金活跃、补涨延续）；
     最后按带动性 > 连板身位 > 封板时间排序。
   最先涨停/封单最大/涨幅最高都不单独构成龙头理由。

   池① first_div  ：今日本轮连板首次开板放量后强势回封（回封瞬间买点）。
   池② accel      ：昨日烂板/首次分歧，今日超预期高开 + 10:00 前快速上板。
   一致未分歧但还没进入上述确认点的票，不进池（未到买点）。 */
function isMainBoard(x) {
  const c = codeOf(x);
  const n = nameOf(x).toUpperCase();
  return /^(600|601|603|605|000|001|002|003)/.test(c)
    && !/ST|退/.test(n)
    && !/^(N|C)/.test(n);
}

function pickDragons(main, history, opts) {
  const o = Object.assign({ max: MAX_CAND, amCut: AM_CUT, amLate: AM_LATE,
    minGap: MIN_GAP, minFollowers: 2, minCapital: 1e8 }, opts || {});
  const out = { pool1: [], pool2: [], removed: [], leaders: [] };
  if (!main || !main.stocks || !main.stocks.length) return out;
  const today = main.stocks;
  const days = (history || []).filter(d => d && d.length);
  const rowOf = (code, d) => (d || []).find(x => codeOf(x) === code);

  const base = today.filter(x => isMainBoard(x) && boardsOf(x) >= 2);
  const qualified = [];
  base.forEach(x => {
    const t = sealTime(x), ft = finalSealTime(x);
    const row = {
      code: codeOf(x), name: nameOf(x), boards: boardsOf(x), fbt: t, finalSeal: ft,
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
    qualified.push({ x, row });
  });

  const stillValid = [];
  qualified.forEach(({ x, row }) => {
    // 带动性：它封板后 1 小时内跟随封板的同主线小弟数量 + 分歧日板块回流能力
    const leadMin = timeMin(row.fbt);
    const followers = today.filter(y => {
      const st = sealTime(y);
      const sm = timeMin(st);
      return codeOf(y) !== row.code && sm > leadMin && sm <= leadMin + 60 && isMorning(y);
    }).length;
    const divIdxHere = [];
    days.slice(1).forEach((d, i) => {
      if (d.some(y => codeOf(y) === row.code && hasDiv(y))) divIdxHere.push(i + 1);
    });
    const reboundOk = !hasDiv(x) || (main.resilient && followers >= o.minFollowers);
    const leadershipOk = followers >= o.minFollowers && reboundOk;
    row.followers = followers;
    row.leadership = leadershipOk;
    if (!leadershipOk) {
      out.removed.push(Object.assign({}, row, {
        why: '无带动性：封板后同主线跟风不足或分歧无回流，属于孤板，排除'
      }));
      return;
    }

    // 认可度：分歧后仍有承接（板块次日保持涨停梯队）+ 资金活跃（成交额/容量）
    const repairedAfterDiv = !divIdxHere.length || (function () {
      const d = days[divIdxHere[0]]; // days 今天在前，divIdx 是「昨日/前日」索引
      return !!d && d.filter(y => (main.stocks || []).some(s => codeOf(s) === codeOf(y))).length >= 5;
    })();
    const capitalOk = row.amount >= o.minCapital && fnum(x.ltsz) >= 2e9;
    const recognized = repairedAfterDiv && capitalOk && fnum(main.first) >= 3 && fnum(main.countStreak) >= 2;
    row.recognized = recognized;
    if (!recognized) {
      out.removed.push(Object.assign({}, row, {
        why: '认可度不足：分歧无承接/资金活跃度不足/补涨梯队不延续，排除'
      }));
      return;
    }

    // 地位评分：带动性最重，其次连板身位；最早涨停只给极小额同身位权重。
    row.statusScore = row.boards * 100000
      + followers * 4000
      + 30000
      + (isEarly(x) ? 1000 : 0)
      + Math.min(row.amount / 1e8, 50) * 20
      + (row.zbc === 0 ? 500 : 0);
    stillValid.push({ x, row });
  });
  qualified.length = 0;
  stillValid.forEach(v => qualified.push(v));
  qualified.sort((a, b) => b.row.statusScore - a.row.statusScore || a.row.fbt - b.row.fbt);
  const leader = qualified[0];
  if (!leader) return out;
  qualified.slice(1).forEach(({ row }) => {
    out.removed.push(Object.assign({}, row, { why: '同主线地位低于总龙头，只做最强，剔除' }));
  });

  const x = leader.x, row = leader.row, code = row.code;
  const prev = rowOf(code, days[1]);
  const divIdx = [];
  days.slice(1).forEach((d, i) => {
    if (d.some(y => codeOf(y) === code && hasDiv(y))) divIdx.push(i + 1);
  });
  row.priorDivCount = divIdx.length;
  row.prevLuanBan = !!(prev && isLuanBan(prev));
  row.gap = o.gapMap ? fnum(o.gapMap[code]) : 0;
  row.gapConfirmed = !!(o.gapMap && row.gap >= o.minGap);

  const todayDiv = hasDiv(x);

  if (todayDiv) {
    if (divIdx.length === 0) {
      out.pool1.push(Object.assign({}, row, {
        type: 'first_div', title: '首次分歧转一致',
        why: '本轮连板第一次开板放量后强势回封；带动性 ' + row.followers + ' 只小弟跟随封板，认可度校验通过',
        entry: '今日回封瞬间打板；收盘后入池等明日弱转强'
      }));
    } else {
      out.removed.push(Object.assign({}, row, {
        why: '今日再次分歧，非本轮首次转一致，剔除'
      }));
    }
    out.leaders = out.pool1.concat(out.pool2);
    return out;
  }

  // 今日无分歧：只有"昨日烂板/首次分歧 + 今日超预期高开快速上板"才进池②
  if (!row.prevLuanBan) {
    out.removed.push(Object.assign({}, row, { why: '今日一致锁筹但未出现模式内买点，等首次分歧或烂板次日加速' }));
  } else if (divIdx.length > 1 || divIdx.some(i => i > 1)) {
    out.removed.push(Object.assign({}, row, { why: '此前已多次分歧，非首次弱转强，剔除' }));
  } else if (!isEarly(x)) {
    out.removed.push(Object.assign({}, row, { why: '烂板次日未在 10:00 前快速上板，不算超预期加速' }));
  } else if (prev && fnum(x.hs) >= fnum(prev.hs)) {
    out.removed.push(Object.assign({}, row, { why: '烂板次日未缩量一致，承接不足，不算加速买点' }));
  } else if (o.gapMap && !row.gapConfirmed) {
    out.removed.push(Object.assign({}, row, {
      why: '昨日烂板后今日未超预期高开（<' + (o.minGap * 100).toFixed(0) + '%），不是弱转强'
    }));
  } else {
    out.pool2.push(Object.assign({}, row, {
      type: 'accel', title: '强度确认加速',
      why: '昨日烂板/首次分歧后，今日' + (o.gapMap ? '高开 ' + (row.gap * 100).toFixed(1) + '% ' : '')
        + '且 10:00 前快速上板，强度确认；带动性 ' + row.followers + ' 只小弟跟随封板，认可度校验通过',
      entry: '早盘快速上板/回封瞬间打板；低开、磨到午后、炸板不回封 → 不要买'
    }));
  }

  out.leaders = out.pool1.concat(out.pool2);
  return out;
}

/* 统一入口：给多日涨停池（今日在前），输出两类池。
   多主线模式：每条达标主线各选自己的总龙头；同票重复只留更强主线先入的。 */
function buildDragonPool(daily, opts) {
  const o = opts || {};
  let ml = pickMainline(daily, o);
  const zt = ((daily && daily[0]) || []).length;
  const mainsList = ml.ok ? (o.topN ? ml.list.slice(0, o.topN) : ml.list) : [];
  if (!mainsList.length) {
    return {
      ok: false, why: ml.why || '无达标主线', main: null, mains: [],
      pool1: [], pool2: [], leaders: [], removed: [],
      funnel: { zt, main: 0, leader: 0 }
    };
  }
  const mainObj = ml.main && mainsList.some(m => m.name === ml.main.name) ? ml.main : mainsList[0];
  const max = o.max || MAX_CAND;
  const p1 = [], p2 = [], allRemoved = [], mains = [];
  const seen = {};

  mainsList.forEach(m => {
    const dg = pickDragons(m, daily, o);
    mains.push({
      name: m.name, top: m.top, second: m.second, mid: m.mid, first: m.first,
      zhongjun: m.hasZhongjun, zhongjunStock: m.zhongjunStock,
      counts: m.counts, ratios: m.ratios,
      countStreak: m.countStreak, amountUp: m.amountUp, amountSource: m.amountSource,
      amountTrend: m.amountTrend, catalyst: m.catalyst,
      resilient: m.resistant, score: m.score, stocks: m.stocks.length
    });
    [['pool1', p1], ['pool2', p2]].forEach(([key, arr]) => {
      dg[key].forEach(x => {
        const row = Object.assign({}, x, { main: m.name, mainScore: m.score });
        if (seen[x.code]) return; // 已在更强主线入池，不重复展示
        seen[x.code] = 1; arr.push(row);
      });
    });
    dg.removed.forEach(x => {
      if (!allRemoved.some(r => r.code === x.code)) allRemoved.push(Object.assign({}, x, { main: m.name }));
    });
  });

  // 跨主线排序：先看身位与带动性，最早涨停只做同分兜底
  const cmp = (a, b) => (b.boards - a.boards) || (b.followers - a.followers)
    || (b.mainScore - a.mainScore) || (a.fbt - b.fbt);
  p1.sort(cmp); p2.sort(cmp);
  const pool1 = p1.slice(0, max), pool2 = p2.slice(0, max);
  const mainTotal = mainsList.reduce((n, m) => n + m.stocks.length, 0);
  return {
    ok: true,
    why: '',
    main: {
      name: mainObj.name, top: mainObj.top, second: mainObj.second,
      first: mainObj.first, zhongjun: mainObj.hasZhongjun,
      zhongjunStock: mainObj.zhongjunStock, counts: mainObj.counts,
      countStreak: mainObj.countStreak, amountUp: mainObj.amountUp,
      amountSource: mainObj.amountSource, catalyst: mainObj.catalyst,
      resilient: mainObj.resistant, score: mainObj.score
    },
    mains,
    pool1, pool2,
    leaders: pool1.concat(pool2), // 兼容旧字段：前端实时行情订阅用
    removed: allRemoved,
    funnel: { zt, main: mainTotal, leader: pool1.length + pool2.length }
  };
}

module.exports = {
  buildDragonPool, pickMainline, pickDragons,
  sealTime, finalSealTime, isMorning, isEarly, hasDiv, isLuanBan,
  AM_CUT, AM_LATE, MIN_GAP, MAX_CAND
};
