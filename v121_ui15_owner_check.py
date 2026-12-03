# -*- coding: utf-8 -*-
"""v121 第十五轮 A · 6688 与上下线解绑（定夺 C 已被新口径取代）+ 删除/历史回拉 + 导出链路
真 WS + 真 HTTP + 真读 db.json，全部连刚重启的服务。
"""
import json, time, urllib.request, urllib.error, websocket, sys, os, uuid
B=os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/')
WSU=B.replace('http://','ws://')+'/'
DB='/data/workspace/_v121final5/data/db.json'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n);print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:190]) if x else ''),flush=True)
def req(path,data=None,method=None,headers=None):
    d=None if data is None else (data if isinstance(data,bytes) else json.dumps(data).encode())
    h=dict(headers or {})
    if data is not None and not isinstance(data,bytes):h['Content-Type']='application/json'
    r=urllib.request.Request(B+path,data=d,method=method or ('POST' if d is not None else 'GET'),headers=h)
    try:
        with urllib.request.urlopen(r,timeout=12) as f:return f.status,f.read()
    except urllib.error.HTTPError as e:return e.code,e.read()
class C:
    def __init__(self,tag):
        self.tag=tag;st,b=req('/api/register',{'device':'u15-'+tag+'-'+uuid.uuid4().hex[:6]})
        self.reg=json.loads(b);self.uid=self.reg['uid'];self.token=self.reg['token']
        ok('注册 '+tag,st==200 and 'token' in self.reg,self.uid)
        self.ws=websocket.create_connection(WSU,timeout=6);self.msgs=[]
        self.send({'t':'auth','token':self.token});self.pump(1.2)
        self.pid=str(self.reg.get('me',{}).get('pid') or '')
        if not self.pid:
            # 从 db.json 反查本次 uid 对应的真人 pid
            try:
                d=json.load(open(DB,encoding='utf-8'))
                self.pid=str((d['users'].get(self.uid) or {}).get('pid') or '')
            except Exception:pass
    def send(self,o):self.ws.send(json.dumps(o,ensure_ascii=False))
    def pump(self,sec=0.4):
        end=time.time()+sec;self.ws.settimeout(0.15)
        while time.time()<end:
            try:self.msgs.append(json.loads(self.ws.recv()))
            except Exception:pass
        self.ws.settimeout(6)
    def wait(self,fn,sec=3.0):
        end=time.time()+sec
        while time.time()<end:
            self.pump(0.25)
            hit=[m for m in self.msgs if fn(m)]
            if hit:return hit[-1]
        return None
    def clear(self):self.msgs=[]
    def close(self):
        try:self.ws.close()
        except Exception:pass

print('=== 1. 三个真账号登录（产生 presenceLog） ===',flush=True)
a=C('A');b=C('B');c=C('C')
ok('★ A/B/C 三个不同真人 pid',len({a.pid,b.pid,c.pid})==3 and all((a.pid,b.pid,c.pid)),
   '%s / %s / %s'%(a.pid,b.pid,c.pid))
time.sleep(0.5)
d0=json.load(open(DB,encoding='utf-8'))
plogs=[str(x.get('pid') or x.get('uid') or '') for x in d0.get('presenceLog',[])]
ok('★ 服务端 presenceLog 里确实有陌生人 C（否则「不含 C」是假通过）',c.pid in plogs,
   'C=%s 日志尾部=%s'%(c.pid,str(plogs[-5:])))
ok('★ 服务端 presenceLog 里确实有好友 B',b.pid in plogs)

print('\n=== 2. 第十五轮：6688 只是位置开关，与上下线完全无关 ===',flush=True)
# presenceLog 仍在库里（历史数据），但任何口令都查不到它了
a.clear();a.send({'t':'owner:presence','pin':'6688'});r=a.wait(lambda m:m.get('t')=='owner:presence',3)
lst=(r or {}).get('list',[])
ok('★ 6688 回包 scope=sysnotice 且 list 为空',(r or {}).get('scope')=='sysnotice' and len(lst)==0,
   'scope=%s 条数=%s'%((r or {}).get('scope'),len(lst)))
ok('★ 不含本人 / 好友 / 陌生人任何人的记录',not any(x.get('pid') in (a.pid,b.pid,c.pid) for x in lst))
a.clear();a.send({'t':'owner:presence','pin':'0000'});r2=a.wait(lambda m:m.get('t')=='owner:presence',2)
ok('★ 错口令同样只拿到空列表（不再有口令可查上下线）',
   bool(r2) and r2.get('ok') is True and len(r2.get('list',[]))==0,str(r2)[:120])
a.clear();a.send({'t':'owner:presence','pin':'zyt'});r3=a.wait(lambda m:m.get('t')=='owner:presence',2)
ok('★ 管理员密码也不走这条链路（导出另走一次性票据）',
   bool(r3) and len(r3.get('list',[]))==0,str(r3)[:120])
# 加 / 删好友都不再影响「上下线查询」——因为它已经不存在了
a.send({'t':'friend:add','q':b.uid,'via':'main'});a.pump(0.5)
a.clear();a.send({'t':'owner:presence','pin':'6688'});r4=a.wait(lambda m:m.get('t')=='owner:presence',3)
ok('★ 加好友后仍查不到任何上下线记录',len((r4 or {}).get('list',[]))==0,str(r4)[:120])
c.clear();c.send({'t':'owner:presence','pin':'6688'});r5=c.wait(lambda m:m.get('t')=='owner:presence',3)
ok('★ 任何登录用户都拿不到别人的上下线记录',len((r5 or {}).get('list',[]))==0,str(r5)[:120])

print('\n=== 3. 导出链路不受 C 影响（6688 不行 / zyt 才行） ===',flush=True)
st,body=req('/api/export/prepare',{'token':a.token,'key':'6688'})
ok('★ 6688 不能换导出票据',st in (401,403),'HTTP %s %s'%(st,str(body[:80])))
st2,body2=req('/api/export/prepare',{'token':a.token,'key':'zyt'})
ok('★ zyt 仍能换到一次性票据',st2==200 and b'ticket' in body2,'HTTP %s %s'%(st2,str(body2[:100])))
st3,_=req('/api/export/prepare',{'key':'zyt'})
ok('★ 不带 token 仍被拒',st3==401,'HTTP %s'%st3)

print('\n=== 4. 删除消息 / 删会话 / 重开后历史不复活（单向） ===',flush=True)
ids=[]
for i in range(3):
    t='U15MSG'+uuid.uuid4().hex[:5]+str(i)
    b.send({'t':'chat','to':a.uid,'msg':{'kind':'text','text':t}});b.pump(0.25)
    m=b.wait(lambda m:m.get('t')=='chat' and (m.get('msg') or {}).get('mine'),2)
    if m:ids.append(str((m.get('msg') or {}).get('id') or ''))
    a.pump(0.35)
ok('★ B 真发出 3 条并被回显（拿到 id）',len(ids)==3 and all(ids),str(ids))
a.clear();a.send({'t':'chat:history','with':b.uid});h=a.wait(lambda m:m.get('t')=='chat:history',3)
hl=[str(x.get('id')) for x in (h or {}).get('list',[])]
ok('★ A 拉历史拿到 3 条',len(hl)==3,len(hl))
a.clear();a.send({'t':'chat:delbatch','with':b.uid,'ids':ids[:2]});a.wait(lambda m:m.get('t')=='chat:deletedbatch',2)
a.send({'t':'chat:history','with':b.uid});h2=a.wait(lambda m:m.get('t')=='chat:history',3)
hl2=[str(x.get('id')) for x in (h2 or {}).get('list',[])]
ok('★ 批量删 2 条后回拉只剩 1 条（不复活）',len(hl2)==1 and hl2[0]==ids[2],str(hl2))
b.clear();b.send({'t':'chat:history','with':a.uid});hb=b.wait(lambda m:m.get('t')=='chat:history',3)
ok('★ 单向删除：B 侧 3 条仍在',len((hb or {}).get('list',[]))==3,len((hb or {}).get('list',[])))
a.send({'t':'chat:delthread','with':b.uid});a.pump(0.6)
a.clear();a.send({'t':'chat:history','with':b.uid});h3=a.wait(lambda m:m.get('t')=='chat:history',3)
ok('★ 删整个会话后回拉为空',len((h3 or {}).get('list',[]))==0,len((h3 or {}).get('list',[])))
a.send({'t':'chat:reopen','with':b.uid});a.pump(0.6)
a.clear();a.send({'t':'chat:history','with':b.uid});h4=a.wait(lambda m:m.get('t')=='chat:history',3)
ok('★ 从好友重新发起后，老消息仍不复活（epoch）',len((h4 or {}).get('list',[]))==0,
   len((h4 or {}).get('list',[])))
# 重开之后新消息应正常到达（别把新会话也挡死）
t5='U15NEW'+uuid.uuid4().hex[:5]
b.clear();b.send({'t':'chat','to':a.uid,'msg':{'kind':'text','text':t5}});a.pump(0.8)
ok('★ 重开后新消息仍能正常收到（epoch 只挡老消息）',
   any(t5 in json.dumps(m,ensure_ascii=False) for m in a.msgs),str([m.get('t') for m in a.msgs[-5:]]))

print('\n=== 5. 越权与畸形帧（顺手回归） ===',flush=True)
a.clear();a.send({'t':'chat:history','with':c.uid});hc=a.wait(lambda m:m.get('t')=='chat:history',3)
ok('★ 与陌生人 C 拉历史返回空（不泄露别人会话）',len((hc or {}).get('list',[]))==0)
a.send({'t':'fav:add','item':{'kind':'<img src=x onerror=1>','text':'u15'}});a.pump(0.5)
ok('★ 畸形收藏 kind 不触发异常（服务仍活）',req('/api/health')[0]==200)
for x in (a,b,c):x.close()
print('\n=== v121 第十五轮A 6688解绑+删除回拉专项: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
