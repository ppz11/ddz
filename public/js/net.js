/* 网络层：WebSocket + HTTP API，自动重连
 *
 * v39 关键改动：打包成 APK 后，WebSocket 由「前台服务」原生持有（DDZPushService），
 * WebView 这边只负责收发内容。原因：Activity 退到后台 / 锁屏后，系统 WebView 会
 * 节流甚至冻结 JS 定时器，原来 setInterval 的 10s 心跳发不出去，服务端 25s 收不到
 * pong 就判离线 —— 这就是「切后台就收不到消息、再打开要重新登录」的根因。
 * 现在只要 App 进程没被系统杀掉，连接一直在、消息一直收，跟是否回前台无关。
 *
 * 浏览器（无 DDZNative）仍走原来的 JS WebSocket，便于 PC 上调试。
 */
window.Net = (function () {
  var ws = null, handlers = {}, token = '', base = '', retry = 0, timer = null;
  var queue = [], opened = false, nativeMode = false;
  var alertSound = true, alertVibe = true;
  /* 打包成 App 时由 build-www 注入固定服务器地址；浏览器访问时留空，走同源 */
  var SERVER = window.APP_SERVER || '';
  /* v49：编译没注入 APP_SERVER（参数为空）时，abs('/api/file/xxx') 会原样返回相对地址。
     Capacitor 页面跑在 https://localhost，这个地址就是 404 —— 表情包 30 张全变 🖼。
     origin() 让 API 和 <img> 永远用同一个绝对基址。 */
  var FALLBACK_SERVER = 'http://101.201.106.149:8080';
  function origin() {
    if (SERVER) return SERVER;
    try {
      var h = location.hostname || '';
      /* 无端口的 localhost = Capacitor 内置 WebView（不是本地起的 8080 服务） */
      if (/^(localhost|127\.0\.0\.1)$/.test(h) && !location.port) return FALLBACK_SERVER;
      return location.origin || '';
    } catch (e) { return FALLBACK_SERVER; }
  }

  function nat() {
    try {
      return (window.DDZNative && typeof window.DDZNative.wsStart === 'function') ? window.DDZNative : null;
    } catch (e) { return null; }
  }
  function stateOpen() {
    var n = nat();
    if (!n || typeof n.wsState !== 'function') return false;
    try { return n.wsState() === 'open'; } catch (e) { return false; }
  }
  function wsUrl() {
    if (!SERVER) return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    return SERVER.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
  }
  function serverLabel() { return SERVER || ('(未注入 · 将连 ' + location.host + ')'); }

  function on(t, fn) {
    (handlers[t] = handlers[t] || []).push(fn);
    return function () { handlers[t] = (handlers[t] || []).filter(function (x) { return x !== fn; }); };
  }
  function fire(t, m) {
    (handlers[t] || []).forEach(function (f) { try { f(m); } catch (e) { console.error(e); } });
  }
  var seen = {}, seenList = [];
  function dispatch(m) {
    if (!m || typeof m !== 'object' || !m.t) return;
    /* 原生服务会「前台实时注入 + 积压队列各一份」，用序号去重，避免渲染两遍 */
    if (m._seq) {
      var k = String(m._seq);
      if (seen[k]) return;
      seen[k] = 1; seenList.push(k);
      if (seenList.length > 1500) { try { delete seen[seenList.shift()]; } catch (e) { } }
    }
    if (m.t === '__native_open') {
      if (!opened) { opened = true; retry = 0; fire('open', {}); flushQueue(); }
      return;
    }
    fire('*', m);
    fire(m.t, m);
  }

  /* 原生服务把服务端推来的原始 JSON 注入 WebView 时调用 */
  function onNativeMessage(raw) {
    var m = raw;
    if (typeof raw === 'string') { try { m = JSON.parse(raw); } catch (e) { return; } }
    dispatch(m);
  }

  /* 回前台：把后台期间服务缓存的消息一次性补投给各业务模块。
     带 _bg 标记的消息不会让 app.js 重复弹一条通知栏广告。 */
  function hydrate() {
    var n = nat();
    if (!n || typeof n.wsDrain !== 'function') return;
    try {
      var arr = JSON.parse(n.wsDrain() || '[]');
      if (arr && arr.length) for (var i = 0; i < arr.length; i++) dispatch(arr[i]);
    } catch (e) { }
  }

  function flushQueue() {
    var q = queue.splice(0);
    for (var i = 0; i < q.length; i++) send(q[i]);
  }

  /* 服务可能在页面 JS 加载完成前就连上了，__native_open 注入会丢。
     这里轮询原生状态补一次 open 事件，不依赖那条注入消息。 */
  function fireOpenWhenReady(tries) {
    if (!nativeMode) return;
    if (stateOpen()) {
      if (!opened) { opened = true; fire('open', {}); flushQueue(); }
      return;
    }
    if (tries > 0) setTimeout(function () { fireOpenWhenReady(tries - 1); }, 300);
  }

  function connect(tok) {
    token = tok || token;
    var n = nat();
    if (n) {
      nativeMode = true;
      retry = 0;
      try { n.wsStart(wsUrl(), token, alertSound ? 1 : 0, alertVibe ? 1 : 0); } catch (e) { }
      hydrate();
      fireOpenWhenReady(20);
      return;
    }
    /* ---- 浏览器回退：JS 自己连 ---- */
    if (ws && ws.readyState === 1) return;
    try { ws = new WebSocket(wsUrl()); } catch (e) { return schedule(); }
    ws.onopen = function () {
      opened = true; retry = 0;
      startHeartbeat();
      fire('open', {});
      send({ t: 'auth', token: token });
      flushQueue();
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      dispatch(m);
    };
    ws.onclose = function () { opened = false; fire('close', {}); schedule(); };
    ws.onerror = function () { try { ws.close(); } catch (e) { } };
  }

  /* 浏览器模式的心跳（原生模式由服务侧的 Java 线程负责，不走这里） */
  var hbTimer = null;
  function startHeartbeat() {
    if (hbTimer) return;
    hbTimer = setInterval(function () {
      if (ws && ws.readyState === 1) {
        try { ws.send(JSON.stringify({ t: 'ping' })); } catch (e) { }
      }
    }, 10000);
  }

  function ensure() {
    if (nativeMode) { hydrate(); return; }
    if (ws && ws.readyState === 1) return;
    clearTimeout(timer); retry = 0; connect();
  }
  try {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        hydrate();      // 后台积压的消息补投
        ensure();       // 浏览器模式顺手补连
      }
    });
  } catch (e) { }

  function schedule() {
    clearTimeout(timer);
    retry = Math.min(retry + 1, 6);
    timer = setTimeout(function () { connect(); }, retry * 700);
  }

  function send(m) {
    if (nativeMode) {
      var n = nat();
      if (n) {
        /* 服务未连上时由服务侧 outbox 暂存，onOpen 后自动补发 */
        try { n.wsSend(JSON.stringify(m)); return; } catch (e) { }
      }
    }
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
    else queue.push(m);
  }

  function api(path, body) {
    var url = origin() + path;
    return fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      if (!r.ok) {
        /* v60: 401 = 登录态过期，是业务错误不是网络故障。
           服务端已返回 JSON {err:...}，交回上层用 r.err 判断并重新注册；
           旧版直接 throw，导致 login() 里的兜底永远执行不到，卡在「连接服务器失败」。 */
        if (r.status === 401) {
          return r.json().catch(function () { return { err: '登录已失效，请重新进入' }; });
        }
        var e = new Error('HTTP ' + r.status + ' @ ' + url);
        e.httpStatus = r.status; e.url = url; throw e;
      }
      return r.json();
    }, function (err) {
      var e = new Error((err && err.message ? err.message : '请求失败') + ' → ' + url);
      e.url = url; e.cause = err; throw e;
    });
  }
  /* v68：>8MB 走二进制分片直传，单文件上限 1GB。
     不再 FileReader.readAsDataURL（那会把整个文件 + base64 字符串同时塞进 WebView 内存，
     1GB 必崩）；改成 File.slice 一片一片 fetch，内存里始终只有 4MB。 */
  var BIG_CHUNK = 4 * 1024 * 1024;
  function uploadBig(file, kind, dur, onProgress) {
    var total = Math.ceil(file.size / BIG_CHUNK);
    var uploadId = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10) + '_' + file.size.toString(36);
    var q = function (s) { return encodeURIComponent(s); };
    var base = origin();
    var tk = q(token || '');
    function postChunk(i, retry) {
      var blob = file.slice(i * BIG_CHUNK, Math.min(file.size, (i + 1) * BIG_CHUNK));
      return fetch(base + '/api/upload/chunk?uploadId=' + q(uploadId) + '&idx=' + i + '&total=' + total + '&token=' + tk, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: blob
      }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (j) {
        if (j.err) throw new Error(j.err);
      })['catch'](function (e) {
        if (retry < 2) return postChunk(i, retry + 1);
        throw e;
      });
    }
    return fetch(base + '/api/upload/status?uploadId=' + q(uploadId) + '&token=' + tk)
      .then(function (r) { return r.json(); })
      .then(function (st) {
        var have = {}; (st.received || []).forEach(function (i) { have[i] = 1; });
        var seq = Promise.resolve();
        for (var i = 0; i < total; i++) {
          (function (i) {
            seq = seq.then(function () {
              if (have[i]) { if (onProgress) onProgress((i + 1) / total); return; }
              return postChunk(i, 0).then(function () { if (onProgress) onProgress((i + 1) / total); });
            });
          })(i);
        }
        return seq;
      })
      .then(function () {
        return api('/api/upload/finish', {
          uploadId: uploadId, total: total, token: token || '',
          name: file.name || ('file_' + Date.now()),
          mime: file.type || 'application/octet-stream', kind: kind, dur: dur
        });
      })
      .then(function (r) {
        if (r.err) throw new Error(r.err);
        return r;
      });
  }
  function upload(file, kind, dur, onProgress) {
    if (file && file.size > 8 * 1024 * 1024) return uploadBig(file, kind, dur, onProgress);
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () {
        var b64 = String(fr.result).split(',')[1];
        /* v113 F4：旧 base64 接口服务端现在也校验 token，带上当前登录态。
           大文件分片接口本来就在 URL / finish 里带 token，这里补齐老路径。 */
        api('/api/upload', { name: file.name || ('file_' + Date.now()), mime: file.type || 'application/octet-stream',
          data: b64, kind: kind, dur: dur, token: token || '' })
          .then(res).catch(rej);
      };
      fr.onerror = rej;
      fr.readAsDataURL(file);
    });
  }
  function abs(u) {
    if (!u) return u;
    if (/^https?:\/\//.test(u)) return u;
    return origin() + u;
  }
  function setAlert(s, v) {
    alertSound = (s !== false);
    alertVibe = (v !== false);
    var n = nat();
    if (n && typeof n.wsAlert === 'function') {
      try { n.wsAlert(alertSound ? 1 : 0, alertVibe ? 1 : 0); } catch (e) { }
    }
  }

  return {
    on: on, send: send, connect: connect, api: api, upload: upload, uploadBig: uploadBig, abs: abs,
    setServer: function (v) {
      /* v121 第十八轮：诊断框手填的地址 / localStorage 里残留的旧值可能被截断、
         写成乱码或存成半截 JSON。以前不校验就赋给 SERVER，API 与 WS 全指向
         一个非法字符串 → 登录接口连不上 → 登录页与大厅同时 hidden，界面空白且
         用户没法自恢复（真 Chromium 毒化实测）。只接受合法 http(s) 绝对地址；
         非法值一律忽略，保留注入的 APP_SERVER 或同源回退。 */
      var s = String(v || '').trim().replace(/\/$/, '');
      if (s) {
        var okUrl = false;
        try {
          var u = new URL(s);
          okUrl = (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
        } catch (e) { okUrl = false; }
        if (!okUrl) return false;
      }
      SERVER = s;
      retry = 0; queue.length = 0; opened = false;
      clearTimeout(timer);
      if (nativeMode) {
        var n = nat();
        if (n) { try { n.wsStart(wsUrl(), token, alertSound ? 1 : 0, alertVibe ? 1 : 0); } catch (e) { } }
      } else {
        try { if (ws) ws.close(); } catch (e) { }
        ws = null;
      }
      return true;
    },
    serverLabel: serverLabel,
    setToken: function (t) { token = t || token; },
    reauth: function (t) {
      token = t || token; retry = 0; queue.length = 0; opened = false;
      var n = nat();
      if (nativeMode && n) {
        try { n.wsStart(wsUrl(), token, alertSound ? 1 : 0, alertVibe ? 1 : 0); } catch (e) { }
        return;
      }
      try { if (ws) ws.close(); } catch (e) { }
      ws = null; connect(token);
    },
    currentServer: function () { return SERVER || ''; },
    get open() { return nativeMode ? stateOpen() : (opened && ws && ws.readyState === 1); },
    ensure: ensure,
    hydrate: hydrate,
    onNativeMessage: onNativeMessage,
    setAlert: setAlert,
    isNative: function () { return nativeMode; },
    close: function () { if (ws) try { ws.close(); } catch (e) { } }
  };
})();
