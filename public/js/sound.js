/* 音效：全部用 WebAudio 实时合成，不打包任何音频文件（省 3~8MB 体积）
 * 新增：出牌语音播报（说出牌型） + 循环背景音乐（程序化合成，无需音频文件）
 * 修复：App 切到后台时立即静音并挂起音频（此前后台仍在响）
 */
window.Sfx = (function () {
  var ctx = null, on = true, voiceOn = true, bgmOn = true;
  /* 出牌语音播报的语速 / 音调：设置页滑钮可调，试听听到的就是调后的效果 */
  var tRate = 1.08, tPitch = 1.0;
  var bgmSrc = null, bgmGain = null, bgmBuf = null, bgmCtx = null;
  /* v74 自定义牌桌背景音乐：<audio> 循环，与程序化合成互斥 */
  var customBgm = null, customEl = null, customBgmVer = 0;
  /* 后台状态：切后台 → 停 BGM + 挂起 AudioContext；回前台 → 恢复 */
  var hidden = false, wasPlaying = false;
  /* v77：背景音乐只在「对战/打牌」界面播；大厅/聊天/我的/好友空间一律不播。
     音效开关只管界面点击音，与 BGM 彻底解耦：bgmOn 不引用 on，
     on 也不启停 BGM。初始 false，由 App.go() 进入打牌页时显式放行，
     避免登录瞬间在大厅先响一下再被停掉。 */
  var bgmAllowed = false;
  /* v63：从后台回到前台后，先保持静音，直到用户下一次真实触摸才恢复。
     原来 toForeground 会无条件 startBgm + resume speechSynthesis，
     WebView 在后台暂停的播报队列/排队定时器会在回来那一刻集中放出来，
     表现就是「结算页切后台再回来，突然冒出一串打牌声音」。 */
  var resumeQuiet = false;

  /* 总线：所有音源先汇总到 busIn，经过「削高频 + 限幅」再输出。
     以前各音源直连 destination，多个音同时响会叠加削波 → 刺耳的杂音/爆音。 */
  var busIn = null, busComp = null, busTone = null;
  function buildBus(c) {
    if (busIn) return busIn;
    try {
      busIn = c.createGain(); busIn.gain.value = 1;
      // 轻微削掉 12kHz 以上的毛刺（手机扬声器上就是"沙沙"声）
      busTone = c.createBiquadFilter();
      busTone.type = 'lowpass'; busTone.frequency.value = 12000; busTone.Q.value = 0.7;
      // 限幅：防止叠加过载
      busComp = c.createDynamicsCompressor();
      busComp.threshold.value = -10; busComp.knee.value = 12;
      busComp.ratio.value = 6; busComp.attack.value = 0.004; busComp.release.value = 0.18;
      busIn.connect(busTone); busTone.connect(busComp); busComp.connect(c.destination);
    } catch (e) { busIn = null; }
    return busIn;
  }
  function out() {                       // 统一输出节点（没有总线时退回 destination）
    var c = ac();
    if (!c) return null;
    return buildBus(c) || c.destination;
  }
  function ac() {
    if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { ctx = null; } }
    if (ctx && ctx.state === 'suspended' && !hidden) ctx.resume();
    return ctx;
  }
  /* ---------- 切后台自动静音 ---------- */
  function toBackground() {
    if (hidden) return;
    hidden = true;
    resumeQuiet = true;
    wasPlaying = !!(bgmSrc && bgmOn && bgmAllowed);
    stopBgm();
    /* 把排队中的牌型播报一并清掉，别让它在后台/回前台后补播 */
    try { clearPendingSay(); } catch (e) { }
    try {
      if (window.speechSynthesis) {
        if (speechSynthesis.pause) speechSynthesis.pause();
        speechSynthesis.cancel();
      }
    } catch (e) { }
    try { if (window.DDZNative && DDZNative.ttsStop) DDZNative.ttsStop(); } catch (e) { }
    if (ctx && ctx.suspend) { try { ctx.suspend(); } catch (e) { } }
  }
  function toForeground() {
    if (!hidden) return;
    hidden = false;
    if (ctx && ctx.resume) { try { ctx.resume(); } catch (e) { } }
    /* v99 Q4=A：打牌中途切后台会 stopBgm()，回到前台且这局还在打就续播。
       语音播报仍不补播（clearPendingSay 已清），只恢复音乐。 */
    /* 用 bgmAllowed 而不是 wasPlaying：无音频设备的环境里 bgmSrc 可能压根没建起来，
       但「仍在牌局 + 开关都开着」就该恢复，不能因为 wasPlaying=false 永远静音。 */
    if (bgmOn && bgmAllowed) { resumeQuiet = false; startBgm(); }
  }
  function watchVisibility() {
    var fire = function () {
      // 三种信号任一为真即视为「在后台」
      var isHidden = document.hidden || document.visibilityState === 'hidden';
      if (isHidden) toBackground(); else toForeground();
    };
    document.addEventListener('visibilitychange', fire);
    // 安卓 WebView / iOS 上 visibilitychange 偶发不触发，用 pagehide/pagehow 与 blur/focus 兜底
    window.addEventListener('pagehide', toBackground);
    window.addEventListener('pageshow', toForeground);
    window.addEventListener('blur', toBackground);
    window.addEventListener('focus', toForeground);
    document.addEventListener('pause', toBackground, false);      // Cordova/Capacitor
    document.addEventListener('resume', toForeground, false);
  }
  if (document.addEventListener) watchVisibility();
  function tone(freq, dur, type, vol, slideTo, delay, force) {
    /* v92：force=true 时绕开「音效」总开关 —— 来电铃震只听「来电铃声/震动」，
       关掉音效不该把来电也弄哑（用户上一轮明确「音效只管界面音」）。 */
    if ((!on && !force) || hidden || resumeQuiet) return;
    var c = ac(); if (!c) return;
    var t0 = c.currentTime + (delay || 0);
    var o = c.createOscillator(), g = c.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.22, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    /* 方波/锯齿波谐波很硬，直接播出就是"刺啦"声 —— 串一个低通柔化 */
    var dst = out();
    if ((type === 'square' || type === 'sawtooth') && c.createBiquadFilter) {
      try {
        var lp = c.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = Math.max(900, Math.min(5200, (freq || 440) * 5));
        lp.Q.value = 0.4;
        g.connect(lp); lp.connect(dst || c.destination);
      } catch (e) { g.connect(dst || c.destination); }
    } else {
      g.connect(dst || c.destination);
    }
    o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function noise(dur, vol, filterFreq, delay) {
    if (!on) return;
    var c = ac(); if (!c) return;
    var t0 = c.currentTime + (delay || 0);
    var n = Math.floor(c.sampleRate * dur);
    var buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = c.createBufferSource(); src.buffer = buf;
    var f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = filterFreq || 1200;
    var g = c.createGain(); g.gain.setValueAtTime(vol || 0.3, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    /* 低通（原 filterFreq）后再串一个高通，去掉低频"轰轰"的浑浊，只留干净的打击感 */
    src.connect(f);
    try {
      var hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 380;
      f.connect(hp); hp.connect(g); g.connect(out() || c.destination);
    } catch (e) { f.connect(g); g.connect(out() || c.destination); }
    src.start(t0);
  }

  /* 炸弹 / 王炸音效（独立函数，供 announce 内部复用） */
  function bombSfx() {
    duck(true); setTimeout(function () { duck(false); }, 700);
    noise(0.45, 0.5, 420); tone(90, 0.5, 'sawtooth', 0.3, 34);
    tone(150, 0.32, 'square', 0.14, 48, 0.04);
  }
  function rocketSfx() {
    duck(true); setTimeout(function () { duck(false); }, 900);
    noise(0.6, 0.4, 700); tone(1200, 0.5, 'sawtooth', 0.16, 120);
    [0, .08, .16, .26].forEach(function (d, i) { tone(700 + i * 180, 0.2, 'triangle', 0.13, 1400, d); });
  }

  /* ---------------- 出牌语音播报 ---------------- */
  var lastSpeak = 0;
  /* 语音播报增强：
     1) 语速放慢（原来 1.15 太快，中文 TTS 会吞字）
     2) 音量拉满
     3) 播报时把背景音乐压低（闪避），说完再恢复 —— 否则 BGM 盖住人声
     4) 排队播报，不自己 cancel 自己 */
  function duckBgm(low) {
    try {
      if (bgmGain && bgmCtx) bgmGain.gain.setTargetAtTime(low ? 0.06 : 0.16, bgmCtx.currentTime, 0.05);
    } catch (e) { }
  }
  /* 语音合成：不同环境差异很大，这里做三层兜底，避免出现「只响不说话」
       1) voices 是异步加载的，首次调用时常为空 → 等 onvoiceschanged（最多 1.2s）
       2) 有的引擎在 paused 状态下 speak 无效 → 先 resume()
       3) 找不到中文语音时不要放弃：仍用默认语音念（总比没声音强） */
  var voicesReady = false;
  function waitVoices(cb) {
    if (!window.speechSynthesis) { cb(); return; }
    if (voicesReady || (window.speechSynthesis.getVoices() || []).length) { voicesReady = true; cb(); return; }
    var done = false;
    var go = function () { if (done) return; done = true; voicesReady = true; cb(); };
    try {
      window.speechSynthesis.onvoiceschanged = go;
      window.speechSynthesis.addEventListener && window.speechSynthesis.addEventListener('voiceschanged', go);
    } catch (e) { }
    setTimeout(go, 1200);
  }

  function doSpeak(u) {
    if (hidden || resumeQuiet) return;   /* waitVoices 的延迟回调可能晚于切后台 */
    try {
      var sy = window.speechSynthesis;
      if (sy.resume) { try { sy.resume(); } catch (e) { } }
      var vs = sy.getVoices() || [];
      var picked = null;
      for (var i = 0; i < vs.length; i++) {
        var l = String(vs[i].lang || ''), nm = String(vs[i].name || '');
        if (/^zh(-|_)?CN/i.test(l) || /Chinese|中文|普通话|Mandarin/i.test(nm)) { picked = vs[i]; break; }
      }
      if (!picked) for (var j = 0; j < vs.length; j++) {
        if (/zh/i.test(String(vs[j].lang || ''))) { picked = vs[j]; break; }
      }
      if (picked) { u.voice = picked; u.lang = picked.lang || u.lang; }
      sy.speak(u);
    } catch (e) { try { duckBgm(false); } catch (e2) { } }
  }

  /* 语音出口优先级：
       1) 原生 TextToSpeech（DDZNative.speak）—— 覆盖率最高，国产 ROM 也能用
       2) WebView 的 speechSynthesis —— 有的机型没有中文语音，会「只响不说话」
       3) 都没有 → 静默（不报错，只是不出声） */
  function nativeTtsReady() {
    try {
      if (typeof window.DDZNative === 'undefined' || !window.DDZNative) return false;
      if (typeof window.DDZNative.ttsReady !== 'function') return false;
      return window.DDZNative.ttsReady() === 'ok';
    } catch (e) { return false; }
  }
  function nativeTtsSpeak(txt) {
    try { window.DDZNative.speak(String(txt)); return true; } catch (e) { return false; }
  }
  /* 语速 / 音调：Web 语音设到 utterance 上，原生 TTS 通过桥接设到引擎上。
     两条路都要设，否则「手机上听着没变化」。 */
  function setTune(rate, pitch) {
    if (typeof rate === 'number' && isFinite(rate)) tRate = Math.max(0.5, Math.min(2.0, rate));
    if (typeof pitch === 'number' && isFinite(pitch)) tPitch = Math.max(0.4, Math.min(2.0, pitch));
    try {
      if (window.DDZNative && typeof window.DDZNative.ttsTune === 'function') {
        window.DDZNative.ttsTune(tRate, tPitch);
      }
    } catch (e) {}
  }
  function getTune() { return { rate: tRate, pitch: tPitch }; }
  /* 给设置页/试听用：告诉用户当前到底走的哪条路 */
  function ttsInfo() {
    var nat = 'unavailable', why = '';
    try {
      if (typeof window.DDZNative !== 'undefined' && window.DDZNative && typeof window.DDZNative.ttsReady === 'function') {
        var r = window.DDZNative.ttsReady();
        nat = r;
        if (r === 'no_zh_voice') why = '系统没装中文语音，请到手机「设置 → 语言与输入 → 文字转语音」安装中文语音';
        else if (r === 'init_failed') why = '系统 TTS 初始化失败，请检查是否禁用了文字转语音服务';
        else if (r === 'no_tts') why = '本机没有 TTS 引擎';
      }
    } catch (e) { }
    var voices = 0, zh = 0;
    try {
      var vs = (window.speechSynthesis && window.speechSynthesis.getVoices) ? window.speechSynthesis.getVoices() : [];
      voices = vs.length;
      for (var i = 0; i < vs.length; i++) if (/zh|Chinese|中文/i.test(String(vs[i].lang) + ' ' + String(vs[i].name))) zh++;
    } catch (e) { }
    var use = nativeTtsReady() ? 'native' : (voices ? 'web' : 'none');
    return { native: nat, why: why, webVoices: voices, webZh: zh, use: use };
  }

  /* v44：播报排队必须是模块级变量。原来写在 announce 内部，每次调用重新
     初始化，pass 分支的 clearTimeout 永远清不到上一条排队的牌型播报。 */
  var pendingSay = null;
  function clearPendingSay() { if (pendingSay) { clearTimeout(pendingSay); pendingSay = null; } }
  function speakText(txt) {
    /* 音效总开关只管非牌桌场景；牌桌语音归「出牌语音播报」单独管。 */
    if (!voiceOn || !txt || hidden || resumeQuiet) return;
    /* 原生优先：成功就直接返回，不再走 Web 语音（避免两条路同时出声变成重音） */
    if (nativeTtsReady()) {
      try {
        duckBgm(true);
        var est = Math.min(9000, 700 + String(txt).length * 320);
        clearTimeout(speakText._t);
        speakText._t = setTimeout(function () { duckBgm(false); }, est);
        if (nativeTtsSpeak(txt)) return;
      } catch (e) { }
    }
    try {
      if (!window.speechSynthesis) return;
      /* 关键：引擎可能停在 paused 状态（切后台/旋转后被系统挂起），
         不 resume 的话队列里的句子永远不出来 —— 表现就是「打牌界面没语音」。 */
      try { if (speechSynthesis.paused) speechSynthesis.resume(); } catch (x) { }
      try { speechSynthesis.cancel(); } catch (x) { }
      var u = new SpeechSynthesisUtterance(String(txt));
      u.lang = 'zh-CN';
      u.rate = tRate;       // 默认 1.08（0.92 太慢听起来拖沓），设置页滑钮可调
      u.pitch = tPitch;
      u.volume = 1.0;        // 拉满
      duckBgm(true);
      var finished = false;
      var fin = function () { if (finished) return; finished = true; duckBgm(false); };
      u.onend = fin; u.onerror = fin;
      setTimeout(fin, 8000);   // 兜底：超长也不让 BGM 一直压着
      waitVoices(function () { doSpeak(u); });
    } catch (e) { try { duckBgm(false); } catch (e2) { } }
  }
  /* 按牌型播放「音效 + 语音」 */
  /* 统一语音出口：音效响完 200ms 再说话，避免人声被音效盖掉 */
  function say(txt) {
    if (!txt) return;
    clearPendingSay();
    pendingSay = setTimeout(function () { speakText(txt); pendingSay = null; }, 200);
  }

  function announce(info, cards) {
    /* 出牌/叫分提示音归「出牌语音播报」管。
       以前挂在总音效开关上：关掉音效后打牌时一点声音都没有。 */
    if (!voiceOn) return;
    var t = info && info.type;
    /* 音效与语音错开 200ms：同时响的话音效会把人声盖掉，听着就是「嗡一下」 */
    /* v40：新播报清掉还在排队的上一条，避免「点过」却念出上一家的牌型 */
    /* 任何一次新播报，先清掉上一条还在排队的人声 */
    clearPendingSay();
    var say = function (txt) {
      clearPendingSay();
      pendingSay = setTimeout(function () { speakText(txt); pendingSay = null; }, 200);
    };
    /* 叫分 / 加倍：之前只有「嗡」一声，听不出叫了几分。
       现在分数不同音高不同，并念出「1分」「2分」「3分」「不叫」「抢地主」「加倍」。 */
    if (t === 'bid') {
      var sc = (info && info.score) | 0;
      if (sc >= 1 && sc <= 3) {
        [0, 1, 2].slice(0, sc).forEach(function (i) { tone(620 + i * 130, 0.1, 'triangle', 0.17, null, i * 0.09); });
        say(sc + '分');
      } else { tone(300, 0.16, 'sine', 0.14, 220); say('不叫'); }
      return;
    }
    if (t === 'grab') { tone(880, 0.12, 'triangle', 0.18, 1200); say('抢地主'); return; }
    if (t === 'double') { tone(700, 0.1, 'triangle', 0.18, 900); tone(1050, 0.14, 'triangle', 0.16, 1400, 0.1); say('加倍'); return; }
    if (t === 'nodouble') { tone(400, 0.12, 'sine', 0.12, 300); say('不加倍'); return; }
    /* 「过 / 不要」：以前是裸调 speak，音效和人声叠在一起很容易被盖掉，
       机器人过牌时表现就是只有图标、听不到声音。统一走这里，音效与人声错开。 */
    if (t === 'pass') {
      /* 立刻打断：清排队 + 取消引擎正在念的话，然后马上说「过」 */
      clearPendingSay();
      try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (x) { }
      speakText('过');
      return;
    }
    if (t === 'rocket') { rocketSfx(); say('王炸'); return; }
    if (t === 'bomb') { bombSfx(); say('炸弹'); return; }
    /* DDZ.speak(info, cards) 需要牌面才能算出「三张5带一张9」；
       以前只传 info，wingText 拿不到带牌，就念成「三张5带一张5」。 */
    var name = (window.DDZ && DDZ.speak) ? DDZ.speak(info, cards || info.cards) : (info && info.name) || '';
    /* 原来这里还有一句 if (t==='pass'){pass();say('过');return;}，
       但它排在上面新加的 pass 分支之后，永远走不到，属于死代码 —— 已删除。 */
    // 不同牌型用不同音色，耳朵能分辨
    if (t === 'single') { tone(760, 0.09, 'triangle', 0.16, 980); }
    else if (t === 'pair') { tone(700, 0.08, 'triangle', 0.15, 900); tone(880, 0.09, 'triangle', 0.15, 1080, 0.07); }
    else if (t === 'triple') { [660, 780, 900].forEach(function (f, i) { tone(f, 0.09, 'triangle', 0.15, f * 1.2, i * 0.06); }); }
    else if (t === 'triple1' || t === 'triple2') { [640, 760, 880, 1000].forEach(function (f, i) { tone(f, 0.08, 'triangle', 0.14, null, i * 0.055); }); }
    else if (t === 'straight') { var n = Math.min(8, (info.len || 5)); for (var i = 0; i < n; i++) tone(520 + i * 70, 0.07, 'sine', 0.12, null, i * 0.045); }
    else if (t === 'dstraight') { for (var j = 0; j < 4; j++) { tone(560 + j * 90, 0.07, 'square', 0.09, null, j * 0.06); tone(560 + j * 90, 0.07, 'square', 0.09, null, j * 0.06 + 0.03); } }
    else if (t === 'plane' || t === 'plane1' || t === 'plane2') { tone(420, 0.28, 'sawtooth', 0.1, 1000); tone(660, 0.22, 'triangle', 0.1, 1200, 0.05); }
    else if (t === 'four2' || t === 'four2p') { [600, 700, 800, 900].forEach(function (f, i) { tone(f, 0.07, 'square', 0.1, null, i * 0.05); }); }
    else tone(720, 0.1, 'triangle', 0.14, 950);
    say(name);
  }

  /* ---------------- 背景音乐（程序化合成循环，无任何音频文件） ---------------- */
  /* 用 OfflineAudioContext 预渲染一段循环，再循环播放：省 CPU、不会跑调
   * 分两种场景：hall = 大厅（舒缓）；table = 牌桌（节奏更强，有棋牌房的感觉） */
  var SCENE = {
    hall:  { bpm: 104, vol: 0.17, kick: 0.26, hat: 0.045, mel: 0.11, bass: 0.14, arp: 0.045 },
    table: { bpm: 124, vol: 0.24, kick: 0.40, hat: 0.075, mel: 0.15, bass: 0.20, arp: 0.070 }
  };
  var scene = 'hall';
  var bgmBufs = {};

  function renderBgm(kind) {
    var cfg = SCENE[kind] || SCENE.hall;
    var SR = 22050, BPM = cfg.bpm, BEAT = 60 / BPM, BARS = 8, BEATS = BARS * 4;
    var len = Math.ceil(BEATS * BEAT * SR);
    var OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OC) return null;
    var oc = new OC(1, len, SR);
    var master = oc.createGain(); master.gain.value = 0.5; master.connect(oc.destination);

    // 音高工具
    function hz(semi) { return 440 * Math.pow(2, (semi - 9) / 12); }
    function note(t, semi, dur, type, vol, wave) {
      var o = oc.createOscillator(), g = oc.createGain();
      o.type = type || 'triangle';
      o.frequency.setValueAtTime(hz(semi), t);
      var v = vol == null ? 0.14 : vol;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      var f = oc.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2600;
      o.connect(f); f.connect(g); g.connect(master);
      o.start(t); o.stop(t + dur + 0.02);
    }
    function bass(t, semi, dur) {
      var o = oc.createOscillator(), g = oc.createGain();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(hz(semi - 24), t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(cfg.bass, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      var f = oc.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420;
      o.connect(f); f.connect(g); g.connect(master);
      o.start(t); o.stop(t + dur + 0.02);
    }
    function hat(t, vol) {
      var n = Math.floor(SR * 0.045);
      var b = oc.createBuffer(1, n, SR), d = b.getChannelData(0);
      for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
      var s = oc.createBufferSource(); s.buffer = b;
      var f = oc.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 6000;
      var g = oc.createGain(); g.gain.value = vol == null ? cfg.hat : vol;
      s.connect(f); f.connect(g); g.connect(master);
      s.start(t);
    }
    function kick(t) {
      var o = oc.createOscillator(), g = oc.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(130, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.11);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(cfg.kick, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + 0.18);
    }

    /* 轻快大调五声音阶循环（类似休闲棋牌 BGM）。
       之前 8 小节里每小节旋律完全一样，只靠「第 7 个音 +5 半音」做变化，
       听久了很单调。现在改成 A/B 两段交替 + 每 4 小节换一次和声，
       并加入副旋律与切分节奏，层次明显更丰富。 */
    var ROOT = [0, 5, 7, 3, 0, 5, 9, 3];         // 每小节根音，8 小节一轮换
    // A 段主旋律
    var MEL_A = [
      [0, 12, 1], [1, 14, .5], [1.5, 12, .5], [2, 9, 1], [3, 7, 1],
      [4, 9, 1], [5, 12, .5], [5.5, 14, .5], [6, 16, 1], [7, 12, 1]
    ];
    // B 段主旋律（上行推进，与 A 段形成对比）
    var MEL_B = [
      [0, 16, .75], [.75, 14, .25], [1, 12, 1], [2, 9, .5], [2.5, 7, .5], [3, 9, 1],
      [4, 12, .5], [4.5, 14, .5], [5, 17, 1], [6, 16, .5], [6.5, 14, .5], [7, 12, 1]
    ];
    // 副旋律：错开半拍进入，填充空隙（切分感）
    var SUB = [
      [0.5, 19, .5], [2.5, 21, .5], [3.5, 19, .5],
      [4.5, 17, .5], [6.5, 19, .5], [7.5, 16, .5]
    ];
    for (var bar = 0; bar < BARS; bar++) {
      var bt = bar * 4 * BEAT;
      var rt = ROOT[bar % ROOT.length];
      // 鼓组
      kick(bt); kick(bt + 2 * BEAT);
      if (bar % 2 === 1) kick(bt + 3.5 * BEAT);
      if (kind === 'table') { kick(bt + 1 * BEAT); kick(bt + 2.5 * BEAT); if (bar % 4 === 3) kick(bt + 3.75 * BEAT); }
      for (var h = 0; h < 8; h++) hat(bt + h * BEAT / 2, h % 2 ? cfg.hat * 0.6 : cfg.hat);
      // 贝斯
      bass(bt, rt, BEAT * 1.6);
      bass(bt + 2 * BEAT, rt, BEAT * 1.6);
      if (bar % 4 === 3) bass(bt + 3 * BEAT, rt + 5, BEAT * 0.9);
      // A/B 段交替：前 4 小节 A，后 4 小节 B；最后一小节推向高点
      var MEL = (bar % 8 < 4) ? MEL_A : MEL_B;
      var lift = (bar % 8 === 7) ? 5 : 0;
      MEL.forEach(function (m, i) {
        var semi = m[1] + lift;
        note(bt + m[0] * BEAT, semi, m[2] * BEAT * 0.92, 'triangle', cfg.mel);
        // 上方八度薄薄一层，增加亮度
        note(bt + m[0] * BEAT, semi + 12, m[2] * BEAT * 0.8, 'sine', cfg.mel * 0.38);
      });
      // 副旋律（B 段才出现，避免和主旋律打架）
      if (bar % 8 >= 4) {
        SUB.forEach(function (m) {
          note(bt + m[0] * BEAT, m[1] + lift, m[2] * BEAT * 0.8, 'sine', cfg.mel * 0.30);
        });
      }
      // 琶音铺底：跟着根音走三级和弦，每 2 小节换一次色彩
      var chord = [0, 4, 7, 12];
      if (bar % 8 >= 4) chord = [0, 3, 7, 10];   // B 段用七和弦，更爵士一点
      for (var a = 0; a < 4; a++) {
        note(bt + a * BEAT + BEAT / 2, rt + chord[a] + 12, BEAT * 0.42, 'sine', cfg.arp);
      }
    }
    return oc.startRendering();
  }

  /* ---------------- 实时节拍（BGM 兜底） ----------------
   * 有些安卓 WebView 不支持 OfflineAudioContext，或渲染 8 小节耗时太久，
   * 结果就是「打牌时完全没有背景音乐」。这里做一个不依赖离线渲染的
   * 实时循环：按拍子直接发声，任何环境都能响。 */
  var liveTimer = null, liveStep = 0, liveT0 = 0;
  function liveTick() {
    if (hidden || !bgmOn || !bgmAllowed) return;
    var cfg = SCENE[scene] || SCENE.hall;
    var s = liveStep % 8;                       // 一小节 8 个八分音符
    var D = duckOn ? 0.3 : 1;                   // 炸弹/出牌时压低
    // 底鼓
    if (s === 0 || s === 4 || (scene === 'table' && s === 6)) {
      tone(120, 0.14, 'sine', cfg.kick * 0.85 * D, 46);
    }
    // 踩镲
    if (s % 2 === 1) noise(0.032, cfg.hat * 1.35 * D, 6200);   // 踩镲收一点，7000Hz+高增益就是沙沙声
    // 贝斯
    if (s === 0 || s === 4) {
      var root = (s === 0) ? 55 : 62;
      tone(root, 0.22, 'triangle', cfg.bass * 0.45 * D, root);   // 锯齿波太硬，改三角波
    }
    // 主旋律（五声音阶，随机取一个音，不会跑调）
    var MEL5 = [523, 587, 659, 784, 880, 1046];
    if (s === 0 || s === 2 || s === 5) {
      var f = MEL5[(liveStep * 3 + s) % MEL5.length];
      tone(f, 0.16, 'triangle', cfg.mel * 0.9 * D);
    }
    liveStep++;
  }
  function startLiveBgm() {
    if (liveTimer) return;
    var cfg = SCENE[scene] || SCENE.hall;
    var beat = 60000 / cfg.bpm / 2;             // 八分音符间隔
    liveStep = 0;
    liveTimer = setInterval(liveTick, beat);
  }
  function stopLiveBgm() {
    if (liveTimer) { try { clearInterval(liveTimer); } catch (e) { } liveTimer = null; }
  }

  /* 渲染超时保护：离线渲染超过 3.5 秒还没完成，就直接上实时循环，
     避免用户等半天都没声音（手机上很容易踩到）。 */
  var renderPending = {};
  function startBgm() {
    if (hidden || resumeQuiet) return;
    if (!bgmOn || hidden) return;
    if (!bgmAllowed) { stopBgm(); return; }
    /* v74：牌桌场景有自定义音乐时，不再启动程序化合成 */
    /* v77：自定义/内置 BGM 只在打牌页放行（由 bgmAllowed 控制） */
    if (customBgm) { stopLiveBgm(); startCustomBgm(); return; }
    var c = ac(); if (!c) return;
    if (bgmSrc || liveTimer) return;
    if (bgmBufs[scene]) { bgmBuf = bgmBufs[scene]; return playBuf(); }
    /* 总闸：只要主音效关了 / 在后台，任何途径都不许起音乐 */
    if (!bgmOn || hidden || !bgmAllowed) { stopBgm(); return; }
    /* 先起实时循环，保证立刻有声音；离线渲染完成后再换成更细腻的版本 */
    startLiveBgm();
    var myScene = scene;
    try {
      var pr = renderBgm(scene);
      if (!pr || !pr.then) return;              // 不支持离线渲染 → 一直用实时循环
      var done = false;
      pr.then(function (buf) {
        done = true;
        bgmBufs[myScene] = buf;
        if (!bgmOn || hidden) return;
        if (scene !== myScene) return;          // 场景已切换，交给下次
        stopLiveBgm();
        bgmBuf = buf;
        if (!bgmSrc) playBuf();
      }).catch(function () { /* 渲染失败 → 保持实时循环 */ });
      setTimeout(function () { if (!done && scene === myScene) { /* 继续用实时循环 */ } }, 3500);
    } catch (e) { }
  }
  /* 切换场景（大厅 / 牌桌）：牌桌换更快节奏的曲子，让打牌有「牌房」氛围 */
  function setScene(s) {
    s = (s === 'table') ? 'table' : 'hall';
    if (s === scene && (bgmSrc || customEl)) return;
    /* v77：大厅不播 BGM，离页即停；不再保留 v75 的「跨场景连续播放」分支，
       那个分支会先 return 导致离开打牌页时音乐多响一拍。 */
    scene = s;
    /* v77：BGM 只认「背景音乐开关 + 打牌页 + 前后台状态」，绝不引用音效开关 on。
       v76 残留的那条「非牌桌且音效关就停音乐」联动判断已删除：
       关掉音效后切界面不该掐掉打牌音乐。 */
    if (!bgmOn || hidden || !bgmAllowed || s !== 'table') { stopBgm(); return; }
    stopBgm();
    bgmBuf = bgmBufs[scene] || null;
    startBgm();
  }
  function playBuf() {
    var c = ac(); if (!c || !bgmBuf) return;
    try {
      bgmSrc = c.createBufferSource();
      bgmSrc.buffer = bgmBuf; bgmSrc.loop = true;
      bgmGain = c.createGain();
      var target = (SCENE[scene] || SCENE.hall).vol;
      bgmGain.gain.value = 0;                       // 淡入
      bgmGain.gain.linearRampToValueAtTime(target, c.currentTime + 1.2);
      bgmSrc.connect(bgmGain); bgmGain.connect(c.destination);
      bgmSrc.start(0);
    } catch (e) { bgmSrc = null; }
  }
  /* v77：自定义/内置 BGM 只在打牌页播；关开关 / 离开打牌页 / 切后台一律停掉 */
  function stopCustomBgm() {
    if (customEl) {
      try { customEl.pause(); customEl.removeAttribute('src'); customEl.load(); } catch (e) { }
      customEl = null;
    }
  }
  function startCustomBgm() {
    if (!customBgm || customEl || hidden || resumeQuiet || !bgmOn || !bgmAllowed) return;
    try {
      customEl = new Audio(customBgm);
      customEl.loop = true;
      customEl.preload = 'auto';
      customEl.volume = duckOn ? 0.072 : 0.24;
      var pr = customEl.play();
      if (pr && pr['catch']) pr['catch'](function () { });  /* 等用户触摸，unlock() 会再拉起 */
    } catch (e) { customEl = null; }
  }
  function setCustomBgm(u, ver) {
    /* v75：每 20 秒的全局资源轮询会重复调用本函数，地址没变就绝不重启音乐，
       否则一进大厅每 20 秒歌就从头放一遍。 */
    var changed = (u || null) !== customBgm;
    customBgm = u || null; customBgmVer = ver || 0;
    if (changed) { stopCustomBgm(); stopBgm(); }
    if (customBgm && bgmOn && bgmAllowed && !hidden && !resumeQuiet) {
      if (!customEl) startCustomBgm();
    } else if (bgmOn && bgmAllowed && !hidden && !resumeQuiet) startBgm();
  }
  function stopBgm() {
    if (bgmSrc) { try { bgmSrc.stop(); } catch (e) { } bgmSrc = null; }
    stopLiveBgm();
    stopCustomBgm();
    bgmGain = null;
  }
  var duckOn = false;
  function setBgmAllowed(v) {
    var nv = !!v;
    if (nv === bgmAllowed) return;
    bgmAllowed = nv;
    if (!bgmAllowed) stopBgm();
    else if (bgmOn && !hidden && !resumeQuiet) startBgm();
  }
  function duck(on2) {                              // 出牌/炸弹时压低音乐
    duckOn = !!on2;
    if (bgmGain) {
      var target = (SCENE[scene] || SCENE.hall).vol;
      try { bgmGain.gain.value = duckOn ? target * 0.3 : target; } catch (e) { }
    }
    if (customEl) { try { customEl.volume = duckOn ? 0.072 : 0.24; } catch (e) { } }
  }
  /* 出牌提示音：拍牌声 + 短促滑音，出牌/对手出牌都用它，耳朵能立刻分辨 */
  function cardDrop(strong) {
    if (!voiceOn) return;   // 归「出牌语音播报」管
    noise(0.075, strong ? 0.42 : 0.3, 2400);
    tone(strong ? 300 : 420, 0.07, 'square', strong ? 0.16 : 0.1, strong ? 150 : 260);
    noise(0.05, 0.18, 900, 0.035);
  }

  var S = {
    unlock: function () { ac(); if (bgmOn && bgmAllowed && !hidden) startBgm(); },
    /* 总音效开关只管「主界面 / 好友空间」的界面声音。
       牌桌背景音乐、出牌语音播报各归各的开关，互不影响。 */
    /* v76：「音效」只管界面点击/提示音，绝不启停背景音乐。 */
    set: function (v) { on = !!v; },
    setVoice: function (v) { voiceOn = !!v; if (!v) { try { speechSynthesis.cancel(); } catch (e) { } } },
    setTune: setTune, getTune: getTune,
    /* v77：「背景音乐」只管打牌界面的 BGM，不看音效开关。 */
    setBgm: function (v) {
      bgmOn = !!v;
      if (bgmOn && bgmAllowed && !hidden && !resumeQuiet) startBgm(); else stopBgm();
    },
    setBgmAllowed: setBgmAllowed,
    /* v76 自检钩子：只读，方便确认两个开关真的互不串 */
    __state: function () { return { on: on, bgmOn: bgmOn, bgmAllowed: bgmAllowed, hasCustomEl: !!customEl, hasBgmSrc: !!bgmSrc }; },
    /* 看门狗：牌桌页被原生旋转/切后台打断后，音乐常常起不来。
       只要开关是开的又不在后台，就把它重新拉起来。 */
    ensure: function () {
      try { if (!bgmOn || hidden || !bgmAllowed) return; ac(); if (!bgmSrc && !liveTimer && !customEl) startBgm(); } catch (e) { }
    },
    setScene: setScene, cardDrop: cardDrop, setCustomBgm: setCustomBgm,
    bgm: startBgm, stopBgm: stopBgm, duck: duck,
    announce: announce, speak: speakText, ttsInfo: ttsInfo, nativeTtsReady: nativeTtsReady,
    /* v43：播报「过」之前清掉排队中的上一手牌型，避免念出上上家的牌 */
    cancelSpeak: function () {
      clearPendingSay();
      /* v44：排队与引擎一起打断，否则 200ms 后旧牌型又会念出来。
         announce({type:'pass'}) 自身已会清排队并立即念「过」。 */
      try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) { }
      try { if (window.DDZNative && DDZNative.ttsStop) DDZNative.ttsStop(); } catch (e) { }
    },
    /* 预览：依次试听「叫分 / 加倍 / 各种牌型」的提示音，方便调音量语速 */
    preview: function (list) {
      var seq = list || ['bid:1', 'bid:2', 'bid:3', 'pass', 'grab', 'double', 'single', 'pair', 'bomb'];
      var i = 0;
      var step = function () {
        if (i >= seq.length) return;
        var s = String(seq[i++]);
        var idx = s.indexOf(':');
        var t = idx > 0 ? s.slice(0, idx) : s;
        var v = idx > 0 ? s.slice(idx + 1) : '';
        announce({ type: t, score: parseInt(v, 10) || 0, name: '' });
        setTimeout(step, 1400);
      };
      step();
    },
    tap: function () { tone(880, 0.06, 'triangle', 0.12); },
    deal: function () { noise(0.09, 0.16, 2600); },
    play: function () { cardDrop(false); tone(520, 0.09, 'triangle', 0.1, 900); },
    /* 轮到你出牌的提示音（三连上行，明确「该你了」） */
    yourTurn: function () {
      [660, 880, 1170].forEach(function (f, i) { tone(f, 0.1, 'triangle', 0.15, null, i * 0.075); });
    },
    pass: function () { tone(300, 0.13, 'sine', 0.13, 190); },
    /* 叫分音效：叫分 / 抢地主 / 不叫 各一个，耳朵能立刻分辨 */
    bid: function (n, isGrab) {
      if (n === 0) { tone(260, 0.16, 'sine', 0.14, 190); say('不叫'); return; }   // 不叫：下行
      var base = 520 + (n || 1) * 90;                                 // 分数越高音越高
      [0, 1].forEach(function (i) { tone(base + i * 130, 0.11, 'triangle', 0.16, null, i * 0.08); });
      if (n >= 3) tone(base + 300, 0.18, 'square', 0.1, null, 0.17);  // 3 分额外强调
      say(isGrab ? '抢地主' : ((n || 1) + '分'));
    },
    /* v46 减牌竞叫专用：只念「减 N 张」，不会像 bid() 那样念成「N 分」，
       也不会和外层 speak 叠成两句。 */
    cut: function (n) {
      if (!n) { tone(260, 0.16, 'sine', 0.14, 190); say('不叫'); return; }
      var base = 500 + n * 60;
      [0, 1].forEach(function (i) { tone(base + i * 120, 0.11, 'triangle', 0.16, null, i * 0.08); });
      say('减' + n + '张');
    },
    warn: function () { tone(240, 0.16, 'square', 0.1, 170); },
    bomb: bombSfx,
    rocket: rocketSfx,
    win: function () {
      [523, 659, 784, 1046].forEach(function (f, i) { tone(f, 0.3, 'triangle', 0.2, null, i * 0.1); });
      tone(1568, 0.6, 'sine', 0.12, null, 0.42);
    },
    lose: function () {
      [440, 392, 330, 262].forEach(function (f, i) { tone(f, 0.3, 'sine', 0.18, null, i * 0.11); });
    },
    msg: function () { tone(1180, 0.09, 'sine', 0.16); tone(1560, 0.11, 'sine', 0.14, null, 0.08); },
    rec: function () { tone(660, 0.12, 'sine', 0.15); },
    send: function () { tone(760, 0.08, 'triangle', 0.14, 1180); },
    tick: function () { tone(1400, 0.04, 'square', 0.07); },
    click: function () { tone(600, 0.05, 'triangle', 0.1); },
    alarm: function () { tone(880, 0.1, 'square', 0.12); tone(660, 0.14, 'square', 0.12, null, 0.12); },
    /* v92：来电专用，不受「音效」开关约束 */
    alarmForce: function () { tone(880, 0.1, 'square', 0.12, null, 0, true); tone(660, 0.14, 'square', 0.12, null, 0.12, true); },
    /* 供原生调用：App 真正退到后台时立刻静音（比 visibilitychange 可靠得多） */
    pause: function () { toBackground(); },
    resume: function () { toForeground(); }
  };

  /* ---------- 全局音频解锁 ----------
   * 安卓/iOS 都要求「用户手势之后」才能播声音。原来只在点登录那一下解锁，
   * 之后如果 AudioContext 被系统挂起（退后台、来电），就再也不响了。
   * 这里在任意一次触摸/点击时都尝试恢复，第一次成功之后就不再重复。 */
  var unlocked = false;
  function tryUnlock() {
    try {
      if (resumeQuiet) {
        /* 用户真的摸了一下屏幕，才解除回前台静音并恢复原本在放的 BGM */
        resumeQuiet = false;
        if (wasPlaying && bgmOn && bgmAllowed && !hidden) startBgm();
        wasPlaying = false;
      }
      var c = ac();
      if (c && c.state === 'suspended' && !hidden) c.resume();
      if (!unlocked) { unlocked = true; if (bgmOn && bgmAllowed && !hidden) startBgm(); }
    } catch (e) { }
  }
  try {
    ['touchstart', 'mousedown', 'pointerdown'].forEach(function (ev) {
      document.addEventListener(ev, tryUnlock, { passive: true });
    });
    document.addEventListener('click', tryUnlock, true);
  } catch (e) { }

  /* 原生钩子：MainActivity 的 onPause/onResume 会调用这两个全局函数。
     这是「切到后台还在响」最可靠的解法 —— WebView 里的
     visibilitychange 在有前台服务保活时经常不触发。 */
  try {
    window.__ddzPause = function () { toBackground(); };
    window.__ddzResume = function () { toForeground(); };
  } catch (e) { }
  return S;
})();
