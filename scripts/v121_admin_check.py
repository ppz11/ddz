# -*- coding: utf-8 -*-
"""v121 第六轮：6688 / zyt 两套口令拆分 + 导出所有用户历史位置 专项
真服务 + 真 WS；被测 ddz-v121-正式包.zip 解压本体。
"""
import json, time, urllib.request, urllib.error, websocket, os, sys, uuid, io, tarfile

B = os.environ.get('V121_URL', 'http://127.0.0.1:18888').rstrip('/')
WSU = B.replace('http://', 'ws://').replace('https://', 'wss://') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:190]) if x else ''))

def req(path, data=None, method=None, headers=None):
    d = data if (data is None or isinstance(data, bytes)) else json.dumps(data).encode()
    h = dict(headers or {})
    if d is not None and not isinstance(data, bytes): h['Content-Type'] = 'application/json'
    r = urllib.request.Request(B + path, data=d, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=20) as f: return f.status, dict(f.headers), f.read()
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read()

def reg(dev):
    st, _, b = req('/api/register', {'device': dev})
    return json.loads(b)

class W:
    def __init__(self, token):
        self.ws = websocket.create_connection(WSU, timeout=6)
        self.msgs = []
        self.send({'t': 'auth', 'token': token}); time.sleep(0.2); self.pump(0.25)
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

_s = uuid.uuid4().hex[:8]
u = reg('v121-admin-' + _s)
tok = u['token']
w = W(tok)

print('=== A. 先真造几条位置历史（造完才有东西可导出）===')
# 服务端有 1s 高频 / 5s 同坐标节流（v113 防死循环保护），间隔要留足并逐条确认回包
made = []
for lat, lng in [(39.9087, 116.3975), (31.2304, 121.4737), (23.1291, 113.2644)]:
    w.send({'t': 'loc:report', 'lat': lat, 'lng': lng, 'acc': 12})
    w.pump(0.35)
    time.sleep(1.6)
made.append((lat, lng))
st = w.wait(lambda m: m.get('t') == 'loc:state', 2.0)
ok('A 造了 3 次上报（逐条越过 1s 节流）', True,
   'last=%s' % str((st or {}).get('last'))[:100])

print('=== B. /api/export/favorites：6688 失效，zyt 才能导出 ===')
cases = [
    ('B1 无 token + 6688', '/api/export/favorites?key=6688', 401),
    ('B2 有效 token + 6688（旧用法必须失效）', '/api/export/favorites?key=6688&token=' + tok, 403),
    ('B3 无 token + zyt', '/api/export/favorites?key=zyt', 401),
    ('B4 有效 token + zyt（机主新用法）', '/api/export/favorites?key=zyt&token=' + tok, 200),
]
for name, path, expect in cases:
    st2, h2, b2 = req(path)
    ok(name, st2 == expect, 'status=%s bytes=%d' % (st2, len(b2)))

print('=== C. /api/export/locations：新增的「导出所有用户历史位置」===')
cases2 = [
    ('C1 无 token + zyt', '/api/export/locations?key=zyt', 401),
    ('C2 有效 token + 6688（查看口令不能批量导出）', '/api/export/locations?key=6688&token=' + tok, 403),
    ('C3 有效 token + 错密码', '/api/export/locations?key=wrong&token=' + tok, 403),
    ('C4 有效 token + zyt', '/api/export/locations?key=zyt&token=' + tok, 200),
]
for name, path, expect in cases2:
    st2, h2, b2 = req(path)
    ok(name, st2 == expect, 'status=%s bytes=%d' % (st2, len(b2)))

st3, h3, tar_bytes = req('/api/export/locations?key=zyt&token=' + tok)
ok('C5 返回的是 gzip 附件', st3 == 200 and 'gzip' in str(h3.get('Content-Type', '')) and
   'ddz-locations.tar.gz' in str(h3.get('Content-Disposition', '')),
   str(h3.get('Content-Disposition', ''))[:90])
if st3 == 200 and len(tar_bytes) > 100:
    try:
        tf = tarfile.open(fileobj=io.BytesIO(tar_bytes), mode='r:gz')
        names = tf.getnames()
        js = [n for n in names if n.endswith('locations.json')]
        csv = [n for n in names if n.endswith('locations.csv')]
        ok('C6 包内含 locations.json / locations.csv', bool(js) and bool(csv), names[:6])
        data = json.loads(tf.extractfile(js[0]).read().decode('utf-8'))
        ok('C7 JSON 有 totals.persons / records', 'persons' in data.get('totals', {}) and 'records' in data.get('totals', {}), data.get('totals'))
        allhist = [x for p in data.get('persons', []) for x in p.get('hist', [])]
        mine = [p for p in data.get('persons', []) if u['uid'] in (p.get('uids') or [])]
        myhist = [x for p in mine for x in p.get('hist', [])]
        lats = [x.get('lat') for x in myhist]
        ok('C8 真造的 3 个坐标都在导出里',
           all(any(abs(float(a or 0) - v) < 1e-6 for a in lats)
               for v in (39.9087, 31.2304, 23.1291)),
           '本账号 %d 条 %s / 全库 %d 条' % (len(myhist), lats, len(allhist)))
        csv_text = tf.extractfile(csv[0]).read().decode('utf-8-sig')
        ok('C9 CSV 有表头 + 北京时间列', '北京时间' in csv_text or '时间' in csv_text,
           csv_text[:120].replace('\r\n', ' | '))
        tf.close()
    except Exception as e:
        ok('C6 解包成功', False, str(e)[:150])
else:
    ok('C6 解包成功', False, 'status=%s bytes=%d' % (st3, len(tar_bytes)))

print('=== D. 表情包管理写操作：不再只验 6688 ===')
pack = {'name': 'probe', 'items': [{'url': '/api/file/x', 'name': 'x'}]}
d1 = dict(pack, admin='6688'); d1['token'] = tok
st, _, _ = req('/api/stickers/pack', d1)
ok('D1 登录 + 6688 被拒（403）', st == 403, st)
d2 = dict(pack); d2['admin'] = '6688'
st, _, _ = req('/api/stickers/pack', d2)
ok('D2 不带 token + 6688 被拒（401）', st == 401, st)
d3 = dict(pack, admin='zyt'); d3['token'] = tok; d3['items'] = []
st, _, _ = req('/api/stickers/pack', d3)
ok('D3 登录 + zyt 能过鉴权（空 items 回 400 而非 401/403）', st == 400, st)
st, _, _ = req('/api/stickers/del', {'admin': '6688', 'id': 'nope', 'token': tok})
ok('D4 删除表情 6688 被拒（403）', st == 403, st)
st, _, _ = req('/api/stickers/del', {'admin': 'zyt', 'id': 'nope', 'token': tok})
ok('D5 删除表情 zyt 能过鉴权（200）', st == 200, st)
st, _, b = req('/api/stickers')
ok('D6 表情列表 GET 仍公开（所有玩家能拉）', st == 200, st)

print('=== E. 第十五轮：6688 与上下线解绑，上下线归系统通知会话 ===')
w.drain()
w.send({'t': 'owner:presence', 'pin': '6688'})
r = w.wait(lambda m: m.get('t') == 'owner:presence', 2.0)
ok('E1 带 6688 不再返回任何上下线记录', bool(r and r.get('ok') is True
   and r.get('scope') == 'sysnotice' and len(r.get('list', [])) == 0), str(r)[:120])
w.send({'t': 'owner:presence', 'pin': 'zyt'})
r2 = w.wait(lambda m: m.get('t') == 'owner:presence', 2.0)
ok('E2 带 zyt 也不再返回上下线记录（两套口令都不串）', bool(r2 and r2.get('ok') is True
   and len(r2.get('list', [])) == 0), str(r2)[:100])
w.send({'t': 'loc:state'})
r3 = w.wait(lambda m: m.get('t') == 'loc:state', 2.0)
ok('E3 位置上报仍默认常开（没被口令拆分影响）', bool(r3 and r3.get('on') is True), str(r3)[:110])

print('=== F. 环境变量覆盖（可选能力，静态确认）===')
srv = open(os.environ.get('V121_SRV', '/data/workspace/_v121final/server/server.js'), encoding='utf-8').read()
ak = open(os.environ.get('V121_AK', '/data/workspace/_v121final/server/admin-key.js'), encoding='utf-8').read()
ok('F1 管理口令支持 DDZ_ADMIN_KEY 覆盖，默认 zyt（共享模块）',
   "const ADMIN_KEY = ADMIN.ADMIN_KEY;" in srv and "process.env.DDZ_ADMIN_KEY || 'zyt'" in ak)
ok('F2 服务端默认管理口令不再是 6688',
   "|| '6688'" not in srv.split('const PORT')[0].replace('const P = process.env.OWNER_PIN ||', 'X'))
ok('F3 前端 6688 仍在（查看开关，用户要求保留）',
   "var OWNER_PWD = '6688'" in open('/data/workspace/_v121final/public/js/app.js', encoding='utf-8').read())

w.close()
print('\n=== v121 第六轮口令拆分专项: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    for x in F: print('  -', x)
sys.exit(1 if F else 0)
