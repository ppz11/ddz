/* ===================== 语音通话 / 视频通话 =====================
 * 优先走 WebRTC（https 或 App 内置安全环境）；
 * 普通 http 环境无法使用摄像头麦克风，自动降级为「服务器中转的语音通话」
 * —— 按住说话，对方立刻听到，功能真实可用。
 * =============================================================== */
window.Call = (function () {
  var peer = null, mode = 'audio', state = 'idle', t0 = 0, timer = null;
  var pc = null, localStream = null, remoteVideo = null, localVideo = null;
  var ringTimer = null, useRtc = false, muted = false, camOff = false;
  var peerInfo = null;
  var el = null, incomingBox = null, rtcWatch = null;

  /* ICE 服务器：默认只有公共 STUN（同城同网一般够用）。
     服务端若配了 TURN，启动时会自动换成带中继的配置 —— 这样
     「一个 WiFi、一个 4G」这种跨网络场景也能连通（媒体流经服务器转发）。 */
  var ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  var hasRelay = false, relayed = false, iceDiag = '';
  var icePromise = null, iceLoadedAt = 0;
  function loadIce(force) {
    if (icePromise && !force) return icePromise;
    iceLoadedAt = Date.now();
    icePromise = Net.api('/api/ice').then(function (r) {
      if (r && r.ok && r.iceServers && r.iceServers.length) {
        ICE = r.iceServers;
        hasRelay = !!r.relay;
        iceDiag = r.hint || (hasRelay ? '' : '服务器未配置 TURN 中继');
      }
      return r;
    })['catch'](function () {
      iceDiag = '无法读取 /api/ice，服务端可能未更新';
      return null;
    });
    return icePromise;
  }
  /* v100：管理员在服务器上部署/开启 TURN 后，已经开着 App（或前台服务保活）
     的用户不必杀进程重开 —— 每次发起 / 收到 / 接听通话都刷新一次 ICE；
     30 秒内不重复请求。setupRtc 会等这次刷新完成再建 RTCPeerConnection，
     保证用的是最新的 turn: 地址与临时凭证。 */
  function refreshIce() {
    /* v100：不做 TTL 缓存。管理员刚在服务器部署完 TURN、用户紧接着打电话，
       30 秒 TTL 会让它继续用启动时那份旧 STUN 配置 —— 「开启了却没生效」。
       一次 /api/ice 只是个极小的 JSON GET，每通电话多拉两三次可忽略，
       换来的是「只要服务器开了，下一通电话就一定用上」。 */
    return loadIce(true);
  }

  /* 为什么不能视频：要么没有接口，要么不是安全环境（App 走 http 时浏览器禁用摄像头） */
  function rtcWhy() {
    if (!window.RTCPeerConnection) return '本系统不支持视频通话，已切换为语音通话';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return '当前不是安全环境（http），摄像头不可用，已切换为语音通话';
    }
    return '已切换为语音通话（按住说话，对方立即听到）';
  }

  function rtcOk() {
    try {
      return !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
        (window.isSecureContext || location.protocol === 'https:' || location.protocol === 'file:'));
    } catch (e) { return false; }
  }

  function init() {
    loadIce();                       // 启动时拉取 TURN 配置（跨网络通话的关键）
    /* v90：服务端只给「会话在聊天界面」的接收方推 call:invite；
       会话已迁好友空间的一方根本收不到这个事件 —— 不弹窗、不响铃、不震动。 */
    Net.on('call:invite', function (m) { onInvite(m); });
    /* v92：聊天界面来电 20 秒未接 → 服务端推超时：接收方清掉来电通知、
       改成「未接听请回拨」；主叫提示对方未接听。主叫不再自己计 30 秒。 */
    Net.on('call:timeout', function (m) {
      stopRing();
      try { closeIncoming(); } catch (e) { }
      /* v96：未接消息改由【服务端落库】并走 chat 统一通道 —— 通知栏、角标、
         聊天 tab 红点、会话未读四处一次性齐全，文案由 Display 按隐私开关决定。
         这里只做两件事：撤掉「来电中」那条通知（随后服务端的新消息会补一条
         同 key 的未接通知）、清掉隐私来电时注入的临时广告消息，避免重复。 */
      try { Notifier.cancelByKey(nkey || callKey); } catch (e) { }
      try { Chat.__dropLocal(callKey); } catch (e) { }
      try { Chat.__expireLocal(callKey); } catch (e) { }
      state = 'idle'; peer = null;
    });
    /* v92：主叫侧 20 秒超时提示（服务端统一计时，前端不再自计 30 秒） */
    Net.on('call:missed', function () {
      /* v93：主叫侧文案按【主叫自己这侧】会话归属判定 */
      App.toast(Display.mode(callerPlace) === 'ad' ? Display.ad('cmiss:' + Date.now()) : '对方未接听');
      try { hangup(false); } catch (e) { }
    });
    Net.on('call:cleared', function () {
      /* 对方接听/拒绝/主叫提前挂断时（服务端也会转给主叫），双方都撤通知栏。
         v95 真 bug 修复：主叫挂断 → 接收方只收到 cleared（外加 hangup），
         以前这里既不关全屏来电弹窗、也不把 state 复位，弹窗会一直挂在屏幕上，
         隐私态下 state 卡在 incoming 直到 20 秒超时，期间所有新来电都被误判 busy。
         state==='incoming'（被叫侧）才收尾；state==='ringing'（主叫侧，接听时
         也会收到 cleared）只撤通知，绝不能 cleanup，否则会把刚接通的通话关掉。 */
      stopRing();
      try { Notifier.cancelByKey(nkey || callKey); } catch (e) { }
      if (state === 'incoming') {
        try { closeIncoming(); } catch (e) { }
        /* v97：隐私态来电在会话里注入过一条不落库的临时广告消息。
           主叫提前取消走 cleared（不走 timeout），以前没清它，就会和
           服务端新落库的未接消息并排出现两条；关掉隐私后那条还会显示成
           「对方正在邀请通话」且没置灰。两条都清掉 / 置灰。 */
        try { Chat.__dropLocal(callKey); } catch (e) { }
        try { Chat.__expireLocal(callKey); } catch (e) { }
        state = 'idle'; peer = null;
      }
    });
    /* v90：好友空间来电 20 秒没人接听 → 服务端挂断并给主叫这句提醒 */
    Net.on('call:secret-timeout', function (m) {
      /* 好友空间会话内真实；聊天开隐私走广告；拨打弹窗已在 start() 里保持真实 */
      App.toast(Display.mode(callerPlace) === 'ad'
        ? Display.ad('ctimeout:' + Date.now())
        : ((m && m.msg) || '已发送语音通话和视频通话邀请，请等待对方回拨'));
      try { hangup(true); } catch (e) { }
    });
    Net.on('call:accept', function (m) { onAccept(m); });
    Net.on('call:reject', function (m) {
      stopRing();
      App.toast(Display.mode(callerPlace) === 'ad' ? Display.ad('creject:' + Date.now()) : '对方拒绝了通话');
      hangup(true);
    });
    Net.on('call:busy', function () { App.toast('对方正在通话中'); hangup(true); });
    Net.on('call:hangup', function (m) {
      stopRing();
      /* v95：没接通就被主叫取消时，接收方不该弹「通话已结束」（根本没通过话） */
      if (state === 'active') App.toast('通话已结束');
      hangup(true);
    });
    Net.on('call:offline', function () { App.toast('对方当前离线，无法通话'); cleanup(); });
    Net.on('call:signal', function (m) { onSignal(m); });
    Net.on('call:ptt', function (m) { playPtt(m); });
  }

  /* ---------------- 发起 ---------------- */
  /* extra：{pid, nick, avatar} —— 好友空间按「人」呼叫时用 */
  function start(uid, m, extra) {
    if (state !== 'idle') return App.toast('正在通话中');
    try { refreshIce(); } catch (e) { }   /* v100：拿最新的 TURN 配置 */
    mode = (m === 'video' && rtcOk()) ? 'video' : 'audio';
    if (m === 'video' && !rtcOk()) App.toast('当前环境不支持视频，已切换为语音通话');
    peer = uid || ''; useRtc = rtcOk();
    peerInfo = extra || null;
    state = 'ringing';
    callKey = 'call:' + String(uid || '') + ':' + Date.now();
    nkey = 'chat:' + String(uid || '');
    /* v93：拨打等待弹窗一律真实（不走 Display）；但挂断/拒绝/超时之后
       落进会话的文案按主叫自己这侧会话归属判定。 */
    callerPlace = (extra && extra.fromSecret) ? 'secret' : 'chat';
    Net.send({ t: 'call:invite', to: uid, pid: extra && extra.pid, mode: mode,
               fromSecret: !!(extra && extra.fromSecret), callKey: callKey });
    var c = (extra && extra.nick) ? { nick: extra.nick, avatar: extra.avatar } : contactOf(uid);
    openUI(c, '正在呼叫…');
    Sfx.alarm();
    /* v92：不再前端 30 秒自计。聊天界面 20 秒 / 好友空间 20 秒都由服务端定时器统一挂断，
       好友空间超时由 call:secret-timeout 收尾，聊天界面由 call:timeout 收尾。 */
  }

  function contactOf(uid) {
    var list = (App.contacts && App.contacts()) || [];
    var c = list.filter(function (x) { return x.uid === uid; })[0];
    if (c) return c;
    if (window.Secret && Secret.otherOf) { var o = Secret.otherOf(uid); if (o) return o; }
    return { uid: uid, nick: '好友', avatar: null };
  }

  /* ---------------- 来电 ---------------- */
  function onInvite(m) {
    try { refreshIce(); } catch (e) { }   /* v100：来电侧也要拿最新的 TURN */
    if (state !== 'idle') { Net.send({ t: 'call:busy', to: m.from.uid }); return; }
    peer = m.from.uid;
    peerInfo = null;
    mode = (m.mode === 'video' && rtcOk()) ? 'video' : 'audio';
    useRtc = rtcOk();
    state = 'incoming';
    callKey = String(m.callKey || ('call:' + peer + ':' + Date.now()));
    nkey = 'chat:' + String(peer);
    /* v93 Q1=A：聊天界面开了隐私 → 完全看不到来电：
       不弹窗、不响来电铃震；按普通新消息给一声提示音+震动（notifyAd 的铃震开关），
       通知栏一条广告；会话里落一条【纯广告文本、无任何按钮】的本地消息。
       底层仍是真实对象，隐私关掉后 Display 会把它切回真实来电文案。 */
    if (Display.mode('chat') === 'ad') {
      /* v95：广告挂到会话 key，打开会话即可自动消除 */
      try { Notifier.notifyAd(nkey, 'pcall:' + callKey); } catch (e) { }
      try { Chat.__injectLocal({ id: 'pcall:' + callKey, from: m.from.uid,
             fromPid: (m.from && m.from.pid) || m.fromPid || null, to: App.me().uid,
             ts: Date.now(), kind: 'call', callMode: mode, callId: m.callId || callKey,
             callExpired: false, callAccepted: false,
             text: (mode === 'video' ? '对方正在邀请视频通话' : '对方正在邀请语音通话') }); } catch (e) { }
      return;   /* state 已是 incoming，等服务端 20 秒 call:timeout 收尾 */
    }
    ring();   /* 铃震只按「来电铃声 / 来电震动」，不再被音效总开关连带关掉 */
    /* v92：会话在聊天界面 → 通知栏真实来电文案，按 callKey 精确可撤销 */
    try { Notifier.notifyCall(nkey, mode, (m && m.nick) || (m.from && m.from.nick) || ''); } catch (e) { }
    var c = m.from || {};
    incomingBox = App.modal(
      '<h3>' + (mode === 'video' ? '📹 视频通话' : '📞 语音通话') + '</h3>' +
      '<p><b style="color:var(--gold)">' + App.esc(c.nick || '好友') + '</b> 邀请你通话</p>' +
      '<div class="row"><button class="btn ghost" id="ck-no">拒绝</button>' +
      '<button class="btn jade" id="ck-yes">接听</button></div>',
      [{ sel: '#ck-no', fn: function () {
           stopRing(); try { Notifier.cancelByKey(nkey || callKey); } catch (e) { }
           Net.send({ t: 'call:reject', to: peer, callKey: callKey }); state = 'idle'; peer = null; incomingBox = null;
         } },
       { sel: '#ck-yes', fn: function () {
           stopRing(); try { Notifier.cancelByKey(nkey || callKey); } catch (e) { }
           Net.send({ t: 'call:cleared', to: peer, callKey: callKey });
           accept(); incomingBox = null;
         } }]);
  }

  /* 来电提示：
     - 震动开关打开 → 来电时按「长-短-长」节奏震动，直到接听或拒绝
     - 铃声开关打开 → 播放自定义铃声（没设就用默认响铃）；关闭则完全不响，
       退回原来的逻辑：由通知栏推一条营销广告，不惊动旁人
     - 两个开关都关 → 既不震也不响，只走通知栏 */
  var vibeTimer = null, ringAudio = null;
  var callKey = '';             /* v92：服务端协议用的来电 id（reject/cleared 带它） */
  /* v95：通知栏专用 key —— 必须跟普通聊天消息一样是 'chat:'+对方uid，
     否则来电/未接通知挂在 callKey 下，打开会话时 Chat.open() 按 'chat:'+uid
     撤销根本撤不到，通知栏那条广告会永远留在下拉栏里。 */
  var nkey = '';
  var callerPlace = 'chat';    /* v93：主叫【自己这侧】的会话归属，挂断后文案按它判定 */
  function closeIncoming() {
    if (!incomingBox) return;
    try {
      if (typeof incomingBox.close === 'function') incomingBox.close();
      else if (incomingBox.el && incomingBox.el.remove) incomingBox.el.remove();
      else if (incomingBox.remove) incomingBox.remove();
    } catch (e) { }
    incomingBox = null;
  }

  function ring() {
    stopRing();
    var st = (window.App && App.settings) ? App.settings() : {};
    var wantVibe = st.callVibe !== false;
    var wantRing = st.callRing !== false;

    if (wantRing) {
      var url = st.ringUrl || '';
      if (url) {
        /* 自定义铃声：用媒体库里的文件，播不了就退回默认响铃 */
        try {
          ringAudio = new Audio(url);
          ringAudio.loop = true;
          var p0 = ringAudio.play();
          if (p0 && p0.catch) p0.catch(function () { ringAudio = null; Sfx.alarmForce(); });
        } catch (e) { ringAudio = null; Sfx.alarmForce(); }
      } else {
        Sfx.alarmForce();
      }
      ringTimer = setInterval(function () {
        try { if (!ringAudio) Sfx.alarmForce(); } catch (e) { }
      }, 2600);
    }

    if (wantVibe) {
      /* 长-短-长循环：第一次立刻震，之后按节奏继续，直到接听/拒绝。
         注意第一项不能是 0 —— 否则首次不震，用户以为开关没生效。 */
      var pat = [600, 200, 400, 200, 600, 200];
      var i = 0;
      var step = function () {
        if (i >= pat.length) { i = 0; }
        var ms = pat[i++];
        if (ms) { try { App.vibe(ms); } catch (e) { } }
      };
      step();
      vibeTimer = setInterval(step, 1800);
    }
  }
  function stopRing() {
    clearInterval(ringTimer); ringTimer = null;
    clearInterval(vibeTimer); vibeTimer = null;
    try { if (ringAudio) { ringAudio.pause(); ringAudio = null; } } catch (e) { }
  }

  /* v90：会话已迁好友空间的一方点会话里那张来电卡片的「接听」。
     不经过邀请弹窗，直接进入通话中界面；带 callId 让服务端取消 20 秒挂断。 */
  function acceptSecret(o) {
    try { refreshIce(); } catch (e) { }
    if (state !== 'idle') { App.toast('正在通话中'); return; }
    if (!o || !o.from) return;
    peer = String(o.from);
    mode = (o.mode === 'video' && rtcOk()) ? 'video' : 'audio';
    useRtc = rtcOk();
    state = 'active'; t0 = Date.now();
    Net.send({ t: 'call:accept', to: peer, mode: mode, rtc: useRtc, callId: o.callId || '' });
    var c = contactOf(peer);
    openUI(c, mode === 'video' ? '视频通话中' : '语音通话中');
    if (useRtc) setupRtc(false);   /* 等主叫的 offer */
  }

  function accept() {
    try { refreshIce(); } catch (e) { }
    Net.send({ t: 'call:accept', to: peer, mode: mode, rtc: useRtc });
    state = 'active'; t0 = Date.now();
    var c = contactOf(peer);
    openUI(c, mode === 'video' ? '视频通话中' : '语音通话中');
    if (useRtc) setupRtc(false);
  }
  function onAccept(m) {
    try { refreshIce(); } catch (e) { }
    if (state !== 'ringing') return;
    stopRing();
    // 对方不支持实时音视频 → 双方一起降级为「按住说话」
    if (m && m.rtc === false) {
      useRtc = false; mode = 'audio';
      if (pc) { try { pc.close(); } catch (e) { } pc = null; }
    }
    state = 'active'; t0 = Date.now();
    var c = contactOf(peer);
    openUI(c, mode === 'video' ? '视频通话中' : '语音通话中');
    if (useRtc) setupRtc(true);
  }

  /* ---------------- WebRTC ---------------- */
  function setupRtc(isCaller) {
    /* v100：等 /api/ice 刷新落地再建连接，否则用的还是启动时那份旧 STUN 配置 */
    var p = icePromise;
    if (p && typeof p.then === 'function') {
      p.then(function () { setupRtcNow(isCaller); }, function () { setupRtcNow(isCaller); });
    } else setupRtcNow(isCaller);
  }
  function setupRtcNow(isCaller) {
    relayed = false;
    try { pc = new RTCPeerConnection({ iceServers: ICE }); } catch (e) { useRtc = false; return pttMode(); }
    /* 兜底超时：配了 TURN 中继时给足 18 秒（中继协商明显比直连慢），
       没配就维持 8 秒，避免没配 TURN 的用户干等。 */
    clearTimeout(rtcWatch);
    rtcWatch = setTimeout(function () {
      if (state !== 'active' || !useRtc) return;
      if (pc && pc.connectionState === 'connected') return;
      useRtc = false;
      var why = hasRelay ? '网络穿透失败（TURN 中继未连通，检查 UDP 3478 与中继端口段），'
                         : '跨网络中转未配置（服务端需设置 TURN_SECRET / TURN_URLS），';
      if (mode === 'video') App.toast(why + '已切换为「按住说话」');
      if (pc) { try { pc.close(); } catch (e) { } pc = null; }
      pttMode();
    }, hasRelay ? 18000 : 8000);
    pc.onicecandidate = function (e) {
      if (e.candidate) {
        /* 看到 relay 候选说明媒体流会走服务器中转 —— 跨网络场景靠它连通 */
        if (e.candidate && e.candidate.candidate && /typ relay/.test(e.candidate.candidate)) relayed = true;
        Net.send({ t: 'call:signal', to: peer, data: { type: 'candidate', candidate: e.candidate } });
      }
    };
    pc.ontrack = function (e) {
      var v = document.getElementById('c-remote');
      if (v) { v.srcObject = e.streams[0]; v.play().catch(function () { }); }
      setSt(mode === 'video' ? '视频通话中' : '语音通话中');
    };
    pc.onconnectionstatechange = function () {
      if (!pc) return;
      if (pc.connectionState === 'connected') {
        clearTimeout(rtcWatch);
        setSt(mode === 'video' ? '视频通话中' : '语音通话中');
        if (relayed) App.toast('已通过服务器中转接通（双方不在同一网络）');
      } else if (pc.connectionState === 'failed') {
        useRtc = false;
        App.toast(hasRelay ? '网络穿透失败，已切换为「按住说话」'
                           : '双方不在同一网络且未配置中转，已切换为「按住说话」');
        pttMode();
      } else if (pc.connectionState === 'disconnected') { useRtc = false; pttMode(); }
    };
    var want = { audio: true, video: mode === 'video' };
    navigator.mediaDevices.getUserMedia(want).then(function (s) {
      localStream = s;
      s.getTracks().forEach(function (t) { pc.addTrack(t, s); });
      var lv = document.getElementById('c-local');
      if (lv) { lv.srcObject = s; lv.play().catch(function () { }); }
      if (isCaller) {
        pc.createOffer().then(function (o) {
          pc.setLocalDescription(o);
          Net.send({ t: 'call:signal', to: peer, data: { type: 'offer', sdp: o } });
        });
      }
    }).catch(function () { useRtc = false; pttMode(); });
  }
  /* v99：ICE candidate 常常比 offer/answer 先到（一端 setLocalDescription 后
     立即开始收集并发送，另一端要等服务端转发 SDP 才能 setRemoteDescription）。
     原来直接 addIceCandidate 会抛 InvalidStateError 并在空 catch 里被吞掉 ——
     本该能直连的同网通话因此连不上或延迟极大，跨网更是直接降级成「按住说话」。
     这里按 WebRTC 标准做法缓冲，远端描述就绪后统一 flush。 */
  var pendingCand = [];
  function flushCand() {
    if (!pc || !pc.remoteDescription || !pendingCand.length) return;
    var list = pendingCand; pendingCand = [];
    list.forEach(function (c) {
      try { pc.addIceCandidate(new RTCIceCandidate(c)).catch(function () { }); } catch (e) { }
    });
  }
  function onSignal(m) {
    if (!pc || !m.data) return;
    var d = m.data;
    if (d.type === 'offer') {
      pc.setRemoteDescription(new RTCSessionDescription(d.sdp)).then(function () {
        flushCand();
        return pc.createAnswer();
      }).then(function (a) {
        pc.setLocalDescription(a);
        Net.send({ t: 'call:signal', to: peer, data: { type: 'answer', sdp: a } });
      }).catch(function () { });
    } else if (d.type === 'answer') {
      pc.setRemoteDescription(new RTCSessionDescription(d.sdp)).then(flushCand).catch(function () { });
    } else if (d.type === 'candidate') {
      if (pc.remoteDescription) {
        try { pc.addIceCandidate(new RTCIceCandidate(d.candidate)).catch(function () { }); } catch (e) { }
      } else pendingCand.push(d.candidate);
    }
  }

  /* ---------------- 中转语音（按住说话） ---------------- */
  /* 组网失败时把原因常驻显示，不再一闪而过找不到按钮 */
  function showNetHint(txt) {
    var n = document.getElementById('c-net'); if (!n) return;
    n.innerHTML = '⚠ 视频组网失败：' + App.esc(txt || '网络穿透失败') +
      '<br>已切换为「按住说话」语音通话，按住下方绿色大按钮讲话。' +
      '<br><span style="opacity:.75">修复：服务器部署 coturn，设置 TURN_SECRET / TURN_URLS，' +
      '并在安全组放行 UDP 3478 与 49152–65535；8080 只是信令端口，不能代替 TURN。</span>';
    n.classList.remove('hidden');
  }
  function pttMode() {
    setSt('语音通话 · 按住说话，松开对方立即听到');
    /* v99 Q1：把「为什么不是真·语音/视频」讲清楚，并给出可操作的修复入口 */
    showNetHint(iceDiag || (hasRelay ? 'TURN 中继协商失败，已降级' : '未配置 TURN 中继，公共 STUN 在国内常被阻断') +
      '｜当前已降级为「按住说话」；要真·语音/视频通话，请在服务器部署 coturn（scripts/setup-turn.sh）');
    if (mode === 'video') App.toast(rtcWhy());
    var b = document.getElementById('c-ptt');
    if (!b) return;
    b.classList.remove('hidden');
    Rec.hold(b, function (r) {
      App.toast('发送中…');
      Net.upload(r.file, 'voice', r.dur).then(function (up) {
        if (up.err) return App.toast(up.err);
        Net.send({ t: 'call:ptt', to: peer, url: up.url, dur: r.dur });
      });
    });
  }
  var audioEl = null;
  function playPtt(m) {
    if (state !== 'active') return;
    if (audioEl) { audioEl.pause(); audioEl = null; }
    audioEl = new Audio(Net.abs(m.url));
    audioEl.play().catch(function () { });
    setSt('对方说话中… ' + (m.dur || 0) + '″');
    audioEl.onended = function () { audioEl = null; setSt(mode === 'video' ? '视频通话中' : '语音通话中'); };
  }

  /* ---------------- 界面 ---------------- */
  function openUI(c, st) {
    closeUI();
    el = document.createElement('div');
    el.className = 'callui' + (mode === 'video' ? ' hasvid' : ''); el.id = 'callui';
    el.innerHTML =
      '<div class="cbox">' +
      '<div class="cav" id="c-av">' + Avatar.svg(c.avatar, 76) + '</div>' +
      '<div class="cnm">' + App.esc(c.nick || '好友') + '</div>' +
      '<div class="cst" id="c-st">' + st + '</div>' +
      '<div id="c-net" class="hidden"></div>' +
      '<div class="cvid ' + (mode === 'video' ? '' : 'hidden') + '" id="c-vid">' +
      /* 对方基本满屏，自己是右下角小窗；点一下互换大小 */
      '<video id="c-remote" autoplay playsinline></video>' +
      '<video id="c-local" autoplay playsinline muted></video>' +
      (mode === 'video' ? '<div class="cflip" id="c-flip">🔄</div>' : '') +
      '</div>' +
      '<div class="crow">' +
      '<button class="cBtn" id="c-mute">🎙<span>静音</span></button>' +
      (mode === 'video' ? '<button class="cBtn" id="c-cam">📹<span>关摄像头</span></button>' : '') +
      (mode === 'video' ? '<button class="cBtn" id="c-swap">🔁<span>切换前后</span></button>' : '') +
      '<button class="cBtn end" id="c-end">✕<span>挂断</span></button>' +
      '</div>' +
      '<button class="ptt hidden" id="c-ptt">🎙 按住说话</button>' +
      '</div>';
    document.getElementById('app').appendChild(el);
    document.getElementById('c-end').onclick = function () { hangup(false); };
    document.getElementById('c-mute').onclick = function () {
      muted = !muted;
      if (localStream) localStream.getAudioTracks().forEach(function (t) { t.enabled = !muted; });
      var mb = document.getElementById('c-mute');
      mb.classList.toggle('on', muted);
      mb.innerHTML = muted ? '🔇<span>取消静音</span>' : '🎙<span>静音</span>';
      App.toast(muted ? '已静音' : '已取消静音');
    };
    var cam = document.getElementById('c-cam');
    if (cam) cam.onclick = function () {
      camOff = !camOff;
      if (localStream) localStream.getVideoTracks().forEach(function (t) { t.enabled = !camOff; });
      cam.classList.toggle('on', camOff);
      cam.querySelector('span').textContent = camOff ? '开摄像头' : '关摄像头';
    };
    /* 点画面 → 大小窗互换（微信那样） */
    var cbox = document.getElementById('c-vid');
    if (cbox) cbox.onclick = function (e) {
      if (e.target && e.target.id === 'c-flip') return;
      cbox.classList.toggle('swap');
    };
    var flip = document.getElementById('c-flip');
    if (flip) flip.onclick = function (e) {
      e.stopPropagation();
      cbox && cbox.classList.toggle('swap');
    };
    /* 切换前置 / 后置摄像头 */
    var sw = document.getElementById('c-swap');
    if (sw) sw.onclick = function () { switchCamera(); };
    startTimer();
    if (!useRtc) pttMode();
  }
  /* 切换前置 / 后置摄像头：重新取流后替换视频轨，对方无需重连 */
  var facing = 'user';
  function switchCamera() {
    if (mode !== 'video') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { App.toast('当前设备不支持切换'); return; }
    facing = (facing === 'user') ? 'environment' : 'user';
    App.toast(facing === 'user' ? '已切到前置' : '已切到后置');
    navigator.mediaDevices.getUserMedia({
      audio: !!(localStream && localStream.getAudioTracks().length),
      video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }
    }).then(function (s) {
      var vt = s.getVideoTracks()[0];
      if (!vt) { App.toast('没有可用的摄像头'); return; }
      var oldV = localStream ? localStream.getVideoTracks()[0] : null;
      if (oldV && localStream) { try { localStream.removeTrack(oldV); oldV.stop(); } catch (e) { } }
      if (localStream) localStream.addTrack(vt); else localStream = s;
      var lv = document.getElementById('c-local');
      if (lv) { lv.srcObject = localStream; }
      /* 替换 PeerConnection 里的轨道，对方画面不中断 */
      try {
        if (pc && pc.getSenders) {
          pc.getSenders().forEach(function (sd) { if (sd.track && sd.track.kind === 'video') sd.replaceTrack(vt); });
        }
      } catch (e) { }
    })['catch'](function () { App.toast('切换失败，可能只有一个摄像头'); });
  }
  function setSt(t) { var s = document.getElementById('c-st'); if (s) s.textContent = t; }
  function startTimer() {
    clearInterval(timer);
    var s = document.getElementById('c-st');
    timer = setInterval(function () {
      if (state !== 'active') return;
      var n = Math.round((Date.now() - t0) / 1000);
      var txt = String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
      var b = document.getElementById('c-time');
      if (!b) {
        b = document.createElement('div'); b.id = 'c-time'; b.className = 'ctime';
        var box = document.getElementById('callui'); box && box.querySelector('.cbox').appendChild(b);
      }
      b.textContent = txt;
    }, 1000);
  }
  function closeUI() { if (el) { el.remove(); el = null; } }

  function hangup(silent) {
    if (peer && !silent) Net.send({ t: 'call:hangup', to: peer });
    cleanup();
  }
  function cleanup() {
    stopRing(); clearInterval(timer); clearTimeout(rtcWatch);
    try { closeIncoming(); } catch (e) { }   /* v92：挂断时也别把来电弹窗留在屏幕上 */
    if (pc) { try { pc.close(); } catch (e) { } pc = null; }
    if (localStream) { localStream.getTracks().forEach(function (t) { t.stop(); }); localStream = null; }
    if (audioEl) { audioEl.pause(); audioEl = null; }
    closeUI();
    pendingCand = [];   /* v99：新通话不残留上一通的候选 */
    state = 'idle'; peer = null; peerInfo = null; muted = false; camOff = false;
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  return { init: init, start: start, hangup: hangup, acceptSecret: acceptSecret,
    get state() { return state; }, __ring: ring, __stopRing: stopRing };
})();
