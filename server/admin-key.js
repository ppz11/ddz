/* ============================================================
 * v121 第七轮：管理员口令的唯一定义处
 *
 * 用它的地方：
 *   · server/server.js        所有导出 / 管理接口
 *   · scripts/export-favorites.js
 *   · scripts/export-locations.js
 *   · scripts/export-all.js
 *
 * 关键：导出脚本也走 check(key)。上一版脚本可以「本机直接 node xxx.js」
 * 就把全服数据打出来，等于绕过了密码；现在不传/传错一律抛错，
 * 做到「没有 zyt 密码，任何人不得导出，也不能通过服务器导出」。
 *
 * 想换密码：设环境变量 DDZ_ADMIN_KEY（服务端与脚本同一进程环境即可），
 * 或设 DDZ_ADMIN_HASH 为 sha256(密码) 的十六进制，这样源码里连明文都没有。
 * ============================================================ */
const crypto = require('crypto');

const PLAIN = process.env.DDZ_ADMIN_KEY || 'zyt';
const HASH = process.env.DDZ_ADMIN_HASH || '';

function check(key) {
  const k = String(key == null ? '' : key);
  if (!k) return false;
  if (HASH) {
    const h = crypto.createHash('sha256').update(k).digest('hex');
    /* 定长比较，避免时序侧信道 */
    try { return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(HASH, 'hex')); }
    catch (e) { return false; }
  }
  return k === PLAIN;
}

module.exports = {
  ADMIN_KEY: PLAIN,          /* 仅用于服务端内部调用脚本时回填，绝不发给前端 */
  check: check,
  requireKey: function (key) {
    if (!check(key)) throw new Error('需要管理员密码');
  }
};
