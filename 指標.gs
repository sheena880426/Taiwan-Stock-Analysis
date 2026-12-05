/**
 * 台股分析 — 指標.gs
 * 用日K計算技術指標，參數與算法和台灣券商看盤 App 一致：
 * 均線 MA5/10/20/60、布林通道(22,2)、MACD(12,26,9，以 (高+低+2×收)÷4 計算)、KD(9,3,3)、RSI 5/10（Wilder 平滑）。
 * 回傳的每個指標都是和日K等長的陣列，資料不足的日子是 null。
 */
function computeSeries(bars){
  const n = bars.length, C = bars.map(b => b.c), H = bars.map(b => b.h), L = bars.map(b => b.l), V = bars.map(b => b.v);
  const smaS = (a, p) => a.map((_, i) => { if (i + 1 < p) return null; let s = 0; for (let j = i - p + 1; j <= i; j++) s += a[j]; return s / p; });
  const emaS = (a, p) => { const k = 2 / (p + 1); let e = null; return a.map(x => { if (x == null) return null; e = e == null ? x : e + k * (x - e); return e; }); };
  const S = { ma5: smaS(C, 5), ma10: smaS(C, 10), ma20: smaS(C, 20), ma60: smaS(C, 60), vma5: smaS(V, 5), vma20: smaS(V, 20) };
  S.bbMid = smaS(C, 22); S.bbUp = []; S.bbLo = [];
  for (let i = 0; i < n; i++) {
    const m = S.bbMid[i]; if (m == null) { S.bbUp.push(null); S.bbLo.push(null); continue; }
    let s = 0; for (let j = i - 21; j <= i; j++) s += (C[j] - m) ** 2; const sd = Math.sqrt(s / 22);
    S.bbUp.push(m + 2 * sd); S.bbLo.push(m - 2 * sd);
  }
  // MACD on DI = (H + L + 2C) / 4, the convention used by Taiwanese broker apps
  const DI = bars.map(b => (b.h + b.l + 2 * b.c) / 4);
  const e12 = emaS(DI, 12), e26 = emaS(DI, 26);
  S.dif = e12.map((v, i) => v - e26[i]);
  S.sig = emaS(S.dif, 9);
  S.osc = S.dif.map((v, i) => v - S.sig[i]);
  // KD(9,3,3)
  S.k = []; S.d = []; let k = 50, d = 50;
  for (let i = 0; i < n; i++) {
    if (i < 8) { S.k.push(null); S.d.push(null); continue; }
    const hh = Math.max(...H.slice(i - 8, i + 1)), ll = Math.min(...L.slice(i - 8, i + 1));
    const rsv = hh === ll ? 50 : (C[i] - ll) / (hh - ll) * 100;
    k = k * 2 / 3 + rsv / 3; d = d * 2 / 3 + k / 3; S.k.push(k); S.d.push(d);
  }
  // RSI (Wilder)
  const rsiS = (p) => { const out = Array(n).fill(null); if (n <= p) return out; let ag = 0, al = 0;
    for (let i = 1; i <= p; i++) { const x = C[i] - C[i-1]; ag += Math.max(x, 0); al += Math.max(-x, 0); }
    ag /= p; al /= p; out[p] = ag + al === 0 ? 50 : 100 * ag / (ag + al);
    for (let i = p + 1; i < n; i++) { const x = C[i] - C[i-1]; ag = (ag * (p-1) + Math.max(x, 0)) / p; al = (al * (p-1) + Math.max(-x, 0)) / p; out[i] = ag + al === 0 ? 50 : 100 * ag / (ag + al); }
    return out; };
  S.rsi5 = rsiS(5); S.rsi10 = rsiS(10);
  return S;
}
