/* ===================== 通知封装 (v92) =====================
 * 原生环境（APK）：安卓原生通知 + 桌面角标；浏览器：Web Notification。
 *
 * v92 口径：
 *  - 会话在「聊天界面」且未开隐私开关 → 通知栏显示【昵称：内容】真实文案
 *  - 会话在「好友空间」或聊天界面开了隐私开关 → 通知栏永远显示随机营销广告
 *  - 无论前台后台都推通知栏 + 一声提示音 + 震动 + 角标（按「新消息提示音/震动」）
 *  - 打开会话 / 接听或拒绝来电 → 按 key 精确取消通知栏那条，并把角标减回去
 *  - 来电超时未按 → 换成「XX 向你发起语音/视频通话邀请未接听，请回拨」
 * ========================================================== */
window.Notifier = (function () {
  var enabled = true, cap = null, ready = false;
  var alertSound = true, alertVibe = true;
  /* key -> Set(通知 id)。取消某会话通知时只清它自己那几条，角标 = 剩余条数 */
  var pendingByKey = Object.create(null);
  var idByKeySeed = Object.create(null);

  function hash(s) {
    var h = 5381; s = String(s || '');
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h;
  }
  function idFor(seed) { return (hash(seed) % 30000) + 20000; }
  function totalPending() {
    var n = 0;
    Object.keys(pendingByKey).forEach(function (k) { n += pendingByKey[k].length; });
    return n;
  }

  function setAlert(s, v) {
    alertSound = (s !== false); alertVibe = (v !== false);
    try {
      if (window.Net && Net.setAlert) Net.setAlert(alertSound, alertVibe);
      else if (window.DDZNative && DDZNative.wsAlert) DDZNative.wsAlert(alertSound ? 1 : 0, alertVibe ? 1 : 0);
    } catch (e) { }
  }
  function loadCapacitor() {
    if (cap || typeof window.Capacitor === 'undefined') return;
    try {
      var LN = window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;
      if (!LN) return;
      cap = LN;
      LN.requestPermissions().then(function () { ready = true; }).catch(function () { ready = false; });
    } catch (e) { cap = null; }
  }
  function nat() {
    try { return (window.DDZNative && typeof window.DDZNative.notifyMsg === 'function') ? window.DDZNative : null; }
    catch (e) { return null; }
  }
  function setEnabled(v) { enabled = !!v; }
  function isEnabled() { return enabled; }

  function request() {
    loadCapacitor();
    var n = nat();
    if (n) { try { n.startPush(); } catch (e) { } return Promise.resolve(true); }
    if (cap) { try { cap.requestPermissions(); } catch (e) { } return Promise.resolve(true); }
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      return Notification.requestPermission().then(function () { return true; }).catch(function () { return false; });
    }
    return Promise.resolve(true);
  }

  function setBadge(n) {
    var x = nat();
    if (x) { try { x.setBadge(n | 0); } catch (e) { } return; }
    try { if (navigator.setAppBadge) { n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } } catch (e) { }
  }
  function clearBadge() { setBadge(0); }
  function badgeCount() { return totalPending(); }

  /* 真正发一条：title/body 已由调用方决定（真实 or 广告）。
     key 用于之后精确取消；sound/vibe 走「新消息提示音/震动」，前台后台都播。 */
  function emit(key, seed, title, body, sound, vibe) {
    if (!enabled) return;
    var id = idFor(seed);
    var bag = pendingByKey[key] || (pendingByKey[key] = []);
    if (bag.indexOf(id) < 0) bag.push(id);
    var badge = totalPending();
    var x = nat();
    if (x) {
      try {
        if (typeof x.notifyMsgEx === 'function')
          x.notifyMsgEx(title, body, id, badge, sound ? 1 : 0, vibe ? 1 : 0);
        else x.notifyMsg(title, body, id, badge);
        try { x.setBadge(badge); } catch (e2) { }
        return;
      } catch (e) { }
    }
    loadCapacitor();
    if (cap) {
      try {
        cap.schedule({ notifications: [{
          title: title, body: body, id: id,
          schedule: { at: new Date(Date.now() + 100) }, extra: { key: key }
        }] });
        return;
      } catch (e) { }
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification(title, { body: body, tag: String(id) }); } catch (e) { }
    }
  }

  /* 广告：seed 稳定映射，同一条消息永远同一条广告 */
  function notifyAd(key, seed) {
    var ad = ADS.notifyFor(seed || Date.now());
    emit(key, 'ad:' + (seed || Date.now()), ad.title, ad.body, alertSound, alertVibe);
  }
  /* 真实文案：昵称 + 内容。铃震跟广告同一组开关 */
  function notifyReal(key, seed, title, body) {
    emit(key, 'real:' + (seed || Date.now()), title || '新消息', body || '', alertSound, alertVibe);
  }
  /* 向后兼容：老调用方（presence / 邀请 / 自检）仍是「随机广告，后台也发」 */
  function notify(seed) { notifyAd('legacy:' + (seed || Date.now()), seed); }

  /* 按会话 key 取消通知栏那条并把角标减回去（查看消息 / 接听 / 拒绝时调） */
  function cancelByKey(key) {
    var bag = pendingByKey[String(key)];
    if (!bag || !bag.length) { setBadge(totalPending()); return; }
    var x = nat();
    bag.forEach(function (id) {
      if (x && typeof x.cancelNotify === 'function') { try { x.cancelNotify(id); } catch (e) { } }
      else if (cap && cap.cancel) { try { cap.cancel({ notifications: [{ id: id }] }); } catch (e) { } }
      else if (typeof Notification !== 'undefined') { /* Web 端 tag 关闭靠浏览器自动合并 */ }
    });
    delete pendingByKey[String(key)];
    setBadge(totalPending());
    /* 回前台/清角标兜底：老 APK 没有 cancelNotify 桥时，至少角标是准的 */
  }

  /* 来电：会话在聊天界面 → 真实文案；铃震由 call.js 的 ring() 负责，这里静默发通知 */
  function notifyCall(key, mode, nick) {
    if (!enabled) return;
    try {
      if (window.App && App.disguise && App.disguise()) { notifyAd(key, 'call:' + Date.now()); return; }
    } catch (e) { }
    var video = mode === 'video';
    var title = video ? '📹 视频通话邀请' : '📞 语音通话邀请';
    var body = (nick ? String(nick) + ' · ' : '') + (video ? '对方正在邀请视频通话' : '对方正在邀请语音通话');
    emit(key, 'call:' + (key || Date.now()), title, body, false, false);
  }
  /* 超时未接：先撤掉来电那条，再发一条「未接听，请回拨」。
     v95 真 bug 修复：新通知必须登记在【同一个 key】下。以前用 key+':missed'
     另开一个 key，打开会话时 Chat.open() 按会话 key 撤销根本撤不到，
     这条通知会永远留在通知栏（隐私态下就是一条永远消不掉的营销广告）。 */
  function notifyMissed(key, mode, nick) {
    cancelByKey(key);
    var seed = 'missed:' + (key || '') + Date.now();
    /* v93：聊天界面开了隐私 → 未接来电也绝不泄露昵称 / 通话类型，只发广告 */
    try {
      if (window.App && App.disguise && App.disguise()) { notifyAd(key, seed); return; }
    } catch (e) { }
    var video = mode === 'video';
    var who = nick ? String(nick) : '对方';
    var title = video ? '📹 视频通话未接听' : '📞 语音通话未接听';
    var body = who + '向你发起' + (video ? '视频' : '语音') + '通话邀请未接听，请回拨';
    emit(key, seed, title, body, false, false);
  }

  function notifyIfHidden(seed) {
    if (document.visibilityState === 'visible') return;
    notify(seed);
  }
  function onForeground() {
    /* v92：回前台【不清】pendingByKey、也不强行把角标归零。
       角标只跟随「还没被消除的通知」：收到 +1，打开会话 / 接听 / 拒绝按 key 撤销后减回去。
       如果回前台就把记录清光，用户点开会话时 cancelByKey 找不到那批 id，
       通知栏那条会永远留在下拉栏里 —— 正好违反「查看消息后自动消除」。 */
    setBadge(totalPending());
  }
  try {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') onForeground();
    });
  } catch (e) { }

  function startPush() {
    var x = nat();
    if (x) { try { x.startPush(); } catch (e) { } return true; }
    return false;
  }
  function status() {
    var x = nat(), push = 'stopped', perm = 'n/a';
    try { if (x && x.wsState) push = x.wsState() || 'unknown'; } catch (e) { }
    try { if (typeof Notification !== 'undefined') perm = Notification.permission; } catch (e) { }
    return { native: !!x, push: push, perm: perm, enabled: enabled, badge: totalPending() };
  }
  function selfTest() {
    try { request(); } catch (e) { }
    try { startPush(); } catch (e) { }
    notify('selftest:' + Date.now());
    return status();
  }

  return {
    request: request, notify: notify, notifyAd: notifyAd, notifyReal: notifyReal,
    notifyIfHidden: notifyIfHidden, notifyCall: notifyCall, notifyMissed: notifyMissed,
    cancelByKey: cancelByKey,
    setEnabled: setEnabled, isEnabled: isEnabled, setAlert: setAlert,
    setBadge: setBadge, clearBadge: clearBadge, badgeCount: badgeCount,
    startPush: startPush, status: status, selfTest: selfTest,
    /* 自检钩子 */
    __pending: function () { return pendingByKey; }
  };
})();
