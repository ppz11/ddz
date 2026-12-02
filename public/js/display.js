/* ============================================================
 * v93 统一展示层
 * 底层永远存【真实内容】，绝不落库时替换成广告。任何一条信息在通知栏、
 * 列表预览、气泡里显示成什么，都按「落在【本侧】哪个会话」+「隐私开关」当场算。
 *   聊天·无隐私   会话内=真实   通知栏=真实
 *   聊天·开隐私   会话内=广告   通知栏=广告（历史消息随开关来回切）
 *   好友空间       会话内=真实   通知栏=永远一条广告
 * 唯一豁免：拨打等待弹窗一律真实（在 call.js 内，不走本层）。
 * ============================================================ */
window.Display = (function () {
  function place(pid) {
    try { if (pid && window.ChatRoute && ChatRoute.has(pid)) return 'secret'; } catch (e) { }
    return 'chat';
  }
  function privacy() {
    try { return !!(window.App && App.disguise && App.disguise()); } catch (e) { return false; }
  }
  function mode(p) { return p === 'secret' ? 'real' : (privacy() ? 'ad' : 'real'); }
  function notifyMode(p) { return p === 'secret' ? 'ad' : (privacy() ? 'ad' : 'real'); }
  function ad(seed) {
    try { return ADS.feedFor(String(seed == null ? Date.now() : seed)); }
    catch (e) { return '🎮 邀请你一起玩'; }
  }
  function seedOf(m) {
    return String((m && (m.id || ((m.from || '') + (m.ts || '')))) || Date.now());
  }
  function text(m, p) {
    if (mode(p) === 'ad') return ad(seedOf(m));
    return (m && (m.text != null ? m.text : m.lastText)) || '';
  }
  function notify(key, seed, title, body, p) {
    p = p || 'chat';
    try {
      if (notifyMode(p) === 'ad') Notifier.notifyAd(key, seed);
      else Notifier.notifyReal(key, seed, title, body);
    } catch (e) { }
  }
  /* 隐私开关拨动 → 重绘聊天列表 / 打开的会话 / 好友空间会话 */
  function refresh() {
    try { if (window.Chat && Chat.__refresh) Chat.__refresh(); } catch (e) { }
    try { if (window.Secret && Secret.__refresh) Secret.__refresh(); } catch (e) { }
  }
  return { place: place, mode: mode, notifyMode: notifyMode, privacy: privacy,
           ad: ad, seedOf: seedOf, text: text, notify: notify, refresh: refresh };
})();
