/**
 * 台股分析 — 資料.gs
 * 從證交所、櫃買中心、公開資訊觀測站、集保結算所抓取公開資料，整理成固定格式。
 * 對外只用 getSnapshot_(輸入)（由主程式.gs 的 apiSnapshot 檢查通行碼後呼叫）：輸入股票代號或名稱，回傳一包整理好的資料。
 * 已經不會變動的資料（例如過去月份的日K）會暫存 6 小時，減少對官方網站的請求次數。
 *
 * 2026-10-27 安全性修改：
 *   1. 「不檢查 HTTPS 憑證」的備用做法，只允許用在證交所、櫃買中心、集保的官方網址。
 *   2. 重大訊息全文的查詢名稱來自公開資訊觀測站的回應，使用前先檢查格式。
 *   3. getSnapshot、resolveCode 改名為 getSnapshot_、resolveCode_：結尾加底線的函式，網頁訪客無法直接呼叫，
 *      只能經過有檢查通行碼的 apiSnapshot。
 *
 * 2026-12-05 修正：證交所舊網址 /exchangeReport/STOCK_DAY、/exchangeReport/MI_MARGN 會回 HTTP 307（轉址），
 *   改用新網址 /rwd/zh/afterTrading/STOCK_DAY、/rwd/zh/marginTrading/MI_MARGN（欄位順序不變）。
 *   三大法人 T86 用 selectType=ALL 會被證交所擋（回傳安全性錯誤頁），改用 ALLBUT0999（全部但不含權證，欄位順序不變）。
 */

const TZ = 'Asia/Taipei';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TPEX_REF = 'https://www.tpex.org.tw/zh-tw/mainboard/trading/info/stock-pricing.html';
const SIX_HOURS = 21600;
// 憑證設定特殊、允許改用「不檢查憑證」重試的官方網站（只限這幾個）
const CERT_FALLBACK_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(twse\.com\.tw|tpex\.org\.tw|tdcc\.com\.tw)\//i;

/* ---------- 共用工具 ---------- */

function n_(s) {
  if (s === null || s === undefined) return null;
  const v = parseFloat(String(s).replace(/,/g, '').replace(/^[X+]/, ''));
  return isFinite(v) ? v : null;
}
function pad_(n) { return ('0' + n).slice(-2); }
function todayIso_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function ymNow_() { const s = Utilities.formatDate(new Date(), TZ, 'yyyy-MM').split('-'); return { y: +s[0], m: +s[1] }; }
function ymShift_(y, m, k) { const i = y * 12 + (m - 1) + k; return { y: Math.floor(i / 12), m: (i % 12) + 1 }; }
function rocToIso_(s) {
  const m = String(s).match(/(\d{2,3})\/(\d{1,2})\/(\d{1,2})/);
  return m ? (Number(m[1]) + 1911) + '-' + pad_(m[2]) + '-' + pad_(m[3]) : null;
}
function validBar_(b) { return b.d && b.o != null && b.h != null && b.l != null && b.c != null; }

function cacheGet_(key) {
  try { const v = CacheService.getScriptCache().get(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
function cachePut_(key, val, sec) {
  try {
    const s = JSON.stringify(val);
    if (s.length < 95000) CacheService.getScriptCache().put(key, s, Math.min(sec, SIX_HOURS));
  } catch (e) { /* 暫存失敗不影響結果 */ }
}

function fetchText_(url, opt) {
  const o = Object.assign({ muteHttpExceptions: true, followRedirects: true, validateHttpsCertificates: true }, opt || {});
  o.headers = Object.assign({ Accept: 'application/json, text/plain, */*' }, (opt && opt.headers) || {});
  let res;
  try {
    res = UrlFetchApp.fetch(url, o);
  } catch (e) {
    if (!/ssl|certificate|handshake/i.test(String(e))) throw e;
    // 證交所部分網站憑證設定特殊時才改用；其他網站一律不放寬
    if (!CERT_FALLBACK_HOSTS.test(url)) throw e;
    o.validateHttpsCertificates = false;
    res = UrlFetchApp.fetch(url, o);
  }
  const code = res.getResponseCode();
  if (code !== 200) throw new Error('HTTP ' + code + '（' + url.split('?')[0] + '）');
  return res.getContentText('UTF-8');
}
function fetchJson_(url, opt) { return JSON.parse(fetchText_(url, opt)); }

// 證交所對短時間大量請求很敏感，每次請求至少間隔 0.45 秒
let lastTwse_ = 0;
function twse_(url) {
  const wait = 450 - (Date.now() - lastTwse_);
  if (wait > 0) Utilities.sleep(wait);
  lastTwse_ = Date.now();
  return fetchJson_(url);
}

/* ---------- 報價 ---------- */

function getQuote_(code) {
  const exch = encodeURIComponent('tse_' + code + '.tw|otc_' + code + '.tw');
  const j = fetchJson_('https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=' + exch + '&json=1&delay=0',
    { headers: { 'User-Agent': UA, Referer: 'https://mis.twse.com.tw/stock/fibest.jsp' } });
  const it = (j.msgArray || []).filter(function (x) { return x.c === code && (x.z !== '-' || x.y); })[0];
  if (!it) return null;
  const last = n_(it.z), prev = n_(it.y), price = last != null ? last : prev;
  const d = String(it.d || '');
  return {
    code: code, name: it.n, market: it.ex === 'tse' ? '上市' : '上櫃',
    last: price, prev: prev, noTrade: last == null,
    open: n_(it.o), high: n_(it.h), low: n_(it.l), vol: n_(it.v),
    chg: price != null && prev != null ? Math.round((price - prev) * 100) / 100 : null,
    chgPct: price != null && prev ? Math.round((price - prev) / prev * 10000) / 100 : null,
    date: d.length === 8 ? d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6) : null,
    time: String(it.t || '').slice(0, 5)
  };
}

/* ---------- 股票清單、估值（同一份資料，順便用來把名稱換成代號） ---------- */

function listedMap_() {
  const hit = cacheGet_('map:listed'); if (hit) return hit;
  const j = twse_('https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?response=json&selectType=ALL');
  // 欄位：證券代號, 證券名稱, 收盤價, 殖利率(%), 股利年度, 本益比, 股價淨值比, 財報年/季
  const map = { date: j.date || '', rows: {} };
  (j.data || []).forEach(function (r) { map.rows[String(r[0]).trim()] = [String(r[1]).trim(), n_(r[5]), n_(r[3]), n_(r[6])]; });
  if (Object.keys(map.rows).length) cachePut_('map:listed', map, SIX_HOURS);
  return map;
}
function otcMap_() {
  const hit = cacheGet_('map:otc'); if (hit) return hit;
  const j = fetchJson_('https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?response=json', { headers: { 'User-Agent': UA, Referer: TPEX_REF } });
  // 欄位：股票代號, 公司名稱, 本益比, 每股股利, 股利年度, 殖利率(%), 股價淨值比, 財報年/季
  const map = { date: j.date || '', rows: {} };
  const rows = (j.tables && j.tables[0] && j.tables[0].data) || [];
  rows.forEach(function (r) { map.rows[String(r[0]).trim()] = [String(r[1]).trim(), n_(r[2]), n_(r[5]), n_(r[6])]; });
  if (Object.keys(map.rows).length) cachePut_('map:otc', map, SIX_HOURS);
  return map;
}
function isoFromYmd_(s) { s = String(s || ''); return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6) : null; }

/** 輸入代號或名稱 → { code } 或 { choices:[{code,name}] } */
function resolveCode_(input) {
  const q = String(input || '').trim();
  if (/^\d{4,6}[A-Z]?$/i.test(q)) return { code: q.toUpperCase() };
  const found = [];
  [listedMap_(), otcMap_()].forEach(function (map) {
    Object.keys(map.rows).forEach(function (code) { const name = map.rows[code][0]; if (name.indexOf(q) >= 0) found.push({ code: code, name: name }); });
  });
  const exact = found.filter(function (x) { return x.name === q; })[0];
  if (exact) return { code: exact.code };
  if (found.length === 1) return { code: found[0].code };
  return { choices: found.slice(0, 10) };
}

/* ---------- 日K ---------- */

function twseMonth_(code, y, m) {
  const j = twse_('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?response=json&stockNo=' + code + '&date=' + y + pad_(m) + '01');
  if (j.stat !== 'OK') return [];
  // 欄位：日期, 成交股數, 成交金額, 開盤價, 最高價, 最低價, 收盤價, 漲跌價差, 成交筆數
  return (j.data || []).map(function (r) {
    return { d: rocToIso_(r[0]), o: n_(r[3]), h: n_(r[4]), l: n_(r[5]), c: n_(r[6]), v: Math.round((n_(r[1]) || 0) / 1000) };
  }).filter(validBar_);
}
function tpexMonthRaw_(code, y, m) {
  const date = y + '/' + pad_(m) + '/01';
  const headers = { 'User-Agent': UA, Referer: TPEX_REF, 'X-Requested-With': 'XMLHttpRequest' };
  const url = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock';
  try { return fetchJson_(url, { method: 'post', payload: { code: code, date: date, response: 'json' }, headers: headers }); }
  catch (e) { return fetchJson_(url + '?code=' + code + '&date=' + encodeURIComponent(date) + '&response=json', { headers: headers }); }
}
function tpexMonth_(code, y, m) {
  const j = tpexMonthRaw_(code, y, m);
  const rows = (j.tables && j.tables[0] && j.tables[0].data) || [];
  // 欄位：日期(民國), 成交張數, 成交仟元, 開盤, 最高, 最低, 收盤, 漲跌, 筆數
  return rows.map(function (r) {
    return { d: rocToIso_(r[0]), o: n_(r[3]), h: n_(r[4]), l: n_(r[5]), c: n_(r[6]), v: n_(r[1]) || 0 };
  }).filter(validBar_);
}
function yahooBars_(code) {
  const j = fetchJson_('https://query1.finance.yahoo.com/v8/finance/chart/' + code + '.TWO?range=7mo&interval=1d', { headers: { 'User-Agent': UA } });
  const r = j.chart.result[0], q = r.indicators.quote[0], r2 = function (v) { return v == null ? null : Math.round(v * 100) / 100; };
  return (r.timestamp || []).map(function (ts, i) {
    return { d: Utilities.formatDate(new Date(ts * 1000), TZ, 'yyyy-MM-dd'), o: r2(q.open[i]), h: r2(q.high[i]), l: r2(q.low[i]), c: r2(q.close[i]), v: q.volume[i] != null ? Math.round(q.volume[i] / 1000) : 0 };
  }).filter(validBar_);
}

/** 近 7 個月日K（本月＋前 6 個月），單位：張 */
function getBars_(code, market) {
  const now = ymNow_(), byDate = {}, errs = [];
  for (let k = -6; k <= 0; k++) {
    const t = ymShift_(now.y, now.m, k), key = 'bars:' + code + ':' + t.y + pad_(t.m);
    let rows = cacheGet_(key);
    if (!rows) {
      try {
        rows = market === '上市' ? twseMonth_(code, t.y, t.m) : tpexMonth_(code, t.y, t.m);
        if (rows.length) cachePut_(key, rows, k === 0 ? 600 : SIX_HOURS);
      } catch (e) { errs.push(t.y + '/' + t.m + '：' + e.message); rows = []; }
    }
    rows.forEach(function (b) { byDate[b.d] = b; });
  }
  let bars = Object.keys(byDate).sort().map(function (d) { return byDate[d]; });
  let source = market === '上市' ? '證交所' : '櫃買中心';
  if (market !== '上市' && bars.length < 30) {
    try { bars = yahooBars_(code); source = 'Yahoo 財經（櫃買中心暫時抓不到）'; } catch (e) { errs.push('Yahoo：' + e.message); }
  }
  return { bars: bars, source: source, errs: errs };
}

/* ---------- 三大法人（單位：股） ---------- */

function getInst_(code, market, dates) {
  return dates.map(function (iso) {
    const key = 'inst:' + code + ':' + iso, hit = cacheGet_(key);
    if (hit) return hit;
    let row = null;
    try {
      if (market === '上市') {
        const j = twse_('https://www.twse.com.tw/rwd/zh/fund/T86?response=json&selectType=ALLBUT0999&date=' + iso.replace(/-/g, ''));
        const r = (j.stat === 'OK' ? (j.data || []) : []).filter(function (x) { return String(x[0]).trim() === code; })[0];
        // 4 外資(不含外資自營商)買賣超, 10 投信, 11 自營商, 18 三大法人合計
        if (r) row = { d: iso, foreign: n_(r[4]), trust: n_(r[10]), dealer: n_(r[11]), total: n_(r[18]) };
      } else {
        const j = fetchJson_('https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&response=json&date=' + iso.replace(/-/g, '/'), { headers: { 'User-Agent': UA, Referer: TPEX_REF } });
        const r = ((j.tables && j.tables[0] && j.tables[0].data) || []).filter(function (x) { return String(x[0]).trim() === code; })[0];
        // 10 外資及陸資合計, 13 投信, 22 自營商合計, 23 三大法人合計
        if (r && String(j.date || '') === iso.replace(/-/g, '')) row = { d: iso, foreign: n_(r[10]), trust: n_(r[13]), dealer: n_(r[22]), total: n_(r[23]) };
      }
    } catch (e) { return { d: iso, missing: true, error: e.message }; }
    if (row) { cachePut_(key, row, SIX_HOURS); return row; }
    return { d: iso, missing: true };
  });
}

/* ---------- 融資融券（單位：張，最新交易日） ---------- */

function getMargin_(code, market) {
  if (market === '上市') {
    const j = twse_('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?response=json&selectType=ALL');
    const t = (j.tables || [])[1] || {};
    const r = (t.data || []).filter(function (x) { return String(x[0]).trim() === code; })[0];
    // 5 融資前日餘額, 6 融資今日餘額, 11 融券前日餘額, 12 融券今日餘額
    return r ? { date: isoFromYmd_(j.date), finPrev: n_(r[5]), fin: n_(r[6]), shortPrev: n_(r[11]), short: n_(r[12]) } : null;
  }
  const j = fetchJson_('https://www.tpex.org.tw/www/zh-tw/margin/balance?response=json', { headers: { 'User-Agent': UA, Referer: TPEX_REF } });
  const r = ((j.tables && j.tables[0] && j.tables[0].data) || []).filter(function (x) { return String(x[0]).trim() === code; })[0];
  // 2 前資餘額, 6 資餘額, 10 前券餘額, 14 券餘額
  return r ? { date: isoFromYmd_(j.date), finPrev: n_(r[2]), fin: n_(r[6]), shortPrev: n_(r[10]), short: n_(r[14]) } : null;
}

/* ---------- 月營收（公開資訊觀測站，單位：仟元） ---------- */

function mopsRequest_(api, body) {
  return { url: 'https://mops.twse.com.tw/mops/api/' + api, method: 'post', contentType: 'application/json',
           payload: JSON.stringify(body), muteHttpExceptions: true, headers: { Accept: 'application/json' } };
}
function mopsPost_(api, body) {
  const res = UrlFetchApp.fetch(mopsRequest_(api, body).url, mopsRequest_(api, body));
  const j = JSON.parse(res.getContentText('UTF-8'));
  return String(j.code) === '200' ? j.result : null;
}

function getRevenue_(code) {
  const now = ymNow_(), months = [];
  for (let k = -13; k <= -1; k++) months.push(ymShift_(now.y, now.m, k)); // 13 個月，多 1 個月用來算月增率
  const results = new Array(months.length), todo = [];
  months.forEach(function (t, i) {
    const hit = cacheGet_('rev:' + code + ':' + t.y + pad_(t.m));
    if (hit) results[i] = hit; else todo.push(i);
  });
  for (let s = 0; s < todo.length; s += 4) { // 每批 4 個月同時查，批次之間稍作停頓
    const batch = todo.slice(s, s + 4);
    const resps = UrlFetchApp.fetchAll(batch.map(function (i) {
      return mopsRequest_('t05st10_ifrs', { companyId: code, dataType: '2', year: String(months[i].y - 1911), month: String(months[i].m), subsidiaryCompanyId: '' });
    }));
    resps.forEach(function (res, k) {
      const i = batch[k];
      try {
        const j = JSON.parse(res.getContentText('UTF-8'));
        const data = String(j.code) === '200' && j.result ? (j.result.data || []) : [];
        const val = {}, pct = [];
        data.forEach(function (p) { const label = String(p[0]).trim(); if (label === '增減百分比') pct.push(n_(p[1])); else if (!(label in val)) val[label] = n_(p[1]); });
        results[i] = val['本月'] != null ? { rev: val['本月'], yoy: pct[0], cumYoy: pct[1] } : { none: true };
        if (results[i].rev != null) cachePut_('rev:' + code + ':' + months[i].y + pad_(months[i].m), results[i], SIX_HOURS);
      } catch (e) { results[i] = { none: true }; }
    });
    if (s + 4 < todo.length) Utilities.sleep(400);
  }
  const rows = [];
  months.forEach(function (t, i) {
    const r = results[i]; if (!r || r.none) return;
    const p = results[i - 1];
    rows.push({ ym: t.y + '-' + pad_(t.m), rev: r.rev, yoy: r.yoy, cumYoy: r.cumYoy,
                mom: p && p.rev ? Math.round((r.rev - p.rev) / p.rev * 10000) / 100 : null });
  });
  return rows.slice(-12);
}

/* ---------- 重大訊息 ---------- */

function getNews_(code) {
  const year = Number(Utilities.formatDate(new Date(), TZ, 'yyyy')) - 1911;
  let rows = [];
  [year, year - 1].some(function (y) {
    const res = mopsPost_('t05st01', { companyId: code, year: String(y), month: 'all', firstDay: '', lastDay: '' });
    rows = rows.concat((res && res.data) || []);
    return rows.length >= 5;
  });
  // 欄位：公司代號, 公司名稱, 發言日期, 發言時間, 主旨, 詳細資料連結
  rows.sort(function (a, b) { return (b[2] + b[3]).localeCompare(a[2] + a[3]); });
  const top = rows.slice(0, 5), text = [];
  const list = top.map(function (r, i) {
    const title = String(r[4]).replace(/\s+/g, ' ').trim();
    let line = r[2] + ' ' + r[3] + '｜' + title;
    // 全文的查詢名稱來自觀測站回應，只接受英數與底線，避免被導到其他網址
    if (i < 3 && r[5] && /^[A-Za-z0-9_]{1,40}$/.test(String(r[5].apiName || ''))) {
      try {
        const d = mopsPost_(r[5].apiName, r[5].parameters || {});
        const row = d && d.data && d.data[0];
        if (row) line += '\n說明：' + String(row[9]).replace(/\s+/g, ' ').trim().slice(0, 700);
      } catch (e) { /* 全文抓不到就只留主旨 */ }
    }
    text.push(line);
    return { d: rocToIso_(r[2]), title: title };
  });
  return { list: list, text: text.join('\n') };
}

/* ---------- 集保股權分散（每週） ---------- */

function getTdcc_(code) {
  const key = 'tdcc:' + code, hit = cacheGet_(key); if (hit) return hit;
  const csv = fetchText_('https://opendata.tdcc.com.tw/getOD.ashx?id=1-5');
  // 欄位：資料日期, 證券代號, 持股分級, 人數, 股數, 占集保庫存數比例%
  const lv = {}; let date = null;
  csv.split(/\r?\n/).forEach(function (line) {
    const c = line.replace(/"/g, '').split(',');
    if (c.length < 6 || c[1].trim() !== code) return;
    date = c[0].trim(); lv[+c[2]] = { n: n_(c[3]), pct: n_(c[5]) };
  });
  if (!date || !lv[15]) return null;
  const sum = function (a, b) { let s = 0; for (let i = a; i <= b; i++) s += (lv[i] && lv[i].pct) || 0; return Math.round(s * 100) / 100; };
  const out = { date: isoFromYmd_(date), big1000: lv[15].pct, big1000n: lv[15].n, big400: sum(12, 15), small10: sum(1, 3) };
  cachePut_(key, out, SIX_HOURS);
  return out;
}

/* ---------- 全部整合 ---------- */

/** 即時報價抓不到時，用清單或日K判斷這檔是上市還是上櫃、叫什麼名字 */
function lookupMarket_(code) {
  try { const l = listedMap_().rows[code]; if (l) return { market: '上市', name: l[0] }; } catch (e) { /* 改查下一個來源 */ }
  try { const o = otcMap_().rows[code]; if (o) return { market: '上櫃', name: o[0] }; } catch (e) { /* 改查下一個來源 */ }
  // ETF 等沒有本益比的股票不在上面兩份清單裡，改看日K資料的標題
  const now = ymNow_(), nameIn = function (text) { const m = String(text || '').match(new RegExp(code + '\\s+(\\S+)')); return m ? m[1] : code; };
  for (let k = 0; k >= -1; k--) {
    const t = ymShift_(now.y, now.m, k);
    try {
      const j = twse_('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?response=json&stockNo=' + code + '&date=' + t.y + pad_(t.m) + '01');
      if (j.stat === 'OK' && (j.data || []).length) return { market: '上市', name: nameIn(j.title) };
    } catch (e) { /* 改查上櫃 */ }
    try {
      const tb = (tpexMonthRaw_(code, t.y, t.m).tables || [])[0];
      if (tb && (tb.data || []).length) return { market: '上櫃', name: nameIn(tb.subtitle) };
    } catch (e) { /* 再試上個月 */ }
  }
  return null;
}

/** 用最後兩根日K組出報價（即時報價抓不到時使用） */
function quoteFromBars_(code, name, market, bars) {
  const b = bars[bars.length - 1], p = bars[bars.length - 2];
  const chg = Math.round((b.c - p.c) * 100) / 100;
  return { code: code, name: name, market: market, last: b.c, prev: p.c, noTrade: false, open: b.o, high: b.h, low: b.l, vol: b.v,
           chg: chg, chgPct: Math.round(chg / p.c * 10000) / 100, date: b.d, time: '', fromBars: true };
}

/** 主要入口：輸入代號或名稱，回傳整理好的資料（網頁會呼叫這個） */
function getSnapshot_(input) {
  const t0 = Date.now();
  const r = resolveCode_(input);
  if (!r.code) return { choices: r.choices || [] };
  const code = r.code;
  let quote = null, quoteFailed = false;
  try { quote = getQuote_(code); } catch (e) { quoteFailed = true; }
  const info = quote ? { market: quote.market, name: quote.name } : lookupMarket_(code);
  if (!info) return { error: quoteFailed ? '暫時連不上證交所，請稍後再試。' : '查無「' + input + '」，請確認代號是否正確（支援上市、上櫃股票）。' };
  const market = info.market;
  const snap = { code: code, name: info.name, market: market, errors: {}, fetchedAt: new Date().toISOString() };
  const step = function (key, fn) { try { return fn(); } catch (e) { snap.errors[key] = e.message; return null; } };

  const b = step('bars', function () { return getBars_(code, market); }) || { bars: [], errs: [] };
  let bars = b.bars;
  const last = bars[bars.length - 1];
  if (quote) {
    if (quote.date && !quote.noTrade && (!last || quote.date > last.d)) {
      bars.push({ d: quote.date, o: quote.open != null ? quote.open : quote.last, h: quote.high != null ? quote.high : quote.last,
                  l: quote.low != null ? quote.low : quote.last, c: quote.last, v: quote.vol || 0, live: quote.time !== '13:30' });
    }
  } else if (bars.length >= 2) {
    quote = quoteFromBars_(code, info.name, market, bars);
    snap.errors.quote = '即時報價暫時抓不到，改顯示最近一個交易日的收盤資料';
  } else {
    return { error: '暫時抓不到「' + input + '」的報價與日K，請稍後再試。' };
  }
  snap.quote = quote;
  snap.bars = bars.slice(-160);
  snap.barSource = b.source;
  if (b.errs && b.errs.length && bars.length < 60) snap.errors.bars = b.errs.join('；');

  const dates = snap.bars.slice(-5).map(function (x) { return x.d; });
  snap.inst = step('inst', function () { return getInst_(code, market, dates); }) || [];
  snap.margin = step('margin', function () { return getMargin_(code, market); });
  snap.revenue = step('rev', function () { return getRevenue_(code); }) || [];
  snap.valuation = step('val', function () {
    const map = market === '上市' ? listedMap_() : otcMap_(), v = map.rows[code];
    return v ? { date: isoFromYmd_(map.date), pe: v[1], yield: v[2], pb: v[3] } : null;
  });
  snap.tdcc = step('tdcc', function () { return getTdcc_(code); });
  const news = step('news', function () { return getNews_(code); });
  snap.news = news ? news.list : [];
  snap.newsText = news ? news.text : '';
  snap.ms = Date.now() - t0;
  return snap;
}
