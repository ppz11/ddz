/* ===================== 牌桌界面与交互（支持双人 / 三人 / 在线玩家补位） ===================== */
window.Game = (function () {
  var S = null, sel = {}, gid = null, rule = 'trio54', dealAnim = false, mySeat = 0;
  /* v72：本地记录我最近一次动作，服务端 lastSeat 不写「过/不叫/加倍」，
     以前我在出牌区点过牌什么都不显示。 */
  var myAct = null;
  var timer = null, left = 0, over = false, myRoom = null;
  var hintCycle = 0, lastHintKey = '';
  var tcMsgs = [], tcOpen = false, tcRec = null, tcChunks = [], tcStream = null, tcStart = 0, tcCancel = false;

  var SUIT = { S: '♠', H: '♥', C: '♣', D: '♦' };
  /* v74 自定义牌面：单张 13 列 × 5 行雪碧图 PNG（2340×1260，每格 180×252）。
     第 1~4 行 = ♠ ♥ ♣ ♦；每行 A 2 3 4 5 6 7 8 9 10 J Q K；
     第 5 行 = 小王(列1) / 大王(列2) / 牌背(列3)。 */
  var faceUrl = null, faceVer = 0;
  var FACE_R = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
  var FACE_S = { S:0, H:1, C:2, D:3 };
  function facePos(c) {
    var row = 0, col = 0;
    if (c.joker) { row = 4; col = c.joker === 'big' ? 1 : 0; }
    else {
      row = (FACE_S[c.s] == null ? 0 : FACE_S[c.s]);
      col = FACE_R.indexOf(String(c.r)); if (col < 0) col = 0;
    }
    return (col / 12 * 100).toFixed(4) + '% ' + (row / 4 * 100).toFixed(4) + '%';
  }
  function commitFace(u, ver) {
    u = u || null;
    /* v87 双保险：图没变就不动 DOM。v86 只在 app.js 的 resolveFace 里
       挡住了「有图且同版本」，任何别的调用方（自检钩子、未来新增路径）
       仍会触发整桌重建。状态一致时直接返回。 */
    if (faceUrl === u) { faceVer = ver || 0; return; }
    faceUrl = u; faceVer = ver || 0;
    try {
      document.body.classList.toggle('face-on', !!faceUrl);
      if (faceUrl) document.body.style.setProperty('--face-url', 'url("' + faceUrl + '")');
      else document.body.style.removeProperty('--face-url');
    } catch (e) { }
    try { if (S) { render(); renderHand(); } } catch (e) { }
  }
  function setFace(u, ver) {
    u = u || null;
    if (u && u !== faceUrl) {
      /* v76 双保险：图没真正 decode 成功就别切 face-on，否则文字角标被隐藏、
         背景又加载不出来 → 整手牌变成一排空框。失败时保留原状。 */
      var probe = new Image(), target = u;
      probe.onload = function () { commitFace(target, ver); };
      probe.onerror = function () {
        try { console.warn('[face] decode failed, keep default'); } catch (e) { }
      };
      probe.src = u;
      return;
    }
    commitFace(u, ver);
  }
  /* 服务端广播的真人玩家名单（lobby.all），供「邀请在线好友」选择框使用。
     以前「邀请在线玩家」直接补一个机器人，真人根本没被通知到。 */
  var roster = [];

  /* 大王小王：手绘 SVG 皇冠 + 角标 + 描边大字。
     原来用 ♛♕ 字符，不同手机上字体渲染差异很大（有的显示成方块），看着就丑。
     改成内联 SVG，任何手机都是同一个精致造型。 */
  /* 皇冠造型：大王红色、小王黑色，形状完全相同，只换配色。
     注意：同一张牌桌会同时出现多张王，SVG 的渐变 id 必须各不相同，
     否则后渲染的会覆盖前面的定义，导致两张王颜色一样。 */
  var jkSeq = 0;
  function crownSVG(big) {
    var gid = 'ckg' + (++jkSeq);
    var c1 = big ? '#ff8a8a' : '#c3c9d4';   // 高光
    var c2 = big ? '#d71f2a' : '#2b3240';   // 主色
    var c3 = big ? '#8e0f18' : '#11161f';   // 暗部
    var ln = big ? '#7d1119' : '#0b0f16';   // 描边
    return '<svg class="jk-crown" viewBox="0 0 24 18" aria-hidden="true">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + c1 + '"/><stop offset=".55" stop-color="' + c2 + '"/>' +
      '<stop offset="1" stop-color="' + c3 + '"/>' +
      '</linearGradient></defs>' +
      '<path d="M2.2 15.5 L3.6 5.2 L7.6 10.2 L12 2.6 L16.4 10.2 L20.4 5.2 L21.8 15.5 Z" ' +
      'fill="url(#' + gid + ')" stroke="' + ln + '" stroke-width="0.7" stroke-linejoin="round"/>' +
      '<rect x="1.6" y="15.2" width="20.8" height="2.1" rx="0.9" fill="url(#' + gid + ')" stroke="' + ln + '" stroke-width="0.7"/>' +
      '<circle cx="12" cy="1.2" r="1.1" fill="' + c1 + '" stroke="' + ln + '" stroke-width="0.5"/>' +
      '<circle cx="3.6" cy="4.2" r="1" fill="' + c1 + '" stroke="' + ln + '" stroke-width="0.5"/>' +
      '<circle cx="20.4" cy="4.2" r="1" fill="' + c1 + '" stroke="' + ln + '" stroke-width="0.5"/>' +
      '</svg>';
  }
  function jokerInner(c, small) {
    var big = c.joker === 'big';
    var tag = big ? '大' : '小';
    if (small) {
      /* 小尺寸（出牌区 / 底牌）：皇冠 + 一个「王」字 + 左上角标 */
      return '<div class="ctr jk-mini' + (big ? ' b' : '') + '">' +
        '<span class="jk-tag">' + tag + '</span>' +
        crownSVG(big) +
        '<span class="jk-w">王</span></div>';
    }
    return '<div class="ctr jk-full' + (big ? ' b' : '') + '">' +
      '<span class="jk-corner">' + tag + '</span>' +
      crownSVG(big) +
      '<div class="jk-w">王</div>' +
      '<div class="jk-en">JOKER</div></div>';
  }
  function cardHTML(c, cls) {
    if (!c) return '';
    if (faceUrl) {
      /* v86：牌面图统一由 CSS 的 body.face-on --face-url 提供，
         不再每张牌各写一份 inline url —— 20 张牌 20 次解码/重绘是
         高频刷新时横向撕裂条的主要来源。 */
      return '<div class="pc imgface ' + (c.red ? 'red' : 'black') + ' ' + (cls || '') + '" data-id="' + c.id +
        '" style="background-position:' + facePos(c) + '"></div>';
    }
    var col = c.red ? 'red' : 'black';
    if (c.joker) {
      var small = cls && (cls.indexOf('mini') >= 0 || cls.indexOf('tiny') >= 0);
      return '<div class="pc joker ' + col + ' ' + (cls || '') + '" data-id="' + c.id + '">' + jokerInner(c, small) + '</div>';
    }
    return '<div class="pc ' + col + ' ' + (cls || '') + '" data-id="' + c.id + '">' +
      '<div class="rk' + (String(c.r) === '10' ? ' rk10' : '') + '">' + c.r + '</div><div class="su">' + SUIT[c.s] + '</div>' +
      '<div class="big">' + SUIT[c.s] + '</div><div class="ctr" style="opacity:0"></div></div>';
  }
  /* 打出的牌像真牌一样叠着放：牌越多叠得越紧，绝不撑破屏幕。
     尺寸跟着屏幕高度走 —— 牌太小看不清点数，太大又会挤爆牌桌。 */
  function rowHTML(cards, cls) {
    if (!cards || !cards.length) return '';
    var n = cards.length;
    var vh = 0;
    try { vh = window.innerHeight || 0; } catch (e) { }
    if (!vh) vh = 640;
    var sz;
    if (vh < 380) sz = n > 6 ? 'tiny' : 'mini';        // 矮屏：牌多时用小号，避免挤爆
    else sz = n > 14 ? 'tiny' : 'mini';
    /* 叠放比例（相对牌宽）。
       原来写死 15/20px：大屏牌宽 49px 时只压掉 15px，看着像「单张散开」；
       小屏牌宽 27px 时又压掉大半张。不同屏幕观感完全不一致。
       改成按比例：牌越多叠得越紧，任何分辨率下都是同一副「叠牌」的样子。 */
    /* v121d（用户 2026-12-02 改定）：改成「压 70% / 露 30%」的紧凑叠牌。
       实测四档屏幕露出 34.9~36.5% 牌宽，普通牌左上角点数(.rk, left≈3px,
       宽 10~14px)与花色(.su)都完整落在露出区内 —— 紧凑但每张仍认得出。
       牌多到放不下时靠 .prow.stack 横向滚动，绝不换行、绝不再继续加紧。 */
    var ovr = 0.70;
    return '<div class="prow stack" data-n="' + n + '" style="--ovr:-' + ovr + '">' +
      cards.map(function (c) { return cardHTML(c, sz); }).join('') + '</div>';
  }
  /* 手牌尺寸：同时受「宽度」和「高度」约束。
     以前只按宽度算，卡片能到 74px 宽（高 105px），
     在 360/320 高的矮屏上会把整手牌顶出屏幕底部 —— 这就是「牌溢出屏幕没法打牌」的根因。
     现在按屏高反推一个上限，保证手牌区永远完整落在屏幕内。 */
  function fitHand(n) {
    /* v116：密度系数必须最先定义 —— 下面的 wByW 立刻要用到，
       放晚了会因 var 提升得到 undefined，整手牌宽变成 NaN。 */
    var D = LAYOUT_D();                 /* 纯版本密度，不乘 res：avail 已是真实 CSS 像素 */
    var RES = window.__LAYOUT_RES__ || 1;  /* 分辨率系数：只用来抬高宽/高上限 */
    var bigScreen = VPW() > 1600;
    /* v116 选型：layout 模式下统一用大屏基准（110/170），
       不再按 1600px 阈值切换 84/124 —— 否则 720p 用了另一套基准，
       等比缩放会被这个硬分档打断，手牌明显偏小。 */
    var capW = (window.__LAYOUT_ON__ ? 110 : (bigScreen ? 110 : 84)) * RES;
    var capH = (window.__LAYOUT_ON__ ? 170 : (bigScreen ? 170 : 124)) * RES;
    var wrap = document.querySelector('.handwrap');
    var cw = wrap ? wrap.clientWidth : 0;
    // 首帧容器可能还没布局（宽度 0）→ 回退到窗口宽度，否则手牌会缩成最小尺寸
    /* v56：手牌往中间收，不再占满横向屏幕；牌面与间距仍按 OV=0.50 适度叠放 */
    var avail = ((cw > 40) ? (cw - 8) : (VPW() - 60)) * 0.82;
    /* 手牌间距：叠 62% 时牌面只露出 38%，点数花色被下一张压住看不清。
       改成叠 50%（露出一半），宽度公式的系数同步从 0.38 提到 0.50。 */
    var OV = 0.50;
    /* v59：牌宽固定按 17 张计算，20 张不再变小；多出的张数改用「叠得更紧」消化 */
    var REF = 17;
    var wByW = ((avail - 4) / (OV * REF + (1 - OV))) * D;
    var vh = 0;
    try { vh = window.innerHeight || 0; } catch (e) { }
    if (!vh) vh = (document.documentElement && document.documentElement.clientHeight) || 640;
    /* 用「手牌区顶边到屏幕底部」的真实剩余高度做上限：
       叫分阶段按钮区更高、矮屏更挤，这里都能自动让出手牌的高度，绝不把牌顶出屏幕。 */
    var r0 = wrap ? wrap.getBoundingClientRect() : null;
    var top = r0 ? r0.top : 0;
    var availH = (top > 8) ? (vh - top - 6) : (vh * 0.29);
    /* v116 选型：layout 模式下解除「用上一次牌高反推可用高度」的自锁循环。
       top 来自上一次渲染的手牌区高度，720p 上会把牌越算越小；
       给一个按密度缩放的高度预算下限，手牌区 CSS 已按 d 缩放，不会溢出。 */
    if (window.__LAYOUT_ON__) availH = Math.max(availH, capH * D);
    /* 手牌放大：原来上限 108 偏小，选牌时手指容易点错。
       提到 124，同时 w 上限 74→84；仍受 availH 约束，不会溢出屏幕。 */
    /* v115 R2：2K/4K 大屏把牌放大一档（手机/平板不受影响）。
       仍受 availH 约束，且后面有 rAF 实测校准，不会把牌顶出屏幕。 */
    /* 预览 10 版：可用宽度、高度上限、牌宽上下限都按密度系数缩放，
       这样牌面占屏比例随版本变化，且各分辨率下按短边等比保持一致。 */
    var maxH = Math.max(56 * D, Math.min(capH * D, availH));
    /* 扣掉手牌区真实的上内边距（选中牌上抬需要空间），而不是写死 14 */
    var padT = 14;
    try {
      var hd0 = document.getElementById('hand');
      if (hd0) { var pv = parseFloat(getComputedStyle(hd0).paddingTop); if (pv > 0) padT = pv; }
    } catch (e) { }
    var wByH = (maxH - padT) / 1.42;
    var w = Math.max(28, Math.min(capW * D, wByW, wByH));
    var h = document.getElementById('hand');
    function apply(w0) {
      if (!h) return;
      h.style.setProperty('--card-w', Math.round(w0) + 'px');
      h.style.setProperty('--card-h', Math.round(w0 * 1.42) + 'px');
      /* v59：按实际张数反算叠放间距；牌宽 w0 恒定，牌越多叠得越紧 */
      var nEff = Math.max(1, n);
      var needOv = nEff > 1 ? ((avail - w0) / (nEff - 1) - w0) : (-w0 * OV);
      var ovPx = Math.min(-w0 * OV, needOv);
      h.style.setProperty('--ov', Math.round(ovPx) + 'px');
      /* v51：布局里用固定的 var(--card-h)（默认 82px）算按钮 / 昵称位置，
         但大屏上 fitHand 会把牌放大到 119px —— 按钮就压到手牌上了。
         把「真实手牌区高度」写进 --hand-h，所有定位跟着实际尺寸走。 */
      try { document.documentElement.style.setProperty('--hand-h', Math.round(w0 * 1.42 + 16) + 'px'); } catch (e) { }
    }
    apply(w);
    /* 渲染后再量一次：上面是估算，遇到窄屏 / 牌特别多时会偏大。
       实测内容超出容器就按比例收回，保证最后一张牌一定完整露出来
       —— 手牌放大后这道校准更不能少。 */
    requestAnimationFrame(function () {
      var hd = document.getElementById('hand');
      if (!hd) return;
      var need = hd.scrollWidth, have = hd.clientWidth;
      if (have > 20 && need > have + 2) {
        /* v59：不再缩小牌宽（20 张要跟 17 张一样大），只继续收紧叠放间距 */
        var wNow = parseFloat(getComputedStyle(hd).getPropertyValue('--card-w')) || w;
        var nNow = Math.max(1, n);
        var ovNow = nNow > 1 ? ((have - wNow) / (nNow - 1) - wNow) : (-wNow * OV);
        hd.style.setProperty('--ov', Math.round(Math.min(ovNow, -8)) + 'px');
      }
      /* 用渲染后的真实高度再校准一次，避免不同 @media 下 padding 变化造成偏差 */
      try {
        var wr = document.querySelector('.handwrap');
        if (wr) document.documentElement.style.setProperty('--hand-h', Math.round(wr.getBoundingClientRect().height) + 'px');
      } catch (e) { }
    });
  }

  /* ---------- 牌桌短语音：按住说话，松手自动发送 ----------
     按住期间会广播「正在说话」，对方麦克风按钮上出现声波提示，
     这样忽然听到声音不会觉得突兀。 */
  /* 超时托管：第一次超时默认不出，之后本局由机器人代打，
     玩家一手动点「出牌/不出/提示」立刻收回控制权。 */
  var autoPlay = false;
  var speaking = false;
  function bindTableVoice() {
    var btn = document.getElementById('btn-table-voice');
    if (!btn || !window.Rec) return;
    var lastSend = 0;
    function flag(on) {
      if (speaking === on) return;
      speaking = on;
      Net.send({ t: 'table:speaking', gid: gid, on: on });
    }
    window.Rec.hold(btn, function (r) {
      /* touch + 模拟 mouse 补发会触发两次录制，900ms 内只认第一次 */
      var now = Date.now();
      if (now - lastSend < 900) return;
      lastSend = now;
      flag(false);
      Net.upload(r.file, 'voice', r.dur).then(function (up) {
        if (up && up.err) { toast(up.err); return; }
        Net.send({ t: 'room:chat', msg: { kind: 'voice', url: up.url, dur: r.dur, name: r.file.name, size: r.file.size } });
        Sfx.send();
      }).catch(function () { toast('发送失败'); });
    });
    /* hold 内部只绑了 up/down，这里再挂一层用来广播状态 */
    function down() { flag(true); btn.classList.add('speaking'); }
    function up() { flag(false); btn.classList.remove('speaking'); }
    btn.addEventListener('touchstart', down, { passive: true });
    btn.addEventListener('touchend', up, { passive: true });
    btn.addEventListener('touchcancel', up, { passive: true });
    btn.addEventListener('mousedown', down);
    btn.addEventListener('mouseup', up);
  }
  /* 收到别人的「正在说话」：在自己的麦克风按钮上显示声波 */
  function onSpeaking(m) {
    var btn = document.getElementById('btn-table-voice');
    if (!btn) return;
    if (m.on) btn.classList.add('speaking-remote'); else btn.classList.remove('speaking-remote');
  }

  function init() {
    bindHand();
    bindTableVoice();
    /* 保存真人名单：选择框要列出这些玩家 */
    try {
      Net.on('lobby', function (m) { roster = m.all || m.users || []; });
    } catch (e) { }
    var b = document.getElementById('btn-table-chat');
    if (b) b.onclick = toggleTableChat;
    var q = document.getElementById('btn-table-quick');
    if (q) q.onclick = toggleQuickPanel;
    var sk = document.getElementById('btn-table-stick');
    if (sk) sk.onclick = toggleStickPanel;
    bindRailRelayout();
  }
  function reset() {
    sel = {}; over = false; autoPlay = false; dealAnim = true; S = null; myRoom = null; gid = null;
    /* v99：离开/重建牌桌时把阶段归位，避免上一局的音乐残留 */
    try { if (window.App && App.setBgmPhase) App.setBgmPhase('none'); } catch (e) { }
    lastGameKey = '';
    hintCycle = 0; lastHintKey = ''; tcMsgs = []; closeTableChat(true); myAct = null;
    bidLog = []; v37BidTurn = -1; v37BidScore = 0; prevBidSeq = 0;
    lastActEvtKey = ''; lastBidEvtKey = ''; lastSpokenCards = '';
    feedGid = ''; seenFeed = {}; feedInit = false;
    clearPassSay();
    tipShownFor = '';
    clearInterval(timer);
    var rt = document.getElementById('rule-tip'); if (rt) rt.classList.add('hidden');
  }

  /* ---------- 连选手牌：按下后横向滑动可一次选多张 ---------- */
  function bindHand() {
    var wrap = document.getElementById('hand');
    var dragging = false, mode = 1, touched = {}, moved = false, startX = 0, startY = 0;

    /* v59：按「可见条带」几何命中，不再用 elementFromPoint。
       手牌是负 margin 叠放的，后一张 DOM 盖在前一张上；点前一张的右半部
       用 elementFromPoint 会命中后一张 —— 这就是「点一张却提起下面那张」的根因。 */
    function cardAt(x, y) {
      var els = wrap.querySelectorAll('.pc');
      if (!els.length) return null;
      var yOk = false;
      for (var j = 0; j < els.length; j++) {
        var r0 = els[j].getBoundingClientRect();
        if (y >= r0.top - 22 && y <= r0.bottom + 4) { yOk = true; break; }
      }
      if (!yOk) return null;
      for (var i = 0; i < els.length; i++) {
        var r = els[i].getBoundingClientRect();
        var next = els[i + 1] ? els[i + 1].getBoundingClientRect().left : r.right;
        if (x >= r.left && x < next) return els[i];
        if (i === els.length - 1 && x >= r.left && x <= r.right) return els[i];
      }
      return null;
    }
    function apply(el) {
      if (!el || touched[el.dataset.id]) return;
      touched[el.dataset.id] = 1;
      if (mode) sel[el.dataset.id] = 1; else delete sel[el.dataset.id];
      Sfx.tap(); renderHand(); updateActions();
    }
    /* v59：智能成套化简 —— 拖动划过长顺时，中间有对子/三张也只提顺子需要的那一张 */
    function smartNormalize() {
      if (!S || !S.hand) return;
      var ids = Object.keys(sel);
      if (ids.length < 4) return;
      var cards = S.hand.filter(function (c) { return sel[c.id]; });
      if (DDZ.parse(cards)) return;               // 本来就是合法牌型，不干预
      var byVal = {};
      cards.forEach(function (c) { (byVal[c.v] = byVal[c.v] || []).push(c); });
      var vals = Object.keys(byVal).map(Number).sort(function (a, b) { return a - b; });
      var need = (S.last && S.last.by !== mySeat) ? S.last.info : null;
      for (var k = 1; k <= 3; k++) {             // 1=顺子 2=连对 3=飞机
        var picked = [], ok = true;
        for (var i = 0; i < vals.length; i++) {
          var g = byVal[vals[i]];
          if (g.length < k) { ok = false; break; }
          for (var j = 0; j < k; j++) picked.push(g[j]);
        }
        if (!ok || picked.length < 5) continue;
        var info = DDZ.parse(picked);
        if (!info || (need && !DDZ.beats(info, need))) continue;
        if (info.type === 'straight' || info.type === 'dstraight' ||
            info.type === 'plane' || info.type === 'plane1' || info.type === 'plane2') {
          sel = {}; picked.forEach(function (c) { sel[c.id] = 1; });
          renderHand(); updateActions();
          toast('已按' + info.name + '只提起需要的牌');
          return;
        }
      }
    }
    wrap.addEventListener('pointerdown', function (e) {
      if (!S || S.phase !== 'play' || S.turn !== mySeat) return;
      var el = cardAt(e.clientX, e.clientY);
      if (!el) return;
      e.preventDefault();
      dragging = true; moved = false; touched = {};
      startX = e.clientX; startY = e.clientY;
      mode = sel[el.dataset.id] ? 0 : 1;
      apply(el);
      try { wrap.setPointerCapture(e.pointerId); } catch (x) {}
    });
    wrap.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      if (Math.abs(e.clientX - startX) > 6 || Math.abs(e.clientY - startY) > 6) moved = true;
      var el = cardAt(e.clientX, e.clientY);
      if (el && wrap.contains(el)) apply(el);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      wrap.addEventListener(ev, function () {
        if (dragging && moved) smartNormalize();
        dragging = false;
      });
    });
  }

  function onRoom(m) {
    myRoom = m;
    gid = m.gid; rule = m.rule;
    if (!m.phase || m.phase === 'wait') { renderWaiting(m); showRuleTip(m); return; }
  }
  var prevBidTurn = -1, prevBidKey = '', prevDblKey = '';
  /* v69：两家连续「过」时，逐条错开播报，不互相 cancel。
     旧的 actEvt 是单值，一次推送里两个 pass 只留最后一个；且 pass 分支的
     cancelSpeak() 会打断上一条还没念完的「过」，表现就是偶发「没提示」。 */
  var passSayTimers = [];
  function clearPassSay() {
    passSayTimers.forEach(function (t) { clearTimeout(t); });
    passSayTimers = [];
  }
  function queuePassSay(list) {
    clearPassSay();
    list.forEach(function (f, i) {
      var base = i * 520;
      passSayTimers.push(setTimeout(function () { try { Sfx.pass(); } catch (e) { } }, base));
      passSayTimers.push(setTimeout(function () {
        try { if (App.settings().voice) Sfx.announce({ type: 'pass' }); } catch (e) { }
      }, base + 160));
    });
  }

  var bidFlash = null;   // 本地缓存最近一次叫分，防止浮标一闪而过
  /* 逐条叫分日志：引擎只在「有人叫分」时更新 S.bid，pass 不写进去，
     于是「不叫」的玩家既没浮标也没语音。用轮到谁的变化把每个动作补出来，
     真人和机器人都覆盖。 */
  var bidLog = [], v37BidTurn = -1, v37BidScore = 0, prevBidSeq = 0;
  var lastActEvtKey = '', lastBidEvtKey = '', lastSpokenCards = '';
  var spokenBidSeq = {};   /* v44：按服务端 seq 统一去重，bidEvt 与 bidActs 不会重复念 */
  /* v66：对手动作震动去重（按 gid 重置；首批历史动作不震） */
  var feedGid = '', seenFeed = {}, feedInit = false;
  /* v52：叫分 / 加倍播报队列。
     正常情况机器人约 3 秒一个动作，队列最多 1 条；但重连 / 丢帧时客户端可能
     一次收到多条 bidActs，旧版同步 forEach 会让几条语音互相 cancel、大字标
     只闪最后一条 —— 正是「偶发叫分不显示、没语音、直接出结果」的根因。
     现在按 seq 逐条间隔 1.4 秒播，每条都单独闪一次带方位的大字标。 */
  var bidQueue = [], bidQueueTimer = null, bidQueueGid = '';
  function enqueueBid(rec, mode) {
    if (!rec) return;
    var gg = (S && S.gid) || '';
    if (gg !== bidQueueGid) {              /* 跨局清空上一局残留 */
      bidQueue.length = 0;
      clearTimeout(bidQueueTimer); bidQueueTimer = null; bidQueueGid = gg;
    }
    bidQueue.push({ i: rec.i, score: rec.score || 0, seq: rec.seq || 0, mode: mode || 'bid' });
    bidQueue.sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    if (!bidQueueTimer) pumpBid();
  }
  function pumpBid() {
    var it = bidQueue.shift();
    if (!it) { bidQueueTimer = null; return; }
    try {
      var cut = it.mode === 'cut' || (S && S.cutMode);
      var txt = cut ? (it.score ? ('减 ' + it.score + ' 张') : '不叫')
                    : (it.score ? ('叫 ' + it.score + ' 分') : '不叫');
      /* v108：叫分动作已由出牌区【金框标】常驻显示，不再额外闪一次大字，
         避免同一次动作在标识外面出现两个。语音播报节奏保持不变。 */
      if (it.i !== mySeat && App.settings().voice) {
        if (cut) Sfx.cut(it.score || 0);
        else { Sfx.bid(it.score || 0); Sfx.speak(it.score ? ('叫' + it.score + '分') : '不叫'); }
      }
    } catch (e) { }
    bidQueueTimer = setTimeout(function () { bidQueueTimer = null; pumpBid(); }, 1400);
  }

  /* v86：状态推送去重。服务端重连/恢复会补发整局状态，
     内容若与上次完全相同就不整桌重绘（render 会重建手牌与按钮 DOM）。
     v87：改成整条消息的稳定快照，不再用字段白名单 —— v86 的 13 字段
     漏了 lastSeat / bottom / deadCount / result / cutHigh 等，服务端以后
     加字段也可能漏判。只排除传输层噪声（resumed / _bg / _seq / t）。 */
  var lastGameKey = '';
  var GAME_KEY_NOISE = { t: 1, resumed: 1, _bg: 1, _seq: 1 };
  function gameKey(m) {
    try {
      var o = {};
      Object.keys(m).forEach(function (k) { if (!GAME_KEY_NOISE[k]) o[k] = m[k]; });
      return JSON.stringify(o);
    } catch (e) { return ''; }
  }
  function onGame(m) {
    /* v99 Q4=A：每次 game 推送都按真实阶段更新 BGM（等待不播、开打才播） */
    try { if (window.App && App.setBgmPhase) App.setBgmPhase(m.phase || 'wait'); } catch (e) { }
    var prevTurn = S ? S.turn : -1;
    var prevLast = (S && S.last) ? (S.last.by + ':' + (S.last.cards || []).map(function (c) { return c.id; }).join(',') +
                    '|t' + S.turn + '|c' + (S.counts || []).join('.') + '|g' + (S.gid || '')) : '';
    /* v104：打完一局点「继续下一局」时，桌面还留着上一轮出的牌。
       真因有两个，缺一不可：
       (1) 换 gid 时旧版只清了 myAct，bidLog / bidFlash / 播报队列 /
           lastDoubleN / feed 去重表全是上一局的 → 新局侧栏还挂上一局
           「叫 3 分 / 加倍」；
       (2) playedOf() 在 bid/double 阶段若这家还没叫分（lastB 为空）
           会 fallthrough 到 ls[i] / S.last，而服务端新局首包可能仍带
           上一局 lastSeat → 桌面显示上一轮出的牌。
       这里一次性清干净，并复制一份消息把上一局的牌/分数洗掉。 */
    var newGid = !!(gid && m.gid && String(gid) !== String(m.gid));
    if (newGid) {
      myAct = null; bidLog = []; bidFlash = null;
      v37BidTurn = -1; v37BidScore = 0; prevBidSeq = 0; prevBidKey = '';
      spokenBidSeq = {}; lastActEvtKey = ''; lastBidEvtKey = '';
      lastSpokenCards = ''; lastDoubleN = 0;
      feedGid = ''; seenFeed = {}; feedInit = false;
      bidQueue.length = 0; clearTimeout(bidQueueTimer); bidQueueTimer = null; bidQueueGid = '';
      lastGameKey = ''; lastBigSig = ''; lastBigT = 0; hintCycle = 0; lastHintKey = '';
      clearTimeout(bigActTimer);
      try { clearPassSay(); } catch (e) { }
      try {
        var bael = document.getElementById('big-act');
        if (bael) { bael.className = 'big-act'; bael.classList.remove('on'); bael.innerHTML = ''; }
      } catch (e) { }
      /* 新局首包（bid/double/wait）里所有「上一局结果字段」一律不认 */
      if (m.phase === 'bid' || m.phase === 'double' || m.phase === 'wait') {
        m = Object.assign({}, m, {
          lastSeat: [], last: null, bid: null, bidActs: Array.isArray(m.bidActs) ? m.bidActs : [],
          doubled: [], bottom: [], landlord: -1, multiplier: 1,
          bombCount: 0, letCount: 0, cutTarget: null
        });
      }
    }
    S = m; mySeat = m.seat; gid = m.gid; rule = m.rule;
    var gk = gameKey(m);
    var dupGame = (gk !== '' && gk === lastGameKey);
    lastGameKey = gk;
    /* v66：另外两家在对局中的任何动作都震动 —— 叫分 / 不叫 / 减牌竞叫 /
       加倍 / 不加倍 / 出牌 / 不出（pass）全覆盖；自己的动作一律不震。
       服务端 feed 按独立 seq 递增，按 gid 重置去重，首批历史不震；
       同一批连续动作合并成一次震动，避免连震糊成一片。 */
    var feedAvailable = Array.isArray(m.feed) && m.feed.length > 0;
    var pendingPass = [];
    try {
      var fGid = m.gid || '';
      if (fGid !== feedGid) { feedGid = fGid; seenFeed = {}; feedInit = false; }
      var fd = Array.isArray(m.feed) ? m.feed : [];
      var remoteNew = false;
      for (var fi = 0; fi < fd.length; fi++) {
        var f = fd[fi]; if (!f || f.seq == null) continue;
        var fk = 's' + f.seq;
        if (seenFeed[fk]) continue;
        seenFeed[fk] = 1;
        if (feedInit && String(f.by) !== String(mySeat)) {
          remoteNew = true;
          /* v69：服务端把两个机器人的动作合并进一次推送时，
             actEvt 是单值只留最后一条 —— 用 feed 把每个「过」逐条收齐。 */
          if (f.phase === 'play' && f.act === 'pass') pendingPass.push(f);
        }
      }
      feedInit = true;
      if (remoteNew && App.settings().vibe) App.vibeDo();
    } catch (e) { }
    if (pendingPass.length) queuePassSay(pendingPass);
    document.getElementById('mid-notice').classList.add('hidden');
    /* v43：服务端显式下发动作事件，按 gid+seq 去重后直接播报。
       旧推断靠「turn/counts 变了就当新动作」，有人「过」时 m.last 仍是
       上上家的牌 → 又念一遍上上家出的牌；机器人叫分也会漏。 */
    var evtHandled = false, aEvt = m.actEvt || null, bEvt = m.bidEvt || null;
    var aKey = aEvt ? ((m.gid || '') + ':a' + aEvt.seq) : '';
    if (aEvt && aKey !== lastActEvtKey) {
      lastActEvtKey = aKey; evtHandled = true;
      if (aEvt.act === 'pass') {
        lastSpokenCards = '';
        /* v69：正常路径由 queuePassSay 按 feed 逐条播报；这里只在
           服务端没下发 feed 的老版本上兜底，且不再 cancel 掉上一条「过」。 */
        if (!feedAvailable && aEvt.by !== mySeat) {
          Sfx.pass();
          if (App.settings().voice) Sfx.announce({ type: 'pass' });
        }
      } else if (aEvt.act === 'play' && m.last && (m.last.cards || []).length) {
        var bigE = m.last.info && (m.last.info.type === 'bomb' || m.last.info.type === 'rocket');
        Sfx.cardDrop(bigE);
        if (aEvt.by !== mySeat) {
          /* v66：震动统一由 feed 驱动（覆盖叫分/加倍/出牌/不出），此处不再单点触发 */
          if (m.last.info) Sfx.announce(m.last.info, m.last.cards);
        }
      }
    }
    /* v44：服务端下发权威叫分日志（每次动作一条，含「不叫」、含叫满 3 分
       直接进 play 的最后一家）。用它刷新浮标，并按 seq 补播漏掉的语音。 */
    if (Array.isArray(m.bidActs) && m.bidActs.length) {
      bidLog = m.bidActs.slice(-12).map(function (r) {
        return { i: r.by, score: r.score || 0, seq: r.seq, t: Date.now() };
      });
      var lastRec = bidLog[bidLog.length - 1];
      bidFlash = { by: lastRec.i, score: lastRec.score, t: Date.now() };
      /* v52：不再只闪日志最后一条，也不再同步一次念完。
         每条新动作按 seq 入队，逐条「闪方位大字标 + 播报」，积压也不丢。 */
      m.bidActs.forEach(function (r) {
        var k = (m.gid || '') + ':b' + r.seq;
        if (spokenBidSeq[k]) return;
        spokenBidSeq[k] = 1;
        enqueueBid({ i: r.by, score: r.score || 0, seq: r.seq },
                   (m.cutMode || (S && S.cutMode)) ? 'cut' : 'bid');
      });
    }
    if (bEvt) {
      var bKey = (m.gid || '') + ':b' + bEvt.seq;
      if (bKey !== lastBidEvtKey) {
        lastBidEvtKey = bKey;
        if (!Array.isArray(m.bidActs) || !m.bidActs.length) {
          bidLog.push({ i: bEvt.by, score: bEvt.score || 0, seq: bEvt.seq, t: Date.now() });
          if (bidLog.length > 12) bidLog.shift();
          bidFlash = { by: bEvt.by, score: bEvt.score || 0, t: Date.now() };
          if (!spokenBidSeq[bKey]) {
            spokenBidSeq[bKey] = 1;
            enqueueBid({ i: bEvt.by, score: bEvt.score || 0, seq: bEvt.seq },
                       S.cutMode ? 'cut' : 'bid');
          }
        } else if (!spokenBidSeq[bKey]) {
          /* v59：bidActs 没收录这条（前两家机器人连续「不叫」）→ 补一次播报，
             否则「不叫」既没大字标也没声音。旧代码在这里盲标记已播，正是漏播根因。 */
          spokenBidSeq[bKey] = 1;
          enqueueBid({ i: bEvt.by, score: bEvt.score || 0, seq: bEvt.seq },
                     (m.cutMode || (S && S.cutMode)) ? 'cut' : 'bid');
        }
      }
    }
    /* 出牌 / 不出的提示音：对手的牌型还要语音播报 */
    /* key 里带上「轮到谁 + 各家剩余张数」：连续两次「过」时 by:cards 完全一样，
       旧逻辑会当成同一件事直接跳过，表现就是「过」有时有图标和声音、有时没有。 */
    var roundKey = '|t' + m.turn + '|c' + (m.counts || []).join('.') + '|g' + (m.gid || '');
    var nowLast = m.last ? (m.last.by + ':' + (m.last.cards || []).map(function (c) { return c.id; }).join(',') + roundKey) : '';
    if (!evtHandled && !aEvt && nowLast && nowLast !== prevLast) {
      var byMe = m.last.by === mySeat;
      if ((m.last.cards || []).length) {
        var big = m.last.info && (m.last.info.type === 'bomb' || m.last.info.type === 'rocket');
        Sfx.cardDrop(big);
        if (!byMe && m.last.info) Sfx.announce(m.last.info, m.last.cards);   // 带上牌面才能念准「三张几带一张几」
      } else if (!byMe) {
        Sfx.pass();
        /* 机器人/对手过牌也要念出来：走 announce 统一播报，
           音效与人声错开 200ms，不会互相盖掉。 */
        if (App.settings().voice) Sfx.announce({ type: 'pass' });
      }
    }
    // 轮到我出牌 → 明确提示音
    if (m.phase === 'play' && m.turn === mySeat && prevTurn !== mySeat) {
      /* v69：先让两家的「过」念完，再响「轮到你出牌」，否则提示音会盖掉最后一个「过」 */
      var ytDelay = pendingPass.length ? (pendingPass.length * 520 + 120) : 0;
      setTimeout(function () { Sfx.yourTurn(); }, ytDelay);
    }
    /* 叫分阶段轮到我 → 也要提示音（原来只有出牌阶段有，叫分时静悄悄） */
    if (m.phase === 'bid') {
      var nowBid = m.bidTurn;
      if (nowBid === mySeat && prevBidTurn !== mySeat) Sfx.yourTurn();
      prevBidTurn = nowBid;
    }
    /* 逐条推断叫分动作（含「不叫」）。bidTurn 一变说明上一个人操作完了：
       最高分涨了 = 叫分；没涨 = 不叫。不依赖引擎是否把 pass 写进 bid，
       真人和机器人都覆盖 —— 第三个玩家不叫没图标没语音就是漏在这里。 */
    /* v40：叫满 3 分时 phase 从 bid 直接跳 play/double，
       旧判断只看 m.phase==='bid'，最后一个人（含「不叫」）永远不播。 */
    if (!bEvt && (m.phase === 'bid' || (v37BidTurn >= 0 && (m.phase === 'play' || m.phase === 'double')))) {
      if (v37BidTurn >= 0 && v37BidTurn !== m.bidTurn) {
        var sc = (m.bid && m.bid.score) || 0;
        var didBid = sc > v37BidScore;
        var rec = { i: v37BidTurn, score: didBid ? sc : 0, seq: (++prevBidSeq), t: Date.now() };
        bidLog.push(rec);
        if (bidLog.length > 12) bidLog.shift();
        bidFlash = { by: rec.i, score: rec.score, t: Date.now() };
        /* v52：推断出来的机器人叫分同样入队，按方位闪标 + 逐条播报 */
        var justMine = (rec.i === mySeat && Date.now() - lastLocalBid.t < 600);
        if (!justMine) enqueueBid(rec, S.cutMode ? 'cut' : 'bid');
      }
      v37BidTurn = m.bidTurn; v37BidScore = (m.bid && m.bid.score) || 0;
      if (m.phase !== 'bid') { v37BidTurn = -1; v37BidScore = 0; }
    } else {
      v37BidTurn = -1; v37BidScore = 0;
    }
    /* 别人叫分也要念出来。以前只播自己点的那一下，
       机器人叫了 3 分你只能看字幕，听声根本不知道叫了几分。 */
    /* 加上局标识：跨局时若两人叫了同样的分，旧 key 相等会被当成旧消息吞掉。 */
    var bidKey = m.bid ? ((m.gid || '') + ':' + m.bid.by + ':' + m.bid.score) : '';
    /* 推断日志为空时才走旧逻辑兜底，避免同一条叫分念两遍 */
    if (!bEvt && !bidLog.length && bidKey && bidKey !== prevBidKey) {
      bidFlash = { by: m.bid.by, score: m.bid.score, t: Date.now() };
      /* v52：兜底路径同样按方位入队 */
      if (m.bid.by !== mySeat) enqueueBid({ i: m.bid.by, score: m.bid.score || 0, seq: 0 },
                                          S.cutMode ? 'cut' : 'bid');
      prevBidKey = bidKey;
    }
    /* 别人（含机器人）加倍/不加倍也要播报：以前只在自己点的时候有，
       机器人加倍了只看得到倍数变化，听不到提示。 */
    var dblKey = (m.gid || '') + ':' + (m.doubled || []).join(',');
    if (dblKey !== prevDblKey) {
      var mine = mySeat;
      var added = (m.doubled || []).filter(function (x) {
        return prevDblKey.replace(/^[^:]*:/, '').split(',').indexOf(String(x)) < 0;
      });
      prevDblKey = dblKey;
      if (added.length && added.indexOf(mine) < 0 && App.settings().voice) {
        Sfx.announce({ type: 'double' });
      }
    }
    /* v86：内容完全相同的重复推送不再整桌重绘（否则按钮被重建、点不动）。 */
    if (!dupGame) { render(); showRuleTip(m); }
    if (m.phase === 'over' && !over) { over = true; showResult(m); }
  }
  var lastResultMeta = { coinDelta: 0, coins: null };
  var lastRest = null;
  function onResult(m, meta) {
    if (meta) lastResultMeta = meta;
    /* v48：结算消息里的剩牌先存一份，防止 game 的 over 帧先到时还没数据 */
    if (m && m.allHands && m.allHands.length) {
      lastRest = { hands: m.allHands, seats: m.seats || [], landlord: m.landlord, n: m.n || 2 };
    }
    /* 优先用 result 消息本身（带权威 result / 昵称 / 剩牌），
       否则回退到最后一帧状态——原实现固定用 S，结果先到时会算错输赢。 */
    if (!over) { over = true; showResult((m && m.result) ? m : (S || m)); }
  }

  /* 玩法提示：进入房间时弹一次，点 ✕ 关掉后本局不再出现（不再每局常驻占位） */
  var tipShownFor = '';
  function showRuleTip(m) {
    var el = document.getElementById('rule-tip'); if (!el) return;
    var g = (m && m.gid) || gid || '';
    // 同一个房间只提示一次；用户关掉后写入 tipShownFor，后续不再打扰
    if (!g || tipShownFor === g) return;
    tipShownFor = g;
    var r = (m && m.rule) || rule;
  var txt = r === 'trio54' ? '三人经典 · 54 张 · 叫分 1~3 分 + 加倍 · 农民一方出完即胜'
      : r === 'cut37' ? '双人减牌 · 37 张 · 竞叫减 N 张定地主 · 农民剩 ≤N 张即胜 · 无主动加倍，春天/炸弹照常翻倍'
        : '双人 37 张 · 叫分 1~3 分 + 加倍 · 先出完手牌者胜';
    /* 首次进入房间用弹窗（带关闭按钮），看得清也好关 */
    if (App.firstTipOf) {
      App.firstTipOf('本局玩法', txt, function () { });
    } else {
      el.textContent = '本局玩法：' + txt;
      el.classList.remove('hidden');
    }
    setTimeout(hideRuleTip, 6000);                   // 兜底：6 秒后自动收起
  }
  function hideRuleTip() {
    var el = document.getElementById('rule-tip');
    if (el) el.classList.add('hidden');
  }

  /* ---------------- 统一尺度 ----------------
   * 牌桌里所有元素都乘 --k：基准机型 844×390（k=1）。
   * 高分屏 k 变大、低分屏 k 变小，这样同一张牌在不同手机上
   * 占屏幕的比例基本一致，不会「分辨率高的显得小、低的显得大」。 */
  var BASE_H = 390, BASE_W = 844;
  /* v55：2K/高 DPR 屏用 visualViewport 读 CSS 视口；
     DPR 只影响清晰度，不参与布局换算。 */
  function VPW(){ try{ var v=window.visualViewport; if(v&&v.width) return v.width; }catch(e){}
    return window.innerWidth || document.documentElement.clientWidth || 844; }
  /* v116 选型：10 版尺寸密度系数。不带 ?layout 时恒为 1（手机保不崩）。 */
  function LAYOUT_D(){
    var d = parseFloat(window.__LAYOUT_D__);
    return (d > 0.2 && d < 3) ? d : 1;
  }
  function VPH(){ try{ var v=window.visualViewport; if(v&&v.height) return v.height; }catch(e){}
    return window.innerHeight || document.documentElement.clientHeight || 390; }
  function setScale() {
    var vh = 390, vw = 844;
    try {
      vh = VPH();
      vw = VPW();
    } catch (e) { }
    /* v117：统一按 CSS 短边 / 420 定尺度，与 --res / --d 同源。
       长宽比不再参与主缩放（20:9 / 16:9 / 4:3 由 --ar 单独微调间距）。 */
    /* v117：直接读注入层算好的双轴系数，与 --res / --d 完全同源，
       避免「座位标识按短边、牌面按双轴」在 4:3 折叠屏上撕裂。 */
    var RES0 = window.__LAYOUT_RES__;
    var k = (RES0 && RES0 > 0) ? RES0 : Math.max(0.60, Math.min(4.20, Math.min(vh, vw) / 420));
    try { document.documentElement.style.setProperty('--k', k.toFixed(3)); } catch (e) { }
    return k;
  }

  /* ---------------- 渲染 ---------------- */
  /* v75：叫分 / 加倍 / 出牌统一取「当前该谁行动」。
     引擎在 bid 阶段用 bidTurn、double 阶段用 doubleTurn，play 才用 turn；
     旧代码只认 turn，所以叫分/加倍时左右两家和我方都不亮金框。 */
  function turnSeat(s) {
    if (!s) return -1;
    if (s.phase === 'bid') return (typeof s.bidTurn === 'number') ? s.bidTurn : -1;
    if (s.phase === 'double') return (typeof s.doubleTurn === 'number') ? s.doubleTurn : -1;
    if (s.phase === 'play') return (typeof s.turn === 'number') ? s.turn : -1;
    return -1;
  }
  /* v105：身份不再是「昵称旁边一枚小徽章」，而是整块信息块的【底色层】。
     它铺在昵称 / 叫分加倍 / 剩张数这三个文字的【下面】（不是屏幕下侧），
     文字直接叠在半透明底色上，字缝里能透出底色。
     👑 / 🌾 做成大号半透明水印，用 mix-blend-mode 融进底色，
     不再是独立的一块牌；「地主 / 农民」小字也只作水印的一部分。 */
  /* v106：剩张数拆成「剩 / 数字 / 张」三段，CSS 可按版本把数字放成
     一行大字或常规一行小字；cutMode 的长文案仍走纯文本分支。 */
  function cntHTML(n, longTxt) {
    if (longTxt) return '<div class="cnt plain">' + esc(longTxt) + '</div>';
    return '<div class="cnt"><span class="cn">剩</span><b class="cv">' + n +
      '</b><span class="cu">张</span></div>';
  }
  /* v107：叫分 / 加倍阶段还没定庄（landlord < 0）时，三家统一用【农民样式】
     —— 绿底 + 🌾 水印 + 农民金框，不再三家空着一块、上半桌难看。
     定庄后右家地主金底、其余农民绿底，照旧。 */
  function roleCls(i) {
    if (!S) return '';
    if (S.landlord < 0) return ' is-farmer';
    return i === S.landlord ? ' is-lord' : ' is-farmer';
  }
  function roleTag(i) {
    if (!S) return '';
    var lord = S.landlord >= 0 && i === S.landlord;
    return '<div class="role-bg ' + (lord ? 'lord' : 'farmer') + '" aria-hidden="true">' +
      '<span class="role-ico">' + (lord ? '👑' : '🌾') + '</span>' +
      '<span class="role-tx">' + (lord ? '地主' : '农民') + '</span>' +
      '</div>';
  }
  /* 叫分加倍那一行：没有内容时留一个透明占位，
     这样「昵称」和「叫分加倍」两行始终上下对齐、等宽。 */
  /* v111①（B 方案）：托管状态 = 服务端标记 OR 本地超时托管，两家来源【合并】。
     · 服务端 game 消息里的 S.auto 数组：机器人座位 / 掉线真人由系统代打，三家都能挂
     · 本地 autoPlay：我方出牌倒计时第一次超时后本局由机器人代打，手动操作解除
     v110 的写法是「有 S.auto 就用它、否则才走本地」，B 方案后服务端会固定下发数组
     （哪怕是空数组），会把本地兜底吃掉 —— 这里改成 OR，两个来源互不覆盖。 */
  function autoOf(i) {
    if (!S) return false;
    var a = S.auto;
    var fromServer = (a === true) ||
      (Array.isArray(a) && a.indexOf(i) >= 0) ||
      (a && typeof a === 'object' && !!a[i]);
    var fromLocal = i === mySeat && autoPlay && S.phase === 'play';
    return fromServer || fromLocal;
  }
  /* v110⑤：托管中标 —— 方角金框、叫分金字色，位置跟秒数完全一样。
     与秒数互斥：托管中这一家不再显示倒计时（同位会叠）。 */
  function autoTagHTML(i) {
    if (!autoOf(i)) return '';
    return '<div class="auto-tag">托管中</div>';
  }
  function clockHTML(i, act, left) {
    if (!(act && S.phase === 'play') || autoOf(i)) return '';
    return '<div class="clock"><b>' + left + '</b></div>';
  }

  /* v108④：叫分 / 加倍阶段标识内这一行【留白】（结构占位保住居中与等宽），
     开始打牌（play 及之后）才显示叫分 / 加倍结果。 */
  function bidLine(i) {
    if (S && (S.phase === 'bid' || S.phase === 'double'))
      return '<span class="btagm blank">&nbsp;</span>';
    var b = bidTag(i);
    return b || '<span class="btagm blank">&nbsp;</span>';
  }
  /* 昵称最多 8 个字：保证左右信息块宽度稳定，不会被超长昵称撑爆 */
  function shortName(u, def) {
    var s = (u && u.nick) ? String(u.nick) : (def || '玩家');
    return s.length > 8 ? s.slice(0, 8) : s;
  }
  /* 叫分 / 不叫 / 抢地主 / 加倍：以前只有语音，字幕上完全看不出是谁叫的、叫了几分。
     现在在对应玩家的头像旁边挂一块浮标，作用就跟出牌时那个「过」字一样，一眼能看到。 */
  /* v111②：标识内叫分/加倍这一行拆成「文字」与「数字」两类，
     CSS 按类分别上色：文字用昵称色（按身份），数字用农民剩张数数字色（金色）。
     文案与空格完全不变（'叫 1 分' → '叫 ' + '1' + ' 分'），只是加了 span，
     字号 / 行高 / 占位仍沿用 .btagm。 */
  function bw(t) { return '<span class="bt">' + esc(t) + '</span>'; }
  function bn(n) { return '<span class="bn">' + n + '</span>'; }
  function bidTag(i) {
    if (!S) return '';
    /* v103：叫分 / 加倍【过程中】也要常驻显示每个人的最后一次动作。
       旧版这里直接 return ''，导致「右上方叫 1 分」只有一闪而过的大字标，
       轮到我时早已消失，看起来就是「叫的分没显示」。
       现在座位侧栏一直挂着「叫 N 分 / 不叫 / 减 N 张 / 加倍」，直到本局定庄。 */
    if (S.phase === 'wait') return '';
    var out = '';
    var bf = (bidFlash && Date.now() - bidFlash.t < 4000) ? bidFlash : null;
    var lastAct = null;
    for (var ai = bidLog.length - 1; ai >= 0; ai--) { if (bidLog[ai].i === i) { lastAct = bidLog[ai]; break; } }
    /* v104：bid/double 阶段只认本局 bidLog / 本局 bidFlash，
       不用 S.bid 兜底 —— 换局首包可能仍带上一局的最高分。 */
    var inBidding = (S.phase === 'bid' || S.phase === 'double');
    var shown = lastAct || (bf && bf.by === i ? bf : null) ||
      (!inBidding && S.bid && S.bid.by === i ? S.bid : null);
    if (shown) {
      /* v103：叫分阶段给标签加 .live，做成更醒目的金色实底，
         定庄后仍是原来偏淡的样式，不喧宾夺主。 */
      var live = (S.phase === 'bid' || S.phase === 'double') ? ' live' : '';
      out += '<span class="btagm' + live + '">' + (S.cutMode
        ? (shown.score ? (bw('减 ') + bn(shown.score) + bw(' 张')) : bw('不叫'))
        : (shown.score ? (bw('叫 ') + bn(shown.score) + bw(' 分')) : bw('不叫'))) + '</span>';
    }
    if (S.doubled && S.doubled.indexOf(i) >= 0) {
      out += '<span class="btagm dbl">' + bw('加倍') + '</span>';
    }
    return out;
  }
  var lastDoubleN = 0;
  function render() {
    if (!S) return;
    document.body.classList.remove('waitroom');
    setScale();
    /* v51：加倍也是一次明确动作，同样给一个大字标 */
    try {
      var dn = (S.doubled || []).length;
      if (dn > lastDoubleN) {
        /* 谁加的倍就显示在谁那一侧，不再统一堆中间 */
        /* v108：加倍同样只由出牌区金框标常驻显示，不再重复闪大字 */
      }
      lastDoubleN = dn;
    } catch (e) { }
    var me = mySeat, n = S.n || 2;
    var meU = S.seats[me];
    var ls = S.lastSeat || [];

    /* v108：叫分 / 加倍阶段，出牌区【只显示一个】带金色框的动作标。
       不叫 / 不加倍也用同一个金框标（原来是白色行楷「过」字），
       三家（含我）共用这一段，样式统一、常驻不过期。 */
    function bidActHTML(i) {
      var lastB = null;
      for (var bi = bidLog.length - 1; bi >= 0; bi--) { if (bidLog[bi].i === i) { lastB = bidLog[bi]; break; } }
      var dbl = S.doubled && S.doubled.indexOf(i) >= 0;
      var txt = '';
      if (lastB) {
        txt = S.cutMode
          ? (lastB.score ? ('减 ' + lastB.score + ' 张') : '不叫')
          : (lastB.score ? ('叫 ' + lastB.score + ' 分') : '不叫');
      } else if (dbl) txt = '加倍';
      if (!txt) return '';
      return '<div class="pmine"><div class="pcards passed"><span class="bid-word">' +
        esc(txt) + '</span></div></div>';
    }
    /* 某人打出的牌 */
    function playedOf(i) {
      if (S.phase === 'bid' || S.phase === 'double') {
        /* v104：本局还没人叫分 → 干净空桌，绝不 fallthrough 到上一局的牌 */
        return bidActHTML(i);
      }
      var x = ls[i];
      if (x && x.cards && x.cards.length) {
        return '<div class="pmine"><div class="pcards">' + rowHTML(x.cards) + '</div></div>';
      }
      /* 这一家主动「过」：用行楷写一个洒脱的「过」字，比干巴巴一个「—」清楚得多 */
      if (x && x.pass) {
        return '<div class="pmine"><div class="pcards passed"><span class="pass-word">过</span></div></div>';
      }
      if (S.last && S.last.by === i && i !== me) {
        return '<div class="pmine"><div class="pcards">' + rowHTML(S.last.cards) + '</div></div>';
      }
      return '<div class="pmine"><div class="pcards pass">—</div></div>';
    }
    function seatHTML(i, cls) {
      var u = S.seats[i];
      var cnt = S.counts[i];
      var needTxt = '剩 ' + cnt + ' 张';
      if (S.cutMode && S.landlord >= 0 && S.phase === 'play' && i !== S.landlord) {
        var need = Math.max(0, cnt - S.cutTarget);
        needTxt = '剩 ' + cnt + ' · 再出 ' + need + ' 张胜';
      }
      var act = (turnSeat(S) === i) ? ' act' : '';
      var longTxt = (S.cutMode && S.landlord >= 0 && S.phase === 'play' && i !== S.landlord) ? needTxt : '';
      /* v106：整块收窄、三标识放大；身份仍是铺在文字下面的底色层。 */
      return '<div class="ts' + act + roleCls(i) + (cls ? ' ' + cls : '') + '">' +
        roleTag(i) +
        '<div class="av">' + (u ? Avatar.svg(u.avatar, 26) : '') + '</div>' +
        '<div class="ts-i">' +
          '<div class="ts-rule"></div>' +
          '<div class="ts-lines">' +
            '<div class="ts-main"><div class="nm">' + (u ? esc(shortName(u, '空位')) : '空位') + '</div></div>' +
            '<div class="ts-side">' + bidLine(i) + '</div>' +
          '</div>' +
          cntHTML(cnt, longTxt) +
        '</div>' +
        clockHTML(i, act, left) + autoTagHTML(i) +
        '</div>';
    }
    /* 我在右侧时的信息块（两人场用） */
    function mySeatHTML() {
      var cnt = S.counts[me];
      var act = (turnSeat(S) === me) ? ' act' : '';
      return '<div class="ts me' + act + roleCls(me) + '">' +
        roleTag(me) +
        '<div class="av">' + Avatar.svg(meU && meU.avatar, 26) + '</div>' +
        '<div class="ts-i">' +
          '<div class="ts-rule"></div>' +
          '<div class="ts-lines">' +
            '<div class="ts-main"><div class="nm">' + esc(shortName(meU, '我')) + '</div></div>' +
            '<div class="ts-side">' + bidLine(me) + '</div>' +
          '</div>' +
          cntHTML(cnt, '') +
        '</div>' +
        clockHTML(me, act, left) + autoTagHTML(me) +
        '</div>';
    }
    /* 一列 = 信息块 + 打出的牌。左侧：信息块在左、牌向右展开；
       右侧：牌在左、信息块在右（都朝牌桌中间，不会顶到屏幕边缘）。 */
    function colHTML(seatHtml, playedHtml, side) {
      return '<div class="seatcol ' + side + '">' + seatHtml + playedHtml + '</div>';
    }
    /* v72：我自己的叫分 / 加倍 / 出牌 / 过 / 不出，也在出牌区显示一下。
       服务端有我打出的牌时优先显示牌；没有时（过、不叫、不加倍）显示本地动作标。 */
    function myActHTML() {
      if (!myAct || Date.now() - myAct.t > 6000) return '';
      if (myAct.k === 'pass' || myAct.k === 'nobid' || myAct.k === 'nodouble' || myAct.k === 'nocut')
        return '<span class="pass-word">过</span>';
      if (myAct.k === 'bid') return '<span class="my-act-word">' + esc(myAct.txt || '叫分') + '</span>';
      if (myAct.k === 'double') return '<span class="my-act-word">' + esc(myAct.txt || '加倍') + '</span>';
      if (myAct.k === 'cut') return '<span class="my-act-word">' + esc(myAct.txt || '减牌') + '</span>';
      if (myAct.k === 'play' && myAct.cards && myAct.cards.length) return rowHTML(myAct.cards);
      return '';
    }
    function myPlayedHTML() {
      /* v108：叫分 / 加倍阶段我方也用同一个【金框标】，与左右两家完全一致，
         且不再依赖 myAct 的 6 秒过期（原来我方叫完就消失）。 */
      if (S.phase === 'bid' || S.phase === 'double') {
        return bidActHTML(me).replace(/^<div class="pmine"><div class="pcards passed">|<\/div><\/div>$/g, '') ||
          myActHTML();
      }
      var myRow = '';
      /* v104：新局叫分阶段不显示上一局我打出的牌 */
      if (ls[me] && ls[me].cards && ls[me].cards.length) myRow = rowHTML(ls[me].cards);
      else if (S.last && S.last.by === me) myRow = rowHTML(S.last.cards);
      return myRow || myActHTML();
    }

    var elL = document.getElementById('seat-left');
    var elR = document.getElementById('seat-right');
    var elT = document.getElementById('seat-top');
    var elMy = document.getElementById('my-info');
    var elMyP = document.getElementById('my-played');

    if (n === 3) {
      // 三人：另外两家分居左右，我在下方
      /* 出牌转圈方向：引擎是 turn = (seat + 1) % n，即「我 → 下家 → 下下家 → 我」。
         以前把 (me+1) 显示在左边，于是变成「我 → 左 → 右 → 我」，
         轮到的是「右家出完才到我」，方向看着是反的。
         这里把 (me+1) 放到右边：我 → 右 → 左 → 我，
         正好符合「左上方的人出完就该我出」。 */
      var lI = (me + 2) % 3, rI = (me + 1) % 3;
      elL.innerHTML = colHTML(seatHTML(lI, ''), playedOf(lI), 'left');
      elR.innerHTML = colHTML(seatHTML(rI, 'right'), playedOf(rI), 'right');
      elT.innerHTML = '';
      elMy.classList.remove('hidden2');
      elMyP.classList.remove('hidden2');
      /* v74：轮到我出牌时，我方昵称/身份栏也亮金框（原来只有左右两家有） */
      elMy.classList.toggle('act', turnSeat(S) === me);
      elMy.classList.toggle('is-lord', S.landlord >= 0 && S.landlord === me);
      /* v107：未定庄时我方也算农民，与左右两家统一 */
      elMy.classList.toggle('is-farmer', !(S.landlord >= 0 && S.landlord === me));
      /* v108③：我方标识块与左右两家 seatHTML 完全同构 ——
         同样的 role-bg / av / ts-i(竖线+两行+剩张) / clock，
         去掉原来独有的 .sp / .mult（历史 CSS 已把它们 display:none，
         留着只会让结构与另外两家不一样）。 */
      elMy.innerHTML =
        roleTag(me) +
        '<div class="av">' + Avatar.svg(meU && meU.avatar, 26) + '</div>' +
        '<div class="ts-i">' +
          '<div class="ts-rule"></div>' +
          '<div class="ts-lines">' +
            /* v109①：我方与左右两家一样，昵称取 seats[i].nick（真实昵称），
               由同一个 shortName 渲染；兜底也从「我」改成「玩家」，
               不再出现我方写死一个「我」字、另外两家显示昵称的不一致。 */
            '<div class="ts-main"><div class="nm">' + esc(shortName(meU, '玩家')) + '</div></div>' +
            '<div class="ts-side">' + bidLine(me) + '</div>' +
          '</div>' +
          cntHTML(S.counts[me], '') +
        '</div>' +
        clockHTML(me, turnSeat(S) === me, left) + autoTagHTML(me);
      var myRow3 = myPlayedHTML();
      /* v108：叫分阶段我方还没动作时留空，不要多一个「—」破折号 */
      elMyP.innerHTML = '<div class="pcards center">' + (myRow3 ||
        ((S.phase === 'bid' || S.phase === 'double') ? '' : '<span class="pass">—</span>')) + '</div>';
    } else {
      // 两人：对手在最左，我在最右，各自的牌朝中间展开
      var oI = me === 0 ? 1 : 0;
      elL.innerHTML = colHTML(seatHTML(oI, ''), playedOf(oI), 'left');
      elR.innerHTML = colHTML(mySeatHTML(),
        '<div class="pmine"><div class="pcards">' + (myPlayedHTML() || '<span class="pass">—</span>') + '</div></div>',
        'right');
      elT.innerHTML = '';
      // 两人场「我」已经在右侧，隐藏底部那一行的个人信息
      elMy.classList.add('hidden2');
      elMyP.classList.add('hidden2');
      elMy.classList.remove('act');
      elMy.innerHTML = '';
      elMyP.innerHTML = '';
    }

    /* 底牌区：除了三张底牌，还要显示「最终叫了几分」和「是否加倍」。
       以前只有底牌，打牌过程中完全看不到这局是多少分、有没有人加倍。 */
    var bb = document.getElementById('bottom-bar');
    var bidTxt = '';
    if (S.landlord >= 0) {
      var score = (S.bid && S.bid.score) || 0;
      if (S.cutMode) {
        bidTxt = '<span class="btag">减 ' + (S.cutTarget || 0) + ' 张 · 农民剩 ≤' + (S.cutTarget || 0) + ' 张即胜</span>';
      } else if (score) bidTxt = '<span class="btag">叫 ' + score + ' 分</span>';
      else bidTxt = '<span class="btag">抢地主</span>';
      if (S.cutMode) bidTxt += '<span class="btag nod">减牌玩法 · 无主动加倍 · 当前 ×' + S.multiplier +
        (S.bombCount ? ' · 炸弹 ' + S.bombCount + ' 个' : '') + '</span>';
      else if (S.doubled && S.doubled.length) bidTxt += '<span class="btag dbl">已加倍 ×' + S.multiplier + '</span>';
      else if (S.phase === 'play' || S.phase === 'over') bidTxt += '<span class="btag nod">未加倍 ×' + S.multiplier + '</span>';
    }
    bb.innerHTML = (S.bottom && S.bottom.length
      ? '<span class="lbl">底牌</span><div class="bcards">' + S.bottom.map(function (c) { return cardHTML(c, 'tiny'); }).join('') + '</div>'
      : '<span class="lbl" style="opacity:.6">底牌未公开</span>') + bidTxt;

    var mid = document.getElementById('played');
    // 两人场「我」在右侧，底部没有个人信息行 → 倍数/让牌数改在牌桌中央显示
    mid.innerHTML = (n === 3) ? '' :
      '<div class="cinf">×' + S.multiplier + (S.letCount ? ' · 让 ' + S.letCount + ' 张' : '') + '</div>';

    renderHand();
    renderActions();
    renderResignBtn();
    /* 牌桌背景音乐看门狗：每次状态刷新都确认一次，
       被原生旋转/切后台打断后能自动把音乐拉回来 */
    try { Sfx.setScene('table'); Sfx.ensure(); } catch (x) { }
    startTimer();
    fitPlayed();
    /* 所有座位/手牌都渲染完后再定位快捷栏。
       注意：牌桌页可能此刻还是隐藏的（getBoundingClientRect 全是 0），
       所以要等页面真正显示出来再量 —— 用 rAF + 短延时双保险。 */
    scheduleRailLayout();
  }
  /* 快捷栏（快捷语 / 快捷表情 / 语音 / 文字）定位
     原来是死值 bottom:120px 往上排四颗按钮，实测 8 种屏有 7 种
     正好压在右侧玩家的头像昵称上。
     现在改成：先量出「右侧玩家信息块下沿」和「手牌顶部」，
     把整条栏放进这两者之间的缝里；缝不够就自动降级排布
     （竖排 → 2×2 → 横排）并缩小按钮，保证既不压对手也不压手牌。 */
  /* v53：左右座位从屏幕纵向中部移到「底牌条下沿再低一点」。
     底牌条已在 #main 层贴屏幕顶，座位却还在 .field 里被 flex 垂直居中，
     大屏上正好落在屏幕中间；而右侧四按钮按「右座位下沿」定位，
     低分辨率下就被一路带到手牌上。这里用与 layoutRail 相同的
     「置 0 量一次 → 反推 css top」换算，兼容牌桌整体缩放。 */
  function layoutSeats() {
    /* v115 R1：force-land（CSS 旋转 90°）下，下面这套「视口 rect → CSS top」
       反推会把左右座位推出画面（实测 390×844 时 seatleft x=-91、
       seatright x=376 超出视口）。旋转容器里直接用 CSS 默认的
       left/right 4px + top 44px 就是正确的逻辑坐标，不重定位即可。 */
    if (document.body.classList.contains('force-land')) {
      ['#page-play .seatleft','#page-play .seatright'].forEach(function (q) {
        var el = document.querySelector(q);
        if (el) { el.style.removeProperty('top'); el.style.removeProperty('position'); }
      });
      return;
    }
    var bar = document.getElementById('bottom-bar');
    var L = document.querySelector('#page-play .seatleft') || document.querySelector('.seatcol.left');
    var R = document.querySelector('#page-play .seatright') || document.querySelector('.seatcol.right');
    if (!L || !R) return;
    var barB = bar ? bar.getBoundingClientRect().bottom : 46;
    /* v56：昵称被裁的真凶 —— 座位负 top 会跑进 #page-play(overflow:hidden) 上方。
       目标顶边必须同时 >= 底牌下沿+10 和牌桌可见顶边+8。 */
    var pageEl = document.getElementById('page-play');
    var pageTop = pageEl ? pageEl.getBoundingClientRect().top : 0;
    var target = Math.max(barB + 10, pageTop + 8);
    [L, R].forEach(function (el) {
      el.style.setProperty('position', 'absolute', 'important');
      el.style.setProperty('top', '0px', 'important');
      var r0 = el.getBoundingClientRect();
      var scale = el.offsetHeight > 0 ? (r0.height / el.offsetHeight) : 1;
      if (!(scale > 0.01) || !isFinite(scale)) scale = 1;
      var cssTop = (target - r0.top) / scale;
      if (!isFinite(cssTop)) cssTop = 0;
      el.style.setProperty('top', Math.round(cssTop) + 'px', 'important');
      var r1 = el.getBoundingClientRect();
      var diff = target - r1.top;
      if (Math.abs(diff) > 2) {
        el.style.setProperty('top', Math.round(cssTop + diff / scale) + 'px', 'important');
      }
      /* v56：最终兜底 —— 量一次视口坐标，仍在牌桌可见区上方就按差值二次上推 */
      var r2 = el.getBoundingClientRect();
      if (r2.top < pageTop + 4) {
        var cur = parseFloat(el.style.getPropertyValue('top')) || 0;
        el.style.setProperty('top', Math.round(cur + (pageTop + 6 - r2.top) / scale) + 'px', 'important');
      }
    });
  }

  function layoutRail() {
    try { layoutSeats(); } catch (e) { }
    var rail = document.getElementById('table-rail');
    if (!rail) return;
    /* v115 R1：原生锁横屏失败、用 CSS rotate(90deg) 兜底（body.force-land）时，
       视口是竖的(如 390×844)，但 #app 内部逻辑坐标系是横的(844×390)。
       下面这套「视口坐标 → CSS top」反推只处理缩放、不处理旋转，算出的 top
       会落到逻辑画面之外 —— 实测手机竖屏四颗快捷按钮 x=-51/-102，一半在屏外点不到。
       这里改用 #app 的 CSS 尺寸（逻辑坐标）直接定位：右贴边 + 纵向 30%，
       完全绕开视口/旋转换算；只在 force-land 生效，正常横屏路径一行不改。 */
    if (document.body.classList.contains('force-land')) {
      var appEl = document.getElementById('app');
      var acs = appEl ? getComputedStyle(appEl) : null;
      var logicalH = parseFloat(acs && acs.height) || 390;
      rail.className = 'tablerail grid2';
      rail.style.left = 'auto';
      rail.style.right = '8px';
      rail.style.bottom = 'auto';
      rail.style.top = Math.round(logicalH * 0.30) + 'px';
      return;
    }
    var vh = VPH();
    var vw = VPW();
    var seat = document.querySelector('.seatcol.right .ts') ||
               document.querySelector('.seatright .ts') ||
               document.querySelector('.seatright') ||
               document.querySelector('.seatcol.right');
    var handTop = vh;
    var hw = document.querySelector('.handwrap');
    if (hw) { var hr = hw.getBoundingClientRect(); if (hr.height > 0) handTop = hr.top; }
    var seatBottom = 0;
    if (seat) { var sr = seat.getBoundingClientRect(); if (sr.height > 0) seatBottom = sr.bottom; }
    /* v54：四按钮与右座位解耦。座位贴顶后不再跟着跑到屏幕上方，
       起点改为「屏幕纵向中部」，再用手牌顶做硬上限；空间不够就整体
       上移到刚好不压手牌，但绝不回到顶部。 */
    /* v55：两遍法 —— 按「座位下沿~手牌顶」总空间选最大档，
       再以手牌上沿为定位基准；大屏/2K 不再被迫缩成 mini。 */
    var minTop = Math.max(58, seatBottom + 8);
    var totalAvail = Math.max(24, handTop - minTop - 6);
    var midTop = Math.max(62, Math.round(vh * 0.44));
    var top = Math.max(midTop, minTop);
    var avail = totalAvail;

    /* v40：一律优先 2×2（横着四个挡打牌），竖排只在 2×2 也塞不下时兜底 */
    /* v43：真机上仍退化成横排四个挡住手牌 —— 去掉竖排/横排回退，
       只保留 2×2（按 --rb 三档缩放），再靠 CSS !important 硬锁。 */
    var MODES = [
      ['grid2'], ['grid2', 'compact'], ['grid2', 'tiny'], ['grid2', 'tiny', 'mini']
    ];
    var pick = null, pickH = 0;
    for (var i = 0; i < MODES.length; i++) {
      rail.className = 'tablerail' + (MODES[i].length ? ' ' + MODES[i].join(' ') : '');
      var h = rail.offsetHeight || 0, w = rail.offsetWidth || 0;
      if (h > 0 && h <= avail && w <= vw - 8) { pick = MODES[i]; pickH = h; break; }
      if (h > 0 && (!pickH || h < pickH)) { pickH = h; pick = MODES[i]; }
    }
    if (!pick) pick = ['grid2', 'tiny'];
    rail.className = 'tablerail' + (pick.length ? ' ' + pick.join(' ') : '');
    var hh = rail.offsetHeight || 120;
    var maxTop = handTop - hh - 6;
    if (top > maxTop) top = maxTop;            /* 硬约束：不压我的手牌 */
    if (top + hh > vh - 4) top = Math.max(0, vh - hh - 4);
    if (top < minTop) top = minTop;   /* 别贴屏幕顶 */
    if (top < 0) top = 0;

    /* 坐标换算：牌桌可能被整体缩放（transform: scale），而且 rail 的
       定位父元素也不是视口。直接把视口像素写进 style.top 会整体偏掉。
       这里先置 0 量一次，用「视口位移 / 缩放比」反推真正该写的 css 值。 */
    rail.style.top = '0px';
    rail.style.bottom = 'auto';
    var r0 = rail.getBoundingClientRect();
    var scale = rail.offsetHeight > 0 ? (r0.height / rail.offsetHeight) : 1;
    if (!(scale > 0.01) || !isFinite(scale)) scale = 1;
    var cssTop = (top - r0.top) / scale;
    if (!isFinite(cssTop)) cssTop = 0;
    rail.style.top = Math.round(cssTop) + 'px';
    /* 兜底：写完再量一次，偏差过大就直接按差值修正一次 */
    var r1 = rail.getBoundingClientRect();
    var diff = top - r1.top;
    if (Math.abs(diff) > 2) {
      rail.style.top = Math.round(cssTop + diff / scale) + 'px';
    }
  }

  var railTimer = null;
  function scheduleRailLayout() {
    try { layoutRail(); } catch (e) { }
    try {
      if (window.requestAnimationFrame) requestAnimationFrame(function () {
        try { layoutRail(); } catch (e) { }
      });
    } catch (e) { }
    clearTimeout(railTimer);
    railTimer = setTimeout(function () { try { layoutRail(); } catch (e) { } }, 80);
  }
  /* 页面尺寸/方向变化时重新定位 */
  function bindRailRelayout() {
    var t = null;
    var go = function () { clearTimeout(t); t = setTimeout(function () { try { layoutRail(); } catch (e) { } }, 120); };
    try { window.addEventListener('resize', go); } catch (e) { }
    try { window.addEventListener('orientationchange', go); } catch (e) { }
  }

  /* 出牌区自适应：先按比例叠好，渲染后测量一次。
     如果这一摞牌还是会超出可用宽度（牌多 + 屏幕窄），就继续加紧叠放，
     直到完全放得下 —— 绝不让它把我的手牌顶出屏幕。
     同时保证「横向一行、不换行」：上下铺开会占掉牌桌高度，手牌就被挤没了。 */
  function fitPlayed() {
    try {
      var rows = document.querySelectorAll('#page-play .prow.stack');
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var host = row.parentNode;
        if (!host) continue;
        // 可用宽度：往上找有明确宽度的容器（pmine / pcards / seatcol），取最小的那个
        var avail = 0, el = row;
        for (var up = 0; up < 4 && el; up++) {
          var w = el.clientWidth;
          if (w > 30 && (!avail || w < avail)) avail = w;
          el = el.parentNode;
        }
        if (!avail) avail = VPW();
        var pcs = row.querySelectorAll('.pc');
        if (!pcs.length) continue;
        var cw = pcs[0].getBoundingClientRect().width || 32;
        var n = pcs.length;
        if (n < 2) continue;
        // 需要的总宽 = 牌宽 + (n-1) * 间距，间距 = 牌宽 * (1 - 重叠比例)
        var ovr = parseFloat(row.style.getPropertyValue('--ovr')) || 0.5;
        ovr = Math.abs(ovr);
        var need = cw + (n - 1) * cw * (1 - ovr);
        if (need <= avail) continue;                    // 放得下，保持原样
        // v121d：叠放恒为 0.70（压 70%、露 30%），任何牌数都不再加紧。
        // 露出区仍容得下左上角点数+花色；放不下靠 .prow.stack 横向滚动。
        var target = 1 - (avail - cw) / ((n - 1) * cw);
        if (target > 0.70) target = 0.70;
        if (target < ovr) target = ovr;                 // 只加紧，不放松
        row.style.setProperty('--ovr', '-' + target.toFixed(3));
        row.style.setProperty('--ov', '-' + Math.round(cw * target) + 'px');
      }
    } catch (e) { }
  }

  function renderHand() {
    var wrap = document.getElementById('hand');
    if (!S) { wrap.innerHTML = ''; return; }
    fitHand(S.hand.length);
    var animate = dealAnim; dealAnim = false;
    wrap.innerHTML = S.hand.map(function (c) {
      return cardHTML(c, (sel[c.id] ? 'sel' : '') + (animate ? ' deal' : ''));
    }).join('');
    if (animate) wrap.querySelectorAll('.pc.deal').forEach(function (el, i) { el.style.animationDelay = (i * 22) + 'ms'; });
    /* 层叠顺序（右侧压左侧）。v61：选中的牌不再提到 9999，
       否则整张牌会压住右邻那张，看起来像「提牌把下面的牌挡住了」。
       角标元素不参与命中判定（CSS pointer-events:none），点牌不串位。 */
    wrap.querySelectorAll('.pc').forEach(function (el, i) {
      el.style.zIndex = String(i + 1);
    });
    /* 首帧 handwrap 可能还没布局完（宽度 0），下一帧按真实尺寸再校准一次，
       否则手牌会一直保持最小尺寸，看起来又小又挤。 */
    try {
      requestAnimationFrame(function () { if (S) fitHand(S.hand.length); });
    } catch (e) { }
  }

  function renderWaiting(m) {
    document.body.classList.add('waitroom');
    var n = (m && m.n) || 2;
    document.getElementById('seat-top').innerHTML = '';
    document.getElementById('seat-left').innerHTML = '';
    document.getElementById('seat-right').innerHTML = '';
    document.getElementById('my-played').innerHTML = '';
    document.getElementById('played').innerHTML = '';
    document.getElementById('bottom-bar').innerHTML = '';
    document.getElementById('hand').innerHTML = '';
    document.getElementById('my-info').innerHTML = '';
    var seats = (m && m.seats) || [];
    var cards = '';
    for (var i = 0; i < n; i++) {
      var s = seats[i];
      cards += '<div class="ss' + (s ? ' ok' : '') + '"><div class="a">' + (s ? Avatar.svg(s.avatar, 40) : '') + '</div>' +
        '<div class="n">' + (s ? esc(s.nick) : '虚位以待') + '</div></div>';
    }
    var filled = seats.filter(Boolean).length;
    var need = n - filled;
    /* 流程改为：先邀请真人 → 人不满再补机器人 → 点「开始游戏」才发牌。
       之前是「补满即开局」，房主还在邀请好友时牌已经发下去了。 */
    var isOwner = mySeat === 0;
    /* v83：点了「离开房间」之后，再切到对战界面不会自动加入这个等待房间；
       只是切界面 / 断线重连则仍会自动回房。 */
    var btns = '<button class="btn ghost" title="离开后不再自动回到本房间" onclick="Game.leave()">离开房间</button>';
    if (isOwner) {
      /* 文案统一 4 个字以内 + 不换行，高度才整齐；
         「补机器人」这个名字会暴露对手是机器人，改叫「随机邀请在线玩家」。 */
      btns += '<button class="btn" onclick="Game.addBot()">邀请好友</button>';
      if (need > 0) {
        btns += '<button class="btn" onclick="Game.fillAll()">随机邀请在线玩家</button>';
      }
      // 满员才允许开始
      btns += need === 0
        ? '<button class="btn jade" onclick="Game.startNow()">▶ 开始游戏</button>'
        : '<button class="btn jade" style="opacity:.45;pointer-events:none">▶ 差 ' + need + ' 人</button>';
    }
    document.getElementById('action-zone').innerHTML =
      '<div class="bidwrap" style="flex-wrap:wrap">' + btns + '</div>';
    var rid = (m && m.gid) ? m.gid : (gid || '');
    /* 房间号单独一行 + 复制按钮。
       以前只用一个大字横排，牌桌中间区域高度不够时会被直接裁掉，房主看不到房间号。 */
    document.getElementById('played').innerHTML =
      '<div class="waitbox" style="margin-top:2px">' +
      '<div class="st">等待玩家就位</div>' +
      '<div class="ridlabel">房间号</div>' +
      '<div class="ridrow"><span class="rid" id="rid-num">' + rid + '</span>' +
      '<button class="btn ghost sm" id="rid-copy">复制</button></div>' +
      '<div class="st">已就位 ' + filled + '/' + n + '</div>' +
      '<div class="seatsrow">' + cards + '</div>' +
      '<div class="wbtip">把房间号发给好友，或点下方「邀请好友」</div></div>';
    var cb = document.getElementById('rid-copy');
    if (cb) cb.onclick = function () {
      copyText(rid, '房间号已复制：' + rid);
    };
  }

  /* 复制房间号：优先用系统剪贴板，Web 上不可用 / 非安全上下文时回落到隐藏输入框，
     两条路都失败再提示手动复制 —— 不会点了没反应。 */
  function copyText(txt, okMsg) {
    txt = String(txt || '');
    var done = function () { try { App.toast(okMsg || ('已复制：' + txt)); } catch (e) {} };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done, fallback); return;
      }
    } catch (e) {}
    fallback();
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = txt; ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, txt.length);
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) {}
        ta.remove();
        if (ok) { done(); return; }
      } catch (e) {}
      try { App.toast('复制失败，房间号：' + txt); } catch (e) {}
    }
  }

  function selectedCards() { return S ? S.hand.filter(function (c) { return sel[c.id]; }) : []; }
  function canPlay() {
    var cs = selectedCards(); if (!cs.length) return false;
    var info = DDZ.parse(cs); if (!info) return false;
    var need = (S.last && S.last.by !== mySeat) ? S.last.info : null;
    return DDZ.beats(info, need);
  }
  function updateActions() {
    var pb = document.getElementById('btn-play');
    if (pb) { var ok = canPlay(); pb.disabled = !ok; pb.style.opacity = ok ? 1 : .38; }
  }
  /* 对手快赢了 → 允许提示动用炸弹 */
  function urgentNow() {
    if (!S || S.landlord < 0) return false;
    for (var i = 0; i < (S.n || 2); i++) {
      if (i === mySeat) continue;
      var c = S.counts[i];
      if (c <= 2) return true;
      if (S.cutMode && i !== S.landlord && c <= S.cutTarget + 1) return true;
    }
    return false;
  }

  function renderActions() {
    var z = document.getElementById('action-zone');
    var nt = document.getElementById('mid-notice');
    nt.classList.add('hidden');
    if (S.phase === 'bid') { z.innerHTML = bidHTML(); startBidTimer(); return; }
    if (S.phase === 'double') { z.innerHTML = doubleHTML(); bindDouble(); return; }
    if (S.phase === 'over') { z.innerHTML = ''; return; }
    if (S.turn !== mySeat) {
      /* v52：等待提示跟「不出 / 提示 / 出牌」同一个纵向位置（同一条 .acts 行内），
         不再用屏幕居中的提示条压住我出的牌。
         v64：不再带昵称，统一写成「等待上家/下家出牌」，简单固定。 */
      z.innerHTML = '<div class="acts waitrow"><div class="btn ghost waitline">' + waitLabel() + '</div></div>';
      return;
    }
    var need = (S.last && S.last.by !== mySeat) ? S.last.info : null;
    z.innerHTML = '<div class="acts">' +
      '<button class="btn ghost" id="btn-pass"' + (need ? '' : ' disabled') + ' onclick="Game.pass()">' + (need ? '不出' : '首出') + '</button>' +
      '<button class="btn ghost" id="btn-hint" onclick="Game.hint()">提示</button>' +
      '<button class="btn" id="btn-play" onclick="Game.play()">出牌</button></div>';
    updateActions();
  }

  /* v64：按轮到谁相对我的座位方向，给出上家/下家的固定短文案（不带昵称） */
  function waitLabel() {
    var n = (S && S.n) || (S && S.seats && S.seats.length) || 2;
    var d = (((S.turn | 0) - mySeat) % n + n) % n;
    if (n >= 3 && d === 2) return '等待上家出牌…';
    return '等待下家出牌…';
  }

  /* 加倍阶段：只有「没轮到叫分」的人会看到这个界面。
     已经叫过分的玩家没有加倍权（服务端引擎双重校验）。 */
  function doubleHTML() {
    var mine = (S.doubleTurn === mySeat);
    var eligible = Array.isArray(S.doubleSeats) ? S.doubleSeats : [];
    var excluded = Array.isArray(S.doubleExcluded) ? S.doubleExcluded : [];
    var bidders = Array.isArray(S.doubleBidders) ? S.doubleBidders : [];
    var who = S.seats[S.doubleTurn];
    var bidScore = (S.bid && S.bid.score) || 1;
    /* v45：叫过分的玩家连按钮都不给，直接说明为什么没有加倍权。 */
    if (excluded.indexOf(mySeat) >= 0) {
      return '<div class="bidwrap"><div class="btn ghost" style="text-align:center;opacity:.7">' +
        (bidders.indexOf(mySeat) >= 0 ? '你已经叫过分，本局不能加倍' : '你已经轮到叫分，本局不能加倍') +
        '</div></div>';
    }
    if (eligible.indexOf(mySeat) < 0) {
      return '<div class="bidwrap"><div class="btn ghost" style="text-align:center;opacity:.7">只有没轮到叫分的玩家可以加倍</div></div>';
    }
    if (!mine) {
      /* v64：同样去掉昵称，固定短文案 */
      return '<div class="bidwrap"><div class="btn ghost" style="text-align:center;opacity:.7">等待其他玩家决定是否加倍…</div></div>';
    }
    return '<div class="bidwrap"><div style="font-size:11px;color:var(--sub);text-align:center;line-height:1.4">' +
      '地主叫 ' + bidScore + ' 分定庄，你没轮到叫分<br>只有没轮到叫分的人能加倍，叫过分的不能（当前 ×' + S.multiplier + '）</div>' +
      '<div class="row2">' +
      '<button class="btn ghost" id="btn-dno">不加倍</button>' +
      '<button class="btn jade" id="btn-dyes">加倍 ×2</button></div></div>';
  }
  function doDouble(yes) {
    if (!S || S.phase !== 'double') return;
    Sfx.click();
    if (App.settings().voice) Sfx.speak(yes ? '加倍' : '不加倍');
    myAct = { k: yes ? 'double' : 'nodouble', txt: yes ? '加倍' : '不加倍', t: Date.now() };
    Net.send({ t: 'game:double', yes: !!yes });
  }
  function bindDouble() {
    var a = document.getElementById('btn-dyes');
    var b = document.getElementById('btn-dno');
    if (a) a.onclick = function () { doDouble(true); };
    if (b) b.onclick = function () { doDouble(false); };
  }

  function bidHTML() {
    var b = '';
    /* v46 减牌竞叫：首叫减1/减2，之后只能在上家基础上 +1 或 +2，随时可「不叫」。
       一旦有人不叫，服务端立刻定庄并直接进入出牌，没有加倍阶段。 */
    if (S.cutMode) {
      if (S.bidTurn !== mySeat) return waitTxt('等待对方竞叫减牌…');
      var copts = Array.isArray(S.cutOptions) && S.cutOptions.length ? S.cutOptions : [1, 2];
      var cb = '';
      copts.forEach(function (n, ci2) {
        cb += '<button class="btn' + (ci2 === copts.length - 1 ? '' : ' ghost') +
          '" onclick="Game.bid({type:\'cut\',count:' + n + '})">减 ' + n + ' 张</button>';
      });
      b = '<button class="btn ghost" onclick="Game.bid({type:\'pass\'})">不叫</button>' + cb;
      var hi2 = S.cutHigh || 0;
      var tip2 = '<div style="text-align:center;font-size:11px;color:var(--sub);margin-bottom:6px;width:100%">' +
        (hi2 ? ('上家减 <b style="color:var(--gold)">' + hi2 + ' 张</b> · 你只能 +1 或 +2') : '首叫：减 1 张 或 减 2 张') +
        '<br>数字是地主声称「能在农民剩 N 张之前出完」的门槛</div>';
      return '<div class="bidwrap" style="flex-wrap:wrap">' + tip2 + b + '</div>';
    }
    /* v82：37 张 / 三人 54 张统一走叫分制，不再有「抢地主让牌」按钮。 */
    {
      if (S.bidTurn !== mySeat) return waitTxt('等待其他玩家叫分…');
      /* v45：后叫的人只能比当前最高分更高，不能叫一样的分。
         按钮直接禁用并写明原因，服务端引擎还会再裁决一次。 */
      var cur = (S.bidHighest != null) ? S.bidHighest : (S.bid ? S.bid.score : 0);
      var opts = '';
      for (var s = 1; s <= 3; s++) {
        var ok = s > cur;
        opts += '<button class="btn' + (s === 3 ? '' : ' ghost') + '"' + (ok ? '' : ' disabled title="必须高于当前最高分"') +
          ' onclick="Game.bid({type:\'bid\',score:' + s + '})">' + s + ' 分</button>';
      }
      b = '<button class="btn ghost" onclick="Game.bid({type:\'pass\'})">不叫</button>' + opts;
    }
    var tip = '';
    {
      var hi = (S.bidHighest != null) ? S.bidHighest : (S.bid ? S.bid.score : 0);
      tip = '<div style="text-align:center;font-size:11px;color:var(--sub);margin-bottom:6px;width:100%">当前最高 <b style="color:var(--gold)">' +
        hi + ' 分</b> · 只能叫更高的分</div>';
    }
    return '<div class="bidwrap" style="flex-wrap:wrap">' + tip + b + '</div>';
  }
  function waitTxt(t) {
    return '<div class="acts waitrow"><div class="btn ghost waitline">' + t + '</div></div>';
  }

  /* ---------------- 操作 ---------------- */
  function play() {
    autoPlay = false;                     // 手动操作 → 立刻解除托管
    if (!canPlay()) { Sfx.warn(); return toast('这手牌打不过上家'); }
    var cs = selectedCards();
    var info = DDZ.parse(cs);
    // 出牌提示音（拍牌声） + 语音播报 + 牌型音效
    Sfx.cardDrop(!!(info && (info.type === 'bomb' || info.type === 'rocket')));
    if (info) Sfx.announce(info, cs);
    if (info && (info.type === 'bomb' || info.type === 'rocket')) shake();
    sel = {};
    myAct = { k: 'play', cards: cs.slice(), t: Date.now() };
    Net.send({ t: 'game:play', ids: cs.map(function (c) { return c.id; }) });
  }
  function pass() {
    autoPlay = false;                     // 手动操作 → 立刻解除托管
    var need = (S.last && S.last.by !== mySeat) ? S.last.info : null;
    if (!need) { toast('你是先手，必须出牌'); return; }
    Sfx.pass();
    /* v40：走统一播报出口，会清掉排队中的上一家牌型语音 */
    if (App.settings().voice) Sfx.announce({ type: 'pass' });
    sel = {};
    myAct = { k: 'pass', t: Date.now() };
    Net.send({ t: 'game:play', ids: [] });
  }
  function hint() {
    var need = (S.last && S.last.by !== mySeat) ? S.last.info : null;
    var key = (S.counts.join(',') + '|' + (need ? need.type + need.main + need.len : 'free') + '|' + S.hand.length);
    if (key !== lastHintKey) { lastHintKey = key; hintCycle = 0; }
    var h = DDZ.hint(S.hand, need, { cycle: hintCycle, urgent: urgentNow() });
    if (!h) {
      /* 关键：以前这里会「顺手替玩家过牌」，手上明明有能压的牌（引擎漏枚举
         四带二 / 飞机带翅膀）时就被自动过了，等于白丢一轮。
         现在只提示，绝不代劳；要过牌请自己点「不出」。 */
      toast(need ? '没有能压过的牌，可点「不出」' : '没有可出的牌');
      Sfx.warn();
      hintCycle = 0;
      sel = {}; renderHand(); updateActions();
      return;
    }
    hintCycle++;
    sel = {}; h.ids.forEach(function (i) { sel[i] = 1; });
    Sfx.tap(); renderHand(); updateActions();
    var nm = DDZ.speak(h.info);
    if (nm) toast('建议：' + nm);
  }
  var lastLocalBid = { t: 0, seat: -1 };
  function bid(act) {
    /* v45：界面传的是对象 {type:'bid',score:n} / {type:'pass'} / {type:'grab'}。
       以前用 Number(act) 取分数，对象会变成 NaN → 本地一律念成「不叫」。 */
    var a = (act && typeof act === 'object') ? act
      : (act === 'grab' ? { type: 'grab' }
        : (act === 'nograb' ? { type: 'pass' }
          : (Number(act) > 0 ? { type: 'bid', score: Number(act) } : { type: 'pass' })));
    /* v82：叫分制统一校验严格递增；减牌走自己的选项校验 */
    if (a.type === 'bid' && S && !S.cutMode) {
      var hi = (S.bidHighest != null) ? S.bidHighest : (S.bid ? S.bid.score : 0);
      var sc = Number(a.score) || 0;
      if (!(sc > hi && sc <= 3)) {
        Sfx.warn();
        toast('只能叫比当前最高 ' + hi + ' 分更高的分');
        return;
      }
    }
    lastLocalBid = { t: Date.now(), seat: mySeat };
    var n = (a.type === 'grab') ? 3 : (a.type === 'bid' ? (Number(a.score) || 0) : 0);
    if (S && S.cutMode) {
      /* 减牌：一次性完成音效 + 「减 N 张 / 不叫」语音，不再叠加第二句 */
      Sfx.cut(a.type === 'cut' ? (Number(a.count) || 0) : 0);
    } else {
      Sfx.bid(n);
      /* 叫分语音播报：以前只有音效没有语音，光听声音不知道叫了几分 */
      if (App.settings().voice) {
        var txt = (a.type === 'grab') ? '抢地主' : (a.type === 'nograb' ? '不抢' : (n ? ('叫' + n + '分') : '不叫'));
        Sfx.speak(txt);
      }
    }
    /* v108：我方叫分也只留出牌区一个金框标，不再闪大字 */
    myAct = (S && S.cutMode)
      ? { k: (n ? 'cut' : 'nocut'), txt: n ? ('减 ' + n + ' 张') : '不叫', t: Date.now() }
      : (n || a.type === 'grab')
        ? { k: 'bid', txt: (a.type === 'grab' ? '抢地主' : ('叫 ' + n + ' 分')), t: Date.now() }
        : { k: 'nobid', t: Date.now() };
    Net.send({ t: 'game:bid', act: a });
  }
  /* 认输：右上角常驻（竖屏按钮左边），只在牌局进行中显示，
     不再每轮出牌都弹一次占地方。 */
  function renderResignBtn() {
    /* 认输放到顶部栏，金币左侧、与金币同一行 —— 不再压住右侧玩家的昵称 */
    var host = document.getElementById('topbar');
    if (!host) return;
    var b = document.getElementById('btn-resign');
    var show = !!(S && (S.phase === 'play' || S.phase === 'bid' || S.phase === 'double'));
    if (!b) {
      b = document.createElement('button');
      b.id = 'btn-resign'; b.className = 'resignbtn';
      b.textContent = '认输';
      b.onclick = function () { App.confirm('确定认输吗？', '认输将直接判负', function () { Net.send({ t: 'game:resign' }); }); };
      var coin = host.querySelector('.coin');
      if (coin) host.insertBefore(b, coin); else host.appendChild(b);
    }
    b.classList.toggle('hidden', !show);
  }
  function resign() { App.confirm('确定认输吗？', '认输将直接判负', function () { Net.send({ t: 'game:resign' }); }); }
  function leave() { Net.send({ t: 'room:leave' }); App.go('home'); toast('已离开房间'); }
  /* 邀请在线好友：弹出选择框，列出真人玩家（在线的排前面），可多选。
     「全部邀请」仍然默认补机器人（fillAll 行为不变）。 */
  function addBot() { openInvitePicker(); }

  function openInvitePicker() {
    Net.send({ t: 'lobby' });                       // 先刷新名单
    var list = roster.filter(function (x) { return x && x.uid; });
    var free = 0;
    if (myRoom) free = myRoom.seats.filter(function (x) { return !x; }).length
                     + myRoom.seats.filter(function (x) { return x && x.bot; }).length;
    if (!free) free = 1;
    var picked = {};
    var box = document.createElement('div');
    box.className = 'modal';
    box.id = 'invite-picker';
    function rowHTMLOf(u) {
      var on = !!u.online;
      return '<div class="iu' + (on ? '' : ' off') + '" data-uid="' + u.uid + '">' +
        '<div class="a">' + (u.avatar && u.avatar.face != null ? '' : '🙂') + '</div>' +
        '<div class="n">' + esc(u.nick || '玩家') + '</div>' +
        '<div class="tag">' + (on ? '在线' : '离线') + '</div>' +
        '<div class="ck"></div></div>';
    }
    var body = list.length
      ? list.map(rowHTMLOf).join('')
      : '<div style="text-align:center;color:var(--sub);font-size:12px;padding:18px 0">' +
        '暂无其他真人玩家<br><span style="font-size:11px;opacity:.7">可以先用「全部邀请」凑机器人开局</span></div>';
    box.innerHTML = '<div class="box" style="max-width:340px">' +
      '<h3>邀请在线好友</h3>' +
      '<p style="margin-bottom:8px">选择要邀请的真人玩家（可多选，最多 ' + free + ' 位）<br>' +
      '<span style="font-size:11px;opacity:.75">离线的也会收到邀请卡片，上线后可直接进入</span></p>' +
      '<div class="invite-list" id="ip-list" style="max-height:46vh;overflow-y:auto;-webkit-overflow-scrolling:touch">' +
      body + '</div>' +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn ghost" id="ip-cancel">取消</button>' +
      '<button class="btn" id="ip-bot">全部邀请</button>' +
      '<button class="btn jade" id="ip-ok">邀请</button></div></div>';
    document.body.appendChild(box);

    function close() { box.remove(); }
    box.querySelector('#ip-cancel').onclick = close;
    box.querySelector('#ip-bot').onclick = function () { close(); fillAll(); };
    box.querySelector('#ip-ok').onclick = function () {
      var uids = Object.keys(picked);
      close();
      if (!uids.length) { toast('还没有选择好友'); return; }
      Net.send({ t: 'room:invitemany', gid: gid, tos: uids });
      toast('已发出 ' + uids.length + ' 条邀请');
    };
    box.querySelectorAll('.iu').forEach(function (el) {
      el.onclick = function () {
        var uid = el.dataset.uid;
        if (picked[uid]) { delete picked[uid]; el.classList.remove('sel'); }
        else {
          if (Object.keys(picked).length >= free) { toast('最多邀请 ' + free + ' 位'); return; }
          picked[uid] = 1; el.classList.add('sel');
        }
        Sfx.click();
      };
    });
    box.onclick = function (e) { if (e.target === box) close(); };
  }
  function fillAll() {
    var n = myRoom ? myRoom.n : 3;   /* v81：默认三人 */
    var filled = myRoom ? myRoom.seats.filter(Boolean).length : 1;
    /* auto:false → 只补位，不自动开局，等房主点「开始游戏」 */
    for (var i = 0; i < n - filled; i++) Net.send({ t: 'room:joinbot', gid: gid, auto: false });
  }
  /* 房主手动开局 */
  function startNow() {
    if (!gid) return;
    Net.send({ t: 'room:start', gid: gid });
  }
  function kickBot() { Net.send({ t: 'room:kickbot', gid: gid }); }
  function rematch() { Net.send({ t: 'game:rematch' }); over = false; dealAnim = true; }
  function backHome() { App.go('home'); }
  function shake() {
    var t = document.getElementById('page-play');
    t.classList.add('shake'); setTimeout(function () { t.classList.remove('shake'); }, 420);
  }

  function startBidTimer() {
    clearInterval(timer);
    if (!S || S.phase !== 'bid' || S.bidTurn !== mySeat) return;
    /* 叫分默认 8 秒：超时一律「不叫」 */
    var leftBid = 8;
    timer = setInterval(function () {
      leftBid--;
      if (leftBid > 0) return;
      clearInterval(timer);
      if (!S || S.phase !== 'bid' || S.bidTurn !== mySeat) return;
      Net.send({ t: 'game:bid', act: { type: 'pass' } });
      toast(S.cutMode ? '超时未竞叫，默认不叫' : '超时未叫分，默认不叫');
    }, 1000);
  }

  /* v121c 真 bug 修复：原来每次状态刷新都调用 startTimer()，
     开头无条件 left = 30，且 setInterval 里只 left-- 从不重画 DOM，
     所以圆圈永远显示 30。现在：
       ① 用 timerSig 记住「本局 + 当前回合」，只有轮次/换局变化才重置 30；
       ② 每秒直接把新秒数写进 .clock b，不整页重绘；
       ③ 整页 render 时 clockHTML 读的也是同一个 left，重绘后数字不跳回 30。 */
  var timerSig = '';
  function paintClock(v) {
    try {
      var els = document.querySelectorAll('#page-play .clock b');
      for (var i = 0; i < els.length; i++) els[i].textContent = String(v);
    } catch (e) { }
  }
  function startTimer() {
    if (!S || S.phase !== 'play') {
      clearInterval(timer); timer = null; timerSig = ''; return;
    }
    var sig = (gid || '') + ':' + S.turn + ':' + S.phase;
    if (sig === timerSig && timer) { paintClock(left); return; }
    timerSig = sig;
    clearInterval(timer);
    /* 出牌默认 30 秒 */
    left = 30;
    paintClock(30);
    timer = setInterval(function () {
      left--;
      if (left > 0) { paintClock(left); return; }
      clearInterval(timer); timer = null;
      /* 只有轮到「我」时超时才自动出牌；别人回合超时交给服务端判。 */
      if (!S || S.phase !== 'play' || S.turn !== mySeat) return;
      var need = (S.last && S.last.by !== mySeat) ? S.last.info : null;
      /* 第一次超时：默认「不出」（先手则出最小的一手）。
         之后本局进入机器人托管，直到玩家自己再动手出牌。 */
      if (!autoPlay) {
        autoPlay = true;
        if (need) { toast('超时，默认不出'); Net.send({ t: 'game:play', ids: [] }); }
        else {
          var h0 = DDZ.hint(S.hand, null, { urgent: urgentNow() });
          Net.send({ t: 'game:play', ids: h0 ? h0.ids : [] }); sel = {};
        }
        return;
      }
      /* 托管中：由机器人按牌型自动出牌 */
      var h = (need ? DDZ.hint(S.hand, need, { urgent: urgentNow() })
                    : DDZ.hint(S.hand, null, { urgent: urgentNow() }));
      if (need && !h) { Net.send({ t: 'game:play', ids: [] }); }
      else { Net.send({ t: 'game:play', ids: h ? h.ids : [] }); sel = {}; }
    }, 1000);
  }

  /* ---------------- 房间内聊天（文字 / 表情 / 快捷语 / 短语音） ---------------- */
  /* 快捷语：点一下发出去，除了显示文字还会把这句话念出来 */
  var QUICK = ['快点儿吧，我等的花儿都谢了', '你的牌打得也太好了', '不要走，决战到天亮',
    '别走开，马上回来', '合作愉快', '这把稳了', '好牌，佩服', '你是我的偶像'];
  var tcOutside = null;
  function toggleTableChat() {
    var el = document.getElementById('tchat');
    if (!el) { renderTableChat(); el = document.getElementById('tchat'); if (!el) return; }
    tcOpen = !tcOpen;
    el.classList.toggle('hidden', !tcOpen);
    /* v94：inline !important 优先级高于任何样式表规则 —— 即使手机上残留
       旧版 app.css（无条件 display:flex!important），也压不过这里，
       空面板绝不会被画成一条带边框的深色横带。 */
    try { el.style.setProperty('display', tcOpen ? 'flex' : 'none', 'important'); } catch (e) { }
    if (tcOpen) {
      renderTableChat();
      setTimeout(function () {
        var i = document.getElementById('tc-in');
        if (i) { try { i.focus(); } catch (x) { } }
      }, 60);
      /* 点面板以外的空白处自动收起（含快捷语面板外的区域） */
      if (!tcOutside) {
        tcOutside = function (e) {
          var box = document.getElementById('tchat');
          if (!box || box.classList.contains('hidden')) return;
          if (box.contains(e.target)) return;
          if (e.target && e.target.closest && e.target.closest('#btn-table-chat')) return;
          toggleTableChat();
        };
        setTimeout(function () { document.addEventListener('pointerdown', tcOutside, true); }, 80);
      }
    } else {
      /* v94：点面板外空白收起时也要清空，否则残留 DOM 配合旧 CSS 又会画出横带 */
      var box = document.getElementById('tchat');
      if (box) { try { box.innerHTML = ''; } catch (e) { } }
      if (tcOutside) {
        document.removeEventListener('pointerdown', tcOutside, true);
        tcOutside = null;
      }
    }
  }
  function closeTableChat(hard) {
    tcOpen = false;
    var el = document.getElementById('tchat');
    if (el) {
      el.classList.add('hidden');
      try { el.style.setProperty('display', 'none', 'important'); } catch (e) { }
      /* v94：清空内容，让 CSS 的 :empty 规则也能兜底。
         下次点开 toggleTableChat() 会重新 renderTableChat() 建回来。 */
      try { el.innerHTML = ''; } catch (e) { }
    }
  }
  function renderTableChat() {
    var el = document.getElementById('tchat'); if (!el) return;
    var mine = App.me().uid;
    el.innerHTML =
      '<div class="tc-hd">房间聊天<div class="x" id="tc-x">✕</div></div>' +
      '<div class="tc-msgs" id="tc-msgs"></div>' +
      '<div class="tc-quick" id="tc-quick">' +
      QUICK.map(function (q, i) { return '<button data-q="' + i + '">' + q + '</button>'; }).join('') +
      '</div>' +
      /* 文字面板只留「输入框 + 发送」：短语音和表情各自有独立入口（🎤 / 😀），
         面板里再塞一遍既占地方又容易误触。 */
      '<div class="tc-bar">' +
      '<input id="tc-in" placeholder="说点什么…" inputmode="text" enterkeyhint="send">' +
      '<div class="ic send" id="tc-send">➤</div>' +
      '</div>';
    el.querySelector('#tc-x').onclick = toggleTableChat;
    el.querySelector('#tc-send').onclick = tcSendText;
    /* v121 第十五轮：IME 选词期 Enter 不得当成发送（与主聊天同口径） */
    (function () {
      var ti = el.querySelector('#tc-in'), composing = false;
      ti.addEventListener('compositionstart', function () { composing = true; });
      ti.addEventListener('compositionend', function () { setTimeout(function () { composing = false; }, 0); });
      ti.addEventListener('keydown', function (e) {
        if (composing || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); tcSendText(); }
      });
    })();
    el.querySelectorAll('[data-q]').forEach(function (b) {
      b.onclick = function () {
        var txt = QUICK[+b.dataset.q] || '';
        /* 快捷语：显示文字 + 同时用语音念出来，对方听到也看到 */
        tcSend({ kind: 'text', text: txt, quick: true, voice: txt });
        Sfx.send();
        try { Sfx.speak(txt); } catch (e) { }
        floatSay('我', txt, 'quick');
      };
    });
    bindTcVoice(el.querySelector('#tc-voice'));
    renderTcMsgs();
  }
  function renderTcMsgs() {
    var box = document.getElementById('tc-msgs'); if (!box) return;
    var mine = App.me().uid;
    box.innerHTML = tcMsgs.map(function (m) {
      var body = m.kind === 'sticker' ? '<div class="st">' + (m.emoji || '🙂') + '</div>'
        : m.kind === 'voice' ? '<span data-v="' + Net.abs(m.url) + '">▶ 语音 ' + (m.dur || 0) + '″</span>'
          : esc(m.text);
      return '<div class="m' + (m.from === mine ? ' me' : '') + '"><b>' + esc(m.nick || '玩家') + '：</b>' + body + '</div>';
    }).join('') || '<div class="empty" style="padding:14px;font-size:11px">还没有人说话</div>';
    box.querySelectorAll('[data-v]').forEach(function (b) {
      b.onclick = function () { new Audio(b.dataset.v).play(); };
    });
    box.scrollTop = box.scrollHeight;
  }
  function tcSend(msg) { Net.send({ t: 'room:chat', msg: msg }); }
  /* 发表情后表情栏自动收起 */
  function tcSendSticker(emoji, panel) {
    if (tcSendSticker._lock) return;          // 防止一次点击发两条
    tcSendSticker._lock = true;
    setTimeout(function () { tcSendSticker._lock = false; }, 350);
    tcSend({ kind: 'sticker', emoji: emoji });
    Sfx.send();
    if (panel) panel.classList.add('hidden');
    var p2 = document.getElementById('tc-emoji');
    if (p2) p2.classList.add('hidden');
  }
  function tcSendText() {
    var el = document.getElementById('tc-in'); if (!el) return;
    var v = el.value.trim(); if (!v) return;
    el.value = ''; tcSend({ kind: 'text', text: v }); Sfx.send();
    /* 自己发的文字也在牌桌飘一次（服务端回显不再重复） */
    floatSay('我', v, 'text');
    /* 发完自动收起：不用再手动点 ✕，也不挡着看牌 */
    if (tcOpen) toggleTableChat();
  }
  /* 自动播放收到的短语音：牌桌上不用再手动点播放 */
  var voiceQueue = [], voicePlaying = false;
  function autoPlayVoice(url) {
    if (!url) return;
    voiceQueue.push(url);
    pumpVoice();
  }
  function pumpVoice() {
    if (voicePlaying || !voiceQueue.length) return;
    var url = voiceQueue.shift();
    voicePlaying = true;
    var a = null;
    try { a = new Audio(Net.abs(url)); } catch (e) { voicePlaying = false; return; }
    a.onended = function () { voicePlaying = false; pumpVoice(); };
    a.onerror = function () { voicePlaying = false; pumpVoice(); };
    var p = a.play();
    if (p && p.catch) p.catch(function () { voicePlaying = false; pumpVoice(); });
  }

  function onTableChat(m) {
    var mm = m.msg || {};
    /* 取自己的 uid 做「是不是我发的」判断；未登录/异常时兜空，不能让整条消息处理挂掉 */
    var myUid = '';
    try { var me = App.me(); if (me) myUid = me.uid || ''; } catch (e) { myUid = ''; }
    /* 短语音不再进聊天框：直接在房间里播出来，不占画面 */
    if (mm.kind === 'voice') {
      Sfx.msg();
      /* v40：自己发的短语音不再本机重播（回声）；只有对方才自动播放 */
      if (mm.from !== myUid) {
        if (mm.url) autoPlayVoice(Net.abs(mm.url));
        floatSay(mm.nick || '对手', '🎤 语音', 'voice');
      } else { App.toast('短语音已发送'); }
      return;
    }
    tcMsgs.push(mm); if (tcMsgs.length > 200) tcMsgs.shift();
    var badge = document.getElementById('btn-table-chat');
    if (badge && !tcOpen) { badge.classList.add('new'); setTimeout(function () { badge.classList.remove('new'); }, 2600); }
    renderTcMsgs(); Sfx.msg();
    /* 文字 / 表情 / 快捷语：对方不用点开聊天框，直接在屏幕右半边飘出来看 */
    /* 自己发的文字也要在牌桌飘出来：以前只飘对方的，发完像没发出去 */
    var isMine = String(mm.from || '') === String(myUid || '');
    /* v40：自己发的在发送入口已本地飘一次，服务端回显只入聊天框，不再重复飘屏。
       以前快捷语/表情/文字都显示两条，根因就是本地 + 回显各一次。 */
    if (!isMine) {
      if (mm.kind === 'sticker') {
        /* v51 真凶：发送方发的是 url，这里以前只读 mm.emoji，
           拿不到就兜底成 🙂 —— 于是动态表情永远显示一个默认图。 */
        var su = String(mm.url || '');
        if (/^(\/|https?:|data:|blob:)/i.test(su)) showBigSticker(su, mm.nick || '对手');
        else floatSay(mm.nick || '对手', mm.emoji || mm.text || '🙂', 'sticker');
      }
      else if (mm.quick) floatSay(mm.nick || '对手', mm.text, 'quick', mm.voice);
      else floatSay(mm.nick || '对手', mm.text || '', 'text');
    }
  }

  /* ---------- v52：叫分 / 加倍大字标（按玩家方位） ----------
     v51 把它固定在屏幕正中，三个人叫分全叠一处，分不清是谁叫的。
     现在按座位换算成 左 / 右 / 我 三个区，位置跟各家「出的牌 / 过」一致，
     上面再挂一行昵称，谁叫的分一眼就清楚。 */
  var bigActTimer = null, lastBigSig = '', lastBigT = 0;
  function seatZone(i) {
    if (i == null || !S || !S.seats) return '';
    var n = S.seats.length;
    if (i === mySeat) return 'at-me';
    if (n === 2) return 'at-left';                 /* 两人局：对手在左、我在右 */
    var lI = (mySeat + 2) % 3, rI = (mySeat + 1) % 3;
    if (i === lI) return 'at-left';
    if (i === rI) return 'at-right';
    return 'at-me';
  }
  function seatNick(i) {
    try {
      var u = S && S.seats && S.seats[i];
      return u ? (u.nick || u.name || '') : '';
    } catch (e) { return ''; }
  }
  /* v54：叫分 / 加倍标必须落在该玩家「出牌区」里，跟「过」字同一位置，
     不再用固定百分比在屏幕正中另造一个位置。 */
  function actHost(zone, seatIdx) {
    var n = S && S.seats ? S.seats.length : 3;
    var sel;
    if (zone === 'at-left') sel = '#seat-left .pcards';
    else if (zone === 'at-right') sel = '#seat-right .pcards';
    else if (n === 2) sel = '#seat-right .pcards';   /* 两人局我的出牌区在右侧 */
    else sel = '#my-played .pcards';
    var el = document.querySelector(sel);
    if (!el) el = document.querySelector(sel.replace(' .pcards', ''));
    return el;
  }
  /* 三点线性反推：#app 可能被整体缩放/旋转（原生锁方向失败时），
     不能用简单 scale 换算。分别把 left/top 置 0 / +100 量三次，
     解出局部 (left,top) → 屏幕坐标的 2×2 变换，再把大字标中心
     精确对到出牌区中心。transform 里的 translate(-50%,-50%) 保证
     盒中心正好落在 (left,top) 点上。 */
  function placeBigAt(el, host) {
    if (!el || !host) return false;
    try {
      var hr = host.getBoundingClientRect();
      var cx = hr.left + hr.width / 2, cy = hr.top + hr.height / 2;
      el.style.setProperty('left', '0px', 'important');
      el.style.setProperty('top', '0px', 'important');
      var a0 = el.getBoundingClientRect();
      el.style.setProperty('left', '100px', 'important');
      var b0 = el.getBoundingClientRect();
      el.style.setProperty('left', '0px', 'important');
      el.style.setProperty('top', '100px', 'important');
      var c0 = el.getBoundingClientRect();
      var ax = (b0.left - a0.left) / 100, ay = (b0.top - a0.top) / 100;
      var bx = (c0.left - a0.left) / 100, by = (c0.top - a0.top) / 100;
      var det = ax * by - ay * bx;
      if (!isFinite(det) || Math.abs(det) < 0.000001) {
        el.style.removeProperty('left'); el.style.removeProperty('top');
        return false;
      }
      var ox = a0.left + a0.width / 2, oy = a0.top + a0.height / 2;
      var L = ((cx - ox) * by - (cy - oy) * bx) / det;
      var T = ((cy - oy) * ax - (cx - ox) * ay) / det;
      if (!isFinite(L) || !isFinite(T)) return false;
      el.style.setProperty('left', Math.round(L) + 'px', 'important');
      el.style.setProperty('top', Math.round(T) + 'px', 'important');
      return true;
    } catch (e) { return false; }
  }
  function flashBigAct(text, kind, seatIdx) {
    try {
      var el = document.getElementById('big-act');
      if (!el) return;
      var zone = seatZone(seatIdx);
      /* 服务端 bidActs 与本地推断可能同时命中同一次动作，400ms 内同人同词只闪一次 */
      var sig = (text || '') + '|' + zone;
      if (sig === lastBigSig && Date.now() - lastBigT < 400) return;
      lastBigSig = sig; lastBigT = Date.now();
      el.className = 'big-act' + (kind ? ' ' + kind : '') + (zone ? ' ' + zone : '');
      /* v55：不再另造昵称胶囊，叫分阶段直接复用座位上的 .nm */
      el.innerHTML = '<span class="ba-txt">' + esc(text || '') + '</span>';
      var host = actHost(zone, seatIdx);
      placeBigAt(el, host);
      void el.offsetWidth;
      el.classList.add('on');
      /* 座位/出牌区可能在本次渲染中刚被重建，下一帧按最终布局复测一次 */
      try {
        requestAnimationFrame(function () { placeBigAt(el, actHost(zone, seatIdx)); });
      } catch (e) { }
      clearTimeout(bigActTimer);
      bigActTimer = setTimeout(function () { el.classList.remove('on'); }, 1300);
    } catch (e) { }
  }
  /* ---------- v51：动态表情大图 ----------
     以前走 floatSay：3200ms 淡出、3900ms 移除，且地址没补全 →
     显示的是默认图、几秒就消失、只有 30px 看不清细节。 */
  var bigStkTimer = null, bigStkOutTimer = null;
  /* v61：关掉大表情必须能随时手动触发，且不能让触摸穿透到牌桌误选牌 */
  function hideBigSticker() {
    clearTimeout(bigStkTimer); clearTimeout(bigStkOutTimer);
    var b = document.getElementById('big-sticker');
    if (b) { b.classList.add('hidden'); b.classList.remove('out'); }
  }
  function quickHideBig(e) {
    if (e && e.preventDefault) e.preventDefault();   /* 不让这次触摸穿透到牌桌 */
    hideBigSticker();
  }
  /* v62：按文件头嗅探真实图片类型。服务端表情上传时 mime 常为空、
     文件名又没后缀（如 1badb5a8...），/api/file 只能回 application/octet-stream，
     部分 WebView 会直接拒绝渲染 <img> —— 这正是「表情加载失败」的高发原因。 */
  function sniffMime(buf) {
    try {
      var b = new Uint8Array(buf), h = '';
      for (var i = 0; i < Math.min(12, b.length); i++) {
        var s = b[i].toString(16); h += (s.length < 2 ? '0' : '') + s;
      }
      if (/^474946383(961|761)/.test(h)) return 'image/gif';
      if (/^89504e470d0a1a0a/.test(h)) return 'image/png';
      if (/^ffd8ff/.test(h)) return 'image/jpeg';
      if (/^52494646/.test(h) && h.slice(16, 24) === '57454250') return 'image/webp';
      if (/^424d/.test(h)) return 'image/bmp';
      if (/^3c737667/i.test(h) || /^3c3f786d/i.test(h)) return 'image/svg+xml';
    } catch (e) { }
    return '';
  }
  function showBigSticker(url, nick) {
    try {
      var box = document.getElementById('big-sticker');
      if (!box) return;
      clearTimeout(bigStkTimer); clearTimeout(bigStkOutTimer);   /* v73：先清旧计时 */
      var u = (window.Stickers && Stickers.imgUrl) ? Stickers.imgUrl(url || '') : (url || '');
      if (!u) u = String(url || '');
      /* v59：WebView 里 Net.abs 可能补成 localhost → 图片必然破。统一换成真实服务器地址 */
      var srvBase = (window.APP_SERVER || '').replace(/\/$/, '');
      /* v73：原生私有缓存的本地服务地址不能被当成 localhost 旧地址重写，
         否则 /__ddz__/xxx 会被拼到服务器上 → 必 404 → 「图片地址打不开」。 */
      var isLocalCache = /^https?:\/\/127\.0\.0\.1(:\d+)?\/__ddz__\//i.test(u);
      if (!isLocalCache && srvBase && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(u))
        u = srvBase + u.replace(/^https?:\/\/[^/]+/i, '');
      /* v62：同 origin 的 /api/file/... 改走相对路径，避开 WebView 里
         APP_SERVER 注入成旧地址 / 代理解析差异导致的 404。不同源时保持绝对地址。 */
      try {
        var au = new URL(u, location.href);
        if (au.origin === location.origin && /^\/api\/file\//.test(au.pathname))
          u = au.pathname + au.search;
      } catch (e) { }
      if (!u) return;
      /* v121 第十七轮（用户定夺）：屏幕上只显示动态表情本身 ——
         昵称、关闭 ×、「点任意处关闭」提示全部不再生成；卡片底色/边框/阴影
         在 app.css 第十七轮层去掉。点任意处关闭 + 3 秒淡出仍是 v61 口径。 */
      box.innerHTML = '<div class="bs-card"><img alt=""></div>';
      /* v121 第十七轮顺带修：renderSrc() 开头有「hidden 就 return」的保护，
         而下面 data:/blob:/本地缓存命中这三条是【同步】调用 renderSrc 的。
         以前 remove('hidden') 放在函数最后，导致这三条分支的 img.src 根本没被
         设置（缓存命中的表情 / 本地导入的 blob 表情显示空白）。服务器 fetch 分支
         是异步的，等回调回来时 hidden 已移除，所以一直正常、掩盖了这个问题。
         现在在 renderSrc 之前就移除，异步分支中途被用户点关仍由回调里的
         hidden 判断拦住，不会「关了又冒出来」。 */
      box.classList.remove('hidden');
      box.classList.remove('out');
      var img = box.querySelector('img');
      var failed = false;
      function fail(msg) {
        if (failed || !img || !img.parentNode) return;
        failed = true;
        img.style.display = 'none';
        /* 加载失败仍给一行无底色小字，否则「什么都不出现」用户无从排查 */
        var t = document.createElement('span');
        t.className = 'bs-err';
        t.textContent = '表情加载失败：' + msg;
        img.parentNode.insertBefore(t, img.nextSibling);
      }
      /* v62：先 fetch 原始字节 → 按魔数重建带正确 type 的 Blob → objectURL。
         这样 GIF/APNG/WebP 动图能播，且完全不依赖服务端 Content-Type。
         fetch 不可用（老 WebView 的 data:/blob:）时回退到直连 <img src>。 */
      function direct(reason) {
        img.onload = function () { img.__ok = 1; startTimer(); };
        img.onerror = function () { fail(reason || '图片地址打不开'); };
        img.src = u;
      }
      /* ---------- v73：恢复「字节 → 魔数 → 带 type 的 Blob → objectURL」主路径 ----------
         v72 把主路径改回 img.src=直链，服务端 /api/file 对 mime 为空的表情常回
         application/octet-stream，WebView 直接拒绝渲染 → 「图片地址打不开」。
         现在：缓存命中同步出图；未命中立即 fetch 字节、按魔数重建 Blob，
         几百毫秒内出图，绝不依赖 Content-Type；两次都失败才明确报错。
         本地私有缓存地址（127.0.0.1/__ddz__）原样放行。 */
      var shownAt = Date.now();
      function startTimer() {
        clearTimeout(bigStkTimer); clearTimeout(bigStkOutTimer);
        bigStkTimer = setTimeout(function () {
          box.classList.add('out');
          bigStkOutTimer = setTimeout(hideBigSticker, 300);
        }, 3000);
      }
      function renderSrc(src, finalFallback) {
        if (box.classList.contains('hidden')) return;
        img.onerror = function () {
          if (finalFallback) { fail(finalFallback); return; }
          img.onerror = null; direct('图片地址打不开');
        };
        img.onload = function () { img.__ok = 1; startTimer(); };
        img.src = src;
      }
      var hit = null;
      try { hit = (window.MediaCache && MediaCache.get) ? MediaCache.get(u) : null; } catch (e) { }
      if (hit) { renderSrc(hit, null); }
      else if (/^(data|blob):/i.test(u)) { renderSrc(u, null); }
      else {
        /* 先给一个占位，避免大图整块空白 */
        fetch(u, { credentials: 'same-origin' })
          .then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.arrayBuffer();
          })
          .then(function (buf) {
            if (box.classList.contains('hidden')) return;
            var type = sniffMime(buf) || 'image/png';
            var ou = URL.createObjectURL(new Blob([buf], { type: type }));
            renderSrc(ou, null);
            /* 后台补一份私有缓存，下次同步出图 */
            try { if (window.MediaCache && MediaCache.prefetch) MediaCache.prefetch(u); } catch (e) { }
          })
          ['catch'](function (e) {
            /* v94：fetch 404 后再把同一个地址塞给 <img> 必然又 404，用户只会看到
               「表情加载失败：HTTP 404」。先找本地私有缓存，再用原始 url 兜底，
               最后给一句能看懂的话。 */
            var retry = null;
            try { retry = (window.MediaCache && MediaCache.get) ? MediaCache.get(u) : null; } catch (e2) { }
            if (retry) { renderSrc(retry, '表情文件已失效'); return; }
            var raw = String(url || '');
            if (raw && raw !== u && window.Stickers && Stickers.validUrl && Stickers.validUrl(raw)) {
              img.onerror = function () { fail('表情文件已失效'); };
              img.onload = function () { img.__ok = 1; startTimer(); };
              img.src = Stickers.imgUrl(raw);
              return;
            }
            fail('表情文件已失效（服务器无此文件）');
          });
      }
      /* hidden / out 已在上面 renderSrc 之前移除（第十七轮顺序修复） */
      /* v73：这里不能再 clearTimeout —— renderSrc 里 onload 可能已启动 3 秒计时。
         只在 1.2 秒仍没 load 时兜底启动一次，避免大图永远挂着。 */
      setTimeout(function () { if (!img.__ok) startTimer(); }, 1200);
      /* v61：整屏可点，touchstart / pointerdown 立即关并 preventDefault，
         不等动画、不穿透到牌桌；click 兜底。每次显示覆盖 on*，不累积监听器。 */
      box.onclick = hideBigSticker;
      if (!box.__v61Bound) {
        box.__v61Bound = 1;
        ['pointerdown', 'touchstart', 'mousedown'].forEach(function (t) {
          box.addEventListener(t, quickHideBig, { passive: false });
        });
      }
    } catch (e) { }
  }

  /* ---------- 飘屏：对方发的文字/表情/快捷语直接在右半边显示 ---------- */
  var floatTimer = [];
  function floatSay(nick, text, kind, voiceUrl) {
    try {
      var layer = document.getElementById('float-layer');
      if (!layer) {
        layer = document.createElement('div');
        layer.id = 'float-layer'; layer.className = 'float-layer';
        var pg = document.getElementById('page-play');
        (pg || document.body).appendChild(layer);
      }
      var d = document.createElement('div');
      d.className = 'float-say' + (kind === 'sticker' ? ' big' : '');
      d.innerHTML = '<span class="fn">' + esc(nick) + '</span>' +
        '<span class="ft">' + (kind === 'sticker' ? text : esc(text)) + '</span>';
      layer.appendChild(d);
      // 快捷语带语音：文字飘出来的同时把话说出来
      if (voiceUrl) { try { Sfx.speak(voiceUrl); } catch (e) { } }
      var t1 = setTimeout(function () { d.classList.add('out'); }, 3200);
      var t2 = setTimeout(function () { d.remove(); }, 3900);
      floatTimer.push(t1, t2);
      while (layer.children.length > 4) layer.removeChild(layer.firstChild);
    } catch (e) { }
  }

  /* ---------- 快捷语按钮：点一下列出常用语，发出去带语音 ---------- */
  function toggleQuickPanel() {
    var old = document.getElementById('quick-panel');
    if (old) { old.remove(); return; }
    var p = document.createElement('div');
    p.id = 'quick-panel'; p.className = 'quick-panel';
    p.innerHTML = QUICK.map(function (t, i) {
      return '<button class="qk" data-i="' + i + '">' + esc(t) + '</button>';
    }).join('');
    document.getElementById('page-play').appendChild(p);
    /* 防重入：一次点击只发一条。
       以前 touch/click 双通道 + 面板未及时移除，会被触发两次，对方收到两条。 */
    p.querySelectorAll('.qk').forEach(function (b) {
      var sent = false;
      var fire = function (e) {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        if (sent) return; sent = true;
        var txt = QUICK[+b.dataset.i] || '';
        tcSend({ kind: 'text', text: txt, quick: true, voice: txt });
        try { Sfx.send(); } catch (x) { }
        /* 快捷语要念出来：语音开关没开时给个提示，避免「以为坏了」 */
        try {
          if (App.settings().voice) Sfx.speak(txt);
          else App.toast('出牌语音播报已关闭，可在「我的」里打开');
        } catch (x) { }
        floatSay('我', txt, 'quick');
        if (p.parentNode) p.remove();
      };
      b.onclick = fire;
    });
    setTimeout(function () { if (p.parentNode) p.remove(); }, 8000);
  }

  /* 快捷表情：与快捷语分开的独立入口，点一下直接发出去 */
  var QSTICK = ['😂', '👍', '👏', '😎', '😍', '😡', '😭', '🎉', '🙏', '🤔', '💪', '❤️',
    '🤣', '😊', '🥰', '😘', '😜', '🤪', '😏', '😢', '😱', '🤗', '👌', '✌️',
    '🔥', '💯', '🌹', '🍺', '⚡', '👀', '🤝', '😴'];
  /* 快捷表情面板：Emoji + 已导入的表情包（默认包排在最前）。
     动图按动图渲染预览，预览尺寸刻意做小（34px），避免占满牌桌。 */
  function stickPacks() {
    try {
      if (!window.Stickers || !Stickers.packs) return [];
      var ps = Stickers.packs.slice();
      var def = Stickers.defaultId || '';
      ps.sort(function (a, b) {
        if (a.id === def) return -1;
        if (b.id === def) return 1;
        return 0;
      });
      return ps;
    } catch (e) { return []; }
  }
  function toggleStickPanel() {
    var old = document.getElementById('stick-panel');
    if (old) { old.remove(); return; }
    var packs = stickPacks();
    var p = document.createElement('div');
    p.id = 'stick-panel'; p.className = 'quick-panel stick';
    var tabs = '<div class="sp-tabs">' +
      '<span class="sp-tab" data-p="">Emoji</span>' +
      packs.map(function (pk) {
        return '<span class="sp-tab" data-p="' + esc(pk.id) + '">' + esc((pk.name || '表情').slice(0, 6)) + '</span>';
      }).join('') + '</div>';
    var grid = document.createElement('div');
    grid.className = 'sp-grid';
    p.innerHTML = tabs;
    p.appendChild(grid);
    function show(pid) {
      p.querySelectorAll('.sp-tab').forEach(function (t) {
        t.classList.toggle('on', (t.dataset.p || '') === (pid || ''));
      });
      if (!pid) {
        grid.innerHTML = QSTICK.map(function (e, i) {
          return '<button class="sp-e" data-i="' + i + '">' + e + '</button>';
        }).join('');
        grid.querySelectorAll('.sp-e').forEach(function (b) {
          b.onclick = function () { sendOne(QSTICK[+b.dataset.i] || '🙂'); };
        });
        return;
      }
      var pk = null;
      packs.forEach(function (x) { if (x.id === pid) pk = x; });
      var items = (pk && pk.items) || [];
      grid.innerHTML = items.map(function (it, i) {
        return '<button class="sp-i" data-i="' + i + '" title="' + esc(it.name || '') + '">' +
          (window.Stickers && Stickers.cellImg
             ? Stickers.cellImg(Stickers.imgUrl(it.url), Stickers.capOf(it, i))
             : '<img src="' + esc(it.url) + '" alt="">') + '</button>';
      }).join('') || '<div style="font-size:11px;color:var(--sub);padding:8px">这个包还是空的</div>';
      grid.querySelectorAll('.sp-i').forEach(function (b) {
        b.onclick = function () { var it = items[+b.dataset.i]; if (it) sendSticker(it); };
      });
    }
    function sendOne(em) {
      tcSend({ kind: 'text', text: em, quick: true });
      Sfx.send(); floatSay('我', em, 'sticker'); p.remove();
    }
    function sendSticker(it) {
      tcSend({ kind: 'sticker', url: it.url, name: it.name || '', anim: !!it.anim, quick: true });
      Sfx.send();
      /* v51：动图用大图卡展示（地址统一补全），不再飘一个 30px 的小图几秒就没 */
      showBigSticker(it.url, '我');
      p.remove();
    }
    p.querySelectorAll('.sp-tab').forEach(function (t) {
      t.onclick = function () { show(t.dataset.p || ''); };
    });
    document.getElementById('page-play').appendChild(p);
    /* 默认打开「默认表情包」页：服务器上传一次，所有人的打牌面板直接就能点。
       没有包时才回落到 Emoji。 */
    show(packs.length ? packs[0].id : '');
    setTimeout(function () { if (p.parentNode) p.remove(); }, 8000);
  }

  /* 短语音（按住说话，松开发送，最长 15 秒）—— 原生录音优先 */
  function bindTcVoice(btn) {
    if (!btn) return;
    Rec.hold(btn, function (r) {
      App.toast('发送中…');
      Net.upload(r.file, 'voice', r.dur).then(function (up) {
        if (!up.err) tcSend({ kind: 'voice', url: up.url, dur: r.dur, name: r.file.name, size: r.file.size });
        else App.toast(up.err);
      });
    });
  }

  /* ---------------- v48：一局结束后的「剩牌展示」 ----------------
     先把各家最后剩的牌按打牌时的方位摆出来（左 / 右 / 我中下），
     昵称和身份徽标紧挨着牌；玩家手动点「查看结算」才出原来的结算框。
     服务端没更新（没有 allHands）时自动降级：直接弹结算框，不会卡住。 */
  function pickRest(m) {
    var src = null;
    if (m && m.allHands && m.allHands.length) src = m;
    else if (S && S.allHands && S.allHands.length) src = S;
    else if (lastRest && lastRest.hands && lastRest.hands.length) src = lastRest;
    if (!src) return null;
    return {
      hands: src.hands || src.allHands,
      seats: src.seats || (S && S.seats) || [],
      landlord: (src.landlord != null) ? src.landlord : (S ? S.landlord : -1),
      n: src.n || (S && S.n) || 2
    };
  }
  function restRole(i, lord) {
    if (lord == null || lord < 0) return '';
    return i === lord
      ? '<span class="rl lord">👑 地主</span>'
      : '<span class="rl farmer">🌾 农民</span>';
  }
  /* 牌逐张摊开、点数朝左上方露出；张数多时按 --rov 叠一点，仍可左右滑动看全 */
  function restRow(cards) {
    if (!cards || !cards.length) return '<div class="rv-empty">已出完 🎉</div>';
    var n = cards.length;
    var ovr = n <= 6 ? 0 : n <= 10 ? 0.28 : n <= 14 ? 0.40 : n <= 18 ? 0.50 : 0.58;
    return '<div class="rv-cards" style="--rov:' + ovr + '">' +
      cards.map(function (c) { return cardHTML(c, 'mini'); }).join('') + '</div>';
  }
  function restBlock(rest, i, side, mine) {
    var u = (rest.seats || [])[i] || {};
    var cards = rest.hands[i] || [];
    return '<div class="rv-block ' + side + (mine ? ' mine' : '') + '">' +
      '<div class="rv-head"><b>' + esc(shortName(u, '玩家')) + (mine ? '<i>（我）</i>' : '') + '</b>' +
      restRole(i, rest.landlord) + '<span class="rv-cnt">剩 ' + cards.length + ' 张</span></div>' +
      restRow(cards) + '</div>';
  }
  function showRest(rest, done) {
    var old = document.getElementById('rest-view'); if (old) old.remove();
    var me = mySeat, n = rest.n || 2, opps = [];
    /* 与打牌时完全一致：三人局 (me+2) 在左、(me+1) 在右；两人局对手在左 */
    if (n === 3) opps = [{ i: (me + 2) % 3 }, { i: (me + 1) % 3 }];
    else opps = [{ i: me === 0 ? 1 : 0 }];
    var left = opps[0] ? restBlock(rest, opps[0].i, 'left', false) : '';
    var right = opps[1] ? restBlock(rest, opps[1].i, 'right', false)
      : '<div class="rv-block right rv-ghost">双人局 · 仅一位对手</div>';
    var box = document.createElement('div');
    box.className = 'rest-view'; box.id = 'rest-view';
    box.innerHTML =
      '<div class="rv-top"><div class="rv-title">本局剩余手牌</div>' +
      '<div class="rv-sub">昵称与身份就在牌旁边 · 剩余牌逐张摊开</div></div>' +
      '<div class="rv-mid">' + left + right + '</div>' +
      '<div class="rv-bot">' + restBlock(rest, me, 'mine', true) + '</div>' +
      '<div class="rv-foot"><button class="btn jade" id="rv-close">查看结算 →</button></div>';
    document.body.appendChild(box);
    var fired = false;
    function close() {
      if (fired) return; fired = true;
      box.remove();
      try { done && done(); } catch (e) { }
    }
    box.querySelector('#rv-close').onclick = close;
    return close;
  }

  /* ---------------- 结算 ---------------- */
  function showResult(m) {
    /* v99 Q4=A：结算（含剩牌展示）弹框出现即停 BGM */
    try { if (window.App && App.setBgmPhase) App.setBgmPhase('over'); } catch (e) { }
    clearInterval(timer);
    var me = mySeat, r = m.result || {};
    var iWin;
    if (r.winnerSide) iWin = (r.winnerSide === 'landlord') ? (r.landlord === me) : (r.landlord !== me);
    else iWin = r.winner === me;
    Sfx[iWin ? 'win' : 'lose']();
    /* v48：先展示剩牌，关掉才弹结算 */
    var rest = pickRest(m);
    if (rest) { showRest(rest, function () { showResultBox(m, me, r, iWin); }); return; }
    showResultBox(m, me, r, iWin);
  }
  function showResultBox(m, me, r, iWin) {
    var txt = [];
    txt.push('你的身份：' + (r.landlord === me ? '地主' : '农民'));
    if ((m.n || 2) === 3) txt.push((r.winnerSide === 'landlord' ? '地主' : '农民') + '方获胜');
    if (r.letCount) txt.push('让牌 ' + r.letCount + ' 张');
    txt.push('炸弹 ' + (r.bombCount || 0) + ' 个');
    if (r.spring) txt.push('春天 ×2');
    if (r.antiSpring) txt.push('反春天 ×2');
    txt.push('总倍数 ×' + r.multiplier);
    // v64 金币：底分 10 × 倍数（不加倍每局 ±10）；地主在三人场输赢翻倍
    var d = lastResultMeta.coinDelta;
    var base = 10 * (r.multiplier || 1);
    if (!d) d = (iWin ? 1 : -1) * base * ((m.n || 2) === 3 && r.landlord === me ? 2 : 1);
    var coinLine = '<div class="coinline">' +
      '<span>金币</span>' +
      '<b class="' + (d >= 0 ? 'up' : 'down') + '">' + (d >= 0 ? '+' : '−') + Math.abs(d) + '</b>' +
      '<span class="sep">余额</span><b class="bal">' + (lastResultMeta.coins != null ? lastResultMeta.coins : '—') + '</b>' +
      '</div>';
    var box = document.createElement('div');
    box.className = 'result';
    box.innerHTML = '<div class="box">' +
      '<div class="big ' + (iWin ? 'win' : 'lose') + '">' + (iWin ? '🎉 你赢了' : '😢 你输了') + '</div>' +
      '<div style="font-size:12px;color:var(--sub);margin-top:2px">' + (iWin ? '+' : '-') + base + ' 积分</div>' +
      coinLine +
      '<div class="meta">' + txt.join('<br>') + '</div>' +
      '<div class="row"><button class="btn ghost" id="rs-home">返回大厅</button>' +
      '<button class="btn jade" id="rs-again">再来一局</button></div></div>';
    document.getElementById('page-play').appendChild(box);
    box.querySelector('#rs-again').onclick = function () { box.remove(); rematch(); };
    box.querySelector('#rs-home').onclick = function () { box.remove(); backHome(); };
    if (d < 0 && lastResultMeta.coins === 0) toast('金币已用完');
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function toast(t) { App.toast(t); }

  return {
    init: init, onRoom: onRoom, onGame: onGame, onResult: onResult, reset: reset, setFace: setFace,
    play: play, pass: pass, hint: hint, bid: bid, leave: leave, resign: resign, rematch: rematch,
    backHome: backHome, addBot: addBot, fillAll: fillAll, kickBot: kickBot,
    onTableChat: onTableChat, closeTableChat: closeTableChat, onSpeaking: onSpeaking, startNow: startNow,
    relayout: function () { try { setScale(); if (S) { fitHand(S.hand.length); render(); } layoutRail(); } catch (e) { } },
    get state() { return S; }, get seat() { return mySeat; }, get gid() { return gid; }, get room() { return myRoom; },
    __set: function (st) { S = st; mySeat = st.mySeat | 0; try { render(); renderHand(); } catch (e) { } },
    __showBig: function (u, n) { return showBigSticker(u, n); },  /* v61 自检钩子，不改原有行为 */
    __showRest: function (rest, cb) { return showRest(rest, cb); },
    __showResult: function (m) { return showResult(m); },
    __quick: function () { return QUICK; }, __stick: function () { return QSTICK; },
    __cardHTML: cardHTML, __facePos: facePos,   /* v74 自检钩子 */
    __layoutSeats: function () { layoutSeats(); },
    __layoutRail: function () { layoutRail(); }, __railRect: function () { var r = document.getElementById('table-rail'); return r ? { top: Math.round(r.getBoundingClientRect().top), h: r.offsetHeight, cls: r.className, inline: r.style.top } : null; }
  };
})();
