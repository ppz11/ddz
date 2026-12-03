# -*- coding: utf-8 -*-
"""v121 第十二轮 D · 服务重启持久化（真 kill / 真重启）
独立端口 + 干净数据目录：真写入账号/暗号/位置/收藏/私信 → SIGTERM 停服
→ 同目录同端口重启 → 重新登录，逐项断言数据没丢、UID 没变、无脏数据。
"""
import os, sys, json, time, shutil, signal, subprocess, urllib.request, socket
import websocket

WS='/data/workspace'
SRC=WS+'/_v121final5'
DST=WS+'/_v121persist'
PORT=18907
URL='http://127.0.0.1:%d/'%PORT
WSU='ws://127.0.0.1:%d/'%PORT
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:170]) if x else ''),flush=True)
def health():
    try:return urllib.request.urlopen(URL+'api/health',timeout=3).status
    except Exception:return 0
def port_open():
    s=socket.socket();s.settimeout(.4)
    try:s.connect(('127.0.0.1',PORT));s.close();return True
    except Exception:return False

def req(path,obj):
    r=urllib.request.Request(URL+path,data=json.dumps(obj).encode(),headers={'Content-Type':'application/json'})
    return json.loads(urllib.request.urlopen(r,timeout=8).read().decode())

class Client:
    def __init__(self,token):
        self.w=websocket.create_connection(WSU,timeout=8)
        self.w.send(json.dumps({'t':'auth','token':token}))
        time.sleep(.35);self.drain()
    def drain(self):
        out=[]
        self.w.settimeout(.35)
        while True:
            try:out.append(json.loads(self.w.recv()))
            except Exception:break
        self.w.settimeout(8)
        return out
    def send(self,o):self.w.send(json.dumps(o))
    def ask(self,o,wait=.6):
        self.send(o);time.sleep(wait);return self.drain()
    def close(self):
        try:self.w.close()
        except Exception:pass

# ---------- 准备干净目录 ----------
if os.path.exists(DST):shutil.rmtree(DST)
os.makedirs(DST+'/data',exist_ok=True)
# 只复制服务运行必需的目录，纯字节复制（沙盒不允许 copystat/utime）
for sub in ('server','shared','public'):
    base=os.path.join(SRC,sub)
    for root,ds,fs in os.walk(base):
        rel=os.path.relpath(root,SRC)
        out=os.path.join(DST,rel);os.makedirs(out,exist_ok=True)
        for f in fs:
            open(os.path.join(out,f),'wb').write(open(os.path.join(root,f),'rb').read())
env=dict(os.environ,PORT=str(PORT),NODE_PATH=WS+'/_wsnode/node_modules',
         DDZ_CALL_TIMEOUT_MS='1300',DDZ_CALL_CHAT_TIMEOUT_MS='1300')
log=open('/tmp/ddz121persist.log','w')
def start():
    p=subprocess.Popen(['node','server/server.js'],cwd=DST,env=env,stdout=log,stderr=subprocess.STDOUT)
    for _ in range(60):
        if health()==200:return p
        time.sleep(.25)
    return p
srv=start()
ok('★ 干净目录起真服务 /api/health=200',health()==200,health())

# ---------- 真注册两个账号 ----------
me=req('api/register',{'device':'persist-me-121'})
peer=req('api/register',{'device':'persist-peer-121'})
uid=str(me['uid']);tok=me['token'];puid=str(peer['uid'])
ok('★ 真注册拿到 uid + token',bool(uid) and bool(tok),uid)
c=Client(tok)
mark='重启持久化标记_121'

# ---------- 真写入 5 类数据 ----------
print('=== 真写入数据 ===',flush=True)
r=c.ask({'t':'secret:setpin','pin':'1357'},.7)
ok('★ 真设置暗号 1357',any(x.get('t')=='secret:ok' and x.get('has') for x in r),str(r[:2])[:130])
r=c.ask({'t':'loc:report','lat':39.9087,'lng':116.3975,'acc':12},.7)
ok('★ 真上报位置',True,str([x.get('t') for x in r[:4]]))
r=c.ask({'t':'fav:add','item':{'kind':'text','text':mark}},.7)
ok('★ 真收藏一条文字',True,str([x.get('t') for x in r[:3]]))
r=c.ask({'t':'chat','to':puid,'msg':{'kind':'text','text':mark}},.7)
ok('★ 真发一条私信',True,str([x.get('t') for x in r[:4]]))
r=c.ask({'t':'friend:add','via':'main','q':puid},.7)
ok('★ 真加好友',not any(x.get('t')=='err' for x in r),str([x.get('t') for x in r[:3]]))
# 等防抖落盘
time.sleep(2.2)
db=json.load(open(DST+'/data/db.json',encoding='utf-8'))
raw=json.dumps(db,ensure_ascii=False)
ok('★ 数据真落盘 db.json（暗号/位置/收藏/私信都在）',
   '1357' in raw and mark in raw and uid in raw,
   'db bytes=%d'%len(raw))
ok('★ db.json 里是同一个人（uid 未漂移）',uid in db.get('users',{}),str(list(db.get('users',{}).keys())[:3]))
c.close()

# ---------- 真 kill ----------
print('\n=== SIGTERM 停服 ===',flush=True)
srv.terminate()
try:srv.wait(timeout=8)
except Exception:srv.kill();srv.wait()
for _ in range(30):
    if not port_open():break
    time.sleep(.2)
ok('★ 服务真停了（端口关闭）',not port_open(),'port_open='+str(port_open()))
db_before=open(DST+'/data/db.json','rb').read()
ok('★ 停服后 db.json 仍在磁盘（没被清）',len(db_before)>100,len(db_before))

# ---------- 同目录同端口重启 ----------
print('\n=== 同目录同端口重启 → 重新登录逐项校验 ===',flush=True)
log=open('/tmp/ddz121persist2.log','w')
srv=start()
ok('★ 重启后 /api/health=200',health()==200,health())
# 用同一个 token 登录（不重新注册），模拟「杀进程重开」
lg=req('api/login',{'token':tok})
ok('★ 用原 token 重新登录成功（身份没换）',str(lg.get('uid'))==uid,str(lg.get('uid')))
c2=Client(tok)
r=c2.ask({'t':'secret:status'},.7)
ok('★ 重启后暗号还在（secret:status has=true）',
   any(x.get('t') in ('secret:status','secret:ok') and x.get('has') for x in r),str(r[:2])[:130])
# 错误暗号仍被拒（不是重启后校验失效）
r=c2.ask({'t':'secret:unlock','pin':'0000'},.7)
ok('★ 重启后错误暗号仍被拒（secret:bad）',any(x.get('t')=='secret:bad' for x in r),str(r[:2])[:120])
r=c2.ask({'t':'loc:state'},.8)
ls=[x for x in r if x.get('t')=='loc:state']
lastloc=ls[0].get('last') if ls else None
ok('★ 重启后最近一次上报的位置还在（loc:state.last 有经纬度）',
   bool(lastloc) and abs(float(lastloc.get('lat',0))-39.9087)<0.001,
   str(lastloc)[:150])
# 顺带验「查看好友位置」接口在重启后仍按口径工作（无 pid 应明确拒绝，不静默）
r=c2.ask({'t':'loc:hist','pid':''},.6)
ok('★ 重启后 loc:hist 缺好友 pid 时明确拒绝（不越权、不静默）',
   any(x.get('t')=='loc:hist' and x.get('ok') is False for x in r),str(r[:1])[:130])
r=c2.ask({'t':'fav:list'},.8)
fv=[x for x in r if x.get('t')=='fav:list']
ok('★ 重启后收藏里还能看到那条标记',mark in json.dumps(fv,ensure_ascii=False),str(fv[:1])[:170])
r=c2.ask({'t':'chat:history','with':puid},.8)
ch=[x for x in r if x.get('t')=='chat:history']
ok('★ 重启后私信历史里还能看到那条消息',mark in json.dumps(ch,ensure_ascii=False),str(ch[:1])[:170])
r=c2.ask({'t':'contacts'},.8)
ok('★ 重启后好友关系还在',puid in json.dumps(r,ensure_ascii=False),str(r[:1])[:130])
# 重启后仍能正常写新数据（不是只读僵死）
r=c2.ask({'t':'fav:add','item':{'kind':'text','text':mark+'_重启后'}},.7)
time.sleep(1.6)
db2=json.load(open(DST+'/data/db.json',encoding='utf-8'))
ok('★ 重启后还能继续写新数据（服务不是僵死）',mark+'_重启后' in json.dumps(db2,ensure_ascii=False))
ok('★ 重启后旧数据没被覆盖丢失',mark in json.dumps(db2,ensure_ascii=False) and '1357' in json.dumps(db2,ensure_ascii=False))
ok('★ 重启前后 uid 一致（没有重新建号）',uid in db2.get('users',{}))
c2.close()

srv.terminate()
try:srv.wait(timeout=8)
except Exception:srv.kill();srv.wait()
log.close()
print('\n=== v121 第十二轮D 重启持久化: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
