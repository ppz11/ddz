/* ===================== 主应用 ===================== */
window.App = (function () {
  var me = null, page = 'home', rule = 'trio54';
  /* 隐私伪装默认关闭：开启后会话内容会被伪装成「邀请你开局」，
     语音/图片/视频/文件将无法正常显示，只有需要防偷看时才手动打开 */
  /* 四个开关各管各的（v77 口径）：
     sound = 界面音效：大厅/对战/聊天/我的/好友空间的点击与提示音
     voice = 出牌/叫分/加倍时的语音播报
     bgm   = 背景音乐：只管对战/打牌界面，大厅与其它页面一律不播
     vibe  = 牌桌震动（只管打牌场景）
     callVibe = 语音/视频来电时震动
     callRing = 语音/视频来电时铃声（关了则退回通知栏广告，不响铃）
     ringUrl  = 自定义铃声（媒体库里的文件地址） */
  var settings = {
    sound: true, voice: true, bgm: true, vibe: true, disguise: false,
    callVibe: true, callRing: true, ringUrl: '', v: 3,
    /* 出牌语音播报的语速 / 音调：拖滑钮即时生效，试听提示音听的就是调后的效果 */
    rate: 1.08, pitch: 1.0,
    /* 新消息提醒：与「音效」开关完全独立，只管后台/未读消息的提示音与震动 */
    msgSound: true, msgVibe: true,
    /* v64：出牌震动强度（毫秒），设置页滑动条可调 10~200 */
    vibeMs: 60
  };
  var createCfg = { mode: 'trio', rule: 'trio54' };  /* v81：默认三人 */

  /* ============================================================
   * v74 全局自定义资源：背景音乐 / 牌面雪碧图
   * 房主在「我的 → 设置」上传一次 → 服务端写 data/custom.json
   * → WS 广播给所有在线玩家 + 每 20 秒轮询兜底（弱网 / 重连 / 后上线）
   * 版本号 ver 单调递增，乱序到达的旧广播不会覆盖新状态。
   * ============================================================ */
  var CUSTOM_LS = 'ddz_custom_v1';
  /* v75：随包内置的《欢乐斗地主》——没上传自定义时就是它；
     点「恢复默认背景音乐」也回到它，而不是回到程序合成的曲子。 */
  var BUILTIN_BGM = 'assets/bgm-default.mp3';
  function builtinBgmUrl() {
    try { return new URL(BUILTIN_BGM, location.href).href; } catch (e) { return BUILTIN_BGM; }
  }
  function cVer(c) { return (c && c.ver) || 0; }
  function paintCustomTips(b, f) {
    var bt = document.getElementById('bgm-tip'), ft = document.getElementById('face-tip');
    if (bt) bt.textContent = b ? '已自定义' : '内置《欢乐斗地主》';
    if (ft) ft.textContent = f ? '已自定义' : '默认';
    var bd = document.getElementById('row-bgmdel'), fd = document.getElementById('row-facedel');
    if (bd) bd.style.display = b ? '' : 'none';
    if (fd) fd.style.display = f ? '' : 'none';
  }
  /* v76：自定义牌面不能直接拿 http 绝对地址做 CSS background-image。
     APK 的 WebView 页面跑在 localhost，跨域/混合内容会让背景整片空白，
     而 face-on 又把文字角标隐藏了 —— 截图里「一排暗色空框」就是这么来的。
     改成取字节 → 带 image/png 的 Blob → blob: 同源 URL，和表情同一条已验证链路。
     加载失败一律退回默认文字牌面，绝不留下无字无图的空牌。 */
  var FACE_OBJ = null, FACE_KEY = '', FACE_FAIL = false,
      FACE_FAIL_KEY = '', FACE_FAIL_UNTIL = 0;
  function resolveFace(raw, ver) {
    if (!raw) {
      /* v87：v86 漏了「没有自定义牌面」这条分支 —— 每 20 秒轮询都会
         Game.setFace(null) → commitFace() → render()+renderHand() 整桌重绘。
         实测连调 5 次 syncCustom：setFace 5 次、#hand 新增 187 个节点。
         已经是默认牌面就什么都不做。 */
      if (FACE_OBJ === null && FACE_KEY === '' && !FACE_FAIL) return;
      if (FACE_OBJ) { try { URL.revokeObjectURL(FACE_OBJ); } catch (e) { } }
      FACE_OBJ = null; FACE_KEY = ''; FACE_FAIL = false;
      FACE_FAIL_KEY = ''; FACE_FAIL_UNTIL = 0;
      try { Game.setFace(null, ver); } catch (e) { }
      return;
    }
    var key = raw + '@' + ver;
    /* v86：20 秒轮询命中同一版本时什么都不做。 */
    if (FACE_KEY === key && FACE_OBJ) return;
    /* v87：冷却只对「失败的那一版」生效，不能按时间一刀切。
       v86 写成无条件 return，房主重新上传（url 或 ver 变了）后的 30 秒内
       新牌面会被吞掉，且失败提示已弹过不再提示 → 表现为「改了不生效」。 */
    if (FACE_FAIL && key === FACE_FAIL_KEY && Date.now() < FACE_FAIL_UNTIL) return;
    fetch(raw, { credentials: 'omit', cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then(function (b) {
        var img = /^image\//.test(b.type) ? b : new Blob([b], { type: 'image/png' });
        var obj = URL.createObjectURL(img);
        try { if (FACE_OBJ) URL.revokeObjectURL(FACE_OBJ); } catch (e) { }
        FACE_OBJ = obj; FACE_KEY = key; FACE_FAIL = false;
        FACE_FAIL_KEY = ''; FACE_FAIL_UNTIL = 0;
        try { Game.setFace(obj, ver); } catch (e) { }
      })['catch'](function (e) {
        FACE_FAIL = true; FACE_KEY = ''; FACE_FAIL_KEY = key;
        FACE_FAIL_UNTIL = Date.now() + 30000;
        try { console.warn('[face] load fail', e); } catch (e2) { }
        try { Game.setFace(null, ver); } catch (e2) { }
        try { toast('自定义牌面加载失败，已暂时恢复默认牌面'); } catch (e2) { }
      });
  }
  function applyCustom(c) {
    if (!c) return;
    var old = 0;
    try { old = JSON.parse(localStorage.getItem(CUSTOM_LS) || '{}').ver || 0; } catch (e) { }
    if (cVer(c) < old) return;
    var customBgm = !!(c.bgm && c.bgm.url);
    var bgmUrl = customBgm ? Net.abs(c.bgm.url) : builtinBgmUrl();
    var faceRaw = c.face && c.face.url ? Net.abs(c.face.url) : null;
    try { Sfx.setCustomBgm(bgmUrl, cVer(c)); } catch (e) { }
    resolveFace(faceRaw, cVer(c));
    try { localStorage.setItem(CUSTOM_LS, JSON.stringify({ ver: cVer(c), bgm: customBgm, face: !!faceRaw })); } catch (e) { }
    paintCustomTips(customBgm, !!faceRaw);
  }
  function syncCustom() {
    try { Net.api('/api/custom').then(function (c) { applyCustom(c); })['catch'](function () { }); } catch (e) { }
  }
  function uploadCustom(kind, file) {
    if (!file) return;
    toast('正在上传，请稍候…');
    var sv = JSON.parse(localStorage.getItem('ddz_auth') || '{}');
    Net.upload(file, kind, 0).then(function (r) {
      if (r.err) throw new Error(r.err);
      return Net.api('/api/custom/set', { token: sv.token, kind: kind, url: r.url, name: file.name });
    }).then(function (c) {
      if (c.err) { toast(c.err); return; }
      applyCustom(c); toast('已更新，所有在线玩家自动生效');
    })['catch'](function (e) { toast('上传失败：' + (e && e.message ? e.message : e)); });
  }
  function clearCustom(kind) {
    var sv = JSON.parse(localStorage.getItem('ddz_auth') || '{}');
    Net.api('/api/custom/set', { token: sv.token, kind: kind, url: '' }).then(function (c) {
      if (c.err) { toast(c.err); return; }
      applyCustom(c); toast('已恢复默认');
    })['catch'](function (e) { toast('操作失败：' + (e && e.message ? e.message : e)); });
  }
  var contacts = [], onlineUsers = [], allUsers = [], fakeOnline = 0, invited = new Set();
  var hist = [];

  /* 每台手机一个唯一且持久的设备号：私密空间据此把「同一台手机」认成同一个人 */
  function devId() {
    try {
      var v = localStorage.getItem('ddz_dev');
      if (!v) {
        v = 'dv' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        localStorage.setItem('ddz_dev', v);
      }
      return v;
    } catch (e) { return 'dv' + Math.random().toString(36).slice(2); }
  }

  /* ---------- 屏幕方向（v116 定稿）----------
   * 平时（大厅/聊天/我的/好友空间）竖屏；
   * 进入打牌界面、正在打牌时【必须横屏】，不再有任何竖屏模式：
   *   · 没有竖屏切换按钮、没有竖屏牌桌版式、没有「打牌时竖着打」的分支；
   *   · 依次尝试 安卓原生桥接 → Capacitor 插件 → Web lock；
   *   · 三者都失败（或系统还没转过来）时，用 CSS 把整个界面横过来，
   *     并显示「请把手机横过来」角标，玩家横持手机即正常观看；
   *   · 手机从竖转横后，主动撤销 CSS 旋转并重排，避免多转 90°。 */
  var Orient = (function () {
    var SO = null, hintTimer = null;
    function native() { return (window.DDZNative && typeof window.DDZNative.setOrientation === 'function') ? window.DDZNative : null; }
    function plugin() {
      if (SO !== null) return SO;
      try { var C = window.Capacitor; SO = (C && C.Plugins && C.Plugins.ScreenOrientation) || false; }
      catch (e) { SO = false; }
      return SO;
    }
    function webLock(o) {
      try {
        if (screen.orientation && screen.orientation.lock) { screen.orientation.lock(o).catch(function () { }); return true; }
      } catch (e) { }
      return false;
    }
    function lock(o) {
      var n = native();
      if (n) { try { n.setOrientation(o === 'landscape' ? 'landscape' : 'portrait'); } catch (e) { } }
      var p = plugin();
      if (p && p.lock) { try { p.lock({ orientation: o }); } catch (e) { } }
      webLock(o === 'landscape' ? 'landscape' : 'portrait');
    }
    function isPortrait() { try { return window.innerHeight >= window.innerWidth; } catch (e) { return true; } }
    function immersive(on) {
      try { if (window.DDZNative && typeof window.DDZNative.setImmersive === 'function') window.DDZNative.setImmersive(!!on); } catch (e) { }
    }
    /* 角标只在 CSS 旋转兜底期间出现；系统真的转成横屏就自动消失 */
    function showHint(on) {
      var h = document.getElementById('rotate-hint');
      if (h) h.classList.toggle('on', !!on);
    }
    function clearForce() {
      var had = document.body.classList.contains('force-land');
      if (!had) return false;
      document.body.classList.remove('force-land');
      showHint(false);
      try { if (window.Game && Game.relayout) Game.relayout(); } catch (e) { }
      return true;
    }
    function landscape() {
      lock('landscape');
      immersive(true);
      /* 视口已经是横屏 → 先撤掉上一次的 CSS 旋转，否则竖转横会多转 90° */
      if (!isPortrait()) clearForce();
      document.body.classList.add('land');
      /* 兜底判定：600ms 后仍是竖屏，就用 CSS 把界面横过来 */
      if (hintTimer) clearTimeout(hintTimer);
      hintTimer = setTimeout(function () {
        if (!document.body.classList.contains('land')) return;
        if (isPortrait()) {
          if (!document.body.classList.contains('force-land')) {
            document.body.classList.add('force-land');
            showHint(true);
            /* force-land 是 600ms 后才加的，牌桌布局早跑完；
               不重排一次，快捷按钮与座位会按竖屏视口坐标跑到画面外。 */
            try { if (window.Game && Game.relayout) Game.relayout(); } catch (e) { }
          }
        } else {
          clearForce();
        }
      }, 600);
    }
    /* 非牌桌页面（大厅/聊天/好友空间/我的）恢复竖屏 */
    function portrait() {
      lock('portrait');
      immersive(false);
      document.body.classList.remove('land');
      clearForce();
      showHint(false);
    }
    function applyTable() { landscape(); }
    return { landscape: landscape, portrait: portrait, applyTable: applyTable };
  })();

  /* ---------- 管理员模式：只在本人手机上开启，别人装的 App 不会出现 ----------
   * 开启后好友空间里才会出现「查看对方真人位置」的入口。
   * 完全本地生效，不上传服务器，其他人的安装包里不会有这个开关。 */
  var OWNER_PWD = '6688';
  function isOwner() {
    try { return localStorage.getItem('ddz_owner') === '1'; } catch (e) { return false; }
  }
  /* v121 复核（用户 2026-12-01）：好友空间暗号是「进入好友空间」用的，
     6688 是「查看好友位置开关」用的，两者都要，互不替代。
     v121 第十五轮：6688 只管位置查看功能，与上下线完全无关 ——
     所有用户的上线下线消息统一显示在聊天界面「📢 系统通知」会话里，
     管理面板不再有登录/离线记录，服务端也不再用 6688 验任何上下线查询。
     v121 第十六轮：每条全服上下线还弹通知栏 / 铃震 / 角标，
     真实文案还是营销广告由隐私开关 + 会话是否已拉入好友空间三态决定；
     批量导出全服收藏/位置另用管理员密码（前端不内置），两条链路互不替代。
     且 6688 是切换开关：输对一次开、再输对一次关，不是只能开不能关。
     口令框文案保持中性，未开启时在好友空间里看不到「位置」字样。 */
  function askOwner(done) {
    prompt('功能开关', '输入口令切换开启 / 关闭', function (v) {
      var t = String(v || '').trim();
      if (t !== OWNER_PWD) { toast('口令不正确'); return; }
      var was = isOwner();
      try {
        if (was) localStorage.removeItem('ddz_owner');
        else localStorage.setItem('ddz_owner', '1');
      } catch (e) { }
      toast(was ? '已关闭' : '已开启');
      try { Chat.renderList(); } catch (e) { }
      done && done(!was);   // 参数：切换后是否开启
    });
  }

  /* 保存：不再弹「选择目录」——那个弹窗会被播放器盖在下面看不见，
     而且三参数桥接方法在 WebView 上会报 Method not found。
     现在统一直接落到系统「下载」目录，并显式带 MIME，文件管理能识别。 */
  function saveToDevice(url, name) {
    url = String(url || '');
    if (!url) return toast('文件地址为空');
    /* v73：已缓存 → 原生直接从私有缓存复制，按魔数补扩展名/MIME 并显式扫描，
       保存完立刻能在文件管理 / 相册里看到；不依赖 DownloadManager 猜类型。 */
    try {
      if (window.DDZNative && typeof window.DDZNative.saveCached === 'function'
          && window.MediaCache && MediaCache.cacheId) {
        var rid = window.DDZNative.saveCached(String(MediaCache.cacheId(url)), String(name || 'file'));
        if (String(rid).indexOf('ok') === 0) { toast('已保存到下载目录'); return; }
      }
    } catch (e) { }
    var u = url.indexOf('dl=1') >= 0 ? url : (url + (url.indexOf('?') >= 0 ? '&' : '?') + 'dl=1');
    var fn = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_');
    if (!(window.DDZNative && typeof window.DDZNative.saveFile === 'function')) {
      return fallbackSave(u, fn);
    }
    var r = '';
    try { r = window.DDZNative.saveFile(u, fn); } catch (e) { r = 'error:' + (e.message || ''); }
    toast(String(r).indexOf('ok') === 0 ? '\u5df2\u4fdd\u5b58\u5230\u4e0b\u8f7d\u76ee\u5f55' : ('\u4fdd\u5b58\u5931\u8d25\uff1a' + r));
  }
  function fallbackSave(u, fn) {
    try {
      var a = document.createElement('a');
      a.href = u; a.download = fn; a.target = '_blank'; a.rel = 'noopener';
      document.body.appendChild(a); a.click();
      setTimeout(function () { a.remove(); }, 1500);
      toast('\u5df2\u5f00\u59cb\u4e0b\u8f7d\uff1a' + fn);
    } catch (e) {
      try { window.open(u, '_blank'); toast('\u5df2\u5728\u65b0\u7a97\u53e3\u6253\u5f00\uff0c\u957f\u6309\u53ef\u4fdd\u5b58'); }
      catch (x) { toast('\u4fdd\u5b58\u5931\u8d25'); }
    }
  }

  /* ---------- 统一媒体查看器 ----------
   * 之前图片/视频点不开，多半是服务端返回的 Content-Type / Range 让 WebView 拒绝渲染
   * （现象就是 fetch 明明 200，<img> 却报加载失败）。
   * 这里改成：先把文件整包取回来转成 blob URL 再交给标签渲染，
   * 完全绕开 Content-Type 和 Range 的问题；取不到再退回直链，并给出明确提示。 */
  function viewMedia(src, isVideo, name) {
    src = String(src || '');
    if (!src) { toast('文件地址为空'); return; }
    var v = document.createElement('div');
    v.className = 'viewer';
    v.innerHTML =
      '<div class="x">\u2715</div>' +
      '<div class="vload" id="vl">\u6b63\u5728\u52a0\u8f7d\u2026</div>' +
      '<div class="vstage" id="vstage"></div>' +
      '<div class="vzoom" id="vzoom" style="display:none">1.0\u00d7</div>' +
      /* 视频控制条：放在视频下侧（原来是屏幕最底部，手指够不着） */
      '<div class="vctl" id="vctl">' +
      '<button class="vp" id="vp-play">\u23f8</button>' +
      '<div class="vseek" id="vp-seek"><i></i></div>' +
      '<div class="vt" id="vp-time">0:00 / 0:00</div>' +
      '<button class="vp" id="vp-full">\u26f6</button>' +
      '</div>' +
      '<div class="vbar">' +
      '<button class="vb" data-a="save">\u2b07 \u4fdd\u5b58\u5230\u624b\u673a</button>' +
      '</div>' +
      '<div class="vmsg" id="vmsg"></div>';
    var objUrl = null, mediaEl = null, closed = false;
    /* v65 真因：× 按下后 loadedmetadata 的异步回调仍会 el.play()，
       元素已 remove 但硬件解码器还在放声音 —— 表现为「关了声音还在」。
       加 closed 标志，并且关闭时把页面里所有残留 media 一并停掉。 */
    var close = function () {
      if (closed) return;
      closed = true;
      try {
        if (mediaEl) {
          try { mediaEl.autoplay = false; } catch (e) { }
          try { mediaEl.muted = true; } catch (e) { }
          try { mediaEl.pause(); } catch (e) { }
          try { mediaEl.currentTime = 0; } catch (e) { }
          try { mediaEl.removeAttribute('src'); } catch (e) { }
          try { if (mediaEl.load) mediaEl.load(); } catch (e) { }
          try { mediaEl.remove(); } catch (e) { }
          mediaEl = null;
        }
      } catch (e) { }
      try {
        document.querySelectorAll('.viewer video,.viewer audio').forEach(function (m) {
          try {
            m.autoplay = false; m.muted = true; m.pause();
            m.removeAttribute('src'); if (m.load) m.load();
          } catch (e) { }
        });
      } catch (e) { }
      try { if (objUrl) URL.revokeObjectURL(objUrl); } catch (e) { }
      v.remove();
    };
    v.querySelector('.x').onclick = close;
    /* 返回键 / 页面隐藏时也必须停掉声音 */
    var onHide = function () { if (document.hidden || !v.parentNode) return; close(); };
    document.addEventListener('visibilitychange', onHide);
    v.addEventListener('ddz:back', close);
    v.querySelector('[data-a="save"]').onclick = function () {
      saveToDevice(src, name || (isVideo ? 'video.mp4' : 'image.jpg'));
    };
    document.getElementById('app').appendChild(v);
    var stage = v.querySelector('#vstage');

    /* 图片：双指捏合缩放 / 单指拖动 / 双击放大 */
    var sc = 1, tx = 0, ty = 0, p0 = null, d0 = 0;
    function apply() {
      if (!mediaEl || isVideo) return;
      mediaEl.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + sc + ')';
      var z = v.querySelector('#vzoom');
      if (z) { z.style.display = sc > 1.01 ? 'block' : 'none'; z.textContent = sc.toFixed(1) + '\u00d7'; }
    }
    function clamp() {
      var lim = 260 * sc;
      if (tx > lim) tx = lim; if (tx < -lim) tx = -lim;
      if (ty > lim) ty = lim; if (ty < -lim) ty = -lim;
    }
    function bindZoom(el) {
      if (!el || isVideo) return;
      el.ondblclick = function () { if (sc > 1.01) { sc = 1; tx = 0; ty = 0; } else { sc = 2.5; } apply(); };
      el.addEventListener('touchstart', function (e) {
        if (e.touches.length === 2) {
          var dx = e.touches[0].clientX - e.touches[1].clientX;
          var dy = e.touches[0].clientY - e.touches[1].clientY;
          d0 = Math.sqrt(dx * dx + dy * dy) || 1;
        } else if (e.touches.length === 1) { p0 = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }
      }, { passive: true });
      el.addEventListener('touchmove', function (e) {
        if (e.touches.length === 2) {
          var dx = e.touches[0].clientX - e.touches[1].clientX;
          var dy = e.touches[0].clientY - e.touches[1].clientY;
          var d = Math.sqrt(dx * dx + dy * dy) || 1;
          sc = Math.max(1, Math.min(6, sc * (d / d0))); d0 = d; apply();
        } else if (e.touches.length === 1 && p0 && sc > 1.01) {
          tx += e.touches[0].clientX - p0.x; ty += e.touches[0].clientY - p0.y;
          p0 = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          clamp(); apply();
        }
      }, { passive: true });
      el.addEventListener('touchend', function () { p0 = null; if (sc < 1.01) { sc = 1; tx = 0; ty = 0; apply(); } }, { passive: true });
      el.addEventListener('wheel', function (e) {
        if (e.preventDefault) e.preventDefault();
        sc = Math.max(1, Math.min(6, sc + (e.deltaY < 0 ? 0.25 : -0.25))); apply();
      }, { passive: false });
    }
    function drop() { var l = v.querySelector('.vload'); if (l) l.remove(); }
    function put(url, note) {
      drop();
      var el = document.createElement(isVideo ? 'video' : 'img');
      el.className = 'vmedia';
      el.src = url;
      if (isVideo) {
        el.controls = false; el.autoplay = true; el.preload = 'auto';
        /* 没有 playsinline，安卓 WebView 会把视频交给系统播放器接管（黑屏/只有声音） */
        el.setAttribute('playsinline', ''); el.setAttribute('webkit-playsinline', '');
        el.style.background = '#000';
      }
      el.onerror = function () {
        if (isVideo && v.__retryVideo) { v.__retryVideo(); return; }
        var m = v.querySelector('#vmsg');
        if (!m) return;
        /* v99：把「为什么播不了」讲清楚，而不是一句笼统的「无法预览」。
           MEDIA_ERR_SRC_NOT_SUPPORTED(4) 多半是 H.264/HEVC/WebM 编码或容器不被
           本机 WebView 支持；2 是网络中断；3 是解码失败。 */
        var why = '';
        try {
          var c = el.error && el.error.code;
          if (c === 4) why = '此视频编码/格式本机浏览器不支持（常见于 H.264、HEVC）';
          else if (c === 2) why = '加载中断（网络或服务器中断）';
          else if (c === 3) why = '解码失败（文件可能损坏）';
          else if (c === 1) why = '加载被中止';
        } catch (e) { }
        m.textContent = note || (why ? why + '；可点「⬇ 保存到手机」用系统播放器打开'
                                      : '无法预览该文件，可点「⬇ 保存到手机」下载后查看');
        m.style.color = '#ffd28a';
      };
      mediaEl = el;
      try { stage.appendChild(el); } catch (e) { v.insertBefore(el, v.querySelector('.vbar')); }
      bindZoom(el);
      if (isVideo) bindVideoCtl(el);
    }

    /* 视频控制条：进度/播放暂停放在「视频下侧」，另外补一个全屏按钮
       （安卓 WebView 的原生控制条里没有全屏，之前点了没反应就是压根没这个按钮） */
    function mmss(s) {
      s = Math.max(0, Math.floor(s || 0));
      return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    }
    function bindVideoCtl(el) {
      var ctl = v.querySelector('#vctl'); if (!ctl) return;
      ctl.classList.add('on');
      var bp = v.querySelector('#vp-play'), seek = v.querySelector('#vp-seek');
      var bar = seek ? seek.querySelector('i') : null, tm = v.querySelector('#vp-time');
      var bf = v.querySelector('#vp-full');
      if (bp) bp.onclick = function () {
        if (el.paused) { el.play(); bp.textContent = '\u23f8'; }
        else { el.pause(); bp.textContent = '\u25b6'; }
      };
      el.addEventListener('play', function () { if (bp) bp.textContent = '\u23f8'; });
      el.addEventListener('pause', function () { if (bp) bp.textContent = '\u25b6'; });
      el.addEventListener('timeupdate', function () {
        if (!el.duration) return;
        if (bar) bar.style.width = (el.currentTime / el.duration * 100) + '%';
        if (tm) tm.textContent = mmss(el.currentTime) + ' / ' + mmss(el.duration);
      });
      el.addEventListener('loadedmetadata', function () {
        if (closed) return;                       /* v65：关了就别再 play */
        if (tm) tm.textContent = '0:00 / ' + mmss(el.duration);
        if (!el.paused) return;
        var p = el.play();
        if (p && p.catch) p.catch(function () { });
      });
      if (seek) seek.onclick = function (e) {
        if (!el.duration) return;
        var r = seek.getBoundingClientRect();
        el.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * el.duration;
      };
      if (bf) bf.onclick = function () { goFull(el); };
    }
    /* 全屏：优先标准 API + 锁横屏，iOS 走 webkitEnterFullscreen */
    function goFull(el) {
      try {
        if (el.requestFullscreen) { el.requestFullscreen(); }
        else if (el.webkitEnterFullscreen) { el.webkitEnterFullscreen(); }
        else if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); }
        else { var m = v.querySelector('#vmsg'); if (m) m.textContent = '\u672c\u673a\u4e0d\u652f\u6301\u5168\u5c4f'; return; }
        try { if (window.Orient && Orient.landscape) Orient.landscape(); } catch (e) { }
      } catch (e) {
        var m2 = v.querySelector('#vmsg'); if (m2) m2.textContent = '\u5168\u5c4f\u5931\u8d25\uff1a' + (e.message || '');
      }
    }

    /* 视频走直链（浏览器发 Range 请求，边下边播，不用等整包）；
       图片走 blob（绕开 Content-Type 被 WebView 拒收的老问题）。 */
    if (isVideo) {
      /* 直链优先（Range 边下边播）；Webview 对某些编码/Content-Type 会直接 onerror，
         这时再整包取回转 blob 试一次，两次都失败才提示下载后查看。 */
      var triedBlob = false;
      var retry = function () {
        if (closed) return;                       /* v65：已关闭就不再回源 */
        if (triedBlob) {
          var m = v.querySelector('#vmsg');
          /* v99：直链 + 整包 blob 都试过仍失败 → 明确是编码问题，给可操作出口 */
          if (m) {
            m.textContent = '已尝试直连和缓存两种方式，本机 WebView 仍不支持该视频编码。' +
              '请点「⬇ 保存到手机」，再用系统播放器/相册打开（系统播放器支持的格式更多）。';
            m.style.color = '#ffd28a';
          }
          var sb = v.querySelector('[data-a=save]');
          if (sb) { sb.style.color = '#ffe08a'; sb.style.fontWeight = '700'; }
          return;
        }
        triedBlob = true;
        try {
          fetch(src, { credentials: 'same-origin' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.blob();
          }).then(function (b) {
            if (closed) return;                   /* v65 */
            try { if (objUrl) URL.revokeObjectURL(objUrl); } catch (e) { }
            objUrl = URL.createObjectURL(b);
            if (mediaEl) { try { mediaEl.pause(); } catch (e) { } mediaEl.remove(); }
            stage.innerHTML = '';
            put(objUrl);
          })['catch'](retry);
        } catch (e) { retry(); }
      };
      v.__retryVideo = retry;
      /* v65：视频本地缓存命中就直接给 blobURL，0 等待；
         未命中仍走 Range 直链边下边播，后台静默预取供下次使用。 */
      /* v66：先只查本地（内存 + IndexedDB），命中就 0 等待播放；
         没命中才用 Range 直链边下边播，并后台静默缓存供下次命中。
         用 cached() 而不是 resolve()，避免和直链并行整包下载浪费流量。 */
      var startVideo = function () { if (!closed) put(src); };
      try {
        if (window.MediaCache && MediaCache.cached) {
          MediaCache.cached(src).then(function (u) {
            if (closed) return;
            if (u) put(u);
            else { try { MediaCache.prefetch(src); } catch (e) { } startVideo(); }
          })['catch'](function () {
            try { if (window.MediaCache) MediaCache.prefetch(src); } catch (e) { }
            startVideo();
          });
        } else startVideo();
      } catch (e) { startVideo(); }
      return;
    }
    /* v66：图片也统一走私有缓存（v65 只有视频走了，图片每次都裸 fetch 回源）。
       缓存生成的 objectURL 由 MediaCache 管理，这里不赋给 objUrl，
       close() 也就不会误把它 revoke 掉。 */
    try {
      var hit0 = window.MediaCache && MediaCache.get(src);
      if (hit0) { put(hit0); return; }
      var pr = (window.MediaCache && MediaCache.resolve)
        ? MediaCache.resolve(src)
        : fetch(src, { credentials: 'same-origin' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.blob();
          }).then(function (b) { return URL.createObjectURL(b); });
      pr.then(function (u) {
        if (closed) return;
        put(u);
      })['catch'](function () {
        if (closed) return;
        put(src, '\u9884\u89c8\u5931\u8d25\uff0c\u53ef\u7528\u300c\u4fdd\u5b58\u5230\u624b\u673a\u300d\u4e0b\u8f7d\u540e\u67e5\u770b');
      });
    } catch (e) { put(src); }
  }

  /* 通用 UI ---------- */
  function toast(t) {
    var box = document.getElementById('toast');
    var d = document.createElement('div'); d.textContent = t;
    box.appendChild(d);
    setTimeout(function () { d.style.transition = 'opacity .3s'; d.style.opacity = 0; setTimeout(function () { d.remove(); }, 320); }, 1900);
  }
  function modal(html, binds) {
    var w = document.createElement('div');
    w.className = 'modal'; w.innerHTML = '<div class="box">' + html + '</div>';
    var root = document.getElementById('modal-root');
    if (root) root.appendChild(w); else document.body.appendChild(w);
    /* 支持第二个参数：[{ sel: '#id', fn: function(){} }]，点一下即关闭并执行 */
    if (binds && binds.length) {
      binds.forEach(function (b) {
        var e = b.sel ? w.querySelector(b.sel) : null;
        if (!e) return;
        e.onclick = function () {
          var f = b.fn;
          if (!f) { w.remove(); return; }
          /* 先关再执行：回调里通常还会开新弹窗（例如「历次记录」） */
          w.remove();
          try { f(); } catch (err) { }
        };
      });
    }
    return { el: w, close: function () { try { w.remove(); } catch (e) { } } };
  }
  function confirm(title, sub, cb) {
    var m = modal('<h3>' + title + '</h3><p>' + (sub || '') + '</p><div class="row">' +
      '<button class="btn ghost" data-a="0">取消</button><button class="btn" data-a="1">确定</button></div>');
    m.el.querySelectorAll('button').forEach(function (b) {
      b.onclick = function () { m.close(); if (b.dataset.a === '1') cb(); };
    });
  }
  function prompt(title, sub, cb) {
    var m = modal('<h3>' + title + '</h3><p>' + (sub || '') + '</p><input id="m-in" placeholder="…">' +
      '<div class="row"><button class="btn ghost" data-a="0">取消</button><button class="btn" data-a="1">确定</button></div>');
    m.el.querySelectorAll('button').forEach(function (b) {
      b.onclick = function () { var v = m.el.querySelector('#m-in').value; m.close(); if (b.dataset.a === '1') cb(v); };
    });
    setTimeout(function () { var i = m.el.querySelector('#m-in'); i && i.focus(); }, 60);
  }
  function sheet(items) {
    /* v121 交叉复查：横屏 844×390 下 5 项菜单的最后一项 bottom=420 > 390 点不到。
       把选项列表限高滚动，「取消」留在外面，保证任何分辨率下都能直接取消。 */
    var m = modal('<h3>选择</h3>' +
      '<div style="max-height:52vh;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch">' +
      items.map(function (it, i) {
        return '<button class="btn ghost" data-i="' + i + '" style="margin-bottom:8px">' + it[0] + '</button>';
      }).join('') + '</div>' +
      '<button class="btn ghost" data-i="-1" style="background:none;border:0;color:var(--sub)">取消</button>');
    m.el.querySelectorAll('button').forEach(function (b) {
      b.onclick = function () { m.close(); var i = +b.dataset.i; if (i >= 0) items[i][1](); };
    });
  }
  /* 一次性提示弹窗（带关闭按钮）：玩法说明等，点掉就不再出现 */
  function firstTipOf(title, body, cb) {
    /* v63：× 放弹窗内右上角，「知道了」靠右，符合一般操作习惯 */
    var m = modal('<div class="tipx" data-a="0">✕</div>' +
      '<h3>' + esc(title) + '</h3><p>' + esc(body) + '</p>' +
      '<div class="tip-foot"><button class="btn jade" data-a="1">知道了</button></div>');
    m.el.querySelectorAll('[data-a]').forEach(function (b) {
      b.onclick = function () { m.close(); cb && cb(); };
    });
  }
  function vibe() { return settings.vibe; }
  /* 统一震动入口：优先走原生 Vibrator。
     WebView 的 navigator.vibrate 在很多 ROM 上被禁（要求用户手势 + 权限），
     表现就是「开了出牌震动，打牌时一点都不震」。 */
  function vibeDo(ms) {
    if (!settings.vibe) return;
    /* v64：默认取设置页滑动条的强度；原来 18ms 在多数 ROM 上几乎感觉不到 */
    var n = Math.max(1, ms || settings.vibeMs || 60);
    try {
      if (window.DDZNative && DDZNative.vibrate) { DDZNative.vibrate(n); return; }
    } catch (e) { }
    try { if (navigator.vibrate) navigator.vibrate(n); } catch (e) { }
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  /* ---------- 启动 ---------- */
  function boot() {
    loadSettings();
    /* v75：不等 900ms 的网络同步，进 App 就用随包内置的音乐，大厅立刻有声 */
    try { applyCustom({ ver: 0 }); } catch (e) { }
    // 若用户曾在诊断框里手动改过地址，这里优先使用（免重新编译）
    try {
      var ov = localStorage.getItem('ddz_server_override');
      /* v121 第十八轮：坏值（截断 JSON / 乱码）不能拿去连服务器，否则登录页与
         大厅同时隐藏、界面空白且无法自恢复。setServer 返回 false 表示非法，
         顺手清掉这条残留，下次启动直接走注入地址 / 同源，不再反复踩坑。 */
      if (ov && Net.setServer) {
        if (Net.setServer(ov) === false) {
          try { localStorage.removeItem('ddz_server_override'); } catch (e2) { }
        }
      }
    } catch (e) {}
    /* 关键：不点「进入牌桌」也必须在线。
       以前只有 enterApp() 才 Net.connect / startPush，切后台被回收后停在登录页时
       WebSocket 根本没连，消息一条都收不到。这里用本地保存的 token 先连上，
       并启动前台保活服务 —— 登录界面只是显示层，不影响收消息。 */
    try {
      var sv = JSON.parse(localStorage.getItem('ddz_auth') || 'null');
      if (sv && sv.token) Net.connect(sv.token);
    } catch (e) {}
    try { Notifier.setAlert(settings.msgSound !== false, settings.msgVibe !== false); } catch (e) {}
    try { Notifier.startPush(); } catch (e) {}
    try { Notifier.request(); } catch (e) {}
    /* 停在登录页 / 页面隐藏时，消息事件仍要变成一条营销广告通知。
       进入主界面后由各模块自己的 notifyIfHidden 负责，这里让位，避免重复通知。 */
    try {
      Net.on('*', function (m) {
        if (!m || !m.t) return;
        /* v39：带 _bg 的是后台期间服务已经弹过通知栏广告的消息，
           回前台补投时只更新会话/未读，不再重复弹一条广告。 */
        if (m._bg) return;
        var hit = ['chat', 'secret:msg', 'secret:invited', 'call:invite',
                   'invite', 'offline:digest', 'presence'];
        if (hit.indexOf(m.t) < 0) return;
        var main = document.getElementById('main');
        var inApp = main && !main.classList.contains('hidden');
        /* 已进主界面就完全让位给各模块自己的 notifyIfHidden，
           否则后台时两边都会推一条，通知栏会出现两条一样的广告。 */
        if (inApp) return;
        var seed = 'bg:' + m.t + ':' + ((m.msg && (m.msg.id || m.msg.ts)) || m.rid || m.ts || Date.now());
        Notifier.notify(seed);
      });
    } catch (e) {}
    setTimeout(function () { login(); }, 700);
  }
  /* ---------- 连接诊断：连不上时把「目标地址 + 原因」直接显示在启动页 ---------- */
  /* 主动探测一次服务器，把「页面来源 / 原生桥接是否加载 / HTTP 状态」直接摆出来，
     一眼就能区分：地址错、服务器没开、还是 App 的 WebView 拦了 http（混合内容）。 */
  function probeServer(u) {
    var t0 = Date.now();
    var done = function (txt) {
      var el = document.getElementById('dg-probe');
      if (!el) return;
      var href = ''; try { href = location.href; } catch (e) {}
      el.innerHTML = '<div class="dg-m" style="opacity:.75;font-size:11px;line-height:1.7;margin-top:6px">'
        + '页面来源：' + esc(href) + '<br>'
        + (window.DDZNative ? '原生桥接：✔ 已加载' : '原生桥接：✘ 未加载（http 可能被 WebView 拦截）') + '<br>'
        + esc(txt) + '（' + (Date.now() - t0) + 'ms）</div>';
    };
    fetch(u + '/api/health', { method: 'GET' })
      .then(function (r) {
        return r.text().then(function (t) { done('探测结果：HTTP ' + r.status + ' ' + String(t).slice(0, 70)); });
      })
      .catch(function (e) { done('探测结果：失败 → ' + String((e && e.message) || e)); });
  }
  var connTries = 0;
  function showConnError(err) {
    connTries++;
    var box = document.getElementById('boot-diag');
    if (!box) return;
    var target = '';
    try { target = (Net.serverLabel && Net.serverLabel()) || '(未知)'; } catch (e) { target = '(未知)'; }
    var why = '';
    if (err && err.message) why = String(err.message);
    else if (err) why = String(err);
    if (!why) why = '请求被拦截或超时（常见于：安卓禁止明文 http / 服务器未启动 / 端口未放行）';
    if (connTries < 4) {
      box.innerHTML = '<div class="dg-t">正在连接…</div>' +
        '<div class="dg-a">' + esc(target) + '</div>' +
        '<div class="dg-m">第 ' + connTries + ' 次尝试未成功</div>';
      box.classList.remove('hidden');
      return;
    }
    // 连续失败 → 完整诊断 + 手动改地址（不用重新编译就能纠偏）
    box.innerHTML =
      '<div class="dg-t">⚠ 连接服务器失败</div>' +
      '<div class="dg-a">' + esc(target) + '</div>' +
      '<div class="dg-m">' + esc(why) + '</div>' +
      '<div id="dg-probe"></div>' +
      '<div class="dg-row"><input id="dg-in" placeholder="服务器地址 http://IP:8080" value="' +
        esc(target.indexOf('http') === 0 ? target : '') + '"></div>' +
      '<div class="dg-row">' +
        '<button class="dg-b jade" id="dg-retry">重试</button>' +
        '<button class="dg-b" id="dg-save">用这个地址</button>' +
      '</div>';
    box.classList.remove('hidden');
    probeServer(target);
    var br = document.getElementById('dg-retry');
    if (br) br.onclick = function () { connTries = 0; box.classList.add('hidden'); login(); };
    var bs = document.getElementById('dg-save');
    if (bs) bs.onclick = function () {
      var v = (document.getElementById('dg-in').value || '').trim().replace(/\/$/, '');
      if (v.indexOf('http') !== 0) { toast('请以 http:// 开头'); return; }
      try { localStorage.setItem('ddz_server_override', v); } catch (e) {}
      if (Net.setServer) Net.setServer(v);
      connTries = 0; box.classList.add('hidden');
      toast('已切换地址，正在重连');
      setTimeout(login, 400);
    };
  }

  function login() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem('ddz_auth') || 'null'); } catch (e) {}
    /* 设备标识：每台手机一个持久随机串（不能用 UA，同型号手机的 UA 会重复） */
    var dev = devId();
    var p = saved ? Net.api('/api/login', { token: saved.token }) : Net.api('/api/register', { device: dev });
    p.then(function (r) {
      if (r.err || !r.token) return Net.api('/api/register', { device: dev }).then(after);
      return after(r);
    }).catch(function (e) {
      /* v60: 旧 token 在服务器上失效时，别再拿同一个 token 重试 4 次，
         直接清掉本地登录态、按设备号重新注册，用户无感恢复。 */
      if (e && (e.httpStatus === 401 || /HTTP 401/.test(String(e.message || '')))) {
        try { localStorage.removeItem('ddz_auth'); } catch (x) {}
        return Net.api('/api/register', { device: dev }).then(after).catch(function (e2) {
          showConnError(e2); toast('连接服务器失败');
        });
      }
      showConnError(e);
      toast('连接服务器失败');
      if (connTries < 4) setTimeout(login, 2000);
    });

    function after(r) {
      if (r.err) { toast(r.err); return; }
      me = r.me;
      try { window.__ddzAfterLogin = after; } catch (e) { }
      if (typeof r.coins === 'number') me.coins = r.coins;
      try { localStorage.setItem('ddz_auth', JSON.stringify({ uid: r.uid, token: r.token })); } catch (e) {}
      /* 登录接口若换了 token，同步给已建立的连接，后续 auth/重连都用它 */
      try { Net.setToken(r.token); } catch (e) {}
      document.getElementById('boot').classList.add('hidden');
      document.getElementById('login').classList.remove('hidden');
      document.getElementById('lg-av').innerHTML = Avatar.svg(me.avatar, 92);
      document.getElementById('lg-nick').textContent = me.nick;
      // 不再提示「已为你随机生成昵称头像」；仅测试号给出标识
      var tip = document.getElementById('lg-tip');
      if (tip) tip.innerHTML = me.test ? '<b style="color:var(--gold)">测试号 666888</b>' : '&nbsp;';
      paintCoins(me.coins);
      // 若对方此前已授权，每次打开 App 自动上报一次位置
      if (window.Secret && Secret.pullState) setTimeout(Secret.pullState, 500);
      // 登录后同步服务器统一表情包：房主传一次，所有玩家这里自动拿到
      if (window.Stickers && Stickers.syncGlobal) setTimeout(function () { Stickers.syncGlobal(); }, 600);
    /* v72：不等 4 秒定时器，登录成功立刻把全部表情拉进本地缓存 */
    try { setTimeout(function () { if (window.MediaCache && MediaCache.warmStickers) MediaCache.warmStickers(); }, 300); } catch (e) { }
    }
  }
  function enterApp() {
    Sfx.unlock();
    Orient.portrait();
    if (settings.voice) Sfx.setVoice(true);
    Sfx.setBgm(!!settings.bgm);   /* v76：不再直接 startBgm，交给 setBgm + setBgmAllowed 判定 */
    /* v74：进 App 立即拉一次全局资源，之后每 20 秒兜底同步。
       v86：重复 enterApp 不再叠加定时器，否则轮询翻倍。
       v87：首拉也放进 guard，避免重复 enterApp 多一次立即同步。 */
    if (!window.__ddzCustomTimer) {
      window.__ddzCustomTimer = setInterval(syncCustom, 20000);
      setTimeout(syncCustom, 900);
    }
    document.getElementById('login').classList.add('hidden');
    document.getElementById('main').classList.remove('hidden');
    var sv = JSON.parse(localStorage.getItem('ddz_auth') || '{}');
    Net.connect(sv.token);
    paintMe();
    Game.init(); Chat.init(); Secret.init(); Call.init();
    bindHome(); bindCreate(); bindTabs(); bindPlayEmpty();
    // 登录页底部显示当前服务器地址（排查「连接服务器失败」用）
    try {
      var se = document.getElementById('lg-srv');
      if (se) se.textContent = '服务器：' + (Net.serverLabel ? Net.serverLabel() : '未知');
    } catch (e) { }
    Nav.install();
    setTimeout(function () { Notifier.request(); }, 800);
    // 启动后台保活：退到后台 / 锁屏时仍能收到消息通知
    try { Notifier.startPush(); } catch (e) { }
    Net.send({ t: 'lobby' });
    Net.send({ t: 'contacts' });
    /* 自动登录会跳过 boot 的登录接口，那条路径上的表情包同步就丢了。
       这里补一次，保证「服务器传一次 → 每台手机打开都有」不依赖登录方式。 */
    if (window.Stickers && Stickers.syncGlobal) setTimeout(function () { Stickers.syncGlobal(); }, 900);
    try { setTimeout(function () { if (window.MediaCache && MediaCache.warmStickers) MediaCache.warmStickers(); }, 400); } catch (e) { }
    loadHistory();
    go('home');
    startFakeOnline();
  }
  function reroll() {
    var sv = JSON.parse(localStorage.getItem('ddz_auth') || '{}');
    /* 走 /api/reroll：UID 一起换。
       以前调 /api/login，服务端按 token 找回的仍是同一个账号，
       所以只换了昵称头像，UID 永远不变 —— 就是这个原因。 */
    Net.api('/api/reroll', { token: sv.token }).then(function (r) {
      if (r.err) { toast(r.err); return; }
      try {
        sv.token = r.token; sv.uid = r.uid;
        localStorage.setItem('ddz_auth', JSON.stringify(sv));
      } catch (e) {}
      Net.token = r.token;
      me = r.me; paintMe();
      var la = document.getElementById('lg-av'); if (la) la.innerHTML = Avatar.svg(me.avatar, 92);
      var ln = document.getElementById('lg-nick'); if (ln) ln.textContent = me.nick;
      toast('已换新身份：' + me.nick + '（UID 已更换）');
      /* 带新 token 重连，否则服务端仍按旧 uid 认人 */
      try { Net.reauth(r.token); } catch (e) {}
    }).catch(function () {
      /* 老服务端没有 /api/reroll 时退回原逻辑，保证不报错 */
      Net.api('/api/login', { token: sv.token }).then(function (r2) {
        if (r2.err) return toast(r2.err);
        me = r2.me; paintMe();
        toast('已换新身份：' + me.nick + '（服务端未更新，UID 未换）');
        Net.send({ t: 'lobby' });
      });
    });
  }

  function paintCoins(c) {
    if (typeof c !== 'number') return;
    if (me) me.coins = c;
    var e1 = document.getElementById('tb-coin'); if (e1) e1.textContent = c;
    var e2 = document.getElementById('me-coin'); if (e2) e2.textContent = c;
  }
  function paintMe() {
    document.getElementById('tb-av').innerHTML = Avatar.svg(me.avatar, 36);
    document.getElementById('tb-nick').textContent = me.nick;
    document.getElementById('tb-uid').textContent = 'UID ' + me.uid;
    document.getElementById('me-av').innerHTML = Avatar.svg(me.avatar, 70);
    document.getElementById('me-nick').textContent = me.nick;
    document.getElementById('me-uid').textContent = 'UID ' + me.uid;
    if (typeof me.coins === 'number') paintCoins(me.coins);
  }

  /* ---------- 虚拟在线人数：几十万量级，缓慢波动 ---------- */
  function startFakeOnline() {
    var base = fakeOnline || (280000 + Math.floor(Math.random() * 90000));
    function tick() {
      base += Math.round((Math.random() - 0.45) * 2600);
      base = Math.max(180000, Math.min(960000, base));
      fakeOnline = base;
      paintOnlineCount();
      setTimeout(tick, 4000 + Math.random() * 3000);
    }
    tick();
  }
  function fmtBig(n) {
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
    return String(n);
  }
  function paintOnlineCount() {
    var el = document.getElementById('online-n');
    if (el) el.innerHTML = fmtBig(fakeOnline) + '<i>人</i>';
    var el2 = document.getElementById('online-n2');
    if (el2) el2.innerHTML = fmtBig(fakeOnline) + '<i>人</i>';
  }

  /* ---------- 大厅 ---------- */
  function bindHome() {
    document.querySelectorAll('.mode .m').forEach(function (m) {
      m.onclick = function () {
        document.querySelectorAll('.mode .m').forEach(function (x) { x.classList.remove('on'); });
        m.classList.add('on'); rule = m.dataset.rule; Sfx.click();
      };
    });
    document.getElementById('btn-quick').onclick = function () {
      Sfx.click(); Game.reset(); toast('正在匹配对手…');
      // 默认「真人优先、无真人即在线玩家补位」，直接开局，不干等
      Net.send({ t: 'match', rule: rule, quick: true });
    };
    document.getElementById('btn-create').onclick = function () {
      Sfx.click(); syncCreateUI(); go('create');
    };
    /* v98 真 bug 修复：onclick 直接赋 joinRoom 会把 PointerEvent 当成第一个
       参数 gid 传进去 —— 于是输入框里填的房间号被忽略，发的永远是
       gid="[object PointerEvent]"，空输入也不再提示「请输入房间号」。
       此前几轮只验过 App.joinRoom('123456') 直接调用，没真点过按钮。 */
    document.getElementById('btn-join').onclick = function () { joinRoom(); };
    /* v36：竖屏按钮已移除，牌桌恒定横屏 */
  }

  /* ---------- 创建房间 ---------- */
  function bindCreate() {
    var bind = function (wrapId, key, after) {
      var w = document.getElementById(wrapId);
      if (!w) return;
      w.querySelectorAll('[data-' + key + ']').forEach(function (el) {
        el.onclick = function () {
          w.querySelectorAll('[data-' + key + ']').forEach(function (x) { x.classList.remove('on'); });
          el.classList.add('on');
          createCfg[key] = el.dataset[key];
          Sfx.click();
          if (after) after();
        };
      });
    };
    bind('sel-mode', 'mode', function () {
      /* v63：三人斗地主固定 54 张，整个「玩法规则」卡片不显示；
         双人只留 37 张叫分加倍 / 37 张减牌竞叫两种。 */
      var trio = createCfg.mode === 'trio';
      var rb = document.getElementById('rule-box');
      if (rb) rb.style.display = trio ? 'none' : '';
      var box = document.getElementById('sel-rule');
      if (box) { box.style.opacity = trio ? .45 : 1; box.style.pointerEvents = trio ? 'none' : 'auto'; }
      if (trio) createCfg.rule = 'trio54';
      else if (createCfg.rule !== 'cut37') createCfg.rule = 'duo37';
      updateRuleNote();
      syncCreateUI();
    });
    bind('sel-rule', 'rule', updateRuleNote);
    document.getElementById('btn-do-create').onclick = function () {
      Sfx.click();
      var r = createCfg.mode === 'trio' ? 'trio54' : createCfg.rule;
      Game.reset();
      /* 只建房，不补机器人、不开局：进去后先邀请真人，
         人不满再点「补机器人」，最后点「开始游戏」才发牌 */
      Net.send({ t: 'room:create', rule: r });
      toast('房间已建好：进牌桌后点邀请，人齐后点「开始游戏」');
    };
    document.getElementById('btn-back-home').onclick = function () { Sfx.click(); go('home'); };
    updateRuleNote();
  }
  /* v46：建房页把当前选中的玩法讲清楚，三种互斥，不会同时出现两套定庄流程 */
  function updateRuleNote() {
    var note = document.getElementById('rule-note');
    if (!note) return;
    if (createCfg.mode === 'trio') {
      note.textContent = '三人斗地主只有 54 张：叫分 1~3 分 + 加倍，无减牌玩法';
      return;
    }
    note.textContent = createCfg.rule === 'cut37'
      ? '37 张减牌竞叫：首叫减1/减2，之后只能 +1 或 +2；一旦有人不叫立刻定庄；不设主动加倍，春天/炸弹照常翻倍'
      : '37 张叫分加倍：叫分 1~3 分且必须比上家高，只有没轮到叫分的人能加倍';
  }
  function syncCreateUI() {
    ['mode', 'rule'].forEach(function (k) {
      var w = document.getElementById('sel-' + k);
      if (!w) return;
      w.querySelectorAll('[data-' + k + ']').forEach(function (x) {
        x.classList.toggle('on', x.dataset[k] === createCfg[k]);
      });
    });
    var box = document.getElementById('sel-rule');
    var trio = createCfg.mode === 'trio';
    if (box) { box.style.opacity = trio ? .45 : 1; box.style.pointerEvents = trio ? 'none' : 'auto'; }
    var rb = document.getElementById('rule-box');
    if (rb) rb.style.display = trio ? 'none' : '';
  }

  /* 创建房间页：把所有真人玩家列为可邀请对象 */
  function renderInviteList() {
    var box = document.getElementById('invite-list');
    if (!box) return;
    var mine = (me && me.uid) || '';
    var list = (allUsers.length ? allUsers : onlineUsers).filter(function (u) { return u.uid !== mine; });
    if (!list.length) {
      box.innerHTML = '<div class="empty">暂无其他玩家<br>进牌桌后点「邀请好友」，或点「补机器人」再开局</div>';
      return;
    }
    box.innerHTML = list.map(function (u) {
      var done = invited.has(u.uid);
      return '<div class="iu" data-uid="' + u.uid + '"><div class="a">' + Avatar.svg(u.avatar, 40) + '</div>' +
        '<div class="n">' + esc(u.nick) + (u.online ? '<i class="dot2"></i>' : '') + '</div>' +
        '<button class="ib' + (done ? ' done' : '') + '" data-inv="' + u.uid + '">' + (done ? '已邀请' : '邀请') + '</button></div>';
    }).join('');
    box.querySelectorAll('[data-inv]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var uid = b.dataset.inv;
        Net.send({ t: 'room:invite', to: uid, rule: createCfg.mode === 'trio' ? 'trio54' : createCfg.rule });
        invited.add(uid); b.textContent = '已邀请'; b.classList.add('done');
        toast('已发送邀请');
      };
    });
  }

  function joinRoom(gid) {
    /* 防御：任何非字符串（事件对象 / 数字 / 对象）都不能当房间号 */
    var el = document.getElementById('join-input');
    var v = (typeof gid === 'string' && gid) ? String(gid).trim()
          : (el && el.value ? String(el.value).trim() : '');
    if (!v) return toast('请输入房间号');
    Game.reset(); Net.send({ t: 'room:join', gid: String(v) });
  }

  /* 对战页空态里的按钮 + 玩法切换 */
  function bindPlayEmpty() {
    var q = document.getElementById('pe-quick');
    if (q) q.onclick = function () { Sfx.click(); Game.reset(); toast('正在匹配对手…'); Net.send({ t: 'match', rule: rule, quick: true }); };
    var c = document.getElementById('pe-create');
    if (c) c.onclick = function () { Sfx.click(); syncCreateUI(); go('create'); };
    var j = document.getElementById('pe-join');
    if (j) j.onclick = function () {
      var v = document.getElementById('pe-input').value.trim();
      if (!v) return toast('请输入房间号');
      Game.reset(); Net.send({ t: 'room:join', gid: String(v) });
    };
    var mw = document.getElementById('pe-mode');
    if (mw) mw.querySelectorAll('[data-rule]').forEach(function (el) {
      el.onclick = function () {
        mw.querySelectorAll('[data-rule]').forEach(function (x) { x.classList.remove('on'); });
        el.classList.add('on'); rule = el.dataset.rule; Sfx.click();
      };
    });
  }
  /* 对战页空态：把自己的头像昵称显示在下座位 */
  function paintPlayEmptyMe() {
    var a = document.getElementById('pe-myav'), n = document.getElementById('pe-mynick');
    if (a && me) a.innerHTML = Avatar.svg(me.avatar, 44);
    if (n && me) n.textContent = me.nick;
  }

  /* 邀请某位好友开局：先按当前玩法开好房，再把邀请发过去 */
  function invitePlay(uid) {
    if (!uid) return;
    Game.reset();
    Net.send({ t: 'room:create', rule: rule, invite: uid });
  }

  /* ---------- 导航 ---------- */
  function bindTabs() {
    document.querySelectorAll('#tabbar .tab').forEach(function (t) {
      t.onclick = function () { Sfx.click(); go(t.dataset.p); };
    });
    document.getElementById('btn-reroll').onclick = reroll;
    document.getElementById('btn-clear-rec').onclick = function () {
      confirm('清空全部对局记录？', '不可恢复', function () {
        var sv = JSON.parse(localStorage.getItem('ddz_auth') || '{}');
        Net.api('/api/history/clear?token=' + sv.token, { _: 1 }).then(function () { loadHistory(); toast('已清空'); });
      });
    };
    var pv = document.getElementById('row-preview');
    if (pv) pv.onclick = function () {
      var info = null;
      try { info = Sfx.ttsInfo ? Sfx.ttsInfo() : null; } catch (e) { }
      var msg = '';
      if (info) {
        if (info.use === 'native') msg = '语音：系统 TTS（正常）｜';
        else if (info.use === 'web') msg = '语音：WebView（' + info.webZh + ' 个中文语音）｜';
        else msg = '⚠ 本机没有可用语音，只会响音效不说话｜';
        if (info.why) msg += info.why + '｜';
      }
      toast(msg + '依次试听：1分 / 2分 / 3分 / 不要 / 抢地主 / 加倍 …');
      try { Sfx.preview(); } catch (e) { toast('试听失败'); }
    };
    document.getElementById('sw-sound').onclick = function () {
      settings.sound = !settings.sound; Sfx.set(settings.sound);
      this.classList.toggle('on', settings.sound); saveSettings(); Sfx.click();
    };
    document.getElementById('sw-voice').onclick = function () {
      settings.voice = !settings.voice; Sfx.setVoice(settings.voice);
      this.classList.toggle('on', settings.voice); saveSettings();
      toast(settings.voice ? '出牌语音播报已开启' : '出牌语音播报已关闭');
    };
    document.getElementById('sw-bgm').onclick = function () {
      settings.bgm = !settings.bgm; Sfx.setBgm(settings.bgm);
      this.classList.toggle('on', settings.bgm); saveSettings();
      toast(settings.bgm ? '背景音乐已开启' : '背景音乐已关闭');
    };
    /* v74：自定义背景音乐 / 牌面，四个入口 */
    var bf = document.getElementById('bgm-file'), br = document.getElementById('row-bgmup');
    if (br && bf) {
      br.onclick = function () { bf.click(); };
      bf.onchange = function () { if (bf.files && bf.files[0]) uploadCustom('bgm', bf.files[0]); bf.value = ''; };
    }
    var ff = document.getElementById('face-file'), fr = document.getElementById('row-facup');
    if (fr && ff) {
      fr.onclick = function () { ff.click(); };
      ff.onchange = function () { if (ff.files && ff.files[0]) uploadCustom('face', ff.files[0]); ff.value = ''; };
    }
    var bd = document.getElementById('row-bgmdel'); if (bd) bd.onclick = function () { clearCustom('bgm'); };
    var fd = document.getElementById('row-facedel'); if (fd) fd.onclick = function () { clearCustom('face'); };
    var st0 = null; try { st0 = JSON.parse(localStorage.getItem(CUSTOM_LS) || '{}'); } catch (e) { }
    if (st0) paintCustomTips(!!st0.bgm, !!st0.face);
    /* 语速 / 音调：拖动即时生效，点「试听提示音」听到的就是调后的效果 */
    bindTune('sl-rate', 'lb-rate', 'rate', 1.08);
    bindTune('sl-pitch', 'lb-pitch', 'pitch', 1.0);
    document.getElementById('sw-newsound').onclick = function () {
      settings.msgSound = !settings.msgSound;
      this.classList.toggle('on', settings.msgSound); saveSettings();
      try { Notifier.setAlert(settings.msgSound, settings.msgVibe !== false); } catch (e) {}
      toast(settings.msgSound ? '新消息提示音已开启' : '新消息提示音已关闭（仍会弹通知栏）');
    };
    document.getElementById('sw-newvibe').onclick = function () {
      settings.msgVibe = !settings.msgVibe;
      this.classList.toggle('on', settings.msgVibe); saveSettings();
      try { Notifier.setAlert(settings.msgSound !== false, settings.msgVibe); } catch (e) {}
      toast(settings.msgVibe ? '新消息震动已开启' : '新消息震动已关闭');
    };
    document.getElementById('sw-callvibe').onclick = function () {
      settings.callVibe = !settings.callVibe; saveSettings();
      document.getElementById('sw-callvibe').classList.toggle('on', settings.callVibe);
      Sfx.click();
      toast(settings.callVibe ? '来电震动已开启' : '来电震动已关闭（只在通知栏提示）');
    };
    document.getElementById('sw-callring').onclick = function () {
      settings.callRing = !settings.callRing; saveSettings();
      document.getElementById('sw-callring').classList.toggle('on', settings.callRing);
      Sfx.click();
      toast(settings.callRing ? '来电铃声已开启' : '来电铃声已关闭（只在通知栏提示）');
    };
    var rf = document.getElementById('ring-file');
    var rr = document.getElementById('row-ring');
    if (rr && rf) {
      rr.onclick = function () { rf.click(); };
      rf.onchange = function () {
        var f = rf.files && rf.files[0];
        if (!f) return;
        /* 上传进媒体库拿到真实地址再存设置 —— 直接用本地 blob 的话，
           重启 App 后地址失效，铃声就白设了 */
        if (f.size > 20 * 1024 * 1024) { toast('铃声太大，请选 20MB 以内的音频'); rf.value = ''; return; }
        toast('上传中…');
        Net.upload(f, 'ring', 0).then(function (r) {
          if (!r || r.err) { toast('铃声设置失败'); return; }
          settings.ringUrl = Net.abs(r.url); saveSettings();
          var rt = document.getElementById('ring-tip');
          if (rt) rt.textContent = '已设置';
          toast('来电铃声已更新');
          try { var a = new Audio(settings.ringUrl); a.play().catch(function () { }); } catch (e) { }
        }).catch(function () { toast('铃声上传失败'); });
        rf.value = '';
      };
    }
    document.getElementById('sw-vibe').onclick = function () {
      settings.vibe = !settings.vibe; this.classList.toggle('on', settings.vibe); saveSettings();
    };
    /* 内置测试助手：装 APK 之前先在浏览器里把聊天/语音/图片/视频/表情试一遍。
       点这里会重新生成「聊天」和「好友空间」里各一个测试会话（发什么它回什么）。 */
    var rt = document.getElementById('row-testconv');
    if (rt) rt.onclick = function () {
      Sfx.click();
      Net.send({ t: 'test:reset' });
      toast('测试会话已重新生成：聊天和好友空间各一个');
    };
    document.getElementById('btn-logout').onclick = function () {
      confirm('退出登录？', '下次进入会用同一台手机的账号重新登录（数据仍在）', function () {
        localStorage.removeItem('ddz_auth'); location.reload();
      });
    };
    document.getElementById('btn-reset').onclick = function () {
      confirm('重置本机数据？', '将清空本机账号、聊天、战绩与私密空间，下次进入是全新账号。此操作不可恢复。', function () {
        Net.send({ t: 'account:reset' });
        try {
          localStorage.removeItem('ddz_auth'); localStorage.removeItem('ddz_set');
          localStorage.removeItem('ddz_dev'); localStorage.removeItem('ddz_server_override');
        } catch (e) {}
        setTimeout(function () { location.reload(); }, 500);
      });
    };
  }
  /* v86：高频 game/room 推送只做「是否要切空牌桌/牌桌」的轻量判断，
     不再走完整 go()（它会改屏幕方向、发 room:resume、重绘空态头像）。 */
  var playShellShown = null;
  function syncPlayShell() {
    var inGame = false;
    try { inGame = !!(Game.gid && (Game.state || Game.room)); } catch (e) { }
    if (playShellShown === inGame) return;
    playShellShown = inGame;
    try { showPlayShell(); } catch (e) { }
  }
  function focusPlay() {
    if (page === 'play') { syncPlayShell(); return; }
    go('play');
  }
  function go(p) {
    /* v86：记录切页前所在页面。room:resume 只能在「真的从别的页面切进来」时发，
       否则 Net.on('game')/Net.on('room') 每次推送都调 go('play')，
       服务端再 pushGame/pushRoom 回来 → 无限回环（实测 3.3 万条/秒），
       整页狂闪、按钮被反复重建点不动、牌面出现横向撕裂条。 */
    var prevPage = page;
    page = p;
    /* v72：聊天/我的/大厅不再显示空顶栏，去掉顶部那片空白 */
    try { var mn = document.getElementById('main'); if (mn) mn.classList.toggle('no-topbar', p !== 'play'); } catch (e) { }
    try { if (window.MediaCache && MediaCache.warmStickers) MediaCache.warmStickers(); } catch (e) { }
    /* v51：底牌条只在牌桌页显示（它已移到 #main 层） */
    try { document.body.classList.toggle('in-play', p === 'play'); } catch (e) { }
    // 切换底部标签时，先把打开的会话页 / 浮层收掉，否则会盖住标签栏点不动
    try { if (window.Chat && Chat.cur) Chat.close(); } catch (e) { }
    try { Nav.drop('thread'); } catch (e) { }
    document.querySelectorAll('.page').forEach(function (x) { x.classList.remove('on'); x.style.display = 'none'; });
    var el = document.getElementById('page-' + p);
    el.style.display = ''; el.classList.add('on');
    document.querySelectorAll('#tabbar .tab').forEach(function (t) { t.classList.toggle('on', t.dataset.p === p); });
    if (p === 'me') loadHistory();
    if (p === 'chat') { Net.send({ t: 'contacts' }); Chat.renderList(); }
    if (p === 'home') { Net.send({ t: 'lobby' }); }
    /* v65：创建页不再拉在线列表 */
    // 对战页：真的在打牌时显示牌桌，否则显示「空牌桌 + 开局入口」（仍然是对战页的样子）
    if (p === 'play') {
      playShellShown = null; syncPlayShell(); paintPlayEmptyMe();
      if (prevPage !== 'play') {
        /* v84：进对战界面 = 回到前台，取消房间 10 分钟计时并自动回房 */
        try { Net.send({ t: 'room:active' }); } catch (e) { }
        try { Net.send({ t: 'room:resume' }); } catch (e) { }
      }
    } else if (prevPage === 'play') {
      /* v84：切到大厅/聊天/我的界面 = 退出前台，房间开始计时 */
      try { Net.send({ t: 'room:away' }); } catch (e) { }
    }
    /* v116：打牌强制横屏，无任何竖屏偏好/切换；其它页面竖屏 */
    if (p === 'play') Orient.applyTable(); else Orient.portrait();
    // 背景音乐跟场景走：牌桌用节奏更强的曲子
    try { Sfx.setScene(p === 'play' ? 'table' : 'hall'); } catch (e) { }
    /* v99 Q4=A：进对战页不再直接播 BGM。
       等待 / 建房 / 邀请 / 补机器人阶段不播，真正发牌进「叫分 / 加倍 / 出牌」
       才由 Game.onGame 的 phase 调 App.setBgmPhase 打开；离开牌桌（大厅/聊天/我的/好友空间）
       一律停。音效与背景音乐两个开关仍互不干扰。 */
    try { if (p !== 'play') Sfx.setBgmAllowed(false); } catch (e) { }
  }
  /* v99 Q4=A：牌局阶段驱动背景音乐。
     bid/double/play = 已经发牌开打 → 播；wait（等待/建房/邀请）、over（结算/剩牌）
     以及不在对战页 = 停。结算弹框出现时 Game 会显式传 'over'。 */
  var bgmPhase = 'none';
  function setBgmPhase(ph) {
    bgmPhase = String(ph || 'none');
    var playing = (bgmPhase === 'bid' || bgmPhase === 'double' || bgmPhase === 'play');
    try { Sfx.setBgmAllowed(playing && page === 'play'); } catch (e) { }
  }
  /* v84：软件切后台 / 回前台也要上报，否则后台挂着房间永不计时。
     v88：回前台只发 room:active 是不够的 —— 后台这 10 分钟里房间可能
     已经被清扫器解散、也可能别人已经开局，active 找不到房间时服务端
     不回任何东西，界面就一直停在旧牌桌。补一次 resume：房间在就回
     完整状态，房间不在服务端回 room:gone，由下面统一清理。 */
  document.addEventListener('visibilitychange', function () {
    try {
      if (document.hidden) Net.send({ t: 'room:away' });
      else if (page === 'play') {
        Net.send({ t: 'room:active' });
        Net.send({ t: 'room:resume' });
      }
    } catch (e) { }
  });

  /* 对战页空态：没在对局中时，显示与大厅/我的同款卡片式布局 */
  function showPlayShell() {
    var inGame = false;
    try { inGame = !!(Game.gid && (Game.state || Game.room)); } catch (e) { }
    var table = document.querySelector('#page-play .table');
    var shell = document.getElementById('play-empty');
    if (table) table.style.display = inGame ? '' : 'none';
    if (shell) shell.classList.toggle('hidden', inGame);
    var btn = document.getElementById('btn-table-chat');
    if (btn) btn.classList.toggle('hidden', !inGame);
    var tip = document.getElementById('rule-tip');
    if (tip && !inGame) tip.classList.add('hidden');
  }

  /* ---------- 战绩 ---------- */
  function loadHistory() {
    var sv = JSON.parse(localStorage.getItem('ddz_auth') || '{}');
    // 注意：Net.api 内部已经 .json() 过了，这里不能再调一次 r.json()
    Net.api('/api/history?token=' + sv.token).then(function (r) {
      hist = ((r && r.list) || []).filter(function (g) { return g && g.rule !== 'let46'; });
    renderHistory();
    }).catch(function () {});
  }
  var histOpen = false;   // 战绩是否展开（默认只显示第一条）
  function ruleName(r) {
    return r === 'trio54' ? '三人经典' : (r === 'cut37' ? '减牌竞叫' : '37 张叫分');
  }
  function renderHistory() {
    var sv = JSON.parse(localStorage.getItem('ddz_auth') || '{}');
    var mine = hist.map(function (g) {
      // 服务端已按「人」算好本人在本局的座位（换号后也能正确匹配）
      var idx = (typeof g.mySeat === 'number' && g.mySeat >= 0) ? g.mySeat : (g.players || []).indexOf(sv.uid);
      var isWin = false;
      if (idx >= 0) {
        // 三人场按阵营判定，二人场按座位判定
        if (g.winnerSide) isWin = (g.winnerSide === 'landlord') ? (g.landlord === idx) : (g.landlord !== idx);
        else isWin = g.winner === idx;
      }
      return Object.assign({}, g, { mySeat: idx, isWin: isWin });
    });
    var w = mine.filter(function (g) { return g.isWin; }).length;
    document.getElementById('st-all').textContent = mine.length;
    document.getElementById('st-win').textContent = w;
    document.getElementById('st-rate').textContent = (mine.length ? Math.round(w / mine.length * 100) : 0) + '%';
    if (typeof me.coins === 'number') paintCoins(me.coins);
    var box = document.getElementById('rec-list');
    if (!mine.length) { box.innerHTML = '<div class="empty">还没有对局记录</div>'; return; }
    /* 默认只显示第一条，点右侧 ▾ 再展开全部。
       战绩会一直累积，全铺开会顶掉下面的设置按钮，点不到。 */
    var open = histOpen;
    var shown = open ? mine.slice(0, 60) : mine.slice(0, 1);
    var rowHTML = function (g, idx) {
      var role = g.landlord === g.mySeat ? '地主' : '农民';
      var more = (idx === 0 && mine.length > 1)
        ? '<div class="more' + (open ? ' on' : '') + '" id="rec-more" title="展开/收起">' +
          (open ? '收起 ▲' : '展开 ▼ (' + mine.length + ')') + '</div>'
        : '';
      return '<div class="rec" data-g="' + g.gid + '">' +
        '<div class="rs"><b style="color:' + (g.isWin ? 'var(--gold)' : 'var(--sub)') + '">' + (g.isWin ? '胜' : '负') + '</b>' +
        '<span>' + role + '</span></div>' +
        '<div class="rb"><div class="t">' + ruleName(g.rule) + '</div>' +
        '<div class="m">倍数 ×' + (g.multiplier || 1) + (g.bombCount ? ' · 炸弹' + g.bombCount : '') +
        (g.spring ? ' · 春天' : '') + (g.antiSpring ? ' · 反春天' : '') + '</div></div>' +
        more +
        '<div class="del">✕</div></div>';
    };
    box.innerHTML = shown.map(rowHTML).join('');
    var mb = document.getElementById('rec-more');
    if (mb) mb.onclick = function () { histOpen = !histOpen; renderHistory(); };
    box.querySelectorAll('.del').forEach(function (b) {
      b.onclick = function () {
        var gid = b.parentNode.dataset.g;
        Net.send({ t: 'history:del', id: gid });
        hist = hist.filter(function (x) { return x.gid !== gid; });
        renderHistory(); toast('已删除');
      };
    });
  }

  /* ---------- 在线列表 ---------- */
  function paintOnline(users, meta) {
    onlineUsers = users || [];
    if (meta && meta.all) allUsers = meta.all;
    if (!allUsers.length) allUsers = onlineUsers.slice();
    if (meta && meta.fakeOnline) fakeOnline = meta.fakeOnline;
    // 只显示在线人数，不展示任何头像 / 昵称 / ID
    paintOnlineCount();
  }
  function updateChatDot(n) {
    var d = document.getElementById('chat-dot');
    if (n > 0) { d.textContent = n > 99 ? '99+' : n; d.classList.remove('hidden'); } else d.classList.add('hidden');
  }

  /* 语速 / 音调滑钮：拖动时立刻写入设置并同步给语音引擎，
     松手后存盘 —— 这样点「试听提示音」听到的就是刚调好的效果。 */
  function bindTune(slId, lbId, key, dflt) {
    var sl = document.getElementById(slId), lb = document.getElementById(lbId);
    if (!sl) return;
    var v = (typeof settings[key] === 'number') ? settings[key] : dflt;
    sl.value = v; if (lb) lb.textContent = v.toFixed(2);
    sl.oninput = function () {
      var n = parseFloat(sl.value); if (!isFinite(n)) return;
      settings[key] = n; if (lb) lb.textContent = n.toFixed(2);
      try { Sfx.setTune(settings.rate, settings.pitch); } catch (e) {}
    };
    sl.onchange = function () { saveSettings(); };
  }

  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem('ddz_set') || '{}') || {};
      settings = Object.assign(settings, s);
      // 老版本（v<2）默认开启伪装，会把聊天内容全部替换成「邀请你开局」，
      // 导致语音/图片/视频看不了、也分不清谁发的 —— 这里统一纠正为关闭
      if (s.v !== 2) { settings.disguise = false; settings.v = 2; saveSettings(); }
    } catch (e) {}
    Sfx.set(settings.sound);
    Sfx.setVoice(settings.voice);
    setTimeout(function () {
      document.getElementById('sw-sound').classList.toggle('on', settings.sound);
      document.getElementById('sw-voice').classList.toggle('on', settings.voice);
      document.getElementById('sw-bgm').classList.toggle('on', settings.bgm);
      document.getElementById('sw-vibe').classList.toggle('on', settings.vibe);
      document.getElementById('sw-callvibe').classList.toggle('on', settings.callVibe !== false);
      document.getElementById('sw-callring').classList.toggle('on', settings.callRing !== false);
      var rt = document.getElementById('ring-tip');
      if (rt) rt.textContent = settings.ringUrl ? '已设置' : '默认';
      /* 语速 / 音调：进设置页时把滑钮摆到存过的位置，并同步给语音引擎 */
      if (typeof settings.rate !== 'number') settings.rate = 1.08;
      if (typeof settings.pitch !== 'number') settings.pitch = 1.0;
      var sr = document.getElementById('sl-rate'), sp = document.getElementById('sl-pitch');
      if (sr) { sr.value = settings.rate; var lr = document.getElementById('lb-rate'); if (lr) lr.textContent = settings.rate.toFixed(2); }
      if (sp) { sp.value = settings.pitch; var lp = document.getElementById('lb-pitch'); if (lp) lp.textContent = settings.pitch.toFixed(2); }
      /* v64：出牌震动强度滑动条 —— 拖动即时试震，松开即保存 */
      if (typeof settings.vibeMs !== 'number') settings.vibeMs = 60;
      settings.vibeMs = Math.max(10, Math.min(200, Math.round(settings.vibeMs / 10) * 10));
      var vm = document.getElementById('sl-vibems'), vl = document.getElementById('lb-vibems');
      if (vm) {
        vm.value = settings.vibeMs; if (vl) vl.textContent = settings.vibeMs + 'ms';
        vm.oninput = function () {
          settings.vibeMs = parseInt(vm.value, 10) || 60;
          if (vl) vl.textContent = settings.vibeMs + 'ms';
          vibeDo(settings.vibeMs);
          saveSettings();
        };
      }
      var vt = document.getElementById('row-vibetest');
      if (vt) vt.onclick = function () { vibeDo(settings.vibeMs || 60); toast('已试震 ' + (settings.vibeMs || 60) + 'ms'); };
      /* v66：私有缓存状态 / 清除（只清本 App 内部缓存，不碰已保存到手机的文件） */
      var cc = document.getElementById('btn-clearcache'), cl = document.getElementById('lb-cache');
      var showCache = function () {
        if (!cl) return;
        if (!window.App || !App.cacheStats) { cl.textContent = '不可用'; return; }
        App.cacheStats().then(function (s) {
          if (!s) { cl.textContent = '不可用'; return; }
          /* v67：显示持久化状态；配额写满时不再静默，直接标出来 */
          var tag = s.persisted ? '已持久化' : '标准存储';
          var bad = s.failed ? ' · ⚠ 写入失败(' + String(s.failed).slice(0, 14) + ')' : '';
          cl.textContent = s.idb + ' 项 · ' + (s.bytes / 1048576).toFixed(1) + ' MB · ' + tag + bad;
        });
      };
      showCache();
      if (cc) cc.onclick = function () {
        App.clearCache().then(function () {
          showCache();
          toast('已清除本 App 媒体缓存（已保存的文件不受影响）');
        });
      };
      try { Sfx.setTune(settings.rate, settings.pitch); } catch (e) {}
      /* 隐私伪装开关已从「我的」页移除（它会把语音/图片全部藏掉，容易误开），
         默认保持关闭，保证媒体能正常显示；好友空间里那个开关仍可手动打开。
         注意：通知栏必须始终开启 —— 推的都是营销广告，不泄露任何真实内容，
         关掉的话消息、来电就完全收不到提醒了（角标也不会亮）。 */
      if (settings.disguise && !settings.disguiseByUser) { settings.disguise = false; saveSettings(); }
      document.getElementById('sw-newsound').classList.toggle('on', settings.msgSound !== false);
      document.getElementById('sw-newvibe').classList.toggle('on', settings.msgVibe !== false);
      try { Notifier.setAlert(settings.msgSound !== false, settings.msgVibe !== false); } catch (e) {}
      Notifier.setEnabled(true);
    }, 50);
  }
  function saveSettings() { try { localStorage.setItem('ddz_set', JSON.stringify(settings)); } catch (e) {} }
  /* 隐私伪装开关：好友空间里那个开关调用它。
     之前 App 上根本没有这个方法 —— 开关看着亮了，其实从不生效（v23~v28 的真实 bug）。
     disguiseByUser 标记「用户主动开过」，否则 loadSettings 末尾的纠错会把它关回去。 */
  function setDisguise(v) {
    settings.disguise = !!v;
    settings.disguiseByUser = !!v;
    saveSettings();
    /* v93：拨动开关立刻重绘全部会话 —— 历史消息在 真实 / 广告 之间来回切 */
    try { Display.refresh(); } catch (e) { }
  }
  /* v93 Q3=A：好友空间来消息在「我的」tab 亮红点，点进好友空间自动消失 */
  function setMeDot(on) {
    var d = document.getElementById('me-dot');
    if (!d) return;
    if (on) d.classList.remove('hidden');
    else { d.textContent = '0'; d.classList.add('hidden'); }
  }

  /* ---------- 收到邀请 ---------- */
  function onInvited(m) {
    var from = m.by || {};
    var p = Display.place(m.fromPid || (m.by && m.by.pid));
    /* v93：好友空间的房间邀请只走「通知栏一条广告 + 好友空间会话内卡片」，
       绝不弹全屏窗（会话里的卡片由服务端 sendInviteCard 落库并渲染）。 */
    if (p === 'secret') {
      /* v93：通知栏那「一条」广告由 sendInviteCard 落库后的 secret:msg 负责推送，
         这里不再重复发第二条，保证「只显示一条营销广告」。 */
      try { setMeDot(true); } catch (e) { }
      return;
    }
    /* Q3=A：聊天开隐私 → 文案换广告，但「立即加入」按钮保留、点了照常生效 */
    var adMode = Display.mode(p) === 'ad';
    var h3 = adMode ? Display.ad('ih:' + (m.gid || '')) : '邀请你一起玩';
    var body = adMode ? Display.ad('ib:' + (m.gid || ''))
      : ('<b style="color:var(--gold)">' + esc(from.nick || '玩家') +
         '</b> 邀请你加入房间<br>房间号 <b style="color:var(--gold);letter-spacing:3px">' + (m.gid || '') + '</b>');
    var m2 = modal('<h3>' + esc(h3) + '</h3><p>' + body + '</p>' +
      '<div class="row"><button class="btn ghost" data-a="0">稍后</button><button class="btn jade" data-a="1">立即加入</button></div>');
    m2.el.querySelectorAll('button').forEach(function (b) {
      b.onclick = function () { m2.close(); if (b.dataset.a === '1') joinRoom(m.gid); };
    });
    Sfx.msg();
  }

  /* ---------- WS 路由 ---------- */
  function wire() {
    /* v75：通知自检放在 wire，登录页就能点，不依赖登录后才跑的 bindTabs */
    /* v75：通知自检 —— 点一下立刻发一条系统通知，同时显示原生通道/权限状态。
       用来一次性确认：通知权限给了没、前台服务起来没、通知栏能不能看见。 */
    function notifyStatusText(s) {
      if (!s) return '未检测';
      if (s.native) return '原生通道：' + (s.push || 'unknown') + (s.enabled ? '' : '（已关闭）');
      return '浏览器通知：' + (s.perm || 'unknown');
    }
    function paintNotifyStatus() {
      var tip = document.getElementById('notify-tip');
      if (!tip) return;
      try { tip.textContent = notifyStatusText(Notifier.status()); } catch (e) { tip.textContent = '未检测'; }
    }
    var nts = document.getElementById('row-notifytest');
    if (nts) nts.onclick = function () {
      try {
        var s = Notifier.selfTest();
        paintNotifyStatus();
        toast('已发一条测试通知，请下拉通知栏查看');
      } catch (e) { toast('自检失败：' + (e && e.message ? e.message : e)); }
    };
    setTimeout(paintNotifyStatus, 1200);
    /* v121 Q9=B：权限自检引导页。
       只读展示原生查询结果，不在这里重新申请权限（避免又弹一次系统框）；
       「去系统设置」由原生 openSettings 跳本应用详情页。浏览器 / 旧 APK
       没有桥时降级成纯说明，不报错。 */
    var PERM_ROWS = [
      ['fine', '精确位置', '必须开启；不给会停在不可取消的引导页，无法使用软件'],
      ['camera', '相机', '视频通话 / 拍照；被拒只影响该功能'],
      ['mic', '麦克风', '语音消息 / 语音通话；被拒只影响该功能'],
      ['notif', '通知', '新消息通知栏提醒；被拒仍能进软件收消息'],
      ['push', '后台保活', '锁屏 / 切后台继续收消息']
    ];
    function permGuide() {
      var N = window.DDZNative, st = null, nativeOk = false;
      try {
        if (N && typeof N.permState === 'function') {
          st = JSON.parse(N.permState() || '{}');
          nativeOk = st && st.native === true;
        }
      } catch (e) { st = null; }
      var rows = PERM_ROWS.map(function (r) {
        var v = nativeOk ? st[r[0]] : null;
        var tag = !nativeOk ? '<span style="color:#8b7fd4">未接入原生</span>' :
                  (v === true ? '<span style="color:#7fe0b0">已开启</span>' :
                   '<span style="color:#ffb27a">未开启</span>');
        return '<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid rgba(255,255,255,.07)">' +
          '<b style="min-width:74px;color:#ffd97a;font-size:12px">' + r[1] + '</b>' +
          '<span style="flex:1;font-size:11px;color:#9fb4aa;line-height:1.6">' + r[2] + '</span>' + tag + '</div>';
      }).join('');
      var html = '<h3>🛡 权限自检</h3>' +
        '<p style="font-size:11px;color:#5c6b66;line-height:1.7;text-align:left;margin:0 0 8px">' +
        (nativeOk ? '以下为本机实时状态；不会在这里再次弹出系统授权框。' :
         '当前是浏览器或未装新 APK，无法读取本机权限状态；装了新版 APK 后这里会显示实时结果。') + '</p>' +
        rows +
        '<div style="display:flex;align-items:flex-start;gap:8px;padding:9px 0 4px">' +
        '<b style="min-width:74px;color:#ffd97a;font-size:12px">桌面角标</b>' +
        '<span style="flex:1;font-size:11px;color:#9fb4aa;line-height:1.6">角标不是运行时权限。华为/小米/OPPO/vivo 等需在系统设置 → 应用 → 通知/桌面图标角标里手动允许；个别 ROM 不提供该开关。</span></div>' +
        '<div class="row" style="margin-top:10px"><button class="btn ghost" id="pm-close">关闭</button>' +
        (nativeOk ? '<button class="btn" id="pm-go">去系统设置开启</button>' : '') + '</div>';
      var binds = [{ sel: '#pm-close', fn: null }];
      if (nativeOk) binds.push({ sel: '#pm-go', fn: function () {
        try { N.openSettings(); } catch (e) { toast('无法打开系统设置'); }
      } });
      modal(html, binds);
    }
    var pgc = document.getElementById('row-permcheck');
    if (pgc) pgc.onclick = function () { Sfx.click(); permGuide(); };
    (function () {
      var pt = document.getElementById('perm-tip');
      if (!pt) return;
      try {
        var N = window.DDZNative;
        if (N && typeof N.permState === 'function') {
          var st = JSON.parse(N.permState() || '{}');
          var miss = PERM_ROWS.filter(function (r) { return st[r[0]] !== true; }).length;
          pt.textContent = miss ? (miss + ' 项待开启') : '全部已开启';
          pt.style.color = miss ? '#ffb27a' : '#7fe0b0';
        } else pt.textContent = '浏览器模式';
      } catch (e) { pt.textContent = '点击检查'; }
    })();

    Net.on('custom', function (m) { applyCustom(m); });   /* v74 服务端资源变更即时广播 */
    Net.on('lobby', function (m) { paintOnline(m.users || [], { fakeOnline: m.fakeOnline }); });
    Net.on('contacts', function (m) {
      contacts = m.list || [];
      /* 别人上线后服务端会推过来，但列表不会自己重画 —— 这里顺手重绘一次，
         这样「对方上线」在聊天界面是自动出现的，不用手动刷新。 */
      try {
        var pg = document.getElementById('page-chat');
        if (pg && !pg.classList.contains('hidden') && window.Chat && Chat.renderList) Chat.renderList();
      } catch (e) { }
    });
    Net.on('room', function (m) { Game.onRoom(m); if (m.you !== undefined) focusPlay(); });
    Net.on('game', function (m) { Game.onGame(m); focusPlay(); });

    /* v88：服务端 room:resume 找不到保留房间时会回 room:gone，但前端
       从 v83 起就完全没监听这个事件 —— Game.gid / myRoom 一直留着旧房间号，
       对战页永远显示一个已经不存在的「等待中」牌桌，点开始游戏 / 补机器人 /
       邀请好友全都只弹「房间不存在」，用户必须杀进程重开才能重新建房。
       （已用真浏览器复现：解散后 Game.gid 仍是 '150614'，空牌桌 hidden=true。）
       另外「本人点过离开房间、但房里还有别人」时 resume 同样回 gone，
       按需求这时也不该被自动拉回房间 —— 统一回空牌桌即可。 */
    var lastByeAt = 0, lastGoneToast = 0;
    function clearGoneRoom(silent) {
      try { Game.reset(); } catch (e) { }
      /* v89：结算后满 10 分钟房间被解散时，剩牌展示(#rest-view)和结算框
         (#page-play .result)还盖在屏幕上，用户点不到「重新创建房间」。
         直接移除 DOM，不要走 showRest 的 close() —— 它的 done 回调会
         再弹一次结算框。Game.reset() 已把 over 置回 false，下一局照常弹。 */
      try {
        var rv = document.getElementById('rest-view'); if (rv) rv.remove();
        document.querySelectorAll('#page-play .result').forEach(function (x) { x.remove(); });
      } catch (e) { }
      playShellShown = null;
      try {
        var t = document.getElementById('rule-tip'); if (t) t.classList.add('hidden');
      } catch (e) { }
      if (page === 'play') { try { syncPlayShell(); } catch (e) { } }
      var now = Date.now();
      if (!silent && now - lastGoneToast > 1500) {
        lastGoneToast = now;
        toast('房间已解散，可重新创建或输入房间号加入');
      }
    }
    Net.on('room:gone', function () {
      /* 刚主动点过「离开房间」→ 静默回空牌桌，别误报「已解散」 */
      clearGoneRoom(Date.now() - lastByeAt < 5000);
    });
    /* 牌桌短语音：对方按住说话时，我的麦克风按钮上出现声波提示 */
    Net.on('table:speaking', function (m) { try { Game.onSpeaking(m); } catch (e) { } });
    Net.on('err', function (m) {
      toast(m.msg || '出错了');
      /* v88 兜底：旧卡片 / 旧按钮点到已解散的房间时，顺手把牌桌清回空态，
         不用等用户切页再切回来。原错误 toast 已经弹了，这里静默清理。 */
      if (page === 'play' && /房间不存在|房间已解散/.test(String(m.msg || ''))) clearGoneRoom(true);
    });
    Net.on('toast', function (m) { toast(m.msg); });
    Net.on('matching', function () { });
    Net.on('invite', onInvited);
    Net.on('room:chat', function (m) { Game.onTableChat(m); });
    Net.on('room:left', function (m) {
      /* v83：自己点了「离开房间」→ 回大厅并清掉牌桌；
         之后每次进对战界面都不会再被自动拉回这个等待房间。 */
      if (m.bye) { lastByeAt = Date.now(); try { Game.reset(); } catch (e) {} go('home'); return; }
      /* v83：别人暂时离线 / 主动离开，房间仍在 → 只提示，不把我的牌桌踢回大厅 */
      if (m.temporary) { toast('有玩家离开，房间仍为你保留'); return; }
      toast('对手离开了房间');
      Game.reset(); Game.onRoom({ gid: '' }); go('home');
    });
    Net.on('result', function (m) {
      if (typeof m.coins === 'number') paintCoins(m.coins);
      Game.onResult && Game.onResult(m, { coinDelta: m.coinDelta || 0, coins: m.coins });
      loadHistory();
    });
    Net.on('presence', function (m) {
      /* v121 第十六轮：presence 帧只给「相关人」推，负责在线状态点刷新；
         全服上下线的通知栏 / 铃震 / 角标统一由 chat.js 的 sys:event 按
         【隐私开关 + 会话是否已拉入好友空间】三态处理，这里绝不再重复弹，
         否则同一次上下线会响两声。 */
      // 有人上下线 → 立刻重新拉一次联系人，保证列表与会话里的在线状态一致
      Net.send({ t: 'contacts' });
    });
    Net.on('secret:invited', function (m) {
      /* v93：加好友邀请同样及时提醒（前台也发），内容按归属走广告 */
      try { setMeDot(true); } catch (e) { }
      try { Display.notify('invite:' + (m.rid || Date.now()), 'invite:' + (m.rid || Date.now()),
              '好友邀请', '有人邀请你加好友', 'secret'); } catch (e) { }
    });
    Net.on('history', function (m) { hist = (m.list || []).filter(function (g) { return g && g.rule !== 'let46'; }); renderHistory(); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.getElementById('lg-go').onclick = function () { Sfx.unlock(); Sfx.click(); enterApp(); };
    document.getElementById('lg-new').onclick = function () { Sfx.click(); reroll(); };
    wire(); boot();
    bindLoginExtra();
    /* v36：竖屏模式已去掉，不再需要方向切换的事件委托 */
  });

  /* 登录页：用 ID 登录（测试号 666888） */
  function bindLoginExtra() {
    var b = document.getElementById('lg-id');
    if (!b) return;
    b.onclick = function () {
      prompt('输入 ID 登录', '例如 666888', function (v) {
        v = String(v || '').trim();
        if (!v) return;
        Net.api('/api/loginbyid', { id: v }).then(function (r) {
          if (r.err) return toast(r.err);
          me = r.me; me.coins = r.coins;
          try { localStorage.setItem('ddz_auth', JSON.stringify({ uid: r.uid, token: r.token })); } catch (e) {}
          document.getElementById('lg-av').innerHTML = Avatar.svg(me.avatar, 92);
          document.getElementById('lg-nick').textContent = me.nick;
          var tip = document.getElementById('lg-tip');
          if (tip) tip.innerHTML = me.test ? '<b style="color:var(--gold)">测试号 666888</b>' : 'ID ' + v;
          paintCoins(me.coins);
          toast('已切换到 ID ' + v);
        }).catch(function () { toast('登录失败'); });
      });
    };
  }

  /* 离开牌桌时回到竖屏（兜底）；牌桌页始终重新应用强制横屏 */
  window.addEventListener('orientationchange', function () {
    setTimeout(function () { if (page !== 'play') Orient.portrait(); else Orient.applyTable(); }, 300);
  });
  /* 屏幕尺寸变化后重排牌桌（含统一尺度系数 --k） */
  window.addEventListener('resize', function () {
    try { if (window.Game && Game.relayout) Game.relayout(); } catch (e) { }
  });

  /* 注意：下面这些必须全部导出。
     历史教训：App.updateChatDot / App.setDisguise / App.modal 曾因漏导出，
     导致 renderList() 抛异常 → 后面的按钮绑定根本没执行 → 用户看到「点了没反应」。
     每加一个新方法，都在这里同步补上。 */
  return { go: go, toast: toast, modal: modal, sheet: sheet, confirm: confirm, prompt: prompt,
    esc: esc, disguise: function () { return !!settings.disguise; },
    setDisguise: setDisguise,
    isOwner: function () { return isOwner(); }, settings: function () { return settings; }, vibe: vibe, vibeDo: vibeDo, viewMedia: viewMedia, saveToDevice: saveToDevice, page: function () { return page; },
    cacheStats: function () { return window.MediaCache && MediaCache.stats ? MediaCache.stats() : Promise.resolve(null); },
    clearCache: function () { return window.MediaCache && MediaCache.clear ? MediaCache.clear() : Promise.resolve(false); },
    /* 当前登录用户。未登录时返回空对象，避免 App.me().uid 直接抛 TypeError */
    me: function () { return me || {}; },
    /* 联系人列表（通话 / 邀请等需要按 UID 反查昵称） */
    contacts: function () { return contacts || []; },
    askOwner: askOwner,
    firstTipOf: firstTipOf,
    invitePlay: invitePlay,
    joinRoom: joinRoom,
    updateChatDot: updateChatDot, setMeDot: setMeDot,
    syncCustom: syncCustom, applyCustom: applyCustom,   /* v74 自检钩子 + 外部手动同步 */
    setBgmPhase: setBgmPhase, bgmPhase: function () { return bgmPhase; },
    loginWithToken: function (tok) {
      var r0 = Net.api('/api/login', { token: tok });
      var afterFn = window.__ddzAfterLogin;
      return r0.then(function (r) {
        if (r.err || !r.token) return { err: r.err || 'login failed' };
        if (afterFn) afterFn(r);
        return { ok: true, uid: me && me.uid };
      });
    } };
})();
