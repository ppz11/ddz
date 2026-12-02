/* ===================== 私信聊天（文字/语音/图片/视频/文件/表情） ===================== */
window.Chat = (function () {
  var contacts = [], allContacts = [], cur = null, msgs = [], unread = {}, panel = null;
  var readAck = new Set();   /* v40：回执到达时不在该会话，也要记住，下次渲染直接显示已读 */
  /* v41：会话滚动锚点 —— 进入时跳到第一条未读，用户一动手就停止自动纠正 */
  var scrollAnchor = null, userMoved = false, anchorToken = 0;
  /* v41：好友名单缓存 —— 会话删掉后从好友列表点开，仍能显示昵称头像 */
  var friendCache = {};
  var rec = null, chunks = [], stream = null, recStart = 0, recTimer = null, canceling = false;
  /* v72：UID 改成 8 位纯数字后，服务端给的是数字、本地 cur 常是字符串，
     原来 `===` 比较失败 → 会话开着也把消息计成未读；后台补投还会重复 +1。 */
  function U(k) { return String(k == null ? '' : k); }
  var seenChat = new Set(), readAt = {}, histTimer = null, histTry = 0, histFor = '';
  /* v121 第十六轮：全服上下线事件按 id 去重，避免弱网补投时铃震/角标重复累加 */
  var seenSysEv = new Set();
  /* v96：服务端 contacts 从来不下发 lastText，列表预览一直是「点击开始聊天」。
     现在把每个会话最后一条消息记在本地，未接来电/新消息都能在列表里看到。 */
  var lastByUid = {};
  function previewOf(m) {
    if (!m) return '';
    if (m.callMissed) return (m.callMode === 'video' ? '视频' : '语音') + '通话邀请未接听，请回拨';
    try { return notifyText(m); } catch (e) { return String(m.text || ''); }
  }
  /* v95：隐私来电注入的是【本地广告消息】，不落库。Chat.open() 会 msgs=[]，
     chat:history 又整表替换 —— 以前一点开通知栏广告进会话，那条广告就没了。
     用独立数组保留，历史到达时按会话合并回来；删会话/删消息时同步清掉。 */
  var localMsgs = [];
  function syncDot() {
    var n = 0; Object.keys(unread).forEach(function (k) { n += (Number(unread[k]) || 0); });
    try { App.updateChatDot(n); } catch (e) { }
  }
  /* v78：路由表变化时立刻重算聊天列表，并清掉已迁走会话的未读残留。
     v77 里路由生效前到达的 chat 会先给 unread +1，路由生效后没人清，
     就是「明明没有未读，聊天图标却总显示 1」的真因。 */
  function applyRoute() {
    contacts = (allContacts || []).filter(function (c) {
      return !(window.ChatRoute && ChatRoute.has(c.pid));
    });
    (allContacts || []).forEach(function (c) {
      if (window.ChatRoute && ChatRoute.has(c.pid)) delete unread[U(c.uid)];
    });
    /* v72：服务端的 unread 只在「本地还没有这条记录」时作初值；
       正在看的会话一律 0，绝不让服务端回灌覆盖刚刚清掉的已读。 */
    contacts.forEach(function (c) {
      var k = U(c.uid);
      if (k === U(cur)) { unread[k] = 0; return; }
      /* v81：服务端快照只作初值。本地累计（含刚到的新消息）优先，
         否则「明明有未读」会被一次旧的 contacts 广播抹掉。 */
      if (!(k in unread)) unread[k] = Number(c.unread) > 0 ? Number(c.unread) : 0;
    });
    renderList(); paintThreadState(); syncDot();
  }
  function prefetchMsg(m) {
    if (!m || !m.url) return;
    try { if (window.MediaCache && MediaCache.prefetch) MediaCache.prefetch(m.url); } catch (e) { }
  }
  /* 多选删除：'conv' = 选会话，'msg' = 选消息 */
  var selMode = null, selConvs = new Set(), selMsgs = new Set();

  function init() {
    Net.on('contacts', function (m) {
      /* v76 1A：只按【本机】算 —— 本机加进好友空间的人，聊天列表里隐藏。
         v78：留一份原始列表，路由一变就能立刻重算，不必等服务端再推一次 contacts。 */
      allContacts = m.list || [];
      applyRoute();
    });
    /* 好友名单：主界面专用，与隐私空间完全隔离 */
    Net.on('friend:list', function (m) {
      if (m.via === 'secret') return;
      paintFriends(m.list || [], 'list');
    });
    Net.on('friend:search', function (m) { paintFriends(m.list || [], 'search'); });
    /* v121 第十五轮：系统通知会话显示【所有用户】的上线下线。
       v121 第十六轮（用户定夺）：全服上下线也要弹通知栏 / 铃震 / 角标，
       弹真实文案还是营销广告完全沿用既有三态口径：
         · 该真人已被本机拉进好友空间（ChatRoute.has(pid)）→ 会话归好友空间 → 固定广告；
         · 否则留在聊天界面 → 开隐私=广告，关隐私=真实「昵称：已上线 / 已离线」。
       通知登记在系统通知会话的 key 下，打开该会话时 Chat.open 按 key 精确撤销、
       角标归零；会话正开着且页面可见时按 v97 口径立刻消除（铃震已播、气泡仍在）。
       presence 帧只负责在线状态点，不在这里重复弹，避免双响。 */
    Net.on('sys:event', function (m) {
      var e = m && m.ev; if (!e || !e.id) return;
      if (seenSysEv.has(e.id)) return; seenSysEv.add(e.id);
      if (seenSysEv.size > 800) seenSysEv = new Set(Array.from(seenSysEv).slice(-400));
      var SYS = 'u_sys_notice';
      var vmsg = { id: 'sysev_' + e.id, from: SYS, fromPid: 'p_sys_notice',
        to: App.me().uid, ts: e.ts || Date.now(), read: false, kind: 'sysnotice',
        online: e.online, whoPid: e.pid, sysAll: true,
        text: (e.nick || '玩家') + (e.online ? ' 已上线' : ' 已离线') };
      try { lastByUid[SYS] = vmsg; } catch (x) { }
      try { renderList(); } catch (x) { }
      var nkey = 'chat:' + SYS;
      var inSecret = !!(window.ChatRoute && ChatRoute.has(e.pid));
      try {
        Display.notify(nkey, 'sysev_' + e.id, (e.nick || '玩家'),
          (e.online ? '已上线' : '已离线'), inSecret ? 'secret' : 'chat');
      } catch (x) { }
      try {
        var th = document.getElementById('thread');
        if (U(cur) === SYS && document.visibilityState === 'visible' && th && th.offsetParent !== null)
          Notifier.cancelByKey(nkey);
      } catch (x) { }
      if (U(cur) === SYS) {
        try { Net.send({ t: 'chat:history', with: SYS }); } catch (x) { }
      }
    });
    Net.on('chat', function (m) {
      var msg = m.msg || {};
      /* v76 1A/3A：已迁到好友空间的人，本机聊天界面不再收、不计未读、不弹通知。
         服务端消息照存照推，对方（未加好友）仍在他自己的聊天界面正常看到。 */
      if (window.ChatRoute && (ChatRoute.has(msg.fromPid) || ChatRoute.has(msg.toPid))) return;
      /* 后台积压补投 / 重连重发会重复投递同一条，先按 id 去重 */
      var mk = U(msg.id || (msg.from + '|' + msg.ts));
      if (seenChat.has(mk)) return; seenChat.add(mk);
      if (seenChat.size > 600) seenChat = new Set(Array.from(seenChat).slice(-300));
      /* v72：视频 / 文件 / 图片 / 语音收到就立刻开始缓存，不等点开 */
      prefetchMsg(msg);
      /* v92：聊天界面普通消息 —— 不管前台后台都推通知栏 + 一声提示音 + 震动 + 角标。
         未开隐私开关 → 真实文案「昵称：内容」；开了隐私 → 随机营销广告。
         铃震由原生 notifyMsgEx 统一播，应用内不再重复 Sfx.msg（避免双响）。 */
      var nkey = 'chat:' + U(msg.from);
      if (U(msg.from) !== U(App.me().uid)) {
        try { Display.notify(nkey, mk, notifyTitle(msg), notifyText(msg), 'chat'); } catch (e) { }
      }
      /* v79：自己发的消息回显不算未读（以前发到对方历史 UID 时，
         服务端改写 to 会让 inThread 落空，于是给「自己」计一条未读，
         就是「明明没有未读却显示 1」的残留来源之一）。 */
      var isMine = U(msg.from) === U(App.me().uid);
      var inThread = cur && (U(msg.from) === U(cur) || U(msg.to) === U(cur) || U(msg.origTo) === U(cur));
      if (inThread) {
        pushMsg(msg);   /* v41：滚动由 pushMsg 按「是否在底部」自行决定 */
        unread[U(cur)] = 0;
        /* v97：会话正开着且页面可见 = 用户正在看这条消息。
           上面 emit 已经播过铃震、推过通知栏和角标；这里立刻按会话 key 撤掉，
           否则通知栏那条和角标会一直挂着，直到用户切走再切回来打开会话才消 ——
           正好违反「查看消息后通知栏提醒、软件角标提醒能够自动消除」。
           铃震不会被 cancel 撤回，气泡也仍在眼前，提醒一点没少。 */
        try {
          var th = document.getElementById('thread');
          if (document.visibilityState === 'visible' && th && th.offsetParent !== null)
            Notifier.cancelByKey(nkey);
        } catch (e) { }
        /* v92：不再「渲染出来就算已读」。图片/视频/文件要等气泡真正滚进可视区
           才发 readack，由 observeVisible()（IntersectionObserver）统一判定。 */
      }
      else if (!isMine) {
        var k = U(msg.from);
        unread[k] = (Number(unread[k]) || 0) + 1;
        if (App.disguise()) App.toast(ADS.randomFeed()); else App.toast('收到新消息');
      }
      /* v79：对方刚换 UID / contacts 广播慢一拍时，消息到了但列表还没有会话框，
         立刻补拉一次联系人，保证「会话框 + 在线状态 + 红点」一起出现。 */
      if (!isMine && !(allContacts || []).some(function (c) { return U(c.uid) === U(msg.from); })) {
        try { Net.send({ t: 'contacts' }); } catch (e) { }
      }
      var peerUid = U(msg.from) === U(App.me().uid) ? U(msg.to) : U(msg.from);
      if (peerUid) lastByUid[peerUid] = msg;
      renderList(); syncDot();
    });
    Net.on('chat:history', function (m) {
      /* v72：串台的历史包（切会话太快 / 后台补投）会渲染成空白或错会话 */
      if (cur && m.with && U(m.with) !== U(cur)) return;
      clearTimeout(histTimer); histTimer = null; histTry = 0;
      var incoming = m.list || [];
      /* v95：把本会话的本地广告消息合并回历史（按 id 去重，本地优先保留） */
      try {
        var seen = Object.create(null);
        incoming.forEach(function (x) { if (x) seen[String(x.id)] = 1; });
        localMsgs.forEach(function (x) {
          if (!x || seen[String(x.id)]) return;
          if (U(x.from) !== U(cur) && U(x.to) !== U(cur)) return;
          incoming.push(x); seen[String(x.id)] = 1;
        });
        incoming.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
      } catch (e) { }
      msgs = incoming;
      /* v96：历史里最后一条也作为列表预览（重开 App 后未接消息仍在列表里） */
      try {
        var peer = U(m.with || cur);
        var lastOne = null;
        msgs.forEach(function (x) { if (x) lastOne = x; });
        if (peer && lastOne) lastByUid[peer] = lastOne;
      } catch (e) { }
      /* v82：第一条未读前画「以下为新消息」分隔线，直接滚到最新 */
      unreadDividerId = String(m.firstUnreadId || '');
      /* v72：历史包只负责整表重建，串台包已在上面拦掉 */
      renderMsgs();
      scrollToUnread(m.firstUnreadId);
      syncDot();
    });
    Net.on('chat:read', function (m) {
      var ids = ((m && m.ids) || []).map(String);
      if (!ids.length) return;
      ids.forEach(function (id) { readAck.add(id); });
      msgs.forEach(function (x) { if (ids.indexOf(String(x.id)) >= 0) x.read = true; });
      /* v41：只改对应气泡的「已读」两个字，不整表重建（滑动时不会卡一下） */
      var b = document.getElementById('msgs');
      if (b) b.querySelectorAll('.msg').forEach(function (el) {
        if (ids.indexOf(String(el.dataset.id)) >= 0) {
          var rd2 = el.querySelector('.rd');
          if (rd2) { rd2.textContent = '已读'; rd2.className = 'rd yes'; }
        }
      });
       renderList(); syncDot();
    });
    Net.on('chat:deleted', function (m) {
      localMsgs = localMsgs.filter(function (x) { return String(x.id) !== String(m.id); });
      msgs = msgs.filter(function (x) { return String(x.id) !== String(m.id); });
      dropMsgNodes([String(m.id)]);
    });
    Net.on('chat:deletedbatch', function (m) {
      var ids = (m.ids || []).map(String);
      localMsgs = localMsgs.filter(function (x) { return ids.indexOf(String(x.id)) < 0; });
      msgs = msgs.filter(function (x) { return ids.indexOf(String(x.id)) < 0; });
      dropMsgNodes(ids);
    });
    /* 单向删除：服务端不会再给对方推送删除事件，这里只处理自己这边的回执 */
    Net.on('chat:threadsdeleted', function (m) {
      var uids = m.uids || [];
      uids.forEach(function (k) { delete unread[k]; delete lastByUid[U(k)]; });
      uids.forEach(function (k) { readAt[U(k)] = Date.now(); });
      /* v95：删会话后本地广告消息一并清掉，不许复活 */
      var delUids = uids.map(U);
      localMsgs = localMsgs.filter(function (x) { return delUids.indexOf(U(x.from)) < 0; });
      if (cur && uids.map(U).indexOf(U(cur)) >= 0) close();
      exitSel(); renderList(); syncDot();
    });
    Net.on('chat:threadgone', function (m) {
      delete unread[U(m.with)]; readAt[U(m.with)] = Date.now();
      if (U(cur) === U(m.with)) { msgs = []; renderMsgs(); }
      renderList(); syncDot();
    });
  }

  /* v92：通知栏真实文案用的「昵称 + 内容」。多媒体只显示类型，不暴露文件名/文本。 */
  function notifyTitle(m) {
    var c = (contacts || []).filter(function (x) { return U(x.uid) === U(m.from); })[0]
         || friendCache[U(m.from)] || {};
    return String(c.nick || m.nick || '新消息');
  }
  function notifyText(m) {
    var k = m.kind;
    if (k === 'text') return String(m.text || '');
    if (k === 'image') return '[图片]';
    if (k === 'video') return '[视频]';
    if (k === 'file') return '[文件]';
    if (k === 'voice') return '[语音]';
    if (k === 'sticker') return '[表情]';
    if (k === 'invite') return '[打牌邀请]';
    if (k === 'call') {
      if (m.callMissed) return (m.callMode === 'video' ? '视频' : '语音') + '通话邀请未接听，请回拨';
      return '[通话邀请]';
    }
    return '[新消息]';
  }
  /* v92：只有气泡真正进入可视区才算已读（图片/视频/文件也一样，不用点开大图）。
     会话没打开、或滚到别处没看到的消息，发送方仍显示「未读」。 */
  var __visObs = null;
  function observeVisible() {
    var box = document.getElementById('msgs');
    if (!box || typeof IntersectionObserver === 'undefined') return;
    try { if (__visObs) __visObs.disconnect(); } catch (e) { }
    __visObs = new IntersectionObserver(function (entries) {
      var ids = [];
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var id = en.target && en.target.getAttribute('data-id');
        if (!id) return;
        var m = msgs.filter(function (x) { return String(x.id) === String(id); })[0];
        if (!m || m.read) return;
        if (U(m.from) === U(App.me().uid)) return;   /* 自己发的不计 */
        if (readAck.has(String(id))) return;
        m.read = true; readAck.add(String(id)); ids.push(String(id));
      });
      if (ids.length && cur) {
        try { Net.send({ t: 'chat:readack', ids: ids, with: cur }); } catch (e) { }
      }
    }, { root: box, threshold: 0.35 });
    box.querySelectorAll('.msg[data-id]').forEach(function (el) { __visObs.observe(el); });
  }

  function ruleText(r) {
    /* v82：旧双人玩法已彻底删除，旧卡片兜底成三人经典 */
    return r === 'trio54' ? '三人经典'
      : (r === 'cut37' ? '减牌竞叫' : '双人 37 张');
  }
  /* 文件类型图标：按后缀显示，不再一律是 📄 */
  var ICON = {
    pdf: '📕', doc: '📘', docx: '📘', xls: '📗', xlsx: '📗', ppt: '📙', pptx: '📙',
    txt: '📃', zip: '🗜', rar: '🗜', '7z': '🗜',
    mp3: '🎵', wav: '🎵', m4a: '🎵', flac: '🎵', ogg: '🎵',
    mp4: '🎬', mov: '🎬', avi: '🎬', mkv: '🎬', webm: '🎬',
    png: '🖼', jpg: '🖼', jpeg: '🖼', gif: '🖼', webp: '🖼', bmp: '🖼',
    apk: '📦', exe: '⚙️'
  };
  function renderList() {
    var box = document.getElementById('chat-list');
    if (!contacts.length) {
      box.innerHTML = '<div class="empty">还没有联系人<br>去大厅邀人开局，或在创建房间页邀请在线好友</div>';
    } else {
      box.innerHTML = contacts.map(function (c) {
      var n = Number(unread[U(c.uid)]) || 0;
      // 伪装模式下，列表预览一律伪装成「邀请你开局」，不做广告资讯
      var last = Display.mode('chat') === 'ad' ? Display.ad(c.uid + (c.ts || ''))
                 : (previewOf(lastByUid[U(c.uid)]) || c.lastText || '');
      var rm = c.room;
      var acts = '';
      if (!c.self) {
        if (rm && rm.gid) {
          var st = rm.phase === 'wait' ? ('已开房 ' + rm.filled + '/' + rm.n + ' 人') : '对局进行中';
          acts += '<button class="join" data-join="' + rm.gid + '">加入房间 · ' + st + '</button>';
        }
        if (c.online) {
          acts += '<button class="inv" data-invp="' + c.uid + '">邀请开局</button>';
          acts += '<button class="cb" data-call="' + c.uid + '" data-m="audio">📞 语音</button>';
          acts += '<button class="cb" data-call="' + c.uid + '" data-m="video">📹 视频</button>';
        }
      }
      var roomHtml = acts ? '<div class="croom">' + acts + '</div>' : '';
      // 在线状态以服务端为准：列表与会话内显示完全一致
      var state = c.sys
        ? '<span class="st on">系统</span>'
        : (c.online
          ? '<span class="st on">在线</span>'
          : '<span class="st off">离线</span>');
      /* 内置测试助手：标出来，方便装机前试功能（发什么它回什么） */
      if (c.test) state = '<span class="st on" style="background:#2b6cb0">🧪 测试</span>';
      var pick = selMode === 'conv'
        ? '<div class="pick' + (selConvs.has(c.uid) ? ' on' : '') + '" data-pick="' + c.uid + '"></div>'
        : '';
      return '<div class="citem' + (c.online ? ' on' : '') + (selConvs.has(c.uid) ? ' picked' : '') + '" data-uid="' + c.uid + '">' +
        pick +
        '<div class="a">' + Avatar.svg(c.avatar, 46) + (c.online ? '<i class="lv"></i>' : '') + '</div>' +
        '<div class="m"><div class="n">' + esc(c.nick) + state +
        '<span class="ts">' + fmt(c.ts) + '</span></div>' +
        '<div class="p">' + (last ? esc(last) : '点击开始聊天') + '</div>' + roomHtml + '</div>' +
        (n ? '<div class="badge">' + n + '</div>' : '') + '</div>';
      }).join('');
    }
    box.querySelectorAll('[data-join]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Game.reset();
        App.joinRoom(b.dataset.join);
      };
    });
    box.querySelectorAll('[data-invp]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Sfx.click();
        App.invitePlay(b.dataset.invp);
      };
    });
    box.querySelectorAll('[data-call]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Call.start(b.dataset.call, b.dataset.m);
      };
    });
    box.querySelectorAll('.citem').forEach(function (el) {
      el.onclick = function () {
        if (selMode === 'conv') { toggleConv(el.dataset.uid); return; }
        open(el.dataset.uid);
      };
      // 长按会话 → 菜单：删除 / 多选删除
      longPress(el, function () {
        var uid = el.dataset.uid;
        var c = contacts.filter(function (x) { return x.uid === uid; })[0] || {};
        var sysRow = !!c.sys;
        App.sheet([
          sysRow
            ? ['🧹 清空通知', function () {
                App.confirm('清空全部系统通知？', '只在你这边清空', function () {
                  Net.send({ t: 'chat:delthread', with: uid });
                  unread[U(uid)] = 0; readAt[U(uid)] = Date.now(); syncDot();
                  App.toast('通知已清空');
                });
              }]
            : ['🗑 删除该会话', function () {
                App.confirm('删除与「' + esc(c.nick || '玩家') + '」的会话？', '只在你这边删除，对方仍能看到', function () {
                  Net.send({ t: 'chat:delthread', with: uid });
                  unread[U(uid)] = 0; readAt[U(uid)] = Date.now();
                  if (U(cur) === U(uid)) close(); syncDot();
                  App.toast('会话已删除');
                });
              }],
          ['☑️ 多选删除', function () { enterConvSel(uid); }],
           ['✅ 标记已读', function () { unread[U(uid)] = 0; readAt[U(uid)] = Date.now(); renderList(); syncDot(); }]
        ]);
      });
    });
    box.querySelectorAll('[data-pick]').forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); toggleConv(b.dataset.pick); };
    });
    paintConvBar();
    syncDot();
    /* 顶部「管理」：一键进入多选删除，不必靠长按才发现 */
    var mb = document.getElementById('chat-manage');
    if (mb) {
      mb.textContent = selMode === 'conv' ? '完成' : '管理';
      mb.onclick = function () { if (selMode === 'conv') exitSel(); else enterConvSel(); };
    }
    var fb = document.getElementById('chat-friends');
    if (fb) fb.onclick = openFriends;
    /* 刷新：重拉联系人（含在线状态）并重绘。
       对方上线后服务端会推 contacts，但列表不会自动重画，这里给个手动入口。 */
    var rf = document.getElementById('chat-refresh');
    if (rf) rf.onclick = function () {
      Net.send({ t: 'contacts' });
      try { renderList(); } catch (e) { }
      App.toast('已刷新');
    };
  }

  /* ---------------- 好友名单 ----------------
   * 删掉整个会话后好友依然在，随时能从这里重新发起聊天。 */
  function openFriends() {
    Net.send({ t: 'friend:list', via: 'main' });
    var box = document.createElement('div');
    box.className = 'modal'; box.id = 'friend-box';
    /* 添加好友 + 好友列表放在同一个弹窗里：上面一行紧凑的添加条，下面直接是好友。
       以前标题+两行说明+大输入框占掉半个屏，好友得往下翻才看得到。 */
    box.innerHTML = '<div class="box frbox" style="max-width:340px">' +
      '<h3>好友</h3>' +
      '<div class="fr-addrow">' +
      '<input id="fr-q" placeholder="输入 UID 或昵称">' +
      '<button class="btn jade" id="fr-add">添加</button></div>' +
      '<div class="fr-list" id="fr-list"><div class="fr-empty">加载中…</div></div>' +
      '<div class="row" style="margin-top:10px"><button class="btn ghost" id="fr-close">关闭</button></div></div>';
    document.body.appendChild(box);
    box.querySelector('#fr-close').onclick = function () { box.remove(); };
    box.querySelector('#fr-add').onclick = function () {
      var q = (box.querySelector('#fr-q').value || '').trim();
      if (!q) { App.toast('请输入 UID 或昵称'); return; }
      Net.send({ t: 'friend:add', via: 'main', q: q });
      box.querySelector('#fr-q').value = '';
    };
    box.onclick = function (e) { if (e.target === box) box.remove(); };
  }

  /* 好友列表渲染（搜索结果复用同一套卡片） */
  function paintFriends(list, mode) {
    /* v41：缓存好友资料，供「会话删掉后从好友列表点开」时显示昵称 */
    (list || []).forEach(function (f) { if (f.uid) friendCache[String(f.uid)] = f; });
    var box = document.getElementById('friend-box'); if (!box) return;
    var el = box.querySelector('#fr-list'); if (!el) return;
    if (!list || !list.length) {
      el.innerHTML = '<div class="fr-empty">' + (mode === 'search' ? '没找到这个玩家' : '还没有好友') + '</div>';
      return;
    }
    el.innerHTML = list.map(function (f) {
      return '<div class="fr-item' + (f.online ? '' : ' off') + '" data-pid="' + f.pid + '"' +
        (mode === 'search' ? ' data-add="1"' : '') + '>' +
        '<div class="a">' + Avatar.svg(f.avatar, 36) + '</div>' +
        '<div class="m"><div class="n">' + esc(f.nick || '玩家') + '</div>' +
        '<div class="u">' + esc(f.uid || f.pid) + '</div></div>' +
        '<span class="st">' + (f.online ? '在线' : '离线') + '</span>' +
        (mode === 'search'
          ? '<button class="del" data-act="add">添加</button>'
          : '<button class="del" data-act="del">删除</button>') +
        '</div>';
    }).join('');
    el.querySelectorAll('.fr-item').forEach(function (it) {
      var pid = it.dataset.pid;
      var b = it.querySelector('[data-act]');
      if (b) b.onclick = function (e) {
        e.stopPropagation();
        if (b.dataset.act === 'add') {
          Net.send({ t: 'friend:add', via: 'main', pid: pid });
        } else {
          App.confirm('删除好友？', '会话不会被删除，只是从好友列表移除', function () {
            Net.send({ t: 'friend:del', via: 'main', pid: pid });
          });
        }
      };
      it.onclick = function () {
        if (it.dataset.add) return;
        box.remove();
        if (f_uid_of(list, pid)) open(f_uid_of(list, pid));
        else App.toast('对方暂无可聊天的账号');
      };
    });
  }
  function f_uid_of(list, pid) {
    for (var i = 0; i < list.length; i++) if (list[i].pid === pid) return list[i].uid;
    return '';
  }

  function open(uid) {
    uid = U(uid);
    lastUnread = Number(unread[uid]) || 0;
    cur = uid; unread[uid] = 0; readAt[uid] = Date.now(); msgs = []; unreadDividerId = '';
    /* v92：查看消息后，通知栏那条和软件角标自动消除（按会话精确取消） */
    try { Notifier.cancelByKey('chat:' + U(uid)); } catch (e) { }
    clearTimeout(histTimer); histTry = 0; histFor = uid;
    syncDot();
    var c = contacts.filter(function (x) { return String(x.uid) === String(uid); })[0] || friendCache[String(uid)] || {};
    var t = document.createElement('div');
    t.className = 'thread'; t.id = 'thread';
    t.innerHTML =
      '<header><div class="back" id="th-back">‹</div><div class="a">' + Avatar.svg(c.avatar, 34) + '</div>' +
      '<div><div class="n">' + esc(c.nick || '玩家') + '</div><div class="s" id="th-st">' +
      (c.sys ? '系统' : (c.online ? '在线' : '离线')) + '</div></div>' +
      '<div style="flex:1"></div>' +
      '<div class="back" id="th-manage">管理</div>' +
      '<div class="back" id="th-call">📞</div>' +
      '<div class="back" id="th-vid">📹</div>' +
      '<div class="back" id="th-info">⋯</div></header>' +
      '<div class="msgs" id="msgs"></div>' +
      '<div class="composer">' +
      '<div class="ic" id="c-voice">🎙</div>' +
      '<div class="input" id="c-input" contenteditable="true" data-ph="' +
        (App.disguise() ? '邀请好友开局…' : '说点什么…') + '"></div>' +
      '<div class="ic" id="c-emoji">😊</div>' +
      '<div class="ic" id="c-plus">＋</div>' +
      '<div class="ic" id="c-send" style="background:var(--jade);color:#04281f">➤</div>' +
      '</div>' +
      '<input type="file" id="f-img" accept="image/*" class="hidden">' +
      '<input type="file" id="f-vid" accept="video/*" class="hidden">' +
      '<input type="file" id="f-file" class="hidden">';
    document.getElementById('pages').appendChild(t);
    /* v41：每次开会话重置滚动状态；手势监听只绑一次 */
    userMoved = false; scrollAnchor = null; anchorToken++;
    bindScrollGuards();
    /* v81：history 未到达 / 串台被拦时，先停在最新，绝不出现「点开是最开始的消息」 */
    var mb0 = document.getElementById('msgs');
    if (mb0) { try { mb0.scrollTop = mb0.scrollHeight; } catch (e) { } }
    document.getElementById('th-back').onclick = close;
    /* 会话内「管理」：一键进入消息多选删除；长按单条消息也能删除 */
    var mg = document.getElementById('th-manage');
    if (mg) mg.onclick = function () {
      if (selMode === 'msg') exitSel();
      else { selMode = 'msg'; selMsgs.clear(); renderMsgs(); App.toast('勾选要删除的消息'); }
    };
    /* 右上角「⋯」：加好友 / 看 UID。
       以前添加好友只能手动输 UID 或昵称，在会话里没法直接把对方加成好友。 */
    document.getElementById('th-info').onclick = function () {
      var acts = [
        ['👥 加为好友', function () {
          Net.send({ t: 'friend:add', via: 'main', q: uid });
          App.toast('已发送好友请求');
        }],
        ['📋 复制对方 UID', function () {
          /* v63：以前只 toast 显示、根本没写剪贴板，好友空间当然粘不出来 */
          if (window.DDZCopy) window.DDZCopy(uid);
          else App.toast('UID：' + uid);
        }]];
      try { App.sheet(acts); } catch (e) { App.toast('UID：' + uid); }
    };
    /* v102：系统通知会话「只读」= 不能发消息 / 不能打电话 / 不能加好友，
       但【删除完全开放】：右上角「管理」多选删除、长按单条删除、
       长按菜单「清空通知」三条都能用。
       只隐藏不删除 DOM，open() 后面仍会给这些元素绑事件，删了会抛错。 */
    var isSys = (String(uid) === 'u_sys_notice');
    if (isSys) {
      var cm = t.querySelector('.composer'); if (cm) cm.style.display = 'none';
      ['th-call', 'th-vid', 'th-info'].forEach(function (k) {
        var e2 = document.getElementById(k); if (e2) e2.style.display = 'none';
      });
      var ths = document.getElementById('th-st'); if (ths) ths.textContent = '系统通知';
      /* 管理按钮必须保留：它是多选删除的入口 */
      var mgb = document.getElementById('th-manage');
      if (mgb) { mgb.style.display = ''; mgb.textContent = '管理'; }
    }
    document.getElementById('th-call').onclick = function () { Call.start(uid, 'audio'); };
    document.getElementById('th-vid').onclick = function () { Call.start(uid, 'video'); };
    document.getElementById('c-send').onclick = sendText;
    document.getElementById('c-emoji').onclick = togglePanel;
    document.getElementById('c-plus').onclick = plusMenu;
    // 左滑 / 右滑均可返回
    Nav.push(close, 'thread');
    bindVoice(document.getElementById('c-voice'));
    var inp = document.getElementById('c-input');
    /* v121 第十五轮：中文/日文输入法选词时按 Enter 会派发 keydown(Enter)，
       以前直接 sendText() 会把还在组合中的拼音串发出去，preventDefault 还会
       打断输入法确认。compositionend 延后一拍清标志，兜住「end 先于 keydown」
       的 WebView；isComposing / keyCode 229 再兜一层国产输入法。 */
    var composing = false;
    inp.addEventListener('compositionstart', function () { composing = true; });
    inp.addEventListener('compositionend', function () { setTimeout(function () { composing = false; }, 0); });
    inp.addEventListener('keydown', function (e) {
      if (composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
    });
    inp.addEventListener('input', function () { Net.send({ t: 'typing', to: uid }); });
    document.getElementById('f-img').onchange = function (e) { sendFile(e.target.files[0], 'image'); };
    document.getElementById('f-vid').onchange = function (e) { sendFile(e.target.files[0], 'video'); };
    document.getElementById('f-file').onchange = function (e) { sendFile(e.target.files[0], 'file'); };
    /* v41：会话被删过后，好友名单点开时先让服务端把会话放回列表（旧消息仍不显示） */
    if (!contacts.some(function (x) { return String(x.uid) === String(uid); })) {
      Net.send({ t: 'chat:reopen', with: uid });
    }
    /* v72：history 丢包 / 后台补投延迟时，会话会一直是空白。
       先给占位，再按 1.8s / 3.6s / 7.2s 重发三次，到达即停。 */
    var mb = document.getElementById('msgs');
    if (mb) mb.innerHTML = '<div class="empty" style="opacity:.6">正在加载消息…</div>';
    function askHistory() {
      if (!cur || U(cur) !== U(histFor)) return;
      Net.send({ t: 'chat:history', with: histFor });
      histTry++;
      if (histTry < 4) histTimer = setTimeout(askHistory, 1800 * histTry);
    }
    askHistory();
    renderList(); syncDot();
  }
  function close() {
    clearTimeout(histTimer); histTimer = null; histFor = '';
    var t = document.getElementById('thread'); if (t) t.remove();
    cur = null; closePanel();
    exitSel();
    try { Nav.drop('thread'); } catch (e) { }
  }
  /* 会话顶部状态与列表保持一致（真实在线 / 离线） */
  function paintThreadState() {
    var s = document.getElementById('th-st');
    if (!s || !cur) return;
    var c = contacts.filter(function (x) { return x.uid === cur; })[0];
    if (!c) return;
    s.textContent = c.sys ? '系统通知' : (c.online ? '在线' : '离线');
    s.className = 's ' + (c.online ? 'on' : 'off');
  }
  /* v41：新消息只 append 一个节点；整表 innerHTML 重建是滑动卡顿的主因 */
  function pushMsg(m) {
    if (msgs.length && String(msgs[msgs.length - 1].id) === String(m.id)) return;
    msgs.push(m); if (msgs.length > 300) msgs.shift();
    var box = document.getElementById('msgs'); if (!box) return;
    var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 70;
    var wrap = document.createElement('div');
    wrap.innerHTML = msgHtml(m);
    bindMsgNodes(wrap);
    while (wrap.firstChild) box.appendChild(wrap.firstChild);
    try { observeVisible(); } catch (e) { }   /* v92：新到达的气泡也要等滚进可视区 */
    paintMsgBar();
    /* 只跟随一次，不启动「进入会话」那套多轮重试，用户正在翻历史时不会被拉回 */
    if (atBottom || !userMoved) {
      scrollAnchor = { type: 'bottom' };
      box.scrollTop = box.scrollHeight;
      setTimeout(function () {
        var bb = document.getElementById('msgs');
        if (bb && !userMoved) bb.scrollTop = bb.scrollHeight;
      }, 120);
    }
  }
  function dropMsgNodes(ids) {
    var b = document.getElementById('msgs');
    if (b) b.querySelectorAll('.msg').forEach(function (el) {
      if (ids.indexOf(String(el.dataset.id)) >= 0) el.remove();
    });
    paintMsgBar();
  }

  function renderMsgs() {
    var box = document.getElementById('msgs'); if (!box) return;
    var html = '';
    msgs.forEach(function (x) {
      if (unreadDividerId && String(x.id) === unreadDividerId)
        html += '<div class="unread-divider">以下为新消息</div>';
      html += msgHtml(x);
    });
    box.innerHTML = html;
    bindMsgNodes(box);
    try { observeVisible(); } catch (e) { }   /* v92：可视区才算已读 */
    /* v72：进入/刷新会话即把全部图片/视频/文件/语音入队缓存（不再跳过视频大文件）。
        命中本地一个网络字节都不发，外部软件扫不到缓存。 */
    try { if (window.MediaCache && MediaCache.warmChat) MediaCache.warmChat(msgs); } catch (e) { }
    paintMsgBar();
    var mg = document.getElementById('th-manage');
    if (mg) mg.textContent = selMode === 'msg' ? '完成' : '管理';
  }
  /* 单条消息 HTML 独立出来：新消息只生成一个节点并绑定 */
  function msgHtml(m) {
    var me = String((App.me() && App.me().uid) || '');
      /* 本机身份还没恢复（重连时序）时不要把所有消息判成对方：
         用 fromPid 与当前会话的另一方比对，兜底成「不是对方就是我」。 */
      var isMe = me ? (String(m.from) === me)
                    : (cur ? (String(m.from) !== String(cur)) : false);
      var who = isMe ? App.me() : (contacts.filter(function (c) { return String(c.uid) === String(m.from); })[0] || {});
      var av = Avatar.svg(who.avatar, 32);
      var body = bubble(m);
      var pick = selMode === 'msg'
        ? '<div class="pick' + (selMsgs.has(String(m.id)) ? ' on' : '') + '" data-mpick="' + m.id + '"></div>'
        : '';
      // 对方的消息带昵称，一眼分得清是谁说的
      var nm = (!isMe && who.nick) ? '<div class="who">' + esc(who.nick) + '</div>' : '';
       /* v72：图片/视频/文件/语音下方显示缓存进度（百分比 / 已缓存） */
       var ctip = '';
       if (m.url && /^(image|video|file|voice)$/.test(m.kind || ''))
         ctip = '<div class="cache-tip" data-cache="' + esc(m.url) + '">缓存中…</div>';
       return '<div class="msg ' + (isMe ? 'me' : '') + (selMsgs.has(String(m.id)) ? ' picked' : '') + '" data-id="' + m.id + '">' +
         pick +
         '<div class="a">' + av + '</div><div class="bcol">' + nm + '<div class="bub ' + (m.kind || 'text') + '">' + body + ctip +
         '<div class="time">' + fmt(m.ts) +
         (isMe ? (function () { var rd = m.read || readAck.has(String(m.id));
           return '<span class="rd' + (rd ? ' yes' : '') + '">' + (rd ? '已读' : '未读') + '</span>'; })() : '') +
         '</div></div></div></div>';
  }
  /* 绑定可复用：renderMsgs 传整个容器，pushMsg 传只包含新节点的包裹层 */
  /* v73：缓存完成后把气泡内的媒体切到私有缓存地址；blob 地址不能拼查询串，
     其余加一个时间戳强制 GIF 从第一帧重播。只处理同一条 .msg，不误伤别条。 */
  function refreshBubbleMedia(tip, url) {
    try {
      var msg = tip.closest ? tip.closest('.msg') : null;
      if (!msg || !window.MediaCache) return;
      var local = MediaCache.get ? MediaCache.get(url) : null;
      if (!local) return;
      var target = local;
      if (!/^(blob|data):/i.test(target))
        target = target + (target.indexOf('?') >= 0 ? '&' : '?') + 'v73=' + Date.now();
      msg.querySelectorAll('.thumb img,.bub img').forEach(function (im) {
        if (im.dataset.v73done) return;
        im.dataset.v73done = '1';
        im.onerror = null;
        im.src = target;
      });
      var vd = msg.querySelector('.thumb video');
      if (vd && !/^(blob|data):/i.test(local)) {
        try { vd.src = local; vd.load(); } catch (e) { }
      }
    } catch (e) { }
  }

  function bindMsgNodes(root) {
    /* v72：逐条订阅缓存进度，DOM 被重绘时旧订阅自动作废 */
    try {
      if (window.MediaCache && MediaCache.watch) root.querySelectorAll('[data-cache]').forEach(function (el) {
        var u = el.getAttribute('data-cache');
        MediaCache.watch(u, function (pct, done) {
          if (!el.parentNode) return;
          el.textContent = done ? '已缓存' : (pct > 0 ? ('缓存 ' + pct + '%') : '缓存中…');
          el.className = 'cache-tip' + (done ? ' done' : '');
          /* v73：缓存完成那一刻把这条消息里的动图/视频切到本地地址并重新播放。
             以前只改文字，动图停在直链首帧 → 「缓存完了没自动播」。 */
          if (done) refreshBubbleMedia(el, u);
        });
      });
    } catch (e) { }

    root.querySelectorAll('[data-join]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var g = String(b.dataset.join || '').trim();
        if (!g) return;
        Net.send({ t: 'invite:join', gid: g });
        Sfx.click();
      };
    });
    /* 缩略图：取回 blob 再显示，避免直链在某些 WebView 下渲染失败 */
    root.querySelectorAll('.thumb').forEach(function (th) {
      var src = th.getAttribute('data-src');
      var kind = th.getAttribute('data-kind');
      var nm = th.getAttribute('data-name');
      var vd = th.querySelector('video');
      if (kind === 'video') {
        // v66：首帧仍用直链 metadata，同时把正片缓存到 App 私有区；
        // 已经缓存过就直接用本地 objectURL，点开播放器 0 等待。
        try {
          if (window.MediaCache) {
            var vhit = MediaCache.get(src);
            if (vhit && vd) vd.src = vhit;
            /* v68：缩略图不再自动整包预取 —— 1GB 视频一进会话就后台下载会吃满流量。
               只在用户点开播放器时缓存一次，之后永久命中本地。 */
          }
        } catch (e) { }
        th.onclick = function (e) { e.stopPropagation(); App.viewMedia(src, true, nm); };
        return;
      }
      var show = function (u) {
        var ld = th.querySelector('.tload'); if (ld) ld.remove();
        var im = document.createElement('img');
        im.src = u; im.alt = '图片';
        th.appendChild(im);
      };
      /* v66：统一走私有缓存，命中即秒出；未命中回源一次并自动缓存，下次不再向服务器要内容 */
      try {
        if (window.MediaCache && MediaCache.resolve) {
          MediaCache.resolve(src).then(show)['catch'](function () { show(src); });
        } else {
          fetch(src, { credentials: 'same-origin' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.blob();
          }).then(function (b) { show(URL.createObjectURL(b)); })
            ['catch'](function () { show(src); });
        }
      } catch (e) { show(src); }
      th.onclick = function (e) { e.stopPropagation(); App.viewMedia(src, false, nm); };
    });
    root.querySelectorAll('.bub img,.bub video').forEach(function (el) {
      var nm = el.closest('.msg') ? (el.getAttribute('src') || '').split('/').pop() : '';
      el.onclick = function (e) { e.stopPropagation(); App.viewMedia(el.getAttribute('src'), el.tagName === 'VIDEO', nm); };
      // 图片加载失败 → 显示可重试的占位，避免只剩一块空白
      if (el.tagName === 'IMG') {
        el.onerror = function () {
          if (el.dataset.bad) return;
          el.dataset.bad = '1';
          var d = document.createElement('div');
          d.className = 'imgbad';
          d.textContent = '图片加载失败 · 点此重试';
          /* 探一下真实原因再写进提示：
             404 = 服务器上文件没了；0/网络错误 = 被拦或连不上（多半是混合内容没放行）。
             以前只有一个笼统的「加载失败」，根本没法判断是哪种。 */
          try {
            fetch(el.getAttribute('src'), { method: 'GET' }).then(function (r) {
              d.textContent = '图片加载失败（HTTP ' + r.status + '）· 点此重试';
            })['catch'](function () {
              d.textContent = '图片加载失败（网络被拦截）· 点此重试';
            });
          } catch (e) { }
          d.onclick = function () { delete el.dataset.bad; el.style.display = ''; d.remove(); el.src = el.getAttribute('src') + (el.src.indexOf('?') >= 0 ? '&' : '?') + 'r=' + Date.now(); };
          el.style.display = 'none';
          if (el.parentNode) el.parentNode.insertBefore(d, el);
        };
      }
    });
    root.querySelectorAll('[data-play]').forEach(function (b) {
      /* v66：语音也后台缓存一份（只改预取，不动播放/防重复播逻辑） */
      try { if (window.MediaCache) MediaCache.prefetch(b.dataset.play); } catch (e) { }
      b.onclick = function (e) { e.stopPropagation(); playVoice(b.dataset.play, b); };
    });
    /* 图片 / 视频 / 文件支持保存；短语音不提供下载（点一下直接播就行，存下来没意义） */
    root.querySelectorAll('[data-save],[data-dl]').forEach(function (b) {
      var a = b.tagName === 'A' ? b : null;
      var u = String((a && a.getAttribute('href')) || b.dataset.save || b.dataset.dl || '');
      var nm = String((a && a.getAttribute('download')) || b.dataset.name || '');
      if (isVoiceUrl(u, nm)) { try { b.remove(); } catch (e) { b.style.display = 'none'; } return; }
      if (a) {
        a.onclick = function (e) {
          e.preventDefault(); e.stopPropagation();
          saveToDevice(a.getAttribute('href'), a.getAttribute('download') || 'file');
        };
        return;
      }
      b.onclick = function (e) {
        e.stopPropagation();
        saveToDevice(b.dataset.save || b.dataset.dl, b.dataset.name || 'file');
      };
    });
  /* 判断是否为语音：短语音不给下载入口 */
  function isVoiceUrl(u, nm) {
    var t = (String(u || '') + ' ' + String(nm || '')).toLowerCase();
    return /\.(m4a|aac|mp3|wav|ogg|opus|webm)(\?|$| )/.test(t) || t.indexOf('kind=voice') >= 0 || t.indexOf('/voice') >= 0;
  }

    /* 视频 / 图片长按也能保存 */
    root.querySelectorAll('.bub video,.bub img').forEach(function (el) {
      longPress(el, function () {
        saveToDevice(el.src, (el.src || '').split('/').pop() || 'file');
      });
    });
    root.querySelectorAll('[data-mpick]').forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); toggleMsg(b.dataset.mpick); };
    });
    root.querySelectorAll('.msg').forEach(function (el) {
      if (selMode === 'msg') {
        el.onclick = function () { toggleMsg(el.dataset.id); };
        return;
      }
      longPress(el, function () {
        App.sheet([
          ['🗑 删除这条消息', function () {
            App.confirm('删除这条消息？', '只在你这边删除，对方仍能看到', function () {
              Net.send({ t: 'chat:del', id: el.dataset.id, with: cur });
            });
          }],
          ['☑️ 多选删除', function () { enterMsgSel(el.dataset.id); }],
          ['🧹 清空' + (String(cur) === 'u_sys_notice' ? '通知' : '整个会话'), function () {
            var sysc = (String(cur) === 'u_sys_notice');
            App.confirm(sysc ? '清空全部系统通知？' : '清空与该联系人的全部消息？',
              sysc ? '只在你这边清空' : '只在你这边清空，对方仍能看到', function () {
              Net.send({ t: 'chat:delthread', with: cur });
              App.toast(sysc ? '通知已清空' : '会话已清空');
            });
          }]
        ]);
      });
    });
  }

  function bubble(m) {
    /* 隐私伪装开启后：会话里的**全部内容**（文字 / 图片 / 视频 / 文件 / 表情 / 语音）
       一律显示为「邀请你开局」卡片，通知栏和会话列表同样如此。
       这样别人拿到手机，从通知栏一路点到会话里，看到的都只是打牌邀请。
       seed 用消息 id，保证同一条消息每次渲染出的邀请文案稳定一致，不会跳变。 */
    /* v93：底层仍是真实消息，只在这里按「本侧会话归属 + 隐私开关」决定展示。
       Display.refresh() 会在开关拨动时重绘，历史消息随即在真实/广告间来回切。 */
    if (Display.mode('chat') === 'ad') {
      var adTxt = Display.ad(m);
      /* Q3=A：房间邀请换广告文案，但「加入房间」按钮保留、点了照常生效；
         隐私来电则是纯广告文本、没有任何按钮、点了不跳通话。 */
      if (m.kind === 'invite') {
        var ag = esc(String(m.gid || ''));
        return '<div class="invcard" data-gid="' + ag + '">' +
          '<div class="ic">🎮</div><div class="ib"><div class="it">' + esc(adTxt) + '</div>' +
          '<div class="id">' + esc(adTxt) + '</div></div>' +
          '<button class="ij" data-join="' + ag + '">加入房间</button></div>';
      }
      return '<div class="invmsg">' + esc(adTxt) + '</div>' +
        '<div class="time">' + fmt(m.ts) + '</div>';
    }
    /* 真实态下的来电文字（隐私关掉后历史来电消息切回真实文案）。
       v96：未接来电底层存真实文案，主叫视角换一句通顺的，且不带任何按钮。 */
    if (m.kind === 'call') {
      var ct = m.text || (m.callMode === 'video' ? '对方正在邀请视频通话' : '对方正在邀请语音通话');
      if (m.callMissed && U(m.from) === U(App.me().uid))
        ct = '你发起的' + (m.callMode === 'video' ? '视频' : '语音') + '通话邀请，对方未接听';
      return '<div class="invmsg">📞 ' + esc(ct) +
        '</div><div class="time">' + fmt(m.ts) + '</div>';
    }
    if (m.kind === 'sticker') {
      /* 与隐私空间同样的问题：m.sticker 缺失时直接取 .pack 会抛错，
         导致整条消息渲染不出来。这里做健壮降级。 */
      var st = m.sticker || {};
      var sid = (st.id == null ? '' : String(st.id));
      try {
        if (st.pack === 'emoji') return '<div style="font-size:44px;line-height:1.2">' + (Stickers.EMOJI[sid] || '🙂') + '</div>';
        var svg = (typeof Stickers.html === 'function') ? Stickers.html(st.pack, sid) : '';
        return svg || ('<div style="font-size:42px">' + (Stickers.EMOJI[sid] || '🙂') + '</div>');
      } catch (e) { return '<div style="font-size:42px">🙂</div>'; }
    }
    /* 邀请卡片：点「加入房间」直接进牌桌 */
    if (m.kind === 'invite') {
      var g = String(m.gid || '');
      return '<div class="invcard" data-gid="' + esc(g) + '">' +
        '<div class="ic">🎮</div>' +
        '<div class="ib"><div class="it">' + esc(m.nick || '好友') + ' 邀请你打牌</div>' +
        '<div class="id">房间号 <b>' + esc(g) + '</b> · ' + esc(ruleText(m.rule)) + '</div></div>' +
        '<button class="ij" data-join="' + esc(g) + '">加入房间</button></div>';
    }
    /* 图片：加载失败会给出「点此重试」的占位，不再是一片空白 */
    /* 图片：会话里显示缩略图（限宽限高、居中裁切），点一下看大图。
       渲染统一走 blob：先取回二进制再生成 objectURL，这样绕开
       Content-Type / Range 在部分 WebView 上导致的「HTTP 200 但加载失败」。 */
    if (m.kind === 'image') {
      return '<div class="thumb" data-src="' + Net.abs(m.url) + '" data-name="' + esc(m.name || 'image.jpg') + '" data-kind="image">' +
        '<div class="tload">…</div></div>';
    }
    /* 视频：缩略图用首帧（preload=metadata 足够拿到），点一下打开播放器。
       playsinline 必须有，否则安卓 WebView 交给系统播放器 → 全屏黑屏。 */
    if (m.kind === 'video') {
      var vu = Net.abs(m.url);
      return '<div class="thumb vid" data-src="' + vu + '" data-name="' + esc(m.name || 'video.mp4') + '" data-kind="video">' +
        '<video src="' + vu + '" preload="metadata" playsinline webkit-playsinline muted></video>' +
        '<div class="tplay">▶</div><div class="tbadge">视频</div></div>';
    }
    /* 语音：波形 + 时长 + 播放按钮（播放失败会明确提示） */
    if (m.kind === 'voice') {
      var w = '';
      var n = Math.min(18, Math.max(5, Math.round(m.dur || 1) * 2));
      for (var i = 0; i < n; i++) {
        var h = 6 + (Math.abs(Math.sin(i * 1.7 + (m.id || '').length)) * 14);
        w += '<i style="height:' + h.toFixed(0) + 'px"></i>';
      }
      var vu = Net.abs(m.url);
      var vn = String(m.name || ('voice_' + (m.id || '') + '.m4a'));
      return '<div class="wave">' + w + '</div><span class="du">' + (m.dur || 0) + '″</span>' +
        '<span data-play="' + vu + '" style="font-size:16px">▶</span>' +
        '<span class="msave" data-save="' + vu + '" data-name="' + esc(vn) + '" title="保存">⬇</span>';
    }
    /* 文件：显示真实类型图标与后缀，用 a 标签下载（WebView 里 window.open 常被拦） */
    if (m.kind === 'file') {
      var nm = String(m.name || '文件');
      var ext = (nm.split('.').pop() || '').toLowerCase();
      var ic = ICON[ext] || '📄';
      return '<div class="filebub">' +
        '<div class="fic">' + ic + '</div>' +
        '<div class="fmid"><div class="fname">' + esc(nm) + '</div>' +
        '<div style="font-size:10px;opacity:.7">' + (ext ? ext.toUpperCase() + ' · ' : '') + size(m.size) + '</div></div>' +
        /* v99 Q5=A：原来是裸 <a download target=_blank>，APK 的 WebView 没有下载监听，
           点了经常毫无反应、或存到不明位置文件管理器找不到。改成和图片/视频一样的
           data-save 通道 → saveToDevice → 原生 saveCached（Downloads + MediaScanner 立即可见）。 */
        '<span class="fdl" data-save="' + Net.abs(m.url) + '" data-name="' + esc(nm) + '" title="保存到手机">⬇</span></div>';
    }
    return esc(m.text || '');
  }

  var lastUnread = 0, unreadDividerId = '';
  function bindScrollGuards() {
    var b = document.getElementById('msgs');
    if (!b || b.dataset.v41scroll) return;
    b.dataset.v41scroll = '1';
    /* 只认真实手势：touch / 滚轮 / 鼠标按下。程序设置 scrollTop 不会触发这些事件 */
    ['touchstart', 'touchmove', 'wheel', 'mousedown'].forEach(function (ev) {
      b.addEventListener(ev, function () { userMoved = true; }, { passive: true });
    });
  }
  function applyAnchor(tok, force) {
    var b = document.getElementById('msgs'); if (!b) return;
    if (tok !== anchorToken) return;
    if (!force && userMoved) return;
    var anc = scrollAnchor || { type: 'bottom' };
    var topOf = function (box) {
      if (anc.type !== 'unread') return box.scrollHeight;
      var all = box.querySelectorAll('.msg');
      var el = anc.id ? box.querySelector('.msg[data-id="' + anc.id + '"]') : null;
      if (!el && anc.n > 0) {
        /* v81：n 只是兜底。未读数超过可见历史时直接到最新，
           绝不因为 n 过大而滚回第一条（「点开是最开始的消息」的真因之一）。 */
        if (anc.n >= all.length) return box.scrollHeight;
        var idx = Math.max(0, Math.min(all.length - 1, all.length - anc.n));
        el = all[idx];
      }
      if (!el) return box.scrollHeight;
      /* 相对差值不受 offsetParent / flex / contain 影响 */
      var d = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      return Math.max(0, box.scrollTop + d - 8);
    };
    b.scrollTop = topOf(b);
    /* 容器刚建好时高度常为 0，图片/视频加载后还会变高：
       这几轮重试都用同一个锚点，不会再被「滚到底」的旧回调抢走 */
    [0, 60, 180, 400, 800, 1500].forEach(function (ms) {
      setTimeout(function () {
        if (tok !== anchorToken || (!force && userMoved)) return;
        var box = document.getElementById('msgs'); if (!box) return;
        box.scrollTop = topOf(box);
      }, ms);
    });
    b.querySelectorAll('img,video').forEach(function (im) {
      if (im.complete || im.dataset.v41im) return;
      im.dataset.v41im = '1';
      ['load', 'loadeddata', 'error'].forEach(function (ev) {
        im.addEventListener(ev, function () {
          setTimeout(function () { applyAnchor(tok, force); }, 0);
        }, { once: true });
      });
    });
  }
  function scrollBottom() {
    scrollAnchor = { type: 'bottom' };
    applyAnchor(++anchorToken, !userMoved);
  }
  /* v82：用户确认改为「新消息分隔线 + 直接到最新」。
     分隔线由 renderMsgs() 依据 firstUnreadId 画在第一条未读前，
     这里只负责滚到底部；图片/视频加载导致高度变化仍由 applyAnchor 多轮兜底。 */
  function scrollToUnread(firstId) {
    userMoved = false;
    if (firstId) unreadDividerId = String(firstId);
    scrollAnchor = { type: 'bottom' };
    applyAnchor(++anchorToken, true);
  }

  /* v73：自己一发消息就无条件回到最新。
     旧逻辑 userMoved 被手势置 true 后永不复位，pushMsg 的
     「atBottom || !userMoved」就再也不滚 —— 表现为发完新消息还要手动往下拖。 */
  function forceBottom() {
    userMoved = false; scrollAnchor = { type: 'bottom' };
    var b = document.getElementById('msgs');
    if (b) { try { b.scrollTop = b.scrollHeight; } catch (e) { } }
    try { applyAnchor(++anchorToken, true); } catch (e) { }
  }
  function send(obj) {
    forceBottom();
    Net.send(Object.assign({ t: 'chat', to: cur }, { msg: obj }));
  }

  function sendText() {
    var el = document.getElementById('c-input');
    var txt = el.innerText.replace(/\n$/, '').trim();
    if (!txt) return;
    el.innerHTML = '';
    send({ kind: 'text', text: txt });
    Sfx.send();
  }
  function sendSticker(pack, id) {
    send({ kind: 'sticker', sticker: { pack: pack, id: id } });
    Sfx.send(); closePanel();
  }
  function sendFile(file, kind) {
    if (!file) return;
    /* v68：上限 1GB；>8MB 自动走分片直传，进度按 10% 一档提示，不刷屏 */
    if (file.size > 1024 * 1024 * 1024) return App.toast('文件太大，上限 1GB');
    App.toast('发送中…');
    var lastPct = -1;
    Net.upload(file, kind, 0, function (p) {
      var pct = Math.floor(p * 10) * 10;
      if (pct !== lastPct && pct < 100) { lastPct = pct; App.toast('发送中 ' + pct + '%'); }
    }).then(function (r) {
      if (r.err) return App.toast(r.err);
      send({ kind: kind, url: r.url, name: r.name, size: r.size, mime: r.mime });
      App.toast('已发送');
    }).catch(function () { App.toast('发送失败'); });
  }

  /* ---------------- 语音（原生录音优先，Web 录音兜底） ---------------- */
  function bindVoice(btn) {
    if (!btn) return;
    Rec.hold(btn, function (r) {
      App.toast('发送中…');
      Net.upload(r.file, 'voice', r.dur).then(function (up) {
        if (up.err) return App.toast(up.err);
        send({ kind: 'voice', url: up.url, dur: r.dur, name: r.file.name, size: r.file.size });
        App.toast('已发送');
      }).catch(function () { App.toast('发送失败'); });
    });
  }
  function startRec() {
    if (rec) return;
    rec = 1;
    Rec.start(function (err) {
      if (err) { rec = null; return App.toast(err); }
      recStart = Date.now(); canceling = false;
      Sfx.rec(); showRecBar();
    });
  }
  function stopRec(cancel) {
    if (!rec) return;
    canceling = cancel;
    rec = null; hideRecBar();
    Rec.stop().then(function (r) {
      if (canceling || !r) return;
      App.toast('发送中…');
      Net.upload(r.file, 'voice', r.dur).then(function (up) {
        if (up.err) return App.toast(up.err);
        send({ kind: 'voice', url: up.url, dur: r.dur, name: r.file.name, size: r.file.size });
      });
    });
  }
  function showRecBar() {
    var b = document.createElement('div');
    b.className = 'recbar'; b.id = 'recbar';
    b.innerHTML = '<span class="dotrec"></span><span>录音中 <b id="rect">0</b>″</span><span style="color:var(--sub);font-size:11px">松开发送</span>';
    document.getElementById('thread').appendChild(b);
    recTimer = setInterval(function () {
      var e = document.getElementById('rect');
      if (e) e.textContent = Math.round((Date.now() - recStart) / 1000);
    }, 300);
  }
  function hideRecBar() {
    clearInterval(recTimer);
    var b = document.getElementById('recbar'); if (b) b.remove();
  }
  var audioEl = null;
  /* 短语音播放：先尝试直接播；失败则把文件整段取回做成 Blob 再播。
     短录音常因缺少时长头信息 / 服务端 Content-Type 不对而直接播失败，
     走 Blob + 显式 MIME 可以绕过这类问题。 */
  function playVoice(url, btn) {
    if (audioEl) { audioEl.pause(); audioEl = null; }
    btn.textContent = '⏸';
    /* 之前的问题：直链 error 与 play() rejection 都会触发兜底，
       同一条语音被播两遍（听感就是回声/重音）；而且只要兜底前发生过一次
       error，即使最后播成功了也会弹「播放失败」。
       现在用 played 标记：任何一路真的出声了就算成功，不再重复播放、
       也不再弹多余的失败提示 —— 只有两条路都走不通才提示。 */
    var played = false, tried = false;
    var reset = function (msg) {
      if (played) { btn.textContent = '▶'; audioEl = null; return; }
      btn.textContent = '▶';
      audioEl = null;
      if (msg) App.toast('语音播放失败：' + msg);
    };
    function attach(a) {
      audioEl = a;
      a.onplaying = function () { played = true; };
      a.onerror = function () { fallback('音频无法加载（格式不支持或文件已失效）'); };
      a.onended = function () { btn.textContent = '▶'; audioEl = null; };
      var pr = a.play();
      if (pr && pr.catch) pr.catch(function (e) { fallback(''); });
    }
    /* 兜底只走一次 */
    function fallback(msg) {
      if (played || tried) { return; }
      tried = true;
      blobFallback(msg);
    }
    function blobFallback(firstMsg) {
      try {
        fetch(url).then(function (r) {
          // 用服务端返回的真实 Content-Type，别再靠后缀猜
          // （url 是 /api/file/xxx，根本没有后缀，之前全被猜成 webm）
          var ct = (r.headers && r.headers.get ? r.headers.get('Content-Type') : '') || '';
          return r.arrayBuffer().then(function (buf) { return { buf: buf, ct: ct }; });
        }).then(function (o) {
          var type = (o.ct || '').split(';')[0].trim();
          if (!type || type === 'application/octet-stream') type = 'audio/mp4';
          var b = new Blob([o.buf], { type: type });
          var a = new Audio(URL.createObjectURL(b));
          a.onplaying = function () { played = true; };
          a.onended = function () { btn.textContent = '▶'; URL.revokeObjectURL(a.src); audioEl = null; };
          a.onerror = function () { played = false; reset('格式不支持'); };
          audioEl = a;
          var p = a.play();
          if (p && p.catch) p.catch(function (e) { played = false; reset((e && e.message) || '无法播放'); });
        }).catch(function () { reset('下载失败'); });
      } catch (e) { reset('无法播放'); }
    }
    var a0 = new Audio(url);
    a0.preload = 'auto';
    a0.onerror = function () { fallback(''); };
    attach(a0);
  }

  /* ---------------- 表情面板 ---------------- */
  /* 面板打开时补一次同步：自动登录 / 网络慢 / 先开面板后连上服务器，
     都会让「服务器传好了但面板是空的」。30 秒内不重复请求。 */
  function maybeSyncStickers(done) {
    try {
      if (!window.Stickers || !Stickers.syncGlobal) return;
      /* v49：缓存里已有 1 包就再也不重拉，导致服务器上新存的说明文字永远下不来 */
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
  /* 服务器同步状态（包数 / 张数 / 失败原因），显示在面板顶上，
     一眼就能分辨「没上传」还是「App 没同步」。 */
  function syncTip() {
    try {
      var i = Stickers.syncInfo || {};
      if (i.err) return '☁ ' + esc(i.err);
      if (i.packs) return '☁ 服务器 ' + i.packs + ' 包 / ' + i.items + ' 张 · 已同步 · <b style="color:var(--gold)">v49</b>';
    } catch (e) { }
    return '☁ 还没同步过服务器表情包';
  }
  function togglePanel() {
    if (panel) return closePanel();
    panel = document.createElement('div');
    panel.className = 'emoji-panel'; panel.id = 'emoji-panel';
    var big = !!(window.Stickers && Stickers.isBig && Stickers.isBig());
    var pk0 = defaultStickPack();
    var defP = (pk0 && pk0.items && pk0.items.length) ? 'pack' : 'emoji';
    /* 服务器/导入的表情包直接进面板，并且默认打开这一页 ——
       以前面板只有系统 Emoji，上传成功的动图只能去「＋表情包」弹窗里找，
       用户看到的就是「传上去了，可手机里用不了」。 */
    panel.innerHTML = '<div class="ep-bar"><button class="ep-add" id="ep-add">＋ 表情包</button>' +
      '<button class="ep-add' + (big ? ' on' : '') + '" id="ep-big">大图</button></div>' +
      '<div class="tabs"><button data-p="pack"' + (defP === 'pack' ? ' class="on"' : '') + '>' +
        esc(pk0 ? (pk0.name || '表情包') : '表情包') + '</button>' +
      '<button data-p="emoji"' + (defP === 'emoji' ? ' class="on"' : '') + '>Emoji</button></div>' +
      '<div id="emo-synctip" style="font-size:10px;color:var(--sub);padding:2px 6px 4px">' + syncTip() + '</div>' +
      '<div class="grid' + (big ? ' big' : '') + '" id="emo-grid"></div>';
    var _th = document.getElementById('thread');
    _th.appendChild(panel);
    /* v121 第九轮：面板 z-index 70 盖住 composer(z60) → 发送键/输入框
       在 elementFromPoint 下点不到，已输入的草稿也看不见。给 thread 加
       class，让 composer 浮到面板之上（微信式：底部永远留着输入栏）。 */
    _th.classList.add('emo-open');
    fill(defP);
    var add = document.getElementById('ep-add');
    if (add) add.onclick = openImport;
    maybeSyncStickers(function () {
      if (!panel || !document.getElementById('emo-grid')) return;
      var tp = panel.querySelector('.tabs button.on');
      fill(tp ? tp.dataset.p : 'pack');
      var tip = panel.querySelector('#emo-synctip');
      if (tip) tip.innerHTML = syncTip();
    });
    panel.querySelectorAll('.tabs button').forEach(function (t) {
      t.onclick = function () {
        panel.querySelectorAll('.tabs button').forEach(function (x) { x.classList.remove('on'); });
        t.classList.add('on'); fill(t.dataset.p);
      };
    });
    /* 大图模式：面板格子放大到 3 列，表情看得更清楚 */
    var bg = document.getElementById('ep-big');
    if (bg) bg.onclick = function () {
      if (!window.Stickers) return;
      Stickers.setBig(!Stickers.isBig());
      closePanel(); togglePanel();
    };
  }
  function fill(p) {
    var g = document.getElementById('emo-grid'); if (!g) return;
    /* v49：系统 Emoji 页用小格子（7 列），动图包保持大格子 */
    g.className = 'grid' + (window.Stickers && Stickers.isBig && Stickers.isBig() ? ' big' : '') + ' mode-' + p;
    if (p === 'pack') {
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
      g.querySelectorAll('button').forEach(function (b) {
        b.onclick = function () {
          var it = pk.items[+b.dataset.i];
          if (it) Stickers.pickItem(pk, it, function (f, p2, item) { sendImported(f, p2, item); });
        };
      });
      return;
    }
    g.innerHTML = Stickers.EMOJI.map(function (e, i) { return '<button data-k="emoji" data-i="' + i + '">' + e + '</button>'; }).join('');
    g.querySelectorAll('button').forEach(function (b) {
      b.onclick = function () { sendSticker('emoji', b.dataset.i); };
    });
  }
  function closePanel() {
    if (panel) { panel.remove(); panel = null; }
    var _t = document.getElementById('thread');
    if (_t) _t.classList.remove('emo-open');
  }
  /* v52：面板被「点空白关闭」全局脚本移除后，同步清掉闭包引用，
     否则再点表情按钮会先走 closePanel() 然后 return，要点两次才打得开。 */
  document.addEventListener('ddz:panelclosed', function () {
    panel = null;
    var _t = document.getElementById('thread');
    if (_t) _t.classList.remove('emo-open');
  });

  /* 选中一张自定义/服务器表情后的统一发送逻辑 */
  function sendImported(file, pk, it) {
    closePanel();
    /* 服务器包里的表情本来就在服务器上：直接复用地址发，不用「下载→再上传」一遍。
       以前 file 为 null 就直接 return，表现是点表情没反应 / 提示发送失败。 */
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
  function openImport() {
    if (!window.Stickers || !Stickers.openImport) return;
    Stickers.openImport(function (file, pk, it) { sendImported(file, pk, it); });
  }

  /* ---------------- 附件菜单 ---------------- */
  function plusMenu() {
    App.sheet([['🖼 发送图片', function () { document.getElementById('f-img').click(); }],
      ['🎬 发送视频', function () { document.getElementById('f-vid').click(); }],
      ['📎 发送文件', function () { document.getElementById('f-file').click(); }]]);
  }

  /* ---------------- 媒体查看 / 保存 ----------------
   * 查看器带「保存到手机」：原生桥接优先（安卓 DownloadManager 落到下载目录），
   * 无原生时退回到浏览器下载。所有失败都有明确提示。 */
  function view(src, isVideo, name) {
    /* v68：播放地址优先用私有缓存的本地地址（1GB 视频也能秒开 / 快进）；
       没缓存就先用服务器直链边下边播，同时后台补一次缓存。
       手动「保存到手机」始终用服务器原始地址，绝不能传 127.0.0.1。 */
    var originSrc = src, playSrc = src;
    try {
      if (window.MediaCache && MediaCache.get) playSrc = MediaCache.get(src) || src;
      if (playSrc === src && window.MediaCache && MediaCache.prefetch) MediaCache.prefetch(src);
    } catch (e) { }
    var v = document.createElement('div');
    v.className = 'viewer';
    v.innerHTML =
      '<div class="x">✕</div>' +
      (isVideo
        ? '<video src="' + playSrc + '" controls autoplay playsinline webkit-playsinline style="max-width:96%;max-height:74%;background:#000"></video>'
        : '<img src="' + playSrc + '" style="max-width:96%;max-height:74%">') +
      '<div class="vbar">' +
      '<button class="vb" data-a="save">⬇ 保存到手机</button>' +
      '</div>' +
      '<div class="vmsg" id="vmsg"></div>';
    var closed = false;
    var close = function () {
      if (closed) return; closed = true;
      try {
        var md = v.querySelector('video');
        if (md) {
          md.autoplay = false; md.muted = true; md.pause();
          try { md.currentTime = 0; } catch (e) { }
          md.removeAttribute('src'); if (md.load) md.load();
        }
        document.querySelectorAll('.viewer video').forEach(function (m) {
          try { m.muted = true; m.pause(); m.removeAttribute('src'); if (m.load) m.load(); } catch (e) { }
        });
      } catch (e) { }
      v.remove();
    };
    v.querySelector('.x').onclick = close;
    v.querySelector('[data-a="save"]').onclick = function () { saveToDevice(originSrc, name || (isVideo ? 'video.mp4' : 'image.jpg')); };
    document.getElementById('app').appendChild(v);
  }
  /* 保存到本机：安卓原生 → 浏览器下载 → 新窗口兜底 */
  function saveToDevice(url, name) {
    url = String(url || '');
    if (!url) return App.toast('文件地址为空');
    /* v73：已缓存优先从私有缓存复制并显式扫描，文件管理立刻可见 */
    try {
      if (window.DDZNative && typeof window.DDZNative.saveCached === 'function'
          && window.MediaCache && MediaCache.cacheId) {
        var rid = window.DDZNative.saveCached(String(MediaCache.cacheId(url)), String(name || 'file'));
        if (String(rid).indexOf('ok') === 0) { App.toast('已保存到下载目录'); return; }
      }
    } catch (e) { }
    var u = url.indexOf('dl=1') >= 0 ? url : (url + (url.indexOf('?') >= 0 ? '&' : '?') + 'dl=1');
    var fn = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_');
    if (window.DDZNative && typeof window.DDZNative.saveFile === 'function') {
      var r = window.DDZNative.saveFile(u, fn);
      App.toast(String(r).indexOf('ok') === 0 ? '已保存到下载目录' : ('保存失败：' + r));
      return;
    }
    try {
      var a = document.createElement('a');
      a.href = u; a.download = fn; a.target = '_blank'; a.rel = 'noopener';
      document.body.appendChild(a); a.click();
      setTimeout(function () { a.remove(); }, 1500);
      App.toast('已开始下载：' + fn);
    } catch (e) {
      try { window.open(u, '_blank'); App.toast('已在新窗口打开，长按可保存'); }
      catch (x) { App.toast('保存失败'); }
    }
  }

  function fmt(ts) {
    if (!ts) return '';
    var d = new Date(ts), n = new Date();
    if (d.toDateString() === n.toDateString()) return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return (d.getMonth() + 1) + '/' + d.getDate();
  }
  function size(b) { if (!b) return ''; var u = ['B', 'KB', 'MB', 'GB'], i = 0; while (b > 1024 && i < 3) { b /= 1024; i++; } return b.toFixed(i ? 1 : 0) + u[i]; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  /* 长按：手指轻微抖动不打断（超过 10px 才算拖动取消），否则在手机上很难触发 */
  /* 长按：安卓 WebView 默认会弹系统「复制/选择」菜单打断 JS 长按，
     所以必须阻止 contextmenu；同时去掉过于敏感的 pointerleave
     （手指轻微移动就会取消，导致手机上几乎触发不了）。 */
  function longPress(el, fn) {
    var t = null, x0 = 0, y0 = 0;
    function clear() { if (t) { clearTimeout(t); t = null; } }
    el.addEventListener('pointerdown', function (e) {
      x0 = e.clientX; y0 = e.clientY;
      clear(); t = setTimeout(fn, 500);
    });
    el.addEventListener('pointermove', function (e) {
      // 阈值 20px 太严：手指轻微抖动就取消，手机上几乎触发不了 → 放宽到 14px
      if (Math.abs(e.clientX - x0) > 14 || Math.abs(e.clientY - y0) > 14) clear();
    });
    ['pointerup', 'pointercancel'].forEach(function (n) { el.addEventListener(n, clear); });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  /* ---------------- 多选删除 ---------------- */
  function barHtml(kind) {
    var n = kind === 'conv' ? selConvs.size : selMsgs.size;
    var total = kind === 'conv' ? contacts.length : msgs.length;
    return '<div class="selbar">' +
      '<button class="sb" data-a="all">' + (n >= total && total > 0 ? '取消全选' : '全选') + '</button>' +
      '<div class="sb-n">已选 <b>' + n + '</b> 项</div>' +
      '<button class="sb danger" data-a="del"' + (n ? '' : ' disabled') + '>删除</button>' +
      '<button class="sb" data-a="cancel">取消</button></div>';
  }
  function ensureBar(kind) {
    var host = kind === 'conv' ? document.getElementById('page-chat') : document.getElementById('thread');
    if (!host) return null;
    /* v101：多选消息时把输入栏藏起来，操作条不再压在输入框/表情/发送上 */
    var th = document.getElementById('thread');
    if (th) th.classList.toggle('sel-mode', kind === 'msg');
    var b = document.getElementById('selbar');
    if (!b) { b = document.createElement('div'); b.id = 'selbar'; host.appendChild(b); }
    else if (b.parentNode !== host) host.appendChild(b);
    b.innerHTML = barHtml(kind);
    b.querySelectorAll('[data-a]').forEach(function (x) {
      x.onclick = function () {
        var a = x.dataset.a;
        if (a === 'cancel') exitSel();
        else if (a === 'all') {
          if (kind === 'conv') {
            if (selConvs.size >= contacts.length) selConvs.clear();
            else contacts.forEach(function (c) { selConvs.add(c.uid); });
            renderList();
          } else {
            if (selMsgs.size >= msgs.length) selMsgs.clear();
            else msgs.forEach(function (m) { selMsgs.add(String(m.id)); });
            renderMsgs();
          }
        } else if (a === 'del') {
          if (kind === 'conv') delSelConvs(); else delSelMsgs();
        }
      };
    });
    return b;
  }
  function paintConvBar() {
    var old = document.getElementById('selbar');
    var th0 = document.getElementById('thread'); if (th0) th0.classList.remove('sel-mode');
    if (selMode !== 'conv') { if (old) old.remove(); return; }
    ensureBar('conv');
  }
  function paintMsgBar() {
    var old = document.getElementById('selbar');
    if (selMode !== 'msg') { if (old) old.remove(); return; }
    ensureBar('msg');
  }
  function exitSel() {
    selMode = null; selConvs.clear(); selMsgs.clear();
    var b = document.getElementById('selbar'); if (b) b.remove();
    var th = document.getElementById('thread'); if (th) th.classList.remove('sel-mode');
  }
  function enterConvSel(first) {
    selMode = 'conv'; selConvs.clear();
    if (first) selConvs.add(first);
    renderList();
  }
  function toggleConv(uid) {
    if (selConvs.has(uid)) selConvs.delete(uid); else selConvs.add(uid);
    renderList();
  }
  function delSelConvs() {
    var list = Array.from(selConvs);
    if (!list.length) return;
    App.confirm('删除选中的 ' + list.length + ' 个会话？', '只在你这边删除，对方仍能看到', function () {
      Net.send({ t: 'chat:delthreads', uids: list });
      list.forEach(function (k) { delete unread[k]; if (cur === k) close(); });
      exitSel(); renderList();
      App.toast('已删除 ' + list.length + ' 个会话');
    });
  }
  function enterMsgSel(first) {
    if (!cur) return;
    selMode = 'msg'; selMsgs.clear();
    if (first) selMsgs.add(String(first));
    renderMsgs();
  }
  function toggleMsg(id) {
    id = String(id);
    if (selMsgs.has(id)) selMsgs.delete(id); else selMsgs.add(id);
    renderMsgs();
  }
  function delSelMsgs() {
    var list = Array.from(selMsgs);
    if (!list.length || !cur) return;
    App.confirm('删除选中的 ' + list.length + ' 条消息？', '只在你这边删除，对方仍能看到', function () {
      Net.send({ t: 'chat:delbatch', with: cur, ids: list });
      msgs = msgs.filter(function (x) { return list.indexOf(String(x.id)) < 0; });
      exitSel(); renderMsgs();
      App.toast('已删除 ' + list.length + ' 条消息');
    });
  }

  return { init: init, renderList: renderList, applyRoute: applyRoute, open: open, close: close, get cur() { return cur; }, sendFile: sendFile,
    view: view, saveToDevice: saveToDevice, exitSel: exitSel, isSel: function () { return !!selMode; },
    __bubble: bubble,
    __openThread: function (uid) { try { open(uid); } catch (e) { } },
    /* 伪装开关切换后，同步刷新输入框提示（「说点什么…」会暴露在聊天） */
    __syncDisguise: function () {
      var el = document.getElementById('c-input');
      if (el) el.setAttribute('data-ph', Display.mode('chat') === 'ad' ? '邀请好友开局…' : '说点什么…');
    },
    /* v93：隐私开关拨动时重绘列表 + 当前会话，历史消息跟着切真实/广告 */
    __refresh: function () {
      try { renderList(); } catch (e) { }
      try { renderMsgs(); } catch (e) { }
      try { this.__syncDisguise(); } catch (e) { }
    },
    /* v93：隐私来电在本地会话里落一条【真实对象】，渲染时由 Display 决定显示广告。
       不落库、不回显给对方；隐私关掉后这条会自然切回真实文案。 */
    /* v96：隐私来电注入的临时广告消息，超时后让位给服务端落库的持久未接消息 */
    __dropLocal: function (callKey) {
      try {
        var tag = 'pcall:' + String(callKey);
        localMsgs = localMsgs.filter(function (x) { return String(x.id) !== tag; });
        msgs = msgs.filter(function (x) { return String(x.id) !== tag; });
        renderMsgs(); renderList();
      } catch (e) { }
    },
    __injectLocal: function (m) {
      try {
        m.__local = true;
        localMsgs.push(m);
        if (localMsgs.length > 200) localMsgs = localMsgs.slice(-100);
        /* 只往当前打开的会话里塞，别污染别的会话数组 */
        if (cur && (U(m.from) === U(cur) || U(m.to) === U(cur))) { msgs.push(m); renderMsgs(); }
        renderList();
      } catch (e) { }
    },
    __expireLocal: function (callKey) {
      try {
        function hit(x) {
          if (!x) return;
          /* v95：隐私来电注入的消息 callId 是服务端 id，超时事件带的是 callKey，
             以前只比 callId 永远匹配不上 → 超时后气泡不置灰。两个都认。 */
          if (String(x.callId) === String(callKey) ||
              String(x.id) === 'pcall:' + String(callKey)) x.callExpired = true;
        }
        msgs.forEach(hit); localMsgs.forEach(hit);
        renderMsgs();
      } catch (e) { }
    } };
})();
