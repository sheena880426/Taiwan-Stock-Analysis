/**
 * 台股分析 — 測試.gs（步驟二）
 * 上方函式選單選「testSnapshot」→ 按「執行」→ 看「執行記錄」。
 * 會測三種輸入：上市代號 8114、上櫃代號 6488、股票名稱「環球晶」。
 * 只能由擁有者在 Apps Script 編輯器執行，網頁訪客無法呼叫。
 */
function testSnapshot() {
  const me = Session.getEffectiveUser().getEmail(), who = Session.getActiveUser().getEmail();
  if (!me || who !== me) throw new Error('這個測試只能由擁有者在 Apps Script 編輯器執行。');
  ['8114', '6488', '環球晶'].forEach(function (q) {
    const s = getSnapshot_(q);
    if (s.choices) { Logger.log('【' + q + '】找到多檔：' + s.choices.map(function (c) { return c.code + ' ' + c.name; }).join('、')); return; }
    if (s.error) { Logger.log('【' + q + '】' + s.error); return; }
    const f = function (v, d) { return v == null ? '–' : Number(v).toFixed(d == null ? 2 : d); };
    const S = computeSeries(s.bars), i = s.bars.length - 1, b = s.bars[i] || {};
    const inst = s.inst.filter(function (x) { return !x.missing; }).slice(-1)[0];
    const rev = s.revenue[s.revenue.length - 1];
    const lines = [
      '【' + q + '】' + s.name + '（' + s.code + '，' + s.market + '）用時 ' + (s.ms / 1000).toFixed(1) + ' 秒',
      '報價：' + f(s.quote.last) + '（' + (s.quote.chg >= 0 ? '+' : '') + f(s.quote.chg) + '）' + s.quote.date + ' ' + s.quote.time + (s.quote.noTrade ? ' 尚無成交' : ''),
      '日K：' + s.bars.length + ' 天（' + (s.bars[0] ? s.bars[0].d : '–') + '～' + (b.d || '–') + '），來源 ' + s.barSource + '；最後一天 開' + f(b.o) + ' 高' + f(b.h) + ' 低' + f(b.l) + ' 收' + f(b.c) + ' 量' + f(b.v, 0) + '張' + (b.live ? '（盤中）' : ''),
      '布林(22)：' + f(S.bbUp[i]) + ' / ' + f(S.bbMid[i]) + ' / ' + f(S.bbLo[i]) + '　MA5 ' + f(S.ma5[i]) + '　MA20 ' + f(S.ma20[i]) + '　MA60 ' + f(S.ma60[i]),
      'MACD：DIF ' + f(S.dif[i]) + '　MACD ' + f(S.sig[i]) + '　OSC ' + f(S.osc[i]) + '　KD：' + f(S.k[i]) + ' / ' + f(S.d[i]) + '　RSI5 ' + f(S.rsi5[i]) + '　RSI10 ' + f(S.rsi10[i]),
      '三大法人：' + (inst ? inst.d + ' 外資 ' + f(inst.foreign / 1000, 1) + ' 張、投信 ' + f(inst.trust / 1000, 1) + ' 張、合計 ' + f(inst.total / 1000, 1) + ' 張' : '無') + '（近 5 日有資料 ' + s.inst.filter(function (x) { return !x.missing; }).length + ' 天）',
      '融資融券：' + (s.margin ? s.margin.date + ' 融資 ' + f(s.margin.fin, 0) + ' 張（前日 ' + f(s.margin.finPrev, 0) + '）、融券 ' + f(s.margin.short, 0) + ' 張' : '無'),
      '月營收：' + (rev ? rev.ym + ' ' + f(rev.rev / 1e5, 2) + ' 億，年增 ' + f(rev.yoy) + '%、月增 ' + f(rev.mom) + '%（共 ' + s.revenue.length + ' 個月）' : '無'),
      '估值：' + (s.valuation ? s.valuation.date + ' 本益比 ' + f(s.valuation.pe) + '、殖利率 ' + f(s.valuation.yield) + '%、淨值比 ' + f(s.valuation.pb) : '無'),
      '集保：' + (s.tdcc ? s.tdcc.date + ' 千張大戶 ' + f(s.tdcc.big1000) + '%（' + s.tdcc.big1000n + ' 人）、10 張以下 ' + f(s.tdcc.small10) + '%' : '無'),
      '重大訊息：' + s.news.length + ' 則' + (s.news[0] ? '，最新 ' + s.news[0].d + ' ' + s.news[0].title.slice(0, 30) : ''),
      '錯誤：' + (Object.keys(s.errors).length ? JSON.stringify(s.errors) : '無')
    ];
    Logger.log('\n' + lines.join('\n'));
  });
}
