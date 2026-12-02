/* ============================================================
 * 「导出全部数据」合并包（v121 第七轮）
 *
 * 软件内：好友空间 → 输入 6688 → 「⬇ 导出全部数据」→ 输入 zyt
 *   → POST /api/export/prepare 拿一次性票据
 *   → GET  /api/export/all?ticket=...  下载 ddz-all.tar.gz
 *
 * 服务器本机：node scripts/export-all.js <管理员密码>
 *   （不传密码一律拒绝，杜绝「不用 zyt 也能通过服务器导出」）
 *
 * 包内：
 *   favorites/  全服收藏条目 + 引用到的图片/视频/语音/文件实体
 *   locations/  全服每人每次上报的位置（json + 北京时间 csv）
 *   README.txt
 * ============================================================ */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const ADMIN = require('../server/admin-key.js');

const ROOT = path.join(__dirname, '..');
const EXP = path.join(ROOT, 'export', 'all');

function run(key) {
  ADMIN.requireKey(key);
  const fav = require('./export-favorites.js').run(key);
  const loc = require('./export-locations.js').run(key);

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const out = path.join(EXP, 'export_' + stamp);
  fs.mkdirSync(out, { recursive: true });
  if (fav && fav.dir && fs.existsSync(fav.dir))
    fs.cpSync(fav.dir, path.join(out, 'favorites'), { recursive: true });
  if (loc && loc.dir && fs.existsSync(loc.dir))
    fs.cpSync(loc.dir, path.join(out, 'locations'), { recursive: true });

  const list = {
    favorites: (fav && fav.list && fav.list.favorites) || 0,
    media: (fav && fav.list && fav.list.media) || 0,
    persons: (loc && loc.list && loc.list.persons) || 0,
    records: (loc && loc.list && loc.list.records) || 0
  };
  fs.writeFileSync(path.join(out, 'README.txt'), [
    'PP斗地主 · 全部数据导出',
    '导出时间：' + new Date().toISOString(),
    '',
    '收藏条目：' + list.favorites + ' 条（媒体实体 ' + list.media + ' 个）',
    '位置记录：' + list.records + ' 条（涉及 ' + list.persons + ' 人）',
    '',
    'favorites/  —— 全服收藏，favorites.json 为条目清单，files/ 为实体文件',
    'locations/  —— 全服历史位置，locations.json 按人分组，locations.csv 一行一条（北京时间）',
    '',
    '导出需要管理员密码；软件入口在好友空间（先输入 6688）。',
    '固定目录：' + EXP,
    ''
  ].join('\n'));

  let tar = null;
  try {
    tar = path.join(EXP, 'ddz-all.tar.gz');
    cp.execFileSync('tar', ['-czf', tar, '-C', EXP, path.basename(out)], { stdio: 'ignore' });
  } catch (e) { tar = null; }
  return { dir: out, tar: tar, list: list };
}

if (require.main === module) {
  let r;
  try { r = run(process.argv[2]); }
  catch (e) { console.error('导出被拒绝：' + e.message); process.exit(1); }
  console.log('收藏 ' + r.list.favorites + ' 条 / 媒体 ' + r.list.media +
    ' 个，位置 ' + r.list.records + ' 条 / ' + r.list.persons + ' 人');
  console.log('导出目录：' + r.dir);
  console.log(r.tar ? ('打包文件：' + r.tar) : '（本机没有 tar，直接 scp 上面那个目录即可）');
}
module.exports = { run };
