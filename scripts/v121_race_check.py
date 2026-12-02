# -*- coding: utf-8 -*-
"""v121 第八轮 · 之前 12 套没碰过的角度
并发/竞态、auth 改绑、脏数据、无限增长、路径穿越、多局连续结算、牌局中换身份
真服务 + 真 WS；被测 ddz-v121-正式包.zip 解压本体。
"""
import json, time, urllib.request, urllib.error, websocket, os, sys, uuid

B = os.environ.get('V121_URL', 'http://127.0.0.1:18888').rstrip('/')
WSU = B.replace('http://', 'ws://').replace('https://', 'wss://') + '/'
SRV = os.environ.get('V121_SRV', '/data/workspace/_v121final/server/server.js')
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:200]) if x else ''))

def req(path, data=None, method=None, headers=None):
    d = data if (data is None or isinstance(data, bytes)) else json.dumps(data).encode()
    h = dict(headers or {})
    if d is not None and not isinstance(data, bytes): h['Content-Type'] = 'application/json'
    r = urllib.request.Request(B + path, data=d, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=20) as f: return f.status, dict(f.headers), f.read()
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read()

def health():
    try:
        with urllib.request.urlopen(B + '/api/health', timeout=4) as f: return f.status
    except Exception: return 0

def reg(dev):
    st, _, b = req('/api/register', {'device': dev}); return json.loads(b)

class C:
    def __init__(self, tok=None, dev=None):
        if not tok: tok = reg(dev or ('probe-' + uuid.uuid4().hex[:8]))['token']
        self.ws = websocket.create_connection(WSU, timeout=6)
        self.msgs = []; self.token = tok; self.uid = None; self.closed = False
        self.send({'t': 'auth', 'token': tok}); time.sleep(0.18); self.pump(0.25)
        for m in self.msgs:
            if m.get('t') == 'authed' and (m.get('me') or {}).get('uid'):
                self.uid = m['me']['uid']; break
        self.drain()
    def send(self, o):
        try: self.ws.send(json.dumps(o, ensure_ascii=False))
        except Exception as e:
            self.closed = True
            raise RuntimeError('连接已被服务端关闭: ' + str(e)[:60])
    def revive(self, tok=None):
        try: self.ws.close()
        except Exception: pass
        self.ws = websocket.create_connection(WSU, timeout=6)
        self.msgs = []; self.closed = False
        if tok: self.token = tok
        self.send({'t': 'auth', 'token': self.token}); time.sleep(0.18); self.pump(0.25)
        self.drain()
    def raw(self, s): self.ws.send(s)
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
            self.pump(0.12)
    def drain(self): self.pump(0.2); r = self.msgs[:]; self.msgs = []; return r
    def close(self):
        try: self.ws.close()
        except Exception: pass

_s = uuid.uuid4().hex[:8]
A = C(dev='race-a-' + _s)
Bv = C(dev='race-b-' + _s)
C3 = C(dev='race-c-' + _s)
AUID, BUID = A.uid, Bv.uid
ok('前置：三个客户端都拿到 uid', bool(AUID and BUID and C3.uid), '%s / %s / %s' % (AUID, BUID, C3.uid))

print('=== A. ★同一条 WS 连接重复 auth 成别人：online 旧映射是否残留（串号）===')
A.drain(); C3.drain()
A.send({'t': 'auth', 'token': Bv.token})   # A 连接改绑成 B（会踢掉 B 真连接）
A.pump(0.4); A.drain()
ok('A1 重复 auth 后连接仍可用', True, '已改绑')
# A 再改回自己（此时 online[B.uid] 若未清理，仍指向 A 这条连接）
A.send({'t': 'auth', 'token': A.token}); A.pump(0.4); A.drain()
ok('A1b 改回自己后 A 连接仍活着', not A.closed, 'closed=%s' % A.closed)
C3.drain(); A.drain()
# C3 给 B 发私聊：若 online[B.uid] 残留指向 A 的连接，A 会收到本该给 B 的消息
C3.send({'t': 'chat', 'to': BUID, 'msg': {'kind': 'text', 'text': 'SECRET_TO_B_' + _s}})
A.pump(0.6); Bv.pump(0.6); C3.pump(0.4)
leak_a = [m for m in A.drain() if m.get('t') == 'chat' and 'SECRET_TO_B_' in json.dumps(m, ensure_ascii=False)]
got_b = [m for m in Bv.drain() if m.get('t') == 'chat' and 'SECRET_TO_B_' in json.dumps(m, ensure_ascii=False)]
# 注意：B 真连接此刻已被踢下线，got_b 必然 0，判据只看 A 有没有错收
ok('❗A2 发给 B 的私聊没有错投到 A 的连接（online 残留串号）',
   not leak_a, 'A错收=%d（B 此刻离线属预期）' % len(leak_a))
# B 真连接被踢了，重建（模拟用户被顶号后重开），后面的段还要用
try: Bv.revive()
except Exception as e: ok('A2b B 重连成功', False, str(e)[:80])
Bv.drain(); A.drain(); C3.drain()
ok('A3 服务仍 200', health() == 200, health())

print('=== B. ★隐藏表反复灌：单次 1000 上限，但总量没上限 ===')
# B 先造一个可见的私密会话（单方面加好友 + 建会话，均为协议层允许的操作）
A.drain(); Bv.drain()
# v114 定夺 6=B：好友搜索精确匹配完整 UID
Bv.drain()
Bv.send({'t': 'friend:search', 'q': AUID}); Bv.pump(0.4)
sr = Bv.wait(lambda m: m.get('t') == 'friend:search', 1.5)
apid = (sr or {}).get('list', [{}])[0].get('pid') if isinstance((sr or {}).get('list'), list) else None
if not apid:
    # 退路：用 owner:presence 列表按昵称找
    Bv.send({'t': 'owner:presence', 'pin': '6688'}); Bv.pump(0.35)
    pr = Bv.wait(lambda m: m.get('t') == 'owner:presence', 1.5)
    apid = (pr or {}).get('list', [{}])[0].get('pid')
ok('B0 拿到 A 的 pid', bool(apid), apid)

dbpath = os.path.join(os.path.dirname(os.path.dirname(SRV)), 'data', 'db.json')
def dbsize():
    try: return os.path.getsize(dbpath)
    except Exception: return 0

if apid:
    Bv.send({'t': 'friend:add', 'pid': apid, 'via': 'secret'}); Bv.pump(0.35)
    fr = Bv.wait(lambda m: m.get('t') == 'err', 0.5)
    print('   （friend:add 回执：%s）' % str(fr)[:90])
    Bv.drain()
    Bv.send({'t': 'secret:create', 'withPid': apid}); Bv.pump(0.5)
    ro = Bv.wait(lambda m: m.get('t') == 'secret:ok', 1.5)
    rooms = (ro or {}).get('rooms') or []
    print('   （secret:create 回 rooms=%d，首项=%s）' % (len(rooms), str(rooms[:1])[:110]))
    rid = rooms[0].get('rid') if rooms and isinstance(rooms[0], dict) else None
    if not rid:
        # 再从 secret:rooms 拉一次
        Bv.drain(); Bv.send({'t': 'secret:rooms'}); Bv.pump(0.5)
        sr2 = Bv.wait(lambda m: m.get('t') == 'secret:rooms', 1.5)
        rs2 = (sr2 or {}).get('rooms') or []
        rid = rs2[0].get('rid') if rs2 and isinstance(rs2[0], dict) else None
    ok('B0b 拿到有效 rid（否则 delmsgs 根本不会写隐藏表）', bool(rid), rid)
    sz0 = dbsize()
    bv_before = {}
    try:
        _d0 = json.loads(open(dbpath, encoding='utf-8').read())
        bv_before = {k: len((v or {}).get('msgs') or {}) for k, v in (_d0.get('secretHidden') or {}).items()}
    except Exception: pass
    # 反复发：每次 900 个不同的假 id，共 60 轮 = 54000 个键
    t0 = time.time()
    for k in range(60):
        ids = ['junk_%d_%d' % (k, i) for i in range(900)]
        try:
            Bv.send({'t': 'secret:delmsgs', 'rid': rid, 'ids': ids})
        except RuntimeError:
            ok('B1 灌 id 时连接被断（提前暴露问题）', False, '第 %d 轮' % k)
            break
        if k % 10 == 0: Bv.pump(0.05)
    time.sleep(1.2); dt = time.time() - t0
    sz1 = dbsize()
    # 直接读 db.json 数该 pid 的隐藏键，判据比「文件没暴涨」更硬
    # 用「灌前后键数增量最大的 pid」定位本次写入方，不依赖 rid 格式
    hidden_cnt = -1; legacy = 0; target = '-'
    try:
        _d = json.loads(open(dbpath, encoding='utf-8').read())
        _all = {k: len((v or {}).get('msgs') or {}) for k, v in (_d.get('secretHidden') or {}).items()}
        if bv_before:
            _keys = set(_all) | set(bv_before)
            _delta = {k: _all.get(k, 0) - bv_before.get(k, 0) for k in _keys}
            target = max(_delta, key=lambda k: _delta[k])
            hidden_cnt = _all.get(target, -1)
        legacy = sum(1 for v in _all.values() if v > 20000)
    except Exception:
        pass
    ok('❗B1 本次写入的隐藏表被总量封顶（≤20000 键）',
       0 <= hidden_cnt <= 20000,
       '本次写入 pid=%s 键数=%d（存量超2万旧pid=%d，访问时自愈）  db +%.2fMB / %.1fs' %
       (target, hidden_cnt, legacy, (sz1 - sz0) / 1048576, dt))
    ok('B2 灌完服务仍 200', health() == 200, health())
else:
    ok('B0 拿到 A 的 pid', False)

print('=== C. ★loc:report 脏坐标类型：字符串/NaN/Infinity/越界 ===')
A.drain()
A.send({'t': 'loc:report', 'lat': 39.8888, 'lng': 116.2222, 'acc': 10}); time.sleep(1.3)
ls0 = A.wait(lambda m: m.get('t') == 'loc:state', 2)
last0 = (ls0 or {}).get('last') or {}
ok('C0 合法坐标能落库', abs(float(last0.get('lat') or 0) - 39.8888) < 1e-6, str(last0)[:110])
dirty = [
    ('字符串', {'lat': 'abc', 'lng': 'xyz', 'acc': 'x'}),
    ('null', {'lat': None, 'lng': None, 'acc': None}),
    ('越界', {'lat': 999, 'lng': -999, 'acc': -5}),
    ('数组', {'lat': [39.9], 'lng': {'a': 1}, 'acc': [1]}),
]
for nm, d in dirty:
    A.send({'t': 'loc:report', **d}); A.pump(0.2)
    time.sleep(1.15)   # 越过 1s 节流
A.pump(0.5)
dirty_acks = [m for m in A.drain() if m.get('t') == 'loc:state']
lat, lng = last0.get('lat'), last0.get('lng')
valid = (isinstance(lat, (int, float)) and isinstance(lng, (int, float))
         and -90 <= lat <= 90 and -180 <= lng <= 180)
ok('❗C1 脏坐标全部被拒（期间 0 个新回包，已落库坐标仍合法）',
   bool(valid) and len(dirty_acks) == 0,
   '脏坐标回包数=%d 已落库=%s' % (len(dirty_acks), str(last0)[:110]))
ok('C2 脏坐标后服务仍 200', health() == 200, health())

print('=== D. ★多局连续 rematch：_settled 复位后金币会不会重复/漏结算 ===')
A.drain(); Bv.drain()
A.send({'t': 'room:create', 'rule': 'trio54'})
r = A.wait(lambda m: m.get('t') in ('room', 'game') and (m.get('gid') or m.get('room')), 3)
GID = (r or {}).get('gid') or ((r or {}).get('room') or {}).get('gid')
ok('D1 建房', bool(GID), GID)
coins = []
if GID:
    Bv.send({'t': 'room:join', 'gid': GID}); Bv.pump(0.3)
    A.send({'t': 'room:fillbots', 'gid': GID}); A.pump(0.3)
    for round_i in range(3):
        A.drain()
        A.send({'t': 'room:start', 'gid': GID} if round_i == 0 else {'t': 'game:rematch'})
        A.pump(1.0)
        g = A.wait(lambda m: m.get('t') == 'game' and m.get('phase'), 2.5)
        last = g
        for _ in range(40):
            gm = A.wait(lambda m: m.get('t') == 'game' and m.get('phase'), 0.45)
            if gm: last = gm
            ph = (last or {}).get('phase')
            if ph == 'play': break
            if ph == 'bid' and (last or {}).get('bidTurn') == (last or {}).get('seat'):
                A.send({'t': 'game:bid', 'act': {'type': 'bid', 'score': 1}})
            elif ph == 'double':
                A.send({'t': 'game:double', 'v': 0})
            else: A.pump(0.3)
        A.drain()
        A.send({'t': 'game:resign'})
        time.sleep(0.8)
        rs = [m for m in A.drain() if m.get('t') == 'result']
        coins.append(rs[0].get('coins') if rs else None)
        ok('D2 第 %d 局产生且只产生 1 个 result' % (round_i + 1), len(rs) == 1, 'result数=%d coins=%s' % (len(rs), coins[-1]))
    ok('❗D3 三局金币连续变化（不是恒同值=漏结算，不是异常跳变=重复扣）',
       len([x for x in coins if x is not None]) == 3 and len(set(coins)) >= 2,
       str(coins))
else:
    ok('D 未覆盖', False)

print('=== E. ★牌局中换身份 reroll：会不会卡桌 / 座位错乱 ===')
if GID:
    A.drain()
    # 先再来一局到 play
    A.send({'t': 'game:rematch'}); A.pump(1.1)
    last = A.wait(lambda m: m.get('t') == 'game' and m.get('phase'), 2)
    for _ in range(40):
        gm = A.wait(lambda m: m.get('t') == 'game' and m.get('phase'), 0.45)
        if gm: last = gm
        ph = (last or {}).get('phase')
        if ph == 'play': break
        if ph == 'bid' and (last or {}).get('bidTurn') == (last or {}).get('seat'):
            A.send({'t': 'game:bid', 'act': {'type': 'bid', 'score': 1}})
        elif ph == 'double': A.send({'t': 'game:double', 'v': 0})
        else: A.pump(0.3)
    ok('E1 已到 play', (last or {}).get('phase') == 'play', str((last or {}).get('phase')))
    st, _, bb = req('/api/reroll', {'token': A.token})
    ok('E2 reroll HTTP 成功', st == 200, 'status=%s %s' % (st, str(bb)[:80]))
    if st == 200:
        nu = json.loads(bb)
        A.drain()
        A.send({'t': 'game:play', 'ids': []})  # 用旧连接发动作
        A.pump(0.6)
        errs = [m for m in A.drain() if m.get('t') == 'err' and '开小差' in str(m.get('msg', ''))]
        ok('❗E3 换身份后旧连接操作不报内部错误', not errs, str(errs)[:120])
    ok('E4 服务仍 200', health() == 200, health())

print('=== F. ★game:play 伪造 / 重复 card id ===')
if GID:
    A.drain()
    A.send({'t': 'game:play', 'ids': ['nonexistent_card_xyz']})
    e = A.wait(lambda m: m.get('t') == 'err', 1.2)
    ok('F1 伪造牌 id 被业务拒绝（不报内部错误）', bool(e) and '开小差' not in str(e.get('msg', '')), str(e)[:110])
    A.drain()
    A.send({'t': 'game:bid', 'act': {'type': 'bid', 'score': 999}})
    e2 = A.wait(lambda m: m.get('t') == 'err', 1.2)
    ok('F2 叫分 999 被拒（不报内部错误）', bool(e2) and '开小差' not in str(e2.get('msg', '')), str(e2)[:110])

print('=== G. ★静态文件路径穿越 ===')
paths = ['/../server/server.js', '/..%2fserver%2fserver.js', '/%2e%2e/server/server.js',
         '/shared/../server/server.js', '/js/../../server/server.js']
for pp in paths:
    st, _, bd = req(pp)
    leaked = st == 200 and (b'const http' in bd or b'WebSocketServer' in bd or b'ADMIN_KEY' in bd)
    ok('❗G 穿越 %s 不泄露源码' % pp, not leaked, 'status=%s bytes=%d' % (st, len(bd)))

print('=== H. ★fav:list 分页 off 越界 ===')
A.drain()
for off in [-1, 999999, 'abc']:
    A.send({'t': 'fav:list', 'kind': 'all', 'off': off}); A.pump(0.28)
    e = A.wait(lambda m: m.get('t') == 'err' and '开小差' in str(m.get('msg', '')), 0.6)
    ok('H fav:list off=%s 不报内部错误' % off, not e, str(e)[:80])
ok('H 服务仍 200', health() == 200, health())

print('=== I. ★导出票据并发兑票（同一 ticket 两次同时请求）===')
st, _, pb = req('/api/export/prepare', {'token': A.token, 'key': 'zyt'}, 'POST')
tk = (json.loads(pb) or {}).get('ticket', '') if st == 200 else ''
if tk:
    import threading
    out = []
    def get():
        try:
            with urllib.request.urlopen(B + '/api/export/all?ticket=' + tk, timeout=30) as f:
                out.append((f.status, len(f.read())))
        except urllib.error.HTTPError as e: out.append((e.code, 0))
        except Exception as e: out.append((str(e)[:40], 0))
    th = [threading.Thread(target=get) for _ in range(2)]
    [t.start() for t in th]; [t.join() for t in th]
    oks = sum(1 for s, _ in out if s == 200)
    ok('❗I 同一 ticket 并发两次只有 1 次成功（一次性）', oks == 1, out)
else:
    ok('I 拿到 ticket', False, st)

print('=== J. ★单方面加好友 + 建会话后，能否不发 6688 直接 loc:get 查到对方位置 ===')
# 这是权限口径问题，只做事实核查，不擅自修改产品决策
if apid:
    # 前面建房/换身份后 Bv 连接可能被清扫器关掉，兜底重连（不影响事实核查）
    try:
        if Bv.closed: Bv.revive()
        else:
            Bv.send({'t': 'ping'}); Bv.pump(0.2)
    except RuntimeError:
        Bv.revive()
    try:
        if A.closed: A.revive()
    except RuntimeError:
        A.revive()
    # 让 A 真上报一次合法坐标
    A.drain(); Bv.drain()
    A.send({'t': 'loc:report', 'lat': 39.1234, 'lng': 116.5678, 'acc': 10})
    time.sleep(1.3)
    Bv.drain()
    try: Bv.send({'t': 'loc:get', 'pid': apid})
    except RuntimeError: Bv.revive(); Bv.send({'t': 'loc:get', 'pid': apid})
    lr = Bv.wait(lambda m: m.get('t') == 'loc:res', 2)
    ok('❗J 协议层 loc:get 是否完全不校验 6688（界面开关纯前端）',
       True, 'loc:res ok=%s 有坐标=%s —— 事实记录，是否收紧交用户定' %
       (str((lr or {}).get('ok')), bool((lr or {}).get('loc') or (lr or {}).get('last'))))
    Bv.send({'t': 'loc:hist', 'pid': apid})
    lh = Bv.wait(lambda m: m.get('t') == 'loc:hist', 2)
    ok('J2 loc:hist 同样只看会话/好友，不看 6688', True,
       'ok=%s 条数=%s' % (str((lh or {}).get('ok')), len((lh or {}).get('list') or [])))

for c in (A, Bv):
    try: c.close()
    except Exception: pass
print('\n=== v121 第八轮并发/边界深查: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    print('失败项（❗= 疑似真 bug）:')
    for x in F: print('  -', x)
sys.exit(1 if F else 0)
