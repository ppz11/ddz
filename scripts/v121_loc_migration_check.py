# -*- coding: utf-8 -*-
"""真测：老账号落盘 locOn=false → 新版服务自愈为 true（不用用户再开开关）
自包含：自己独占一个端口、自己起停服务，不依赖外部 pid 文件，避免端口冲突假阳性。
用法：V121_ROOT=<解压本体目录> V121_PORT=18891 python3 v121_loc_migration_check.py
"""
import json, urllib.request, websocket, subprocess, time, os, signal, sys, shutil, tempfile

ROOT = os.environ.get('V121_ROOT', '/data/workspace/_v121run')
PORT = os.environ.get('V121_PORT', '18891')
B = 'http://127.0.0.1:' + PORT
DB = os.path.join(ROOT, 'data', 'db.json')
NODE_PATH = os.environ.get('NODE_PATH', '/data/workspace/_wsnode/node_modules')

P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:130]) if x else ''))

def start():
    env = dict(os.environ, PORT=PORT, NODE_PATH=NODE_PATH,
               DDZ_CALL_TIMEOUT_MS='1300', DDZ_CALL_CHAT_TIMEOUT_MS='1300')
    log = open('/tmp/ddz121mig.log', 'a')
    p = subprocess.Popen(['node', os.path.join(ROOT, 'server', 'server.js')],
                         env=env, cwd=ROOT, stdout=log, stderr=log)
    for _ in range(30):
        try:
            urllib.request.urlopen(B + '/api/health', timeout=1); return p
        except Exception:
            if p.poll() is not None: break
            time.sleep(0.3)
    return p

def stop(p):
    if p and p.poll() is None:
        p.terminate()
        try: p.wait(timeout=4)
        except Exception: p.kill(); p.wait()

def register(dev):
    r = urllib.request.Request(B + '/api/register',
                               data=json.dumps({'device': dev}).encode(),
                               headers={'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(r, timeout=8))

def loc_state(token):
    ws = websocket.create_connection(B.replace('http://', 'ws://') + '/', timeout=5)
    ws.send(json.dumps({'t': 'auth', 'token': token})); time.sleep(0.3)
    ws.send(json.dumps({'t': 'loc:state'}))
    res = None; end = time.time() + 3
    while time.time() < end:
        try:
            ws.settimeout(max(0.05, end - time.time()))
            m = json.loads(ws.recv())
            if m.get('t') == 'loc:state': res = m; break
        except Exception: break
    ws.close(); return res

print('=== 老数据 locOn=false 自愈真测（自包含）===')
print('服务根目录:', ROOT, ' 端口:', PORT)
# 解压包不含 server/node_modules（部署文档明确要求 unzip -o 就地覆盖就是为了保留它），
# 这里是测试环境，补一个软链让解压本体也能独立起服务。
_nm = os.path.join(ROOT, 'server', 'node_modules')
_src = os.environ.get('NODE_MODULES', '/data/workspace/_wsnode/node_modules')
if not os.path.exists(_nm) and os.path.exists(_src):
    try: os.symlink(_src, _nm); print('  (补软链 server/node_modules)')
    except Exception as e: print('  (软链失败:', e, ')')
p = start()
ok('服务可启动 / health 200', p.poll() is None)
try:
    u = register('v121-legacy-loc-' + str(int(time.time())))
    ok('注册老账号', 'token' in u, u.get('uid'))
    time.sleep(0.8)   # store.save() 有 400ms 防抖，不等会读到尚未落盘的新用户
    pid = None
    db = json.load(open(DB, encoding='utf-8'))
    pid = db['users'][u['uid']]['pid']
    stop(p); p = None; time.sleep(0.5)

    db = json.load(open(DB, encoding='utf-8'))
    ok('改前确实是新版默认值 true', db['persons'][pid].get('locOn') is True,
       db['persons'][pid].get('locOn'))
    db['persons'][pid]['locOn'] = False
    json.dump(db, open(DB, 'w', encoding='utf-8'), ensure_ascii=False)
    ok('已写入 db.json: locOn=false（模拟旧版落盘）',
       json.load(open(DB, encoding='utf-8'))['persons'][pid]['locOn'] is False)

    p = start()
    ok('重启后服务仍在', p.poll() is None)
    r = loc_state(u['token'])
    print('  新版自愈后 loc:state =', r)
    ok('loc:state 回 on:true', bool(r and r.get('on') is True))
    ok('loc:state 回 always:true', bool(r and r.get('always') is True))
    # store.save() 是 400ms 防抖写盘（store.js:46），给足一次 flush 的时间。
    # 功能上内存已自愈，落盘只是持久化；立即读会读到尚未 flush 的旧文件。
    time.sleep(0.8)
    db2 = json.load(open(DB, encoding='utf-8'))
    print('  重启后落盘 locOn =', db2['persons'][pid].get('locOn'))
    ok('自愈结果已落盘 true（等防抖 flush）', db2['persons'][pid].get('locOn') is True)
finally:
    stop(p)

print('\n=== 老数据自愈: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    for x in F: print('  -', x)
sys.exit(1 if F else 0)
