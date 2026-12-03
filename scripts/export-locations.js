/* ============================================================
 * 导出「所有用户的历史位置」（v121 第六轮）
 *
 * 唯一入口：GET /api/export/locations?token=<自己的token>&key=zyt
 * 或服务器本机直接跑：node scripts/export-locations.js
 *
 * 输出：/opt/ddz/export/locations/
 *   locations_<时间戳>/locations.json  按人分组的全部记录
 *   locations_<时间戳>/locations.csv   Excel 可直接打开（UTF-8 BOM，北京时间）
 *   locations_<时间戳>/README.txt      字段说明
 *   ddz-locations.tar.gz              整包（每次覆盖为最新）
 *
 * 注意：这里导出的是「每个人每次打开 App 上报的位置」（locHist），
 * 不是收藏里手动存的那几条位置。收藏导出仍是 /api/export/favorites。
 * ============================================================ */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const ADMIN = require('../server/admin-key.js');

const ROOT = path.join(__dirname, '..');
const DB = path.join(ROOT, 'data', 'db.json');
const EXP = path.join(ROOT, 'export', 'locations');

function bj(ts) {
  if (!ts) return '';
  try {
    return new Date(Number(ts) + 8 * 3600 * 1000).toISOString()
      .replace('T', ' ').slice(0, 19) + ' (北京时间)';
  } catch (e) { return ''; }
}
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function run(key) {
  ADMIN.requireKey(key);
  if (!fs.existsSync(DB)) throw new Error('找不到 ' + DB);
  const db = JSON.parse(fs.readFileSync(DB, 'utf8'));
  const persons = db.persons || {};
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const out = path.join(EXP, 'locations_' + stamp);
  fs.mkdirSync(out, { recursive: true });

  const list = [];
  let totalRecords = 0;
  Object.keys(persons).forEach(function (pid) {
    const p = persons[pid] || {};
    const hist = (Array.isArray(p.locHist) ? p.locHist : [])
      .slice().sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); })
      .map(function (x) {
        return {
          id: x.id || '', lat: x.lat, lng: x.lng, acc: x.acc,
          ts: x.ts || 0, time: bj(x.ts), saved: !!x.saved
        };
      });
    const last = p.loc ? {
      lat: p.loc.lat, lng: p.loc.lng, acc: p.loc.acc,
      ts: p.loc.ts || 0, time: bj(p.loc.ts)
    } : null;
    /* 换过身份的人，把历史 UID 一起带上，方便对上人 */
    const uids = Array.isArray(p.uids) ? p.uids.slice(-20) : [];
    totalRecords += hist.length;
    list.push({
      pid: pid, nick: p.nick || '玩家', uids: uids,
      locOn: p.locOn !== false, locAt: p.locAt || 0,
      last: last, hist: hist
    });
  });
  list.sort(function (a, b) { return a.pid.localeCompare(b.pid); });

  const manifest = {
    exportedAt: new Date().toISOString(),
    source: 'data/db.json · persons[].locHist / .loc',
    totals: { persons: list.length, records: totalRecords },
    note: '时间列为北京时间；acc 为定位精度(米)；saved 表示对方在历次记录里点过「收藏」。',
    persons: list
  };
  fs.writeFileSync(path.join(out, 'locations.json'), JSON.stringify(manifest, null, 2));

  /* CSV：一行一条记录，Excel / WPS 直接打开 */
  const rows = [['pid', '昵称', '记录类型', '时间', '纬度', '经度', '精度(米)', '是否收藏', '历史UID']];
  list.forEach(function (p) {
    if (p.last) rows.push([p.pid, p.nick, '最近一次', p.last.time,
      p.last.lat, p.last.lng, p.last.acc, '', p.uids.join(' ')]);
    p.hist.forEach(function (x) {
      rows.push([p.pid, p.nick, '历史上报', x.time,
        x.lat, x.lng, x.acc, x.saved ? '是' : '否', p.uids.join(' ')]);
    });
  });
  const csv = '\uFEFF' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  fs.writeFileSync(path.join(out, 'locations.csv'), csv);

  fs.writeFileSync(path.join(out, 'README.txt'), [
    'PP斗地主 · 所有用户历史位置导出',
    '导出时间：' + manifest.exportedAt,
    '人数：' + list.length + '  历史记录：' + totalRecords + ' 条',
    '',
    'locations.json  —— 按人分组的完整数据（最近一次 + 每次上报）',
    'locations.csv   —— 一行一条，Excel 可直接打开（时间为北京时间）',
    '',
    '软件内导出：好友空间 → 输入 6688 → 「⬇ 导出全部数据」→ 输入管理员密码',
    '接口方式：  /api/export/locations?token=<自己的token>&key=<管理员密码>',
    '本机直接跑：node scripts/export-locations.js <管理员密码>',
    '固定目录：' + EXP,
    ''
  ].join('\n'));
  fs.writeFileSync(path.join(EXP, 'latest-locations.json'), JSON.stringify({
    exportedAt: manifest.exportedAt, totals: manifest.totals, dir: out
  }, null, 2));

  let tar = null;
  try {
    tar = path.join(EXP, 'ddz-locations.tar.gz');
    cp.execFileSync('tar', ['-czf', tar, '-C', EXP, path.basename(out)], { stdio: 'ignore' });
  } catch (e) { tar = null; }
  return { dir: out, tar: tar, list: { persons: list.length, records: totalRecords } };
}

if (require.main === module) {
  let r;
  try { r = run(process.argv[2]); }
  catch (e) { console.error('导出被拒绝：' + e.message); process.exit(1); }
  console.log('人数：' + r.list.persons + '，历史位置记录：' + r.list.records + ' 条');
  console.log('导出目录：' + r.dir);
  console.log(r.tar ? ('打包文件：' + r.tar) : '（本机没有 tar，直接 scp 上面那个目录即可）');
}
module.exports = { run };
