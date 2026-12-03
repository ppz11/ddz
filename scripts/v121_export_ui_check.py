# -*- coding: utf-8 -*-
"""v121 第七轮 · 软件内「导出全部数据」按钮专项
真服务 + 真 WS + 真 Chromium 真点击；被测 ddz-v121-正式包.zip 解压本体。
"""
import json, time, urllib.request, urllib.error, websocket, os, sys, uuid, io, tarfile, subprocess

B = os.environ.get('V121_URL', 'http://127.0.0.1:18888').rstrip('/')
SRC = os.environ.get('V121_SRC', '/data/workspace/_v121final')
WSU = B.replace('http://', 'ws://').replace('https://', 'wss://') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:200]) if x else ''))

def req(path, data=None, method=None):
    d = None if data is None else json.dumps(data).encode()
    h = {'Content-Type': 'application/json'} if d else {}
    r = urllib.request.Request(B + path, data=d, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=25) as f: return f.status, dict(f.headers), f.read()
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read()

_s = uuid.uuid4().hex[:8]
st, _, b = req('/api/register', {'device': 'v121-export-' + _s})
u = json.loads(b); TOK = u['token']

print('=== A. 服务器旁路：三个导出脚本不带密码一律拒绝 ===')
for s in ['export-favorites.js', 'export-locations.js', 'export-all.js']:
    r = subprocess.run(['node', 'scripts/' + s], cwd=SRC, capture_output=True, text=True, timeout=25)
    ok('A 无密码跑 %s 被拒' % s, r.returncode != 0 and '需要管理员密码' in (r.stderr + r.stdout),
       'exit=%s %s' % (r.returncode, (r.stderr + r.stdout).strip()[:70]))
r = subprocess.run(['node', 'scripts/export-all.js', 'wrong'], cwd=SRC, capture_output=True, text=True, timeout=25)
ok('A 错密码跑 export-all 被拒', r.returncode != 0, 'exit=%s' % r.returncode)

print('=== B. /api/export/prepare：登录 + zyt 才发票据 ===')
cases = [
    ('B1 无 token + zyt', {'key': 'zyt'}, 401),
    ('B2 有效 token + 空密码', {'token': TOK, 'key': ''}, 403),
    ('B3 有效 token + 6688（查看口令不能导出）', {'token': TOK, 'key': '6688'}, 403),
    ('B4 有效 token + 错密码', {'token': TOK, 'key': 'nope'}, 403),
]
for name, body, expect in cases:
    st2, _, _ = req('/api/export/prepare', body, 'POST')
    ok(name, st2 == expect, st2)
st3, _, bb = req('/api/export/prepare', {'token': TOK, 'key': 'zyt'}, 'POST')
r3 = json.loads(bb)
ok('B5 有效 token + zyt 拿到票据', st3 == 200 and bool(r3.get('ticket')), str(r3)[:110])
TK = r3.get('ticket', '')
ok('B6 票据响应里不含明文密码', 'zyt' not in bb.decode(), bb[:100])

print('=== C. /api/export/all：只有票据能下载，且一次性 ===')
st, _, _ = req('/api/export/all')
ok('C1 无 ticket 被拒（403）', st == 403, st)
st, _, _ = req('/api/export/all?ticket=fake_ticket_xxx')
ok('C2 假 ticket 被拒（403）', st == 403, st)
st2, h2, tb = req('/api/export/all?ticket=' + TK)
ok('C3 真 ticket 下载 gz 附件', st2 == 200 and 'ddz-all.tar.gz' in str(h2.get('Content-Disposition', '')),
   'status=%s bytes=%d' % (st2, len(tb)))
if st2 == 200 and len(tb) > 200:
    try:
        tf = tarfile.open(fileobj=io.BytesIO(tb), mode='r:gz')
        names = tf.getnames()
        ok('C4 包内同时有收藏与位置',
           any('/favorites/' in n for n in names) and any('/locations/' in n for n in names),
           names[:6])
        ok('C5 包内有合并 README', any(n.endswith('README.txt') and 'favorites/' not in n for n in names),
           [n for n in names if n.endswith('README.txt')][:3])
        tf.close()
    except Exception as e:
        ok('C4 解包成功', False, str(e)[:140])
st4, _, _ = req('/api/export/all?ticket=' + TK)
ok('C6 同一 ticket 用第二次被拒（一次性）', st4 == 403, st4)

print('=== D. 旧接口仍要求 zyt（6688 一律不行）===')
for path, name in [('/api/export/favorites', '收藏'), ('/api/export/locations', '位置')]:
    st, _, _ = req(path + '?token=' + TOK + '&key=6688')
    ok('D ' + name + ' 接口 6688 被拒', st == 403, st)
    st, _, _ = req(path + '?token=' + TOK + '&key=zyt')
    ok('D ' + name + ' 接口 zyt 可用', st == 200, st)

print('=== E. 前端静态：不内置管理员密码 ===')
jsdir = os.path.join(SRC, 'public', 'js')
hits = []
for fn in os.listdir(jsdir):
    if fn.endswith('.js'):
        txt = open(os.path.join(jsdir, fn), encoding='utf-8').read()
        if 'zyt' in txt: hits.append(fn)
ok('E 前端所有 js 都没有 zyt 明文', not hits, hits)
sec = open(os.path.join(jsdir, 'secret.js'), encoding='utf-8').read()
ok('E 导出按钮绑在 6688 面板里', 'id="op-export"' in sec and 'openExport()' in sec)
ok('E 密码框是 password 类型', 'type="password"' in sec)
ok('E 面板有 isOwner 守卫', 'if (!App.isOwner()) return;' in sec)
ok('E 关开关时收掉导出弹窗', "getElementById('export-modal')" in sec)

print('=== F. 真 Chromium：6688 → 按钮 → 错密码 → 对密码真下载 → 关掉 ===')
from playwright.sync_api import sync_playwright
with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--disable-dev-shm-usage'])
    ctx = br.new_context(viewport={'width': 390, 'height': 844}, accept_downloads=True,
                         geolocation={'latitude': 39.9, 'longitude': 116.4}, permissions=['geolocation'])
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    dl_urls = []
    pg.on('download', lambda d: dl_urls.append(d.url))
    ctx.on('download', lambda d: dl_urls.append(d.url))   # target=_blank 的新页面也要收
    pg.goto(B + '/', wait_until='domcontentloaded'); pg.wait_for_timeout(1300)
    try:
        pg.wait_for_selector('#lg-go', state='visible', timeout=5000); pg.click('#lg-go'); pg.wait_for_timeout(500)
    except Exception: pass
    pg.wait_for_timeout(300)
    for _ in range(3):
        for x in pg.query_selector_all('#modal-root button'):
            if '知道了' in (x.inner_text() or ''): x.click(); pg.wait_for_timeout(100); break

    # 进好友空间（连击我的 UID 5 次 + 4 位暗号）
    pg.click('#tabbar .tab[data-p="me"]'); pg.wait_for_timeout(180)
    for _ in range(5): pg.click('#me-uid'); pg.wait_for_timeout(65)
    pg.wait_for_timeout(400)
    if pg.evaluate("()=>!!document.getElementById('s-dots')"):
        pg.evaluate("()=>{const e=document.getElementById('pinpad');e.value='1234';e.dispatchEvent(new Event('input',{bubbles:true}));}")
        pg.wait_for_timeout(650)
    ok('F1 已进入好友空间', pg.evaluate("()=>!!document.getElementById('secret-root')"))
    ok('F2 未输 6688 时没有任何导出入口',
       not pg.evaluate("()=>/导出全部数据/.test(document.body.innerText)"))

    # 连击标题 8 次 → 输 6688
    for _ in range(8):
        pg.click('#secret-root .shead .t'); pg.wait_for_timeout(65)
    pg.wait_for_timeout(300)
    pg.evaluate("""()=>{const e=document.querySelector('#modal-root .modal:last-of-type #m-in')||document.querySelector('#m-in');
      if(e){e.value='6688';e.dispatchEvent(new Event('input',{bubbles:true}));}}""")
    pg.wait_for_timeout(200)
    btn = pg.query_selector('#modal-root button[data-a="1"]')
    if btn: btn.click()
    pg.wait_for_timeout(550)
    ok('F3 输对 6688 后面板出现「⬇ 导出全部数据」',
       pg.evaluate("()=>!!document.getElementById('op-export')") and
       pg.evaluate("()=>/导出全部数据/.test(document.body.innerText)"))

    # 点按钮 → 密码框
    pg.click('#op-export'); pg.wait_for_timeout(350)
    ok('F4 点按钮弹出密码框', pg.evaluate("()=>!!document.getElementById('export-modal')"))
    ok('F5 密码框确实是 password',
       pg.evaluate("()=>{const e=document.querySelector('#ex-key');return !!e && e.type==='password'}"))
    ok('F6 密码框里没有预填密码',
       pg.evaluate("()=>{const e=document.querySelector('#ex-key');return !!e && e.value===''}"))

    # 错密码：不应该产生任何下载
    pg.evaluate("()=>{const e=document.querySelector('#ex-key');e.value='wrong';e.dispatchEvent(new Event('input',{bubbles:true}));}")
    pg.click('#ex-go'); pg.wait_for_timeout(900)
    ok('F7 错密码不产生下载', len(dl_urls) == 0, dl_urls)
    ok('F8 错密码有明确提示',
       pg.evaluate("()=>/密码不正确/.test(document.body.innerText)"),
       pg.evaluate("()=>document.body.innerText.slice(-120)"))
    ok('F9 错密码后导出弹窗仍在（可重试）',
       pg.evaluate("()=>!!document.getElementById('export-modal')"))

    # 对密码：真点击 → 页面内记录 App.saveToDevice 的真实调用 → 用该 URL 真下载一次
    pg.evaluate("""()=>{window.__expSave=[];var o=App.saveToDevice;
      App.saveToDevice=function(u,n){window.__expSave.push({u:String(u),n:String(n)});return o(u,n);};}""")
    pg.evaluate("()=>{const e=document.querySelector('#ex-key');e.value='zyt';e.dispatchEvent(new Event('input',{bubbles:true}));}")
    n_before = len(dl_urls)
    pg.click('#ex-go'); pg.wait_for_timeout(1800)
    saved = pg.evaluate("()=>window.__expSave||[]")
    ok('F10 真点击后确实调用了保存（App.saveToDevice）', len(saved) == 1, saved)
    uu = saved[0]['u'] if saved else ''
    ok('F11 保存 URL 只有票据、不含明文密码', 'ticket=' in uu and 'zyt' not in uu, uu[:140])
    ok('F11b 文件名是 ddz-all.tar.gz', bool(saved and saved[0]['n'] == 'ddz-all.tar.gz'),
       saved[0]['n'] if saved else '')
    if uu:
        # fallbackSave 的 <a download target=_blank> 已让浏览器真实兑掉这张票据，
        # headless Chromium 不把它算成 download 事件，所以用「二次请求必 403」来证明
        # 浏览器确实请求过、且票据一次性生效。
        try:
            with urllib.request.urlopen(uu, timeout=20) as f:
                f.read(); twice = f.status
        except urllib.error.HTTPError as e:
            twice = e.code
        except Exception as e:
            twice = str(e)[:60]
        ok('F11c 浏览器已真实兑票（同一 URL 二次请求被一次性票据拒绝）', twice == 403, twice)
        # 再拿一张新票据，按前端生成的完全相同的 URL 形式下载，验证包内容完整
        st5, _, b5 = req('/api/export/prepare', {'token': TOK, 'key': 'zyt'}, 'POST')
        u2 = B + '/api/export/all?ticket=' + json.loads(b5).get('ticket', '')
        try:
            with urllib.request.urlopen(u2, timeout=25) as f:
                raw = f.read()
            tf = tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz')
            names = tf.getnames(); tf.close()
            ok('F11d 前端那种 URL 真能下到含收藏+位置的完整包',
               len(raw) > 200 and any('/favorites/' in n for n in names) and any('/locations/' in n for n in names),
               'bytes=%d' % len(raw))
        except Exception as e:
            ok('F11d 前端那种 URL 真能下到含收藏+位置的完整包', False, str(e)[:140])
    print('   （浏览器 download 事件数：%d，页面内保存调用数：%d）' % (len(dl_urls) - n_before, len(saved)))
    ok('F12 导出后弹窗已关闭', not pg.evaluate("()=>!!document.getElementById('export-modal')"))

    # 再输一次 6688 关掉开关 → 导出入口全部消失
    # 先关掉 owner 面板（它是全屏 modal，会挡住标题连击），这是真实用户路径
    cl = pg.query_selector('#op-close')
    if cl: cl.click(); pg.wait_for_timeout(250)
    for _ in range(8):
        pg.click('#secret-root .shead .t'); pg.wait_for_timeout(65)
    pg.wait_for_timeout(300)
    pg.evaluate("""()=>{const e=document.querySelector('#m-in');if(e){e.value='6688';e.dispatchEvent(new Event('input',{bubbles:true}));}}""")
    btn2 = pg.query_selector('#modal-root button[data-a="1"]')
    if btn2: btn2.click()
    pg.wait_for_timeout(600)
    ok('F13 关掉 6688 后导出按钮与弹窗都消失',
       not pg.evaluate("()=>/导出全部数据/.test(document.body.innerText)") and
       not pg.evaluate("()=>!!document.getElementById('export-modal')") and
       not pg.evaluate("()=>!!document.getElementById('op-export')"))
    ok('F14 全程无 JS 异常', len(errs) == 0, errs[:2])
    br.close()

print('\n=== v121 第七轮「软件内导出」专项: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    for x in F: print('  -', x)
sys.exit(1 if F else 0)
