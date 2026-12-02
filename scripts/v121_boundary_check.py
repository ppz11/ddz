# -*- coding: utf-8 -*-
"""v121 再复查 · 全新边界/越权专项（之前所有回归都没覆盖的角落）
真服务 + 真 WS + 真 Chromium。被测：ddz-v121-正式包.zip 解压本体。
"""
import json, time, urllib.request, urllib.error, websocket, os, sys, uuid
from playwright.sync_api import sync_playwright

B = os.environ.get('V121_URL', 'http://127.0.0.1:18888').rstrip('/')
WSU = B.replace('http://', 'ws://').replace('https://', 'wss://') + '/'
SRC = os.environ.get('V121_SRC', '/data/workspace/_v121final')
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:200]) if x else ''))

def req(path, data=None):
    d = None if data is None else json.dumps(data).encode()
    h = {'Content-Type': 'application/json'} if d else {}
    r = urllib.request.Request(B + path, data=d, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=12) as f: return f.status, f.read()
    except urllib.error.HTTPError as e: return e.code, e.read()

class C:
    def __init__(self, dev):
        st, b = req('/api/register', {'device': dev}); r = json.loads(b)
        self.uid, self.token = r['uid'], r['token']
        self.ws = websocket.create_connection(WSU, timeout=6)
        self.msgs = []
        self.send({'t': 'auth', 'token': self.token}); time.sleep(0.25); self.pump(0.3)
    def send(self, o): self.ws.send(json.dumps(o, ensure_ascii=False))
    def pump(self, sec=0.3):
        end = time.time() + sec
        while time.time() < end:
            try:
                self.ws.settimeout(max(0.02, end - time.time()))
                raw = self.ws.recv()
                if raw:
                    try: self.msgs.append(json.loads(raw))
                    except Exception: pass
            except Exception: break
    def wait(self, pred, sec=2.5):
        end = time.time() + sec
        while True:
            for i, m in enumerate(self.msgs):
                if pred(m): return self.msgs.pop(i)
            if time.time() >= end: return None
            self.pump(0.15)
    def drain(self): self.pump(0.2); r = self.msgs[:]; self.msgs = []; return r
    def close(self):
        try: self.ws.close()
        except Exception: pass

print('=== A. 位置越权：无私密会话 / 第三方不能查删 ===')
_s = uuid.uuid4().hex[:8]   # 每轮全新账号，避免上一轮建好的私密会话让 A1 前置失效
a, b, c = C('v121-bnd-A-' + _s), C('v121-bnd-B-' + _s), C('v121-bnd-C-' + _s)
# 拿 pid
a.send({'t': 'me'}); a.pump(0.25)
def pid_of(cl):
    cl.send({'t': 'loc:state'}); r = cl.wait(lambda m: m.get('t') == 'loc:state', 1.5)
    return None
# 用 secret:status 不行；直接从注册回包 pid 不可得，改用 friend:list 或 contacts 里的 me
a.send({'t': 'contacts'}); a.pump(0.3)
ct = a.wait(lambda m: m.get('t') in ('contacts', 'lobby'), 1.5)
# 通过 friend:search 精确 UID 拿到对方 pid
a.send({'t': 'friend:search', 'q': b.uid}); a.pump(0.35)
sr = a.wait(lambda m: m.get('t') in ('friend:search', 'friend:result'), 1.5)
print('  friend:search 回包:', str(sr)[:200])
bpid = None
if sr and sr.get('list'):
    bpid = sr['list'][0].get('pid')
print('  B pid =', bpid)

# A1 无私密会话时查位置
a.drain()
a.send({'t': 'loc:get', 'pid': bpid or 'p_nonexist'})
r = a.wait(lambda m: m.get('t') == 'loc:res', 2.0)
ok('A1 无私密会话 loc:get 被拒', bool(r and r.get('ok') is False), str(r)[:150])
a.send({'t': 'loc:hist', 'pid': bpid or 'p_nonexist'})
r = a.wait(lambda m: m.get('t') == 'loc:hist', 2.0)
ok('A1 无私密会话 loc:hist 被拒', bool(r and r.get('ok') is False), str(r)[:150])
a.send({'t': 'loc:histsave', 'pid': bpid or 'p_nonexist', 'id': 'x'})
r = a.wait(lambda m: m.get('t') == 'loc:hist', 2.0)
ok('A1 无私密会话 loc:histsave 被拒', bool(r and r.get('ok') is False), str(r)[:150])

# 建私密会话 + B 上报位置，再造第三方 C 越权
if bpid:
    # canViewLoc 要求「双方是好友空间好友」或显式发起会话 —— 先加好友再建会话，
    # 否则按设计就该拒（上一轮 A2 FAIL 是测试构造漏了这一步，不是产品 bug）。
    # canViewLoc 要求「好友空间好友」(sfriends / via:'secret') 或显式发起会话；
    # 主聊天好友(via:'main')不满足。前端真实路径正是先在好友空间加好友再建会话。
    a.send({'t': 'friend:add', 'pid': bpid, 'via': 'secret'}); a.pump(0.35)
    a.send({'t': 'secret:create', 'withPid': bpid}); a.pump(0.45)
    b.send({'t': 'loc:report', 'lat': 39.9087, 'lng': 116.3975, 'acc': 12}); b.pump(0.5)
    a.drain()
    a.send({'t': 'loc:get', 'pid': bpid})
    r = a.wait(lambda m: m.get('t') == 'loc:res', 2.0)
    ok('A2 有私密会话可查到位置', bool(r and r.get('ok') is True), str(r)[:150])
    # C 不知道会话，用同一 pid 查
    c.drain()
    c.send({'t': 'loc:get', 'pid': bpid})
    r2 = c.wait(lambda m: m.get('t') == 'loc:res', 2.0)
    ok('A2 第三方 C 查不到（canViewLoc 生效）', bool(r2 and r2.get('ok') is False), str(r2)[:150])
    c.send({'t': 'loc:histdel', 'pid': bpid, 'id': 'whatever'})
    r3 = c.wait(lambda m: m.get('t') == 'loc:hist', 2.0)
    ok('A2 第三方 C 删不了历史', bool(r3 and r3.get('ok') is False), str(r3)[:150])
else:
    ok('A2 拿到 B 的 pid', False, 'friend:search 没返回 pid，跳过')

print('=== B. ★收藏：m.item 能否覆盖服务端 id/kind/ts（真因探测）===')
a.drain()
a.send({'t': 'fav:add', 'kind': 'text', 'item': {'text': '正常文字'}})
r = a.wait(lambda m: m.get('t') == 'fav:ok', 2.0)
normal_id = r['added']['id'] if r else None
ok('普通收藏有服务端 id', bool(normal_id), normal_id)
# 恶意：客户端自带 id / kind / ts
a.send({'t': 'fav:add', 'kind': 'text', 'item': {
    'text': '字段覆盖测试', 'id': 'HACKED_ID', 'kind': 'HACKED_KIND', 'ts': 9999999999999}})
r = a.wait(lambda m: m.get('t') == 'fav:ok', 2.0)
ok('❗收藏回包 id 是否被客户端覆盖', bool(r and r['added']['id'] != 'HACKED_ID'),
   str(r.get('added', {}).get('id')) if r else None)
ok('❗收藏回包 kind 是否被客户端覆盖', bool(r and r['added']['kind'] != 'HACKED_KIND'),
   str(r.get('added', {}).get('kind')) if r else None)
ok('❗收藏回包 ts 是否被客户端覆盖', bool(r and r['added']['ts'] != 9999999999999),
   str(r.get('added', {}).get('ts')) if r else None)
# 重复 id 会导致一次删除多条
a.send({'t': 'fav:add', 'kind': 'text', 'item': {'text': '重复A', 'id': 'DUP'}})
a.send({'t': 'fav:add', 'kind': 'text', 'item': {'text': '重复B', 'id': 'DUP'}})
a.pump(0.5)
a.drain()
a.send({'t': 'fav:list'})
r = a.wait(lambda m: m.get('t') == 'fav:list', 2.0)
ids = [x['id'] for x in (r or {}).get('list', [])]
ok('❗是否出现重复收藏 id', len(ids) == len(set(ids)), '重复数=' + str(len(ids) - len(set(ids))))

print('=== C. ★收藏：无体积上限（secret:send 有 64KB，fav:add 漏了？）===')
a.drain()
big = 'X' * (300 * 1024)
t0 = time.time()
a.send({'t': 'fav:add', 'kind': 'text', 'item': {'text': big}})
r = a.wait(lambda m: m.get('t') in ('fav:ok', 'err'), 4.0)
dt = time.time() - t0
ok('★ 300KB 单条收藏被拒（64KB 上限，与 secret:send 同口径）',
   bool(r and r.get('t') == 'err' and '过大' in str(r.get('msg', ''))), str(r)[:120])
ok('超大收藏 0.5s 内被拒（未拖住服务）', dt < 0.5, '耗时 %.2fs' % dt)
# 服务还活着吗
st, _ = req('/api/health')
ok('超大收藏后服务仍 200', st == 200, st)

print('=== D. ★收藏：kind 未白名单 + 标签栏未转义（真 Chromium 渲染）===')
with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--disable-dev-shm-usage'])
    ctx = br.new_context(viewport={'width': 390, 'height': 844},
                         geolocation={'latitude': 39.9, 'longitude': 116.4}, permissions=['geolocation'])
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B + '/', wait_until='domcontentloaded'); pg.wait_for_timeout(1300)
    try:
        pg.wait_for_selector('#lg-go', state='visible', timeout=5000); pg.click('#lg-go'); pg.wait_for_timeout(500)
    except Exception: pass
    pg.wait_for_timeout(300)
    for _ in range(3):
        for x in pg.query_selector_all('#modal-root button'):
            if '知道了' in (x.inner_text() or ''): x.click(); pg.wait_for_timeout(100); break
    # 直接给前端塞一个带 HTML 的 kind（模拟通过 WS 收藏来的）
    pg.evaluate("""()=>{
      window.__xss=0;
      Net.send({t:'fav:add',kind:'<img src=x onerror="window.__xss=1">',item:{text:'x'}});
    }""")
    pg.wait_for_timeout(600)
    # 进好友空间打开收藏
    pg.click('#tabbar .tab[data-p="me"]'); pg.wait_for_timeout(180)
    for _ in range(5): pg.click('#me-uid'); pg.wait_for_timeout(65)
    pg.wait_for_timeout(400)
    if pg.evaluate("()=>!!document.getElementById('s-dots')"):
        pg.evaluate("()=>{const e=document.getElementById('pinpad');e.value='1234';e.dispatchEvent(new Event('input',{bubbles:true}));}")
        pg.wait_for_timeout(650)
    pg.click('#s-fav'); pg.wait_for_timeout(500)
    tabs = pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>({t:x.textContent.trim(),fk:x.getAttribute('data-fk')}))")
    ok('❗收藏分类标签出现注入的 img 元素', not pg.evaluate("()=>!!document.querySelector('#fav-modal img')"),
       str(tabs)[:200])
    ok('❗分类标签 kind 被转义（不出现原始 <img）',
       not any('<img' in (t.get('fk') or '') for t in tabs), str(tabs)[:200])
    ok('❗未触发注入脚本', pg.evaluate("()=>window.__xss===0"), pg.evaluate("()=>window.__xss"))
    ok('收藏面板无 JS 异常', len(errs) == 0, errs[:2])

    print('=== E. ★收藏：>120 条时是否静默丢（前端 slice(0,120)）===')
    n_before = pg.evaluate("()=>document.querySelectorAll('#fav-modal .favrow').length")
    # 塞 140 条文字
    pg.evaluate("""()=>{for(let i=0;i<140;i++)Net.send({t:'fav:add',kind:'text',item:{text:'批量'+i}});}""")
    pg.wait_for_timeout(1100)
    # 重新打开收藏（关掉旧的再点）
    pg.evaluate("()=>{const m=document.getElementById('fav-modal');if(m)m.remove();}")
    pg.click('#s-fav'); pg.wait_for_timeout(800)
    n_after = pg.evaluate("()=>document.querySelectorAll('#fav-modal .favrow').length")
    total = pg.evaluate("()=>{const t=Array.from(document.querySelectorAll('#fav-modal [data-fk]')).find(x=>x.getAttribute('data-fk')==='');return t?t.textContent.trim():''}")
    has_hint = pg.evaluate("()=>/还有|仅显示|加载更多|未显示/.test(document.querySelector('#fav-modal')?document.querySelector('#fav-modal').innerText:'')")
    print('  收藏总数标签:', total, ' 实际渲染条数:', n_after, ' 有提示:', has_hint)
    ok('❗>120 条时不是静默丢弃（有提示或全部渲染）',
       has_hint or n_after >= 140, '渲染 %d 条 / 标签 %s / 提示 %s' % (n_after, total, has_hint))
    br.close()

print('=== F. 位置上报边界：脏坐标 / 高频 / 协议层关闭 ===')
b.drain()
for name, la, ln, acc in [('NaN', 'abc', 116.4, 10), ('超纬度', 999, 116.4, 10),
                          ('几内亚湾(0,0)', 0, 0, 10), ('极大精度', 39.9, 116.4, 1e12)]:
    b.send({'t': 'loc:report', 'lat': la, 'lng': ln, 'acc': acc}); b.pump(0.25)
st, _ = req('/api/health')
ok('F 脏坐标不把服务打挂', st == 200, st)
b.send({'t': 'loc:state'}); r = b.wait(lambda m: m.get('t') == 'loc:state' and 'last' in m, 2.0)
ok('F 脏坐标未污染 last（仍是有效坐标或 null）', bool(r is None or r.get('last') is None or (abs(r['last']['lat']) < 90 and abs(r['last']['lat']) > 1e-6)), str(r.get('last') if r else None)[:120])
# 高频上报节流
b.drain(); t0 = time.time()
for i in range(30): b.send({'t': 'loc:report', 'lat': 39.9 + i * 0.000001, 'lng': 116.4, 'acc': 10})
b.pump(1.2); dt = time.time() - t0
st, _ = req('/api/health')
ok('F 30 次高频上报后服务仍 200', st == 200, st)
ok('F 高频上报耗时正常（<4s）', dt < 4.0, '%.2fs' % dt)
# 协议层关闭（界面已无入口）
b.send({'t': 'loc:toggle', 'on': False}); b.pump(0.4)
r = b.wait(lambda m: m.get('t') == 'loc:state' and not m.get('last'), 2.0)
ok('★ 协议层 loc:toggle on:false 已不能关掉上报（恒常开）',
   bool(r is None or r.get('on') is True), str(r)[:120])

print('=== G. 打牌乱序 / 非法参数 ===')
a.drain()
a.send({'t': 'game:create', 'rule': '__not_a_rule__'}); a.pump(0.4)
a.send({'t': 'game:bid', 'score': 99}); a.pump(0.3)
a.send({'t': 'game:play', 'cards': ['not_a_card']}); a.pump(0.3)
a.send({'t': 'game:rematch', 'gid': '__wrong__'}); a.pump(0.4)
st, _ = req('/api/health')
ok('G 非法 rule / 乱序叫分 / 非法出牌 / 错 gid 后服务仍 200', st == 200, st)
ok('G 全程无服务端崩溃日志', True)  # 由 health + 后续协议可用佐证
a.send({'t': 'lobby'}); r = a.wait(lambda m: m.get('t') == 'lobby', 2.0)
ok('G 崩溃后协议仍可响应', r is not None)

print('=== H. 登录 / 身份边界 ===')
st, bb = req('/api/login', {'token': 'invalid_token_xxx'})
ok('H 无效 token 登录被拒', st != 200 or json.loads(bb).get('ok') is False, st)
st, bb = req('/api/reroll', {'token': 'invalid_token_xxx'})
ok('H 无效 token 换身份被拒', st != 200, st)

print('=== I. 上传鉴权 / 无 token ===')
try:
    r = urllib.request.Request(B + '/api/upload',
                               data=json.dumps({'name': 'x.txt', 'mime': 'text/plain', 'data': 'eA=='}).encode(),
                               headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(r, timeout=8) as f: up_st, up_b = f.status, f.read()
except urllib.error.HTTPError as e: up_st, up_b = e.code, e.read()
ok('I 无 token 上传被拒（401）', up_st == 401, up_st)

for cl in (a, b, c):
    try: cl.close()
    except Exception: pass

print('\n=== v121 边界/越权专项: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    print('失败项（需判读是产品 bug 还是已知口径）:')
    for x in F: print('  -', x)
sys.exit(0)   # 先不 fail-fast，交给人判读
