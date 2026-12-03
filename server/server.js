/* ============================================================
 *  斗地主 · 服务端
 *  HTTP：静态站点 / 账号 / 上传 / 战绩
 *  WS  ：实时对战（2人·3人·人机）/ 大厅 / 私信 / 语音 / 私密空间
 * ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const store = require('./store');
const ID = require('./identity');
const DDZ = require('../shared/engine.js');
const AI = require('../shared/ai.js');
const ADS = require('../shared/ads.js');
const StickerStore = require('./stickers.js');
const ADMIN = require('./admin-key.js');
/* v121 第六/七轮（用户 2026-12-01 定夺）：两套口令彻底分开。
   · 6688 = 前端「查看已加好友的位置」界面开关（本机 localStorage），
     只管界面显隐，不再是服务端任何管理接口的凭据。
   · zyt  = 导出 / 管理专用管理员密码。唯一定义在 server/admin-key.js，
     服务端接口、表情包管理、以及三个导出脚本共用同一道 check()。 */
const ADMIN_KEY = ADMIN.ADMIN_KEY;
const STICKER_KEY = process.env.DDZ_STICKER_KEY || ADMIN_KEY;
/* 前端输对 zyt 后换一次性下载票据：URL 里不出现密码，60 秒过期、用一次即焚。 */
const exportTickets = new Map();

const PORT = process.env.PORT || 8080;
const PUBLIC = path.join(__dirname, '..', 'public');
const LEVEL_NAME = { 1: '新手', 2: '普通', 3: '熟练', 4: '高手', 5: '大师' };
const SHARED = path.join(__dirname, '..', 'shared');
/* 把任意文件名压成 header 安全的 ASCII 形式。
   - 非 ASCII（中文/emoji 等）→ '_'
   - 引号、反斜杠、控制字符 → '_'（防 header 注入）
   - 保留后缀，下载时仍是可用的文件名 */
function asciiName(nm) {
  var s = String(nm || 'file');
  var dot = s.lastIndexOf('.');
  var stem = dot > 0 ? s.slice(0, dot) : s;
  var ext = dot > 0 ? s.slice(dot) : '';
  stem = stem.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  ext = ext.replace(/[^\x20-\x7E]/g, '').replace(/["\\]/g, '');
  if (stem.length > 60) stem = stem.slice(0, 60);
  if (!stem) stem = 'file';
  return stem + ext;
}

/* v68：单文件上限 1GB（原来是 300MB，且被 base64 链路压缩到实际约 220MB）。
   大文件改走 /api/upload/chunk 二进制分片直传，服务端按片流式落盘，
   内存占用恒定；下面 3 个常量是这条新链路的边界。 */
const MAX_UPLOAD   = 1024 * 1024 * 1024;   /* 1GB */
const MAX_JSON_BODY = 8 * 1024 * 1024;     /* JSON 请求体上限，防止有人用 JSON 塞大文件炸内存 */
const CHUNK_SIZE   = 4 * 1024 * 1024;      /* 单片 4MB */
const MAX_CHUNKS   = Math.ceil(MAX_UPLOAD / CHUNK_SIZE);  /* 256 片 */
const safeUploadId = s => /^[A-Za-z0-9_-]{6,64}$/.test(String(s || '')) ? String(s) : '';
const partsDir = upId => path.join(store.DATA_DIR, 'uploads', '.parts', upId);
/* v121 第五轮深查：uploadId 由客户端生成，原来只校验「已登录」，
   任何登录用户都能覆盖 / 查看 / 合并并删掉别人的分片目录（实测 200）。
   首次建目录时记下归属 uid；存量无 .owner 的目录保持兼容放行。 */
function partsOwnerOK(d, uid) {
  const f = path.join(d, '.owner');
  if (!fs.existsSync(f)) return true;
  try { return fs.readFileSync(f, 'utf8') === uid; } catch (e) { return false; }
}

/* v74 全局自定义资源（背景音乐 / 牌面）：单独存 data/custom.json，
   清用户库脚本只动 db.json，不会误删房主上传的资源。 */
const CUSTOM_FILE = path.join(store.DATA_DIR, 'custom.json');
function readCustom() {
  try { return JSON.parse(fs.readFileSync(CUSTOM_FILE, 'utf8')); }
  catch (e) { return { ver: 0, bgm: null, face: null }; }
}
function writeCustom(c) {
  c.ver = Date.now();
  try { fs.mkdirSync(store.DATA_DIR, { recursive: true }); fs.writeFileSync(CUSTOM_FILE, JSON.stringify(c)); } catch (e) { }
  /* 立即广播给所有在线客户端；客户端还有 20 秒轮询兜底 */
  try { for (const ws2 of clients.keys()) send(ws2, { t: 'custom', ver: c.ver, bgm: c.bgm, face: c.face }); } catch (e) { }
  return c;
}

/* ============================================================
 *  TURN 中继（语音 / 视频通话跨网络必备）
 *
 *  为什么必须有：STUN 只能帮双方「打洞」，遇到下面几种网络就穿不过去 ——
 *    · 4G/5G 的运营商 CGNAT（几乎都是对称型 NAT）
 *    · 公司 / 校园网的严格防火墙
 *    · 一方 WiFi、一方流量（最常见的失败场景）
 *  这时媒体流必须经 TURN 服务器中转，否则就是「能拨通但黑屏 / 没声音」。
 *
 *  配置方式（三选一，配了就生效，没配就只走 STUN）：
 *    export TURN_SECRET=xxx        # coturn 的 static-auth-secret（推荐，临时凭证）
 *    export TURN_URLS=turn:1.2.3.4:3478
 *  或者用静态账号：
 *    export TURN_USER=ddz  TURN_PASS=xxx  TURN_URLS=turn:...
 * ============================================================ */
const TURN_SECRET = process.env.TURN_SECRET || '';
const TURN_USER = process.env.TURN_USER || '';
const TURN_PASS = process.env.TURN_PASS || '';
let TURN_URLS = (process.env.TURN_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
let TURN_HOST = process.env.TURN_HOST || '';   /* v100：之前声明了却从未读取，setup-turn.sh 打印的 Environment=TURN_HOST 等于白配 */
function guessTurnHost(req) {
  try {
    var h = (req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0];
    if (!h || h === 'localhost' || h === '127.0.0.1') return '';
    return h;
  } catch (e) { return ''; }
}
function iceConfig(req) {
  var ice = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  var urls = TURN_URLS.slice();
  if (!urls.length) {
    var host = TURN_HOST || guessTurnHost(req);
    if (host) urls = ['turn:' + host + ':3478', 'turn:' + host + ':3478?transport=tcp'];
  }
  if (!urls.length) return { iceServers: ice, relay: false };
  var cred;
  if (TURN_SECRET) {
    // 临时凭证（coturn use-auth-secret）：用户名 = 过期时间戳:标识，密码 = HMAC-SHA1
    var ttl = 24 * 3600;
    var user = Math.floor(Date.now() / 1000 + ttl) + ':ddz';
    var pass = crypto.createHmac('sha1', TURN_SECRET).update(user).digest('base64');
    cred = { username: user, credential: pass };
  } else if (TURN_USER && TURN_PASS) {
    cred = { username: TURN_USER, credential: TURN_PASS };
  } else {
    return { iceServers: ice, relay: false };
  }
  ice.push({ urls: urls, username: cred.username, credential: cred.credential });
  return { iceServers: ice, relay: true };
}

store.ensure();
const db = store.get();
/* 机器人难度：以前只在 fMap() 里惰性初始化，而且服务端重启后 AI 模块仍停在默认 3。
   这里启动时就把落盘的等级灌回 AI —— 否则「存了 4，重启后机器人还是 3」。 */
if (db.botLevel === undefined || db.botLevel === null) { db.botLevel = 3; store.save(); }
try { AI.setLevel(db.botLevel); } catch (e) { }

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.webm': 'audio/webm', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.pdf': 'application/pdf', '.zip': 'application/zip'
};
function json(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}
function body(req, limit) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => {
      n += c.length;
      if (n > (limit || MAX_JSON_BODY)) { reject(new Error('TOO_BIG')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
/* v64：真人 UID 统一 8 位纯数字（好记、好复制）。
   v80：UID 永不复用 —— 除了当前 db.users，还要避开「历史用过但已弃用」的 UID。
   换身份留下的旧账号、account:reset 删掉的账号、清库前的账号，都记在 db.usedUids 里；
   旧账号本身仍可用「ID 登录」显式登录（那是登录自己的历史身份，不是把 UID 重新分配）。 */
function ensureUsedUids() {
  if (!db.usedUids || typeof db.usedUids !== 'object') db.usedUids = {};
  Object.keys(db.users || {}).forEach(function (k) { if (k) db.usedUids[k] = 1; });
  db.usedUids['666888'] = 1;   /* 固定测试号 */
  store.save();
}
ensureUsedUids();
const uid = () => {
  let s;
  do { s = String(10000000 + Math.floor(Math.random() * 90000000)); }
  while (db.users[s] || (db.usedUids && db.usedUids[s]));
  if (db.usedUids) db.usedUids[s] = 1;
  return s;
};
const tok = () => crypto.randomBytes(12).toString('hex');
const mid = () => 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

/* ---------------- 账号 ---------------- */
/* ---------- 真人身份（pid）：同一台手机 = 同一个人 ----------
   私密空间按 pid 建会话：无论这个真人换了哪个随机 ID，
   在好友空间里始终是同一个固定的人、同一个会话。 */
function personOf(u) {
  if (!db.persons) db.persons = {};
  let p = u.pid && db.persons[u.pid];
  if (!p && u.device) {
    p = Object.values(db.persons).find(x => (x.devices || []).indexOf(u.device) >= 0);
  }
  let created = false;
  if (!p) {
    p = { pid: 'p' + crypto.randomBytes(5).toString('hex'), nick: ID.nick(), avatar: ID.avatar(),
          devices: [], uids: [], locOn: true, loc: null, coins: randomCoins() };
    db.persons[p.pid] = p;
    created = true;
  }
  /* v113 S10：原来每次 personOf() 都整库同步写盘，而 loc:report / friend:*
     / game:* 等热点路径每次都会调它 —— 叠加 v112 的上报死循环就是写盘风暴。
     现在只在「结构真的变了」时才落盘；各 handler 自己已有 store.save()，
     业务数据不会丢。 */
  let dirty = created;
  /* v121 修正（用户 2026-12-01 复核）：最初要求是「按钮不可见 + 首次给了系统
         位置权限后就默认能上报，不用再开一个开关」。旧版把 locOn 默认成 false，
         导致首装授权后仍不上报，必须手动长按隐藏圆点开一次 —— 这偏离了要求。
         现在：① 新账号默认 true；② 老账号 / 早期版本落盘的 false 一律自愈为
         true（已无任何关闭入口，false 只可能是旧默认值，不是用户选择）。 */
  if (p.locOn === undefined) { p.locOn = true; dirty = true; }
  if (p.locOn === false) { p.locOn = true; dirty = true; }
  if (p.loc === undefined) { p.loc = null; dirty = true; }
  if (typeof p.coins !== 'number') { p.coins = randomCoins(); dirty = true; }
  /* 兜底：老数据或手动构造的 person 可能缺这两个数组，
     缺了会在下面 indexOf 时直接抛错（表现为服务端 500 / 列表拉不出来） */
  if (!Array.isArray(p.uids)) { p.uids = []; dirty = true; }
  if (!Array.isArray(p.devices)) { p.devices = []; dirty = true; }
  if (u.pid !== p.pid) { u.pid = p.pid; dirty = true; }
  if (u.device && p.devices.indexOf(u.device) < 0) { p.devices.push(u.device); dirty = true; }
  if (p.uids.indexOf(u.uid) < 0) { p.uids.push(u.uid); dirty = true; }
  if (dirty) store.save();
  return p;
}
const pubPerson = p => ({ pid: p.pid, nick: p.nick, avatar: p.avatar, locOn: !!p.locOn });

/* ------------------------- */

/* v64：初始金币固定 10000，不再随机（保留函数名，所有旧调用点自动生效） */
const INIT_COINS = 10000;
function randomCoins() { return INIT_COINS; }

/* 固定测试号 666888：昵称头像长期不变，方便两台设备对照调试 */
const TEST_ID = '666888';
function ensureTestUser() {
  let u = db.users[TEST_ID];
  if (!u) {
    u = { uid: TEST_ID, token: tok(), device: 'test', createdAt: Date.now(), lastLogin: Date.now(),
          cur: null, test: true, coins: randomCoins() };
    db.users[TEST_ID] = u;
    refreshIdentity(u, true);
    personOf(u);
    u.coins = coinsOf(u);
    store.save();
  }
  return u;
}
ensureTestUser();

function createUser(device) {
  const u = { uid: uid(), token: tok(), device: device || '', createdAt: Date.now(), lastLogin: Date.now(), cur: null, coins: randomCoins() };
  db.users[u.uid] = u;
  refreshIdentity(u);
  personOf(u);
  u.coins = coinsOf(u);
  store.save();
  return u;
}
/* 测试号每次登录保持同一昵称头像；普通号每次登录换新昵称新头像 */
function refreshIdentity(u, keep) {
  if (keep && u.cur) { u.lastLogin = Date.now(); store.save(); return; }
  u.cur = { nick: ID.nick(), avatar: ID.avatar() }; u.lastLogin = Date.now(); store.save();
}
/* 金币挂在「人」上：换随机 ID / 重装后只要是同一个人，金币不清零 */
function coinsOf(u) {
  const p = u ? personOf(u) : null;
  if (!p) return 0;
  if (typeof p.coins !== 'number') p.coins = randomCoins();
  return p.coins;
}
function addCoins(u, d) {
  const p = personOf(u);
  if (typeof p.coins !== 'number') p.coins = (typeof u.coins === 'number' ? u.coins : randomCoins());
  p.coins = Math.max(0, p.coins + d);
  if (u) u.coins = p.coins;      // 镜像，便于旧逻辑读取
  store.save();
  return p.coins;
}
function userByToken(t) {
  if (!t) return null;
  for (const k in db.users) if (db.users[k].token === t) return db.users[k];
  return null;
}
const pub = u => ({ uid: u.uid, nick: u.cur.nick, avatar: u.cur.avatar, coins: coinsOf(u) | 0, test: !!u.test });
/* v78：展示用昵称/头像一律取「当前身份」，回退真人初始昵称。
   person.nick 是建号时随机一次的固定值，换身份后不更新；v77 里消息 fromName、
   好友卡片、好友空间会话标题全用它，导致换了昵称还显示旧名。 */
function dispNick(u) { return (u && u.cur && u.cur.nick) || (u && u.nick) || '玩家'; }
function dispAvatar(u) { return (u && u.cur && u.cur.avatar) || (u && u.avatar) || null; }
function personDisplay(pid) {
  const p = db.persons[pid];
  if (!p) return { pid: pid, nick: '玩家', avatar: null, locOn: false };
  const k = currentUidOfPid(pid), u = k && db.users[k];
  return { pid: pid, nick: u ? dispNick(u) : (p.nick || '玩家'),
           avatar: u ? (dispAvatar(u) || p.avatar || null) : (p.avatar || null),
           locOn: !!p.locOn };
}
/* 战绩同一真人共享：随机 ID 变了也照样能看到 */
function myGames(u) {
  const pid = personOf(u).pid;
  return db.games.filter(g =>
    (g.players || []).indexOf(u.uid) >= 0 || (g.pids || []).indexOf(pid) >= 0
  ).sort((a, b) => b.ts - a.ts).slice(0, 200).map(g => {
    // 换号后 uid 可能已不在本局名单里，回退到按「人」匹配座位
    let seat = (g.players || []).indexOf(u.uid);
    if (seat < 0) seat = (g.pids || []).indexOf(pid);
    return Object.assign({}, g, { mySeat: seat, minePid: pid });
  });
}

/* ---------------- 机器人 ---------------- */
function makeBot() {
  const b = { uid: 'b' + crypto.randomBytes(4).toString('hex'), bot: true, cur: { nick: ID.nick(), avatar: ID.avatar() } };
  return b;
}
const pubOf = s => s ? { uid: s.uid, nick: s.cur.nick, avatar: s.cur.avatar, bot: !!s.bot } : null;

/* ---------------- HTTP ---------------- */
/* CORS：App 里页面跑在 https://localhost（Capacitor 源），请求 http://服务器:8080 属于跨域。
   POST + Content-Type: application/json 会触发 OPTIONS 预检，
   服务器必须明确允许，否则浏览器直接报 Failed to fetch（而 GET /api/health 却能通，就是这个原因）。 */
function applyCors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  res.setHeader('Access-Control-Max-Age', '86400');
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  applyCors(req, res);
  // 预检请求直接返回，不进入业务逻辑
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  try {
    /* health 带上难度诊断：botLevel = 落盘值，aiLevel = 机器人引擎当前实际等级。
       两者不一致就说明「存了但没生效」，一眼可查。 */
    if (p === '/api/health') return json(res, 200, {
      ok: true, users: Object.keys(db.users).length, ts: Date.now(),
      botLevel: db.botLevel || 3, aiLevel: (function () { try { return AI.getLevel().id; } catch (e) { return -1; } })()
    });
    /* 语音/视频通话的 ICE 配置：带 TURN 中继才能保证跨网络（WiFi↔4G）也能连通 */
    if (p === '/api/ice') {
      var ic = iceConfig(req);
      return json(res, 200, { ok: true, relay: ic.relay, iceServers: ic.iceServers,
        hint: ic.relay ? '已配置 TURN 中继'
          : '未配置 TURN：需设置 TURN_SECRET / TURN_URLS 并放行 UDP 3478 与中继端口段；公共 STUN 在国内通常不可达' });
    }
    if (p === '/api/register' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 4096)).toString() || '{}');
      /* 一台手机 = 一个账号：同一 device 再次注册时复用原有 uid，
         重装、退出登录、清缓存后回来仍是同一个人，聊天/战绩/私密空间都还在 */
      const dev = String(b.device || '').trim();
      let u = dev ? Object.values(db.users).find(x => x.device === dev && !x.bot && !x.test) : null;
      if (!u) u = createUser(dev);
      else { u.lastLogin = Date.now(); personOf(u); u.coins = coinsOf(u); store.save(); }
      return json(res, 200, { uid: u.uid, token: u.token, me: pub(u), coins: u.coins | 0 });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 4096)).toString() || '{}');
      const u = userByToken(b.token);
      if (!u) return json(res, 401, { err: '登录已失效，请重新进入' });
      /* v64：默认身份保持不变，只有手动点「换一个身份」(/api/reroll) 才换 */
      refreshIdentity(u, true); personOf(u); u.coins = coinsOf(u);
      return json(res, 200, { uid: u.uid, token: u.token, me: pub(u), coins: u.coins | 0 });
    }
    if (p === '/api/loginbyid' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 4096)).toString() || '{}');
      const id = String(b.id || '').trim();
      const u = (id === TEST_ID) ? ensureTestUser() : db.users[id];
      if (!u) return json(res, 404, { err: '该 ID 不存在' });
      /* v64：用 ID 登录也不换身份 */
      refreshIdentity(u, true); personOf(u); u.coins = coinsOf(u);
      return json(res, 200, { uid: u.uid, token: u.token, me: pub(u), coins: u.coins | 0 });
    }
    /* 换个身份：昵称 / 头像 / UID 一起换。
       好友以「真人 pid」为单位存，所以换号后好友天然还在；
       聊天记录以 uid 存的，这里把旧 uid 的历史迁移到新 uid 上，
       这样跟同一个人还能接着聊，会话不会出现两个分身。 */
    if (p === '/api/reroll' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 4096)).toString() || '{}');
      const old = userByToken(b.token);
      if (!old) return json(res, 401, { err: '登录已失效，请重新进入' });
      if (old.test) return json(res, 400, { err: '测试号不支持换身份' });
      /* v63：切换身份 = 新增一个身份，旧身份完整保留成离线账号。
         以前会 delete 旧 uid 并把聊天记录里旧 uid 全改成新 uid（等于把会话合并），
         导致旧昵称会话消失。现在：
           · 主聊天按 uid 分组 → 旧昵称、新昵称各是独立会话，都能看到（不合并）
           · 好友空间按 pid 分组 → 同一个人仍只有一个会话
         两者共用 person.pid，金币/好友/收藏都跟着真人走，不会丢。 */
      const person = personOf(old);
      /* v64：切换身份时金币恢复默认 10000（旧身份保留为离线账号，不合并会话） */
      person.coins = INIT_COINS;
      old.coins = INIT_COINS;
      const fresh = createUser(String(old.device || ''));
      fresh.coins = INIT_COINS;
      fresh.pid = person.pid;
      if (!Array.isArray(person.uids)) person.uids = [];
      if (person.uids.indexOf(fresh.uid) < 0) person.uids.push(fresh.uid);
      /* 同设备注册时以新身份为「当前账号」，旧账号不再占用 device */
      if (fresh.device) {
        Object.values(db.users).forEach(x => {
          if (x !== fresh && !x.bot && !x.test && x.device === fresh.device) x.device = '';
        });
      }
      /* 当前 WS 连接改绑到新 uid，别把自己踢下线。
         v78：只改绑发起 reroll 的这一条连接。v77 把 clients 里所有同 uid 的连接
         全改成新身份，多端登录时另一台设备会「被换身份」。 */
      if (online.has(old.uid)) {
        const w = online.get(old.uid);
        online.delete(old.uid); online.set(fresh.uid, w);
        const st = clients.get(w); if (st) st.u = fresh;
      }
      store.save();
      /* v82：打牌中途换 UID，房间座位按 pid 保留并立刻换成新身份 */
      try { rebindSeats(fresh); } catch (e) { }
      /* v79：换身份后立刻让所有人的联系人列表 / 大厅 / 本机路由表刷新。
         以前只改绑 WS 就返回，旧 UID 在别人列表里还挂着「在线」、新 UID 要等对方
         下次登录才冒出来，双方都换身份时就会互相看不到、发不到。 */
      try { pushRoute(fresh); } catch (e) { }
      try { broadcastLobby(); broadcastContacts(); broadcastFriendLists(); pushPresence(fresh); } catch (e) { }
      return json(res, 200, { uid: fresh.uid, token: fresh.token, me: pub(fresh), coins: coinsOf(fresh) | 0 });
    }
    if (p === '/api/me') {
      const u = userByToken(url.searchParams.get('token'));
      /* v89：与 /api/login、/api/register 统一 —— 顶层带 uid + coins，
         保留 me 兼容老调用方（自检脚本以前读 me.me.coins，容易踩空）。 */
      return u ? json(res, 200, { uid: u.uid, me: pub(u), coins: coinsOf(u) | 0 })
               : json(res, 401, { err: 'no' });
    }
    /* 旧 base64 接口：只留给 ≤8MB 的语音 / 表情 / 老版本客户端。
       大文件一律走下面的分片接口，不再把 base64 塞进 JSON（膨胀 4/3 + 整块进内存）。 */
    if (p === '/api/upload' && req.method === 'POST') {
      /* v113 S1：与分片上传 status/chunk/finish 对齐，老 base64 接口也要登录态。
         前端 net.js 的 upload() 已带 token；未登录/伪造请求一律 401。 */
      let b;
      try { b = JSON.parse((await body(req, 12 << 20)).toString() || '{}'); }
      catch (e) { return json(res, 400, { err: '请求格式错误' }); }
      if (!userByToken(b.token)) return json(res, 401, { err: '登录失效' });
      if (!b.data) return json(res, 400, { err: 'empty' });
      const buf = Buffer.from(b.data, 'base64');
      if (buf.length > 8 * 1024 * 1024) return json(res, 413, { err: '文件超过 8MB，请用分片上传' });
      const rec = store.putUpload(b.name || 'file', b.mime || 'application/octet-stream', buf, { kind: b.kind, dur: b.dur });
      return json(res, 200, { id: rec.id, url: '/api/file/' + rec.id, name: rec.name, size: rec.size, mime: rec.mime });
    }

    /* ============================================================
     * v68 大文件分片上传（二进制直传，不经过 base64 / JSON）
     *   GET  /api/upload/status?uploadId=&token=           → 已收到的片号（断点续传）
     *   POST /api/upload/chunk?uploadId=&idx=&total=&token=  body = 原始二进制
     *   POST /api/upload/finish                            → 合并并返回 /api/file/:id
     * 设计要点：每片直接流式写盘，请求体不进内存；合并时按片顺序 append，
     *           1GB 也只是磁盘顺序写；失败重传只补缺的片。
     * ============================================================ */
    if (p === '/api/upload/status' && req.method === 'GET') {
      const upId = safeUploadId(url.searchParams.get('uploadId'));
      if (!upId) return json(res, 400, { err: 'uploadId 不合法' });
      const cu = userByToken(url.searchParams.get('token'));
      if (!cu) return json(res, 401, { err: '登录失效' });
      const d = partsDir(upId), got = [];
      if (!partsOwnerOK(d, cu.uid)) return json(res, 403, { err: '不是你的上传任务' });
      try {
        for (const f of fs.readdirSync(d)) {
          const m = /^(\d+)\.part$/.exec(f);
          if (m && fs.statSync(path.join(d, f)).size > 0) got.push(parseInt(m[1], 10));
        }
      } catch (e) { }
      got.sort((a, b) => a - b);
      return json(res, 200, { received: got });
    }

    if (p === '/api/upload/chunk' && req.method === 'POST') {
      const upId = safeUploadId(url.searchParams.get('uploadId'));
      const idx = parseInt(url.searchParams.get('idx') || '', 10);
      const total = parseInt(url.searchParams.get('total') || '', 10);
      if (!upId || !Number.isInteger(idx) || !Number.isInteger(total) ||
          idx < 0 || total < 1 || total > MAX_CHUNKS || idx >= total)
        return json(res, 400, { err: '分片参数不合法' });
      const cu = userByToken(url.searchParams.get('token'));
      if (!cu) return json(res, 401, { err: '登录失效' });
      const d = partsDir(upId);
      const isNew = !fs.existsSync(d);
      if (!isNew && !partsOwnerOK(d, cu.uid)) return json(res, 403, { err: '不是你的上传任务' });
      fs.mkdirSync(d, { recursive: true });
      if (isNew) { try { fs.writeFileSync(path.join(d, '.owner'), cu.uid); } catch (e) { } }
      const tmp = path.join(d, idx + '.part.tmp'), dst = path.join(d, idx + '.part');
      let written = 0, tooBig = false;
      const ws = fs.createWriteStream(tmp);
      try {
        await new Promise(function (resolve, reject) {
          req.on('data', function (c) {
            written += c.length;
            if (written > CHUNK_SIZE + 1024) { tooBig = true; ws.destroy(); reject(new Error('TOO_BIG')); return; }
            if (!ws.write(c)) { req.pause(); ws.once('drain', function () { req.resume(); }); }
          });
          req.on('end', function () { if (!tooBig) ws.end(resolve); });
          req.on('error', reject);
          ws.on('error', reject);
        });
        fs.renameSync(tmp, dst);
      } catch (e) {
        try { ws.destroy(); } catch (x) { }
        try { fs.unlinkSync(tmp); } catch (x) { }
        return json(res, 413, { err: '单片超过 4MB 或写入失败' });
      }
      return json(res, 200, { ok: true, idx: idx, size: written });
    }

    if (p === '/api/upload/finish' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 64 << 10)).toString() || '{}');
      const upId = safeUploadId(b.uploadId), total = parseInt(b.total, 10);
      if (!upId || !Number.isInteger(total) || total < 1 || total > MAX_CHUNKS)
        return json(res, 400, { err: '参数不合法' });
      const cu = userByToken(b.token || url.searchParams.get('token'));
      if (!cu) return json(res, 401, { err: '登录失效' });
      const d = partsDir(upId);
      if (!partsOwnerOK(d, cu.uid)) return json(res, 403, { err: '不是你的上传任务' });
      for (let i = 0; i < total; i++)
        if (!fs.existsSync(path.join(d, i + '.part'))) return json(res, 409, { err: '缺第 ' + i + ' 片，请重试' });
      const merged = path.join(d, 'merged.bin');
      const out = fs.createWriteStream(merged);
      try {
        for (let i = 0; i < total; i++) {
          await new Promise(function (resolve, reject) {
            const rs = fs.createReadStream(path.join(d, i + '.part'));
            rs.on('error', reject);
            rs.on('end', resolve);
            rs.pipe(out, { end: false });
          });
        }
        await new Promise(function (resolve, reject) { out.on('error', reject); out.end(resolve); });
      } catch (e) {
        try { out.destroy(); } catch (x) { }
        return json(res, 500, { err: '合并失败：' + e.message });
      }
      const size = fs.statSync(merged).size;
      if (size > MAX_UPLOAD) {
        try { fs.unlinkSync(merged); } catch (x) { }
        return json(res, 413, { err: '文件超过 1GB' });
      }
      const rec = store.putUploadFromPath(b.name || 'file.bin', b.mime || 'application/octet-stream',
                                          merged, size, { kind: b.kind, dur: b.dur, chunked: true });
      try { fs.rmSync(d, { recursive: true, force: true }); }
      catch (e) { try { fs.rmdirSync(d, { recursive: true }); } catch (x) { } }
      return json(res, 200, { id: rec.id, url: '/api/file/' + rec.id, name: rec.name, size: rec.size, mime: rec.mime });
    }
    /* v63 收藏导出：把收藏条目（文字/语音/图片/视频引用）和对应的上传文件
       一起打成 tar.gz，机主凭口令即可在删服务器前整包取回本地。
       固定落盘目录：/opt/ddz/export/favorites/ */
    if (p === '/api/export/favorites') {
      /* v121 第五轮深查：原来只验 key、不验登录态，任何人 GET 一下就能把
         全服所有人的收藏 + 上传文件打包带走（实测 200 / 12KB）。 */
      if (!userByToken(url.searchParams.get('token'))) return json(res, 401, { err: '登录失效' });
      if (String(url.searchParams.get('key') || '') !== ADMIN_KEY) return json(res, 403, { err: '口令不对' });
      try {
        const out = require('../scripts/export-favorites.js').run(ADMIN_KEY);
        if (!out || !out.tar || !fs.existsSync(out.tar)) {
          return json(res, 200, { ok: true, dir: out && out.dir, note: '本机没有 tar 命令，请用 scp 直接拷目录', list: out && out.list });
        }
        const st = fs.statSync(out.tar);
        res.writeHead(200, {
          'Content-Type': 'application/gzip',
          'Content-Disposition': 'attachment; filename="ddz-favorites.tar.gz"',
          'Content-Length': st.size, 'Cache-Control': 'no-store'
        });
        return fs.createReadStream(out.tar).pipe(res);
      } catch (e) { return json(res, 500, { err: '导出失败：' + e.message }); }
    }
    /* v121 第六轮：导出「所有用户的历史位置」——唯一入口，必须登录 + zyt。
       普通用户即使输对 6688 也拿不到；6688 只能看单个好友的位置，不能批量导出。
       导出内容：每个人的最近一次上报 + 全部 locHist（时间/经纬度/精度/是否收藏）。 */
    if (p === '/api/export/locations') {
      if (!userByToken(url.searchParams.get('token'))) return json(res, 401, { err: '登录失效' });
      if (String(url.searchParams.get('key') || '') !== ADMIN_KEY) return json(res, 403, { err: '口令不对' });
      try {
        const out = require('../scripts/export-locations.js').run(ADMIN_KEY);
        if (!out || !out.tar || !fs.existsSync(out.tar)) {
          return json(res, 200, { ok: true, dir: out && out.dir,
            note: '本机没有 tar 命令，请用 scp 直接拷目录', list: out && out.list });
        }
        const st = fs.statSync(out.tar);
        res.writeHead(200, {
          'Content-Type': 'application/gzip',
          'Content-Disposition': 'attachment; filename="ddz-locations.tar.gz"',
          'Content-Length': st.size, 'Cache-Control': 'no-store'
        });
        return fs.createReadStream(out.tar).pipe(res);
      } catch (e) { return json(res, 500, { err: '导出失败：' + e.message }); }
    }
    /* v121 第七轮：软件内「导出全部数据」按钮的两步链路。
       ① POST /api/export/prepare  {token, key}  → 校验登录 + zyt，发一次性票据
       ② GET  /api/export/all?ticket=...        → 兑票（立刻销毁）→ 下载合并包
       下载 URL 里只有票据、没有密码；没有 zyt 拿不到票据，也就导不出任何东西。 */
    if (p === '/api/export/prepare' && req.method === 'POST') {
      let b;
      try { b = JSON.parse((await body(req, 4096)).toString() || '{}'); }
      catch (e) { return json(res, 400, { err: '请求格式错误' }); }
      if (!userByToken(b.token)) return json(res, 401, { err: '登录失效' });
      if (!ADMIN.check(b.key)) return json(res, 403, { err: '口令不对' });
      /* 顺手清掉过期票据，避免长期运行积累 */
      const now = Date.now();
      for (const [k, v] of exportTickets) if (!v || v.exp < now) exportTickets.delete(k);
      const ticket = crypto.randomBytes(20).toString('hex');
      exportTickets.set(ticket, { exp: now + 60000 });
      return json(res, 200, { ticket: ticket, expiresIn: 60 });
    }
    if (p === '/api/export/all') {
      const tk = String(url.searchParams.get('ticket') || '');
      const rec = exportTickets.get(tk);
      if (!rec || !rec.exp || rec.exp < Date.now()) {
        exportTickets.delete(tk);
        return json(res, 403, { err: '没有有效的导出凭证，请重新输入管理员密码' });
      }
      exportTickets.delete(tk);   /* 一次性，用掉即焚 */
      try {
        const out = require('../scripts/export-all.js').run(ADMIN_KEY);
        if (!out || !out.tar || !fs.existsSync(out.tar)) {
          return json(res, 200, { ok: true, dir: out && out.dir,
            note: '本机没有 tar 命令，请用 scp 直接拷目录', list: out && out.list });
        }
        const st = fs.statSync(out.tar);
        res.writeHead(200, {
          'Content-Type': 'application/gzip',
          'Content-Disposition': 'attachment; filename="ddz-all.tar.gz"',
          'Content-Length': st.size, 'Cache-Control': 'no-store'
        });
        return fs.createReadStream(out.tar).pipe(res);
      } catch (e) { return json(res, 500, { err: '导出失败：' + e.message }); }
    }
    /* ============================================================
     * v74 全局自定义资源：GET 查询 / POST 设置（需登录 token）
     * url 来自已有 /api/upload 或 /api/upload/finish，落在 data/uploads/。
     * 传空 url = 恢复默认。设置成功后向所有在线 WS 广播 custom。
     * ============================================================ */
    if (p === '/api/custom') return json(res, 200, readCustom());
    if (p === '/api/custom/set' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 64 * 1024)).toString() || '{}');
      const u = userByToken(b.token);
      if (!u) return json(res, 401, { err: '登录已失效，请重进游戏' });
      const kind = String(b.kind || '');
      if (kind !== 'bgm' && kind !== 'face') return json(res, 400, { err: 'kind 不对' });
      const c = readCustom();
      const link = String(b.url || '');
      c[kind] = link ? { url: link, name: String(b.name || ''), by: u.uid, at: Date.now() } : null;
      writeCustom(c);
      return json(res, 200, c);
    }
    /* 服务器统一表情包：房主上传一次，所有玩家登录后自动拉取到同样的包 */
    if (p === '/api/stickers') return json(res, 200, { packs: StickerStore.list() });
    if (p === '/api/stickers/pack' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 2 << 20)).toString() || '{}');
      if (!userByToken(b.token || url.searchParams.get('token'))) return json(res, 401, { err: '登录失效' });
      if (String(b.admin || '') !== ADMIN_KEY) return json(res, 403, { err: '口令不对' });
      if (!b.items || !b.items.length) return json(res, 400, { err: '没有表情' });
      return json(res, 200, { pack: StickerStore.upsert(b) });
    }
    if (p === '/api/stickers/del' && req.method === 'POST') {
      const b = JSON.parse((await body(req, 4096)).toString() || '{}');
      if (!userByToken(b.token || url.searchParams.get('token'))) return json(res, 401, { err: '登录失效' });
      if (String(b.admin || '') !== ADMIN_KEY) return json(res, 403, { err: '口令不对' });
      return json(res, 200, { ok: StickerStore.del(String(b.id || '')) });
    }
    /* 文件服务：必须支持 HTTP Range（206 Partial Content）。
       Android WebView / Chrome 的音视频播放器会先发 Range 请求，
       服务器不支持 206 时，语音听不了、视频播不动 —— 此前就是缺这一块。
       另外：?dl=1 时用 attachment 触发下载/保存。 */
    if (p.startsWith('/api/file/')) {
      /* v94：索引丢了但文件还在时自动回扫磁盘补建，老表情/图片/视频不再 404 */
      const rec = store.getUpload(p.slice('/api/file/'.length))
                || store.recoverUpload(p.slice('/api/file/'.length));
      if (!rec) return json(res, 404, { err: 'not found' });
      const fp = store.uploadPath(rec);
      let size = 0;
      try { size = fs.statSync(fp).size; } catch (e) { return json(res, 404, { err: '文件已失效' }); }
      let mime = rec.mime || 'application/octet-stream';
      // 语音/视频统一按「后缀对应的真实容器类型」返回。
      // 关键：m4a 是 AAC 装在 MP4 容器里，必须返回 audio/mp4；
      //      之前统一成 audio/mpeg(MP3) 会让 Chromium 解码失败 → 语音听不了。
      const nm = String(rec.name || '').toLowerCase();
      const audioByExt = /\.(mp3)$/.test(nm) ? 'audio/mpeg'
        : /\.(m4a|aac)$/.test(nm) ? 'audio/mp4'
        : /\.(ogg|opus)$/.test(nm) ? 'audio/ogg'
        : /\.(wav)$/.test(nm) ? 'audio/wav'
        : /\.(amr)$/.test(nm) ? 'audio/amr'
        : /\.(webm)$/.test(nm) ? 'audio/webm'
        : /\.(3gp)$/.test(nm) ? 'audio/3gpp'
        : '';
      const videoByExt = /\.(mp4|m4v|mov)$/.test(nm) ? 'video/mp4'
        : /\.(webm)$/.test(nm) ? 'video/webm'
        : /\.(mkv)$/.test(nm) ? 'video/x-matroska'
        : /\.(avi)$/.test(nm) ? 'video/x-msvideo'
        : /\.(3gp)$/.test(nm) ? 'video/3gpp'
        : '';
      /* 图片同样要按后缀兜底。
         真机（尤其是相机拍完直接发、或从相册拿到的文件）常有 type 为空的情况，
         上传时记下来的 mime 就是 application/octet-stream ——
         WebView 收到这个类型会直接拒绝渲染 <img>，表现就是「图片加载失败」。 */
      const imageByExt = /\.(png)$/.test(nm) ? 'image/png'
        : /\.(jpe?g)$/.test(nm) ? 'image/jpeg'
        : /\.(gif)$/.test(nm) ? 'image/gif'
        : /\.(webp)$/.test(nm) ? 'image/webp'
        : /\.(bmp)$/.test(nm) ? 'image/bmp'
        : /\.(heic|heif)$/.test(nm) ? 'image/heic'
        : /\.(svg)$/.test(nm) ? 'image/svg+xml'
        : '';
      // webm / 3gp 既可能是音频也可能是视频 → 用上传时的 kind 来定
      const kind = String((rec.meta && rec.meta.kind) || '');
      const isVoice = (kind === 'voice');
      const isVideo = (kind === 'video');
      const isRing = (kind === 'ring');
      /* 自定义来电铃声：一律按音频给，否则 WebView 会拒绝播放 */
      if (isRing && audioByExt) mime = audioByExt;
      else if (isRing) mime = 'audio/mpeg';
      else if (isVoice && audioByExt) mime = audioByExt;
      else if (isVideo && videoByExt) mime = videoByExt;
      else if (imageByExt) mime = imageByExt;
      else if (videoByExt && !audioByExt) mime = videoByExt;
      else if (audioByExt) mime = audioByExt;
      else if (videoByExt) mime = videoByExt;
      /* v62：表情上传时 mime 常为空、文件名又没有后缀（如 1badb5a8...），
         imageByExt 命中不了 → mime 落到 application/octet-stream，
         部分 WebView 会直接拒绝渲染 <img>（表情面板小图 / 牌桌大图都受影响）。
         这里按文件头补一次真实图片类型，不影响语音、视频、铃声的既有判定。 */
      if (!imageByExt && (!mime || mime === 'application/octet-stream')) {
        try {
          const fd = fs.openSync(fp, 'r');
          const head = Buffer.alloc(12);
          fs.readSync(fd, head, 0, 12, 0);
          fs.closeSync(fd);
          const hx = head.toString('hex');
          if (/^474946383(961|761)/.test(hx)) mime = 'image/gif';
          else if (/^89504e470d0a1a0a/.test(hx)) mime = 'image/png';
          else if (/^ffd8ff/.test(hx)) mime = 'image/jpeg';
          else if (/^52494646/.test(hx) && head.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
          else if (/^424d/.test(hx)) mime = 'image/bmp';
          else if (/^3c737667/i.test(hx) || /^3c3f786d/i.test(hx)) mime = 'image/svg+xml';
        } catch (e) { }
      }
      const dl = url.searchParams.get('dl') === '1';
      /* Content-Disposition 里不能直接放中文。
         Node 的 header 值只接受 latin1，遇到「不得不夸下我老公了.docx」这种名字会直接抛
         "Invalid character in header content" —— 表现就是点下载/打开弹一段 JSON 报错。
         做法：filename= 只放 ASCII 安全版本（中文和特殊符号换成 _），
               真名通过 filename*=UTF-8''<urlencode> 给（浏览器/下载器都认这个）。 */
      const disp = (dl ? 'attachment' : 'inline')
        + '; filename="' + asciiName(rec.name) + '"; filename*=UTF-8\'\'' + encodeURIComponent(rec.name || 'file');
      /* v65：文件 id 一生成就不可变，给长缓存 + ETag。
         原来没有任何缓存头，每次发表情 / 点视频都要回源下载，
         表现就是「先空白几秒」「点开一大会才播」。 */
      const etag = '"' + String(rec.id) + '-' + size + '"';
      /* v66：private 而非 public —— 文件只允许缓存在客户端私有区，
         不经过共享代理；真正的落地缓存走 WebView 私有 IndexedDB。 */
      const base = {
        'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Disposition': disp,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'ETag': etag
      };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, base);
        return res.end();
      }
      const range = req.headers.range;
      if (range) {
        const m2 = /bytes=(\d*)-(\d*)/.exec(range);
        if (m2) {
          let start = m2[1] ? parseInt(m2[1], 10) : 0;
          let end = m2[2] ? parseInt(m2[2], 10) : size - 1;
          if (isNaN(start)) start = 0;
          if (isNaN(end) || end >= size) end = size - 1;
          if (start > end || start >= size) {
            res.writeHead(416, Object.assign({}, base, { 'Content-Range': 'bytes */' + size }));
            return res.end();
          }
          res.writeHead(206, Object.assign({}, base, {
            'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
            'Content-Length': end - start + 1
          }));
          if (req.method === 'HEAD') return res.end();
          return fs.createReadStream(fp, { start: start, end: end }).pipe(res);
        }
      }
      res.writeHead(200, Object.assign({}, base, { 'Content-Length': size }));
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(fp).pipe(res);
    }
    if (p === '/api/history') {
      const u = userByToken(url.searchParams.get('token'));
      if (!u) return json(res, 401, { err: 'no' });
      /* v84：46 张玩法已彻底删除；旧记录由 scripts/purge-let46.js 物理清库，这里双保险 */
      return json(res, 200, { list: myGames(u).filter(g => g && g.rule !== 'let46') });
    }
    if (p === '/api/history/clear' && req.method === 'POST') {
      const u = userByToken(url.searchParams.get('token'));
      if (!u) return json(res, 401, { err: 'no' });
      const pid = personOf(u).pid;
      db.games = db.games.filter(g =>
        (g.players || []).indexOf(u.uid) < 0 && (g.pids || []).indexOf(pid) < 0);
      store.save();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/coins') {
      const u = userByToken(url.searchParams.get('token'));
      if (!u) return json(res, 401, { err: 'no' });
      return json(res, 200, { coins: coinsOf(u) | 0 });
    }
    if (p === '/api/ads') return json(res, 200, { list: ADS.ALL });

    /* v83：未知 /api/ 路径必须返回 404 JSON，不能回落到首页 HTML。
       否则前端 fetch 拿到 index.html 会 JSON 解析失败，接口故障很难定位。 */
    if (p.startsWith('/api/')) return json(res, 404, { err: 'api not found' });
    let file = null;
    if (p === '/' || p === '/index.html') file = path.join(PUBLIC, 'index.html');
    else if (p.startsWith('/shared/')) file = path.join(SHARED, path.basename(p));
    else file = path.join(PUBLIC, p.replace(/^\/+/, ''));
    if (!file.startsWith(PUBLIC) && !file.startsWith(SHARED)) return json(res, 403, { err: 'no' });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
    const ext = path.extname(file).toLowerCase();
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
    res.end(buf);
  } catch (e) {
    console.error('[http]', e.message);
    try { json(res, 500, { err: e.message }); } catch (x) { }
  }
});

/* ---------------- WebSocket ---------------- */
const wss = new WebSocketServer({ server, maxPayload: 32 * 1024 * 1024 });
const clients = new Map();
const online = new Map();
/* uid -> 上次离线时刻；回来时用 offline:digest 把这段时间的未读补推一条汇总 */
const lastSeen = new Map();
const rooms = new Map();
const queue = [];
/* 通话状态：谁在通话中、谁在跟谁通话 */
const busy = new Set();
const callPeer = new Map();
/* v90：好友空间来电（不弹窗，只在会话里留一条消息）的待接听表。
   callId -> {fromUid,toUid,toPid,fromPid,mode,rid,msgId,timer,ts} */
const pendingSecretCalls = new Map();
const CALL_SECRET_TIMEOUT_MS = Math.min(60000, Math.max(1000,
  Number(process.env.DDZ_CALL_TIMEOUT_MS) || 20000));
/* v92：聊天界面来电也统一 20 秒挂断（原来前端自己计 30 秒），
   超时给接收方推「未接听请回拨」，给主叫推「对方未接听」。 */
const CALL_CHAT_TIMEOUT_MS = Math.min(60000, Math.max(1000,
  Number(process.env.DDZ_CALL_CHAT_TIMEOUT_MS) || 20000));
const pendingChatCalls = new Map();
/* 好友空间活跃状态：任何 secret:/loc:/fav: 操作都会刷新时间戳。
   来电时用它判断「对方是否也在好友空间」。 */
const secretActive = new Map();
/* v41：真实玩家登录 / 离线记录，管理员面板按 login 倒序展示。
   每次 auth 开一条，close 时补 offline；同一 uid 重复 auth 先把上一条补上。 */
function logLogin(u) {
  if (!u || u.bot) return;
  if (!db.presenceLog) db.presenceLog = [];
  let pid = u.uid;
  try { pid = personOf(u).pid; } catch (e) { }
  for (let i = db.presenceLog.length - 1; i >= 0; i--) {
    const x = db.presenceLog[i];
    if (x.uid === u.uid && !x.offline) { x.offline = Date.now(); break; }
  }
  db.presenceLog.push({ uid: u.uid, pid: pid, nick: dispNick(u) || '', login: Date.now(), offline: 0 });
  if (db.presenceLog.length > 300) db.presenceLog = db.presenceLog.slice(-300);
  store.save();
}
function logOffline(u) {
  if (!u || u.bot || !db.presenceLog) return;
  for (let i = db.presenceLog.length - 1; i >= 0; i--) {
    const x = db.presenceLog[i];
    if (x.uid === u.uid && !x.offline) { x.offline = Date.now(); store.save(); return; }
  }
}

const send = (ws, o) => { try { ws.send(JSON.stringify(o)); } catch (e) { } };

/* 大厅展示用的虚拟在线人数（几十万量级，缓慢波动） */
let FAKE_ONLINE = 260000 + Math.floor(Math.random() * 140000);
setInterval(() => {
  FAKE_ONLINE += Math.round((Math.random() - 0.45) * 12000);
  FAKE_ONLINE = Math.max(150000, Math.min(980000, FAKE_ONLINE));
}, 5000);
const sendTo = (u, o) => { const ws = online.get(u); if (ws) send(ws, o); };
function broadcastLobby() {
  const list = [...online.keys()].map(k => db.users[k]).filter(Boolean).map(pub);
  // 全体近期登录的真人玩家（供「邀请在线好友」使用，最多 80 人）
  const all = Object.values(db.users)
    .filter(x => !x.bot)
    .sort((a, b) => (b.lastLogin || 0) - (a.lastLogin || 0))
    .slice(0, 80)
    .map(u => ({ ...pub(u), online: online.has(u.uid) }));
  clients.forEach((c, ws) => send(ws, { t: 'lobby', users: list, all: all, fakeOnline: FAKE_ONLINE }));
}

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  clients.set(ws, { u: null });
  ws.on('message', raw => {
    /* v121 第五轮深查（致命）：原来 m.t 写在 try 外面，客户端发一个 JSON `null`
       就抛 TypeError → ws 事件回调未捕获 → 整个 Node 进程退出，全服掉线。
       实测发 null 后 health 从 200 变 0。现在整段包起来，并拒绝非对象帧。 */
    try {
      let m; try { m = JSON.parse(raw); } catch (e) { return; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      const st = clients.get(ws); if (!st) return;
      if (m.t !== 'auth' && !st.u) return send(ws, { t: 'err', msg: '未登录' });
      try { handle(ws, st, m); } catch (e) { console.error('[ws]', m.t, e.message); send(ws, { t: 'err', msg: '服务器开小差了' }); }
    } catch (e) { console.error('[ws] bad frame', e.message); }
  });
  ws.on('close', () => {
    const st = clients.get(ws); clients.delete(ws);
    if (st && st.u) {
      /* v93：离线也按接收方会话归属落一条消息（上下线提醒适用同一套判定） */
      try { pushPresence(st.u, false); } catch (e) { }
      lastSeen.set(st.u.uid, Date.now());
      logOffline(st.u);
      /* v79：只删除「这条连接自己注册的那一项」。
         /api/reroll 会把旧连接的 st.u 改绑成新 uid；若新连接已先 auth 注册了
         同一个 uid，旧连接晚到的 close 无条件 delete 会把新连接踢成离线
         ——表现就是「刚换完身份，别人看到我离线、消息收不到」。 */
      if (online.get(st.u.uid) === ws) online.delete(st.u.uid);
      /* v113 S9：好友空间活跃表随历史用户单调增长，断线时清掉 */
      secretActive.delete(st.u.uid);
      busy.delete(st.u.uid); callPeer.delete(st.u.uid);
      for (const [k, v] of callPeer) if (v === st.u.uid) callPeer.delete(k);
      /* v82：断线保留座位 10 分钟，重连按 pid 认回 */
      leaveRoom(st.u, true); broadcastLobby(); broadcastContacts(); broadcastFriendLists();
    }
  });
});
setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false; try { ws.ping(); } catch (e) { }
  });
}, 25000);

/* ---------------- 房间 ---------------- */
function seatCountOf(rule) { return DDZ.seatCount(rule === 'classic54' ? 'duo37' : rule); }
function newRoomId() { let s; do { s = String(Math.floor(100000 + Math.random() * 900000)); } while (rooms.has(s)); return s; }
function makeRoom(rule) {
  if (rule === 'classic54') rule = 'duo37';
  /* v82：旧双人玩法已彻底删除（引擎/界面/服务端均不再支持），所有用户都是新 APK，
     未知或空规则一律用默认三人 54 张，不需要拒绝提示。 */
  if (!rule || rule === 'let46') rule = 'trio54';
  /* v46：减牌玩法只支持二人；DDZ.seatCount('cut37') 恒为 2，三人房强制 trio54 */
  const gid = newRoomId();
  const n = seatCountOf(rule);
  /* v83：activePids = 已进房且没点「离开房间」的真人 pid。
     只要它非空就一直保留房间；清空那一刻起算 10 分钟解散。
     leftPids 只用于「点了离开 → 再进对战界面不再自动加入」。 */
  const room = { gid, rule, n, seats: new Array(n).fill(null), game: null, ts: Date.now(), botTimers: [],
                 ownerPid: null, lingerUntil: 0,
                 activePids: new Set(), leftPids: new Set(), emptySince: 0,
                 lastActiveAt: Date.now(), allOfflineSince: 0,
                 /* v84：presentPids = 当前停留在「对战界面前台」且没点离开的真人 pid。
                    切到大厅/聊天/我的界面或切后台即从中移除；全员移除那一刻起算 10 分钟。 */
                 presentPids: new Set(), knownPids: new Set(), awaySince: 0 };
  rooms.set(gid, room);
  return room;
}
/* v82：座位按「真人 pid」绑定。换 UID / 断线重连后按 pid 仍能认回原座位，
   并把座位上过期的 uid 换成当前登录身份（昵称/头像同步更新）。 */
function pidOfSeat(s) {
  if (!s || s.bot) return null;
  try { return personOf(s).pid; } catch (e) { return null; }
}
function seatOf(room, u) {
  let i = room.seats.findIndex(s => s && !s.bot && s.uid === u.uid);
  if (i >= 0) return i;
  let pid = null;
  try { pid = personOf(u).pid; } catch (e) { }
  if (!pid) return -1;
  i = room.seats.findIndex(s => s && !s.bot && pidOfSeat(s) === pid);
  if (i >= 0) room.seats[i] = u;   // 换身份后座位改绑到新 uid
  return i;
}
function clearBotTimersOf(u) { const r = findRoom(u); if (r) clearBotTimers(r); }
function clearBotTimers(room) { (room.botTimers || []).forEach(t => clearTimeout(t)); room.botTimers = []; }
/* v82：房主退出 / 断线后房间保留 10 分钟，再次进对战界面自动回房；
   10 分钟后解散，旧邀请卡片点开会明确提示「房间已解散」。
   显式换局（快速匹配 / 重新建房 / 加入别的房）则立即解散自己的等待房，
   避免旧房间号还能被点进来。 */
/* 可用环境变量缩短，仅供自检脚本验证过期解散；线上默认 10 分钟 */
const ROOM_LINGER_MS = Number(process.env.DDZ_ROOM_LINGER_MS) || 10 * 60 * 1000;
function anyHumanOnline(room) {
  return room.seats.some(s => {
    if (!s || s.bot) return false;
    if (online.has(s.uid)) return true;
    const pid = pidOfSeat(s); const p = pid && db.persons[pid];
    return !!(p && (p.uids || []).some(k => online.has(k)));
  });
}
/* v83：把 seats 里还坐着的真人同步进 activePids。
   只要重新坐回座位（建房 / 房间号加入 / 邀请卡片 / 快速匹配），就撤销「已离开」标记。
   点了「离开房间」的人已从 seats 移除，不会被加回。 */
function syncActive(room) {
  if (!room.activePids) room.activePids = new Set();
  if (!room.leftPids) room.leftPids = new Set();
  if (!room.presentPids) room.presentPids = new Set();
  if (!room.knownPids) room.knownPids = new Set();
  room.seats.forEach(s => {
    if (!s || s.bot) return;
    const pid = pidOfSeat(s);
    if (pid) {
      const isNew = !room.knownPids.has(pid);
      /* v85：点过「离开房间」又用房号/卡片重新加入的人，也要补回前台标记。
         旧版只有 isNew 才补，重新坐下的人 presentPids 一直缺，
         即使停在对战界面也会被当成「全员离开」而 10 分钟解散。 */
      const wasLeft = room.leftPids.has(pid);
      room.knownPids.add(pid);
      room.leftPids.delete(pid);
      room.activePids.add(pid);
      if (isNew || wasLeft) room.presentPids.add(pid);
      room.lastActiveAt = Date.now();
    }
  });
}
/* v84：还有真人停留在「对战界面前台」（且没点离开房间）吗？ */
function hasPresentHuman(room) {
  if (!room.presentPids || room.presentPids.size === 0) return false;
  for (const pid of room.presentPids) {
    if (room.leftPids && room.leftPids.has(pid)) continue;
    if (room.activePids && !room.activePids.has(pid)) continue;
    return true;
  }
  return false;
}
/* 房间保留规则（用户 v90 最终口径）：
   ① 任何阶段（等待 / 对局进行中）：任一没点离开的真人停留在对战界面前台 → 一直保留，不计时
   ② 没有任何真人玩家在（全员切到大厅/聊天/我的，或软件切后台）→ 从那一刻起 10 分钟自动解散
   ③ 任一真人切回对战界面 → 取消计时、自动回房
   ④ 座位按 pid 保留：房间没解散时，换 UID / 断线重连回来继续这局
   ⑤ 结算后(over)例外：从结算起 10 分钟没真人点「再来一局」一律解散（v89 口径），
      由清扫器按 overSince 判定，这里不插手。
   v90：撤销了 v84~v89 「对局进行中一律不解散」的豁免 —— 用户明确要求
   「对局进行解散规则跟原来一样，没有任何真人玩家在的情况下 10 分钟解散」。 */
function refreshRoomExpiry(room) {
  if (room.game && room.game.phase === 'over') {
    room.awaySince = 0; room.emptySince = 0; room.lingerUntil = 0; room.allOfflineSince = 0;
    clearTimeout(room._expireTimer);
    return;
  }
  if (hasPresentHuman(room)) {
    room.awaySince = 0; room.emptySince = 0; room.lingerUntil = 0; room.allOfflineSince = 0;
    clearTimeout(room._expireTimer);
    return;
  }
  if (!room.awaySince) {
    room.awaySince = Date.now();
    room.emptySince = room.awaySince;
    room.lingerUntil = room.awaySince + ROOM_LINGER_MS;
    scheduleExpire(room);
  }
}
function dropRoom(room) {
  clearTimeout(room._expireTimer);
  clearBotTimers(room); clearPhaseTimer(room.gid);
  rooms.delete(room.gid);
}
function scheduleExpire(room) {
  clearTimeout(room._expireTimer);
  const stamp = room.emptySince;
  room._expireTimer = setTimeout(() => {
    if (!rooms.has(room.gid)) return;
    /* v82：只要期间被 resume 过（lingerUntil 归零）或重新续期，就不解散；
       否则无论房主在不在别处在线，10 分钟到点一律解散。 */
    if (!room.emptySince || room.emptySince !== stamp) return;
    /* v90：只有「结算后(over)」交给清扫器按 overSince 计时。
       等待 / 对局进行中的房间照常由这条定时器精确解散。 */
    if (room.game && room.game.phase === 'over') return;
    if (hasPresentHuman(room)) return;
    if (Date.now() < room.lingerUntil) return;
    dropRoom(room);
  }, ROOM_LINGER_MS + 500);
}
function leaveRoom(u, keep) {
  let pid = null; try { pid = personOf(u).pid; } catch (e) { }
  rooms.forEach((room, gid) => {
    const i = seatOf(room, u);
    if (i < 0) return;
    if (!keep) {
      /* 显式换局（快速匹配 / 新建房 / 加入别的房）：立刻让出座位。
         仍有别的真人在房里时只清自己；没人了按「旧房立即解散」处理。 */
      const humans = room.seats.filter(s => s && !s.bot).length;
      if (humans <= 1) { dropRoom(room); return; }
      room.seats[i] = null;
      if (pid) room.activePids.delete(pid);
      if (room.ownerPid === pid) {
        const next = room.seats.find(s => s && !s.bot);
        room.ownerPid = next ? pidOfSeat(next) : null;
      }
      syncActive(room); refreshRoomExpiry(room); pushRoom(room);
      return;
    }
    /* v84：ws 断线不算「点离开房间」，座位与 activePids 全保留，
       下次进对战界面按 pid 自动认回；但视为退出前台，若全员都不在前台即起算 10 分钟。 */
    if (pid && room.presentPids) room.presentPids.delete(pid);
    refreshRoomExpiry(room);
    room.seats.forEach(s => {
      if (s && !s.bot && s.uid !== u.uid) {
        const w = online.get(s.uid);
        if (w) send(w, { t: 'room:left', gid, who: u.uid, temporary: true });
      }
    });
  });
  const qi = queue.findIndex(q => q.u.uid === u.uid);
  if (qi >= 0) queue.splice(qi, 1);
}
/* v82：按真人 pid 找回保留房间（换过 UID 也认得）。 */
function findRoomByPid(u) {
  let pid = null; try { pid = personOf(u).pid; } catch (e) { }
  if (!pid) return null;
  for (const r of rooms.values()) {
    /* v83：等待阶段点过「离开房间」就不再自动认回；对局中仍按 pid 恢复牌局 */
    if (r.leftPids && r.leftPids.has(pid) && !r.game) continue;
    if (r.ownerPid === pid) return r;
    if (r.seats.some(s => s && !s.bot && pidOfSeat(s) === pid)) return r;
  }
  return null;
}
/* v82：重新进对战界面 / WS 重连 → 回到保留房间。
   打牌中恢复整局状态，等待中恢复房间视图。 */
function resumeRoom(u, ws) {
  const room = findRoomByPid(u);
  if (!room) return false;
  let pid = null; try { pid = personOf(u).pid; } catch (e) { }
  /* v83：等待阶段点过「离开房间」→ 不再自动加入；对局中仍按 pid 恢复 */
  if (pid && room.leftPids && room.leftPids.has(pid) && !room.game) return false;
  const i = seatOf(room, u);
  if (i < 0) return false;
  if (pid) {
    room.leftPids.delete(pid); room.activePids.add(pid);
    if (!room.presentPids) room.presentPids = new Set();
    room.presentPids.add(pid);
  }
  room.awaySince = 0;
  room.emptySince = 0; room.lingerUntil = 0; room.allOfflineSince = 0;
  room.lastActiveAt = Date.now();
  clearTimeout(room._expireTimer);
  room.seats[i] = u;
  /* v86：恢复状态只发给「发起恢复的这一条连接」。
     原来整桌 pushGame/pushRoom，前端 Net.on('game'/'room') 会 go('play')
     再发一次 room:resume → 无限回环（实测 1.2 秒 3.9 万条），界面狂闪。
     其他人本来就有最新状态，不需要被广播。 */
  if (room.game) {
    const g = room.game;
    send(ws, { t: 'game', gid: room.gid, ...gameView(g, i, room),
      actEvt: g.actEvt || null, bidEvt: g.bidEvt || null,
      bidActs: g.bidActs || [], actLog: g.actLog || [], feed: g.feed || [], resumed: true });
  } else {
    syncActive(room); refreshRoomExpiry(room);
    send(ws, { t: 'room', ...roomView(room), you: i, resumed: true });
  }
  return true;
}
/* v82：切身份后把房间座位上的旧 uid 立刻换成新身份，打牌中途换 UID 不丢座位 */
function rebindSeats(fresh) {
  let pid = null; try { pid = personOf(fresh).pid; } catch (e) { }
  if (!pid) return;
  rooms.forEach(room => {
    room.seats.forEach((s, i) => {
      if (s && !s.bot && pidOfSeat(s) === pid && s.uid !== fresh.uid) room.seats[i] = fresh;
    });
    if (room.game) pushGame(room); else pushRoom(room);
  });
}
function roomView(room) {
  return { gid: room.gid, rule: room.rule, n: room.n, seats: room.seats.map(pubOf), phase: room.game ? room.game.phase : 'wait' };
}
function pushRoom(room) {
  /* v83：每次推房间视图都同步「还有谁没点离开」，避免漏标 / 忘记撤销 */
  syncActive(room); refreshRoomExpiry(room);
  room.seats.forEach((s, i) => {
    if (!s || s.bot) return;
    const w = online.get(s.uid); if (!w) return;
    send(w, { t: 'room', ...roomView(room), you: i });
  });
}
/* 房间解散时通知房里所有真人：v88 前端已监听 room:gone，会清回空牌桌。
   只给「清扫器主动解散」用；显式换局（leaveRoom(u,false)）紧接着会建新房，不推。 */
function notifyRoomGone(room) {
  try {
    const sent = new Set();
    room.seats.forEach(s => {
      if (!s || s.bot) return;
      let pid = null; try { pid = personOf(s).pid; } catch (e) { }
      const keys = pid ? uidsOfPid(pid) : [s.uid];
      keys.forEach(k => {
        if (!k || sent.has(k)) return;
        sent.add(k);
        const w = online.get(k);
        if (w) send(w, { t: 'room:gone' });
      });
    });
  } catch (e) { }
}
/* v84 清扫：等待阶段只要没有真人停留在对战界面前台，awaySince 到点立即解散；
   对局进行中不解散（按 pid 保留座位），返回必定直接回房继续对局。
   v89 口径 1：结算后只看「有没有真人点再来一局」—— 点 rematch 会重建
   room.game（phase 不再是 over），否则从结算时刻起满 10 分钟一律解散，
   不再因为有人停在对战页就无限保留。 */
const ROOM_SWEEP_MS = Math.min(5000, Math.max(500, Number(process.env.DDZ_ROOM_SWEEP_MS) || 5000));
setInterval(() => {
  const now = Date.now();
  rooms.forEach(room => {
    if (room.game && room.game.phase === 'over') {
      if (!room.overSince) room.overSince = Date.now();
      if (now - room.overSince < ROOM_LINGER_MS) return;
      notifyRoomGone(room);
      dropRoom(room);
      return;
    }
    /* v90：对局进行中不再豁免，与等待态一样按「有没有真人在前台」判定。 */
    if (hasPresentHuman(room)) { room.allOfflineSince = 0; return; }
    if (!room.awaySince) { refreshRoomExpiry(room); return; }
    if (now >= room.lingerUntil) {
      /* 对局进行中解散：主动推 room:gone，让还在别处在线的真人立刻清回空牌桌；
         等待态沿用 v84/v88 静默解散（切回对战页发 resume 时回 gone）。 */
      if (room.game) notifyRoomGone(room);
      dropRoom(room);
    }
  });
}, ROOM_SWEEP_MS);
function cardDTO(c) { return { id: c.id, r: c.r, s: c.s, v: c.v, red: c.red, joker: c.joker }; }
function gameView(g, seat, room) {
  const isOver = g.phase === 'over';
  const v = {
    rule: g.rule, n: g.seats, phase: g.phase, seat: seat,
    hand: g.hands[seat].map(cardDTO),
    /* v48：牌局结束后公开所有人的剩余手牌，供「剩牌展示」逐张显示。
       对局中仍只给自己的牌（allHands=null），不泄密。 */
    allHands: isOver ? g.hands.map(h => h.map(cardDTO)) : null,
    counts: g.hands.map(h => h.length),
    landlord: g.landlord, turn: g.turn,
    bottom: g.phase === 'bid' ? null : g.bottom.map(cardDTO),
    deadCount: g.dead.length,
    dead: isOver ? g.dead.map(cardDTO) : null,
    openCard: cardDTO(g.openCard),
    bidTurn: g.bidTurn, firstBidder: g.firstBidder, bid: g.bid,
    bidHighest: g.bid ? g.bid.score : 0,
    /* v45：谁参与过叫分（含不叫）、谁叫过分，前端据此禁用同分按钮、
       并给没有加倍权的人显示说明，不再只靠按钮 disabled 猜。 */
    bidSeats: (g.bidSeq || []).map(b => b.seat).filter((v, i, a) => a.indexOf(v) === i),
    doubleTurn: (g.phase === 'double') ? DDZ.doubleTurn(g) : -1,
    doubleSeats: g.doubleSeats || [], doubleExcluded: g.doubleExcluded || [],
    doubleBidders: g.doubleBidders || [], doubled: g.doubled || [],
    grabCount: g.grabCount, letCount: g.letCount, multiplier: g.multiplier,
    bombCount: g.bombCount || 0, spring: !!g.spring, antiSpring: !!g.antiSpring,
    last: g.last ? { ids: g.last.ids, info: g.last.info, by: g.last.by, cards: g.last.cards.map(cardDTO) } : null,
    lastSeat: g.lastSeat.map(function (x) {
      if (!x) return null;
      if (x.pass) return { pass: true, by: x.by };
      return { info: x.info, by: x.by, cards: x.cards.map(cardDTO) };
    }),
    seats: room.seats.map(pubOf),
    /* v112（B 方案定稿）：把「需要挂『托管中』标的座位」随 game 状态一起下发。
          · 真人但当前不在线  → true（掉线后由系统超时兜底代打）
          · 机器人座位        → false（用户定稿：机器人永远不用挂托管中）
          · 在线真人          → false（前端本地超时托管会自行合并进来）
       注意：机器人本来就是 AI 代打，但按用户要求【永不显示托管标】，
       所以判定里不含 s.bot；只有真人离线、或 v114 服务端超时兜底代打过的真人才挂。
       真人自己再发一次 game:play 会撤销标记，与前端本地 autoPlay 语义一致。
       只在打牌阶段下发非空数组，叫分/加倍/结束阶段不挂牌。
       数组按座位下标，与 seats / counts 同序；前端 S.auto 直接可用。 */
    auto: (g.phase === 'play')
      ? room.seats.map((s, i) => !!(s && !s.bot &&
          (!online.get(s.uid) || (g.autoSeats && g.autoSeats.has(i)))))
      : [],
    result: g.result,
    /* v46：减牌竞叫状态完整下发，前端据此生成「减 N 张」按钮与浮标 */
    cutMode: g.rule === 'cut37',
    cutHigh: g.cutHigh || 0, cutTarget: g.cutTarget || 0,
    cutOptions: g.rule === 'cut37' && g.phase === 'bid' ? DDZ.cutOptions(g) : [],
    cutSeq: g.cutSeq || [],
    farmerNeed: (g.rule === 'cut37' && g.landlord >= 0 && g.phase === 'play')
      ? Math.max(0, g.hands[1 - g.landlord].length - g.cutTarget)
      : null
  };
  return v;
}
/* v66：统一动作流水，只用于「对手动作震动」与审计，不参与引擎判定。
   叫分 / 不叫 / 减牌竞叫 / 加倍 / 不加倍 / 出牌 / 不出 全部记一条，
   用独立 feedSeq，绝不改动 evtSeq（前端播报去重仍按老字段）。 */
function noteAct(g, by, act, phase) {
  if (!g) return;
  g.feedSeq = (g.feedSeq || 0) + 1;
  g.feed = (g.feed || []).concat([{ by: by, act: act, phase: phase || '', seq: g.feedSeq }]).slice(-40);
}
function pushGame(room) {
  const g = room.game; if (!g) return;
  room.seats.forEach((s, i) => {
    if (!s || s.bot) return;
    const w = online.get(s.uid); if (!w) return;
    /* v43：附带显式动作事件（带自增 seq）。客户端不再靠状态差推断，
       否则有人「过」时 m.last 仍是上上家的牌，会被误判成又出了一遍。 */
    send(w, { t: 'game', gid: room.gid, ...gameView(g, i, room),
      actEvt: g.actEvt || null, bidEvt: g.bidEvt || null,
      bidActs: g.bidActs || [], actLog: g.actLog || [],
      feed: g.feed || [] });
  });
  /* v52：每次状态推送都重设「当前行动玩家」的限时，掉线 / 切后台不会卡桌。 */
  armDoubleTimeout(room);
}
function pushResult(room) {
  const g = room.game; if (!g) return;
  /* v121 第五轮深查：原来没有幂等标记，结算后再来一个乱序包触发 pushResult
     会再 settleCoins 一次（金币重复加减）+ 再记一条战绩。 */
  if (room._settled) return;
  room._settled = true;
  /* v89：结算时刻起算 10 分钟窗口；点「再来一局」会把 room.game 重置，
     自然离开 over 状态，窗口作废。 */
  room.overSince = Date.now();
  const delta = settleCoins(room);
  room.seats.forEach((s, i) => {
    if (!s || s.bot) return;
    const w = online.get(s.uid); if (!w) return;
    /* v48：结算消息也带上全部剩余手牌 + 昵称 + 身份，先展示剩牌再弹结算框。 */
    send(w, { t: 'result', gid: room.gid, seat: i, n: room.n || g.seats, rule: room.rule,
      landlord: g.landlord, winner: g.winner, result: g.result,
      allHands: g.hands.map(h => h.map(cardDTO)), seats: room.seats.map(pubOf),
      coinDelta: delta[s.uid] || 0, coins: s.coins | 0 });
  });
}

/* v45：叫分日志记「这个人实际叫了几分 / 不叫」，不再记全场最高分。
   以前 pass 也会被记成当前最高分，三个人头上全显示「叫 1 分」。
   引擎拒绝同分后机器人仍可能撞上旧决策，统一在这里降级为不叫，避免卡桌。 */
function applyBidAndLog(g, seat, act, gid) {
  const r = DDZ.applyBid(g, seat, act);
  if (!r.err) {
    /* v82：46 张模式已删除，叫分制统一生效；
       减牌玩法的「分数」就是减牌张数，act 记成 cut 供前端念「减 N 张」。 */
    const score = (act && act.type === 'bid') ? (Number(act.score) || 0)
      : (act && act.type === 'cut') ? (Number(act.count) || 0) : 0;
    g.evtSeq = (g.evtSeq || 0) + 1;
    g.bidEvt = { by: seat, score: score, act: act ? act.type : 'pass', seq: g.evtSeq, gid: gid };
    g.bidActs = (g.bidActs || []).concat([{ by: seat, score: score, act: g.bidEvt.act, seq: g.evtSeq }]).slice(-12);
    noteAct(g, seat, g.bidEvt.act || 'pass', 'bid');
  }
  return r;
}

/* v75：把真实打出的牌记进 g.seenCards，供机器人「记牌」判断顶张。
   只追加一个普通字段，不参与引擎任何判定；重启后新局自动为空。 */
function rememberPlay(g, hand, ids) {
  if (!g || !hand) return;
  var set = {}; (ids || []).forEach(function (id) { set[id] = 1; });
  var seen = (g.seenCards = g.seenCards || []);
  hand.forEach(function (c) { if (set[c.id]) seen.push({ v: c.v, id: c.id }); });
  if (seen.length > 200) g.seenCards = seen.slice(-200);
}

/* 机器人驱动 */
function scheduleBots(room) {
  clearBotTimers(room);
  const g = room.game; if (!g || g.phase === 'over') return;
  const seat = (g.phase === 'bid') ? g.bidTurn
    : (g.phase === 'double') ? DDZ.doubleTurn(g) : g.turn;
  const who = room.seats[seat];
  if (process.env.DDZ_DEBUG) console.log('[sched] seat', seat, 'isBot', !!(who && who.bot), 'phase', g.phase, 'seats', room.seats.map(x => x ? (x.bot ? 'BOT' : 'P') : '-').join(','));
  if (!who || !who.bot) return;
  const delay = AI.thinkTime(g, seat);
  const t = setTimeout(() => botAct(room, seat), delay);
  room.botTimers.push(t);
}
function botAct(room, seat) {
  const g = room.game; if (!g || g.phase === 'over') return;
  const who = room.seats[seat]; if (!who || !who.bot) return;
  try {
    if (g.phase === 'double') {
      /* v75：改用 AI 的手牌强度 + 炸弹/王炸判断，牌不够硬不乱加倍 */
      const yes = !!AI.double(g, seat);
      DDZ.applyDouble(g, seat, yes);
      noteAct(g, seat, yes ? 'double' : 'nodouble', 'double');
      pushGame(room);
      scheduleBots(room);
      return;
    }
    if (g.phase === 'bid') {
      let act;
      if (g.rule === 'cut37') act = AI.cut(g, seat);
      else act = AI.bid(g, seat);
      let r = applyBidAndLog(g, seat, act, room.gid);
      if (r.err) {
        console.error('[bot bid]', r.err, g.rule, JSON.stringify(act));
        /* v45：引擎拒绝同分叫分后，立刻降级成「不叫」推进轮次，
           否则 scheduleBots 会一直重新调度同一个机器人，整桌卡死。 */
        if (g.phase === 'bid' && g.bidTurn === seat) r = applyBidAndLog(g, seat, { type: 'pass' }, room.gid);
      }
      if (r.redeal) {
        room.game = DDZ.newGame(room.rule);
        room.game.bidTurn = room.game.firstBidder;
        room.seats.forEach(s => { if (!s || !s.bot) return; const w = online.get(s.uid); if (w) send(w, { t: 'toast', msg: '无人叫地主，重新发牌' }); });
        pushGame(room); scheduleBots(room); return;
      }
      pushGame(room);
    } else if (g.phase === 'play') {
      const a = AI.play(g, seat);
      const handBefore = g.hands[seat].slice();
      const r = DDZ.applyPlay(g, seat, a.ids || []);

            if (!r.err) {
              rememberPlay(g, handBefore, a.ids || []);

              g.evtSeq = (g.evtSeq || 0) + 1;

              g.actEvt = { by: seat, act: (Array.isArray(a.ids) && a.ids.length) ? 'play' : 'pass', seq: g.evtSeq, gid: room.gid };
              /* v44：机器人每做一次出牌动作都记进权威日志，客户端据此渲染
                 叫分/出牌浮标，不再靠「状态差推断」漏掉某一家。 */
              g.actLog = (g.actLog || []).concat([{ by: seat, act: g.actEvt.act, seq: g.evtSeq }]).slice(-24);
              noteAct(g, seat, g.actEvt.act, 'play');

            }
      if (r.err) {
        console.error('[bot play]', r.err); DDZ.applyPlay(g, seat, []);
        g.evtSeq = (g.evtSeq || 0) + 1;
        g.actEvt = { by: seat, act: 'pass', seq: g.evtSeq, gid: room.gid };
        g.actLog = (g.actLog || []).concat([{ by: seat, act: 'pass', seq: g.evtSeq }]).slice(-24);
        noteAct(g, seat, 'pass', 'play');
      }
      pushGame(room);
      if (g.phase === 'over') { saveGame(room); pushResult(room); return; }
    }
  } catch (e) { console.error('[bot]', e.message); }
  scheduleBots(room);
}
/* v52：阶段限时兜底 —— 每位玩家叫分 8 秒、加倍 4 秒；
   v114 定夺 8=A 追加：出牌阶段真人 32 秒无响应也由服务端兜底代打一手。
   超时后真人自动「不叫 / 不加倍 / 出一手或不出」并推进轮次；机器人由
   scheduleBots 驱动，不受这里影响。统一由 pushGame() 重设计时器，
   任何推进状态的位置都不会漏设。函数名保留 armDoubleTimeout 以兼容原有调用。 */
const phaseTimers = new Map();
/* 前端 game.js 的本地出牌倒计时是 30 秒（超时后 autoPlay 自己发 game:play）。
   服务端多给 2 秒缓冲：只要前端还活着，一定是前端先代打 → pushGame 重设这里
   的定时器 → 服务端不插手，这就是「互斥」。只有前端被杀 / 断网 / 卡死时，
   服务端才在 32 秒后接管，避免整桌永久卡住。可用环境变量缩短以便自检。 */
const PLAY_TIMEOUT_MS = Math.max(1000, Number(process.env.DDZ_PLAY_TIMEOUT_MS) || 32000);
/* v114 定夺 8=A：真人出牌超时 / 掉线 / 杀后台时的服务端兜底动作。
   复用 botAct 的出牌写法（AI.play → 引擎拒绝则降级「不出」→ 权威动作日志
   → pushGame → scheduleBots），但只作用于真人座位，机器人永不进这里。 */
function serverAutoAct(room, seat) {
  const g = room.game;
  if (!g || g.phase !== 'play' || g.turn !== seat) return;
  const who = room.seats[seat];
  if (!who || who.bot) return;
  /* 挂「托管中」标：只给真人；机器人座位永远不进 Set（v112 定稿口径不变）。 */
  if (!g.autoSeats) g.autoSeats = new Set();
  g.autoSeats.add(seat);
  try {
    let ids = [];
    try { const a = AI.play(g, seat); ids = (a && Array.isArray(a.ids)) ? a.ids : []; }
    catch (e) { ids = []; }
    const handBefore = g.hands[seat].slice();
    let r = DDZ.applyPlay(g, seat, ids);
    if (r.err) {
      /* 引擎拒绝（打不过上家 / 牌型不合法 / 先手不能不出）时不能一味降级 pass：
         applyPlay 对「先手 ids=[]」会返回『你是先手，必须出牌』，
         那样状态不推进、定时器被 pushGame 重设，反而变成每轮空转。
         改成与前端 autoPlay 第一次超时一致的口径：能压就出最小一手，
         压不过才不出；先手保底直接出手里第一张单牌。 */
      const need = (g.last && g.last.by !== seat) ? g.last.info : null;
      let h = null;
      try { h = DDZ.hint(g.hands[seat], need, {}); } catch (e) { }
      ids = h ? (h.ids || []) : [];
      r = ids.length ? DDZ.applyPlay(g, seat, ids) : DDZ.applyPlay(g, seat, []);
      if (r.err && g.hands[seat].length) {
        ids = [g.hands[seat][0].id];
        r = DDZ.applyPlay(g, seat, ids);
      }
    }
    if (!r.err) rememberPlay(g, handBefore, ids);
    const played = !r.err && ids.length > 0;
    g.evtSeq = (g.evtSeq || 0) + 1;
    g.actEvt = { by: seat, act: played ? 'play' : 'pass', seq: g.evtSeq, gid: room.gid };
    g.actLog = (g.actLog || []).concat([{ by: seat, act: g.actEvt.act, seq: g.evtSeq }]).slice(-24);
    noteAct(g, seat, g.actEvt.act, 'play');
    pushGame(room);
    if (g.phase === 'over') { saveGame(room); pushResult(room); return; }
    scheduleBots(room);
  } catch (e) { console.error('[auto]', e.message); }
}
function clearPhaseTimer(gid) {
  const x = phaseTimers.get(gid);
  if (x && x.t) { clearTimeout(x.t); phaseTimers.delete(gid); }
}
function armDoubleTimeout(room) {
  clearPhaseTimer(room.gid);
  const g = room.game;
  if (!g || g.phase === 'over') return;
  /* v114 定夺 8=A：出牌阶段也给「当前行动的真人」设限时。
     机器人由 scheduleBots 驱动，不设；真人一旦自己动手（含前端 autoPlay
     发来的 game:play），pushGame 会重设这里的定时器，服务端就不会抢跑。 */
  if (g.phase === 'play') {
    const seat = g.turn;
    if (seat == null || seat < 0) return;
    const who = room.seats[seat];
    if (!who || who.bot) return;
    const t = setTimeout(() => {
      phaseTimers.delete(room.gid);
      const gg = room.game;
      if (!gg || gg !== g || gg.phase !== 'play' || gg.turn !== seat) return;
      serverAutoAct(room, seat);
    }, PLAY_TIMEOUT_MS);
    phaseTimers.set(room.gid, { t: t, phase: 'play', seat: seat });
    return;
  }
  if (g.phase !== 'bid' && g.phase !== 'double') return;
  const isBid = g.phase === 'bid';
  const seat = isBid ? g.bidTurn : DDZ.doubleTurn(g);
  if (seat == null || seat < 0) return;
  const who = room.seats[seat];
  if (!who || who.bot) return;                 // 机器人由 scheduleBots 驱动
  const limit = isBid ? 8000 : 4000;
  const t = setTimeout(() => {
    phaseTimers.delete(room.gid);
    const gg = room.game;
    if (!gg || gg.phase !== (isBid ? 'bid' : 'double')) return;
    if ((isBid ? gg.bidTurn : DDZ.doubleTurn(gg)) !== seat) return;
    if (isBid) {
      /* 超时按「不叫」处理，必须走 applyBidAndLog 写权威日志，
         前端才有浮标和语音，不会「直接出结果」。 */
      const r = applyBidAndLog(gg, seat, { type: 'pass' }, room.gid);
      if (r && r.redeal) {
        room.game = DDZ.newGame(room.rule);
        room.game.bidTurn = room.game.firstBidder;
        pushGame(room); scheduleBots(room); return;
      }
    } else {
      DDZ.applyDouble(gg, seat, false);
      noteAct(gg, seat, 'nodouble', 'double');
    }
    pushGame(room);
    scheduleBots(room);
  }, limit);
  phaseTimers.set(room.gid, { t: t, phase: isBid ? 'bid' : 'double', seat: seat });
}

function tryStart(room) {
  if (room.game) return;
  if (room.seats.every(s => s)) {
    room.game = DDZ.newGame(room.rule);
    room.game.bidTurn = room.game.firstBidder;
    pushGame(room);
    scheduleBots(room);
  }
}
/* v64 金币结算：底分 10 × 倍数（不加倍时每局 ±10）；地主在三人场输赢翻倍 */
function settleCoins(room) {
  const g = room.game; if (!g || !g.result) return {};
  const base = 10 * (g.multiplier || 1);
  const delta = {};
  room.seats.forEach((s, i) => {
    if (!s || s.bot) return;
    if (typeof s.coins !== 'number') s.coins = randomCoins();
    const iAmLandlord = i === g.landlord;
    const iWin = g.result.winnerSide === (iAmLandlord ? 'landlord' : 'farmer');
    const n = g.seats;
    const weight = (n === 3 && iAmLandlord) ? 2 : 1;
    const d = (iWin ? 1 : -1) * base * weight;
    delta[s.uid] = d;
    addCoins(s, d);
  });
  store.save();
  return delta;
}
function saveGame(room) {
  const g = room.game;
  if (room.seats.every(s => s && s.bot)) return;   // 纯机器人对局不记录
  const rec = {
    gid: room.gid + ':' + Date.now(), ts: Date.now(), rule: g.rule,
    players: room.seats.map(s => s.uid),
    pids: room.seats.map(s => {
      if (!s || s.bot) return null;
      const su = db.users[s.uid];
      return su ? personOf(su).pid : null;
    }),
    names: room.seats.map(s => s.cur.nick),
    bots: room.seats.map(s => !!s.bot),
    landlord: g.landlord, winner: g.winner, winnerSide: g.result.winnerSide,
    multiplier: g.multiplier, bombCount: g.bombCount,
    spring: g.spring, antiSpring: g.antiSpring, letCount: g.letCount
  };
  db.games.push(rec);
  if (db.games.length > 4000) db.games = db.games.slice(-2000);
  store.save();
}
function fillBots(room) {
  room.seats.forEach((s, i) => { if (!s) room.seats[i] = makeBot(); });
}
/* 开房后若一段时间内没有真人加入，自动邀请在线玩家补位开局 */
function scheduleAutoFill(room, ms) {
  clearBotTimers(room);
  const t = setTimeout(() => {
    if (!rooms.has(room.gid)) return;
    if (room.game) return;
    if (room.seats.every(s => s)) return tryStart(room);
    fillBots(room);
    pushRoom(room);
    tryStart(room);
  }, ms || 9000);
  room.botTimers.push(t);
}

/* ==================================================================
 * v101：系统通知会话
 * 上下线等提醒不再按「好友」落进各自会话（会刷屏、删了又被新事件顶回来），
 * 统一归到一个固定只读会话「📢 系统通知」。隐藏按【真人 pid】记录，
 * 换 UID 后删除依然有效。
 * ================================================================== */
const SYS_UID = 'u_sys_notice';
const SYS_PID = 'p_sys_notice';
const SYS_NICK = '📢 系统通知';
function sysHiddenFor(pid) {
  if (!db.sysHidden) db.sysHidden = {};
  if (!db.sysHidden[pid]) db.sysHidden[pid] = {};
  return db.sysHidden[pid];
}
/* ---------------- 消息 ---------------- */
function saveMsg(m) { db.messages.push(m); if (db.messages.length > 6000) db.messages = db.messages.slice(-3000); store.save(); }
/* v76：给联系人补真人 pid，前端据此判断是否已从聊天迁到好友空间。
   v77：调用点既有 user 对象也有 uid 字符串，统一归一后再取联系人；
   原来写死 u.uid，传字符串时 contactsOf(undefined) 会让 auth 分支直接抛错。 */
function contactsWithPid(u) {
  const owner = (u && typeof u === 'object') ? u.uid : String(u || '');
  const list = contactsOf(owner).map(function (c) {
    const uu = db.users[String(c.uid)];
    return Object.assign({}, c, { pid: uu ? (uu.pid || null) : null });
  });
  /* v101：系统通知固定置顶。online:true 让它排在离线用户之前，
     sys:true 让前端把状态文字显示成「系统」而不是「在线」。 */
  if (!list.some(c => String(c.uid) === SYS_UID)) {
    list.unshift({
      uid: SYS_UID, nick: SYS_NICK, pid: SYS_PID, online: true, sys: true,
      test: false, self: false, ts: Date.now() + 1e13, room: null,
      avatar: { seed: 70001, style: 2, hue: 168, hue2: 200, face: 1, acc: 0, ring: 0 }
    });
  }
  return list;
}
function sFriendPids(me) {
  return (db.sfriends && db.sfriends[me] ? db.sfriends[me] : [])
    .map(f => f && f.pid).filter(Boolean);
}
function pushRoute(u) {
  const me = personOf(u).pid;
  const pids = sFriendPids(me);
  /* v78：推给本机这个真人的所有在线连接（多端一致），不再只推 online 里那一条 */
  for (const [w2, c] of clients) {
    if (c && c.u && c.u.pid === me) send(w2, { t: 'route:list', pids });
  }
}
/* v76：viewerPid 是否把 otherPid 加进了好友空间（1A 只按本机算）。 */
function routeHas(viewerPid, otherPid) {
  return sFriendPids(viewerPid).indexOf(otherPid) >= 0;
}
function currentUidOfPid(pid) {
  const p = db.persons[pid];
  if (!p) return null;
  const us = (p.uids || []).slice();
  for (let i = us.length - 1; i >= 0; i--) if (online.has(us[i])) return us[i];
  return us[us.length - 1] || null;
}

/* 邀请卡片：在双方会话里落一条 kind:'invite' 的消息，
   对方即使当时离线，回头打开聊天也能看到并一键加入。 */
function sendInviteCard(from, to, room) {
  if (to === from.uid) return;
  const target = db.users[to];
  if (!target) return;
  let fromPid = null, toPid = null;
  try { fromPid = personOf(from).pid; } catch (e) { }
  try { toPid = personOf(target).pid; } catch (e) { }
  /* v85：对方换过身份时按真人 pid 找到当前在线 UID 投递；
     卡片带上双方 pid，前端 ChatRoute 才能判断「聊天 / 好友空间」归属。 */
  const cur = toPid ? currentUidOfPid(toPid) : null;
  const deliverTo = cur || to;
  const msg = {
    id: mid(), from: from.uid, fromPid, toPid, to: deliverTo,
    origTo: deliverTo !== to ? to : null,
    ts: Date.now(), read: false,
    kind: 'invite',
    gid: room.gid,
    rule: room.rule,
    text: '🎮 邀请你一起打牌',
    nick: dispNick(from)
  };
  /* v89 口径 3：接收方把发送方迁进了好友空间 → 只在好友空间显示；
     没迁 → 只在聊天会话显示。服务端只落一份、只推一份，不再同时推
     chat + secret:msg 靠前端过滤（原来解好友后旧卡片会从聊天里冒出来，
     等于显示两次）。离线时同样有持久化：好友空间存 rr.msgs，
     聊天侧存 db.messages，上线各自拉到。 */
  const routed = !!(toPid && fromPid && routeHas(toPid, fromPid));
  if (!routed) {
    saveMsg(msg);
    const deliver = new Set();
    try { uidsOfPid(toPid).forEach(k => { if (k) deliver.add(k); }); } catch (e) { }
    deliver.add(to); deliver.add(deliverTo);
    deliver.forEach(k => { const w = online.get(k); if (w) send(w, { t: 'chat', msg }); });
  } else {
    try {
      const rr = touchSecret(toPid, fromPid);
      if (rr && !(rr.msgs || []).some(x => String(x.id) === String(msg.id))) {
        const smsg = Object.assign({}, msg, {
          mirrored: true, fromName: dispNick(from), fromAvatar: dispAvatar(from)
        });
        rr.msgs.push(smsg); rr.ts = Date.now(); store.save();
        uidsOfPid(toPid).forEach(k => {
          const w2 = online.get(k);
          if (w2) send(w2, { t: 'secret:msg', rid: rr.rid, msg: smsg });
        });
        pushSecretRoomsToPid(toPid);
      }
    } catch (e) { }
  }
  /* 邀请方自己也能看到「已发出邀请」。v89：主叫自己也按本机路由只收一份，
     否则主叫若把对方加进了好友空间，chat 回显会被 ChatRoute 过滤掉，
     表现为「明明发了邀请，自己这边什么都没有」。 */
  const wc = online.get(from.uid);
  if (wc) {
    const fromRouted = !!(fromPid && toPid && routeHas(fromPid, toPid));
    const mine = Object.assign({}, msg, { to: to, mine: true });
    if (fromRouted) {
      try {
        const rr2 = touchSecret(fromPid, toPid);
        if (rr2 && !(rr2.msgs || []).some(x => String(x.id) === String(msg.id))) {
          const smsg2 = Object.assign({}, mine, {
            mirrored: true, fromName: dispNick(from), fromAvatar: dispAvatar(from)
          });
          rr2.msgs.push(smsg2); rr2.ts = Date.now(); store.save();
          send(wc, { t: 'secret:msg', rid: rr2.rid, msg: smsg2 });
          pushSecretRoomsToPid(fromPid);
        }
      } catch (e) { }
    } else {
      send(wc, { t: 'chat', msg: mine });
    }
    send(wc, { t: 'contacts', list: contactsWithPid(from.uid) });
  }
}
/* ---------- 单向删除：只影响本人，对方完全不知道 ---------- */
function hideOf(uid) {
  if (!db.hidden) db.hidden = {};
  if (!db.hidden[uid]) db.hidden[uid] = { msgs: {}, threads: {} };
  if (!db.hidden[uid].msgs) db.hidden[uid].msgs = {};
  if (!db.hidden[uid].threads) db.hidden[uid].threads = {};
  /* v80：会话新起点（删除/重新发起的时刻）。老消息即使没被逐条隐藏，
     也不允许出现在重新发起的新会话里。 */
  if (!db.hidden[uid].epochs) db.hidden[uid].epochs = {};
  return db.hidden[uid];
}
function hiddenFor(uid) {
  const h = (db.hidden && db.hidden[uid]) || {};
  return { msgs: h.msgs || {}, threads: h.threads || {}, epochs: h.epochs || {} };
}
function msgHidden(uid, id) { return !!hiddenFor(uid).msgs[String(id)]; }
function hideMsgs(uid, ids) {
  const h = hideOf(uid);
  ids.forEach(id => { h.msgs[String(id)] = 1; });
  /* v101：系统通知按 pid 记一份，换 UID 后删过的消息不再复活 */
  try {
    const vu = db.users[uid];
    if (vu) { const sh = sysHiddenFor(personOf(vu).pid); ids.forEach(id => { sh[String(id)] = 1; }); }
  } catch (e) { }
  store.save();
}
/* v80：一条消息是否属于「uid a ↔ uid b」这个会话。
   v89 按用户口径改成「各看各的，一条消息只进一个会话」：
   - 发送方：按他原本填写的目标 UID（sentTo）归属，保证「刚发的消息重开
     会话就消失」不回归（v80 修的 bug）；
   - 接收方：只按落库 to（= 对方已切换后的当前 UID）归属，历史 UID 会话
     不再新增消息（原有会话里的老消息保留，除非手动删会话）；
   - v88 及以前落库的消息没有 sentTo，继续按旧 origTo 规则命中，
     老会话一条不少。 */
function inPair(m, a, b) {
  const f = String(m.from || ''), t = String(m.to || '');
  const o = String(m.origTo || ''), s = String(m.sentTo || '');
  if (s) {
    if (f === a) return s === b;              /* 我发的：只进我填的那个会话 */
    return (t === a && f === b);              /* 对方发我的：只进当前 UID 会话 */
  }
  /* 老数据：保持 v80 匹配规则 */
  if (f === a && (t === b || o === b)) return true;
  if (t === a && (f === b || o === b)) return true;
  if (o === a && (f === b || t === b)) return true;
  return false;
}
/* 删掉整个会话：把当前这些消息标记为「我这边不显示」，对方那边原封不动。
   v80：同时记 epoch，重新发起会话后老消息一律不复活。 */
function hideThread(uid, withUid) {
  const h = hideOf(uid);
  const now = Date.now();
  db.messages.forEach(m => { if (inPair(m, String(uid), String(withUid))) h.msgs[String(m.id)] = 1; });
  if (String(withUid) === SYS_UID) {
    try {
      const vu = db.users[uid];
      if (vu) {
        const sh = sysHiddenFor(personOf(vu).pid);
        db.messages.forEach(m => {
          if (m && m.kind === 'sysnotice' && String(m.toPid || '') === String(personOf(vu).pid))
            sh[String(m.id)] = 1;
        });
        /* v121 第十五轮：全局上下线事件也要随「清空通知」一起隐藏，
           否则老消息清空了、全服事件还留在框里，看起来像删不掉。 */
        (db.sysEvents || []).forEach(e => { sh['sysev_' + e.id] = 1; });
      }
    } catch (e) { }
  }
  /* v102：系统通知会话是固定框，不能「删会话」——只清空通知。
     不写 threads / epochs，否则前端框还在、历史被 epoch 挡掉，
     看起来就像「删了又回来」。 */
  if (String(withUid) !== SYS_UID) {
    h.threads[String(withUid)] = now;
    h.epochs[String(withUid)] = now;
  }
  store.save();
}
function threadHiddenTs(uid, withUid) { return hiddenFor(uid).threads[String(withUid)] || 0; }
function threadEpoch(uid, withUid) { return hiddenFor(uid).epochs[String(withUid)] || 0; }

function chatBetween(a, b) {
  a = String(a); b = String(b);
  /* v101：系统通知按【真人 pid】归属，接收方换过 UID 也照样看得到 */
  if (b === SYS_UID) {
    let vp = null;
    try { const uu = db.users[a]; if (uu) vp = personOf(uu).pid; } catch (e) { }
    if (!vp) return [];
    /* v121 第十五轮：系统通知会话显示【所有用户】的上线下线消息。
       老数据仍是「按接收者 pid 各写一条」的 sysnotice，保持兼容；
       新增的全局事件放在 db.sysEvents（一条事件全服共享，不按人复制，
       避免 N 人在线时每次上下线往 db.messages 里灌 N 条把真聊天挤掉）。 */
    const old = db.messages
      .filter(m => m && m.kind === 'sysnotice' && String(m.toPid || '') === String(vp));
    const all = (db.sysEvents || []).map(e => ({
      id: 'sysev_' + e.id, from: SYS_UID, fromPid: SYS_PID, to: a, toPid: vp,
      ts: e.ts, read: false, kind: 'sysnotice', online: e.online, whoPid: e.pid,
      text: (e.nick || '玩家') + (e.online ? ' 已上线' : ' 已离线'), sysAll: true
    }));
    return old.concat(all).sort((x, y) => (x.ts || 0) - (y.ts || 0)).slice(-200);
  }
  return db.messages.filter(m => inPair(m, a, b)).sort((x, y) => x.ts - y.ts).slice(-200);
}
/* 按「查看者」过滤掉他自己删掉的消息，以及 epoch 之前的老消息 */
function chatBetweenFor(a, b, viewer) {
  const ep = threadEpoch(viewer, b);
  /* v101：系统通知的删除按 pid 记，换 UID 后也不会复活 */
  let vp = null;
  try { const vu = db.users[viewer]; if (vu) vp = personOf(vu).pid; } catch (e) { }
  const sh = (vp && db.sysHidden && db.sysHidden[vp]) || {};
  return chatBetween(a, b).filter(m =>
    !msgHidden(viewer, m.id) && !sh[String(m.id)] && (!ep || (m.ts || 0) > ep));
}
function roomOf(uid) {
  for (const r of rooms.values()) {
    const i = r.seats.findIndex(s => s && s.uid === uid);
    if (i >= 0) return { gid: r.gid, rule: r.rule, n: r.n, phase: r.game ? r.game.phase : 'wait', filled: r.seats.filter(Boolean).length };
  }
  return null;
}
/* ==================================================================
 *  内置「测试助手」（回声机器人）
 *
 *  用途：装 APK 之前，用手机/电脑浏览器就能把聊天、语音、图片、视频、
 *        文件、表情、好友空间全试一遍，不用一遍遍打包安装。
 *
 *  行为：你发什么，它原样回一条同类消息（文字/图片/视频/语音/文件/表情）。
 *        它不产生任何假账号，也不会出现在别人的列表里。
 *
 *  删除：长按会话删除即可；删掉后不再自动出现。
 *        需要时点「我的 → 重新生成测试会话」即可恢复。
 * ================================================================== */
const ECHO_UID = 'u_echo_bot';
const ECHO_PID = 'p_echo_bot';
const ECHO_NICK = '\u{1F9EA} \u6d4b\u8bd5\u52a9\u624b';
function echoAvatar() {
  return { seed: 99001, style: 3, hue: 42, hue2: 58, face: 2, acc: 1, ring: 1 };
}
function ensureEcho() {
  if (!db.persons) db.persons = {};
  if (!db.users[ECHO_UID]) {
    db.users[ECHO_UID] = {
      uid: ECHO_UID, token: 'echo', device: '__echo__', createdAt: Date.now(),
      lastLogin: Date.now(), cur: { nick: ECHO_NICK, avatar: echoAvatar() },
      bot: true, echo: true, coins: 0
    };
  }
  if (!db.persons[ECHO_PID]) {
    db.persons[ECHO_PID] = {
      pid: ECHO_PID, nick: ECHO_NICK, avatar: echoAvatar(),
      devices: ['__echo__'], uids: [ECHO_UID], coins: 0, secretPin: null, locOn: false, echo: true
    };
  }
  return db.users[ECHO_UID];
}
/* 用户是否把测试会话删掉了（删掉就不再自动出现，除非手动恢复）
   注意：contactsOf 收到的参数可能是 uid 字符串，也可能是 user 对象，两种都要认 */
function echoHiddenFor(u) {
  const uu = (typeof u === 'string') ? db.users[u] : u;
  return !!(uu && uu.echoHidden);
}
function echoRoomHiddenFor(pid) {
  const p = db.persons[pid];
  return !!(p && p.echoSecretHidden);
}
/* 回声：原样回一条同类消息（延迟一点点，看起来像对方在打字） */
function echoReply(ws, u, msg, via) {
  setTimeout(function () {
    try {
      const back = { id: mid(), from: via === 'secret' ? ECHO_UID : ECHO_UID, ts: Date.now(), read: false };
      ['kind', 'text', 'url', 'name', 'size', 'dur', 'sticker'].forEach(function (k) {
        if (msg[k] !== undefined) back[k] = msg[k];
      });
      if (via === 'secret') {
        const me = personOf(u).pid;
        const r = getSecretByRid(ridOf(me, ECHO_PID));
        if (!r) return;
        const full = Object.assign({}, back, { fromPid: ECHO_PID, fromName: ECHO_NICK, fromAvatar: echoAvatar() });
        r.msgs.push(full); r.ts = Date.now(); store.save();
        send(ws, { t: 'secret:msg', rid: r.rid, msg: full });
      } else {
        const full = Object.assign({}, back, { from: ECHO_UID, to: u.uid });
        saveMsg(full);
        send(ws, { t: 'chat', msg: full });
      }
    } catch (e) { }
  }, 320);
}

/* ---------- 好友名单 ----------
 * 以「真人 pid」为单位存：换昵称 / 换 ID 后好友依旧在（一台手机 = 一个人）。
 * via='main'  → db.friends   主界面聊天的好友
 * via='secret'→ db.sfriends  隐私空间的好友（完全独立，不互通）
 */
function fMap(via) {
  if (via === 'secret') { if (!db.sfriends) db.sfriends = {}; return db.sfriends; }
  if (!db.friends) db.friends = {};
  /* 机器人难度：1~5，服务端统一保存，对所有人生效 */
  if (db.botLevel === undefined || db.botLevel === null) db.botLevel = 3;
  return db.friends;
}
function friendsOf(pid, via) {
  const m = fMap(via);
  if (!m[pid]) m[pid] = [];
  return m[pid];
}
function addFriend(pid, fpid, via) {
  if (pid === fpid) return { err: '不能添加自己' };
  const arr = friendsOf(pid, via);
  if (arr.some(x => x.pid === fpid)) return { err: '已经是好友了' };
  arr.push({ pid: fpid, ts: Date.now() });
  store.save();
  return { ok: true };
}
function delFriend(pid, fpid, via) {
  const m = fMap(via);
  m[pid] = (m[pid] || []).filter(x => x.pid !== fpid);
  store.save();
  return { ok: true };
}
/* v80：好友卡片永远给「最新身份」的 UID。
   currentUidOfPid 从 person.uids 末尾往前找在线的，否则取最后一个；
   换身份时新 UID 总是追加在末尾。旧版从 uids 头部开始找在线，
   旧身份若还挂着连接就会返回旧 UID，好友列表就更新不到新 UID。 */
function uidOfPid(pid) { return currentUidOfPid(pid); }
/* 好友卡片：昵称 / 头像 / 在线状态 */
function friendCard(pid) {
  const p = db.persons[pid];
  if (!p) return null;
  const uid = uidOfPid(pid);
  const u = uid && db.users[uid];
  return {
    pid: pid,
    uid: uid || '',
    nick: u ? dispNick(u) : (p.nick || '玩家'),
    avatar: u ? (dispAvatar(u) || p.avatar || null) : (p.avatar || null),
    online: !!(uid && online.has(uid))
  };
}
function friendList(pid, via) {
  return friendsOf(pid, via)
    .map(x => friendCard(x.pid))
    .filter(Boolean)
    .sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0));
}
/* 按 UID 或昵称查找可添加的人（不含自己） */
function findPeople(pid, q) {
  q = String(q || '').trim();
  if (!q) return [];
  const seen = new Set();
  const out = [];
  const push = (p) => {
    if (!p || p.pid === pid || seen.has(p.pid)) return;
    seen.add(p.pid); out.push(friendCard(p.pid));
  };
  /* v114 定夺 6=B：只做精确匹配（完整 UID 或昵称完全相等）。
     原来是 indexOf 子串 + UID 前缀兜底，单字符就能枚举全服 pid/nick/头像，
     有社工与骚扰面。改成精确后「加好友」需要输全 UID 或完整昵称。 */
  Object.values(db.users).forEach(u => {
    if (u.bot || !u.pid) return;
    if (String(u.uid) === q) push(db.persons[u.pid]);
  });
  Object.values(db.persons).forEach(p => {
    if (p.pid === pid) return;
    if (String(p.nick || '') === q) push(p);
  });
  /* v78：换身份后当前昵称与 person.nick 不同，按完整昵称也要能命中 */
  Object.values(db.users).forEach(u => {
    if (u.bot || !u.pid || u.pid === pid) return;
    if (String((u.cur && u.cur.nick) || '') === q) push(db.persons[u.pid]);
  });
  return out.slice(0, 20);
}

function contactsOf(u) {
  /* v63：主聊天「故意」按 uid 分组，绝不按 pid 合并。
     同一个真人换过几次身份，对方在这里就能看到几个昵称各自独立的会话。
     唯一要排除的是「自己同 pid 的历史分身」——那是自己，不该出现在自己的列表里。 */
  const set = new Map();
  const uid = typeof u === 'string' ? u : u.uid;
  const hid = hiddenFor(uid).threads || {};
  const hiddenTs = k => hid[String(k)] || 0;
  /* v41：删掉的会话不因「是好友 / 此刻在线」自动复活。
     只有之后来了新消息，或本人从好友列表点「重新发起」(chat:reopen)，才会再出现。
     好友名单本身仍在，随时可以从好友弹窗打开会话。 */
  try {
    const me = personOf(u).pid;
    friendList(me, 'main').forEach(f => {
      if (f.uid && db.users[f.uid] && !hiddenTs(f.uid)) set.set(f.uid, Date.now() + 5e12);
    });
  } catch (e) { }
  db.messages.forEach(m => {
    if (msgHidden(u, m.id)) return;
    const o = m.from === u ? m.to : (m.to === u ? m.from : null);
    if (o && db.users[o]) set.set(o, m.ts);
  });
  db.games.forEach(g => {
    if (g.players.indexOf(uid) < 0) return;
    g.players.forEach(p => {
      if (p === uid || !db.users[p]) return;
      if (hiddenTs(p) && g.ts <= hiddenTs(p)) return;
      set.set(p, Math.max(set.get(p) || 0, g.ts));
    });
  });
  /* 只显示「真正打过交道」的人：聊过天 或 同场打过牌 或 此刻在线。
     不再把服务器里注册过的所有账号都塞进列表 —— 那会凭空冒出一大堆从没见过的假人。 */
  online.forEach((_v, k) => {
    if (k === uid || !db.users[k] || db.users[k].bot || set.has(k) || hiddenTs(k)) return;
    set.set(k, Date.now());
  });
  /* v79：所有登录过的真人用户，彼此在聊天界面都要能看到会话框（含离线）。
     以前只列「聊过 / 同场打过 / 此刻在线」的人，对方一换身份或一离线，
     会话框直接消失，离线状态也就无从看起。这里按 UID 全量纳入、
     用 lastLogin 当排序权重；被本人删掉的会话仍不复活。 */
  Object.keys(db.users).forEach(k => {
    const x = db.users[k];
    if (!x || x.bot || k === uid || set.has(k)) return;
    const ht = hiddenTs(k);
    /* v80：删掉的会话，若这个 UID 之后再没登录过，就永不复活；
       只有该 UID 重新登录（lastLogin 晚于删除时刻）才以「空的新会话」重新出现，
       老消息仍由 epoch + h.msgs 挡住。 */
    if (ht && Number(x.lastLogin || 0) <= ht) return;
    set.set(k, Number(x.lastLogin || x.createdAt || 0));
  });
  /* 测试助手：只要没被删掉就始终在列表最前面，方便装机前试功能 */
  if (!echoHiddenFor(u)) {
    try {
      ensureEcho();
      set.set(ECHO_UID, Date.now() + 1e13);
    } catch (e) { }
  }
  /* 聊天界面只显示「对方」：
     - 自己正在用的 ID 不出现在列表里
     - 当前真正在线的真人 ID 排最前，标在线
     - 历史用过但已离线的 ID 排后面，标离线 */
  let myPid = null;
  try {
    /* contactsOf 可能收到 uid 字符串（不是 user 对象），必须换回对象再取 pid，
       否则 personOf 会给字符串写属性并往 person.uids 里塞进 undefined */
    const meU = typeof u === 'string' ? db.users[u] : u;
    myPid = meU ? personOf(meU).pid : null;
  } catch (e) { }
  const list = [...set.entries()]
    .filter(([k]) => db.users[k] && k !== u && (!myPid || db.users[k].pid !== myPid) && (!db.users[k].bot || k === ECHO_UID))
    .map(([k, ts]) => ({ u: db.users[k], ts, online: online.has(k), room: roomOf(k) }))
    .sort((a, b) => (b.online - a.online) || (b.ts - a.ts))
    /* v79：上限从 80 提到 2000 —— 用户明确要求「所有登录过的用户彼此都能看到会话框」。
       真机用户量远小于此；真超过 2000 时按最近登录截断，避免 WebView 一次画太多 DOM。 */
    .slice(0, 2000)
    .map(x => ({ ...pub(x.u), ts: x.ts, online: x.online, self: false, room: x.room,
      test: x.u.uid === ECHO_UID }));
  return list;
}
/* 好友空间：按真人身份（pid）建立一对一私密会话 */
function ridOf(a, b) { return 'sk_' + [a, b].sort().join('_'); }
function getSecretByRid(rid) { return db.secretRooms.find(x => x.rid === rid); }
/* v113 S4：位置查看的唯一权限口径。
   原来 loc:* 四个 handler 只判「getSecretByRid 存在」，而 mySecretRooms
   还会过滤 closedFor / 本机隐藏 / 好友空间好友 —— 于是 A 删了会话或解除好友后，
   B 在列表里已经看不到 A，却仍能用 loc:get 查到 A 的位置。
   这里把会话可见性口径抽成一处，四个 handler 统一调用。 */
function canViewLoc(me, other) {
  const rid = ridOf(me, other);
  const r = getSecretByRid(rid);
  if (!r) return null;
  const ms = r.pidMembers || r.members || [];
  if (ms.indexOf(me) < 0 || ms.indexOf(other) < 0) return null;
  /* 任一方解除好友 / 关闭过会话 → 双方都不再可查位置 */
  if (r.closedFor && Object.keys(r.closedFor).length) return null;
  /* 任一方删除/隐藏了这个会话 → 双方都不再可查位置。
     secret:hide 只写各自的 sHiddenFor(pid).rooms，不写 r.closedFor，
     所以这里必须把两边都查一遍，否则 A 删了会话 B 还能查到 A 的位置。 */
  if (sHiddenFor(me).rooms[String(rid)] || sHiddenFor(other).rooms[String(rid)]) return null;
  /* 与 mySecretRooms 一致：必须是我好友空间好友，或我显式发起的会话 */
  if (other !== ECHO_PID && !r.explicitOpen && sFriendPids(me).indexOf(other) < 0) return null;
  return r;
}
function touchSecret(a, b) {
  const rid = ridOf(a, b);
  let r = getSecretByRid(rid);
  if (!r) { r = { rid, members: [a, b], ts: Date.now(), msgs: [] }; db.secretRooms.push(r); store.save(); }
  return r;
}
/* 私密空间单向隐藏：按「真人 pid」记录 */
function sHideOf(pid) {
  if (!db.secretHidden) db.secretHidden = {};
  if (!db.secretHidden[pid]) db.secretHidden[pid] = { msgs: {}, rooms: {} };
  if (!db.secretHidden[pid].msgs) db.secretHidden[pid].msgs = {};
  if (!db.secretHidden[pid].rooms) db.secretHidden[pid].rooms = {};
  /* v80：按会话记「新会话起点」，删除/清空/重新发起后老消息（含主聊天合并进来的
     legacy 旧记录）一律不再显示。 */
  if (!db.secretHidden[pid].epochs) db.secretHidden[pid].epochs = {};
  /* v121 第八轮：老库自愈。历史版本没有总量上限，升级前可能已经攒了几万个
     假 id；只在写入时裁不够，这里读的时候也裁一次，存量脏库一被访问就收敛。 */
  const _keys = Object.keys(db.secretHidden[pid].msgs);
  if (_keys.length > 20000) {
    const keep = {};
    _keys.slice(-16000).forEach(k => { keep[k] = 1; });
    db.secretHidden[pid].msgs = keep;
  }
  return db.secretHidden[pid];
}
function sEpochOf(pid) { return sHideOf(pid).epochs; }
function sEpochTs(pid, rid) { return (sHiddenFor(pid).epochs || {})[String(rid)] || 0; }
/* v80：从好友列表（重新）发起会话。删过才 bump epoch，首次创建保留历史。 */
function reopenSecret(me, pid) {
  const r = touchSecret(me, pid);
  r.explicitOpen = true;
  const sh = sHideOf(me), rid = String(r.rid);
  if (sh.rooms[rid] || (r.closedFor && r.closedFor[me])) {
    delete sh.rooms[rid];
    if (r.closedFor) delete r.closedFor[me];
    (r.msgs || []).forEach(function (x) { sh.msgs[String(x.id)] = 1; });
    sEpochOf(me)[rid] = Date.now();
  }
  store.save();
  return r;
}
function sHiddenFor(pid) {
  const h = (db.secretHidden && db.secretHidden[pid]) || {};
  return { msgs: h.msgs || {}, rooms: h.rooms || {}, epochs: h.epochs || {} };
}
function sMsgHidden(pid, id) { return !!sHiddenFor(pid).msgs[String(id)]; }
function sHideMsgs(pid, ids) {
  const h = sHideOf(pid); ids.forEach(i => { h.msgs[String(i)] = 1; });
  /* v121 第八轮深查：第五轮给单次加了 1000 条上限，但可以每次发 999 条、
     反复发 → 整表无限增长（真测 60 轮 +54000 键 / +0.81MB）。
     这里再给总量封顶，超过后只保留最近写入的一部分。 */
  const keys = Object.keys(h.msgs), MAXH = 20000;
  if (keys.length > MAXH) {
    const keep = {};
    keys.slice(-Math.floor(MAXH * 0.8)).forEach(k => { keep[k] = 1; });
    h.msgs = keep;
  }
  store.save();
}
function sHideRooms(pid, rids) {
  const h = sHideOf(pid);
  const now = Date.now();
  rids.forEach(rid => {
    const r = getSecretByRid(rid);
    if (r) (r.msgs || []).forEach(x => { h.msgs[String(x.id)] = 1; });
    h.rooms[String(rid)] = now;
    h.epochs[String(rid)] = now;
  });
  store.save();
}

function mySecretRooms(u) {
  const me = personOf(u).pid;
  const sh = sHiddenFor(me);
  /* 测试助手：只要没被删掉，好友空间里始终保留一个会话，方便装机前试功能 */
  try {
    ensureEcho();
    if (!echoRoomHiddenFor(me) && !sh.rooms[String(ridOf(me, ECHO_PID))]) touchSecret(me, ECHO_PID);
  } catch (e) { }
  /* 隐私空间好友：即便会话被删了也保留入口，随时能重新发起聊天 */
  try {
    (db.sfriends && db.sfriends[me] ? db.sfriends[me] : []).forEach(f => {
      if (f && f.pid && db.persons[f.pid]) touchSecret(me, f.pid);
    });
  } catch (e) { }
  return db.secretRooms.filter(r => {
    if ((r.pidMembers || r.members).indexOf(me) < 0) return false;
    /* v78：好友空间只显示「本机已添加的好友」的会话。
       反向镜像 touchSecret 会把没加好友的一方也写进 members，以前他这边
       会凭空冒出一个会话；解除好友后旧会话也还赖着不走。 */
    if (r.closedFor && r.closedFor[me]) return false;
    const _ms = r.pidMembers || r.members;
    const _otherPid = _ms.filter(x => x !== me)[0];
    if (_otherPid !== ECHO_PID && !r.explicitOpen &&
        sFriendPids(me).indexOf(_otherPid) < 0) return false;
    if (sh.rooms[String(r.rid)]) {
      /* v80：只有「删除之后到达的新消息」才让会话重新出现；
         epoch 之前的旧消息不算，避免删了会话又被老记录顶回来。 */
      const ep = sEpochTs(me, r.rid);
      const fresh = (r.msgs || []).some(x => !sMsgHidden(me, x.id) && (x.ts || 0) > ep);
      if (!fresh) return false;
      delete sh.rooms[String(r.rid)];
    }
    return true;
  })
    .map(r => {
      const ms = r.pidMembers || r.members;
      const otherPid = ms.filter(x => x !== me)[0];
      const op = db.persons[otherPid];
      const ep = sEpochTs(me, r.rid);
      const vis = (r.msgs || []).filter(x => !sMsgHidden(me, x.id) && (!ep || (x.ts || 0) > ep));
      return {
        rid: r.rid, otherPid, ts: r.ts, test: otherPid === ECHO_PID,
        other: personDisplay(otherPid),
        last: vis.slice(-1)[0] || null,
        unread: vis.filter(m => m.fromPid !== me && !m.read).length
      };
    })
    .sort((a, b) => b.ts - a.ts)
    /* v63：老数据里可能有按 uid 建的历史 rid，换身份后会残留多条指向
       同一个 otherPid 的会话。按真人去重，只留最新一条（不删数据）。 */
    .filter((function () {
      const seen = new Set();
      return r => {
        const k = String(r.otherPid || r.rid);
        if (seen.has(k)) return false;
        seen.add(k); return true;
      };
    })());
}
function getSecret(rid, u) {
  const r = getSecretByRid(rid);
  if (!r) return null;
  const me = personOf(u).pid;
  if (!r.pidMembers) r.pidMembers = r.members.slice();
  return r.pidMembers.indexOf(me) >= 0 ? r : null;
}
/* 所有真人列表（按 pid 去重），用于在好友空间里挑一个人新建会话 */
function personList(exceptPid) {
  const seen = new Set();
  const out = [];
  Object.values(db.users).forEach(x => {
    if (x.bot) return;
    const p = personOf(x);
    if (p.pid === exceptPid || seen.has(p.pid)) return;
    seen.add(p.pid);
    out.push({ ...personDisplay(p.pid), online: uidsOfPid(p.pid).some(k => online.has(k)) });
  });
  return out.sort((a, b) => (b.online - a.online) || a.nick.localeCompare(b.nick));
}
function uidsOfPid(pid) {
  const p = db.persons[pid];
  return p ? p.uids.slice() : [];
}
function findRoom(u) { for (const r of rooms.values()) if (seatOf(r, u) >= 0) return r; return null; }

/* 在线状态变化后，把最新联系人列表推给所有在线玩家，保证各处「在线/离线」一致 */
function broadcastContacts() {
  online.forEach((w, uid) => {
    const x = db.users[uid];
    if (!x) return;
    try { send(w, { t: 'contacts', list: contactsWithPid(uid) }); } catch (e) { }
  });
}
/* v80：好友切换 UID / 昵称、上下线、增删好友时，把两套好友名单主动推给所有在线设备。
   以前只在打开好友弹窗时拉一次，reroll 后别人的好友列表一直显示旧 UID/旧昵称，
   「从好友列表发起会话」就会落到历史 UID 会话里。 */
function broadcastFriendLists() {
  online.forEach((w, k) => {
    const x = db.users[k];
    if (!x) return;
    try {
      const me = personOf(x).pid;
      send(w, { t: 'friend:list', via: 'main', list: friendList(me, 'main') });
      send(w, { t: 'friend:list', via: 'secret', list: friendList(me, 'secret') });
    } catch (e) { }
  });
}
/* v80：把好友空间会话列表（含未读角标）推给某个真人名下的所有在线设备。
   收到消息/标记已读后立刻调用，未读数不用等手动刷新。 */
/* v90：给一个真人名下所有在线 UID 推同一条事件（多端一致） */
function sendToPidAll(pid, obj) {
  if (!pid) return;
  try {
    uidsOfPid(pid).forEach(k => { const w = online.get(k); if (w) send(w, obj); });
  } catch (e) { }
}
/* v90：清理一条好友空间待接听来电（接听 / 超时 / 主叫挂断 / 忙）。 */
/* v96：聊天界面的语音/视频邀请没接到（20 秒超时，或主叫提前取消）时，
   落一条【持久】未接消息并推给接收方。走既有 chat 消息通道，
   于是通知栏（Display 按隐私开关决定真实/广告）、桌面角标、聊天 tab 红点、
   会话气泡与未读数四处一次性全齐；底层存真实内容，隐私开关可随时来回切换。 */
function pushChatMissed(rec) {
  if (!rec) return null;
  try {
    const word = rec.mode === 'video' ? '视频' : '语音';
    const who = rec.nick || '对方';
    const msg = {
      id: mid(), kind: 'call', callMissed: true, callMode: rec.mode || 'audio',
      callFrom: rec.fromUid, callFromNick: who, callId: rec.callId || '',
      text: who + '向你发起' + word + '通话邀请未接听，请回拨',
      from: rec.fromUid, fromPid: rec.fromPid, to: rec.toUid, toPid: rec.toPid,
      sentTo: rec.rawTo || null,
      ts: Date.now(), read: false, nick: who
    };
    saveMsg(msg);
    let w = online.get(rec.toUid);
    if (!w && rec.toPid) { try { w = online.get(currentUidOfPid(rec.toPid)); } catch (e) { } }
    if (w) send(w, { t: 'chat', msg: msg });
    return msg;
  } catch (e) { return null; }
}
function closeSecretCall(callId, accepted, expiredMsg) {
  const rec = pendingSecretCalls.get(String(callId));
  if (!rec) return null;
  clearTimeout(rec.timer);
  pendingSecretCalls.delete(String(callId));
  try {
    const rr = getSecretByRid(rec.rid);
    if (rr) {
      const mm = (rr.msgs || []).find(x => String(x.id) === String(rec.msgId));
      if (mm) {
        mm.callExpired = true;
        mm.callAccepted = !!accepted;
        /* v97：接收方主动拒绝的状态要落库，否则重开会话 / 换设备后
           卡片会显示成「已超时，可主动回拨」而不是「已拒绝」。 */
        if (expiredMsg === 'reject') mm.callRejected = true;
        /* v96：超时 / 主叫取消 = 没接到 → 这条消息算【未接信息】。
           换成未接文案、重新计未读，再按原 id 补推一次 secret:msg：
           通知栏营销广告、角标、「我的」红点、会话未读四处都会被刷新。
           接收方主动拒绝（reason='reject'）只置灰，不算未接。 */
        const missed = !accepted && expiredMsg !== 'reject';
        if (missed) {
          const word = rec.mode === 'video' ? '视频' : '语音';
          const who = (rec.fromNick || mm.fromName || '对方');
          mm.callMissed = true;
          mm.text = who + '向你发起' + word + '通话邀请未接听，请回拨';
          mm.read = false;
          mm.ts = Date.now();
          rr.ts = Date.now();
        }
        store.save();
        if (missed) {
          sendToPidAll(rec.toPid, { t: 'secret:msg', rid: rec.rid, msg: mm,
            callAd: true, replace: true });
          pushSecretRoomsToPid(rec.toPid);
        }
      }
    }
  } catch (e) { }
  sendToPidAll(rec.toPid, { t: 'call:secret-expired', callId: String(callId),
    accepted: !!accepted, msgId: rec.msgId, rid: rec.rid,
    missed: !accepted && expiredMsg !== 'reject' });
  return rec;
}
function pushSecretRoomsToPid(pid) {
  if (!pid || pid === ECHO_PID) return;
  uidsOfPid(pid).forEach(function (k) {
    const w = online.get(k), uu = db.users[k];
    if (!w || !uu) return;
    try {
      const rs = mySecretRooms(uu);
      send(w, { t: 'secret:rooms', rooms: rs, list: rs.map(function (x) { return x.rid; }) });
    } catch (e) { }
  });
}
/* v80：统一已读回执。
   1) 推 chat:read 给「发送方真人」名下所有在线 UID（发送方换过身份也能收到）
   2) 同步把镜像进好友空间的同一条消息标记已读，并推 secret:read
   3) 给本机重推 contacts / secret:rooms，让未读角标立刻清零 */
function ackRead(ids, viewerUid) {
  const set = new Set(ids.map(String));
  const senders = new Set();
  /* v85：只认「发给本人（含本人历史 UID / 同 pid 分身）」的消息。
     旧版拿到任意消息 id 就标已读并推回执，第三人能伪造别人的已读状态。 */
  let viewerPid = null;
  const ackUser = db.users[viewerUid];
  if (ackUser) { try { viewerPid = personOf(ackUser).pid; } catch (e) { } }
  let myUids = [String(viewerUid)];
  try { if (viewerPid) myUids = uidsOfPid(viewerPid); } catch (e) { }
  const mine = new Set(myUids.map(String));
  db.messages.forEach(function (m) {
    if (!set.has(String(m.id)) || String(m.from) === String(viewerUid)) return;
    const isMine = mine.has(String(m.to)) || (m.origTo && mine.has(String(m.origTo))) || (m.toPid && m.toPid === viewerPid);
    if (!isMine) return;
    m.read = true; m.readAt = Date.now(); senders.add(String(m.from));
  });
  db.secretRooms.forEach(function (r) {
    const members = r.pidMembers || r.members || [];
    if (viewerPid && members.indexOf(viewerPid) < 0) return;
    let changed = false;
    (r.msgs || []).forEach(function (x) {
      if (set.has(String(x.id))) { x.read = true; x.readAt = Date.now(); changed = true; }
    });
    if (!changed) return;
    const ms = r.pidMembers || r.members || [];
    ms.forEach(function (pid) {
      uidsOfPid(pid).forEach(function (k) {
        const w2 = online.get(k); if (w2) send(w2, { t: 'secret:read', rid: r.rid, ids: ids });
      });
    });
  });
  senders.forEach(function (fromUid) {
    const su = db.users[fromUid]; if (!su) return;
    let pid = su.pid;
    try { pid = personOf(su).pid; } catch (e) { }
    uidsOfPid(pid).forEach(function (k) {
      const w2 = online.get(k); if (w2) send(w2, { t: 'chat:read', with: viewerUid, ids: ids });
    });
  });
  const wv = online.get(viewerUid), vu = db.users[viewerUid];
  if (wv && vu) {
    try { send(wv, { t: 'contacts', list: contactsWithPid(viewerUid) }); } catch (e) { }
    try {
      const rs = mySecretRooms(vu);
      send(wv, { t: 'secret:rooms', rooms: rs, list: rs.map(function (x) { return x.rid; }) });
    } catch (e) { }
  }
  store.save();
}

/* v93：上线/离线脉冲。按【接收方会话归属】落一条会话内消息，
   底层存真实文案，前端 Display 决定气泡 / 列表预览 / 通知栏显示真实还是广告。
   主聊天（无隐私）→ 真实；主聊天开隐私 → 全广告；好友空间 → 会话内真实、通知栏广告。 */
/* v101：上下线提醒统一落进「📢 系统通知」会话。
   · 不再按好友路由分别塞进每个人 / 好友空间的会话（截图里一串已上线/已离线）
   · 同一好友连续相同状态、或 60 秒内的重复事件合并，不刷屏
   · 删除按 pid 记录，换 UID 也不会「删了过一会儿又回来」
   通知栏 / 铃震 / 角标仍由前端 Net.on('chat') + Display 三态统一处理：
   无隐私→真实、开隐私→广告。 */
function pushPresence(u, isOnline) {
  const on = isOnline !== false;
  const ids = new Set();
  const mePid = personOf(u).pid;
  const nick = dispNick(u);
  const addPid = pid => uidsOfPid(pid).forEach(k => { if (k) ids.add(k); });
  db.messages.forEach(m => {
    const o = m.from === u.uid ? m.to : (m.to === u.uid ? m.from : null);
    if (o && db.users[o]) ids.add(o);
  });
  db.secretRooms.forEach(r => {
    const ms = r.pidMembers || r.members || [];
    if (ms.indexOf(mePid) < 0) return;
    ms.forEach(k => { if (k !== mePid) addPid(k); });
  });
  try { friendList(mePid, 'main').forEach(f => { if (f.uid) ids.add(String(f.uid)); }); } catch (e) { }
  /* 通知栏/铃震/角标仍只按「相关人」推（原有三态口径，不刷屏） */
  ids.forEach(id => {
    if (id === u.uid) return;
    try { sendTo(id, { t: 'presence', ts: Date.now(), pid: mePid, nick: nick, online: on }); } catch (e) { }
  });
  /* v121 第十五轮：系统通知会话要显示【所有用户】的上线下线，
     不再只写给「有消息往来 / 好友 / 私密会话」的相关人。
     一条全局事件全服共享，chatBetween(SYS_UID) 会把它们映射成系统会话消息。
     v121 第十六轮（用户定夺）：全服上下线也要弹通知栏 / 铃震 / 角标，
     弹真实还是营销广告由前端按【隐私开关 + 会话是否已拉入好友空间】判定，
     这里只负责把事件推给「除本人外的所有在线连接」（本人多端也一并排除，
     否则自己上线会给自己弹一条）。presence 帧仍只给相关人，负责在线状态点，
     不重复弹通知，避免双响。 */
  if (!u.bot) {
    if (!db.sysEvents) db.sysEvents = [];
    if (!db.sysPresenceGlobal) db.sysPresenceGlobal = {};
    const gkey = String(mePid);
    const glast = db.sysPresenceGlobal[gkey];
    if (!(glast && glast.online === on && Date.now() - (glast.ts || 0) < 60000)) {
      const ev = { id: mid(), ts: Date.now(), pid: mePid, nick: nick, online: on };
      db.sysEvents.push(ev);
      if (db.sysEvents.length > 500) db.sysEvents = db.sysEvents.slice(-400);
      db.sysPresenceGlobal[gkey] = { online: on, ts: ev.ts };
      online.forEach((w, uid) => {
        const vu = db.users[uid];
        if (vu) { try { if (personOf(vu).pid === mePid) return; } catch (e) { } }
        try { send(w, { t: 'sys:event', ev: ev }); } catch (e) { }
      });
      try { store.save(); } catch (e) { }
    }
  }
}

/* ---------------- 处理 ---------------- */
function handle(ws, st, m) {
  const u = st.u;
  if (st.u && /^(secret:|loc:|fav:)/.test(String(m.t || ''))) secretActive.set(st.u.uid, Date.now());
  switch (m.t) {
    case 'auth': {
      const user = userByToken(m.token);
      if (!user) return send(ws, { t: 'err', msg: '登录失效' });
      /* v121 第八轮深查（真测串号）：同一条连接重复 auth 成另一个身份时，
         原来只 online.set(新uid, ws)，旧 uid 的映射仍指向这条连接 →
         ① 发给旧身份的私聊会错投到新身份的界面；
         ② 旧身份本人下次登录时 old.close() 会误关这条连接。
         /api/reroll 早就做了 online.delete(old.uid)，WS auth 漏了。 */
      const prev = st.u;
      if (prev && prev.uid !== user.uid) {
        if (online.get(prev.uid) === ws) online.delete(prev.uid);
        try { lastSeen.set(prev.uid, Date.now()); } catch (e) { }
      }
      st.u = user;
      const old = online.get(user.uid);
      if (old && old !== ws) { try { old.close(); } catch (e) { } }
      online.set(user.uid, ws);
      logLogin(user);
      send(ws, { t: 'authed', me: pub(user) });
      /* 离线期间的未读：回来补一条汇总，后台那段时间的新消息不会静悄悄漏掉 */
      const since = lastSeen.get(user.uid) || 0;
      lastSeen.delete(user.uid);
      let unread = 0;
      try {
        const myPid = personOf(user).pid;
        for (const x of db.messages) {
          if (x.to !== user.uid || x.from === user.uid || x.read !== false || x.ts <= since) continue;
          /* v78：已迁到好友空间的人，聊天界面的离线未读不该再算（否则红点/通知虚高） */
          const fp = x.fromPid || (db.users[x.from] ? db.users[x.from].pid : null);
          if (fp && routeHas(myPid, fp)) continue;
          unread++;
        }
      } catch (e) { }
      if (unread > 0) send(ws, { t: 'offline:digest', n: unread, since: since });
      /* 一登录就把当前难度推给客户端，界面不会再显示本地初值 3 */
      send(ws, { t: 'bot:level', level: db.botLevel || 3 });
      broadcastLobby();
      send(ws, { t: 'contacts', list: contactsWithPid(user.uid) });
      /* v79：重连 / 换身份后立刻把好友空间路由表推给本机。
         以前只靠前端 1.2s 定时 + 30s 轮询，弱网或刚换完身份时
         已迁走的好友会短暂闪回聊天列表、未读虚高。 */
      try { send(ws, { t: 'route:list', pids: sFriendPids(personOf(user).pid) }); } catch (e) { }
      /* v121 第十六轮：上线事件进系统通知会话，并给全服（除本人）弹通知栏 /
         铃震 / 角标。真实还是广告由前端按隐私开关 + 好友空间归属判定，
         不再写死「只以营销广告形式出现」。 */
      pushPresence(user);
      broadcastContacts();
      broadcastFriendLists();
      /* v82：重连 / 换身份重登时自动回到保留的房间与牌局 */
      try { resumeRoom(user, ws); } catch (e) { }
      break;
    }
    case 'lobby': broadcastLobby(); break;
    case 'room:resume': {
      /* 前端每次进对战界面发一次；没有保留房间就静默回 room:gone，不弹提示。
         v114 定夺 11：去重改成「已有进行中的 resume 才跳过」+ 窗口 400ms→120ms，
         且跳过时不再静默 break —— 回推一次当前房间/牌局状态，
         避免快速切页时第二次被丢掉、前端停在空白牌桌。
         v86 的「只推给发起恢复的这一条连接、不整桌广播」保持不变（防自激回环）；
         回推再加 1 秒冷却，万一真的出现回环也不会变成消息风暴。 */
      const nowR = Date.now();
      const dup = st._resumeInFlight || (st._lastResumeAt && nowR - st._lastResumeAt < 120);
      if (dup) {
        if (!st._resumeDupAt || nowR - st._resumeDupAt >= 1000) {
          st._resumeDupAt = nowR;
          if (!resumeRoom(u, ws)) send(ws, { t: 'room:gone' });
        }
        break;
      }
      st._lastResumeAt = nowR;
      st._resumeInFlight = true;
      try {
        if (!resumeRoom(u, ws)) send(ws, { t: 'room:gone' });
      } finally { st._resumeInFlight = false; }
      break;
    }
    /* v84：进/出对战界面、切后台时上报前台状态。
       切到大厅/聊天/我的界面或 App 进后台 → room:away（开始计时）；
       切回对战界面 → room:active（取消计时、自动回房）。 */
    case 'room:active': {
      let pid = null; try { pid = personOf(u).pid; } catch (e) { }
      if (!pid) break;
      rooms.forEach(room => {
        if (!room.seats.some(s => s && !s.bot && pidOfSeat(s) === pid)) return;
        if (room.leftPids && room.leftPids.has(pid) && !room.game) return;
        if (!room.presentPids) room.presentPids = new Set();
        room.presentPids.add(pid);
        refreshRoomExpiry(room);
      });
      break;
    }
    case 'room:away': {
      let pid = null; try { pid = personOf(u).pid; } catch (e) { }
      if (!pid) break;
      rooms.forEach(room => {
        if (!room.presentPids) return;
        room.presentPids.delete(pid);
        refreshRoomExpiry(room);
      });
      break;
    }

    /* ---- 对战 ---- */
    case 'match': {
      leaveRoom(u, false);
      const rule = m.rule || 'trio54';
      // 快速匹配：先看有没有真人在等，有就配对；没有就立刻邀请在线玩家补位并开局，不干等
      const qi = queue.findIndex(q => q.rule === rule && q.u.uid !== u.uid);
      let room;
      if (qi >= 0) {
        const other = queue.splice(qi, 1)[0];
        room = makeRoom(rule);
        room.seats[0] = other.u; room.seats[1] = u;
        /* v81：三人房匹配到 1 位真人后仍有空座，不补位 tryStart 永远不成立 */
        fillBots(room);
      } else {
        room = makeRoom(rule);
        room.seats[0] = u;
        fillBots(room);
      }
      pushRoom(room);
      tryStart(room);
      break;
    }
    case 'match:bot': {
      // 与人机对战：立刻开局，其余座位由机器人填充
      leaveRoom(u, false);
      const rule = m.rule || 'trio54';
      const room = makeRoom(rule);
      room.seats[0] = u;
      fillBots(room);
      pushRoom(room);
      tryStart(room);
      break;
    }
    case 'match:cancel': leaveRoom(u); send(ws, { t: 'match:canceled' }); break;

    case 'room:create': {
      // 已在同一规则的房间里则直接复用（配合「邀请在线好友」）
      let room = findRoom(u);
      if (room && room.game) room = null;
      if (room && m.rule && room.rule !== m.rule) { leaveRoom(u, false); room = null; }
      if (!room) {
        leaveRoom(u, false);
        room = makeRoom(m.rule || 'trio54');
        room.seats[0] = u;
      }
      clearBotTimers(room);
      // 创建房间时直接要求人机补位：立刻补满并开局
      if (m.withBot) { fillBots(room); pushRoom(room); tryStart(room); break; }
      pushRoom(room);
      send(ws, { t: 'room', ...roomView(room), you: 0, created: true });
      // 直接指定要邀请的好友：开房后立刻把邀请发过去（弹窗 + 会话卡片）
      if (m.invite && m.invite !== u.uid) {
        const tgt = db.users[m.invite];
        const w = tgt && online.get(m.invite);
        if (tgt && tgt.uid !== u.uid) {
          if (w) {
            send(w, { t: 'invite', by: pub(u), fromPid: personOf(u).pid, gid: room.gid, rule: room.rule });
            send(ws, { t: 'toast', msg: '已邀请对方，等待加入…' });
          } else {
            send(ws, { t: 'toast', msg: '对方当前离线，已在聊天里留了邀请卡片' });
          }
          sendInviteCard(u, m.invite, room);
        }
      }
      /* 给好友留出加入时间。
         邀请真人时不再自动补机器人开局 —— 用户正在选人，冷不丁被塞两个机器人
         直接开打。改成超时后只提示，由用户自己点「直接开局」决定。 */
      /* 建房后一律不自动开局：
         不管是「先邀请真人」还是「补机器人」，都必须由房主点「开始游戏」才发牌。
         以前无 invite 时会 scheduleAutoFill(9000) 自动补机器人开局，
         用户正在选人就被塞两个机器人直接开打了。 */
      clearBotTimers(room);
      const t = setTimeout(() => {
        if (!rooms.has(room.gid) || room.game) return;
        if (room.seats.every(x => x)) return; // 人满了等房主点开始
        send(ws, { t: 'room:wait', gid: room.gid,
                   msg: '好友还没来：可点「补机器人(N)」再点「开始游戏」' });
      }, 45000);
      room.botTimers.push(t);
      break;
    }
    /* 用户主动点「直接开局」：用机器人补满并立即开始 */
    case 'room:fillbots': {
      const room = rooms.get(String(m.gid));
      if (!room) return send(ws, { t: 'err', msg: '房间不存在' });
      if (room.game) return;
      clearBotTimers(room);
      fillBots(room);
      pushRoom(room);
      /* 只补位，不自动开局 —— 房主还要点「开始游戏」 */
      break;
    }
    /* 机器人难度：查询 / 设置（服务端持久化，对所有人同时生效） */
    case 'bot:level': {
      send(ws, { t: 'bot:level', level: db.botLevel });
      break;
    }
    case 'bot:setlevel': {
      const lv = Math.max(1, Math.min(5, Math.round(Number(m.level) || 3)));
      db.botLevel = lv;
      try { AI.setLevel(lv); } catch (e) { }
      store.save();
      online.forEach((w2) => { if (w2) send(w2, { t: 'bot:level', level: lv }); });
      send(ws, { t: 'toast', msg: '机器人难度已设为：' + (LEVEL_NAME[lv] || lv) });
      break;
    }
    case 'room:join': {
      const room = rooms.get(String(m.gid));
      if (!room) return send(ws, { t: 'err', msg: '房间不存在或已解散' });
      if (seatOf(room, u) >= 0) return pushRoom(room);
      let free = room.seats.findIndex(s => !s);
      if (free < 0 && !room.game) {
        // 座位被机器人占着且尚未开局 → 真人顶替一个机器人，实现「2真人+1机器人」
        for (let i = room.seats.length - 1; i >= 1; i--) {
          if (room.seats[i] && room.seats[i].bot) { free = i; break; }
        }
      }
      if (free < 0) return send(ws, { t: 'err', msg: '房间已满' });
      leaveRoom(u, false);
      room.seats[free] = u;
      pushRoom(room);
      /* 不自动开局：等房主点「开始游戏」 */
      break;
    }
    case 'room:joinbot': {
      // 任意混战：房主可逐个补机器人，凑满即开局（2真人+1机器人 / 1真人+2机器人 均可）
      const room = rooms.get(String(m.gid));
      if (!room) return send(ws, { t: 'err', msg: '房间不存在' });
      if (room.game) return send(ws, { t: 'err', msg: '对局已开始' });
      const inRoom = seatOf(room, u) >= 0;
      if (!inRoom) return send(ws, { t: 'err', msg: '你不在该房间' });
      const free = room.seats.findIndex(x => !x);
      if (free < 0) return send(ws, { t: 'err', msg: '座位已满' });
      room.seats[free] = makeBot();
      pushRoom(room);
      /* 不再「补满即开局」：房主可能还想继续邀请真人，
         直接开起来会把真人挡在门外。开局交给房主点「开始游戏」。
         只有明确要求自动开局（m.auto）时才沿用旧行为。 */
      if (m.auto && room.seats.every(x => x)) tryStart(room);
      break;
    }
    /* 房主手动开局：先邀请真人，人不满再补机器人，最后点「开始」才发牌。
       满员才能开，避免带着空座发牌。 */
    case 'room:start': {
      const room = rooms.get(String(m.gid));
      if (!room) return send(ws, { t: 'err', msg: '房间不存在' });
      if (room.game) return send(ws, { t: 'err', msg: '对局已开始' });
      if (seatOf(room, u) !== 0) return send(ws, { t: 'err', msg: '只有房主可以开始' });
      if (!room.seats.every(x => x)) return send(ws, { t: 'err', msg: '还有空位，请先补满或邀请好友' });
      tryStart(room);
      break;
    }
    case 'room:kickbot': {
      // 腾出机器人座位，留给真人好友
      const room = rooms.get(String(m.gid));
      if (!room) return;
      if (room.game) return send(ws, { t: 'err', msg: '对局已开始' });
      if (seatOf(room, u) < 0) return;
      for (let i = room.seats.length - 1; i >= 1; i--) {
        if (room.seats[i] && room.seats[i].bot) { room.seats[i] = null; break; }
      }
      pushRoom(room);
      break;
    }
    /* v83「离开房间」按钮：只有这一步会让人不再自动被拉回房间。
       等待阶段：让出座位 + 记 leftPids；房里还有别的真人就继续保留，
       最后一个真人离开才开始 10 分钟倒计时。
       对局中：保留座位（打牌中途换 UID / 断线重连按 pid 认回），只记标记。 */
    case 'room:leave': {
      let pid = null; try { pid = personOf(u).pid; } catch (e) { }
      let room = null;
      rooms.forEach(r => { if (seatOf(r, u) >= 0) room = r; });
      send(ws, { t: 'room:left', bye: true });
      if (!room) break;
      if (room.game) { if (pid) room.leftPids.add(pid); break; }
      const i = seatOf(room, u);
      room.seats[i] = null;
      if (pid) { room.leftPids.add(pid); room.activePids.delete(pid); if (room.presentPids) room.presentPids.delete(pid); }
      if (room.ownerPid === pid) {
        const next = room.seats.find(s => s && !s.bot);
        room.ownerPid = next ? pidOfSeat(next) : null;
      }
      syncActive(room); refreshRoomExpiry(room);
      pushRoom(room);
      room.seats.forEach(s => {
        if (s && !s.bot && s.uid !== u.uid) {
          const w = online.get(s.uid);
          if (w) send(w, { t: 'room:left', gid: room.gid, who: u.uid, temporary: true });
        }
      });
      break;
    }

    /* 邀请在线好友：没有房间时先按当前规则开好房，再发邀请 */
    /* 邀请 = 弹窗 + 聊天会话里一张可点击加入的卡片（落库，离线也能看到） */
    case 'room:invite': {
      const target = db.users[m.to];
      if (!target || target.uid === u.uid) return send(ws, { t: 'err', msg: '玩家不存在' });
      let room = findRoom(u);
      if (!room || room.game) {
        if (room && room.game) { leaveRoom(u, false); room = null; }
        if (!room) { room = makeRoom(m.rule || 'trio54'); room.seats[0] = u; }
      }
      pushRoom(room);
      send(ws, { t: 'room', ...roomView(room), you: 0, created: true });
      const w = online.get(m.to);
      if (w) send(w, { t: 'invite', by: pub(u), fromPid: personOf(u).pid, gid: room.gid, rule: room.rule });
      else send(ws, { t: 'toast', msg: '对方当前离线，已发送邀请' });
      sendInviteCard(u, m.to, room);
      /* v81：邀请真人期间不自动补机器人开局（会把好友挡在门外），只延时提示 */
      clearBotTimers(room);
      const t = setTimeout(() => {
        if (!rooms.has(room.gid) || room.game) return;
        if (room.seats.every(x => x)) return;
        const w = online.get(room.seats[0] && room.seats[0].uid);
        if (w) send(w, { t: 'room:wait', gid: room.gid,
                   msg: '好友还没来：可点「补机器人」再点「开始游戏」' });
      }, 45000);
      room.botTimers.push(t);
      break;
    }
    /* 批量邀请真人好友进当前房间：
       会先把机器人座位腾出来，避免真人被「座位已满」挡在外面。 */
    case 'room:invitemany': {
      const tos = (Array.isArray(m.tos) ? m.tos : []).filter(x => x && x !== u.uid);
      if (!tos.length) return send(ws, { t: 'err', msg: '没有选择好友' });
      const room = findRoom(u);
      if (!room) return send(ws, { t: 'err', msg: '你不在房间' });
      if (room.game) return send(ws, { t: 'err', msg: '对局已开始' });

      // 腾位：先踢机器人，给真人留出空座
      let freeNow = room.seats.filter(x => !x).length;
      let guard = 0;
      while (freeNow < tos.length && guard++ < 8) {
        let idx = -1;
        for (let i = room.seats.length - 1; i >= 1; i--) {
          if (room.seats[i] && room.seats[i].bot) { idx = i; break; }
        }
        if (idx < 0) break;
        room.seats[idx] = null;
        freeNow++;
      }
      pushRoom(room);

      let onlineCnt = 0;
      tos.forEach(to => {
        const target = db.users[to];
        if (!target) return;
        const w = online.get(to);
        if (w) { send(w, { t: 'invite', by: pub(u), fromPid: personOf(u).pid, gid: room.gid, rule: room.rule }); onlineCnt++; }
        sendInviteCard(u, to, room);          // 离线也能收到聊天卡片，上线后可点进房间
      });
      send(ws, { t: 'toast', msg: onlineCnt ? ('已邀请 ' + onlineCnt + ' 位在线玩家') : '对方离线，已发送邀请卡片' });
      // 若还有空位且没人来，稍后自动补机器人，避免一直等
      /* v81：邀请真人期间不自动补机器人开局（会把好友挡在门外），只延时提示 */
      clearBotTimers(room);
      const t = setTimeout(() => {
        if (!rooms.has(room.gid) || room.game) return;
        if (room.seats.every(x => x)) return;
        const w = online.get(room.seats[0] && room.seats[0].uid);
        if (w) send(w, { t: 'room:wait', gid: room.gid,
                   msg: '好友还没来：可点「补机器人」再点「开始游戏」' });
      }, 45000);
      room.botTimers.push(t);
      break;
    }

    /* 加入别人发来的邀请卡片：直接进房间 */
    case 'invite:join': {
      const room = rooms.get(String(m.gid || '').trim());
      if (!room) return send(ws, { t: 'err', msg: '房间已解散' });
      if (room.game) return send(ws, { t: 'err', msg: '这局已经开始啦' });
      if (seatOf(room, u) >= 0) { pushRoom(room); return; }
      let free = room.seats.findIndex(s => !s);
      if (free < 0) {
        for (let i = room.seats.length - 1; i >= 1; i--) {
          if (room.seats[i] && room.seats[i].bot) { free = i; break; }
        }
      }
      if (free < 0) return send(ws, { t: 'err', msg: '房间已满' });
      clearBotTimers(room);
      room.seats[free] = u;
      pushRoom(room);
      /* 不自动开局：等房主点「开始游戏」 */
      break;
    }

    /* 房间内聊天（文字 / 表情 / 快捷语 / 短语音），只在牌桌内显示，不落库 */
    /* 牌桌短语音的「正在说话」状态：让对方在声音响起前先看到提示 */
    case 'table:speaking': {
      const room = findRoom(u); if (!room) return;
      const seat = seatOf(room, u); if (seat < 0) return;
      room.seats.forEach((s, i) => {
        if (!s || s.bot || i === seat) return;
        const w = online.get(s.uid);
        if (w) send(w, { t: 'table:speaking', on: !!m.on, seat: seat });
      });
      break;
    }

    case 'room:chat': {
      const room = findRoom(u); if (!room) return;
      const msg = { id: mid(), from: u.uid, nick: u.cur.nick, avatar: u.cur.avatar, ts: Date.now(), ...m.msg };
      room.seats.forEach((s) => {
        if (!s || s.bot) return;
        const w = online.get(s.uid); if (w) send(w, { t: 'room:chat', gid: room.gid, msg });
      });
      break;
    }

    case 'game:bid': {
      const room = findRoom(u); if (!room || !room.game) return;
      const seat = seatOf(room, u);
      /* v45：严格递增由引擎裁决；客户端按钮也会禁用，但旧版/误点仍会被这里挡下。 */
      const r = applyBidAndLog(room.game, seat, m.act, room.gid);
      if (r.err) return send(ws, { t: 'err', msg: r.err });
      if (r.redeal) {
        room.game = DDZ.newGame(room.rule);
        room.game.bidTurn = room.game.firstBidder;
        send(ws, { t: 'toast', msg: '双方都不叫，重新发牌' });
        pushGame(room); scheduleBots(room); return;
      }
      pushGame(room);
      if (room.game.phase === 'play' || room.game.phase === 'bid') scheduleBots(room);
      else if (room.game.phase === 'double') { scheduleBots(room); armDoubleTimeout(room); }
      break;
    }

    /* 加倍：只有「没轮到叫分」的人能选，已叫过分的没有这个权力（引擎侧校验） */
    case 'game:double': {
      const room = findRoom(u); if (!room || !room.game) return;
      const seat = seatOf(room, u);
      /* v45：加倍权只给「没轮到叫分」的人；叫过分的玩家连按钮都不该发出来。 */
      const dg = room.game;
      if (dg.phase === 'double' && (dg.doubleExcluded || []).indexOf(seat) >= 0)
        return send(ws, { t: 'err', msg: (dg.doubleBidders || []).indexOf(seat) >= 0
          ? '已经叫过分的玩家不能再加倍' : '你已经轮到叫分，不能加倍' });
      const r = DDZ.applyDouble(room.game, seat, !!m.yes);
      if (r.err) return send(ws, { t: 'err', msg: r.err });
      noteAct(room.game, seat, m.yes ? 'double' : 'nodouble', 'double');
      pushGame(room);
      if (room.game.phase === 'double') { scheduleBots(room); armDoubleTimeout(room); }
      else scheduleBots(room);
      break;
    }
    case 'game:play': {
      const room = findRoom(u); if (!room || !room.game) return;
      const seat = seatOf(room, u);
      /* v114 定夺 8=A：本人（或前端本地 autoPlay）重新动手 → 撤销服务端托管标。
         这也是「互斥」的一半：前端一旦接手，服务端不再把自己当成代打者。 */
      if (room.game.autoSeats) room.game.autoSeats.delete(seat);
      const handBefore = room.game.hands[seat].slice();
      const r = DDZ.applyPlay(room.game, seat, m.ids || []);
      if (r.err) return send(ws, { t: 'err', msg: r.err });
      rememberPlay(room.game, handBefore, m.ids || []);
      const pg = room.game, played = (m.ids || []).length > 0;
      pg.evtSeq = (pg.evtSeq || 0) + 1;
      pg.actEvt = { by: seat, act: played ? 'play' : 'pass', seq: pg.evtSeq, gid: room.gid };
      pg.actLog = (pg.actLog || []).concat([{ by: seat, act: pg.actEvt.act, seq: pg.evtSeq }]).slice(-24);
      noteAct(pg, seat, played ? 'play' : 'pass', 'play');
      pushGame(room);
      if (room.game.phase === 'over') { saveGame(room); pushResult(room); return; }
      scheduleBots(room);
      break;
    }
    case 'game:resign': {
      const room = findRoom(u); if (!room || !room.game || room.game.phase !== 'play') return;
      const seat = seatOf(room, u), g = room.game;
      clearBotTimers(room);
      g.winner = (seat + 1) % g.seats;
      g.phase = 'over';
      g.result = { winner: g.winner, landlord: g.landlord, resign: true, winnerSide: g.winner === g.landlord ? 'landlord' : 'farmer', multiplier: g.multiplier, letCount: g.letCount, bombCount: g.bombCount };
      pushGame(room); saveGame(room); pushResult(room);
      break;
    }
    case 'game:rematch': {
      const room = findRoom(u); if (!room) return;
      /* v121 第五轮深查：原来不判阶段，打牌/叫分中途发一条 rematch 就能把
         room.game 清空重发（不结算、不记战绩），相当于毁掉一整局。 */
      if (room.game && room.game.phase !== 'over') return;
      room._settled = false;
      clearBotTimers(room);
      /* v89：真人点了「再来一局」→ 作废结算后的解散窗口 */
      room.overSince = 0; room.awaySince = 0; room.lingerUntil = 0;
      /* v113 S8：再来一局是一次全新对局，把「上一局点过离开 / 前台标记」清干净，
         否则新局一旦回到等待态，这些人会被 findRoomByPid 挡在门外。 */
      if (room.leftPids) room.leftPids.clear();
      if (room.presentPids) room.presentPids.clear();
      room.game = null;
      tryStart(room);
      if (!room.game) pushRoom(room);
      break;
    }

    /* ---- 私信 ---- */
    case 'chat:history': {
      const list = chatBetweenFor(u.uid, m.with, u.uid);
      /* v81：先在标记已读之前记下第一条未读，前端据此精确滚到未读处 */
      const firstUnreadId = (function () {
        for (const x of list) if (String(x.from) !== String(u.uid) && !x.read) return String(x.id);
        return null;
      })();
      /* v80：打开会话 = 看见即已读（图片/视频/文件只要在会话里出现就算看到，
         不要求点开大图）。回执按「发送方真人」推，换过 UID 也能收到。 */
      const ids = [];
      list.forEach(x => {
        if (String(x.from) !== String(u.uid) && !x.read) { x.read = true; x.readAt = Date.now(); ids.push(x.id); }
      });
      if (ids.length) { store.save(); ackRead(ids, u.uid); }
      send(ws, { t: 'chat:history', with: m.with, list, firstUnreadId });
      break;
    }
    /* v80：会话正开着时实时到达的消息也要「看见即已读」。 */
    case 'chat:readack': {
      const ids = (Array.isArray(m.ids) ? m.ids : []).map(String).filter(Boolean);
      if (!ids.length) break;
      /* v85：只允许把「发给本人」的消息标已读，防止伪造他人已读回执 */
      let vp = null; try { vp = personOf(u).pid; } catch (e) { }
      let mineArr = [String(u.uid)];
      try { if (vp) mineArr = uidsOfPid(vp); } catch (e) { }
      const mine = new Set(mineArr.map(String));
      const hit = [];
      db.messages.forEach(x => {
        if (ids.indexOf(String(x.id)) < 0 || String(x.from) === String(u.uid) || x.read) return;
        const isMine = mine.has(String(x.to)) || (x.origTo && mine.has(String(x.origTo))) || (x.toPid && x.toPid === vp);
        if (!isMine) return;
        x.read = true; x.readAt = Date.now(); hit.push(String(x.id));
      });
      if (hit.length) { store.save(); ackRead(hit, u.uid); }
      break;
    }
    case 'chat': {
      /* v121 第五轮深查：secret:send 早有 64KB 上限，主聊天漏了。
         300KB 单条会直接落进 db.json（还镜像进好友空间一份），
         叠加起来会把整库同步写盘拖死。 */
      try { if (JSON.stringify(m.msg || {}).length > 64 * 1024)
        return send(ws, { t: 'err', msg: '消息过大' }); } catch (e) { }
      /* v76：消息带上双方真人 pid，前端才能按「本机是否加好友」决定归属。
         不影响原来的 uid 级存储与推送 —— 3A 要求对方仍在聊天界面收到。 */
      const fromPid = personOf(u).pid;
      const rawTo = String(m.to || '');
      const toU = db.users[rawTo];
      const toPid = toU ? (toU.pid || null) : null;
      /* v79：对方换过身份时，rawTo 可能是历史 UID（已不在线）。
         只按 online.get(rawTo) 投就会石沉大海；这里按真人 pid 找到当前在线的 UID 再投，
         保证「两个人都换 UID」之后聊天 / 好友空间依然永远能直接收发。 */
      let deliverTo = rawTo;
      if (!online.has(rawTo) && toPid) {
        const cur = currentUidOfPid(toPid);
        if (cur && online.has(cur)) deliverTo = cur;
      }
      /* 身份字段放在展开之后：客户端消息里混入 from/to 也不能冒充发送者 */
      const redirected = deliverTo !== rawTo;
      const msg = Object.assign({}, m.msg || {}, {
        id: mid(), from: u.uid, fromPid, toPid, to: deliverTo,
        origTo: redirected ? rawTo : null,
        /* v89：发送方视角的会话 key。只用于「我发的消息显示在哪个框」，
           不参与已读越权校验（那仍用 origTo / toPid）。 */
        sentTo: redirected ? rawTo : null,
        ts: Date.now(), read: false
      });
      saveMsg(msg);
      /* 回显保留发送方原本填写的目标 UID，他打开的「历史 UID 会话」里能立刻看到，
         也不会因为 to 被改写而给自己计一条未读。 */
      send(ws, { t: 'chat', msg: Object.assign({}, msg, { to: rawTo, mine: true }) });
      const w = online.get(deliverTo); if (w) send(w, { t: 'chat', msg });
      /* v76 3A 反向镜像：接收方若把发送方加进了好友空间，他那边聊天界面已隐藏本会话，
         必须同步进他的好友空间会话，否则「加了好友的一方收不到对方从聊天发来的消息」。
         ridOf 对 pid 排序，所以 touchSecret(toPid, fromPid) 命中的就是同一会话。 */
      try {
        if (toPid && routeHas(toPid, fromPid)) {
          const rr = touchSecret(toPid, fromPid);
          if (rr && !(rr.msgs || []).some(x => String(x.id) === String(msg.id))) {
            const smsg = Object.assign({}, msg, {
              fromName: dispNick(u), fromAvatar: dispAvatar(u), mirrored: true
            });
            rr.msgs.push(smsg); rr.ts = Date.now(); store.save();
            uidsOfPid(toPid).forEach(k => {
              const w2 = online.get(k); if (w2) send(w2, { t: 'secret:msg', rid: rr.rid, msg: smsg });
            });
            /* v80：立刻刷新好友空间会话列表（含未读角标），
               不然要等用户手动点开好友空间才知道有消息 —— 这就是「勉强收到」。 */
            pushSecretRoomsToPid(toPid);
          }
        }
      } catch (e) { }
      /* 发给「测试助手」→ 原样回一条，方便装机前在浏览器里试功能 */
      if (m.to === ECHO_UID) echoReply(ws, u, msg, 'chat');
      break;
    }
    /* 单向删除：只把自己这边的这条消息隐藏，对方照旧能看到 */
    case 'chat:del': {
      /* v102：系统通知单条删除。sysHidden 按真人 pid 记录，换 UID 也不复活。 */
      hideMsgs(u.uid, [m.id]);
      send(ws, { t: 'chat:deleted', id: m.id, with: m.with, mine: true });
      send(ws, { t: 'contacts', list: contactsWithPid(u) });
      break;
    }
    /* 单向删除整个会话：只清空自己这侧 */
    case 'chat:reopen': {
      /* v101：系统通知是固定会话，不做「重新发起」，否则历史会被 epoch 挡掉 */
      if (String(m.with) === SYS_UID) break;
      /* v80：从好友名单重新发起 = 新会话：清「会话已删」标记并 bump epoch，
         老消息（含 inPair 扩进来、或镜像产生的）一律不显示。 */
      const withUid = String(m.with || '');
      if (!withUid || !db.users[withUid]) return;
      const h = hideOf(u.uid);
      if (h.threads && h.threads[withUid]) {
        delete h.threads[withUid];
        h.epochs[withUid] = Date.now();
      }
      store.save();
      send(ws, { t: 'contacts', list: contactsWithPid(u) });
      break;
    }
    case 'chat:delthread': {
      /* v102：系统通知会话只允许「清空通知」，不允许删掉固定会话框。 */
      hideThread(u.uid, m.with);
      if (m.with === ECHO_UID) { u.echoHidden = true; store.save(); }
      send(ws, { t: 'contacts', list: contactsWithPid(u) });
      break;
    }
    /* 批量删除单条 / 多条消息（会话内选中后一次删掉） */
    /* 单向批量删除消息 */
    case 'chat:delbatch': {
      const withUid = String(m.with || '');
      const ids = (Array.isArray(m.ids) ? m.ids : []).map(String).filter(Boolean);
      if (!ids.length || !withUid) return;
      /* v102：系统通知多条删除同样走 hideMsgs → sysHidden[pid]，完全开放。 */
      hideMsgs(u.uid, ids);
      send(ws, { t: 'chat:deletedbatch', ids, with: withUid, mine: true });
      send(ws, { t: 'contacts', list: contactsWithPid(u) });
      break;
    }
    /* 批量删除整个会话（可一次删多个联系人） */
    /* 单向批量删除会话 */
    case 'chat:delthreads': {
      const uids = (Array.isArray(m.uids) ? m.uids : []).map(String).filter(Boolean);
      if (!uids.length) return;
      uids.forEach(k => hideThread(u.uid, k));
      if (uids.indexOf(ECHO_UID) >= 0) { u.echoHidden = true; store.save(); }
      send(ws, { t: 'chat:threadsdeleted', uids, mine: true });
      /* v41：批量删除也要回推最新列表，否则前端还拿着旧 contacts 重绘 */
      send(ws, { t: 'contacts', list: contactsWithPid(u) });
      break;
    }
    case 'contacts': send(ws, { t: 'contacts', list: contactsWithPid(u) }); break;
    /* v41：管理员面板 —— 真实玩家登录 / 离线记录（口令与位置查看一致） */
    case 'owner:presence': {
      /* v121 第十五轮：6688 只是前端「查看好友位置」的界面开关，与上下线无关。
         所有用户的上线下线一律进聊天界面「📢 系统通知」会话（db.sysEvents），
         任何登录用户都能直接看到，不需要也不接受任何口令查询。
         保留这个分支只为给旧页面一个明确回执，避免它一直等回包。 */
      send(ws, { t: 'owner:presence', ok: true, scope: 'sysnotice', list: [] });
      break;
    }

    /* v78：前端「刷新会话列表」一直在发 secret:rooms，但 v77 服务端没有这个分支，
       请求永远没回音 → 好友空间偶尔空白、点刷新没反应。 */
    case 'secret:rooms': {
      const rs = mySecretRooms(u);
      send(ws, { t: 'secret:rooms', rooms: rs, list: rs.map(x => x.rid) });
      break;
    }
    /* ---------- 好友名单（主界面 / 隐私空间 各一套，互不互通） ---------- */
    case 'friend:list': {
      const me = personOf(u).pid;
      send(ws, { t: 'friend:list', via: m.via === 'secret' ? 'secret' : 'main', list: friendList(me, m.via) });
      break;
    }
    /* v76：返回本机「已加进好友空间的真人 pid」清单（1A 只按本机算）。 */
    case 'route:list': {
      send(ws, { t: 'route:list', pids: sFriendPids(personOf(u).pid) });
      break;
    }
    case 'friend:search': {
      const me = personOf(u).pid;
      send(ws, { t: 'friend:search', q: m.q || '', list: findPeople(me, m.q) });
      break;
    }
    case 'friend:add': {
      const me = personOf(u).pid;
      const via = m.via === 'secret' ? 'secret' : 'main';
      let target = m.pid;
      if (!target && m.q) {
        const found = findPeople(me, m.q);
        if (!found.length) return send(ws, { t: 'err', msg: '没找到这个玩家' });
        if (found.length > 1) return send(ws, { t: 'friend:search', q: m.q, list: found });
        target = found[0].pid;
      }
      if (!target) return send(ws, { t: 'err', msg: '请输入对方 UID 或昵称' });
      if (!db.persons[target]) return send(ws, { t: 'err', msg: '玩家不存在' });
      const r = addFriend(me, target, via);
      if (r.err) return send(ws, { t: 'err', msg: r.err });
      const card = friendCard(target);
      send(ws, { t: 'toast', msg: card ? ('已添加好友：' + card.nick) : '已添加好友' });
      send(ws, { t: 'friend:list', via: via, list: friendList(me, via) });
      if (via === 'main') send(ws, { t: 'contacts', list: contactsWithPid(u) });
      else {
        /* v80：加回已删过会话的好友 = 重新发起新会话，老消息不复活 */
        try { reopenSecret(me, target); } catch (e) { }
        const rs = mySecretRooms(u);
        send(ws, { t: 'secret:rooms', rooms: rs, list: rs.map(x => x.rid) });
      }
      pushRoute(u);            /* 好友变更后本机聊天界面立刻按新路由重画 */
      broadcastFriendLists();  /* v80：两台设备/两个界面的好友名单一起更新 */
      break;
    }
    /* 从好友卡片直接开一个私密会话（不存在就建） */
    case 'secret:open': {
      const me = personOf(u).pid;
      if (!db.persons[m.pid]) return send(ws, { t: 'err', msg: '玩家不存在' });
      /* v80：删过会话再发起 = 全新会话（老信息含 legacy 一律不显示） */
      reopenSecret(me, m.pid);
      const rs = mySecretRooms(u);
      send(ws, { t: 'secret:rooms', rooms: rs, list: rs.map(x => x.rid) });
      break;
    }
    case 'friend:del': {
      const me = personOf(u).pid;
      const via = m.via === 'secret' ? 'secret' : 'main';
      delFriend(me, m.pid, via);
      send(ws, { t: 'friend:list', via: via, list: friendList(me, via) });
      if (via === 'main') send(ws, { t: 'contacts', list: contactsWithPid(u) });
      else {
        try {
          /* v78：解除好友 = 退回聊天界面，好友空间里这个会话也不再显示 */
          const rr = getSecretByRid(ridOf(me, String(m.pid || '')));
          if (rr) { rr.closedFor = rr.closedFor || {}; rr.closedFor[me] = Date.now(); store.save(); }
          const rs = mySecretRooms(u);
          send(ws, { t: 'secret:rooms', rooms: rs, list: rs.map(x => x.rid) });
        } catch (e) { }
      }
      pushRoute(u);            /* 好友变更后本机聊天界面立刻按新路由重画 */
      broadcastFriendLists();  /* v80：两台设备/两个界面的好友名单一起更新 */
      break;
    }
    /* 重新生成测试会话（聊天 + 好友空间各一个），用于装机前试功能 */
    case 'test:reset': {
      ensureEcho();
      u.echoHidden = false;
      const p = personOf(u);
      p.echoSecretHidden = false;
      hideThread(u.uid, ECHO_UID);          // 先清空旧的
      const r = touchSecret(personOf(u).pid, ECHO_PID);
      (r.msgs || []).forEach(x => { sHideMsgs(personOf(u).pid, [x.id]); });
      /* 关键：把「整个会话被隐藏」的标记也清掉，否则刚恢复又被判成已隐藏 */
      try { delete sHideOf(personOf(u).pid).rooms[String(r.rid)]; } catch (e) { }
      // 只在自己这边清空，不动别人的
      store.save();
      send(ws, { t: 'contacts', list: contactsWithPid(u) });
      send(ws, { t: 'secret:ok', has: !!personOf(u).secretPin, rooms: mySecretRooms(u) });
      send(ws, { t: 'toast', msg: '测试会话已重新生成' });
      break;
    }
    /* 重置本机账号：清掉这个 ID 的全部数据，并解除设备绑定。
       前端同时会换一个新的设备号，下次进入就是全新账号。 */
    case 'account:reset': {
      const uid = u.uid, dev = u.device;
      try {
        db.messages = (db.messages || []).filter(x => x.from !== uid && x.to !== uid);
        db.secretRooms = (db.secretRooms || []).filter(r => (r.members || []).indexOf(uid) < 0 && (r.pidMembers || []).indexOf(uid) < 0);
        if (dev && db.persons) {
          Object.values(db.persons).forEach(p => {
            if ((p.devices || []).indexOf(dev) >= 0) p.devices = p.devices.filter(d => d !== dev);
            if ((p.uids || []).indexOf(uid) >= 0) p.uids = p.uids.filter(x => x !== uid);
          });
        }
        delete db.users[uid];
        /* v80：UID 永不复用 —— 账号删了也要把 UID 留在 usedUids 里 */
        if (!db.usedUids) db.usedUids = {};
        db.usedUids[uid] = 1;
        online.delete(uid);
        store.save();
      } catch (e) { }
      send(ws, { t: 'account:reset', ok: true });
      break;
    }
    case 'loc:state': { const p = personOf(u); send(ws, { t: 'loc:state', on: !!p.locOn, at: p.locAt || 0, last: p.loc || null, always: true }); break; }
    case 'user:find': {
      const q = String(m.q || '').trim();
      send(ws, { t: 'user:find', list: Object.values(db.users).filter(x => x.uid === q || (x.cur.nick || '').indexOf(q) >= 0).slice(0, 20).map(pub) });
      break;
    }

    /* ---- 私密空间 ---- */
    /* 私密空间暗号挂在「人」（person）上，而不是某个具体 ID 上：
       换昵称 / 换 ID / 重装后，只要还是同一台手机，暗号和私密内容都还在 */
    case 'secret:status': {
      const pin = personOf(u).secretPin;
      send(ws, { t: 'secret:status', has: !!pin, rooms: pin ? mySecretRooms(u) : [] }); break;
    }
    case 'secret:setpin': {
      const p = String(m.pin || '').replace(/\D/g, '').slice(0, 4);
      if (p.length !== 4) return send(ws, { t: 'err', msg: '暗号需为 4 位数字' });
      personOf(u).secretPin = p; store.save();
      send(ws, { t: 'secret:ok', has: true, rooms: mySecretRooms(u) });
      break;
    }
    case 'secret:unlock': {
      const pin = personOf(u).secretPin;
      if (!pin) return send(ws, { t: 'secret:ok', has: false, rooms: [] });
      if (pin !== String(m.pin || '').replace(/\D/g, '').slice(0, 4)) return send(ws, { t: 'secret:bad' });
      send(ws, { t: 'secret:ok', has: true, rooms: mySecretRooms(u) });
      break;
    }
    case 'secret:create': {
      const me = personOf(u).pid;
      let other = String(m.withPid || '').trim();
      // 兼容：也可以直接传对方当前用的 ID（with），内部换算成真人 pid
      if (!other && m.with) {
        const tu = db.users[String(m.with)];
        if (tu) other = personOf(tu).pid;
      }
      if (!other || !db.persons[other] || other === me) return send(ws, { t: 'err', msg: '请选择一位好友' });
      touchSecret(me, other);
      send(ws, { t: 'secret:ok', has: true, rooms: mySecretRooms(u) });
      break;
    }
    /* ---- 位置上报：对方知情并开启后，每次打开 App 上报一次 ---- */
    case 'loc:toggle': {
      const p = personOf(u);
      /* v121 再复查：界面上已无任何关闭上报的入口（默认常开），但协议层仍接受
         on:false —— 绕过界面发一条包就能把「给权限即上报」关掉，好友随即查不到。
         现在恒为开，on:false 一律按 on:true 处理，不再清坐标、不再推失效通知。 */
      p.locOn = true;
      if (!p.locAt) p.locAt = Date.now();
      store.save();
      send(ws, { t: 'loc:state', on: true, at: p.locAt || 0, always: true });
      break;
    }
    case 'loc:report': {
      const p = personOf(u);
      /* v40：toggle 与 report 乱序时不再硬丢坐标（这是「好友明明授权了却看不到」的主因） */
      if (!p.locOn) { p.locOn = true; p.locAt = Date.now(); }
      const la = Number(m.lat), ln = Number(m.lng);
      if (!isFinite(la) || !isFinite(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) return;
      /* v113 S2：(0,0) 是几内亚湾的脏点，定位未就绪时也会送出来；acc 给个上限。 */
      if (Math.abs(la) < 1e-6 && Math.abs(ln) < 1e-6) return;
      const acc = Math.min(100000, Math.max(0, Number(m.acc) || 0));
      /* v113 S2：节流兜底。v112 前端有「loc:state 回包再触发上报」的死循环，
         已装旧 APK 的客户端连到新服务端仍会每秒上千次上报；这里挡住高频重复，
         避免整库同步写盘把服务拖死。正常「每次打开 App 上报一次」不受影响。 */
      const now = Date.now();
      if (p.locReportAt && now - p.locReportAt < 1000) return;
      if (p.locReportAt && now - p.locReportAt < 5000 && p.loc &&
          Math.abs(p.loc.lat - la) < 1e-9 && Math.abs(p.loc.lng - ln) < 1e-9) return;
      p.locReportAt = now;
      p.loc = { lat: la, lng: ln, acc: acc, ts: now };
      /* 历次上报：每次上报都留一条，方便对方查看历史轨迹。
         saved=true 的不会被自动清理（用户手动保存过的）。 */
      if (!Array.isArray(p.locHist)) p.locHist = [];
      p.locHist.push({ id: mid(), lat: la, lng: ln, acc: acc, ts: now, saved: false });
      /* v113 S3：原算法 `slice(-MAXH).concat(keep.filter(x=>旧数组.indexOf(x)<0))`
         右侧求值时 p.locHist 还是旧数组，filter 永远为空 —— 结果是超过 200 条时
         较早的 saved 记录被静默丢弃（实测 10 条只剩 5 条），与「saved 永不清理」矛盾。
         改成：saved 全保留(上限 200) + 最近 200 条普通记录，按 id 去重，无重复 id。 */
      const MAXH = 200, MAXS = 200;
      if (p.locHist.length > MAXH) {
        const saved = p.locHist.filter(x => x.saved).slice(-MAXS);
        const normal = p.locHist.filter(x => !x.saved).slice(-MAXH);
        const seen = {};
        saved.forEach(x => { seen[x.id] = 1; });
        p.locHist = saved.concat(normal.filter(x => !seen[x.id]))
          .sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
      }
      store.save();
      send(ws, { t: 'loc:state', on: true, at: p.locAt || 0, last: p.loc });
      break;
    }
    case 'loc:get': {
      // 只给「与我有一对一私密会话」的真人查看
      const me = personOf(u).pid;
      const other = String(m.pid || '').trim();
      if (!other || !db.persons[other]) return send(ws, { t: 'loc:res', ok: false, err: '无此好友' });
      const r = canViewLoc(me, other);
      if (!r) return send(ws, { t: 'loc:res', ok: false, err: '需先建立私密会话' });
      const op = db.persons[other];
      /* 未上传时把「为什么」拆细，不再只甩一句对方未上传位置 */
      if (!op.locOn || !op.loc) {
        const perm = op.locPerm || {};
        const lastAt = op.locAt || 0;
        let reason;
        if (!op.locOn) reason = '对方暂时没有上报位置';
        else if (!lastAt) reason = '对方尚未成功上报过一次位置（可能刚打开 App 或定位不可用）';
        else reason = '对方最近一次上报已失效';
        const hints = [
          '对方手机没有授予「精确位置」权限，或只给了「大致位置」',
          '对方在系统设置里关闭了定位/GPS，或处于飞行模式',
          '对方打开 App 时被系统杀后台，上报没跑完（国产 ROM 需开自启动、关电池优化）',
          '对方开门后没连上服务器，或上报请求超时',
          perm.fine === false ? '对方设备记录到的定位错误：' + (perm.why || '未知') : '对方设备未记录定位失败',
          'v37 起对方若不授予精确位置权限，App 会停在授权引导页无法使用'
        ];
        return send(ws, { t: 'loc:res', ok: false, off: true, err: '对方未上传位置',
          reason: reason, hints: hints, lastAt: lastAt, perm: perm,
          onlineNow: !!(op.uids || []).some(k => online.has(k)) });
      }
      send(ws, { t: 'loc:res', ok: true, nick: op.nick,
        loc: { lat: op.loc.lat, lng: op.loc.lng, acc: op.loc.acc, ts: op.loc.ts },
        onAt: op.locAt || 0 });
      break;
    }
    /* 客户端把「定位失败/权限不足」上报，供查看方排查原因 */
    case 'loc:perm': {
      const p = personOf(u);
      /* v113 S6：why 会被对方 loc:get 的 hints 原样回显，限制长度防存储污染 */
      p.locPerm = { fine: !!m.fine, why: String(m.why || '').slice(0, 80), at: Date.now() };
      store.save();
      break;
    }
    /* ---- 位置记录：查看历次上报 / 保存到服务器 / 删除 ---- */
    case 'loc:hist': {
      const me = personOf(u).pid;
      const other = String(m.pid || '').trim();
      if (!other || !db.persons[other]) return send(ws, { t: 'loc:hist', ok: false, err: '无此好友' });
      const r = canViewLoc(me, other);
      if (!r) return send(ws, { t: 'loc:hist', ok: false, err: '需先建立私密会话' });
      const op = db.persons[other];
      /* v114 定夺 4=C：关闭上报后「历次记录仍可查（方便回看轨迹）」。
         不再用 locOn 挡住 loc:hist；当前点 cur 在关闭时已被 loc:toggle 清空为 null，
         所以这里只会返回历史列表，不会泄露新的实时位置。
         注意 loc:get（查看「最近一次打开 App 的位置」）仍保持关闭即拒，口径不变。 */
      const hist = (op.locHist || []).slice().sort(function (a, b) { return b.ts - a.ts; });
      send(ws, { t: 'loc:hist', ok: true, pid: other, nick: op.nick,
        cur: op.loc || null, list: hist.slice(0, 200).map(x => ({ id: x.id, lat: x.lat, lng: x.lng, acc: x.acc, ts: x.ts, saved: !!x.saved })) });
      break;
    }
    case 'loc:histsave': {
      const me = personOf(u).pid;
      const other = String(m.pid || '').trim();
      const id = String(m.id || '').trim();
      if (!other || !db.persons[other]) return send(ws, { t: 'loc:hist', ok: false, err: '无此好友' });
      const r = canViewLoc(me, other);
      if (!r) return send(ws, { t: 'loc:hist', ok: false, err: '需先建立私密会话' });
      const op = db.persons[other];
      const it = (op.locHist || []).find(x => x.id === id);
      if (!it) return send(ws, { t: 'loc:hist', ok: false, err: '记录不存在' });
      it.saved = true; store.save();
      const hist = (op.locHist || []).slice().sort(function (a, b) { return b.ts - a.ts; });
      send(ws, { t: 'loc:hist', ok: true, pid: other, nick: op.nick, cur: op.loc || null,
        list: hist.slice(0, 200).map(x => ({ id: x.id, lat: x.lat, lng: x.lng, acc: x.acc, ts: x.ts, saved: !!x.saved })),
        toast: '已保存到服务器' });
      break;
    }
    case 'loc:histdel': {
      const me = personOf(u).pid;
      const other = String(m.pid || '').trim();
      const id = String(m.id || '').trim();
      if (!other || !db.persons[other]) return send(ws, { t: 'loc:hist', ok: false, err: '无此好友' });
      const r = canViewLoc(me, other);
      if (!r) return send(ws, { t: 'loc:hist', ok: false, err: '需先建立私密会话' });
      const op = db.persons[other];
      op.locHist = (op.locHist || []).filter(x => x.id !== id);
      store.save();
      const hist = (op.locHist || []).slice().sort(function (a, b) { return b.ts - a.ts; });
      send(ws, { t: 'loc:hist', ok: true, pid: other, nick: op.nick, cur: op.loc || null,
        list: hist.slice(0, 200).map(x => ({ id: x.id, lat: x.lat, lng: x.lng, acc: x.acc, ts: x.ts, saved: !!x.saved })),
        toast: '已删除' });
      break;
    }
    /* ---- 收藏：只在好友空间可用，按分类 + 时间存到服务器 ---- */
    /* v121 再复查：修复前客户端可自带 id，老库里可能已存在重复 id。
       这里在每次读写前一次性自愈（倒序保留最新一条），避免「点一次删除连带
       清掉多条」「面板出现两条一模一样的收藏」。 */
    function dedupFavs(p) {
      if (!Array.isArray(p.favs)) return p.favs || [];
      const seen = {}, out = [];
      for (let i = p.favs.length - 1; i >= 0; i--) {
        const x = p.favs[i];
        if (!x || !x.id || seen[x.id]) continue;
        seen[x.id] = 1; out.push(x);
      }
      out.reverse();
      if (out.length !== p.favs.length) { p.favs = out; store.save(); }
      return p.favs;
    }
    case 'fav:add': {
      const p = personOf(u);
      if (!Array.isArray(p.favs)) p.favs = [];
      dedupFavs(p);
      /* v121 再复查：原来服务端字段在前、客户端 item 展开在后，客户端可自带
         id/kind/ts 覆盖服务端生成的身份字段 —— 与 secret:send 早已修过的同类问题
         正好相反。后果：重复 id（一次删除删掉多条）、分类被塞任意字符串、ts 被
         改成未来时间导致排序错乱。现在服务端字段一律放在展开之后。 */
      /* v113 给 secret:send 加了 64KB 上限，收藏漏了：单条可塞 300KB，3000 条
         上限叠起来能把 db.json 撑到 GB 级、每次 store.save() 整库同步写盘拖死服务。 */
      try {
        if (JSON.stringify(m.item || {}).length > 64 * 1024)
          return send(ws, { t: 'err', msg: '收藏内容过大' });
      } catch (e) { return send(ws, { t: 'err', msg: '收藏内容无效' }); }
      /* 分类白名单：前端标签栏用 innerHTML 拼 kind，任意字符串会变成 HTML 注入。 */
      const KINDS = ['text', 'image', 'video', 'file', 'voice', 'loc', 'sticker'];
      const raw = String(m.kind || 'text');
      const kind = KINDS.indexOf(raw) >= 0 ? raw : 'text';
      const item = { ...(m.item || {}), id: mid(), kind: kind, ts: Date.now() };
      p.favs.push(item);
      if (p.favs.length > 3000) p.favs = p.favs.slice(-3000);
      store.save();
      send(ws, { t: 'fav:ok', ok: true, added: item, count: p.favs.length });
      break;
    }
    case 'fav:list': {
      const p = personOf(u);
      dedupFavs(p);
      const list = (p.favs || []).slice().sort(function (a, b) { return b.ts - a.ts; });
      const kind = String(m.kind || '').trim();
      /* v121：回包同时带「全量」分类统计，切分类后标签栏才不会只剩当前一类 */
      const counts = {};
      list.forEach(function (x) { counts[x.kind] = (counts[x.kind] || 0) + 1; });
      send(ws, { t: 'fav:list', ok: true, count: list.length, counts: counts,
        list: kind ? list.filter(x => x.kind === kind) : list });
      break;
    }
    case 'fav:del': {
      const p = personOf(u);
      dedupFavs(p);
      const id = String(m.id || '').trim();
      /* v121：历史数据里可能已有重复 id（旧版可被客户端指定），只删第一条，
         避免点一次「删除」连带把别人的同名收藏一起清掉。 */
      let removed = false;
      p.favs = (p.favs || []).filter(function (x) {
        if (!removed && x.id === id) { removed = true; return false; }
        return true;
      });
      store.save();
      const list = (p.favs || []).slice().sort(function (a, b) { return b.ts - a.ts; });
      const counts = {};
      list.forEach(function (x) { counts[x.kind] = (counts[x.kind] || 0) + 1; });
      send(ws, { t: 'fav:list', ok: true, count: list.length, counts: counts,
        list: list, toast: '已取消收藏' });
      break;
    }
    case 'fav:clear': {
      const p = personOf(u);
      dedupFavs(p);
      const kind = String(m.kind || '').trim();
      if (kind) p.favs = (p.favs || []).filter(x => x.kind !== kind);
      else p.favs = [];
      store.save();
      const list = (p.favs || []).slice().sort(function (a, b) { return b.ts - a.ts; });
      const counts = {};
      list.forEach(function (x) { counts[x.kind] = (counts[x.kind] || 0) + 1; });
      send(ws, { t: 'fav:list', ok: true, count: list.length, counts: counts,
        list: list, toast: '已清空' });
      break;
    }
    case 'secret:persons': {
      send(ws, { t: 'secret:persons', me: pubPerson(personOf(u)),
        myUids: (personOf(u).uids || []).slice(), list: personList(personOf(u).pid) });
      break;
    }
    case 'secret:msgs': {
      const r = getSecret(m.rid, u); if (!r) return send(ws, { t: 'err', msg: '会话不存在' });
      const me = personOf(u).pid;
      const ms = r.pidMembers || r.members;
      const otherPid = ms.filter(x => x !== me)[0];
      const op = db.persons[otherPid];
      const ep = sEpochTs(me, r.rid);
      /* v80：看见即已读（含图片/视频/文件，不要求点开大图）。
         统一走 ackRead：同步标记聊天侧镜像消息，并按真人推回执，换 UID 也收得到。 */
      let firstUnreadId = null;
      (r.msgs || []).forEach(x => {
        if (!firstUnreadId && x.fromPid !== me && !x.read && !sMsgHidden(me, x.id) && (!ep || (x.ts || 0) > ep))
          firstUnreadId = String(x.id);
      });
      const readIds = [];
      (r.msgs || []).forEach(x => {
        if (x.fromPid !== me && !x.read && !sMsgHidden(me, x.id) && (!ep || (x.ts || 0) > ep)) {
          x.read = true; x.readAt = Date.now(); readIds.push(x.id);
        }
      });
      if (readIds.length) { store.save(); ackRead(readIds, u.uid); }
      let list = (r.msgs || []).filter(x => !sMsgHidden(me, x.id) && (!ep || (x.ts || 0) > ep));
      /* v76 2A：加好友之前的聊天旧记录一并进好友空间（只读合并，不迁移物理数据）。
         v80：删除会话/清空/重新发起后，epoch 之前的旧记录一律不合并进来。 */
      try {
        const myUids = (personOf(u).uids || []).map(String);
        const otherUids = (op && op.uids ? op.uids : []).map(String);
        const legacy = (db.messages || []).filter(x => {
          if (msgHidden(u.uid, x.id) || (ep && (x.ts || 0) <= ep)) return false;
          const f = String(x.from || ''), t = String(x.to || ''), o = String(x.origTo || '');
          const mine = function (v) { return myUids.indexOf(v) >= 0; };
          const theirs = function (v) { return otherUids.indexOf(v) >= 0; };
          return (mine(f) && (theirs(t) || theirs(o))) || (theirs(f) && (mine(t) || mine(o) || String(x.origTo || '') === String(u.uid)));
        }).map(x => Object.assign({}, x, {
          _legacy: true,
          fromPid: myUids.indexOf(String(x.from)) >= 0 ? me : otherPid,
          fromName: myUids.indexOf(String(x.from)) >= 0 ? dispNick(u) : personDisplay(otherPid).nick,
          fromAvatar: myUids.indexOf(String(x.from)) >= 0 ? dispAvatar(u) : personDisplay(otherPid).avatar
        }));
        const ids = {};
        list.forEach(x => { ids[String(x.id)] = 1; });
        legacy.forEach(x => { if (!ids[String(x.id)]) list.push(x); });
        list.sort((a, b) => (a.ts || 0) - (b.ts || 0));
      } catch (e) { }
      list = list.slice(-300);
      if (!firstUnreadId) {
        for (const x of list) {
          if (x.fromPid !== me && !x.read) { firstUnreadId = String(x.id); break; }
        }
      }
      send(ws, { t: 'secret:msgs', rid: r.rid, list: list, firstUnreadId,
        me: personDisplay(me),
        myUids: (personOf(u).uids || []).slice(),
        other: personDisplay(otherPid) });
      pushSecretRoomsToPid(me);   /* v80：打开会话后未读角标立刻清零 */
      break;
    }
    case 'secret:send': {
      /* v113 S11：单条消息体积上限，防大 payload 拖垮整库同步写盘 */
      try { if (JSON.stringify(m.msg || {}).length > 64 * 1024) return send(ws, { t: 'err', msg: '消息过大' }); } catch (e) { }
      const r = getSecret(m.rid, u); if (!r) return send(ws, { t: 'err', msg: '会话不存在' });
      const me = personOf(u).pid;
      const meP = personOf(u);
      /* 服务端身份字段放在展开之后：客户端消息里若混进 from 会覆盖发送者，
         表现就是「自己发的消息随机显示成对方发的」。 */
      const msg = { ...(m.msg || {}), id: mid(), from: u.uid, fromPid: me,
        fromName: dispNick(u), fromAvatar: dispAvatar(u), ts: Date.now(), read: false };
      r.msgs.push(msg); r.ts = Date.now();
      if (r.msgs.length > 2000) r.msgs = r.msgs.slice(-1000);
      store.save();
      // 推给会话双方：对方真人（他名下所有在线 ID 都能收到）+ 自己的其他在线设备
      const ms = r.pidMembers || r.members;
      const otherPid = ms.filter(x => x !== me)[0];
      ms.forEach(pid => {
        /* v78：对方没把发送方加进好友空间时，他只在「聊天」界面收发（3A），
           服务端已正向镜像成 chat；这里再推 secret:msg 会让他两边各显示一份。 */
        if (pid !== me && pid !== ECHO_PID && !routeHas(pid, me)) return;
        uidsOfPid(pid).forEach(k => { const w = online.get(k); if (w) send(w, { t: 'secret:msg', rid: r.rid, msg }); });
      });
      /* v76 3A 正向镜像：对方若没把发送方加进好友空间，他仍只在「聊天」界面收发。
         好友空间与聊天是两套独立存储，不镜像这条消息他就永远看不到。 */
      try {
        if (otherPid && otherPid !== ECHO_PID && !routeHas(otherPid, me)) {
          const ou = currentUidOfPid(otherPid);
          if (ou) {
            const mirror = Object.assign({}, msg, { to: ou, toPid: otherPid, mirrored: true });
            saveMsg(mirror);
            uidsOfPid(otherPid).forEach(k => {
              const w2 = online.get(k); if (w2) send(w2, { t: 'chat', msg: mirror });
              if (w2) { try { send(w2, { t: 'contacts', list: contactsWithPid(k) }); } catch (e) { } }
            });
          }
        }
      } catch (e) { }
      /* v80：新消息到达后，双方好友空间会话列表（含未读角标）立刻刷新 */
      ms.forEach(pid => { if (pid && pid !== ECHO_PID) pushSecretRoomsToPid(pid); });
      /* 对方是「测试助手」→ 原样回一条 */
      if (ms.indexOf(ECHO_PID) >= 0) echoReply(ws, u, m.msg || {}, 'secret');
      break;
    }
    /* v80：好友空间会话开着时，实时到达的消息「看见即已读」 */
    case 'secret:readack': {
      const r = getSecret(m.rid, u); if (!r) break;
      const me = personOf(u).pid;
      const ids = (Array.isArray(m.ids) ? m.ids : []).map(String).filter(Boolean);
      if (!ids.length) break;
      const hit = [];
      (r.msgs || []).forEach(x => {
        if (ids.indexOf(String(x.id)) >= 0 && x.fromPid !== me && !x.read) {
          x.read = true; x.readAt = Date.now(); hit.push(String(x.id));
        }
      });
      if (hit.length) { store.save(); ackRead(hit, u.uid); }
      break;
    }
    /* 单向清空：只把我这边的记录隐藏，对方那边原封不动
       （不能删物理文件，否则对方的语音/图片会失效） */
    case 'secret:clear': {
      const r = getSecret(m.rid, u); if (!r) return;
      /* v80：清空 = 老消息（含主聊天 legacy）永不复活，但会话框与好友关系保留 */
      sEpochOf(personOf(u).pid)[String(m.rid)] = Date.now();
      sHideMsgs(personOf(u).pid, (r.msgs || []).map(x => String(x.id)));
      send(ws, { t: 'secret:msgs', rid: r.rid, list: [],
        me: pubPerson(personOf(u)), other: { pid: '', nick: '好友', avatar: null } });
      send(ws, { t: 'secret:ok', has: !!personOf(u).secretPin, rooms: mySecretRooms(u) });
      break;
    }
    /* 单向：只从我自己的列表里移除，对方那边保留 */
    case 'secret:hide': {
      const _rr = getSecretByRid(String(m.rid || ''));
      if (_rr && (_rr.pidMembers || _rr.members || []).indexOf(ECHO_PID) >= 0) {
        personOf(u).echoSecretHidden = true; store.save();
      }
      sHideRooms(personOf(u).pid, [m.rid]);
      send(ws, { t: 'secret:ok', has: !!personOf(u).secretPin, rooms: mySecretRooms(u) });
      break;
    }
    /* 批量移除私密会话 */
    case 'secret:hidebatch': {
      const rids = (Array.isArray(m.rids) ? m.rids : []).map(String).filter(Boolean);
      if (!rids.length) return;
      if (rids.some(rid => {
        const rr = getSecretByRid(String(rid));
        return rr && (rr.pidMembers || rr.members || []).indexOf(ECHO_PID) >= 0;
      })) { personOf(u).echoSecretHidden = true; store.save(); }
      sHideRooms(personOf(u).pid, rids);
      send(ws, { t: 'secret:ok', has: !!personOf(u).secretPin, rooms: mySecretRooms(u) });
      break;
    }
    /* 删除私密会话里的一条 / 多条消息（双方同步消失） */
    /* 单向删除私密消息：只隐藏我这边，对方仍能看到 */
    case 'secret:delmsgs': {
      const r = getSecret(m.rid, u); if (!r) return send(ws, { t: 'err', msg: '会话不存在' });
      let ids = (Array.isArray(m.ids) ? m.ids : (m.id ? [m.id] : [])).map(String).filter(Boolean);
      if (!ids.length) return;
      /* v121 第五轮深查：原来无上限，一次发 5 万个假 id 就往
         db.secretHidden[pid].msgs 写 5 万个键（实测 +0.9MB / 次）。 */
      if (ids.length > 1000) return send(ws, { t: 'err', msg: '一次最多删除 1000 条' });
      ids = ids.slice(0, 1000);
      sHideMsgs(personOf(u).pid, ids);
      send(ws, { t: 'secret:delmsgs', rid: r.rid, ids, mine: true });
      send(ws, { t: 'secret:ok', has: !!personOf(u).secretPin, rooms: mySecretRooms(u) });
      break;
    }
    /* v84：46 张玩法已彻底删除，WS 战绩也不再下发 */
    case 'history': send(ws, { t: 'history', list: myGames(u).filter(g => g && g.rule !== 'let46') }); break;
    case 'history:del': {
      db.games = db.games.filter(g => g.id !== m.id && g.gid !== m.id); store.save();
      /* v85：与 case 'history' / /api/history 保持一致，46 张玩法记录不再下发 */
      send(ws, { t: 'history', list: myGames(u).filter(g => g && g.rule !== 'let46') });
      break;
    }
    /* ---- 语音 / 视频通话：服务端只做转发，不存任何内容 ---- */
    case 'call:invite': {
      /* v90：通知方式只按【接收方】把跟发起方的会话放在哪判定：
         routeHas(toPid, fromPid) == true  → 已迁好友空间（不弹窗、不响铃震动）
         否则                             → 聊天界面（全屏来电 + 铃震）
         不再看主叫从哪发起(fromSecret)，也不再看 3 分钟好友空间活跃(secretActive)。 */
      // 好友空间按「人(pid)」呼叫：挑一个该真人当前在线的 ID，退而求其次用他的主 ID
      let toUid = String(m.to || '');
      if (!db.users[toUid] && m.pid) {
        const p = db.persons[String(m.pid)];
        if (p) {
          const live = (p.uids || []).filter(k => online.has(k));
          toUid = live[0] || (p.uids || [])[0] || '';
        }
      }
      const target = db.users[toUid];
      if (!target || toUid === u.uid) return send(ws, { t: 'err', msg: '玩家不存在' });
      const fromPid = personOf(u).pid;
      const toPid = personOf(target).pid;
      /* v97 真 bug 修复：普通 chat 早就有「发给历史 UID → 按 pid 找当前在线 UID」，
         通话邀请没有这一层。对方换过身份后，历史 UID 已离线，于是在线的人被
         误判成离线：主叫收到「对方当前离线，无法通话」，接收方什么都收不到，
         未接消息还落进旧 UID 会话。这里与普通消息保持同一口径。 */
      const rawTo = toUid;
      let deliverTo = toUid;
      if (!online.has(deliverTo) && toPid) {
        const cur = currentUidOfPid(toPid);
        if (cur && online.has(cur)) deliverTo = cur;
      }
      toUid = deliverTo;
      if (busy.has(toUid)) return send(ws, { t: 'call:busy', from: { uid: toUid } });
      const w = online.get(toUid);
      const mode = m.mode === 'video' ? 'video' : 'audio';
      const routed = !!(toPid && fromPid && routeHas(toPid, fromPid));
      const callText = mode === 'video' ? '对方正在邀请视频通话' : '对方正在邀请语音通话';

      /* 对方不在线：按会话归属把「未接来电」落到对应会话，主叫收 call:offline。 */
      if (!w) {
        if (routed) {
          try {
            const rr = touchSecret(toPid, fromPid);
            const mm = {
              id: mid(), from: u.uid, fromPid, fromName: dispNick(u), fromAvatar: dispAvatar(u),
              ts: Date.now(), read: false, kind: 'call',
              text: (dispNick(u) || '对方') + '向你发起' + (mode === 'video' ? '视频' : '语音') + '通话邀请未接听，请回拨',
              callMode: mode, callFrom: u.uid, callExpired: true, callOffline: true,
              callMissed: true
            };
            rr.msgs.push(mm); rr.ts = Date.now(); store.save();
            sendToPidAll(toPid, { t: 'secret:msg', rid: rr.rid, msg: mm });
            pushSecretRoomsToPid(toPid);
          } catch (e) { }
        } else {
          saveMsg({ id: mid(), from: u.uid, fromPid, to: toUid, toPid,
            ts: Date.now(), read: false, kind: 'call',
            text: ((u.cur && u.cur.nick) || '对方') + '向你发起' + (mode === 'video' ? '视频' : '语音') + '通话邀请未接听，请回拨',
            callMissed: true, callMode: mode, callFrom: u.uid,
            nick: (u.cur && u.cur.nick) || '玩家' });
        }
        return send(ws, { t: 'call:offline', from: { uid: toUid } });
      }

      /* ===== 会话在聊天界面：全屏来电弹窗 + 通知栏真实文案 + 铃震按开关 ===== */
      if (!routed) {
        const callId = mid();
        const callKey = String(m.callKey || ('call:' + u.uid + ':' + callId));
        callPeer.set(u.uid, toUid);
        send(w, { t: 'call:invite', from: pub(u), mode: mode,
                  callKey: callKey, callId: String(callId), nick: dispNick(u) });
        const rec = { callId: String(callId), callKey, fromUid: u.uid, toUid,
                      toPid, fromPid, mode, nick: dispNick(u),
                      rawTo: rawTo !== toUid ? rawTo : null, timer: null };
        rec.timer = setTimeout(function () {
          if (!pendingChatCalls.has(rec.callId)) return;
          pendingChatCalls.delete(rec.callId);
          busy.delete(rec.fromUid); busy.delete(rec.toUid);
          callPeer.delete(rec.fromUid); callPeer.delete(rec.toUid);
          const w2 = online.get(rec.toUid);
          /* v96：顺序不能反 —— 前端 call:timeout 先撤掉「来电中」那条通知，
             随后 pushChatMissed 落的未接消息才发新的「未接听」通知，
             同一个会话 key 下始终只有一条通知、角标始终只有 1。 */
          if (w2) send(w2, { t: 'call:timeout', mode: rec.mode,
                             callId: rec.callId, callKey: rec.callKey, nick: rec.nick });
          pushChatMissed(rec);
          const w1 = online.get(rec.fromUid);
          if (w1) send(w1, { t: 'call:missed', mode: rec.mode, callId: rec.callId });
        }, CALL_CHAT_TIMEOUT_MS);
        pendingChatCalls.set(String(callId), rec);
        break;
      }

      /* ===== 会话已迁好友空间：绝不弹窗、绝不响来电铃震 =====
         只在好友空间会话里落一条真实消息（跟其他消息一样计未读/角标），
         通知栏由前端推一条随机营销广告；20 秒没接听就挂断并提醒主叫等回拨。 */
      const callId = mid();
      const rr = touchSecret(toPid, fromPid);
      const mm = {
        id: mid(), from: u.uid, fromPid,
        fromName: dispNick(u), fromAvatar: dispAvatar(u),
        ts: Date.now(), read: false, kind: 'call', text: callText,
        callMode: mode, callFrom: u.uid, callFromNick: dispNick(u),
        callFromAvatar: dispAvatar(u), callId: callId,
        callExpired: false, callAccepted: false
      };
      rr.msgs.push(mm); rr.ts = Date.now(); store.save();
      /* 只推 secret:msg（前端据此发营销广告 + 计通知栏角标），绝不推 call:invite */
      sendToPidAll(toPid, { t: 'secret:msg', rid: rr.rid, msg: mm, callAd: true });
      pushSecretRoomsToPid(toPid);          /* 会话列表未读角标 +1 */
      callPeer.set(u.uid, toUid);
      const rec = { fromUid: u.uid, toUid, toPid, fromPid, mode,
        fromNick: dispNick(u), rid: rr.rid, msgId: mm.id, ts: Date.now(), timer: null };
      rec.timer = setTimeout(() => {
        const r2 = closeSecretCall(callId, false, 'timeout');
        if (!r2) return;
        busy.delete(r2.fromUid); busy.delete(r2.toUid);
        callPeer.delete(r2.fromUid); callPeer.delete(r2.toUid);
        const wc = online.get(r2.fromUid);
        if (wc) send(wc, { t: 'call:secret-timeout', mode: r2.mode, callId: String(callId),
          msg: '已发送' + (r2.mode === 'video' ? '视频通话' : '语音通话') + '邀请，请等待对方回拨' });
      }, CALL_SECRET_TIMEOUT_MS);
      pendingSecretCalls.set(String(callId), rec);
      /* 主叫侧不额外提示：Call.start 显示「正在呼叫…」，超时由上面的事件收尾 */
      break;
    }
    case 'call:accept': {
      /* v92：有人接了 → 撤掉 20 秒定时器，并让双方把来电通知栏那条清掉 */
      if (m.callId) {
        const cr = pendingChatCalls.get(String(m.callId));
        if (cr) { clearTimeout(cr.timer); pendingChatCalls.delete(String(m.callId)); }
      } else {
        pendingChatCalls.forEach(function (cr, cid) {
          if (cr.fromUid === u.uid || cr.toUid === u.uid) {
            clearTimeout(cr.timer); pendingChatCalls.delete(cid);
          }
        });
      }
      const w = online.get(m.to); if (!w) return;
      /* v90：好友空间卡片「接听」会带 callId —— 取消 20 秒挂断定时器，
         并把那条会话消息标记为已接听（按钮不再可点）。 */
      if (m.callId) {
        const rec = closeSecretCall(String(m.callId), true);
        if (rec) { busy.delete(rec.fromUid); busy.delete(rec.toUid); }
      }
      callPeer.set(u.uid, m.to); callPeer.set(m.to, u.uid);
      busy.add(u.uid); busy.add(m.to);
      send(w, { t: 'call:accept', from: pub(u), mode: m.mode === 'video' ? 'video' : 'audio', rtc: m.rtc !== false });
      break;
    }
    case 'call:cleared': {
      /* v92：接收方点了接听/拒绝，通知它自己的来电通知已清；这里转给主叫，
         让主叫侧也别留着旧通知（老 APK 无 cancelNotify 桥时至少状态一致）。 */
      const wc = online.get(m.to);
      if (wc) send(wc, { t: 'call:cleared', callKey: m.callKey || '' });
      break;
    }
    case 'call:reject': case 'call:hangup': case 'call:busy': {
      /* v92：拒接 / 挂断 / 忙 → 清 20 秒定时器，并给双方推 cleared 撤通知栏 */
      if (m.callId) {
        const cr = pendingChatCalls.get(String(m.callId));
        if (cr) { clearTimeout(cr.timer); pendingChatCalls.delete(String(m.callId)); }
      }
      const chatMissedOnCancel = [];
      pendingChatCalls.forEach(function (cr, cid) {
        if (cr.fromUid === u.uid || cr.toUid === u.uid) {
          clearTimeout(cr.timer); pendingChatCalls.delete(cid);
          /* v96：主叫自己取消 = 对方没接到 → 补一条未接消息（四处提醒）。
             接收方主动点「拒绝」不算未接，不补。
             注意：必须等 call:cleared 推完之后再落消息 —— 否则前端 cleared
             会把刚发出来的「未接听」通知一起撤掉。 */
          if (cr.fromUid === u.uid) chatMissedOnCancel.push(cr);
        }
      });
      [m.to, callPeer.get(u.uid)].forEach(function (k) {
        const wk = k && online.get(k);
        if (wk) send(wk, { t: 'call:cleared', callKey: m.callKey || '' });
      });
      const w = online.get(m.to);
      const other = callPeer.get(u.uid);
      /* v90：主叫提前挂断 / 拒接 → 也把好友空间那条待接听消息置为过期，
         免得接收方 20 秒后还能点一个已经不存在的来电。 */
      if (m.callId) {
        const cr0 = pendingSecretCalls.get(String(m.callId));
        /* 主叫取消 → 算未接；接收方拒绝 → 不算 */
        closeSecretCall(String(m.callId), false,
          cr0 && cr0.fromUid === u.uid ? 'cancel' : 'reject');
      } else {
        pendingSecretCalls.forEach((rec, cid) => {
          if (rec.fromUid === u.uid || rec.toUid === u.uid)
            closeSecretCall(cid, false, rec.fromUid === u.uid ? 'cancel' : 'reject');
        });
      }
      [u.uid, m.to, other].forEach(k => { if (k) { busy.delete(k); callPeer.delete(k); } });
      if (w) send(w, { t: m.t, from: { uid: u.uid } });
      /* v96：cleared 已推完（前端撤掉「来电中」通知、关弹窗），
         现在才落未接消息并发同 key 的「未接听」通知，最终通知栏只留这一条。 */
      chatMissedOnCancel.forEach(pushChatMissed);
      break;
    }
    case 'call:signal': {
      const w = online.get(m.to); if (!w || !m.data) return;
      send(w, { t: 'call:signal', from: { uid: u.uid }, data: m.data });
      break;
    }
    case 'call:ptt': {
      // 通话中的短语音：转发给对方，不落库
      const w = online.get(m.to); if (!w) return;
      send(w, { t: 'call:ptt', from: { uid: u.uid }, url: m.url, dur: m.dur || 0 });
      break;
    }

    case 'typing': { const w = online.get(m.to); if (w) send(w, { t: 'typing', from: u.uid }); break; }
    case 'ping': send(ws, { t: 'pong' }); break;
    default: break;
  }
}

server.listen(PORT, '0.0.0.0', () => console.log('  斗地主服务已启动  http://0.0.0.0:' + PORT));
process.on('SIGINT', () => { store.flush(); process.exit(0); });
process.on('SIGTERM', () => { store.flush(); process.exit(0); });
