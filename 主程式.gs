/**
 * 台股分析 — 主程式.gs
 * 網頁入口與網頁可以呼叫的功能。每個功能都會先檢查通行碼。
 * 通行碼設定在：左側「專案設定」(齒輪) →「指令碼屬性」→ 屬性名稱 FAMILY_PASSCODE。
 * 建議通行碼至少 10 個字，混合英文和數字，不要用生日、姓名或 4 位數字。
 *
 * 2026-10-27 安全性修改：
 *   1. 改呼叫 getSnapshot_（網頁訪客無法跳過通行碼直接呼叫）。
 *   2. 輸錯次數的計數改用鎖保護，同時送出多次猜測也會被正確計算。
 */

function doGet() {
  return HtmlService.createTemplateFromFile('網頁')
    .evaluate()
    .setTitle('台股四面向分析')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function checkPass_(pass) {
  const want = PropertiesService.getScriptProperties().getProperty('FAMILY_PASSCODE');
  if (!want) throw new Error('網站尚未設定通行碼，請聯絡管理者。');
  // 連續輸錯太多次就暫停 10 分鐘，避免有人一直猜
  const cache = CacheService.getScriptCache();
  if (Number(cache.get('pass:fails') || 0) >= 20) throw new Error('通行碼錯誤次數過多，請 10 分鐘後再試。');
  if (String(pass || '').trim() !== want.trim()) {
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const fails = Number(cache.get('pass:fails') || 0);
      cache.put('pass:fails', String(fails + 1), 600);
    } finally { lock.releaseLock(); }
    throw new Error('通行碼不正確。');
  }
}

/** 網頁輸入通行碼時呼叫 */
function apiCheckPass(pass) {
  checkPass_(pass);
  return true;
}

/** 網頁查詢股票時呼叫 */
function apiSnapshot(pass, input) {
  checkPass_(pass);
  const q = String(input || '').trim().slice(0, 20);
  if (!q) return { error: '請輸入股票代號或名稱。' };
  return getSnapshot_(q);
}
