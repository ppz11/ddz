/* 极简 JSON 持久化：数据全部落在 data/db.json，无需数据库、无需编译原生模块 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const UP_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');

function ensure() {
  fs.mkdirSync(UP_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify(blank()));
}
function blank() {
  return { users: {}, messages: [], secretRooms: [], games: [], seq: 1000, uploads: {},
    hidden: {}, secretHidden: {}, presenceLog: [], usedUids: {} };
}

let db = null;
let dirty = false;
let timer = null;

function load() {
  ensure();
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch (e) { db = blank(); }
  if (!db.users) db.users = {};
  if (!db.messages) db.messages = [];
  if (!db.secretRooms) db.secretRooms = [];
  if (!db.games) db.games = [];
  if (!db.uploads) db.uploads = {};
  if (!db.seq) db.seq = 1000;
  // 单向删除：记录「谁把哪条消息 / 哪个会话藏起来了」，只影响本人
  if (!db.hidden) db.hidden = {};
  if (!db.secretHidden) db.secretHidden = {};
  /* v80：历史用过的 UID 永不复用（换身份/重置账号/清库后仍保留） */
  if (!db.usedUids) db.usedUids = {};
  /* v41：真实玩家登录/离线记录（管理员面板） */
  if (!db.presenceLog) db.presenceLog = [];
  return db;
}
function get() { return db || load(); }
function save() {
  dirty = true;
  if (timer) return;
  timer = setTimeout(flush, 400);
}
function flush() {
  timer = null;
  if (!dirty) return;
  try {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
    dirty = false;
  } catch (e) { console.error('[store] 写入失败', e.message); }
}
function nextId(p) { get().seq++; save(); return p + get().seq; }
/* v114 定夺 2=A：上传文件 id 改成不可枚举的随机串。
   原来 nextId('u') 产出 u1001 / u1002 …，任何人猜到号就能 GET /api/file/:id
   把别人的聊天图片、语音、私密附件拖走（该接口因 <img src> 不带 token，
   本轮按定夺只做「不可枚举」，不加鉴权，避免所有图片显示不出来）。
   历史 u1001 之类的 id 仍原样存在 db.uploads 与磁盘上，读取完全兼容。 */
function newUploadId() {
  return 'u' + crypto.randomBytes(12).toString('hex');
}

/* 上传文件 */
function putUpload(name, mime, buf, meta) {
  const id = newUploadId();
  const ext = (path.extname(name) || '').replace(/[^\w.]/g, '').slice(0, 10);
  const file = id + ext;
  fs.writeFileSync(path.join(UP_DIR, file), buf);
  get().uploads[id] = { id, file, name, mime, size: buf.length, ts: Date.now(), meta: meta || {} };
  save();
  return get().uploads[id];
}
function getUpload(id) { return get().uploads[id]; }
/* v94：清库 / 旧备份恢复后，db.json 里的 uploads 索引可能丢了，但 data/uploads/
   下的文件本体还在，表情包、图片、视频、语音的 url 也都还在。这里按 id 回扫
   磁盘，自动补建索引 —— 老表情、老文件不用重传就能复活，不再 404。 */
function recoverUpload(id) {
  id = String(id || '');
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return null;          // 防路径穿越
  if (get().uploads[id]) return get().uploads[id];
  let files = [];
  try { files = fs.readdirSync(UP_DIR); } catch (e) { return null; }
  const f = files.find(function (x) { return x === id || x.indexOf(id + '.') === 0; });
  if (!f) return null;
  const fp = path.join(UP_DIR, f);
  let size = 0;
  try { size = fs.statSync(fp).size; } catch (e) { return null; }
  const ext = (path.extname(f) || '').toLowerCase();
  const mimeByExt = {
    '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif',
    '.webp':'image/webp', '.bmp':'image/bmp', '.svg':'image/svg+xml',
    '.mp3':'audio/mpeg', '.m4a':'audio/mp4', '.aac':'audio/mp4', '.ogg':'audio/ogg',
    '.wav':'audio/wav', '.amr':'audio/amr', '.webm':'audio/webm', '.3gp':'audio/3gpp',
    '.mp4':'video/mp4', '.m4v':'video/mp4', '.mov':'video/quicktime', '.mkv':'video/x-matroska',
    '.avi':'video/x-msvideo', '.pdf':'application/pdf', '.txt':'text/plain'
  };
  /* 无后缀时按魔数兜底（表情上传常没有扩展名） */
  let mime = mimeByExt[ext] || '';
  if (!mime) {
    try {
      const fd = fs.openSync(fp, 'r'); const buf = Buffer.alloc(12);
      fs.readSync(fd, buf, 0, 12, 0); fs.closeSync(fd);
      const h = buf.toString('hex');
      if (/^474946383(961|761)/.test(h)) mime = 'image/gif';
      else if (/^89504e470d0a1a0a/.test(h)) mime = 'image/png';
      else if (/^ffd8ff/.test(h)) mime = 'image/jpeg';
      else if (/^52494646/.test(h) && h.slice(16,24) === '57454250') mime = 'image/webp';
    } catch (e) { }
  }
  const rec = { id: id, file: f, name: f, mime: mime || 'application/octet-stream',
                size: size, ts: Date.now(), meta: { recovered: true } };
  get().uploads[id] = rec;
  save();
  return rec;
}
function uploadPath(rec) { return path.join(UP_DIR, rec.file); }
function delUpload(id) {
  const u = get().uploads[id];
  if (!u) return false;
  try { fs.unlinkSync(path.join(UP_DIR, u.file)); } catch (e) {}
  delete get().uploads[id];
  save();
  return true;
}

/* v68：分片上传合并完成后，直接把已经落盘的临时文件登记为上传文件。
   全程不把文件读进内存 —— 1GB 也只是一次 rename + 一条索引记录。 */
function putUploadFromPath(name, mime, srcPath, size, meta) {
  const id = newUploadId();
  const ext = (path.extname(name) || '').replace(/[^\w.]/g, '').slice(0, 10);
  const file = id + ext;
  const dest = path.join(UP_DIR, file);
  try { fs.renameSync(srcPath, dest); }
  catch (e) {
    fs.copyFileSync(srcPath, dest);
    try { fs.unlinkSync(srcPath); } catch (e2) { }
  }
  get().uploads[id] = { id, file, name, mime, size: size | 0, ts: Date.now(), meta: meta || {} };
  save();
  return get().uploads[id];
}

module.exports = { get, save, flush, nextId, newUploadId, ensure, putUpload, putUploadFromPath,
                   getUpload, recoverUpload, uploadPath, delUpload, UP_DIR, DATA_DIR };
