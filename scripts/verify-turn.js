#!/usr/bin/env node
/* ============================================================================
 * verify-turn.js —— TURN 中继「真的有效」自检（第 ② 级验证）
 *
 * 用法：
 *   node /opt/ddz/scripts/verify-turn.js
 *   DDZ_URL=http://101.201.106.149:8080 node /opt/ddz/scripts/verify-turn.js
 *   node /opt/ddz/scripts/verify-turn.js --deep    # 额外调 turnutils_uclient 真实分配中继
 *
 * 分级：
 *   ① /api/ice 返回 relay:true         → 只证明「服务端读到了配置」，不代表 UDP 通
 *   ② 本脚本 + --deep                 → 用临时凭证向 coturn 真实 Allocate，证明中继可用
 *   ③ public/verify-turn.html          → 浏览器强制 relay 收集候选，最贴近真机跨网
 *
 * 注意：coturn 用 use-auth-secret，客户端用户名必须是 <时间戳>:ddz，
 *       密码是 base64(HMAC-SHA1(secret, 用户名))，不是 -u ddz -w <secret>。
 *       本脚本直接从 /api/ice 取服务端算好的凭证，避免手工算错。
 * ========================================================================== */
'use strict';
const http = require('http');
const https = require('https');
const { execFileSync } = require('child_process');
const URL_ = process.env.DDZ_URL || 'http://127.0.0.1:8080';
const DEEP = process.argv.includes('--deep');

function get(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { timeout: 6000 }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(b) }); }
        catch (e) { reject(new Error('返回不是 JSON（可能请求到了首页 HTML）：' + b.slice(0, 120))); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('请求超时：' + url)); });
    req.on('error', reject);
  });
}

function line(t) { console.log('\n' + '─'.repeat(64) + '\n' + t + '\n' + '─'.repeat(64)); }

(async () => {
  let fail = 0;
  const ok = (name, v, extra) => {
    console.log((v ? '  ✔ ' : '  ✘ ') + name + (extra ? '  → ' + extra : ''));
    if (!v) fail++;
  };

  line('① 服务端配置检查  目标：' + URL_);
  let r;
  try {
    r = await get(URL_ + '/api/ice');
  } catch (e) {
    console.log('  ✘ 拿不到 /api/ice：' + e.message);
    console.log('\n  排查：ddz 服务在跑吗？ systemctl is-active ddz');
    process.exit(1);
  }
  const ice = r.body || {};
  ok('HTTP 200', r.status === 200, String(r.status));
  ok('relay = true（服务端已读到 TURN 配置）', ice.relay === true, String(ice.relay));
  const urls = [];
  (ice.iceServers || []).forEach(s => {
    (Array.isArray(s.urls) ? s.urls : [s.urls]).forEach(u => { if (u) urls.push(String(u)); });
  });
  const turns = urls.filter(u => u.startsWith('turn:'));
  ok('iceServers 里有 turn: 地址', turns.length > 0, turns.join(' , ') || '无');
  const credSrv = (ice.iceServers || []).filter(s => s.username && s.credential);
  ok('TURN 带临时凭证（username + credential）', credSrv.length > 0,
     credSrv.length ? credSrv[0].username : '无');
  ok('hint 提示已配置', /已配置/.test(ice.hint || ''), ice.hint || '');

  if (ice.relay !== true) {
    line('配置未生效，按顺序排查');
    console.log('  1) systemctl is-active coturn                  # coturn 在跑吗');
    console.log('  2) systemctl cat ddz | grep TURN               # 3 个环境变量进去了吗');
    console.log('     Environment=TURN_SECRET=...');
    console.log('     Environment=TURN_URLS=turn:<公网IP>:3478,turn:<公网IP>:3478?transport=tcp');
    console.log('     Environment=TURN_HOST=<公网IP>');
    console.log('  3) systemctl daemon-reload && systemctl restart ddz coturn   # 改完必须重启 ddz');
    console.log('  4) 云厂商安全组放行 UDP 3478、UDP 49152-65535');
    console.log('  5) 若只设了 TURN_SECRET 没设 TURN_URLS/TURN_HOST，本机 curl 127.0.0.1');
    console.log('     会因 guessTurnHost 返回空而误报 relay:false —— 用 DDZ_URL=http://公网IP:8080 重跑');
    process.exit(1);
  }

  if (!DEEP) {
    line('① 级通过；要证明 UDP 真的能分配中继，请加 --deep');
    console.log('  node ' + __filename + ' --deep');
    console.log('  或浏览器打开 ' + URL_ + '/verify-turn.html 做第 ③ 级（最贴近真机）');
    process.exit(0);
  }

  line('② 真实 Allocate 检查（turnutils_uclient）');
  let haveCli = true;
  try { execFileSync('which', ['turnutils_uclient'], { stdio: 'ignore' }); }
  catch (e) { haveCli = false; }
  if (!haveCli) {
    console.log('  ⚠ 没装 turnutils_uclient（apt install coturn 会带上），跳过 ②；');
    console.log('    请改用浏览器打开 ' + URL_ + '/verify-turn.html 做第 ③ 级验证。');
    process.exit(0);
  }

  for (const s of credSrv) {
    const list = Array.isArray(s.urls) ? s.urls : [s.urls];
    for (const u of list) {
      if (!String(u).startsWith('turn:')) continue;
      // turn:1.2.3.4:3478?transport=tcp → host / port / -T(tcp)
      const m = String(u).match(/^turn:([^:?]+):(\d+)(.*)$/);
      if (!m) continue;
      const host = m[1], port = m[2], isTcp = /transport=tcp/.test(m[3]);
      const args = ['-p', port, '-u', s.username, '-w', s.credential];
      if (isTcp) args.push('-T');           // TCP 中继
      args.push(host);
      try {
        const out = execFileSync('turnutils_uclient', args,
          { timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const good = /Total allocate|relay address|Allocation successful|success/i.test(out);
        ok('Allocate ' + u, good, good ? '已分配中继地址' : out.slice(-160).replace(/\n/g, ' '));
      } catch (e) {
        const msg = String((e.stderr && e.stderr.toString()) || e.message || e).slice(-200);
        ok('Allocate ' + u, false, msg.replace(/\n/g, ' '));
        console.log('    常见原因：UDP 3478 未放行 / secret 与 coturn 不一致 / 中继端口段未放行');
      }
    }
  }

  line(fail === 0 ? '② 级全部通过：TURN 中继真实可用' : '② 级有 ' + fail + ' 项失败');
  console.log('  最贴近真机的第 ③ 级：浏览器打开 ' + URL_ + '/verify-turn.html');
  console.log('  两台手机分别连 WiFi / 4G 打一次视频，界面应是「视频通话中」而非「按住说话」。');
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('自检异常：', e.message); process.exit(1); });
