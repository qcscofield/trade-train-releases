/* ============================================================
 * K线训练 · 手机竖屏版
 * 规则与桌面版一致：10万本金、20个交易日、T+1、整手、佣金万1+印花税万0.5
 * 取数：腾讯 newfqkline 走 JSONP（跨域 script 不受 CORS/WAF 限制）
 * ============================================================ */
'use strict';

const APP_VERSION = '1.2.4';
const INIT_CASH = 100000;
const CONTEXT_BARS = 34;       // 开局展示的历史K线根数（手机屏窄，根数少一点，K线才够粗）
const TRADE_DAYS = 20;
const LOT = 100;
const PRICE_DIGITS = 3;
const COMM_RATE = 1 / 10000;      // 佣金 万1，双边，免5
const STAMP_RATE = 0.5 / 10000;   // 印花税 万0.5，仅卖出

const VER_JS = 'https://cdn.jsdelivr.net/gh/qcscofield/trade-train-releases@main/version.js';
const $ = (id) => document.getElementById(id);

/* ---------------- 图表显隐（均线 / 成交量均线），记忆到 localStorage ----------------
 * 默认两条都不显示；用户点过之后按上次的选择恢复。三端各用自己域名下的 localStorage。 */
const LS_MA = 'kt_show_ma';
const LS_VMA = 'kt_show_vma';
function readFlag(k) { try { return localStorage.getItem(k) === '1'; } catch (e) { return false; } }
function writeFlag(k, v) { try { localStorage.setItem(k, v ? '1' : '0'); } catch (e) { } }
let showMA = readFlag(LS_MA);
let showVMA = readFlag(LS_VMA);

function syncChartTools() {
  const a = $('maBtn'), b = $('vmaBtn');
  if (a) { a.classList.toggle('on', showMA); a.setAttribute('aria-pressed', String(showMA)); }
  if (b) { b.classList.toggle('on', showVMA); b.setAttribute('aria-pressed', String(showVMA)); }
}

/* ---------------- 缩放记忆：记住"一屏显示多少根K线" ----------------
 * 用户缩放后写入 localStorage，买卖、下一日、重开、重启都沿用同一个可见根数，
 * 图表不会因为数据刷新被自动放大或缩小。 */
const LS_ZOOM = 'kt_zoom_bars';
function readNum(k) { try { const v = +localStorage.getItem(k); return isFinite(v) && v > 0 ? v : 0; } catch (e) { return 0; } }
function writeNum(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) { } }
let zoomBars = readNum(LS_ZOOM);   // 0 表示"显示全部"

/** 由可见根数换算 dataZoom 的 start/end（窗口贴右，新K线从右边进） */
function zoomRange(total) {
  if (!zoomBars || zoomBars >= total) return { start: 0, end: 100 };
  const pct = zoomBars / total * 100;
  return { start: +(100 - pct).toFixed(3), end: 100 };
}

/** 涨跌停幅度：ST 5%，科创/创业 20%，北交所 30%，其余 10% */
function limitPct() {
  const name = (state && state.name) || '';
  const code = (state && state.code) || '';
  if (/ST/i.test(name)) return 0.05;
  if (/^(sh688|sz30)/.test(code)) return 0.20;
  if (/^(bj|sz8|sz4|sh8)/.test(code)) return 0.30;
  return 0.10;
}

/** 1 = 涨停，-1 = 跌停，0 = 正常（按收盘相对前收的涨跌幅判断，容忍四舍五入误差） */
function limitState(rows, i, lim) {
  if (!lim || i <= 0) return 0;
  const prev = rows[i - 1].c;
  if (!prev) return 0;
  const p = rows[i].c / prev - 1;
  if (p >= lim - 0.0025) return 1;
  if (p <= -lim + 0.0025) return -1;
  return 0;
}

/* ---------------- 工具 ---------------- */
const fmt = (n, d = 2) => (isFinite(n) ? n : 0).toLocaleString('zh-CN', {
  minimumFractionDigits: d, maximumFractionDigits: d
});
const fmtSigned = (n, d = 2) => (n >= 0 ? '+' : '') + fmt(n, d);
const pctText = (n) => (n >= 0 ? '+' : '') + (n * 100).toFixed(2) + '%';
const clsByPnl = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, '0');

function toDateStr(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}
function daysBetween(a, b) {
  const d1 = new Date(a + 'T00:00:00'), d2 = new Date(b + 'T00:00:00');
  return Math.round((d2 - d1) / 86400000);
}
function randEndDate() {
  const today = new Date();
  const newest = new Date(today.getTime() - 45 * 86400000);
  const oldest = new Date('2020-01-01T00:00:00');
  const span = newest - oldest;
  return toDateStr(new Date(oldest.getTime() + Math.random() * span));
}
function prettyCode(code) {
  if (!code) return '';
  return code.slice(2) + '.' + code.slice(0, 2).toUpperCase();
}
function weekKey(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day + 3);
  const first = new Date(d.getFullYear(), 0, 4);
  const week = 1 + Math.round(((d - first) / 86400000 - 3 + ((first.getDay() + 6) % 7)) / 7);
  return d.getFullYear() + '-W' + pad2(week);
}

/* ---------------- JSONP 取数 ---------------- */
let jsonpSeq = 0;
function jsonp(url, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const name = '__ktCb' + (++jsonpSeq);
    const s = document.createElement('script');
    let done = false;
    const cleanup = () => {
      try { delete window[name]; } catch (e) { window[name] = undefined; }
      if (s.parentNode) s.parentNode.removeChild(s);
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true; cleanup(); reject(new Error('请求超时'));
    }, timeout);

    window[name] = (data) => {
      if (done) return;
      done = true; clearTimeout(timer); cleanup(); resolve(data);
    };
    s.onerror = () => {
      if (done) return;
      done = true; clearTimeout(timer); cleanup(); reject(new Error('网络请求失败'));
    };
    s.async = true;
    s.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + '_callback=' + name;
    document.head.appendChild(s);
  });
}

const API = [
  'https://web.ifzq.gtimg.cn/appstock/app/newfqkline/get?param=',
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=',
  'https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param='
];

async function fetchKline(code, start, end) {
  let lastErr = '请求失败';
  for (const host of API) {
    const suffix = host.indexOf('kline/kline') >= 0 ? '' : ',qfq';
    const url = host + `${code},day,${start},${end},320${suffix}`;
    let j;
    try {
      j = await jsonp(url);
    } catch (e) {
      lastErr = e.message || '网络异常';
      continue;
    }
    if (!j || j.code !== 0 || !j.data || !j.data[code]) {
      lastErr = (j && (j.msg || j.error)) || '接口返回异常';
      continue;
    }
    const d = j.data[code];
    const arr = d.qfqday || d.day;
    if (!Array.isArray(arr) || !arr.length) { lastErr = 'K线数据为空'; continue; }
    let name = null;
    try { name = d.qt && d.qt[code] && d.qt[code][1]; } catch (e) { }
    const bars = arr.map(a => ({
      date: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4], v: +a[5]
    })).filter(b => b.date && isFinite(b.c) && b.c > 0 && isFinite(b.o) && b.o > 0);
    if (bars.length < CONTEXT_BARS + TRADE_DAYS) { lastErr = '历史K线不足'; continue; }
    return { name: name || code, bars };
  }
  throw new Error(lastErr);
}

async function pickStock() {
  const pool = window.STOCK_POOL || [];
  let lastErr = '股票池为空';
  // 总预算：接口被限流时不要一直转圈，超时就报错让用户重试
  const deadline = Date.now() + 20000;
  for (let i = 0; i < 14; i++) {
    if (Date.now() > deadline) { lastErr = '行情接口响应慢，请稍后重试'; break; }
    try {
      const pick = pool[Math.floor(Math.random() * pool.length)];
      const end = randEndDate();
      const start = addDays(end, -430);
      const data = await fetchKline(pick.c, start, end);
      if (data.bars.length < CONTEXT_BARS + TRADE_DAYS) { lastErr = '历史K线不足'; continue; }
      const lastDate = data.bars[data.bars.length - 1].date;
      if (Math.abs(daysBetween(lastDate, end)) > 25) { lastErr = '区间内可能长期停牌'; continue; }
      data.bars = data.bars.slice(-(CONTEXT_BARS + TRADE_DAYS));
      data.code = pick.c;
      if (!data.name || data.name === pick.c) data.name = pick.n;
      return data;
    } catch (e) {
      lastErr = e.message || '网络请求失败';
      await sleep(320);
    }
  }
  throw new Error(lastErr);
}

/* ---------------- 状态 ---------------- */
let state = null;
let chart = null;
let sessionSeq = 0;
let readyResolve = null;
let readyPromise = new Promise(r => { readyResolve = r; });
function resetReady() { readyPromise = new Promise(r => { readyResolve = r; }); }

function freshState(data) {
  return {
    code: data.code,
    name: data.name,
    bars: data.bars,
    reveal: CONTEXT_BARS + 1,
    day: 1,
    cash: INIT_CASH,
    shares: 0,
    cost: 0,
    frozen: 0,
    boughtToday: 0,
    realized: 0,
    fees: 0,
    trades: [],
    finished: false,
    period: 'day',
    side: 'buy',
    buyPct: 0.5,
    sellPct: 0.5,
    legBase: data.bars[CONTEXT_BARS].c
  };
}

/* ---------------- 费用 ---------------- */
function buyFee(amount) { return Math.round(amount * COMM_RATE * 100) / 100; }
function sellComm(amount) { return Math.round(amount * COMM_RATE * 100) / 100; }
function sellStamp(amount) { return Math.round(amount * STAMP_RATE * 100) / 100; }
function sellFee(amount) { return Math.round((sellComm(amount) + sellStamp(amount)) * 100) / 100; }

/* ---------------- 派生 ---------------- */
function visibleBars() { return state.bars.slice(0, state.reveal); }
function lastBar() { const b = visibleBars(); return b[b.length - 1]; }
function avgCost() { return state.shares > 0 ? state.cost / state.shares : 0; }
function availableShares() { return Math.max(0, state.shares - state.frozen); }
function totalAsset(price) { return state.cash + state.shares * price; }
function periodName() { return state.period === 'week' ? '周K' : state.period === 'month' ? '月K' : '日K'; }

function aggregate(bars, period) {
  if (period === 'day') {
    return {
      rows: bars.map(b => ({ ...b })),
      dateIndex: Object.fromEntries(bars.map((b, i) => [b.date, i]))
    };
  }
  const groups = new Map(), order = [];
  bars.forEach(b => {
    const key = period === 'week' ? weekKey(b.date) : b.date.slice(0, 7);
    let g = groups.get(key);
    if (!g) {
      g = { date: b.date, o: b.o, c: b.c, h: b.h, l: b.l, v: b.v, dates: [b.date] };
      groups.set(key, g); order.push(key);
    } else {
      g.c = b.c; g.h = Math.max(g.h, b.h); g.l = Math.min(g.l, b.l);
      g.v += b.v; g.date = b.date; g.dates.push(b.date);
    }
  });
  const rows = order.map(k => groups.get(k));
  const dateIndex = {};
  rows.forEach((r, i) => r.dates.forEach(d => { dateIndex[d] = i; }));
  return { rows, dateIndex };
}

function calcMA(rows, n) {
  return rows.map((_, i) => {
    if (i < n - 1) return null;
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += rows[j].c;
    return +(s / n).toFixed(3);
  });
}

/** 成交量 n 日均量 */
function calcMAV(rows, n) {
  return rows.map((_, i) => {
    if (i < n - 1) return null;
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += rows[j].v;
    return +(s / n).toFixed(0);
  });
}

/* ---------------- 图表 ---------------- */
function renderChart() {
  if (!chart || !state) return;
  const daily = visibleBars();
  const { rows, dateIndex } = aggregate(daily, state.period);
  const cats = rows.map(r => r.date);

  // 涨跌停自动变色：涨停黄、跌停蓝（只对日K判断，周/月是聚合数据没有涨跌停概念）
  const lim = state.period === 'day' ? limitPct() : 0;
  // 空心/实心：阳线空心红框、阴线实心绿块；涨跌停改色 —— 涨停空心黄框，跌停实心蓝
  const LIMIT_UP = { color: 'transparent', color0: '#f2c14e', borderColor: '#f2c14e', borderColor0: '#f2c14e' };
  const LIMIT_DOWN = { color: '#3b82f6', color0: '#3b82f6', borderColor: '#3b82f6', borderColor0: '#3b82f6' };
  const candle = rows.map((r, i) => {
    const st = limitState(rows, i, lim);
    const val = [r.o, r.c, r.l, r.h];
    if (st === 1) return { value: val, itemStyle: LIMIT_UP };
    if (st === -1) return { value: val, itemStyle: LIMIT_DOWN };
    return val;
  });
  const vol = rows.map(r => ({
    value: r.v,
    itemStyle: { color: r.c >= r.o ? 'rgba(242,54,69,.5)' : 'rgba(46,189,133,.5)' }
  }));

  const markerCount = {};
  const markers = state.trades.filter(t => !t.code || t.code === state.code).map(t => {
    const idx = dateIndex[t.date];
    if (idx == null) return null;
    const r = rows[idx];
    const k = markerCount[idx] = (markerCount[idx] || 0);
    const buy = t.side === 'buy';
    const y = (buy ? r.l * 0.985 : r.h * 1.015) * (1 + (buy ? -1 : 1) * 0.014 * k);
    return {
      value: [idx, y], symbol: 'circle', symbolSize: 0,
      label: {
        show: true, formatter: buy ? '买' : '卖', color: '#fff',
        fontSize: 9, fontWeight: 700,
        backgroundColor: buy ? '#f23645' : '#1fa46e',
        padding: [1, 4], borderRadius: 3
      }
    };
  }).filter(Boolean);

  const avg = avgCost();
  const markLine = state.shares > 0 ? {
    symbol: 'none', silent: true,
    // 关掉 markLine 的过渡动画：买卖/下一日后成本标签不会再从左往右滑一段
    animation: false, animationDuration: 0,
    data: [{
      yAxis: +avg.toFixed(3),
      lineStyle: { color: 'rgba(232,179,57,.32)', type: 'dashed', width: 1 },
      label: {
        formatter: '成本 ' + avg.toFixed(3), color: 'rgba(232,179,57,.72)',
        fontSize: 9, position: 'insideStartTop', distance: [2, 2]
      }
    }]
  } : undefined;

  const axisLabel = { color: '#78859a', fontSize: 9 };
  const splitLine = { lineStyle: { color: 'rgba(255,255,255,.045)' } };

  chart.setOption({
    animationDuration: 180,
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      confine: true,
      axisPointer: { type: 'cross', lineStyle: { color: 'rgba(255,255,255,.25)', width: 1 } },
      backgroundColor: 'rgba(18,25,39,.96)',
      borderColor: 'rgba(255,255,255,.14)',
      padding: [6, 8],
      textStyle: { color: '#e9eff8', fontSize: 10.5 },
      formatter: (params) => {
        if (!params || !params.length) return '';
        const idx = params[0].dataIndex;
        const r = rows[idx];
        if (!r) return '';
        const prev = idx > 0 ? rows[idx - 1].c : r.o;
        const chg = r.c - prev;
        const cc = chg > 0 ? '#f23645' : chg < 0 ? '#2ebd85' : '#9aa7ba';
        return `<div style="font-weight:700;margin-bottom:3px">${r.date}</div>
          <div style="display:grid;grid-template-columns:auto auto;gap:1px 12px">
            <span style="color:#8b98ad">开</span><b style="text-align:right">${r.o.toFixed(3)}</b>
            <span style="color:#8b98ad">收</span><b style="text-align:right;color:${cc}">${r.c.toFixed(3)}</b>
            <span style="color:#8b98ad">高</span><b style="text-align:right;color:#f23645">${r.h.toFixed(3)}</b>
            <span style="color:#8b98ad">低</span><b style="text-align:right;color:#2ebd85">${r.l.toFixed(3)}</b>
            <span style="color:#8b98ad">量</span><b style="text-align:right">${fmtVol(r.v)}</b>
          </div>`;
      }
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: [
      // 价格区用 top/bottom 撑满（不写死百分比高度，图表越高 K 线越长）
      { left: 18, right: 32, top: 26, bottom: '27%' },
      { left: 18, right: 32, top: '75%', bottom: '12%' }
    ],
    xAxis: [
      {
        type: 'category', data: cats, scale: true, boundaryGap: false,
        axisLine: { lineStyle: { color: 'rgba(255,255,255,.12)' } },
        axisTick: { show: false }, axisLabel: { show: false }, splitLine: { show: false }
      },
      {
        type: 'category', gridIndex: 1, data: cats, scale: true, boundaryGap: false,
        axisLine: { lineStyle: { color: 'rgba(255,255,255,.12)' } },
        axisTick: { show: false },
        axisLabel: { ...axisLabel, hideOverlap: true, showMinLabel: false, formatter: (v) => String(v).slice(5) },
        splitLine: { show: false }
      }
    ],
    yAxis: [
      // 价格轴按可见区间的极值再收 6% 留白，K 线才能像同花顺那样撑满高度
      {
        scale: true, position: 'right', splitLine, axisLine: { show: false }, axisTick: { show: false }, splitNumber: 4,
        axisLabel: { ...axisLabel, showMinLabel: false, showMaxLabel: false },
        min: (v) => +(v.min - (v.max - v.min) * 0.06).toFixed(3),
        max: (v) => +(v.max + (v.max - v.min) * 0.06).toFixed(3)
      },
      {
        scale: true, gridIndex: 1, position: 'right', splitNumber: 1, min: 0,
        axisLabel: { ...axisLabel, formatter: fmtVolAxis, margin: 3, fontSize: 8, showMinLabel: false },
        splitLine: { show: false }, axisLine: { show: false }, axisTick: { show: false }
      }
    ],
    dataZoom: [{ type: 'inside', xAxisIndex: [0, 1], ...zoomRange(rows.length) }],
    series: [
      {
        name: 'K线', type: 'candlestick', data: candle,
        barWidth: '62%', barMaxWidth: 14,
        itemStyle: {
          // 阳线空心（填充透明、只描红边），阴线实心（绿底 + 绿边），同花顺习惯
          color: 'transparent', color0: '#2ebd85',
          borderColor: '#f23645', borderColor0: '#2ebd85',
          // borderWidth 同时决定上下影线的粗细，不能设 0，否则影线整条消失
          borderWidth: 1.2
        },
        markLine
      },
      { name: 'MA5', type: 'line', data: showMA ? calcMA(rows, 5) : [], smooth: true, showSymbol: false, lineStyle: { width: 1, color: '#f0c04a' }, z: 3 },
      { name: 'MA10', type: 'line', data: showMA ? calcMA(rows, 10) : [], smooth: true, showSymbol: false, lineStyle: { width: 1, color: '#4c8dff' }, z: 3 },
      { name: 'MA20', type: 'line', data: showMA ? calcMA(rows, 20) : [], smooth: true, showSymbol: false, lineStyle: { width: 1, color: '#b07cff' }, z: 3 },
      { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vol, barWidth: '60%' },
      { name: '量MA5', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: showVMA ? calcMAV(rows, 5) : [], smooth: true, showSymbol: false, lineStyle: { width: 1, color: '#e8b339' }, z: 3 },
      { name: '交易标记', type: 'scatter', data: markers, z: 5, tooltip: { show: false }, silent: true }
    ]
  }, true);
}

function fmtVol(v) {
  if (v == null) return '';
  if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿手';
  if (v >= 1e4) return (v / 1e4).toFixed(1) + '万手';
  return v.toFixed(0) + '手';
}
function fmtVolAxis(v) {
  if (v == null) return '';
  if (v >= 1e8) return (v / 1e8).toFixed(1) + '亿';
  if (v >= 1e4) return Math.round(v / 1e4) + '万';
  return String(Math.round(v));
}

/* ---------------- 渲染：顶栏 ---------------- */
function renderQuote() {
  const b = lastBar();
  if (!b) return;
  const bars = visibleBars();
  const prev = bars.length > 1 ? bars[bars.length - 2].c : b.o;
  const chg = b.c - prev;
  const pct = chg / prev;

  $('stockName').textContent = state.name;
  $('stockCode').textContent = prettyCode(state.code);
  $('lastPrice').textContent = b.c.toFixed(2);
  const el = $('dayChange');
  el.textContent = `${fmtSigned(chg, 2)}  ${pctText(pct)}`;
  el.className = 'chg ' + clsByPnl(chg);
  $('currentDate').textContent = b.date + (state.period !== 'day' ? ' · ' + periodName() : '');
}

/* ---------------- 渲染：账户 ---------------- */
function renderAccount() {
  const b = lastBar();
  const price = b ? b.c : 0;
  const total = totalAsset(price);
  const pnl = total - INIT_CASH;
  const avg = avgCost();
  const floatPnl = state.shares > 0 ? (price - avg) * state.shares : 0;

  const ta = $('totalAsset');
  ta.textContent = fmt(total);
  ta.className = 'acct-value ' + clsByPnl(pnl);

  const tp = $('totalPnl');
  tp.textContent = `${fmtSigned(pnl)}（${pctText(pnl / INIT_CASH)}）`;
  tp.className = 'acct-pnl ' + clsByPnl(pnl);

  $('cashVal').textContent = fmt(state.cash);
  $('mvVal').textContent = fmt(state.shares * price);
  $('sharesVal').textContent = state.shares
    ? `${state.shares}股/${availableShares()}`
    : '0 股';
  $('costVal').textContent = avg > 0 ? avg.toFixed(3) : '--';

  const fp = $('floatPnl');
  if (state.shares > 0) {
    fp.textContent = fmtSigned(floatPnl);
    fp.className = clsByPnl(floatPnl);
  } else {
    fp.textContent = '--';
    fp.className = 'flat';
  }
  $('feesVal').textContent = fmt(state.fees);
}

/* ---------------- 渲染：进度 ---------------- */
function renderProgress() {
  $('dayNow').textContent = state.day;
  $('progressFill').style.width = (state.day / TRADE_DAYS * 100) + '%';

  const next = $('nextBtn');
  if (state.finished) {
    next.textContent = '已结算';
    next.disabled = true;
    next.classList.remove('final');
  } else if (state.day >= TRADE_DAYS) {
    next.textContent = '结算收益';
    next.disabled = false;
    next.classList.add('final');
  } else {
    next.textContent = '下一日';
    next.disabled = false;
    next.classList.remove('final');
  }

  // 结算后不再允许下单
  $('openBuyBtn').disabled = state.finished;
  $('openSellBtn').disabled = state.finished;

  const sw = $('switchBtn');
  let lock = '';
  if (state.finished) lock = '本局已结束';
  else if (state.shares > 0) lock = '持仓中不能换股，请先清仓';
  else if (state.day >= TRADE_DAYS) lock = '已是最后一日，请直接结算';
  sw.classList.toggle('locked', !!lock);
  sw.dataset.lock = lock;
}

/* ---------------- 下单计算 ---------------- */
function calcOrder() {
  const b = lastBar();
  if (!b) return { ok: false, qty: 0, amount: 0, fee: 0, price: 0, hint: '行情未就绪' };
  const price = b.c;
  if (state.finished) return { ok: false, qty: 0, amount: 0, fee: 0, price, hint: '本局已结算，可再来一局' };

  if (state.side === 'buy') {
    const total = totalAsset(price);
    const budget = Math.min(total * state.buyPct, state.cash);
    let qty = Math.floor(budget / (price * (1 + COMM_RATE)) / LOT) * LOT;
    while (qty >= LOT && qty * price + buyFee(qty * price) > state.cash + 1e-6) qty -= LOT;
    const amount = qty * price;
    const fee = buyFee(amount);
    let hint = '';
    if (state.cash < price * LOT + buyFee(price * LOT)) {
      hint = `可用 ${fmt(state.cash)} 元，不足 1 手（含佣金需 ${fmt(price * LOT + buyFee(price * LOT))} 元）`;
    } else if (qty < LOT) {
      hint = '按当前比例不足 1 手，请提高比例';
    }
    return { ok: qty >= LOT, qty, amount, fee, price, hint };
  }

  const avail = availableShares();
  let qty;
  if (state.sellPct >= 1) qty = avail;
  else qty = Math.min(Math.floor(state.shares * state.sellPct / LOT) * LOT, avail);
  qty = Math.floor(qty / LOT) * LOT;
  const amount = qty * price;
  const fee = sellFee(amount);

  let hint = '';
  if (state.shares <= 0) hint = '当前无持仓可卖';
  else if (avail <= 0 && state.frozen > 0) hint = `当日买入 ${state.frozen} 股，T+1 下一交易日才能卖`;
  else if (qty < LOT) hint = '所选比例不足 1 手，请提高比例或选全部';
  else if (state.frozen > 0) hint = `当日买入 ${state.frozen} 股冻结，本次最多可卖 ${avail} 股`;
  return { ok: qty >= LOT, qty, amount, fee, price, hint };
}

/* ---------------- 渲染：交易区 ---------------- */
function renderControls() {
  const card = $('tradeCard');
  card.dataset.side = state.side;

  // 弹层标题跟着买卖方向走，副标题带标的与最新价
  const title = $('orderTitle');
  if (title) {
    title.textContent = state.side === 'buy' ? '买入' : '卖出';
    title.style.color = state.side === 'buy' ? '#ff9aa5' : '#8ce8c4';
  }
  const sub = $('orderSub');
  if (sub) {
    const p = lastBar();
    sub.textContent = `${state.name} ${p ? p.c.toFixed(2) : ''}`;
  }

  const pct = state.side === 'buy' ? state.buyPct : state.sellPct;
  const slider = $('pctSlider');
  slider.value = Math.round(pct * 100);
  // 滑杆 min=10，填充要按 (value-min)/(max-min) 换算，否则滑块和蓝色轨道对不上
  const pos = (slider.value - slider.min) / (slider.max - slider.min) * 100;
  (slider.closest('.slider-row') || slider).style.setProperty('--fill', pos + '%');
  $('pctLabel').textContent = Math.round(pct * 100) + '%';

  document.querySelectorAll('#pctChips button').forEach(btn => {
    btn.classList.toggle('on', Math.abs(+btn.dataset.pct - pct) < 0.01);
    const p = +btn.dataset.pct;
    if (state.side === 'sell') {
      btn.textContent = p === 1 ? '全部' : Math.round(p * 100) + '%';
    } else {
      btn.textContent = p === 0.25 ? '1/4' : p === 0.5 ? '半仓' : p === 0.75 ? '3/4' : '全仓';
    }
  });

  const o = calcOrder();
  $('estQtyLabel').textContent = state.side === 'buy' ? '预计买入' : '预计卖出';
  $('estQty').textContent = o.qty >= LOT ? `${o.qty / LOT} 手` : '0 手';
  $('estAmount').textContent = o.amount > 0 ? fmt(o.amount) : '--';
  if (state.side === 'buy') {
    $('estFeeLabel').textContent = '佣金 万1';
    $('estFee').textContent = o.amount > 0 ? fmt(o.fee) : '--';
  } else {
    $('estFeeLabel').textContent = '佣金+印花税';
    $('estFee').textContent = o.amount > 0 ? fmt(o.fee) : '--';
  }

  const hint = $('tradeHint');
  hint.textContent = o.hint || (o.ok
    ? (state.side === 'buy' ? '按最新收盘价成交，成本含佣金' : '按最新收盘价成交，盈亏已扣费用')
    : '');
  hint.className = 'hint' + (!o.hint && o.ok ? ' ok' : '');

  const btn = $('confirmTradeBtn');
  btn.textContent = state.side === 'buy' ? '买 入' : '卖 出';
  btn.className = 'submit ' + state.side;
  btn.disabled = !o.ok;
}

/* ---------------- 渲染：交易记录 ---------------- */
function renderTrades() {
  const body = $('tradesBody');
  $('tradesCount').textContent = state.trades.length ? `共 ${state.trades.length} 笔` : '';
  if (!state.trades.length) {
    body.innerHTML = '<tr class="empty"><td colspan="9">暂无交易</td></tr>';
    return;
  }
  body.innerHTML = state.trades.map((t, i) => `
    <tr>
      <td class="muted">${i + 1}</td>
      <td>${t.day}</td>
      <td class="stock">${t.name || ''}<em>${prettyCode(t.code)}</em></td>
      <td class="${t.side === 'buy' ? 'side-buy' : 'side-sell'}">${t.side === 'buy' ? '买' : '卖'}</td>
      <td>${t.price.toFixed(2)}</td>
      <td>${t.qty / LOT}</td>
      <td>${fmt(t.amount, 0)}</td>
      <td class="muted">${fmt(t.fee)}</td>
      <td class="${t.pnl == null ? 'muted' : clsByPnl(t.pnl)}">${t.pnl == null ? '—' : fmtSigned(t.pnl)}</td>
    </tr>`).join('');
  const wrap = document.querySelector('.trades-wrap');
  if (wrap) wrap.scrollTop = wrap.scrollHeight;
}

function renderAll() {
  if (!state) return;
  renderQuote();
  renderAccount();
  renderProgress();
  renderControls();
  renderTrades();
  renderChart();
}

/* ---------------- 会话 ---------------- */
async function newSession() {
  const seq = ++sessionSeq;
  resetReady();
  hideModal('resultModal');
  closeOrder();
  setLoading(true, '正在随机挑选股票与历史区间…');

  try {
    const data = await pickStock();
    if (seq !== sessionSeq) return;
    state = freshState(data);
    setLoading(false);
    renderAll();
    toast(`已随机选取 ${data.name}（${prettyCode(data.code)}），本金 10 万`, 'info');
    readyResolve();
  } catch (e) {
    if (seq === sessionSeq) {
      setLoading(true, `选股失败：${e.message}。请检查网络后重试。`, true);
      readyResolve();
    }
  }
}

async function switchStock() {
  if (!state) return;
  if (state.shares > 0) return;              // 持仓中不换股（按钮已置锁定态），按需求不弹任何提示
  if (state.finished) return;
  if (state.day >= TRADE_DAYS) return;

  const seq = ++sessionSeq;
  resetReady();
  closeSheet();
  closeOrder();
  setLoading(true, '正在换股…');
  try {
    const data = await pickStock();
    if (seq !== sessionSeq) return;
    const carried = {
      day: state.day, cash: state.cash, realized: state.realized, fees: state.fees,
      trades: state.trades, side: state.side, buyPct: state.buyPct,
      sellPct: state.sellPct, period: state.period
    };
    state = freshState(data);
    state.day = carried.day;
    state.reveal = CONTEXT_BARS + carried.day;
    state.cash = carried.cash;
    state.realized = carried.realized;
    state.fees = carried.fees;
    state.trades = carried.trades;
    state.side = 'buy'; // 换股后必然空仓，回到买入档
    state.buyPct = carried.buyPct;
    state.sellPct = carried.sellPct;
    state.period = carried.period;
    state.legBase = data.bars[CONTEXT_BARS + carried.day - 1].c;

    setLoading(false);
    renderAll();
    clearToasts();
    readyResolve();
  } catch (e) {
    setLoading(false);
    renderAll();
    readyResolve();
  }
}

function advanceDay() {
  if (!state || state.finished) return;
  if (state.day >= TRADE_DAYS) { finishSession(); return; }
  if (state.reveal < state.bars.length) {
    state.reveal++;
    state.day++;
    state.frozen = 0;
    state.boughtToday = 0;
    renderAll();
  }
}

function executeTrade() {
  if (!state || state.finished) return;
  const o = calcOrder();
  if (!o.ok) { toast(o.hint || '无法成交', 'err'); return; }
  const { price, qty, amount, fee } = o;

  if (state.side === 'buy') {
    state.cash -= amount + fee;
    state.cost += amount + fee;
    state.shares += qty;
    state.boughtToday += qty;
    state.frozen += qty;
    state.fees += fee;
    state.trades.push({
      day: state.day, date: lastBar().date, side: 'buy',
      code: state.code, name: state.name, price, qty, amount, fee, pnl: null
    });
    toast(`买入 ${state.name} ${qty / LOT} 手，${fmt(amount)} 元（佣 ${fmt(fee)}）`, 'ok');
  } else {
    const avg = avgCost();
    const pnl = (price - avg) * qty - fee;
    state.cash += amount - fee;
    state.realized += pnl;
    state.fees += fee;
    state.shares -= qty;
    state.cost = avg * state.shares;
    if (state.shares === 0) { state.cost = 0; state.frozen = 0; state.boughtToday = 0; }
    state.trades.push({
      day: state.day, date: lastBar().date, side: 'sell',
      code: state.code, name: state.name, price, qty, amount, fee, pnl
    });
    toast(`卖出 ${state.name} ${qty / LOT} 手，${pnl >= 0 ? '盈利' : '亏损'} ${fmt(Math.abs(pnl))} 元`, pnl >= 0 ? 'ok' : 'err');
  }
  closeOrder();
  renderAll();
}

function finishSession() {
  if (state.finished) return;
  state.finished = true;
  renderAll();

  const price = lastBar().c;
  const total = totalAsset(price);
  const pnl = total - INIT_CASH;
  const ret = pnl / INIT_CASH;
  const bench = price / state.legBase - 1;
  const sells = state.trades.filter(t => t.side === 'sell');
  const wins = sells.filter(t => t.pnl > 0).length;
  const winRate = sells.length ? `${Math.round(wins / sells.length * 100)}%（${wins}/${sells.length}）` : '无卖出';

  $('resultReturn').textContent = pctText(ret);
  $('resultReturn').className = 'result-return ' + clsByPnl(pnl);
  $('resultAmount').textContent = `总盈亏 ${fmtSigned(pnl)} 元 · 期末 ${fmt(total)} 元`;
  $('rAsset').textContent = fmt(total) + ' 元';
  $('rBench').textContent = pctText(bench);
  $('rBench').className = clsByPnl(bench);
  $('rTrades').textContent = `${state.trades.length} 笔`;
  $('rWinRate').textContent = winRate;
  $('rRealized').textContent = fmtSigned(state.realized) + ' 元';
  $('rRealized').className = clsByPnl(state.realized);
  $('rPosition').textContent = state.shares > 0 ? `${state.shares} 股（按收盘价）` : '空仓';

  $('resultTip').textContent = (state.shares > 0
    ? '期末仍有持仓，按最后一根 K 线收盘价浮动结算（未计若平仓的卖出费用）。'
    : '期末已空仓，收益均为已实现盈亏。')
    + `已扣佣金（万1）与印花税（万0.5，仅卖出），累计费用 ${fmt(state.fees)} 元。`;

  showModal('resultModal');
}

/* ---------------- UI 组件 ---------------- */
const MAX_TOASTS = 2;
function clearToasts() { const w = $('toastWrap'); if (w) w.innerHTML = ''; }
function toast(msg, type = 'info') {
  const wrap = $('toastWrap');
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  wrap.appendChild(el);
  while (wrap.children.length > MAX_TOASTS) wrap.removeChild(wrap.firstElementChild);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    setTimeout(() => el.remove(), 280);
  }, 2400);
}
function showModal(id) { $(id).hidden = false; }
function hideModal(id) { $(id).hidden = true; }
function openSheet() {
  $('sheetMask').hidden = false;
  $('sheet').hidden = false;
  renderTrades();
}
function closeSheet() {
  $('sheetMask').hidden = true;
  $('sheet').hidden = true;
}
/* 下单弹层：点底部买入/卖出才弹，选仓位后成交 */
function openOrder(side) {
  if (!state || state.finished) return;
  state.side = side === 'sell' ? 'sell' : 'buy';
  renderControls();
  $('orderMask').hidden = false;
  $('orderSheet').hidden = false;
}
function closeOrder() {
  $('orderMask').hidden = true;
  $('orderSheet').hidden = true;
}
function setLoading(on, text, showRetry) {
  $('loading').hidden = !on;
  if (text) $('loadingText').textContent = text;
  $('retryBtn').hidden = !showRetry;
}

/* ---------------- 授权（3 天试用 + 离线授权码） ---------------- */
function nativeShell() {
  return typeof window.ktApp !== 'undefined' && window.ktApp && window.ktApp.native === true;
}

/** 授权/试用后缀，拼在版本行末尾 */
function licenseBadge() {
  if (nativeShell() || !window.KTLicense) return '';
  const s = KTLicense.status();
  if (s.mode === 'license') return `　已授权至 ${KTLicense.fmtDay(s.expiry)}`;
  if (s.mode === 'trial') return `　试用剩 ${s.left} 天`;
  return '';
}

function showGate() {
  const s = KTLicense.status();
  $('gateFp').textContent = s.fingerprint;
  $('gateSub').textContent = s.mode === 'locked'
    ? `${KTLicense.TRIAL_DAYS} 天试用已结束，请输入授权码继续使用`
    : '请输入授权码继续使用';
  $('gateVer').textContent = `网页版 v${APP_VERSION}`;
  $('gate').hidden = false;
  setTimeout(() => { try { $('gateInput').focus(); } catch (e) { } }, 260);
}

function copyFp() {
  const text = $('gateFp').textContent.trim();
  const done = () => { const b = $('gateCopy'); b.textContent = '已复制'; setTimeout(() => { b.textContent = '复制'; }, 1400); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}

function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:-200px;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，请长按手动复制', 'err'); }
  document.body.removeChild(ta);
}

function submitLicense() {
  const raw = $('gateInput').value.trim();
  const err = $('gateErr');
  if (!raw) { err.textContent = '请先粘贴或输入授权码'; return; }
  if (!window.KTLicense) { err.textContent = '授权模块未加载，请刷新重试'; return; }
  const r = KTLicense.activate(raw);
  if (r.ok) {
    err.textContent = '';
    $('gateInput').value = '';
    $('gate').hidden = true;
    renderVerLine();
    newSession();
    setTimeout(() => checkUpdate(false), 6000);
    setTimeout(() => toast(`激活成功，有效期至 ${KTLicense.fmtDay(r.expiry)}`, 'ok'), 1500);
    return;
  }
  err.textContent = r.status === 'expired' ? '该授权码已过期'
    : r.status === 'device' ? `该授权码绑定的是 ${r.bound}，与本机不符`
      : '授权码不正确，请核对后重试';
}

/**
 * 启动前的授权闸门：原生壳自己管授权，网页端只在试用到期且未授权时拦截。
 * @returns {boolean} true = 可以开始训练
 */
function licenseGate() {
  if (nativeShell() || !window.KTLicense) return true;
  if (KTLicense.status().mode === 'locked') { showGate(); return false; }
  return true;
}

/* ---------------- 版本与更新 ---------------- */
function nativeApp() {
  return (window.ktApp && typeof window.ktApp.versionName === 'string') ? window.ktApp : null;
}
function renderVerLine() {
  const n = nativeApp();
  const badge = licenseBadge();
  if (n) {
    let v = n.versionName, c = '';
    try { c = ' · build ' + n.versionCode; } catch (e) { }
    $('verLine').textContent = `安卓版 v${v}${c}`;
  } else {
    $('verLine').textContent = `网页版 v${APP_VERSION}${badge}`;
  }
}
async function checkUpdate(manual) {
  const n = nativeApp();
  if (n) {
    try {
      if (typeof n.checkUpdate === 'function') { n.checkUpdate(!!manual); return; }
    } catch (e) { }
  }
  // PWA：对比远端 version.js
  if (manual) toast('正在检查更新…', 'info');
  const remote = await new Promise((resolve) => {
    window.__KT_REMOTE_VER = null;
    const s = document.createElement('script');
    s.src = VER_JS + '?t=' + Date.now();
    s.onload = () => resolve(window.__KT_REMOTE_VER);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
    setTimeout(() => resolve(window.__KT_REMOTE_VER || null), 8000);
  });
  if (!remote) { if (manual) toast('检查更新失败，请稍后再试', 'err'); return; }
  const rv = String(remote.versionName || '');
  if (rv && rv !== APP_VERSION) {
    if (confirm(`发现新版本 v${rv}\n${remote.notes || ''}\n\n是否立即更新？`)) {
      const url = 'https://qcscofield.github.io/trade-train-releases/mobile/index.html?v=' + Date.now();
      location.replace(url);
    }
  } else if (manual) {
    toast(`已是最新版本 v${APP_VERSION}`, 'ok');
  }
}

/* PWA：Service Worker 更新后自动刷新一次 */
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:') return;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      if (!sw) return;
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('新版本已就绪，正在刷新…', 'info');
          setTimeout(() => location.reload(), 600);
        }
      });
    });
  }).catch(() => { });
}

/* ---------------- 事件 ---------------- */
function bindEvents() {
  $('periodSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-p]');
    if (!btn || !state) return;
    state.period = btn.dataset.p;
    document.querySelectorAll('#periodSeg button').forEach(b => b.classList.toggle('on', b === btn));
    renderQuote();
    renderChart();
  });

  document.querySelectorAll('.tabs .tab').forEach(tab => {
    tab.addEventListener('click', () => {
      if (!state) return;
      state.side = tab.dataset.side;
      renderControls();
    });
  });

  $('openBuyBtn').addEventListener('click', () => openOrder('buy'));
  $('openSellBtn').addEventListener('click', () => openOrder('sell'));
  $('orderClose').addEventListener('click', closeOrder);
  $('orderMask').addEventListener('click', closeOrder);

  $('pctChips').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-pct]');
    if (!btn || !state) return;
    const pct = +btn.dataset.pct;
    if (state.side === 'buy') state.buyPct = pct; else state.sellPct = pct;
    renderControls();
  });

  $('pctSlider').addEventListener('input', (e) => {
    if (!state) return;
    const pct = +e.target.value / 100;
    if (state.side === 'buy') state.buyPct = pct; else state.sellPct = pct;
    renderControls();
  });

  $('confirmTradeBtn').addEventListener('click', executeTrade);
  $('nextBtn').addEventListener('click', advanceDay);
  $('retryBtn').addEventListener('click', () => newSession());

  $('menuBtn').addEventListener('click', openSheet);
  $('sheetClose').addEventListener('click', closeSheet);
  $('sheetMask').addEventListener('click', closeSheet);

  $('switchBtn').addEventListener('click', () => {
    if ($('switchBtn').dataset.lock) return;   // 按钮已置灰，静默不提示
    switchStock();
  });
  $('rulesBtn').addEventListener('click', () => { closeSheet(); showModal('rulesModal'); });
  $('rulesOk').addEventListener('click', () => hideModal('rulesModal'));
  $('restartBtn').addEventListener('click', () => { closeSheet(); newSession(); });
  $('checkUpdateBtn').addEventListener('click', () => { closeSheet(); checkUpdate(true); });

  $('againBtn').addEventListener('click', () => newSession());
  $('viewTradesBtn').addEventListener('click', () => { hideModal('resultModal'); openSheet(); });

  document.querySelectorAll('.modal-mask').forEach(mask => {
    mask.addEventListener('click', (e) => {
      if (e.target === mask && mask.id !== 'resultModal') mask.hidden = true;
    });
  });

  $('gateBtn').addEventListener('click', submitLicense);
  $('gateCopy').addEventListener('click', copyFp);
  $('gateInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitLicense(); });

  // 图表显隐：均线 / 成交量均线，状态写入 localStorage，下次启动沿用
  $('maBtn').addEventListener('click', () => {
    showMA = !showMA;
    writeFlag(LS_MA, showMA);
    syncChartTools();
    renderChart();
  });
  $('vmaBtn').addEventListener('click', () => {
    showVMA = !showVMA;
    writeFlag(LS_VMA, showVMA);
    syncChartTools();
    renderChart();
  });
  syncChartTools();

  window.addEventListener('resize', () => { if (chart) chart.resize(); });
  window.addEventListener('orientationchange', () => setTimeout(() => chart && chart.resize(), 260));
  if (window.ResizeObserver) new ResizeObserver(() => chart && chart.resize()).observe($('chart'));
}

/* ---------------- 启动 ---------------- */
document.addEventListener('DOMContentLoaded', () => {
  chart = echarts.init($('chart'), null, { renderer: 'canvas' });
  // 用户手动缩放后记住"一屏多少根"，下次打开、买卖、下一日都沿用
  chart.on('dataZoom', () => {
    const opt = chart.getOption() || {};
    const dz = (opt.dataZoom || [])[0];
    const cats = (opt.xAxis && opt.xAxis[0] && opt.xAxis[0].data) || [];
    const total = cats.length;
    if (!dz || !total) return;
    const vis = Math.round((dz.end - dz.start) / 100 * total);
    if (vis >= total) {
      if (zoomBars !== 0) { zoomBars = 0; writeNum(LS_ZOOM, 0); }
      return;
    }
    if (Math.abs(vis - zoomBars) >= 1) { zoomBars = vis; writeNum(LS_ZOOM, vis); }
  });
  // 双击图表 = 还原默认缩放（缩到最小后想回到一屏全部，不用一点点捏）
  chart.getZr().on('dblclick', () => {
    zoomBars = 0; writeNum(LS_ZOOM, 0);
    renderChart();
  });
  bindEvents();
  renderVerLine();
  registerSW();
  if (licenseGate()) {
    newSession();
    setTimeout(() => checkUpdate(false), 6000);
  }
});

/* 自动化自检接口 */
window.KT = {
  version: APP_VERSION,
  ready: () => readyPromise,
  get state() { return state; },
  newSession, switchStock,
  buy: executeTrade, sell: executeTrade,
  next: advanceDay, finish: finishSession,
  setSide(s) { if (state) { state.side = s; renderControls(); } },
  setPct(p) {
    if (!state) return;
    if (state.side === 'buy') state.buyPct = p; else state.sellPct = p;
    renderControls();
  },
  setPeriod(p) {
    if (!state) return;
    state.period = p;
    document.querySelectorAll('#periodSeg button').forEach(b => b.classList.toggle('on', b.dataset.p === p));
    renderAll();
  },
  license: {
    status: () => (window.KTLicense ? KTLicense.status() : null),
    activate: (code) => (window.KTLicense ? KTLicense.activate(code) : null),
    fingerprint: () => (window.KTLicense ? KTLicense.fingerprint() : ''),
    gateOpen: () => !$('gate').hidden
  }
};
