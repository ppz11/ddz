# -*- coding: utf-8 -*-
"""v121 第五轮深查 · 之前 9 套回归都没碰过的协议层角落
真服务 + 真 WS；被测 ddz-v121-正式包.zip 解压本体。
"""
import json, time, urllib.request, urllib.error, websocket, os, sys, uuid, subprocess, signal

B = os.environ.get('V121_URL', 'http://127.0.0.1:18888').rstrip('/')
WSU = B.replace('http://', 'ws://').replace('https://', 'wss://') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:190]) if x else ''))

def req(path, data=None, method=None, headers=None, raw=False):
    d = data if (data is None or isinstance(data, bytes)) else json.dumps(data).encode()
    h = dict(headers or {})
    if d is not None and not isinstance(data, bytes): h['Content-Type'] = 'application/json'
    r = urllib.request.Request(B + path, data=d, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=15) as f: return f.status, dict(f.headers), f.read()
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read()

def health():
    try:
        with urllib.request.urlopen(B + '/api/health', timeout=4) as f: return f.status
    except Exception: return 0

class C:
    def __init__(self, dev):
        st, _, b = req('/api/register', {'device': dev}); r = json.loads(b)
        self.uid, self.token = r['uid'], r['token']
        self.ws = websocket.create_connection(WSU, timeout=6)
        self.msgs = []
        self.send({'t': 'auth', 'token': self.token}); time.sleep(0.2); self.pump(0.25)
    def send(self, o): self.ws.send(json.dumps(o, ensure_ascii=False))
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
            self.pump(0.15)
    def drain(self): self.pump(0.2); r = self.msgs[:]; self.msgs = []; return r
    def close(self):
        try: self.ws.close()
        except Exception: pass

_s = uuid.uuid4().hex[:8]
a, b = C('v121-deep-A-' + _s), C('v121-deep-B-' + _s)

print('=== A. ★主聊天 case "chat" 没有体积上限（secret:send 有 64KB）===')
a.drain()
big = 'X' * (300 * 1024)
t0 = time.time()
a.send({'t': 'chat', 'to': b.uid, 'msg': {'kind': 'text', 'text': big}})
r = a.wait(lambda m: m.get('t') in ('chat', 'err'), 3)
dt = time.time() - t0
size = len(json.dumps(r.get('msg', {}))) if r and r.get('t') == 'chat' else 0
ok('★ 300KB 主聊天消息被拒（64KB，与 secret:send 同口径）',
   bool(r and r.get('t') == 'err' and '过大' in str(r.get('msg', ''))),
   '%s 耗时%.2fs' % (str(r)[:90], dt))
ok('超大聊天后服务仍 200', health() == 200, health())

print('=== B. ★secret:delmsgs ids 无上限（可灌爆 db.json）===')
# 先建私密会话（好友空间好友 + 会话）
a.drain()
a.send({'t': 'friend:search', 'q': b.uid}); a.pump(0.3)
sr = a.wait(lambda m: m.get('t') == 'friend:search', 1.5)
bpid = (sr or {}).get('list', [{}])[0].get('pid')
if bpid:
    a.send({'t': 'friend:add', 'pid': bpid, 'via': 'secret'}); a.pump(0.3)
    a.send({'t': 'secret:create', 'withPid': bpid}); a.pump(0.35)
    ro = a.wait(lambda m: m.get('t') == 'secret:ok', 1.5)
    rid = None
    if ro and ro.get('rooms'): rid = ro['rooms'][0].get('rid')
    if not rid:
        a.send({'t': 'secret:status'}); a.pump(0.3)
        st = a.wait(lambda m: m.get('t') == 'secret:status', 1.5)
        rid = 'sk_' + '_'.join(sorted(['x', 'y']))
    a.drain()
    ids = ['fake_%d' % i for i in range(50000)]
    t0 = time.time()
    a.send({'t': 'secret:delmsgs', 'rid': rid, 'ids': ids})
    time.sleep(0.5); dt = time.time() - t0
    rr = a.wait(lambda m: m.get('t') == 'err', 1.5)
    ok('★ 5 万个假 id 被拒（一次最多 1000 条）',
       bool(rr and '1000' in str(rr.get('msg', ''))), str(rr)[:110])
    # 看 db 体积
    import glob
    dbs = glob.glob('/data/workspace/_v121final/data/db.json')
    if dbs:
        sz = os.path.getsize(dbs[0])
        ok('❗灌 ids 后 db.json 未暴涨（<30MB）', sz < 30 * 1024 * 1024, '%.2f MB' % (sz / 1048576))
else:
    ok('B 构造：拿到 B pid', False)

print('=== C. ★分片上传：uploadId 无归属校验，登录用户可覆盖/合并别人的分片 ===')
upId = 'probe' + uuid.uuid4().hex[:10]
# A 传第 0 片
st, _, _ = req('/api/upload/chunk?uploadId=%s&idx=0&total=2&token=%s' % (upId, a.token),
               data=b'AAAA-by-A', method='POST', headers={'Content-Type': 'application/octet-stream'})
ok('C1 A 写第 0 片成功', st == 200, st)
# B 用自己的 token 写同一 uploadId 的第 0 片 → 覆盖
st2, _, _ = req('/api/upload/chunk?uploadId=%s&idx=0&total=2&token=%s' % (upId, b.token),
                data=b'BBBB-by-B', method='POST', headers={'Content-Type': 'application/octet-stream'})
ok('★ C2 B 不能覆盖 A 的分片（403）', st2 == 403, st2)
# B 查 A 的进度
st3, _, bb = req('/api/upload/status?uploadId=%s&token=%s' % (upId, b.token))
ok('★ C3 B 不能查 A 的分片进度（403）', st3 == 403, st3)
# B 写第 1 片并 finish 拿走文件 + 删掉 A 的分片目录
req('/api/upload/chunk?uploadId=%s&idx=1&total=2&token=%s' % (upId, b.token),
    data=b'CCCC-by-B', method='POST', headers={'Content-Type': 'application/octet-stream'})
st4, _, fb = req('/api/upload/finish', {'uploadId': upId, 'total': 2, 'token': b.token,
                                        'name': 'stolen.bin', 'mime': 'application/octet-stream'})
ok('★ C4 B 不能合并 A 的 uploadId（403）', st4 == 403, st4)
ok('C 服务仍 200', health() == 200)

print('=== D. ★/api/export/favorites 无登录态 + 默认口令 6688 + 导出全库 ===')
st, h, bb = req('/api/export/favorites?key=6688')
ok('★ D1 不带登录 token 导出被拒（401）', st == 401, 'status=%s bytes=%d' % (st, len(bb)))
st1b,_,_=req('/api/export/favorites?key=zyt&token='+a.token)
ok('D1b 带有效 token + zyt 仍可导出（机主用法）', st1b == 200, st1b)
st2, _, _ = req('/api/export/favorites?key=wrong_key&token=' + a.token)
ok('D2 带有效 token 但 key 错误被拒（403）', st2 == 403, st2)

print('=== E. ★game:rematch 无阶段校验：打牌中途发一条就清局重开 ===')
a.drain(); b.drain()
a.send({'t': 'room:create', 'rule': 'trio54'})
r = a.wait(lambda m: m.get('t') in ('room', 'game') and (m.get('gid') or m.get('room')), 3)
GID = (r or {}).get('gid') or ((r or {}).get('room') or {}).get('gid')
ok('E1 建房', bool(GID), GID)
phase_play = None
if GID:
    b.send({'t': 'room:join', 'gid': GID}); b.pump(0.3)
    a.send({'t': 'room:fillbots', 'gid': GID}); a.pump(0.3)
    a.send({'t': 'room:start', 'gid': GID}); a.pump(1.0)
    g = a.wait(lambda m: m.get('t') == 'game' and m.get('phase'), 2.5)
    ok('E2 发牌进入 game', g is not None, str((g or {}).get('phase')))
    # 推进到 play：轮到自己就叫 1 分 / 不加倍，机器人由服务端托管补齐
    last = g
    for _ in range(40):
        gm = a.wait(lambda m: m.get('t') == 'game' and m.get('phase'), 0.5)
        if gm: last = gm
        ph = (last or {}).get('phase')
        if ph == 'play': phase_play = last; break
        if ph == 'bid' and (last or {}).get('bidTurn') == (last or {}).get('seat'):
            a.send({'t': 'game:bid', 'act': {'type': 'bid', 'score': 1}})
        elif ph == 'double':
            a.send({'t': 'game:double', 'v': 0})
        else:
            a.pump(0.35)
    ok('E2b 推进到打牌阶段 play', phase_play is not None, str((last or {}).get('phase')))
    hand_before = json.dumps((last or {}).get('hand') or [])[:160]
    a.drain()
    a.send({'t': 'game:rematch'})
    time.sleep(0.8)
    after = [m for m in a.drain() if m.get('t') == 'game' and m.get('phase')]
    hand_after = json.dumps((after[-1].get('hand') if after else (last or {}).get('hand')) or [])[:160]
    phase_after = after[-1].get('phase') if after else (last or {}).get('phase')
    ok('★ E3 未结算时 rematch 被拒：没有重新发牌',
       (not after) or (hand_before == hand_after and phase_after == (last or {}).get('phase')),
       'before=%s/%s  after=%s/%s  game包数=%d' % ((last or {}).get('phase'), hand_before[:40], phase_after, hand_after[:40], len(after)))
    ok('E4 服务仍 200', health() == 200)

print('=== F. ★结算幂等：phase=over 后再发包，金币会不会重复结算 ===')
if phase_play is not None:
    a.drain()
    a.send({'t': 'game:resign'})
    time.sleep(0.9)
    res = [m for m in a.drain() if m.get('t') == 'result']
    ok('F1 resign 产生 result', bool(res), str(res[:1])[:150])
    a.drain()
    a.send({'t': 'game:resign'}); a.pump(0.3)
    a.send({'t': 'game:play', 'ids': []}); a.pump(0.4)
    res2 = [m for m in a.drain() if m.get('t') == 'result']
    ok('★ F2 over 后重复发包不再产生第二次结算', len(res2) == 0, '重复 result 数=%d' % len(res2))
else:
    ok('F 未覆盖：本轮没推进到 play（如实标注，不伪造通过）', False, 'phase=%s' % str((last or {}).get('phase')))

print('=== G. ★WS 畸形帧：JSON null 会不会让服务进程崩溃（放在最后）===')
c = C('v121-deep-null-' + _s)
alive_before = health()
c.raw('null')
time.sleep(0.8)
alive_after = health()
ok('❗G1 发 JSON null 后服务仍存活', alive_after == 200, 'before=%s after=%s' % (alive_before, alive_after))
if alive_after != 200:
    print('    ↑↑ 服务已崩溃，这是高危 bug：m.t 在 try 外，null 会抛未捕获异常')
else:
    c.raw('[]'); c.raw('"str"'); c.raw('123'); c.raw('{}')
    time.sleep(0.6)
    ok('G2 其它畸形帧后服务仍存活', health() == 200, health())

for cl in (a, b, c):
    try: cl.close()
    except Exception: pass

print('\n=== v121 第五轮深查: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    print('失败项（❗= 疑似真 bug，需修或列入清单）:')
    for x in F: print('  -', x)
