/* ===================== 好友空间 =====================
 * 入口：仅「我的」页面连击 UID 5 次（无任何图标 / 按钮 / 菜单入口）
 * 暗号：4 位数字，首次进入时用系统数字键盘设置
 *       之后触发只弹出系统输入法数字键盘，界面无任何 PIN 输入控件，输满 4 位自动进入
 * 支持文字、图片、视频、文件、语音、表情，与主聊天列表完全隔离
 * 「隐私伪装模式」开关只出现在这里，不在「我的」页面
 * 退出：摇一摇 / 锁屏 / 切后台 —— 均在同一次事件内同步收起，解锁后直接进入游戏主界面
 * ================================================== */
window.Secret = (function () {
  var root = null, rooms = [], curRid = null, msgs = [], members = [], pinBuf = '', mode = 'check';
  var tapCount = 0, tapT = null, inp = null, typing = false;
  var lastShake = 0, shakeAcc = { x: 0, y: 0, z: 0 }, motionOn = false;
  var homeSafe = false;
  var rooms = [], peeking = false;   // 是否已经安全回到主界面
  var curOther = null, curMe = null, personList = [], myUids = [];
  /* v121 修正：位置上报默认常开。用户最初要求「按钮不可见、首次给了系统
     位置权限后默认就能上报，不用再开一个开关」。这里不再由任何开关决定，
     冷启动收到 loc:state 回包（无 last）就自动上报一次。 */
  var locOn = true, locLast = null;
  /* v113 F1：位置上报去重。v112 里 loc:report 的确认回包(带 last)会被
     loc:state 处理器再次当成「该上报了」，形成每毫秒一次的上报死循环
     （真 Chromium 实测 4 秒 7897 次 loc:report，服务端每次整库同步写盘）。
     现在：只有状态查询/开关回包(无 last)才触发，且本次页面只报一次。 */
  var locReportedAt = 0, locReportPending = false;
  function reportLocOnce(force) {
    /* 不再看 locOn：默认常开，只要系统给了精确位置权限就上报。 */
    if (locReportPending) return;
    if (!force && Date.now() - locReportedAt < 5 * 60 * 1000) return;
    locReportPending = true;
    locReportedAt = Date.now();
    try { reportLoc(function () { locReportPending = false; }); }
    catch (e) { locReportPending = false; }
  }
  /* v43：点「📍 位置」后弹窗关闭，点击事件穿透到底层会话项的长按菜单，
     于是又弹出「删除该会话 / 多选删除」。用时间闸门屏蔽 1.5 秒。 */
  var suppressSheetUntil = 0;
  function blockSheet(ms) { suppressSheetUntil = Date.now() + (ms || 1500); }
  function sheetBlocked() { return Date.now() < suppressSheetUntil; }

  /* 多选删除：'room' = 选会话，'msg' = 选消息 */
  var sSelMode = null, sSelRooms = new Set(), sSelMsgs = new Set();
  /* 冷启动先读本地缓存，避免界面先闪一下「3」；真值以服务端查询为准 */
  var botLevel = (function () {
    try { return +localStorage.getItem('ddz_botlv') || 3; } catch (e) { return 3; }
  })();
  var LVNAME = { 1: '新手', 2: '普通', 3: '熟练', 4: '高手', 5: '大师' };

  function init() {
    /* 冷启动主动问服务端当前难度 —— 以前只有点按钮才发，重开永远显示本地初值 3 */
    try { Net.send({ t: 'bot:level' }); } catch (e) {}
    /* 进入隐私空间：连击「我的」页 UID / 昵称 5 次（无图标、无按钮，外面看不出来） */
    bindTap(document.getElementById('me-uid'), 5, 900);
    bindTap(document.getElementById('me-nick'), 5, 900);
    /* 「查看对方位置」的开关不再放在「我的」页 —— 那里和进入隐私空间的连击
       是同一个位置（5 次 vs 8 次），容易因为多按几下就误开。
       改到隐私空间左上角「好友空间」这几个字上，连击 8 次才开。 */

    /* 只刷新会话列表，不弹暗号界面（secret:status 会触发输入暗号，不能用于刷新） */
    Net.on('bot:level', function (m) {
      botLevel = m.level || 3;
      try { localStorage.setItem('ddz_botlv', String(botLevel)); } catch (e) {}
      var tip = document.getElementById('s-botlv-tip');
      if (tip) tip.textContent = '当前：' + (LVNAME[botLevel] || botLevel) + ' · 服务器全局生效';
      document.querySelectorAll('.blv').forEach(function (x) { x.classList.toggle('on', +x.dataset.lv === botLevel); });
    });
    /* 对方上线时服务端会推 presence —— 私密列表不像主聊天会自动重画，
       这里收到就静默刷一次，对方上线后自动出现，不用手动刷新。 */
    Net.on('presence', function () {
      if (!document.getElementById('secret-root')) return;
      try { Net.send({ t: 'secret:rooms' }); } catch (e) { }
    });
    Net.on('secret:rooms', function (m) {
      rooms = m.rooms || m.list || [];   /* v78：服务端 rooms 才是会话对象数组 */
      if (pending && !curRid && rooms.length) {
        curRid = rooms[0].rid || rooms[0];
        Net.send({ t: 'secret:send', rid: curRid, msg: pending });
        pending = null; App.toast('已发送');
      }
      if (pending && !curRid) { pending = null; App.toast('会话已失效，请重新进入'); }
      if (root && !typing) renderRooms(rooms);
    });
    /* v40：好友空间会话同样即时刷已读，不用退出重进 */
    Net.on('chat:read', function (m) {
      var ids = ((m && m.ids) || []).map(String);
      if (!ids.length || !document.getElementById('secret-root')) return;
      var ch = false;
      msgs.forEach(function (x) { if (ids.indexOf(String(x.id)) >= 0 && !x.read) { x.read = true; ch = true; } });
      if (ch && typeof renderSMsgs === 'function') renderSMsgs();
    });
    Net.on('friend:list', function (m) {
      if (m.via !== 'secret') return;
      paintSFriends(m.list || [], 'list');
    });
    Net.on('friend:search', function (m) {
      if (!document.getElementById('sfriend-box')) return;
      paintSFriends(m.list || [], 'search');
    });
    Net.on('secret:status', function (m) {
      // peek：只刷新聊天页入口，不弹出暗号界面
      if (peeking) { peeking = false; rooms = m.rooms || []; return; }
      if (m.has) startTyping('check');
      else openSetPin();
    });
    Net.on('secret:ok', function (m) {
      try { var rr=(m.rooms||[])[0]; window.__lastSecretOk = rr && rr.other ? rr.other.pid : null; } catch(e){}
      typing = false; blurInput();
      if (mode === 'set') App.toast('暗号已设置');
      openShell();
      if (m.rooms) renderRooms(m.rooms, true);   /* v90：解锁进入是主动行为，强制画列表 */
      try { if (window.__ddzStartMotion) window.__ddzStartMotion(); } catch (e) { }
    });
    Net.on('secret:bad', function () {
      App.toast(ADS.randomFeed());
      Sfx.warn();
      typing = false; blurInput();
    });
    Net.on('secret:msgs', function (m) {
      msgs = m.list || []; curRid = m.rid;
      /* v82：第一条未读前画分隔线，直接滚到最新 */
      sUnreadDividerId = String(m.firstUnreadId || '');
      curMe = m.me || curMe; curOther = m.other || curOther;
      if (m.myUids) myUids = m.myUids.map(String);
      Net.send({ t: 'secret:presence', inSecret: true });
      renderThread();
      /* v81：用服务端标记已读前给出的第一条未读精确定位 */
      sScrollToUnread(m.firstUnreadId);
    });
    Net.on('secret:read', function (m) {
      var ids = ((m && m.ids) || []).map(String);
      if (!ids.length) return;
      var ch = false;
      msgs.forEach(function (x) { if (ids.indexOf(String(x.id)) >= 0) { x.read = true; ch = true; } });
      if (ch) renderSMsgs();
    });
    Net.on('secret:persons', function (m) {
      personList = m.list || []; curMe = m.me || curMe;
      if (m.myUids) myUids = m.myUids.map(String);
      renderPick();
    });
    Net.on('loc:state', function (m) {
      locOn = !!m.on; locLast = m.last || null;
      /* v113 F1：带 last 的是 loc:report 的确认回包，绝不能再触发上报；
         只有 loc:state 查询 / loc:toggle 的回包才走「本次打开上报一次」。 */
      /* v121：默认常开 —— 冷启动这次查询回包（无 last）即自动上报一次，
         不需要用户去开任何开关。带 last 的是 loc:report 确认回包，绝不重入。 */
      if (!m.last) reportLocOnce(false);
      if (document.getElementById('s-body')) renderRooms(rooms);
      paintOwnerPanel();
    });
    /* v121 第十五轮：上下线记录不再走 6688，统一在聊天「📢 系统通知」里看。 */
    Net.on('loc:res', function (m) { showLoc(m); });
    /* v113 F3：对方关闭位置上报时，服务端主动推一条；把正在显示的
       位置弹窗关掉，避免这边一直看着已经失效的旧坐标。 */
    Net.on('loc:changed', function (m) {
      if (!App.isOwner()) return;   /* 未开启查看功能时不出现任何位置提示 */
      if (m && m.on === false) {
        /* v121 交叉复查真 bug：原来只取 document 第一个 .modal。
           若收藏面板/管理面板在前、位置弹窗在后，真正该关的关不掉，
           旧坐标会一直挂着。改成遍历所有弹窗，只删位置弹窗，跳过收藏。 */
        try {
          document.querySelectorAll('#modal-root .modal, body > .modal').forEach(function (w) {
            if (w.id === 'fav-modal' || /位置与登录记录/.test(w.innerHTML)) return;
            if (/最近一次打开 App 的位置|位置记录|暂时无法查看位置/.test(w.innerHTML)) {
              try { w.remove(); } catch (e) { }
            }
          });
        } catch (e) { }
        App.toast('对方已关闭位置上报');
      }
    });
    Net.on('secret:delmsgs', function (m) {
      if (m.rid !== curRid) return;
      var ids = (m.ids || []).map(String);
      msgs = msgs.filter(function (x) { return ids.indexOf(String(x.id)) < 0; });
      sSelMsgs.clear();
      renderSMsgs();
    });
    Net.on('secret:msg', function (m) {
      /* v90：好友空间来电卡片 —— 一定不能弹窗、不能响来电铃震。
         只强制推【一条随机营销广告】到通知栏（铃震按「新消息提示音/震动」设置），
         并且跟其他消息一样把软件角标 +1；会话里那条真实消息由下面正常入列、
         由服务端 pushSecretRoomsToPid 计未读。Sfx.msg() 也跳过，避免任何响动。 */
      var nm0 = (m && m.msg) || {};
      var isCallAd = !!(m && m.callAd && nm0.kind === 'call' && !isMineMsg(nm0));
      /* v92：会话在好友空间 → 通知栏永远只显示一条随机营销广告，
         不管前台后台；铃震按「新消息提示音/震动」。按 rid 归并成同一 key，
         打开会话时一次性取消。真实内容绝不进通知栏。 */
      try {
        if (m.msg && !isMineMsg(m.msg)) {
          Notifier.notifyAd('secret:' + String(m.rid), 'smsg:' + (m.msg.id || (m.rid + m.msg.ts)));
          /* v97：该会话正开着且页面可见 = 用户已经在看，通知栏/角标立刻自动消除，
             「我的」红点也不该再亮（Q3=A 是「点进好友空间后红点消失」，
             会话都开着了自然早该消失）。铃震已由 emit 播过，不受影响。 */
          var sOpen = false;
          try {
            var sb = document.getElementById('s-msgs');
            sOpen = !!(sb && sb.offsetParent !== null && curRid === m.rid &&
                       document.visibilityState === 'visible');
          } catch (e3) { }
          if (sOpen) {
            try { Notifier.cancelByKey('secret:' + String(m.rid)); } catch (e4) { }
            /* 会话都开着了，Q3=A 的「进好友空间即清红点」也该生效 */
            try { App.setMeDot(false); } catch (e5) { }
          } else {
            /* v93 Q3=A：好友空间来消息 →「我的」tab 亮红点 */
            try { App.setMeDot(true); } catch (e2) { }
          }
        }
      } catch (e) { }
      if (m.rid === curRid) {
        /* 同一条只显示一次：重连/多端在线会重复推，自己发出去的也会被回推一次 */
        var nm = m.msg || {}, dup = false;
        for (var i = msgs.length - 1; i >= 0 && i >= msgs.length - 12; i--) {
          var x = msgs[i]; if (!x) continue;
          if ((nm.id && String(x.id) === String(nm.id)) ||
              (x.ts === nm.ts && x.kind === nm.kind && String(x.from) === String(nm.from))) { dup = true; break; }
        }
        /* v96：服务端在来电超时时会按【同一个 id】重推这条消息（replace:true），
           文案换成「未接听，请回拨」并重新计未读。这里必须替换而不是跳过，
           否则会话里还停留在「正在邀请」、按钮也不会消失。 */
        if (m.replace) {
          var replaced = false;
          msgs.forEach(function (x, i) {
            if (x && nm.id && String(x.id) === String(nm.id)) { msgs[i] = nm; replaced = true; }
          });
          if (!replaced) msgs.push(nm);
          renderSMsgs(); renderThread();
        } else if (!dup) { msgs.push(nm); renderThread(); }
        /* v92：不再立刻 readack —— 气泡滚进可视区才算已读，见 observeSVisible() */
      }
      /* 铃震已由原生 notifyMsgEx 统一播，应用内不再 Sfx.msg，避免双响 */
    });
    /* v90：20 秒没接听（或主叫提前挂断）→ 卡片置灰，不弹任何窗口 */
    Net.on('call:secret-expired', function (m) {
      var hit = false;
      msgs.forEach(function (x) {
        if (x && x.callId && String(x.callId) === String(m && m.callId)) {
          x.callExpired = true; x.callAccepted = !!(m && m.accepted); hit = true;
          /* v96：兜底 —— 即使 replace 包丢了，卡片也要变成未接态、按钮消失 */
          if (m && m.missed) x.callMissed = true;
        }
      });
      if (hit && m && m.rid === curRid) renderSMsgs();
    });
    Net.on('secret:invited', function (m) { Notifier.notifyIfHidden('invite:' + (m.rid || Date.now())); });
    bindPanic();
  }

  /* ---------- 交互保护（防误判切后台） ---------- */
  var _iT = 0, _iLT = 0;
  function markInteract() { _iT = Date.now(); }
  function markInteractLong() { _iLT = Date.now(); _iT = Date.now(); }
  /* 系统文件选择器标记：告诉原生层「这不是切后台，别收起好友空间」。
     没有它，选图时 Activity 走 onPause → 好友空间被收起 → curRid 丢失
     → 回来点发送就报「会话已失效，请重新进入」。 */
  function setPicking(v) {
    try { if (window.DDZNative && DDZNative.setPicking) DDZNative.setPicking(!!v); } catch (e) { }
  }
  function pickSys(id) {
    var el = document.getElementById(id); if (!el) return;
    markInteractLong(); setPicking(true);
    try { el.click(); } catch (e) { setPicking(false); }
    clearTimeout(pickSys._t);
    pickSys._t = setTimeout(function () { setPicking(false); }, 40000);
  }
  function interactBusy() {
    var now = Date.now();
    return (now - _iT) < 2500 || (now - _iLT) < 30000;
  }

  /* ---------- 紧急退出：锁屏 / 切后台 / 摇一摇 ----------
   * 关键：所有收起动作都在事件回调里「同步」完成，不做任何动画/延时，
   * 这样系统截屏与解锁后看到的画面已经是游戏主界面，不会出现收起过程。 */
  function bindPanic() {
    /* 关键修复：点「发送 / 选照片 / 选视频」时，软键盘或系统文件选择器
       弹出会让窗口失焦(blur)或短暂 hidden —— 原来这里会立刻触发紧急退出，
       表现就是「一点发送就直接退出应用」。
       对策：1) 去掉 blur 直接退出的触发；
             2) 输入框获得焦点、或刚点过文件选择时，短时间内不触发紧急退出。 */
    /* 交互保护：短交互(打字/点按钮) 2.5s；长操作(系统文件选择器/录音) 30s。
       选图片/视频会打开系统文件选择器，App 会短暂 hidden，
       若保护窗口太短就会被误判成「切后台」→ 触发紧急退出(甚至最小化)，
       表现就是「一点发送/选图就直接退出应用」。 */
    try {
      document.addEventListener('focusin', function (e) {
        var t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) markInteract();
      }, true);
      document.addEventListener('click', function (e) {
        var t = e.target;
        if (t && t.tagName === 'INPUT' && t.type === 'file') markInteractLong();
        else markInteract();
      }, true);
      document.addEventListener('touchstart', markInteract, { passive: true });
    } catch (e) { }

    function onHide(force) {
      if (!root) return;
      if (!force && interactBusy()) return;      // 正在输入/选文件 → 不退出
      // 1) 同步隐藏：不改 DOM 结构，只置 visibility，确保本帧内渲染结果已是主界面
      try { root.style.visibility = 'hidden'; root.style.display = 'none'; } catch (e) { }
      // 2) 同步移除（含所有可能残留的节点）
      close();
      // 3) 同步回到主界面
      try { App.go('home'); } catch (e) { }
      homeSafe = true;
      /* 4) 不再调用 minimizeApp：
         一旦被误触发（文件选择器/软键盘导致短暂 hidden），它会把整个 App
         推到后台 —— 用户看到的就是「一点发送就退出应用」。
         回到主界面 App.go('home') 已经足够，不需要再把 App 最小化。 */
    }
    function onShow() {
      /* 解锁 / 切回前台：确保是主界面，避免看到「好友空间 → 主界面」的收起过程。
         但有一个例外必须放过：选图片/选视频会打开系统文件选择器，
         App 会短暂 hidden 再回来 —— 这时若无条件收起，好友空间被关掉、
         curRid 丢失，随后点发送就会报「会话不存在」并退回主界面。
         所以：还在选文件/输入的保护窗口内，就不收起。 */
      if (interactBusy()) { homeSafe = false; return; }
      if (root) {
        try { root.style.display = 'none'; root.style.visibility = 'hidden'; } catch (e) { }
        close();
        try { App.go('home'); } catch (e) { }
      }
      homeSafe = false;
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') onHide();
      else onShow();
    });
    /* 不再监听 blur 触发退出：软键盘/文件选择器都会导致 blur */
    window.addEventListener('focus', onShow);
    // 部分 WebView 只派发 freeze / beforeunload，这里一并兜住
    /* 注意：下面这些事件都会把「事件对象」作为第一个参数传进来。
       如果直接写 addEventListener('pause', onHide)，事件对象会被当成
       onHide(force) 的 force 参数 —— 对象是 truthy → 强制退出、绕过保护，
       表现就是「一点发送 / 选照片就退出应用」。必须包一层再调用。 */
    window.addEventListener('freeze', function () { onHide(); });
    window.addEventListener('beforeunload', function () { onHide(); });
    window.addEventListener('pagehide', function () { onHide(); });
    try {
      var AP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
      if (AP && AP.addListener) {
        AP.addListener('appStateChange', function (st) { if (!st || !st.isActive) onHide(); else onShow(); });
        AP.addListener('pause', function () { onHide(); });
        AP.addListener('resume', function () { onShow(); });
      }
    } catch (e) { }

    // 摇一摇：立即回到游戏主界面
    function onMotion(e) {
      if (!root) return;
      var a = e.accelerationIncludingGravity;
      if (!a) return;
      var ax = a.x || 0, ay = a.y || 0, az = a.z || 0;
      if (ax == null && ay == null && az == null) return;
      var dx = Math.abs(ax - shakeAcc.x), dy = Math.abs(ay - shakeAcc.y), dz = Math.abs(az - shakeAcc.z);
      shakeAcc = { x: ax, y: ay, z: az };
      var force = dx + dy + dz;
      var now = Date.now();
      // 阈值放宽到 16，普通幅度摇一下就能触发
      if (force > 16 && now - lastShake > 700) { lastShake = now; panic(); }
    }
    function startMotion() {
      if (motionOn) return;
      if (typeof DeviceMotionEvent === 'undefined') return;
      var need = typeof DeviceMotionEvent.requestPermission === 'function';
      if (need) {
        try {
          DeviceMotionEvent.requestPermission().then(function (r) {
            if (r === 'granted') { window.addEventListener('devicemotion', onMotion); motionOn = true; }
          }).catch(function () { });
        } catch (e) { }
      } else {
        try { window.addEventListener('devicemotion', onMotion); motionOn = true; } catch (e) { }
      }
    }
    // 打开时再试一次（iOS 需要用户手势），并常驻监听
    window.__ddzStartMotion = startMotion;
    startMotion();
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') startMotion();
    });
    /* 兜底：任何一次回到可见，只要好友空间还开着就收掉 */
    window.addEventListener('pageshow', function () {
      if (root) { try { root.style.display = 'none'; } catch (e) { } close(); try { App.go('home'); } catch (e) { } }
    });
    // 桌面端兜底：连按 Esc 也能退出
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') panic(); });
  }

  function panic() {
    if (!root) return;
    try { root.style.display = 'none'; root.style.visibility = 'hidden'; } catch (e) { }
    close();
    try { App.go('home'); } catch (e) { }
    homeSafe = true;
    App.vibeDo(12);
  }

  /* ---------- 无操作 60 秒自动退出到主界面 ---------- */
  var IDLE_MAX = 60, idleLeft = 0, idleTick = null;
  function startIdle() {
    stopIdle();
    idleLeft = IDLE_MAX; paintIdle();
    idleTick = setInterval(function () {
      if (!root) { stopIdle(); return; }
      idleLeft--;
      if (idleLeft <= 0) { stopIdle(); App.toast('长时间无操作，已退出'); panic(); return; }
      paintIdle();
    }, 1000);
  }
  function stopIdle() { clearInterval(idleTick); idleTick = null; }
  function resetIdle() { if (root) idleLeft = IDLE_MAX; }
  function paintIdle() {
    var e = document.getElementById('s-idle');
    if (e) { e.textContent = idleLeft; e.classList.toggle('warn', idleLeft <= 10); }
  }
  function bindIdle() {
    if (!root) return;
    ['touchstart', 'mousedown', 'keydown', 'input', 'click', 'wheel'].forEach(function (ev) {
      root.addEventListener(ev, resetIdle, { passive: true });
    });
  }

  function bindTap(el, n, gap, fn) {
    if (!el) return;
    var c = 0, t = null;
    el.addEventListener('click', function () {
      c++; clearTimeout(t);
      t = setTimeout(function () { c = 0; }, gap);
      if (c >= n) { c = 0; clearTimeout(t); (fn || enter)(); }
    });
  }

  function enter() {
    mode = 'check';
    pinBuf = '';
    Net.send({ t: 'secret:status' });
  }

  function openShell() {
    /* v93 Q3=A：点进好友空间，「我的」红点自动消失。
       Q2=A：角标和通知栏广告仍要打开那条【具体会话】才清，这里不动。 */
    try { App.setMeDot(false); } catch (e) { }
    try { Net.send({ t: 'bot:level' }); } catch (e) {}
    if (root) { root.style.display = ''; root.style.visibility = ''; startIdle(); return; }
    root = document.createElement('div');
    root.className = 'secret'; root.id = 'secret-root';
    // 背景与游戏主界面完全一致（同一张牌桌绿呢），从外面看不出区别
    root.innerHTML = '<div class="felt"></div>' +
      '<div class="shead"><span style="font-size:16px">🔒</span><div class="t">好 友 空 间</div>' +
      '<div class="sp"></div><span class="sidle" id="s-idle">60</span>' +
      '<div class="srefresh" id="s-refresh" title="刷新">🔄</div>' +
      '<div class="x" id="s-x">✕</div></div><div class="body" id="s-body"></div>' +
      '<div class="tagline">本空间内容不出现在主聊天列表 · 摇一摇 / 切后台 立即回到主界面</div>';
    document.getElementById('app').appendChild(root);
    /* v121：位置上报开关不再渲染、不再绑定 —— 默认常开且按钮不可见。 */
    /* 本人专属隐藏开关：连击左上角「好友空间」标题 8 次 → 输 6688 切换
       「查看好友位置」开关（开→关→开…）。看不到任何按钮，别人装的 App
       在任何界面都发现不了；未开启时好友空间里不出现任何「位置」字样。
       进入好友空间仍要先输 4 位暗号，两层互不替代。 */
    var ttl = root.querySelector('.shead .t');
    if (ttl) bindTap(ttl, 8, 1600, function () {
      App.askOwner(function (on) {
        if (on) { openOwnerPanel(); }
        else { closeLocUI(); }
      });
    });
    root.querySelector('#s-x').onclick = function () { close(); try { App.go('home'); } catch (e) { } };
    /* 刷新：重新拉取私密会话列表（对方上线后自动显示，也可手动刷一次） */
    var srf = root.querySelector('#s-refresh');
    if (srf) srf.onclick = function () {
      try { peeking = true; Net.send({ t: 'secret:status' }); } catch (e) { }
      Net.send({ t: 'secret:rooms' });
      App.toast('已刷新');
    };
    Sfx.alarm();
    // 进入私密空间即注册返回手势：左滑 / 右滑直接退出
    Nav.push(function () { close(); try { App.go('home'); } catch (e) { } }, 'secret');
    bindIdle(); startIdle();
    try { if (window.__ddzStartMotion) window.__ddzStartMotion(); } catch (e) { }
  }
  function close() {
    stopIdle();
    exitSSel();
    closeEmoji();
    try { Nav.drop('secret'); } catch (e) { }
    // 连同可能残留的同名节点一起清掉，避免解锁后还看到私密界面
    try {
      var all = document.querySelectorAll('.secret');
      for (var i = 0; i < all.length; i++) if (all[i] !== root) all[i].remove();
    } catch (e) { }
    if (root) { root.remove(); root = null; curRid = null; }
    pinBuf = ''; typing = false; blurInput();
  }

  /* ---------- 系统数字键盘输入 ---------- */
  function ensureInput() {
    if (inp) return inp;
    inp = document.createElement('input');
    inp.type = 'text';
    inp.setAttribute('inputmode', 'numeric');
    inp.setAttribute('pattern', '[0-9]*');
    inp.setAttribute('autocomplete', 'off');
    inp.setAttribute('autocorrect', 'off');
    inp.setAttribute('aria-hidden', 'true');
    inp.id = 'pinpad';
    inp.maxLength = 4;
    document.body.appendChild(inp);
    inp.addEventListener('input', function () {
      var v = (inp.value || '').replace(/\D/g, '').slice(0, 4);
      inp.value = v;
      paintDots();
      if (v.length === 4) {
        pinBuf = v;
        inp.value = '';
        setTimeout(function () { submit(); }, 90);
      }
    });
    inp.addEventListener('blur', function () {
      setTimeout(function () {
        if (typing && document.activeElement !== inp) { typing = false; pinBuf = ''; paintDots(); }
      }, 260);
    });
    return inp;
  }
  function startTyping(m) {
    mode = m || 'check';
    pinBuf = '';
    typing = true;
    paintDots();
    var el = ensureInput();
    el.value = '';
    setTimeout(function () { try { el.focus(); } catch (e) { } }, 60);
    if (!isMobile()) setTimeout(function () { try { el.focus(); } catch (e) { } }, 300);
  }
  function blurInput() { if (inp) { try { inp.blur(); inp.value = ''; } catch (e) { } } paintDots(); }
  function isMobile() { return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || ''); }

  function openSetPin() {
    mode = 'set';
    openShell();
    var b = document.getElementById('s-body'); if (!b) return;
    b.innerHTML = '<div style="text-align:center;padding:22px 10px 8px;color:#8b7fd4;font-size:13px">首次进入好友空间，请设置 4 位暗号</div>' +
      '<div class="dots" id="s-dots"><i></i><i></i><i></i><i></i></div>' +
      '<div style="text-align:center;color:#5c6b66;font-size:11px;margin-top:8px">请只使用数字</div>' +
      '<div style="padding:16px 40px"><button class="btn ghost" id="s-cancel">取消</button></div>';
    b.querySelector('#s-cancel').onclick = function () { close(); };
    startTyping('set');
  }

  function paintDots() {
    var d = document.getElementById('s-dots'); if (!d) return;
    d.querySelectorAll('i').forEach(function (i, n) { i.classList.toggle('on', n < pinBuf.length); });
  }
  function submit() {
    if (mode === 'set') Net.send({ t: 'secret:setpin', pin: pinBuf });
    else Net.send({ t: 'secret:unlock', pin: pinBuf });
    pinBuf = '';
  }

  /* ---------- 会话列表（含隐私伪装开关） ---------- */
  /* ---------------- 隐私空间好友 ----------------
   * 与主界面好友完全隔离：主界面看不到这里的好友，这里也看不到主界面的。 */
  function openSFriends() {
    Net.send({ t: 'friend:list', via: 'secret' });
    var box = document.createElement('div');
    box.className = 'modal'; box.id = 'sfriend-box';
    /* 跟主界面好友一致：一行紧凑的添加条 + 下面的好友列表，同一个弹窗内搞定 */
    box.innerHTML = '<div class="box frbox" style="max-width:340px">' +
      '<h3>隐私好友</h3>' +
      '<div class="fr-addrow">' +
      '<input id="sfr-q" placeholder="输入 UID 或昵称" inputmode="text" autocomplete="off">' +
      '<button class="btn ghost" id="sfr-paste" style="flex:0 0 44px;padding:0">📋</button>' +
      '<button class="btn jade" id="sfr-add">添加</button></div>' +
      '<div class="fr-list" id="sfr-list"><div class="fr-empty">加载中…</div></div>' +
      '<div class="row" style="margin-top:10px"><button class="btn ghost" id="sfr-close">关闭</button></div></div>';
    document.body.appendChild(box);
    box.querySelector('#sfr-close').onclick = function () { box.remove(); };
    /* v40：粘贴 UID。body 上的 user-select:none 会让 Android WebView 连输入框
       一起禁掉长按菜单，CSS 已放开；这里再给一个显式按钮兜底（clipboard API
       在非 https 下不可用，失败就引导长按）。 */
    var pb = box.querySelector('#sfr-paste');
    if (pb) pb.onclick = function () {
      var inp = box.querySelector('#sfr-q');
      var fill = function (t) {
        if (t && t.trim()) { inp.value = t.trim(); inp.focus(); App.toast('已粘贴'); }
        else { App.toast('剪贴板是空的，可长按输入框选「粘贴」'); inp.focus(); }
      };
      /* v63：http 页面 navigator.clipboard.readText 通常不可用，
         优先读 App 内部剪贴板（由聊天页「复制对方 UID」写入）。 */
      if (window.DDZPaste) window.DDZPaste(fill);
      else fill('');
    };
    box.querySelector('#sfr-add').onclick = function () {
      var q = (box.querySelector('#sfr-q').value || '').trim();
      if (!q) { App.toast('请输入 UID 或昵称'); return; }
      Net.send({ t: 'friend:add', via: 'secret', q: q });
      box.querySelector('#sfr-q').value = '';
    };
    box.onclick = function (e) { if (e.target === box) box.remove(); };
  }

  function paintSFriends(list, mode) {
    var box = document.getElementById('sfriend-box'); if (!box) return;
    var el = box.querySelector('#sfr-list'); if (!el) return;
    if (!list || !list.length) {
      el.innerHTML = '<div class="fr-empty">' + (mode === 'search' ? '没找到这个玩家' : '还没有隐私好友') + '</div>';
      return;
    }
    el.innerHTML = list.map(function (f) {
      return '<div class="fr-item' + (f.online ? '' : ' off') + '" data-pid="' + f.pid + '"' +
        (mode === 'search' ? ' data-add="1"' : '') + '>' +
        '<div class="a">' + Avatar.svg(f.avatar, 36) + '</div>' +
        '<div class="m"><div class="n">' + esc(f.nick || '好友') + '</div>' +
        '<div class="u">' + esc(f.uid || f.pid) + '</div></div>' +
        '<span class="st">' + (f.online ? '在线' : '离线') + '</span>' +
        (mode === 'search' ? '<button class="del" data-act="add">添加</button>'
                           : '<button class="del" data-act="del">删除</button>') +
        '</div>';
    }).join('');
    el.querySelectorAll('.fr-item').forEach(function (it) {
      var pid = it.dataset.pid;
      var b = it.querySelector('[data-act]');
      if (b) b.onclick = function (e) {
        e.stopPropagation();
        if (b.dataset.act === 'add') Net.send({ t: 'friend:add', via: 'secret', pid: pid });
        else App.confirm('移除隐私好友？', '仅从隐私好友列表移除', function () {
          Net.send({ t: 'friend:del', via: 'secret', pid: pid });
        });
      };
      it.onclick = function () {
        if (it.dataset.add) return;
        box.remove();
        try { Net.send({ t: 'secret:open', pid: pid }); } catch (e) { }
        App.toast('已在私密会话列表中');
      };
    });
  }
  function ridOfMe(pid) {
    var me = '';
    try { me = (App.me() && (App.me().pid || App.me().uid)) || ''; } catch (e) { }
    return 'sk_' + [String(me), String(pid)].sort().join('_');
  }

  /* v90 全功能矩阵扫出的真 bug：服务端推 secret:rooms / loc:state 时
     会无条件重绘整个 #s-body（会话列表），把刚打开的会话视图整片冲掉 ——
     表现是「点进好友空间会话，消息区是空的 / 一闪就退回列表」。
     被动推送一律不重绘列表；只有用户主动返回列表 / 解锁进入时才强制重绘。 */
  function renderRooms(list, force) {
    rooms = list || [];
    var b = document.getElementById('s-body'); if (!b) return;
    if (!force && document.getElementById('s-msgs')) return;
    var head =
      /* 机器人难度：设完在服务端生效，所有人面对的机器人水平一致 */
      '<div class="srow">' +
      '<div><div style="font-size:13px">机器人难度</div>' +
      '<div style="font-size:10px;color:#5c6b66;margin-top:2px" id="s-botlv-tip">当前：' +
      (LVNAME[botLevel] || '熟练') + ' · 服务器全局生效</div></div>' +
      '<div style="display:flex;gap:4px">' + [1, 2, 3, 4, 5].map(function (n) {
        return '<button class="blv' + (n === botLevel ? ' on' : '') + '" data-lv="' + n + '">' + n + '</button>';
      }).join('') + '</div></div>' +
      '<div class="srow">' +
      '<div><div style="font-size:13px">隐私伪装模式</div>' +
      '<div style="font-size:10px;color:#5c6b66;margin-top:2px">开启后通知栏、会话列表、会话内全部显示「邀请你开局」（含文字/图片/视频/文件/表情/语音）</div></div>' +
      '<button class="sw' + (App.disguise() ? ' on' : '') + '" id="s-disguise"><i></i></button></div>' +
      /* 收藏入口只在好友空间，主界面任何地方都没有 */
      '<div class="slist-hd"><span>私密会话</span>' +
      '<button id="s-fav">⭐ 收藏</button>' +
      '<button id="s-friends">👥 好友</button>' +
      '<button id="s-manage">管理</button></div>';
    if (!rooms.length) {
      b.innerHTML = head +
        '<div style="text-align:center;padding:30px 20px;color:#5c6b66;font-size:12px;line-height:2">' +
        '还没有私密会话<br>点下方按钮，挑一位好友<br>和他单独建一个空间</div>' + pickFoot();
    } else {
      b.innerHTML = head + rooms.map(function (r) {
        var last = r.last ? lastText(r.last) : '（暂无消息）';
        var nm = (r.other && r.other.nick) || '好友';
        var spick = sSelMode === 'room'
          ? '<div class="pick' + (sSelRooms.has(r.rid) ? ' on' : '') + '" data-spick="' + r.rid + '"></div>'
          : '';
        return '<div class="sitem' + (sSelRooms.has(r.rid) ? ' picked' : '') + '" data-rid="' + r.rid + '">' +
          spick +
          '<div class="a">' + Avatar.svg(r.other && r.other.avatar, 42) + '</div>' +
          '<div style="flex:1;min-width:0"><div style="font-size:13px">' + esc(nm) +
          (r.test ? '<span class="fix" style="background:#2b6cb0">🧪 测试</span>'
                  : '<span class="fix">固定身份</span>') + '</div>' +
          '<div style="font-size:11px;color:#5c6b66;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(last) + '</div></div>' +
          (r.unread ? '<div class="badge">' + r.unread + '</div>' : '') + '</div>';
      }).join('') + pickFoot();
      b.querySelectorAll('[data-spick]').forEach(function (bt) {
        bt.onclick = function (e) { e.stopPropagation(); toggleRoom(bt.dataset.spick); };
      });
      b.querySelectorAll('.sitem').forEach(function (el) {
        el.onclick = function () {
          /* 长按刚弹过菜单，随后的合成 click 不再顺便进会话 */
          if (longPressFired()) return;
          if (sSelMode === 'room') { toggleRoom(el.dataset.rid); return; }
          openThread(el.dataset.rid);
        };
        longPress(el, function () {
          if (sheetBlocked()) return;
          var rid = el.dataset.rid;
          var r = rooms.filter(function (x) { return x.rid === rid; })[0] || {};
          var nm = (r.other && r.other.nick) || '好友';
          App.sheet([
            ['🗑 删除该会话', function () {
              App.confirm('删除与「' + esc(nm) + '」的私密会话？', '只在你这边删除，对方仍能看到', function () {
                Net.send({ t: 'secret:hide', rid: rid });
                App.toast('已删除');
              });
            }],
            ['☑️ 多选删除', function () { enterRoomSel(rid); }]
          ]);
        });
      });
      paintRoomSel();
      /* 顶部「管理」：一键进入多选删除，不必靠长按才发现 */
      var sf = b.querySelector('#s-fav');
      if (sf) sf.onclick = function () { favCurKind = ''; openFav(''); };
      var sb = b.querySelector('#s-manage');
      if (sb) {
        sb.textContent = sSelMode === 'room' ? '完成' : '管理';
        sb.onclick = function () { if (sSelMode === 'room') exitSel(); else enterRoomSel(); };
      }
      /* 隐私空间好友：独立的一套，绝不会出现在主界面好友列表里 */
      var sf = b.querySelector('#s-friends');
      if (sf) sf.onclick = openSFriends;
    }
    b.querySelectorAll('.blv').forEach(function (btn) {
      btn.onclick = function () {
        var n = +btn.dataset.lv;
        botLevel = n;
        Net.send({ t: 'bot:setlevel', level: n });
        var tip = b.querySelector('#s-botlv-tip');
        if (tip) tip.textContent = '当前：' + (LVNAME[n] || n) + ' · 服务器全局生效';
        b.querySelectorAll('.blv').forEach(function (x) { x.classList.toggle('on', +x.dataset.lv === n); });
      };
    });
    var dg = b.querySelector('#s-disguise');
    if (dg) dg.onclick = function () {
      var v = !App.disguise();
      if (App.setDisguise) App.setDisguise(v);
      dg.classList.toggle('on', v);
      /* 主聊天输入框的提示语也要跟着变，否则「说点什么…」会暴露在聊天 */
      try { if (window.Chat && Chat.__syncDisguise) Chat.__syncDisguise(); } catch (e) { }
      Sfx.click();
      App.toast(v ? '隐私伪装已开启：会话内容全部显示为打牌邀请' : '隐私伪装已关闭：显示真实内容');
    };
    var np = b.querySelector('#s-new');
    if (np) np.onclick = function () { Net.send({ t: 'secret:persons' }); };
    var pp = b.querySelector('#s-pin');
    if (pp) pp.onclick = function () {
      mode = 'set'; pinBuf = ''; typing = true;
      App.toast('请输入新的 4 位暗号'); startTyping('set');
    };

  }
  /* v121：6688 开关关闭时，把界面上所有与位置相关的痕迹收干净
     （管理面板、位置弹窗、⋯ 菜单里的位置项、列表里的位置按钮都已不渲染）。
     重渲染当前会话框 / 列表，保证立刻生效，不用退出好友空间。 */
  function closeLocUI() {
    if (ownerBox) { try { ownerBox.remove(); } catch (e) { } ownerBox = null; }
    /* v121 第七轮：关掉 6688 开关时，导出弹窗一起收掉，
       保证未激活状态下好友空间没有任何导出入口。 */
    try { var exm = document.getElementById('export-modal'); if (exm) exm.remove(); } catch (e) { }
    try {
      document.querySelectorAll('#modal-root .modal, body > .modal').forEach(function (w) {
        if (w.id === 'fav-modal') return;  /* 收藏里的位置分类按你选的「不管」保留 */
        if (/<h3>[^<]*(📍|位置与登录记录)/.test(w.innerHTML)) { try { w.remove(); } catch (e) { } }
      });
    } catch (e) { }
    try { if (curRid) renderSMsgs(); else renderRooms(rooms); } catch (e) { }
  }

  /* ---------- v41 管理面板：位置信息（第十五轮起只管位置） ---------- */
  var ownerBox = null;
  function openOwnerPanel() {
    if (!App.isOwner()) return;   /* 只有输对 6688 之后才有这个面板与导出按钮 */
    if (ownerBox) { try { ownerBox.remove(); } catch (e) { } ownerBox = null; }
    /* v121 第十五轮：6688 只是「查看好友位置」的界面开关，与上下线无关。
       所有用户的上线下线消息一律在聊天界面的「📢 系统通知」会话里看，
       这里不再有上下线记录区块，也不再请求任何上下线记录。 */
    Net.send({ t: 'loc:state' });
    var w = document.createElement('div');
    w.className = 'modal';
    w.innerHTML = '<div class="box" style="max-width:380px;text-align:center">' +
      '<h3>位置信息</h3>' +
      '<div class="rowset" id="op-loc" style="cursor:default;text-align:left">📍 位置上报' +
      '<span id="op-locst" style="margin-left:auto;font-size:11px;color:#5c6b66">查询中…</span></div>' +
      '<div class="rowset" id="op-export" style="cursor:pointer;text-align:left;margin-top:8px;border-top:1px solid rgba(255,217,122,.22);padding-top:10px">' +
      '⬇ 导出全部数据<span style="margin-left:auto;font-size:11px;color:var(--gold)">需管理员密码</span></div>' +
      '<div class="row" style="margin-top:12px"><button class="btn ghost" id="op-refresh">🔄 刷新</button>' +
      '<button class="btn ghost" id="op-close">关闭</button></div></div>';
    var host = document.getElementById('modal-root');
    (host || document.body).appendChild(w);
    ownerBox = w;
    /* v121：位置上报默认常开、无需操作，这里只展示状态，不再是可点开关。 */
    w.querySelector('#op-loc').style.cursor = 'default';
    w.querySelector('#op-refresh').onclick = function () {
      Net.send({ t: 'loc:state' });
      App.toast('已刷新');
    };
    w.querySelector('#op-close').onclick = function () { w.remove(); ownerBox = null; };
    var exb = w.querySelector('#op-export');
    if (exb) exb.onclick = function () { openExport(); };
    w.onclick = function (e) { if (e.target === w) { w.remove(); ownerBox = null; } };
    paintOwnerPanel();
  }

  /* v121 第七轮：软件内导出全部数据（收藏 + 所有用户历史位置）。
     入口只在「输入 6688 之后」的管理面板里；密码由用户现场输入，
     前端不内置、不缓存。输对后先换一次性票据，下载 URL 里不含密码。 */
  function openExport() {
    if (!App.isOwner()) return;
    var m = App.modal(
      '<h3>⬇ 导出全部数据</h3>' +
      '<p style="font-size:12px;color:var(--sub);line-height:1.6;margin:6px 0 10px">' +
      '将导出所有用户的收藏，以及每个人每次上报的位置。<br>请输入管理员密码。</p>' +
      '<input id="ex-key" type="password" placeholder="管理员密码" ' +
      'style="width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;' +
      'border:1px solid rgba(255,217,122,.35);background:rgba(0,0,0,.28);color:#fff;font-size:14px">' +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn ghost" id="ex-cancel">取消</button>' +
      '<button class="btn" id="ex-go">导出并保存</button></div>');
    var el = m.el; el.id = 'export-modal';
    el.querySelector('#ex-cancel').onclick = function () { m.close(); };
    el.querySelector('#ex-go').onclick = function () {
      var key = String((el.querySelector('#ex-key') || {}).value || '').trim();
      if (!key) { App.toast('请输入管理员密码'); return; }
      var tok = '';
      try { tok = (JSON.parse(localStorage.getItem('ddz_auth') || '{}') || {}).token || ''; } catch (e) { }
      if (!tok) { App.toast('登录状态已失效，请重进'); return; }
      Net.api('/api/export/prepare', { token: tok, key: key }).then(function (r) {
        if (!r || !r.ticket) { App.toast((r && r.err) || '密码不正确'); return; }
        m.close();
        var u = Net.abs('/api/export/all?ticket=' + encodeURIComponent(r.ticket));
        try { App.saveToDevice(u, 'ddz-all.tar.gz'); }
        catch (e) { App.toast('保存失败：' + (e.message || '')); }
      })['catch'](function () { App.toast('密码不正确或登录已失效'); });
    };
  }
  function paintOwnerPanel() {
    if (!ownerBox || !document.body.contains(ownerBox)) { ownerBox = null; return; }
    /* v121 第十五轮：面板只剩「位置上报状态」，上下线记录已移到系统通知会话。 */
    var st = ownerBox.querySelector('#op-locst');
    if (st) {
      st.textContent = '已开启 · 默认常开，无需操作';
      st.style.color = locOn ? 'var(--gold)' : '#5c6b66';
    }
  }

  /* v121：已删除位置上报的手动启闭开关（标题栏圆点 + 长按切换）。
     默认常开、按钮不可见，用户首次给了系统位置权限后即自动上报，
     不需要也不存在「再开一个开关」这回事。 */

  function pickFoot() {
    return '<div style="padding:12px 40px 4px"><button class="btn" id="s-new">＋ 和一位好友建私密空间</button></div>' +
      '<div style="padding:0 40px 10px"><button class="btn ghost" id="s-pin">修改暗号</button></div>';
  }

  function reportLoc(done) {
    var settled = false;
    function finish() { if (!settled) { settled = true; done && done(); } }
    if (!navigator.geolocation) { App.toast('本设备不支持定位'); finish(); return; }
    function ok(pos) {
      Net.send({ t: 'loc:report', lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy || 0 });
      Net.send({ t: 'loc:perm', fine: true, why: '' });
      finish();
    }
    function whyOf(e) {
      return e && e.code === 1 ? '用户拒绝了定位权限' :
             e && e.code === 2 ? '定位不可用（关闭了 GPS / 网络定位）' :
             e && e.code === 3 ? '定位超时' : '未知错误';
    }
    /* v40：只给了「大致位置」的手机，enableHighAccuracy:true 会一直失败/超时，
       于是「明明允许了权限却从来没上报过」。先高精度，失败自动降级再试一次。 */
    navigator.geolocation.getCurrentPosition(ok, function (e1) {
      navigator.geolocation.getCurrentPosition(ok, function (e2) {
        Net.send({ t: 'loc:perm', fine: false, why: whyOf(e1) + '；降级重试仍失败：' + whyOf(e2) });
        App.toast('定位失败：' + whyOf(e2));
        finish();
      }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  }

  /* v114 定夺 10=A：高德 URI 保留，另给「复制经纬度」兜底。
     没装高德 / 海外打不开 URI 时，用户仍能把坐标粘到任意地图里。
     Capacitor 页面是 https://localhost 安全上下文，clipboard API 可用；
     浏览器 http 环境降级到 execCommand('copy')，再不行就把坐标直接 toast 出来。 */
  function legacyCopy(str, tip) {
    try {
      var ta = document.createElement('textarea');
      ta.value = str; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.focus(); ta.select();
      var okc = document.execCommand('copy');
      document.body.removeChild(ta);
      App.toast(okc ? tip : '复制失败，请手动记下：' + str);
    } catch (e) { App.toast('复制失败，请手动记下：' + str); }
  }
  function copyText(str, tip) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(str).then(function () { App.toast(tip); },
                                                function () { legacyCopy(str, tip); });
        return;
      }
    } catch (e) { }
    legacyCopy(str, tip);
  }

  /* ---------- 查看对方位置 ---------- */
  function viewLoc() {
    if (!App.isOwner()) return;
    if (!curOther || !curOther.pid) return;
    Net.send({ t: 'loc:get', pid: curOther.pid });
  }
  function showLoc(m) {
    if (!App.isOwner()) return;
    blockSheet(2200);
    if (!m.ok) {
      /* 不只甩一句「对方未上传位置」，把能查到的原因和排查项都列出来 */
      var hints = m.hints || [];
      /* v121 交叉复查：失败态文字很长，横屏 844×390 下会把「知道了」按钮
         顶到屏幕外（实测按钮 bottom=411 > 屏幕 390）。把长内容单独做成
         限高滚动区，按钮留在外面，保证任何分辨率下都直接可点。 */
      var h = '<h3>📍 暂时无法查看位置</h3>' +
        '<div style="max-height:46vh;overflow-y:auto;overscroll-behavior:contain;text-align:left">' +
        '<p style="line-height:1.9;font-size:12px;text-align:left">' +
        '<b style="color:#ffd7d7">' + App.esc(m.err || '对方未上传位置') + '</b><br>' +
        (m.reason ? App.esc(m.reason) + '<br>' : '') +
        (m.lastAt ? '上次上报：' + new Date(m.lastAt).toLocaleString() + '<br>' : '从未成功上报过<br>') +
        '<span style="color:#5c6b66">可能原因：</span></p>' +
        '<ul style="text-align:left;font-size:12px;line-height:1.9;padding-left:18px;margin:0 0 10px">' +
        hints.map(function (x) { return '<li>' + App.esc(x) + '</li>'; }).join('') + '</ul>' +
        '<p style="font-size:11px;color:#5c6b66;text-align:left">注：安卓无法在安装时强制授权，' +
        '但 v37 起对方若不授予「精确位置」权限，App 会停在授权引导页无法使用。</p>' +
        '</div>' +
        '<div class="row" style="margin-top:10px"><button class="btn ghost" id="lc-close2">知道了</button></div>';
      App.modal(h, [{ sel: '#lc-close2', fn: null }]);
      return;
    }
    var t = new Date(m.loc.ts);
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    var ts = (t.getMonth() + 1) + '月' + t.getDate() + '日 ' + pad(t.getHours()) + ':' + pad(t.getMinutes());
    var url = 'https://uri.amap.com/marker?position=' + m.loc.lng + ',' + m.loc.lat +
      '&name=' + encodeURIComponent(m.nick + ' 在此（' + ts + '）');
    App.modal(
      '<h3>📍 ' + App.esc(m.nick) + '</h3>' +
      '<p style="line-height:1.9;font-size:12px;text-align:left">' +
      '最近一次打开 App 的位置<br>' +
      '<b style="font-size:15px;color:var(--gold)">' + ts + '</b><br>' +
      '精度约 ' + Math.round(m.loc.acc || 0) + ' 米<br>' +
      '<span style="color:#5c6b66;font-size:11px">对方已授权上报，非实时持续定位</span>' +
      '</p>' +
      '<div class="row"><button class="btn ghost" id="lc-no">关闭</button>' +
      '<button class="btn ghost" id="lc-h">历次记录</button>' +
      '<button class="btn ghost" id="lc-copy">复制经纬度</button>' +
      '<button class="btn" id="lc-map">地图查看</button></div>' +
      '<div style="text-align:center;margin-top:8px"><span id="lc-fav" style="font-size:12px;color:var(--gold);cursor:pointer">⭐ 收藏这个位置</span></div>',
      [{ sel: '#lc-no', fn: null },
       { sel: '#lc-h', fn: function () { setTimeout(function () { openLocHist(curOther && curOther.pid); }, 120); } },
       { sel: '#lc-copy', fn: function () { copyText(m.loc.lng + ',' + m.loc.lat, '已复制经纬度'); } },
       { sel: '#lc-map', fn: function () { window.open(url, '_blank'); } }]);
    var fw = document.getElementById('lc-fav');
    if (fw) fw.onclick = function () {
      favAdd({ loc: { lat: m.loc.lat, lng: m.loc.lng, acc: m.loc.acc, ts: m.loc.ts },
        fromName: m.nick || '', text: m.nick + ' 的位置' });
    };
  }

  /* ---------- 收藏（只在好友空间有，主界面任何地方都不出现） ----------
     把文字 / 图片 / 视频 / 文件 / 语音 / 位置 分类存到服务器，按时间倒序。 */
  var FAV_KINDS = { text: '文字', image: '图片', video: '视频', file: '文件', voice: '语音', loc: '位置', sticker: '表情' };
  function favKindOf(m) {
    if (!m) return 'text';
    if (m.loc) return 'loc';
    if (m.file && m.file.kind === 'image') return 'image';
    if (m.file && m.file.kind === 'video') return 'video';
    if (m.file && m.file.kind === 'voice') return 'voice';
    if (m.file) return 'file';
    if (m.sticker) return 'sticker';
    return 'text';
  }
  function favAdd(m) {
    if (!m) { App.toast('这条不能收藏'); return; }
    var k = favKindOf(m);
    Net.send({ t: 'fav:add', kind: k, item: {
      text: m.text || '', sticker: m.sticker || null,
      file: m.file || null, loc: m.loc || null,
      fromName: m.fromName || '', fromPid: m.fromPid || '', ts0: m.ts || Date.now()
    } });
    App.toast('已收藏（' + (FAV_KINDS[k] || '内容') + '）');
  }
  function openFav(kind) {
    favCurKind = kind || '';   /* 修：原来不设，重新打开面板会沿用上一次的分类 */
    favShown = 120;            /* 修：重新打开回到第一页 */
    favLast = null;
    Net.send({ t: 'fav:list', kind: favCurKind });
  }
  var favShown = 120, favLast = null;   /* 收藏分页：不再静默丢掉 120 条之后的 */
  function renderFav(m) {
    /* 修①：删除/清空回包带 toast，原来没读，用户点了没有任何反馈 */
    if (m && m.toast) App.toast(m.toast);
    favLast = Object.assign({}, m);   /* 留给「加载更多」重绘 */
    /* 修②：App.modal 是纯 append，每次 fav:list 都新建面板 → 点分类/删除/清空
       会叠出第二个甚至第三个收藏弹窗，事件还绑在旧弹窗上。先关掉旧的。 */
    try { var old = document.getElementById('fav-modal'); if (old) old.remove(); } catch (e) { }
    var list = m.list || [];
    /* 修③：分类标签要用「全量」统计，不能用当前筛选后的 list，
       否则切到「文字」后标签栏只剩全部/文字，再也切不回图片、文件、位置。 */
    var kinds = m.counts || {};
    if (!m.counts) { kinds = {}; list.forEach(function (x) { kinds[x.kind] = (kinds[x.kind] || 0) + 1; }); }
    var total = (typeof m.count === 'number') ? m.count :
      Object.keys(kinds).reduce(function (s, k) { return s + kinds[k]; }, 0);
    if (!total) {
      var em = App.modal('<h3>⭐ 我的收藏</h3><p style="font-size:12px;color:var(--sub)">还没有收藏内容<br>长按好友空间里的消息即可收藏</p>' +
        '<div class="row"><button class="btn" id="fv-x">关闭</button></div>', [{ sel: '#fv-x', fn: null }]);
      if (em && em.el) em.el.id = 'fav-modal';
      return;
    }
    var tabs = '<div class="sp-tabs" style="margin-bottom:8px">' +
      '<span class="sp-tab' + (!favCurKind ? ' on' : '') + '" data-fk="">全部 ' + total + '</span>' +
      Object.keys(kinds).map(function (k) {
        /* v121 再复查：k 直接拼进 innerHTML，服务端虽已加白名单，前端仍转义双保险。
           实测过塞 '<img src=x onerror=...>' 会真的执行脚本。 */
        var ek = App.esc(k);
        return '<span class="sp-tab' + (favCurKind === k ? ' on' : '') + '" data-fk="' + ek + '">' +
          (FAV_KINDS[k] || ek) + ' ' + kinds[k] + '</span>';
      }).join('') + '</div>';
    var items = list.filter(function (x) { return !favCurKind || x.kind === favCurKind; });
    /* v121 再复查：原来 slice(0,120) 静默丢掉后面的收藏，141 条只显示 120 条且无提示。
       改成「显示前 N 条 + 明确条数 + 加载更多」，既不卡 DOM 也不丢内容。 */
    var shown = items.slice(0, favShown);
    var moreHtml = items.length > shown.length
      ? '<div style="text-align:center;padding:10px 0;font-size:12px;color:var(--sub)">' +
        '共 ' + items.length + ' 条，已显示 ' + shown.length + ' 条<br>' +
        '<span id="fv-more" style="color:var(--gold);cursor:pointer;font-size:13px">加载更多 ↓</span></div>'
      : '';
    var body = shown.map(function (x) {
      var t = new Date(x.ts);
      var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
      var ts = (t.getMonth() + 1) + '/' + t.getDate() + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes());
      /* 收藏要能「一眼看出是什么」：图片给缩略图、视频给封面卡、文件给图标卡。
         之前只认 x.file，字段对不上就落到 '(空)'，看着像收藏丢了。 */
      var f = x.file || {};
      var furl = App.esc(f.url || f.src || x.url || x.src || '');
      var fname = App.esc(f.name || x.name || x.fileName || '文件');
      var fext = (fname.split('.').pop() || '').toLowerCase();
      var inner = '';
      if (x.kind === 'image' && furl) {
        inner = '<img class="favthumb" src="' + furl + '" alt="图片" onerror="this.remove()">';
      } else if (x.kind === 'video') {
        inner = '<div class="favcard"><div class="favprev">🎬<span class="favplay">▶</span></div>' +
                '<div class="favmeta">视频 · ' + fname + '</div></div>';
      } else if (x.kind === 'voice') {
        inner = '<div class="favcard"><div class="favprev favaudio">🔊</div><div class="favmeta">短语音' +
                (x.dur ? ' · ' + Math.round(x.dur / 1000) + '″' : '') + '</div></div>';
      } else if (x.kind === 'file') {
        var ic = /pdf/.test(fext) ? '📕' : /(zip|rar|7z)/.test(fext) ? '🗜' :
                 /(doc|docx|txt)/.test(fext) ? '📄' : /(xls|csv)/.test(fext) ? '📊' : '📎';
        inner = '<div class="favcard"><div class="favprev favfile">' + ic + '</div>' +
                '<div class="favmeta">' + fname + (f.size ? ' · ' + sz(f.size) : '') + '</div></div>';
      } else if (x.kind === 'image') {
        inner = '<div class="favcard"><div class="favprev">🖼</div><div class="favmeta">图片' + (fname ? ' · ' + fname : '') + '</div></div>';
      } else if (x.kind === 'loc' && x.loc) {
        inner = '<div class="favcard"><div class="favprev favloc">📍</div><div class="favmeta">' +
                Number(x.loc.lat).toFixed(5) + ', ' + Number(x.loc.lng).toFixed(5) + '</div></div>';
      } else if (x.kind === 'sticker') {
        inner = '<span style="font-size:26px">' + App.esc(x.sticker || '') + '</span>';
      } else {
        inner = App.esc(x.text || '(空消息)');
      }
      return '<div class="favrow" data-fid="' + x.id + '" style="border-bottom:1px solid rgba(255,255,255,.08);padding:8px 4px">' +
        '<div style="display:flex;justify-content:space-between;font-size:10px;color:var(--sub)">' +
        '<span>' + (FAV_KINDS[x.kind] || App.esc(x.kind)) + '</span><span>' + ts + '</span></div>' +
        '<div style="font-size:13px;margin-top:4px;word-break:break-all">' + inner + '</div>' +
        '<div style="text-align:right;margin-top:4px"><span class="favdel" data-fdel="' + x.id + '" style="font-size:11px;color:#e08a8a;cursor:pointer">删除</span></div>' +
        '</div>';
    }).join('');
    var mm = App.modal('<h3>⭐ 我的收藏</h3>' + tabs +
      '<div style="max-height:46vh;overflow:auto;text-align:left">' + (body || '<p style="font-size:12px;color:var(--sub)">该分类暂无内容</p>') + '</div>' +
      moreHtml +
      '<div class="row"><button class="btn ghost" id="fv-c">清空当前分类</button><button class="btn" id="fv-x">关闭</button></div>',
      [{ sel: '#fv-x', fn: null },
       { sel: '#fv-c', fn: function () {
           App.confirm('清空收藏？', '服务器上的收藏会一并删除', function () { Net.send({ t: 'fav:clear', kind: favCurKind || '' }); });
         } }]);
    var dlg = mm && mm.el;   /* 修：原来取 document 第一个 .modal，别的弹窗开着时会绑错对象 */
    if (dlg) dlg.id = 'fav-modal';
    if (dlg) {
      var mb = dlg.querySelector('#fv-more');
      if (mb) mb.onclick = function () {
        favShown += 200;
        var again = Object.assign({}, favLast, { toast: null });
        renderFav(again);   /* 重绘时不再重复弹「已删除」提示 */
      };
      dlg.querySelectorAll('[data-fk]').forEach(function (e) {
        e.onclick = function () { favCurKind = e.dataset.fk || ''; openFav(favCurKind); };
      });
      dlg.querySelectorAll('[data-fdel]').forEach(function (e) {
        e.onclick = function () { Net.send({ t: 'fav:del', id: e.dataset.fdel }); };
      });
    }
  }
  Net.on('fav:ok', function (m) { if (m && m.toast) App.toast(m.toast); });
  Net.on('fav:list', function (m) { renderFav(m); });
  var favCurKind = '';

  /* ---------- 位置记录：本次 + 历次，可删除 / 可保存 ---------- */
  function openLocHist(pid) {
    if (!pid) { App.toast('请先选择好友'); return; }
    Net.send({ t: 'loc:hist', pid: pid });
  }
  function renderLocHist(m) {
    if (!App.isOwner()) return;
    if (!m.ok) { App.toast(m.err || '暂时无法查看'); return; }
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    var fmt = function (ts) { var t = new Date(ts);
      return (t.getMonth() + 1) + '月' + t.getDate() + '日 ' + pad(t.getHours()) + ':' + pad(t.getMinutes()); };
    var cur = m.cur ? '<div class="favrow" style="padding:8px 4px;border-bottom:1px solid rgba(255,255,255,.1)">' +
      '<div style="font-size:10px;color:var(--gold)">本次上报</div>' +
      '<div style="font-size:13px;margin-top:3px">' + fmt(m.cur.ts) + ' · 精度 ' + Math.round(m.cur.acc || 0) + ' 米</div>' +
      '<div style="font-size:11px;color:var(--sub);margin-top:2px">' + Number(m.cur.lat).toFixed(5) + ', ' + Number(m.cur.lng).toFixed(5) + '</div>' +
      '<div style="text-align:right;margin-top:4px">' +
      '<span data-lcopy="' + m.cur.lng + ',' + m.cur.lat + '" style="font-size:11px;color:var(--gold);cursor:pointer;margin-right:12px">复制经纬度</span>' +
      '<span data-lmap="' + m.cur.lng + ',' + m.cur.lat + '" style="font-size:11px;color:var(--gold);cursor:pointer">地图查看</span></div>' +
      '</div>' : '';
    var list = m.list || [];
    var hist = list.map(function (x) {
      return '<div class="favrow" data-lid="' + x.id + '" style="padding:8px 4px;border-bottom:1px solid rgba(255,255,255,.06)">' +
        '<div style="display:flex;justify-content:space-between;font-size:10px;color:var(--sub)">' +
        '<span>' + fmt(x.ts) + (x.saved ? ' · <b style="color:var(--gold)">已保存</b>' : '') + '</span>' +
        '<span>精度 ' + Math.round(x.acc || 0) + ' 米</span></div>' +
        '<div style="font-size:11px;margin-top:3px;color:var(--sub)">' + Number(x.lat).toFixed(5) + ', ' + Number(x.lng).toFixed(5) + '</div>' +
        '<div style="text-align:right;margin-top:4px">' +
        '<span class="lh-s" data-lsave="' + x.id + '" style="font-size:11px;color:var(--gold);cursor:pointer;margin-right:12px">' + (x.saved ? '已保存' : '保存') + '</span>' +
        '<span class="lh-f" data-lfav="' + x.id + '" data-llat="' + x.lat + '" data-llng="' + x.lng + '" data-lacc="' + (x.acc || 0) + '" data-lts="' + x.ts + '" style="font-size:11px;color:var(--gold);cursor:pointer;margin-right:12px">收藏</span>' +
        '<span class="lh-c" data-lcopy="' + x.lng + ',' + x.lat + '" style="font-size:11px;color:var(--gold);cursor:pointer;margin-right:12px">复制</span>' +
        '<span class="lh-m" data-lmap="' + x.lng + ',' + x.lat + '" style="font-size:11px;color:var(--gold);cursor:pointer;margin-right:12px">地图</span>' +
        '<span class="lh-d" data-ldel="' + x.id + '" style="font-size:11px;color:#e08a8a;cursor:pointer">删除</span>' +
        '</div></div>';
    }).join('');
    var lh = App.modal('<h3>📍 ' + App.esc(m.nick || '好友') + ' 的位置记录</h3>' +
      '<div style="max-height:48vh;overflow:auto;text-align:left">' +
      (cur || '<p style="font-size:12px;color:var(--sub)">还没有本次上报</p>') +
      '<div style="font-size:11px;color:var(--sub);margin:8px 0 4px">历次上报 ' + list.length + ' 条</div>' +
      (hist || '<p style="font-size:12px;color:var(--sub)">暂无历史记录</p>') + '</div>' +
      /* v114 定夺 3=B：口径写明 —— 查看方保存/删除会同步改对方的记录 */
      '<p style="font-size:11px;color:#5c6b66;text-align:left;line-height:1.7;margin:8px 0 0">' +
      '保存 / 删除会同步更新对方的位置记录（对方已授权你管理）</p>' +
      '<div class="row"><button class="btn" id="lh-x">关闭</button></div>',
      [{ sel: '#lh-x', fn: null }]);
    /* v121 交叉复查真 bug：原来取 document 第一个 .modal，前面若有别的弹窗
       会把「保存/删除/收藏/复制/地图」全绑到旧弹窗上，按钮点不动。 */
    var dlg = lh && lh.el;
    if (!dlg) return;
    var pid = m.pid;
    dlg.querySelectorAll('[data-lsave]').forEach(function (e) {
      e.onclick = function () { Net.send({ t: 'loc:histsave', pid: pid, id: e.dataset.lsave }); };
    });
    dlg.querySelectorAll('[data-ldel]').forEach(function (e) {
      e.onclick = function () { Net.send({ t: 'loc:histdel', pid: pid, id: e.dataset.ldel }); };
    });
    dlg.querySelectorAll('[data-lfav]').forEach(function (e) {
      e.onclick = function () {
        favAdd({ loc: { lat: Number(e.dataset.llat), lng: Number(e.dataset.llng), acc: Number(e.dataset.lacc) || 0, ts: Number(e.dataset.lts) || Date.now() },
          fromName: m.nick || '', text: (m.nick || '好友') + ' 的位置' });
      };
    });
    dlg.querySelectorAll('[data-lcopy]').forEach(function (e) {
      e.onclick = function () { copyText(e.dataset.lcopy || '', '已复制经纬度'); };
    });
    dlg.querySelectorAll('[data-lmap]').forEach(function (e) {
      e.onclick = function () {
        var ll = (e.dataset.lmap || '').split(',');
        window.open('https://uri.amap.com/marker?position=' + ll[0] + ',' + ll[1], '_blank');
      };
    });
  }

  /* v113 F2：失败时给可执行的提示，而不是只弹一句 toast。
     「需先建立私密会话」「对方未开启位置上报」是两种完全不同的处理办法。 */
  Net.on('loc:hist', function (m) {
    if (m && m.ok === false) {
      var why = String(m.err || '暂时无法查看');
      var tip = /私密会话|好友/.test(why)
        ? '请先在「好友空间」里添加对方为好友并发起会话，再点 📍 位置。'
        : /未开启|关闭/.test(why)
          ? '对方尚未打开位置上报开关，或刚刚关闭。需要对方在好友空间里开启并同意授权。'
          : '请让对方打开一次 App 完成定位上报，或稍后点右上角刷新重试。';
      App.modal('<h3>📍 暂时无法查看位置记录</h3>' +
        '<p style="text-align:left;line-height:1.9;font-size:12px">' +
        '<b style="color:#ffd7d7">' + App.esc(why) + '</b><br>' + App.esc(tip) + '</p>' +
        '<div class="row"><button class="btn ghost" id="lh-fail-x">知道了</button></div>',
        [{ sel: '#lh-fail-x', fn: null }]);
      return;
    }
    renderLocHist(m);
  });

  /* ---------- 选择一位真人建会话 ---------- */
  function renderPick() {
    var b = document.getElementById('s-body'); if (!b) return;
    var list = personList.filter(function (p) { return p && p.pid; });
    b.innerHTML =
      '<div style="flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:6px 4px 10px">' +
      '<button class="btn ghost sm" id="s-back" style="width:70px">‹ 返回</button>' +
      '<div style="flex:1;font-size:13px;text-align:center;color:#8b7fd4">选择一位好友</div>' +
      '<div style="width:70px"></div></div>' +
      '<div style="font-size:11px;color:#5c6b66;padding:0 4px 10px;line-height:1.8">' +
      '这里按「人」识别，不按随机 ID：同一台手机无论换哪个昵称进来，都是同一个固定的人。</div>' +
      (list.length ? list.map(function (p) {
        return '<div class="sitem" data-pid="' + p.pid + '"><div class="a">' + Avatar.svg(p.avatar, 42) + '</div>' +
          '<div style="flex:1;min-width:0"><div style="font-size:13px">' + esc(p.nick) +
          '<span class="st ' + (p.online ? 'on' : 'off') + '">' + (p.online ? '在线' : '离线') + '</span></div>' +
          '<div style="font-size:11px;color:#5c6b66">点击建立私密会话</div></div></div>';
      }).join('') : '<div style="text-align:center;padding:26px;color:#5c6b66;font-size:12px">' +
        '还没有其他真人登录过<br>让对方先用手机登录一次，就会出现在这里</div>');
    var bk = b.querySelector('#s-back');
    if (bk) bk.onclick = function () { Net.send({ t: 'secret:status' }); };
    b.querySelectorAll('.sitem[data-pid]').forEach(function (el) {
      el.onclick = function () {
        Net.send({ t: 'secret:create', withPid: el.dataset.pid });
        App.toast('会话已建立');
      };
    });
  }

  function openThread(rid) {
    sUnreadDividerId = ''; curRid = rid || 'friend';
    /* v92：查看消息后通知栏那条广告 + 软件角标自动消除 */
    try { Notifier.cancelByKey('secret:' + String(curRid)); } catch (e) { }
    Net.send({ t: 'secret:msgs', rid: curRid });
  }
  /* v92：好友空间同样「滚到可视区才算已读」 */
  var __sVisObs = null;
  function observeSVisible() {
    var box = document.getElementById('s-msgs');
    if (!box || typeof IntersectionObserver === 'undefined') return;
    try { if (__sVisObs) __sVisObs.disconnect(); } catch (e) { }
    __sVisObs = new IntersectionObserver(function (entries) {
      var ids = [];
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var id = en.target && en.target.getAttribute('data-id');
        if (!id) return;
        var m = msgs.filter(function (x) { return String(x.id) === String(id); })[0];
        if (!m || m.read || isMineMsg(m)) return;
        m.read = true; ids.push(String(id));
      });
      if (ids.length && curRid) {
        try { Net.send({ t: 'secret:readack', rid: curRid, ids: ids }); } catch (e) { }
      }
    }, { root: box, threshold: 0.35 });
    box.querySelectorAll('.msg[data-id]').forEach(function (el) { __sVisObs.observe(el); });
  }
  function uidOf(u) { return typeof u === 'string' ? u : (u && u.uid); }
  function lastText(m) {
    if (m.kind === 'call') return m.callMissed ? '通话邀请未接听，请回拨' : '[通话邀请]';
    if (m.kind === 'text') return m.text;
    if (m.kind === 'image') return '[图片]';
    if (m.kind === 'video') return '[视频]';
    if (m.kind === 'voice') return '[语音]';
    if (m.kind === 'file') return '[文件]';
    if (m.kind === 'sticker') return '[表情]';
    return '';
  }
  /* v82：好友空间同样改为「新消息分隔线 + 直接到最新」。
     分隔线由 renderSMsgs() 依据 firstUnreadId 画在第一条未读前。 */
  var sUnreadDividerId = '';
  function sScrollToUnread(firstId) {
    if (firstId) sUnreadDividerId = String(firstId);
    var apply = function () {
      var box = document.getElementById('s-msgs'); if (!box) return;
      box.scrollTop = box.scrollHeight;
    };
    apply();
    [60, 180, 400, 800, 1500].forEach(function (ms) { setTimeout(apply, ms); });
    var box = document.getElementById('s-msgs');
    if (box) box.querySelectorAll('img,video').forEach(function (im) {
      if (im.complete || im.dataset.v82im) return;
      im.dataset.v82im = '1';
      ['load', 'loadeddata', 'error'].forEach(function (ev) {
        im.addEventListener(ev, function () { setTimeout(apply, 0); }, { once: true });
      });
    });
  }
  /* ---------- 会话详情 ---------- */
  function renderThread() {
    var b = document.getElementById('s-body'); if (!b) return;
    /* 关键：把 .body 改成纵向 flex 并撑满。
       原来消息区和输入栏都是普通块级，输入栏靠 position:sticky 吸底 ——
       消息少的时候 sticky 元素会停在内容末尾，看着就是「输入框浮在屏幕中间」。 */
    b.style.display = 'flex';
    b.style.flexDirection = 'column';
    b.style.overflow = 'hidden';
    b.innerHTML =
      '<div style="flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:6px 4px 10px">' +
      '<button class="btn ghost sm" id="s-back" style="width:70px">‹ 返回</button>' +
      '<div style="flex:1;font-size:13px;text-align:center;color:#8b7fd4">🔒 ' +
      esc((curOther && curOther.nick) || '私密会话') + '</div>' +
      '<button class="btn ghost sm" id="s-more" style="width:44px;font-size:17px;line-height:1">⋯</button></div>' +
      '<div id="s-msgs" style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;display:flex;flex-direction:column;gap:9px;padding:4px 2px 10px"></div>' +
      '<div id="s-composer" style="flex:0 0 auto;display:flex;gap:8px;align-items:center;padding:8px 0 2px;background:rgba(4,21,15,.92)">' +
      '<div class="ic" id="s-voice" style="width:40px;border-radius:12px;background:rgba(255,255,255,.07)">🎙</div>' +
      '<input id="s-input" placeholder="输入内容…" style="flex:1;min-width:0;padding:10px 12px;border-radius:18px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.1);color:#eaf5f0;font-size:14px;outline:none">' +
      '<button class="ic" id="s-emo" style="width:40px;border-radius:12px;background:rgba(255,255,255,.07)">😊</button>' +
      '<button class="ic" id="s-add" style="width:40px;border-radius:12px;background:rgba(255,255,255,.07)">＋</button>' +
      '<button class="ic" id="s-send" style="width:40px;border-radius:12px;background:#8b7fd4;color:#fff">➤</button></div>' +
      '<input type="file" id="s-img" accept="image/*" class="hidden"><input type="file" id="s-vid" accept="video/*" class="hidden"><input type="file" id="s-file" class="hidden">';
    // 返回直接回到私密会话列表，不再要求重输暗号
    b.querySelector('#s-back').onclick = backToList;
    /* v121 复核（Q4=A）：查看位置唯一入口移到右上角「⋯」菜单里，
       且只有 6688 开关打开时才出现这一项；未打开时整个菜单不含任何位置字样。
       原来的语音/视频/清空也一并收进同一个菜单，让「三个点」名副其实。 */
    var more = b.querySelector('#s-more');
    if (more) more.onclick = function () {
      var items = [];
      if (App.isOwner()) items.push(['📍 查看位置', function () { viewLoc(); }]);
      var o = curOther || {};
      var ex = { pid: o.pid, nick: o.nick, avatar: o.avatar, fromSecret: true };
      items.push(['📞 语音通话', function () { Call.start('', 'audio', ex); }]);
      items.push(['📹 视频通话', function () { Call.start('', 'video', ex); }]);
      items.push(['🧹 清空该会话记录', function () {
        App.confirm('清空该会话全部记录？', '不可恢复', function () { Net.send({ t: 'secret:clear', rid: curRid }); });
      }]);
      App.sheet(items);
    };
    b.querySelector('#s-send').onclick = function () { markInteract(); sendText(); };
    /* v121 第十五轮：IME 选词期 Enter 不得当成发送（与主聊天同口径） */
    (function () {
      var si = b.querySelector('#s-input'), composing = false;
      si.addEventListener('compositionstart', function () { composing = true; });
      si.addEventListener('compositionend', function () { setTimeout(function () { composing = false; }, 0); });
      si.addEventListener('keydown', function (e) {
        if (composing || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); sendText(); }
      });
    })();
    b.querySelector('#s-emo').onclick = function () { markInteract(); toggleEmoji(); };
    Rec.hold(b.querySelector('#s-voice'), function (r) {
      markInteractLong(); App.toast('发送中…');
      Net.upload(r.file, 'voice', r.dur).then(function (up) {
        if (up.err) return App.toast(up.err);
        send({ kind: 'voice', url: up.url, dur: r.dur, name: r.file.name, size: r.file.size });
        App.toast('已发送');
      }).catch(function () { App.toast('发送失败'); });
    });
    b.querySelector('#s-add').onclick = function () {
      markInteract();
      App.sheet([['🖼 图片', function () { pickSys('s-img'); }],
        ['🎬 视频', function () { pickSys('s-vid'); }],
        ['📎 文件', function () { pickSys('s-file'); }]]);
    };
    document.getElementById('s-img').onchange = function (e) { setPicking(false); up(e.target.files[0], 'image'); };
    document.getElementById('s-vid').onchange = function (e) { setPicking(false); up(e.target.files[0], 'video'); };
    document.getElementById('s-file').onchange = function (e) { setPicking(false); up(e.target.files[0], 'file'); };
    // 会话内返回：左滑 / 右滑 → 回列表（不重输暗号）
    Nav.push(backToList, 'secret-thread');
    renderSMsgs();
    /* v81：滚动容器是 #s-msgs；原来对 #s-body 设 scrollTop 完全无效，
       表现就是点开会话停在最早的消息、要一直往下翻。 */
    sScrollToUnread(null);
  }

  /* 返回私密会话列表：只做本地渲染，不再走 secret:status（避免弹暗号） */
  function backToList() {
    try { Nav.drop('secret-thread'); } catch (e) { }
    try { Net.send({ t: 'secret:presence', inSecret: false }); } catch (e) { }
    exitSSel();
    closeEmoji();
    curRid = null; curOther = null; msgs = [];
    // 只刷新列表，不触发暗号输入
    peeking = true;
    Net.send({ t: 'secret:status' });
    var b = document.getElementById('s-body');
    if (b) renderRooms(rooms, true);   /* v90：用户主动返回列表，强制重绘 */
  }

  /* ---------- 私密空间表情面板（真实贴纸 / Emoji，不再是文字列表） ---------- */
  function toggleEmoji() {
    if (document.getElementById('s-emoji')) return closeEmoji();
    if (!root) return;
    var p = document.createElement('div');
    p.className = 's-emoji'; p.id = 's-emoji';
    /* 只保留 Emoji。
       原来「表情 / 物件」两包是自绘 SVG，对方（尤其是不同机型或已发出的旧消息）
       经常渲染不出来 —— 表现就是发出去一片空白。Emoji 是系统字体，任何手机都能显示。 */
    var big = !!(window.Stickers && Stickers.isBig && Stickers.isBig());
    var pk0 = defaultStickPack();
    var defP = (pk0 && pk0.items && pk0.items.length) ? 'pack' : 'emoji';
    p.innerHTML = '<div class="ep-bar"><button class="ep-add" id="s-ep-add">＋ 表情包</button>' +
      '<button class="ep-add' + (big ? ' on' : '') + '" id="s-ep-big">大图</button></div>' +
      '<div class="tabs"><button data-p="pack"' + (defP === 'pack' ? ' class="on"' : '') + '>' +
        esc(pk0 ? (pk0.name || '表情包') : '表情包') + '</button>' +
      '<button data-p="emoji"' + (defP === 'emoji' ? ' class="on"' : '') + '>Emoji</button></div>' +
      '<div id="s-synctip" style="font-size:10px;color:var(--sub);padding:2px 6px 4px">' + syncTip() + '</div>' +
      '<div class="grid' + (big ? ' big' : '') + '" id="s-eg"></div>';
    root.appendChild(p);
    /* v121 第九轮：同主聊天，表情面板别把输入栏盖住 */
    root.classList.add('emo-open');
    fillEmoji(defP);
    var sa = document.getElementById('s-ep-add');
    if (sa) sa.onclick = openStkImport;
    var sb = document.getElementById('s-ep-big');
    if (sb) sb.onclick = function () {
      if (!window.Stickers) return;
      Stickers.setBig(!Stickers.isBig());
      closeEmoji(); toggleEmoji();
    };
    maybeSyncStickers(function () {
      if (!document.getElementById('s-eg')) return;
      var tp = p.querySelector('.tabs button.on');
      fillEmoji(tp ? tp.dataset.p : 'pack');
      var tip = p.querySelector('#s-synctip'); if (tip) tip.innerHTML = syncTip();
    });
    p.querySelectorAll('.tabs button').forEach(function (x) {
      x.onclick = function () {
        p.querySelectorAll('.tabs button').forEach(function (y) { y.classList.remove('on'); });
        x.classList.add('on'); fillEmoji(x.dataset.p);
      };
    });
  }
  function closeEmoji() {
    var p = document.getElementById('s-emoji');
    if (p) p.remove();
    if (root) root.classList.remove('emo-open');
  }

  /* 面板打开时补一次同步：自动登录 / 网络慢 / 先开面板后连上服务器，
     都会让「服务器传好了但面板是空的」。30 秒内不重复请求。 */
  function maybeSyncStickers(done) {
    try {
      if (!window.Stickers || !Stickers.syncGlobal) return;
      if (Stickers.needForceSync && Stickers.needForceSync()) {
        Stickers.forceSync(function () { done && done(); });
        return;
      }
      var si = Stickers.syncInfo || {};
      if (si.packs || (Date.now() - (si.at || 0) < 30000)) return;
      Stickers.syncGlobal(function () { done && done(); });
    } catch (e) { }
  }
  function defaultStickPack() {
    try {
      if (!window.Stickers || !Stickers.packById) return null;
      return Stickers.packById(Stickers.defaultId) || null;
    } catch (e) { return null; }
  }
  function syncTip() {
    try {
      var i = Stickers.syncInfo || {};
      if (i.err) return '☁ ' + esc(i.err);
      if (i.packs) return '☁ 服务器 ' + i.packs + ' 包 / ' + i.items + ' 张 · 已同步 · <b style="color:var(--gold)">v49</b>';
    } catch (e) { }
    return '☁ 还没同步过服务器表情包';
  }
  function sendImported(file, pk, it) {
    closeEmoji();
    if (!file) {
      if (!it || !it.url) { App.toast('这张表情打不开，请点「☁ 重新同步服务器表情」'); return; }
      var u = (window.Net && Net.abs) ? Net.abs(it.url) : it.url;
      send({ kind: 'image', url: u, name: it.name || 'sticker.gif', size: 0 });
      Sfx.send();
      return;
    }
    App.toast('发送中…');
    Net.upload(file, 'image', 0).then(function (up) {
      if (up && up.err) return App.toast(up.err);
      send({ kind: 'image', url: up.url, name: file.name, size: file.size });
    }).catch(function () { App.toast('发送失败'); });
  }
  /* 导入表情包：管理入口（上传 / 同步 / 诊断 / 设为默认） */
  function openStkImport() {
    if (!window.Stickers || !Stickers.openImport) return;
    Stickers.openImport(function (file, pk, it) { sendImported(file, pk, it); });
  }
  function fillEmoji(k) {
    var g = document.getElementById('s-eg'); if (!g) return;
    g.className = 'grid' + (window.Stickers && Stickers.isBig && Stickers.isBig() ? ' big' : '') + ' mode-' + k;
    if (k === 'pack') {
      var pk = defaultStickPack();
      if (!pk || !pk.items.length) {
        g.innerHTML = '<div style="grid-column:1/-1;font-size:11px;color:var(--sub);padding:10px;text-align:center">' +
          '还没有可用表情包<br>点「＋ 表情包」→「☁ 重新同步服务器表情」</div>';
        return;
      }
      g.innerHTML = pk.items.map(function (it, i) {
        return '<button data-k="pack" data-i="' + i + '" title="' + esc(it.name || '') + '">' +
          (window.Stickers && Stickers.cellImg
             ? Stickers.cellImg(Stickers.imgUrl(it.url), Stickers.capOf(it, i))
             : '<img src="' + esc(Stickers.imgUrl(it.url)) + '" alt="">') + '</button>';
      }).join('');
      g.querySelectorAll('button').forEach(function (bt) {
        bt.onclick = function () {
          var it = pk.items[+bt.dataset.i];
          if (it) Stickers.pickItem(pk, it, function (f, p2, item) { sendImported(f, p2, item); });
        };
      });
      return;
    }
    if (k === 'emoji') {
      g.innerHTML = Stickers.EMOJI.map(function (e, i) {
        return '<button data-k="emoji" data-i="' + i + '">' + e + '</button>';
      }).join('');
    } else {
      var arr = k === 'face' ? Stickers.PACK_FACE : Stickers.PACK_OBJ;
      g.innerHTML = arr.map(function (s) {
        return '<button data-k="' + k + '" data-i="' + s.id + '" title="' + s.n + '">' + Stickers.svgOf(s) + '</button>';
      }).join('');
    }
    g.querySelectorAll('button').forEach(function (bt) {
      bt.onclick = function () {
        send({ kind: 'sticker', sticker: { pack: bt.dataset.k, id: bt.dataset.i } });
        Sfx.send(); closeEmoji();
      };
    });
  }
  /* 判断一条消息是不是「我」发的。
     以前只看 m.from === App.me().uid，有两个随机失效点：
       1 切后台/重连时 App.me() 还没恢复 → uid 为空 → 所有消息全判成对方发的；
       2 换身份（v31 起 UID 一起换）后，历史消息里的旧 uid 永远匹配不上当前 uid。
     pid 是跨身份稳定的（同一个真人），secret:send 每条都带 fromPid，
     所以优先用 pid 比对，再用服务端给回的 uid 列表兜底。 */
  function isMineMsg(m) {
    if (!m) return false;
    var mePid = (curMe && curMe.pid) ? String(curMe.pid) : '';
    var otPid = (curOther && curOther.pid) ? String(curOther.pid) : '';
    var fp = (m.fromPid == null || m.fromPid === '') ? '' : String(m.fromPid);
    if (fp && otPid && fp === otPid) return false;      // 明确是对方
    if (fp && mePid && fp === mePid) return true;       // 明确是我
    if (fp && otPid) return true;                        // 两人会话，不是对方就是我
    var f = String(m.from || '');
    if (!f) return false;
    for (var i = 0; i < myUids.length; i++) if (String(myUids[i]) === f) return true;
    try { var a = App.me(); if (a && String(a.uid || '') === f) return true; } catch (e) { }
    return false;
  }
  function renderSMsgs() {
    var box = document.getElementById('s-msgs'); if (!box) return;
    box.innerHTML = msgs.map(function (m) {
      var mine = isMineMsg(m);
      var who = mine ? (curMe || App.me()) : (curOther || {});
      /* 隐私伪装只作用于「主界面」：主聊天会话、会话列表预览、通知栏。
         好友空间本来就是加密空间，进来的人看到的必须是真实内容 ——
         之前连这里一起伪装了，导致自己也看不到收藏/图片/历史，属于作用域搞反。 */
      var body = '';
      if (m.kind === 'sticker') {
        /* 服务端若没把 sticker 字段透传回来，m.sticker 会是 undefined，
           直接取 .pack 会抛错 → 整条消息渲染失败（表现：表情"显示不出来"）。
           这里做健壮降级，保证任何情况都能渲染出一个表情。 */
        var st = m.sticker || {};
        var sid = (st.id == null ? '' : String(st.id));
        try {
          if (st.pack === 'emoji') {
            body = '<div style="font-size:42px;line-height:1.2">' + (Stickers.EMOJI[sid] || '🙂') + '</div>';
          } else {
            var svg = (typeof Stickers.html === 'function') ? Stickers.html(st.pack, sid) : '';
            body = svg || ('<div style="font-size:40px">' + (Stickers.EMOJI[sid] || '🙂') + '</div>');
          }
        } catch (e) { body = '<div style="font-size:40px">🙂</div>'; }
      } else if (m.kind === 'image') {
        /* 图片：缩略图显示，点开看大图。渲染走 blob，绕开 Content-Type 导致的失败 */
        body = '<div class="thumb" data-src="' + Net.abs(m.url) + '" data-name="' + esc(m.name || 'image.jpg') + '" data-kind="image">' +
          '<div class="tload">…</div></div>';
      } else if (m.kind === 'video') {
        /* 视频：首帧缩略图 + 播放角标，点开用查看器播（带 playsinline） */
        body = '<div class="thumb vid" data-src="' + Net.abs(m.url) + '" data-name="' + esc(m.name || 'video.mp4') + '" data-kind="video">' +
          '<video src="' + Net.abs(m.url) + '" preload="metadata" playsinline webkit-playsinline muted></video>' +
          '<div class="tplay">▶</div><div class="tbadge">视频</div></div>';
      } else if (m.kind === 'voice') body = '<div style="display:flex;gap:6px;align-items:center">🔊 <span data-p="' + Net.abs(m.url) + '">▶ 语音 ' + (m.dur || 0) + '″</span>' +
        '<span class="s-save" data-ssave="' + Net.abs(m.url) + '" data-sname="' + esc(m.name || 'voice.m4a') + '" style="margin-left:6px;opacity:.7">⬇</span></div>';
      else if (m.kind === 'file') {
        /* 文件：以前用 window.open 打开 —— 在 Capacitor WebView 里会把 App 切到系统浏览器，
           表现就是「点了文档 App 直接重启/退出」。改成走原生保存到手机。 */
        body = '<div style="display:flex;gap:6px;align-items:center;cursor:pointer">📄 ' +
          '<span data-sfile="' + Net.abs(m.url) + '" data-sname="' + esc(m.name || 'file') + '" style="text-decoration:underline">' +
          esc(m.name || '文件') + '</span>' +
          (m.size ? '<span style="opacity:.6;font-size:11px">' + sz(m.size) + '</span>' : '') + '</div>';
      }
      else if (m.kind === 'call') {
        /* v90：好友空间来电卡片（不是弹窗）。20 秒内有「接听」，超时/已接后只留文字。 */
        var mineCall = mine;
        /* v92 用户确认：会话已迁好友空间时，【通知栏】只发营销广告、
           绝不泄露真实内容；但会话里这张来电卡片保持真实文案和「接听」按钮，
           否则 20 秒内无法接听，好友空间也没法正常聊天。 */
        var cword = (m.callMode === 'video' ? '视频' : '语音');
        var ctext = mineCall
          ? (m.callMissed ? '你发起的' + cword + '通话未被接听' : '已邀请对方' + cword + '通话')
          : esc(m.text || '对方正在邀请语音通话');
        var canAccept = !mineCall && m.callId && !m.callExpired && !m.callAccepted &&
                        !m.callOffline && !m.callMissed;
        body = '<div style="min-width:150px">' +
          '<div style="font-size:13px;line-height:1.5">' + ctext + '</div>' +
          (canAccept
            ? '<div class="row" style="margin-top:8px;gap:8px">' +
              '<button class="btn ghost" data-callreject="1" data-callid="' + esc(m.callId) +
              '" data-from="' + esc(m.callFrom || '') +
              '" style="padding:6px 14px;font-size:12px">拒绝</button>' +
              '<button class="btn jade" data-callaccept="1" data-callid="' + esc(m.callId) +
              '" data-from="' + esc(m.callFrom || '') + '" data-mode="' + esc(m.callMode || 'audio') +
              '" style="padding:6px 14px;font-size:12px">接听</button></div>'
            : '<div style="margin-top:5px;font-size:11px;opacity:.65">' +
              (m.callRejected ? '已拒绝' : (m.callAccepted ? '已接听'
                : (m.callMissed ? '未接听，可主动回拨'
                : (m.callOffline ? '未接来电' : '已超时，可主动回拨')))) + '</div>') +
          '</div>';
      }
      else body = esc(m.text);
      var mpick = sSelMode === 'msg'
        ? '<div class="pick' + (sSelMsgs.has(String(m.id)) ? ' on' : '') + '" data-smpick="' + m.id + '"></div>'
        : '';
      var divider = (sUnreadDividerId && String(m.id) === sUnreadDividerId)
        ? '<div class="unread-divider">以下为新消息</div>' : '';
      return divider + '<div class="msg ' + (mine ? 'me' : '') + (sSelMsgs.has(String(m.id)) ? ' picked' : '') + '" data-id="' + m.id + '">' +
        mpick +
        '<div class="a">' + Avatar.svg(who.avatar, 32) + '</div>' +
        '<div class="bub" style="' + (mine ? 'background:#8b7fd4;color:#fff' : '') + '">' + body +
         (mine ? '<div class="rd' + (m.read ? ' yes' : '') + '">' + (m.read ? '已读' : '未读') + '</div>' : '') +
         '</div></div>';
    }).join('');
    try { observeSVisible(); } catch (e) { }   /* v92：气泡滚进可视区才算已读 */
    box.querySelectorAll('[data-smpick]').forEach(function (bt) {
      bt.onclick = function (e) { e.stopPropagation(); toggleSMsg(bt.dataset.smpick); };
    });
    box.querySelectorAll('.msg').forEach(function (el) {
      if (sSelMode === 'msg') {
        el.onclick = function () { toggleSMsg(el.dataset.id); };
        return;
      }
      longPress(el, function () {
        var id = el.dataset.id;
        var mm = null;
        for (var i = 0; i < msgs.length; i++) if (String(msgs[i].id) === String(id)) { mm = msgs[i]; break; }
        App.sheet([
          ['⭐ 收藏这条', function () { favAdd(mm); }],
          ['🗑 删除这条消息', function () {
            App.confirm('删除这条消息？', '只在你这边删除，对方仍能看到', function () {
              Net.send({ t: 'secret:delmsgs', rid: curRid, ids: [id] });
              msgs = msgs.filter(function (x) { return String(x.id) !== String(id); });
              renderSMsgs();
              App.toast('已删除');
            });
          }],
          ['☑️ 多选删除', function () { enterSMsgSel(id); }],
          ['🧹 清空该会话', function () {
            App.confirm('清空该会话全部记录？', '只在你这边清空，对方仍能看到', function () {
              Net.send({ t: 'secret:clear', rid: curRid });
              msgs = []; renderSMsgs();
            });
          }]
        ]);
      });
    });
    paintMsgSel();
    /* v90：卡片「接听」→ 不弹邀请窗口，直接进通话中界面 */
    box.querySelectorAll('[data-callaccept]').forEach(function (bt) {
      bt.onclick = function (ev) {
        ev.stopPropagation();
        if (bt.disabled) return;
        bt.disabled = true;
        try {
          Call.acceptSecret({ callId: bt.dataset.callid, from: bt.dataset.from, mode: bt.dataset.mode });
        } catch (e) { }
      };
    });
    /* v93：好友空间来电卡片「拒绝」→ 清服务端 20 秒定时器、撤通知栏广告，
       主叫看到真实「对方拒绝了通话」；卡片本地置灰。 */
    box.querySelectorAll('[data-callreject]').forEach(function (bt) {
      bt.onclick = function (ev) {
        ev.stopPropagation();
        if (bt.disabled) return;
        bt.disabled = true;
        try { Net.send({ t: 'call:reject', to: bt.dataset.from,
                         callId: bt.dataset.callid, callKey: bt.dataset.callid }); } catch (e) { }
        try { Notifier.cancelByKey('secret:' + String(curRid)); } catch (e) { }
        try {
          msgs.forEach(function (x) { if (x && String(x.callId) === String(bt.dataset.callid)) x.callRejected = true; });
          renderSMsgs();
        } catch (e) { }
      };
    });
    box.querySelectorAll('[data-p]').forEach(function (e) { e.onclick = function () { playSAudio(e.dataset.p); }; });
    /* 图片 / 视频缩略图：先取 blob 再显示，点开用统一查看器看大图 */
    box.querySelectorAll('.thumb').forEach(function (th) {
      var src = th.getAttribute('data-src');
      var kind = th.getAttribute('data-kind');
      var nm = th.getAttribute('data-name');
      th.onclick = function (e) { e.stopPropagation(); openViewer(src, kind === 'video', nm); };
      if (kind === 'video') return;   // 视频首帧由 <video preload=metadata> 自己出
      var show = function (u) {
        var ld = th.querySelector('.tload'); if (ld) ld.remove();
        var im = document.createElement('img');
        im.src = u; im.alt = '图片';
        th.appendChild(im);
      };
      try {
        fetch(src, { credentials: 'same-origin' }).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.blob();
        }).then(function (b) { show(URL.createObjectURL(b)); })
          ['catch'](function () { show(src); });
      } catch (e) { show(src); }
    });
    /* 文件 / 语音：保存到手机（不再用 window.open，那会让 App 被切走甚至重启） */
    box.querySelectorAll('[data-sfile],[data-ssave]').forEach(function (e) {
      e.onclick = function (ev) {
        ev.stopPropagation();
        var u = e.dataset.sfile || e.dataset.ssave;
        saveS(u, e.dataset.sname || 'file');
      };
    });
  }
  var sAudio = null;
  /* 语音播放：直接播失败时改用 Blob（短录音常见问题） */
  /* 语音播放：直接播失败时用 Blob 兜底（短录音常见问题）。
     之前的问题：both the <audio> 的 error 事件和 play() 的 rejection 都会触发兜底，
     于是同一条语音被播两次 —— 听感就是「回声 / 重音」；而且兜底成功后
     仍会残留一次失败提示。现在：
       1) 用 played 标记保证兜底只走一次，杜绝重复播放（回声）；
       2) 只要任意一路真的播起来了，就不再报「播放失败」。 */
  function playSAudio(url) {
    if (sAudio) { try { sAudio.pause(); } catch (e) { } sAudio = null; }
    var settled = false, tried = false;
    var fail = function () { if (!settled) { settled = true; App.toast('语音播放失败'); } };
    var ok = function () { settled = true; };

    var tryBlob = function () {
      try {
        fetch(url, { credentials: 'same-origin' }).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.arrayBuffer();
        }).then(function (buf) {
          var type = 'audio/webm';
          if (/\.m4a|mp4/i.test(url)) type = 'audio/mp4';
          else if (/\.mp3/i.test(url)) type = 'audio/mpeg';
          else if (/\.wav/i.test(url)) type = 'audio/wav';
          var b = new Blob([buf], { type: type });
          var a2 = new Audio(URL.createObjectURL(b));
          sAudio = a2;
          a2.onplaying = ok; a2.onerror = fail;
          var p2 = a2.play();
          if (p2 && p2.catch) p2.catch(fail);
        })['catch'](fail);
      } catch (e) { fail(); }
    };

    var a = new Audio(url);
    sAudio = a;
    /* 只有「还没真正出声」才允许走兜底；已经在播就不要再来一遍 */
    a.onplaying = ok;
    a.onerror = function () { if (!settled && !tried) { tried = true; tryBlob(); } };
    var p = a.play();
    if (p && p.catch) p.catch(function () { if (!settled && !tried) { tried = true; tryBlob(); } });
  }

  /* 发送兜底：若 curRid 因切后台/收起而丢失，服务端会回「会话不存在」。
     这里先把消息缓存下来，重新拉取会话后自动补发一次 —— 否则用户看到的
     就是「选完图片点发送 → 退回主界面 → 发送失败」，完全不知道发生了什么。 */
  var pending = null;
  function send(obj) {
    if (!curRid) {
      pending = obj;
      App.toast('正在恢复会话…');
      Net.send({ t: 'secret:rooms' });
      setTimeout(function () {
        if (pending && curRid) { Net.send({ t: 'secret:send', rid: curRid, msg: pending }); pending = null; App.toast('已发送'); }
        else if (pending) { pending = null; App.toast('会话已失效，请重新进入'); }
      }, 1200);
      return;
    }
    Net.send({ t: 'secret:send', rid: curRid, msg: obj });
  }
  function sendText() {
    var el = document.getElementById('s-input'); if (!el) return;
    var v = el.value.trim(); if (!v) return;
    el.value = ''; send({ kind: 'text', text: v }); Sfx.send();
  }
  function up(file, kind) {
    if (!file) return;
    if (file.size > 300 * 1024 * 1024) return App.toast('文件太大，上限 300MB');
    App.toast('发送中…');
    Net.upload(file, kind, 0).then(function (r) {
      if (r.err) return App.toast(r.err);
      send({ kind: kind, url: r.url, name: r.name, size: r.size });
    });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"\u201c]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function sz(b) { if (!b) return ''; var u = ['B', 'KB', 'MB', 'GB'], i = 0; while (b > 1024 && i < 3) { b /= 1024; i++; } return b.toFixed(i ? 1 : 0) + u[i]; }
  /* 打开大图 / 大屏播放：直接用主聊天那套（自带「保存到手机」） */
  function openViewer(src, isVideo, name) {
    /* 统一走 App.viewMedia：先取 blob 再渲染，绕开 Content-Type / Range 导致的打不开 */
    try { App.viewMedia(src, isVideo, name); return; } catch (e) { }
  }

  /* 保存到手机：优先走原生 DownloadManager。
     以前这里用 window.open —— Capacitor WebView 会把 App 切到系统浏览器，
     表现就是「点了文档 App 直接重启」，所以必须改掉。 */
  function saveS(url, name) {
    try {
      if (window.Chat && typeof window.Chat.saveToDevice === 'function') { window.Chat.saveToDevice(url, name); return; }
    } catch (e) { }
    try {
      var u = url.indexOf('dl=1') >= 0 ? url : (url + (url.indexOf('?') >= 0 ? '&' : '?') + 'dl=1');
      var a = document.createElement('a');
      a.href = u; a.download = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_');
      a.target = '_blank'; a.rel = 'noopener';
      document.body.appendChild(a); a.click();
      setTimeout(function () { a.remove(); }, 1500);
      App.toast('已开始下载');
    } catch (e) { App.toast('保存失败'); }
  }
  /* v44：单击会话项绝不弹删除菜单。
     原来 500ms + 只在元素上绑 pointerup，手指抬起落在别处时定时器没清 →
     点一下就弹「删除该会话」。改成 700ms + 全局 pointerup 兜底 + 触发后屏蔽 click。 */
  var lpTimer = null, lpSuppressUntil = 0;
  function longPressFired() { return Date.now() < lpSuppressUntil; }
  ['pointerup', 'pointercancel'].forEach(function (n) {
    document.addEventListener(n, function () {
      if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
    });
  });
  /* 长按：手指轻微抖动不打断（超过 10px 才算拖动取消），否则在手机上很难触发 */
  /* 长按：安卓 WebView 默认会弹系统「复制/选择」菜单打断 JS 长按，
     所以必须阻止 contextmenu；同时去掉过于敏感的 pointerleave
     （手指轻微移动就会取消，导致手机上几乎触发不了）。 */
  function longPress(el, fn) {
    var x0 = 0, y0 = 0;
    function clear() { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } }
    el.addEventListener('pointerdown', function (e) {
      x0 = e.clientX; y0 = e.clientY;
      clear();
      lpTimer = setTimeout(function () {
        lpTimer = null;
        lpSuppressUntil = Date.now() + 1000;
        fn();
      }, 700);
    });
    el.addEventListener('pointermove', function (e) {
      if (Math.abs(e.clientX - x0) > 14 || Math.abs(e.clientY - y0) > 14) clear();
    });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }
    function withUser(pid) { if (!pid) return; Net.send({ t: 'secret:create', withPid: pid }); }
  function pullState() { Net.send({ t: 'loc:state' }); }

  /* 原生层（MainActivity.onPause）会在 Activity 真正暂停前同步调用它，
     比 WebView 的 pause 事件更早，锁屏快照里就不会留下好友空间。
     挂在模块顶层：不管 init() 有没有跑，原生层随时都能调用。 */
  window.__ddzSecretPanic = function () {
    try {
      if (!root) return;
      root.style.display = 'none'; root.style.visibility = 'hidden';
      close();
      if (window.App && App.go) App.go('home');
    } catch (e) { }
  };

  return { init: init, enter: enter, close: close, withUser: withUser, panic: panic,
    __root: function () { return root; }, __rid: function () { return curRid; },
    __openShell: function () { openShell(); return !!root; }, __playAudio: function (u) { playSAudio(u); },
    __locHist: function (pid) { openLocHist(pid || (curOther && curOther.pid)); },
    __locRender: function (m) { renderLocHist(m); },
    __fav: function (k) { favCurKind = k || ''; openFav(favCurKind); },
    __favRender: function (m) { renderFav(m); },
    rooms: function () { return rooms; },
    peek: function () { peeking = true; Net.send({ t: 'secret:status' }); },
    pullState: pullState, exitSel: exitSSel, otherOf: function (uid) { return null; },
    __refresh: function () { try { if (document.getElementById('s-msgs')) renderSMsgs(); } catch (e) { } } };

  /* ---------------- 多选删除（私密空间） ---------------- */
  function sBarHtml(kind) {
    var n = kind === 'room' ? sSelRooms.size : sSelMsgs.size;
    var total = kind === 'room' ? rooms.length : msgs.length;
    return '<div class="selbar s">' +
      '<button class="sb" data-a="all">' + (n >= total && total > 0 ? '取消全选' : '全选') + '</button>' +
      '<div class="sb-n">已选 <b>' + n + '</b> 项</div>' +
      '<button class="sb danger" data-a="del"' + (n ? '' : ' disabled') + '>删除</button>' +
      '<button class="sb" data-a="cancel">取消</button></div>';
  }
  function ensureSBar(kind) {
    if (!root) return;
    var b = document.getElementById('selbar');
    if (!b) { b = document.createElement('div'); b.id = 'selbar'; root.appendChild(b); }
    b.className = 'selbar s';
    b.innerHTML = sBarHtml(kind);
    b.querySelectorAll('[data-a]').forEach(function (x) {
      x.onclick = function () {
        var a = x.dataset.a;
        if (a === 'cancel') exitSSel();
        else if (a === 'all') {
          if (kind === 'room') {
            if (sSelRooms.size >= rooms.length) sSelRooms.clear();
            else rooms.forEach(function (r) { sSelRooms.add(r.rid); });
            renderRooms(rooms);
          } else {
            if (sSelMsgs.size >= msgs.length) sSelMsgs.clear();
            else msgs.forEach(function (m) { sSelMsgs.add(String(m.id)); });
            renderSMsgs();
          }
        } else if (a === 'del') {
          if (kind === 'room') delSRooms(); else delSMsgs();
        }
      };
    });
  }
  function paintRoomSel() {
    var old = document.getElementById('selbar');
    if (sSelMode !== 'room') { if (old) old.remove(); return; }
    ensureSBar('room');
  }
  function paintMsgSel() {
    var old = document.getElementById('selbar');
    if (sSelMode !== 'msg') { if (old) old.remove(); return; }
    ensureSBar('msg');
  }
  function exitSSel() {
    var was = sSelMode;
    sSelMode = null; sSelRooms.clear(); sSelMsgs.clear();
    var b = document.getElementById('selbar'); if (b) b.remove();
    // 退出后把勾选框从界面上抹掉
    try {
      if (was === 'room' && document.getElementById('s-body')) renderRooms(rooms);
      if (was === 'msg' && document.getElementById('s-msgs')) renderSMsgs();
    } catch (e) { }
  }
  function enterRoomSel(first) {
    sSelMode = 'room'; sSelRooms.clear();
    if (first) sSelRooms.add(first);
    renderRooms(rooms);
  }
  function toggleRoom(rid) {
    if (sSelRooms.has(rid)) sSelRooms.delete(rid); else sSelRooms.add(rid);
    renderRooms(rooms);
  }
  function delSRooms() {
    var list = Array.from(sSelRooms);
    if (!list.length) return;
    App.confirm('删除选中的 ' + list.length + ' 个私密会话？', '只在你这边删除，对方仍能看到', function () {
      Net.send({ t: 'secret:hidebatch', rids: list });
      rooms = rooms.filter(function (r) { return list.indexOf(r.rid) < 0; });
      exitSSel();
      App.toast('已删除 ' + list.length + ' 个会话');
    });
  }
  function enterSMsgSel(first) {
    if (!curRid) return;
    sSelMode = 'msg'; sSelMsgs.clear();
    if (first) sSelMsgs.add(String(first));
    renderSMsgs();
  }
  function toggleSMsg(id) {
    id = String(id);
    if (sSelMsgs.has(id)) sSelMsgs.delete(id); else sSelMsgs.add(id);
    renderSMsgs();
  }
  function delSMsgs() {
    var list = Array.from(sSelMsgs);
    if (!list.length || !curRid) return;
    App.confirm('删除选中的 ' + list.length + ' 条消息？', '只在你这边删除，对方仍能看到', function () {
      Net.send({ t: 'secret:delmsgs', rid: curRid, ids: list });
      msgs = msgs.filter(function (x) { return list.indexOf(String(x.id)) < 0; });
      exitSSel();
      App.toast('已删除 ' + list.length + ' 条消息');
    });
  }
})();
