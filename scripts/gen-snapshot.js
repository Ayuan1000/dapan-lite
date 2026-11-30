'use strict';
/* GitHub Actions 定时任务：用与服务端完全相同的 lib/core.js 生成静态快照，
   写入 public/data/snapshot.json。GitHub Pages 无服务端函数，前端优先读这个文件。
   用法：node scripts/gen-snapshot.js  [YYYYMMDD]
   不带参数时按 17:40 闸门选目标交易日（17:40 前取上一交易日）。 */
const fs = require('fs');
const path = require('path');
const { buildSnapshot, targetDate, bjParts, prevWd, ztPool, boardRank, boardMembers, jgetR } = require('../lib/core.js');
const { buildDragonPool } = require('../lib/dragon.js');

/* 全市场题材族映射（2026-11-27 重构）：
   不再写死「机器人」单一主线，也不硬编码板块代码（实测代码会失效/归错类）。
   改为【按板块名称关键词动态发现】：翻页取全部东财概念板块(~500)，
   用族关键词匹配板块名，归并成若干题材族，每族取全量成分股（boardMembers 已支持分页）。
   一只票可同时属于多个族。族关键词可用环境变量 A_TOPIC_DEFS 覆盖。 */
/* 【2026-11-27 用户口径收紧】主线只认这四个科技方向：芯片/算力光通信/PCB/机器人。
   军工、消费、泛AI、新能源车等一律不算主线——即便当日涨停多也不进池。
   再从中按【今日涨停数前三强】取主线（TOP_N=3）。 */
const TOP_N = +(process.env.A_TOP_N || 3);
const TOPIC_DEFS = {
  '芯片半导体': ['半导体', '芯片', '光刻', '存储', 'MCU'],
  '算力光通信': ['算力', 'CPO', '光模块', '光通信', '液冷', '智算'],
  'PCB': ['PCB'],
  '机器人': ['机器人', '人形', '减速器', '伺服', '执行器', '机器视觉']
};
const delay = ms => new Promise(r => setTimeout(r, ms));
/* K线主机固定轮转：core.kline 有主机记忆，东财限流时会连续命中坏主机；
   板块量能与个股高开只用最近 10 根日线，这里直接逐主机取，稳定性更高。 */
const KLINE_HOSTS = ['44.push2his.eastmoney.com', 'push2his.eastmoney.com',
  '33.push2his.eastmoney.com', '23.push2his.eastmoney.com'];
const KLINE_UT = 'fa5fd1943c7b386f172d6893dbfba10b';
async function fetchKline(secid, lmt) {
  const path = `/api/qt/stock/kline/get?secid=${secid}&klt=101&fqt=1&end=20500101&lmt=${lmt || 10}`
    + '&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&ut=' + KLINE_UT;
  for (let round = 0; round < 3; round++) {
    for (const host of KLINE_HOSTS) {
      try {
        const d = await jgetR('https://' + host + path, 12000, 1);
        const kl = (d && d.data && d.data.klines) || [];
        if (kl.length) return kl.map(s => s.split(','));
      } catch (e) { /* 换下一台 */ }
    }
    if (round < 2) await delay(250 * (round + 1));
  }
  return [];
}
/* 东财 clist / 成分股接口会间歇性 fetch failed。单轮 jgetR 不够稳，
   这里对每个关键请求再包一层重试，避免"题材族全空"把有效结果误判成空池。 */
async function jgetRetry(url, tries) {
  for (let i = 0; i < (tries || 4); i++) {
    const d = await jgetR(url, 15000, 3).catch(() => null);
    if (d && d.data && Array.isArray(d.data.diff) && d.data.diff.length) return d;
    if (i < (tries || 4) - 1) await delay(300 * (i + 1));
  }
  return {};
}
async function membersRetry(bk, tries) {
  for (let i = 0; i < (tries || 3); i++) {
    const m = await boardMembers(bk).catch(() => []);
    if (m && m.length) return m;
    if (i < (tries || 3) - 1) await delay(250 * (i + 1));
  }
  return [];
}
/* 东财历史涨停池会对同一日期抖动（同一票有时消失、有时炸板数变 0）。
   对已抓取过的日期做缓存，并按"更保守的分歧记录"合并，防止已分歧票被误放行。 */
function divScore(x) {
  const late = fnum(x.lbt) > 113000 && fnum(x.lbt) < 240000 ? 100 : 0;
  const highHs = fnum(x.hs) >= 15 ? 50 : 0;
  return fnum(x.zbc) * 10 + highHs + late;
}
async function ztPoolMerged(date) {
  let live = [];
  try { live = await ztPool(date); } catch (e) { live = []; }
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(ZT_CACHE, 'utf8')) || {}; } catch (e) { cache = {}; }
  const prior = cache[date] || [];
  // 本轮接口整段失败时保留上次抓到的完整池，不能用空数组覆盖历史。
  if (!live.length && prior.length) return prior;
  const byCode = {};
  prior.concat(live).forEach(x => {
    if (!x || !x.c) return;
    const prev = byCode[x.c];
    if (!prev || divScore(x) > divScore(prev)) byCode[x.c] = x;
  });
  cache[date] = Object.keys(byCode).map(k => byCode[k]);
  try { fs.writeFileSync(ZT_CACHE, JSON.stringify(cache)); } catch (e) { /* 忽略 */ }
  return cache[date];
}

const SCOPE_CACHE = path.resolve(__dirname, '..', '.build', 'scope-cache.json');
async function buildScopeGroups() {
  // 1) 翻页取全部概念板块名
  const bmap = {};
  for (let pn = 1; pn <= 8; pn++) {
    const d = await jgetRetry(`https://push2.eastmoney.com/api/qt/clist/get?pn=${pn}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f12&fs=m:90+t:3&fields=f12,f14`);
    const diff = (d.data && d.data.diff) || [];
    diff.forEach(b => { bmap[b.f12] = b.f14; });
    if (diff.length < 100) break;
  }
  // 2) 按族关键词归类板块代码
  const groups = {}, boards = {};
  const names = [];
  for (const [name, kws] of Object.entries(TOPIC_DEFS)) {
    const bks = Object.keys(bmap).filter(code => kws.some(k => String(bmap[code]).includes(k)));
    if (!bks.length) continue;
    const mem = await Promise.all(bks.map(b => membersRetry(b)));
    const set = {};
    bks.forEach((b, i) => (mem[i] || []).forEach(m => { set[m.f12] = true; }));
    if (Object.keys(set).length) {
      groups[name] = set;
      names.push(name + '(' + Object.keys(set).length + ')');
      boards[name] = bks.map((b, i) => ({ code: b, name: bmap[b], count: (mem[i] || []).length }));
    }
  }
  // 东财分批限流可能只拿到 1~2 个族：逐族与上次成功映射合并，而不是整段放弃。
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(SCOPE_CACHE, 'utf8')); } catch (e) { /* 无缓存 */ }
  if (cached && cached.groups) {
    Object.keys(cached.groups).forEach(k => {
      const set = groups[k] || {};
      Object.keys(cached.groups[k] || {}).forEach(code => { set[code] = true; });
      groups[k] = set;
      const bmap2 = {};
      (boards[k] || []).concat((cached.boards && cached.boards[k]) || [])
        .forEach(b => { if (b && b.code) bmap2[b.code] = b; });
      boards[k] = Object.keys(bmap2).map(code => bmap2[code]);
    });
  }
  const finalNames = Object.keys(groups).map(k => k + '(' + Object.keys(groups[k]).length + ')');
  if (!finalNames.length) return { groups, names: finalNames, boards };
  try { fs.writeFileSync(SCOPE_CACHE, JSON.stringify({ groups, names: finalNames, boards })); } catch (e) { /* 忽略 */ }
  return { groups, names: finalNames, boards };
}

/* 资金维度：全市场概念板块按成交额排序，用题材族内最大成分板块的名次做代理；
   同时聚合族内成交额与主力净流入，供主线六步判定使用。 */
async function buildBoardFundRank(boards, date) {
  const num = x => { const n = +x; return Number.isFinite(n) ? n : 0; };
  const all = [];
  for (let pn = 1; pn <= 8; pn++) {
    const d = await jgetRetry(`https://push2.eastmoney.com/api/qt/clist/get?pn=${pn}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f6&fs=m:90+t:3&fields=f12,f14,f3,f6,f62`);
    const diff = (d.data && d.data.diff) || [];
    all.push(...diff);
    if (diff.length < 100) break;
  }
  const ranked = all.slice().sort((a, b) => num(b.f6) - num(a.f6));
  const rank = {}, meta = {};
  Object.entries(boards || {}).forEach(([name, list]) => {
    const codes = new Set((list || []).map(b => b.code));
    const bs = all.filter(b => codes.has(b.f12));
    const amount = bs.reduce((a, b) => a + num(b.f6), 0);
    const inflow = bs.reduce((a, b) => a + num(b.f62), 0);
    const topAmt = bs.reduce((m, b) => Math.max(m, num(b.f6)), 0);
    const pos = all.length ? 1 + ranked.filter(b => num(b.f6) > topAmt).length : 0;
    rank[name] = { rank: pos, amount, inflow, boards: bs.length, total: all.length };
    meta[name] = pos + '/' + all.length + '板块';
  });
  if (!all.length) {
    try {
      const cached = JSON.parse(fs.readFileSync(FUND_CACHE, 'utf8'));
      if (cached && cached.date === date && cached.rank && Object.keys(cached.rank).length) {
        return Object.assign({}, cached, { cached: true });
      }
    } catch (e) { /* 无资金缓存 */ }
  } else {
    try { fs.writeFileSync(FUND_CACHE, JSON.stringify({ date, rank, meta })); } catch (e) { /* 忽略 */ }
  }
  return { rank, meta };
}

const AMOUNT_CACHE = path.resolve(__dirname, '..', '.build', 'amount-cache.json');
const FUND_CACHE = path.resolve(__dirname, '..', '.build', 'fund-cache.json');
const ZT_CACHE = path.resolve(__dirname, '..', '.build', 'zt-cache.json');
const fnum = x => { const n = +x; return Number.isFinite(n) ? n : 0; };
const kdate = d => {
  const s = String(d || '');
  return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) : s;
};

/* 主线第③条：概念板块成交额持续放大。对每个题材族取成分最多的前 8 个概念板块，
   用板块日 K 的 f57（成交额）按日期对齐累加，要求今日 > 昨日*1.05 且昨日 >= 前日*0.8。 */
async function buildBoardAmountTrend(boards, date, currentRank) {
  const target = kdate(date), trend = {}, meta = {};
  const pairs = Object.entries(boards || {});
  /* 缓存必须带 source 且日期可对齐：
     - 同日重跑：直接复用本日已确认的三日趋势，避免把"今日"写成"昨日"；
     - 跨日重跑：只用上一交易日缓存的 [昨日, 前日]，再拼当日板块榜成交额。
     旧版无 source 的历史缓存一律忽略。 */
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(AMOUNT_CACHE, 'utf8')); } catch (e) { /* 无缓存 */ }
  const usable = c => c && c.trend && (c.source === 'kline' || c.source === 'mixed');
  const sameDay = usable(cached) && cached.date === date ? cached : null;
  const prevDay = usable(cached) && cached.date === prevWd(date, 1) ? cached : null;
  let freshCount = 0;
  await Promise.all(pairs.map(async ([name, list]) => {
    const picks = (list || []).slice().sort((a, b) => b.count - a.count).slice(0, 8);
    const rows = await Promise.all(picks.map(async b => {
      try {
        const kl = await fetchKline('90.' + b.code);
        const idx = kl.findIndex(r => r[0] === target);
        if (idx < 2) return null;
        return [0, 1, 2].map(i => fnum(kl[idx - i][6]));
      } catch (e) { return null; }
    }));
    const ok = rows.filter(Boolean);
    if (ok.length) {
      trend[name] = [0, 1, 2].map(i => ok.reduce((a, r) => a + r[i], 0));
      meta[name] = ok.length + '/' + picks.length + '板块';
      freshCount++;
      return;
    }
    if (sameDay && sameDay.trend[name]) {
      trend[name] = sameDay.trend[name];
      meta[name] = (sameDay.meta && sameDay.meta[name]) || '当日缓存';
      return;
    }
    const todayAmt = currentRank && currentRank[name] && currentRank[name].amount;
    if (todayAmt && prevDay && prevDay.trend[name]) {
      trend[name] = [todayAmt, fnum(prevDay.trend[name][0]), fnum(prevDay.trend[name][1])];
      meta[name] = '当日板块榜 + 上一交易日缓存';
      return;
    }
    meta[name] = '0/' + picks.length + '板块(量能缺失，改用涨停额代理)';
  }));
  // 只有本轮真实拿到板块 K 线才刷新缓存，避免回退值污染下一交易日。
  if (freshCount) {
    try {
      fs.writeFileSync(AMOUNT_CACHE, JSON.stringify({ date, source: 'kline', trend, meta }));
    } catch (e) { /* 忽略 */ }
  }
  return { trend, meta };
}

/* 池②买点：昨日烂板后，今日必须超预期高开。
   用个股日 K 精确取 target 开盘价 / 前一交易日收盘价。 */
async function buildGapMap(pool, date) {
  const map = {}, target = kdate(date);
  if (!pool || !pool.length) return map;
  await Promise.all(pool.map(async x => {
    try {
      const secid = (/^6/.test(String(x.code)) ? '1.' : '0.') + x.code;
      const kl = await fetchKline(secid);
      const idx = kl.findIndex(r => r[0] === target);
      if (idx < 1) return;
      const open = fnum(kl[idx][1]), prevClose = fnum(kl[idx - 1][2]);
      if (open > 0 && prevClose > 0) map[x.code] = open / prevClose - 1;
    } catch (e) { /* 取不到 K 线的票不进池② */ }
  }));
  return map;
}

const uniqCodes = snap => Object.keys(
  [...(snap.cand || []), ...(snap.watch || [])]
    .reduce((m, x) => (x && x.code ? (m[x.code] = 1) : 0, m), {})
).length;

/* 可选风控增强：配置 TUSHARE_TOKEN 后补三项免费源拿不到的剔除项——
   业绩预告负面（亏/减/预警）、近年曾用名含 ST、最近两期连续亏损 proxy。
   未配置时保持现有结果，并在快照 warnings 里标注不完整。 */
const tsCode = c => String(c) + (/^6/.test(String(c)) ? '.SH' : '.SZ');
async function tushare(api, params, fields) {
  const r = await fetch('https://api.tushare.pro', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_name: api, token: process.env.TUSHARE_TOKEN, params, fields })
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error(api + ' code=' + j.code + ' ' + j.msg);
  const f = (j.data && j.data.fields) || [];
  return ((j.data && j.data.items) || []).map(row => {
    const o = {}; f.forEach((k, i) => { o[k] = row[i]; }); return o;
  });
}
async function applyTushareRisk(snap) {
  const all = [...(snap.cand || []), ...(snap.watch || [])];
  const ts = [...new Set(all.map(x => x.code))].map(tsCode).join(',');
  if (!ts) return;
  const [fc, nc, fi] = await Promise.all([
    tushare('forecast', { ts_code: ts }, 'ts_code,end_date,type').catch(() => []),
    tushare('namechange', { ts_code: ts }, 'ts_code,name').catch(() => []),
    tushare('fina_indicator', { ts_code: ts }, 'ts_code,end_date,netprofit').catch(() => [])
  ]);
  // 只认本次入池标的的数据；Tushare 有时忽略 ts_code 返回全局前 100 条
  const wanted = new Set(ts.split(','));
  const f2 = fc.filter(r => wanted.has(r.ts_code));
  const n2 = nc.filter(r => wanted.has(r.ts_code));
  const i2 = fi.filter(r => wanted.has(r.ts_code));
  // 三项全空说明 token 无效/无权限，不能当成「风控已通过」
  if (!f2.length && !n2.length && !i2.length) throw new Error('Tushare 三项接口均无本池标的数据，风控未生效');
  const partial = [];
  if (!f2.length) partial.push('forecast');
  if (!n2.length) partial.push('namechange');
  if (!i2.length) partial.push('fina');
  const bad = {};
  f2.forEach(r => { if (/亏|减|预警/.test(String(r.type || ''))) bad[r.ts_code] = '业绩预告负面'; });
  n2.forEach(r => { if (/ST/.test(String(r.name || '').toUpperCase())) bad[r.ts_code] = '曾用名含 ST'; });
  const byCode = {};
  i2.forEach(r => { (byCode[r.ts_code] || (byCode[r.ts_code] = [])).push(r); });
  Object.keys(byCode).forEach(k => {
    const arr = byCode[k].sort((a, b) => String(b.end_date).localeCompare(String(a.end_date))).slice(0, 2);
    if (arr.length === 2 && arr.every(r => +(r.netprofit || 0) < 0)) bad[k] = '最近两期连续亏损';
  });
  const keep = x => !bad[tsCode(x.code)];
  snap.cand = (snap.cand || []).filter(keep);
  snap.watch = (snap.watch || []).filter(keep);
  snap.tushareRisk = bad;
  snap.tushareRows = { forecast: f2.length, namechange: n2.length, fina: i2.length };
  snap.warnings = (snap.warnings || []).filter(w => w !== 'tushare_risk_not_loaded');
  if (partial.length) snap.warnings.push('tushare_risk_partial_' + partial.join('+'));
}

/* 数据中心出口（Actions runner 在海外）抓东财板块榜会偶发全线失败，
   表现为 warnings 里出现 concept_rank_empty，此时题材退化为行业聚合，容易漏票。
   策略：最多跑 2 轮，取「去重标的数最多、告警最少」的那一份。 */
(async () => {
  const now = new Date();
  const date = process.argv[2] || targetDate(now);
  console.log('目标交易日:', date, '| 北京时间:', JSON.stringify(bjParts(now)));

  const rounds = [];
  for (let i = 0; i < 2; i++) {
    const t = Date.now();
    let snap;
    try {
      snap = await buildSnapshot(date, now, 26000);
    } catch (e) {
      console.log('第 ' + (i + 1) + ' 轮失败:', e && e.message);
      continue;
    }
    const ms = Date.now() - t;
    const w = snap.warnings || [];
    rounds.push({ snap, ms, uniq: uniqCodes(snap), warn: w.length });
    console.log('第 ' + (i + 1) + ' 轮 buildMs', ms, '| 去重', uniqCodes(snap),
      '| ztTotal', snap.ztTotal, '| warnings', JSON.stringify(w),
      '| klineSrc', JSON.stringify(snap.klineSrc || {}));
    // 一轮就干净（板块榜没挂、且有标的）→ 不必再跑，省一半时间
    const thin = w.indexOf('concept_rank_empty') > -1 || uniqCodes(snap) === 0;
    if (!thin) break;
    if (i === 0) console.log('上游偏薄（' + (w.join(',') || '无标的') + '），再跑一轮…');
  }

  if (!rounds.length) { console.error('FAIL: 两轮都没能生成快照'); process.exit(1); }

  // 先比标的数，再比告警数
  rounds.sort((a, b) => b.uniq - a.uniq || a.warn - b.warn);
  const best = rounds[0].snap;
  if (rounds.length > 1) console.log('两轮取优：去重 ' + rounds[0].uniq + ' 只、告警 ' + rounds[0].warn + ' 条');

  if (process.env.TUSHARE_TOKEN) {
    try {
      await applyTushareRisk(best);
      console.log('Tushare 风控已应用', JSON.stringify(best.tushareRows || {}),
        '剔除', Object.keys(best.tushareRisk || {}).length, '只');
    } catch (e) {
      console.log('Tushare 风控不可用（保留原结果）:', e && e.message);
      best.warnings = (best.warnings || []).concat('tushare_risk_not_loaded');
    }
  }

  /* 龙空龙选股：额外抓最近 3 个交易日涨停池，按「出身→地位→买点」三要素选总龙头。
     这是预选池唯一权威结果；旧的 cand/watch 仅保留为数据兜底，不再参与展示。 */
  try {
    // 连板最多 6 天：回溯 5 个前序交易日，才能完整判断本轮是否已有首次分歧。
    const dates = [0, 1, 2, 3, 4, 5].map(b => prevWd(date, b));
    const pools = await Promise.all(dates.map(d => ztPoolMerged(d)));
    const scope = await buildScopeGroups();
    // 把题材归属打到每只涨停票上（第一族）；同时保留行业名做兜底
    pools.forEach(pool => pool.forEach(x => {
      let theme = '';
      Object.keys(scope.groups).forEach(g => { if (!theme && scope.groups[g][x.c]) theme = g; });
      x.theme = theme;
      x.hybk = x.hybk || '其他';
    }));
    const fund = await buildBoardFundRank(scope.boards, date);
    const amount = await buildBoardAmountTrend(scope.boards, date, fund.rank);
    const baseOpts = { scopeGroups: scope.groups, topN: TOP_N,
      amountTrend: amount.trend, fundRank: fund.rank };
    best.dragon = buildDragonPool(pools, baseOpts);
    best.dragon.boardAmount = amount.meta;
    best.dragon.fundRank = fund.meta;
    best.dragon.topicGroups = scope.names;
    const cls = best.dragon.classification || (best.dragon.ok ? 'main' : 'chaos');
    console.log('龙空龙：', JSON.stringify(best.dragon.funnel),
      '分类', cls,
      '主线Top' + TOP_N, (best.dragon.mains || []).filter(m => m.status === 'main').map(m => m.name + '(' + m.stocks + ')').join('/') || '无',
      '题材族', scope.names.join(' ') || '无',
      '量能', JSON.stringify(amount.meta),
      '资金排名', JSON.stringify(fund.meta),
      '买点', best.dragon.leaders.map(x => x.name + '/' + x.type + '@' + x.main).join(',') || '无');
  } catch (e) {
    console.log('龙空龙选股失败:', e && e.message);
    best.dragon = { ok: false, why: '数据不足', main: null, leaders: [], removed: [], funnel: { zt: 0, main: 0, leader: 0 } };
  }

  const all = [...(best.cand || []), ...(best.watch || [])];
  console.log('ztTotal', best.ztTotal, '| hasMain', best.hasMain, '| cand', (best.cand || []).length,
    '| watch', (best.watch || []).length, '| 去重', uniqCodes(best),
    '| alert覆盖', all.filter(x => x && x.alert).length + '/' + all.length,
    '| stage覆盖', all.filter(x => x && x.stage).length + '/' + all.length);

  /* 数据质量守门：先判再写，任何一轮上游异常都不能覆盖上一份好快照。
     旧逻辑(cand/watch)与龙空龙(dragon)是两套独立口径——普涨日旧口径可能判无主线、
     cand/watch 为空，但 dragon 仍能正常选出主线与买点。只要任一路径产出有效结果，
     就说明上游数据到手，不能误判为异常拒绝发布（否则线上一直卡在昨日快照）。 */
  const oldOk = all.length > 0 && all.filter(x => x && x.alert).length > 0;
  const dragonOk = !!(best.dragon && best.dragon.ok && best.dragon.funnel && best.dragon.funnel.zt > 0);
  if (!oldOk && !dragonOk) {
    console.error('FAIL: 旧池与龙空龙均无有效结果，判定为上游异常；保留现有 snapshot.json，不写盘');
    process.exit(1);
  }
  if (!oldOk) console.log('守门提示: 旧口径无候选，但龙空龙结果有效，允许发布');

  const dir = path.resolve(__dirname, '..', 'public', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'snapshot.json');
  fs.writeFileSync(out, JSON.stringify(best));
  console.log('写入', out, fs.statSync(out).size, 'bytes');
})().catch(e => { console.error('FAIL', e && e.message); process.exit(1); });
