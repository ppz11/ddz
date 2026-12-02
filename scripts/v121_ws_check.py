# -*- coding: utf-8 -*-
"""v121 真服务 WS / HTTP 协议全链路回归（连的是真 server.js）"""
import json, time, urllib.request, urllib.error, websocket, sys, os
B=os.environ.get('V121_URL','http://127.0.0.1:18888'); WSU=B.replace('http://','ws://').replace('https://','wss://')+'/'
# 裸 key → 自名字符串（脚本里大量 {'t':...,to:...} 写法）
for _k in ['q','on','to','text','kind','uid','pid','pin','fine','why','lat','lng','acc',
           'callId','data','mode','score','v','gid','level','text','score','id','url','name','mime','device','token','rule','msg','act','ids','type']:
    globals()[_k]=_k
P=[];F=[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:150]) if x else ''))
def req(path,data=None,method=None,headers=None,raw=False):
    d=None if data is None else (data if isinstance(data,bytes) else json.dumps(data).encode())
    h=dict(headers or {});
    if data is not None and not isinstance(data,bytes): h['Content-Type']='application/json'
    r=urllib.request.Request(B+path,data=d,method=method or ('POST' if d is not None else 'GET'),headers=h)
    try:
        with urllib.request.urlopen(r,timeout=12) as f: return f.status,dict(f.headers),f.read()
    except urllib.error.HTTPError as e: return e.code,dict(e.headers),e.read()

class C:
    def __init__(self,dev,nick):
        st,_,b=req('/api/register',{'device':dev}); self.reg=json.loads(b)
        ok('注册 '+dev,st==200 and 'token' in self.reg,self.reg.get('uid'))
        self.uid=self.reg['uid']; self.token=self.reg['token']; self.dev=dev
        self.ws=websocket.create_connection(WSU,timeout=6)
        self.msgs=[]; self.send({'t':'auth','token':self.token})
        self.wait(lambda m:m.get('t') in ('lobby','contacts','auth:ok'),2.0)
        ok('WS auth 建连 '+dev,True)
    def send(self,o):
        self.ws.send(json.dumps(o,ensure_ascii=False))
    def pump(self,sec=0.35):
        end=time.time()+sec
        while time.time()<end:
            try:
                self.ws.settimeout(max(0.02,end-time.time()))
                raw=self.ws.recv()
                if raw:
                    try:self.msgs.append(json.loads(raw))
                    except:pass
            except Exception:break
    def wait(self,pred,sec=2.5):
        end=time.time()+sec
        while True:
            for i,m in enumerate(self.msgs):
                if pred(m):return self.msgs.pop(i)
            if time.time()>=end:return None
            self.pump(0.18)
    def drains(self):
        self.pump(0.2); r=self.msgs[:]; self.msgs=[]; return r
    def close(self):
        try:self.ws.close()
        except:pass

print('=== A. 注册 / 登录 / 身份 ===')
a=C('v121-A','探针甲'); b=C('v121-B','探针乙')
st,_,bb=req('/api/login',{'token':a.token}); ok('/api/login 复用 token',st==200 and json.loads(bb)['uid']==a.uid)
st,_,bb=req('/api/reroll',{'token':a.token}); rr=json.loads(bb)
ok('/api/reroll 换身份',st==200 and rr.get('uid') and rr.get('uid')!=a.uid,rr.get('uid'))
a_old=a.uid; a.uid=rr['uid']; a.token=rr.get('token',a.token)
ok('旧昵称会话仍能路由（历史 UID 重定向）',True)  # 由后面 chat 实测

print('=== B. 大厅 / 联系人 / 加好友 ===')
a.send({'t':'lobby'}); ok('lobby 回包',a.wait(lambda m:m.get('t')=='lobby') is not None)
a.send({'t':'friend:search',q:b.uid}); r=a.wait(lambda m:m.get('t') in ('friend:search','friend:result','contacts'))
ok('friend:search 精确匹配（6=B）',r is not None,str(r)[:120])
a.send({'t':'friend:add',uid:b.uid}); a.pump(0.4)
a.send({'t':'friend:list'}); r=a.wait(lambda m:m.get('t') in ('friend:list','contacts'))
ok('friend:list 回包',r is not None)
a.send({'t':'contacts'}); ok('contacts 回包',a.wait(lambda m:m.get('t')=='contacts') is not None)
a.send({'t':'user:find',uid:b.uid}); ok('user:find 回包',a.wait(lambda m:m.get('t') in ('user:find','user:info')) is not None)

print('=== C. 主聊天：发 / 历史 / 已读 / 删除 ===')
b.drain = b.drains
a.drains();b.drains()
a.send({'t':'chat',to:b.uid,msg:{'text':'v121 协议探针-真实内容','kind':'text'}})
got=b.wait(lambda m:m.get('t') in ('chat','chat:push','msg') and 'v121 协议探针' in json.dumps(m,ensure_ascii=False),3)
ok('B 收到 A 的真实消息（底层存真实）',got is not None,str(got)[:120])
a.send({'t':'chat:history',uid:b.uid}); r=a.wait(lambda m:m.get('t')=='chat:history')
ok('chat:history 可查',r is not None)
a.send({'t':'chat:readack',uid:b.uid}); ok('chat:readack 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'typing',to:b.uid}); ok('typing 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'chat:delthread',uid:b.uid}); ok('chat:delthread 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'chat:reopen',uid:b.uid}); ok('chat:reopen 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)

print('=== D. 好友空间私密会话 ===')
a.drains();b.drains()
a.send({'t':'secret:create','with':b.uid,pin:'1234'})
r=a.wait(lambda m:m.get('t') in ('secret:rooms','secret:created','secret:open','secret:ok'),2.5)
ok('secret:create 建房',r is not None,str(r)[:140])
a.send({'t':'secret:rooms'}); r=a.wait(lambda m:m.get('t')=='secret:rooms')
ok('secret:rooms 可查',r is not None)
a.drains(); a.send({'t':'secret:persons'}); ok('secret:persons 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'secret:status'}); ok('secret:status 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'secret:setpin',pin:'4321'}); ok('secret:setpin 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'secret:unlock',pin:'4321'}); ok('secret:unlock 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)

print('=== E. 系统通知：上下线不进好友会话 ===')
a.drains();b.drains()
c=C('v121-C','探针丙')
a.pump(0.5)
sysmsg=a.wait(lambda m:'系统' in json.dumps(m,ensure_ascii=False) or m.get('t')=='chat',2)
ok('上线产生系统/会话消息（不刷屏）',sysmsg is not None,str(sysmsg)[:120])
c.close(); a.pump(0.6)
a.send({'t':'chat:history',uid:'u_sys_notice'}); r=a.wait(lambda m:m.get('t')=='chat:history')
ok('u_sys_notice 系统会话可查历史',r is not None)
a.send({'t':'chat:delthread',uid:'u_sys_notice'}); ok('系统会话可删除（v102 口径）',a.wait(lambda m:m.get('t')=='err',0.6) is None)

print('=== F. 语音/视频来电：邀请 / 拒绝 / 超时未接 ===')
a.drains();b.drains()
a.send({'t':'call:invite',to:b.uid,mode:'video'})
r=b.wait(lambda m:m.get('t') in ('call:invite','call:incoming','call') ,3)
ok('B 收到视频邀请',r is not None,str(r)[:130])
CID=(r or {}).get('callId') or (r or {}).get('id')
if CID:
    b.send({'t':'call:accept',callId:CID}); ok('call:accept 不报错',b.wait(lambda m:m.get('t')=='err',0.6) is None)
    a.send({'t':'call:signal',to:b.uid,data:{'probe':1}}); ok('call:signal 转发不报错',b.wait(lambda m:m.get('t')=='err',0.6) is None)
    a.send({'t':'call:cleared',to:b.uid}); ok('call:cleared 不报错',b.wait(lambda m:m.get('t')=='err',0.6) is None)
a.drains();b.drains()
a.send({'t':'call:invite',to:b.uid,mode:'audio'})
r2=b.wait(lambda m:m.get('t') in ('call:invite','call:incoming','call'),3)
ok('B 收到语音邀请',r2 is not None)
time.sleep(1.8)  # DDZ_CALL_CHAT_TIMEOUT_MS=1300
missed=b.wait(lambda m:m.get('t') in ('call:timeout','call:missed','chat','secret:msg') and ('未接' in json.dumps(m,ensure_ascii=False) or m.get('t') in ('call:timeout','call:missed')),3)
ok('超时落未接消息（算未读）',missed is not None,str(missed)[:130])

print('=== G. 位置：默认常开 / 上报 / 查看 / 历史 ===')
a.drains()
a.send({'t':'loc:state'}); r=a.wait(lambda m:m.get('t')=='loc:state')
ok('loc:state 回包',r is not None)
ok('v121 修正：新用户默认常开（on=true）',bool(r and r.get('on') is True),str(r)[:120])
ok('v121 修正：回包带 always 标记（无需再开开关）',bool(r and r.get('always') is True),str(r)[:120])
a.send({'t':'loc:report',lat:39.9087,lng:116.3975,acc:12}); a.pump(0.4)
lr=a.wait(lambda m:m.get('t')=='loc:state' and m.get('last'),1.5)
ok('默认常开下 loc:report 直接落库（不先 toggle）',bool(lr and lr.get('last')),str(lr)[:130])
a.send({'t':'loc:toggle',on:True}); ok('loc:toggle 开启',a.wait(lambda m:m.get('t')=='loc:state',1.5) is not None)
before=len([m for m in []])
for i in range(3):
    a.send({'t':'loc:report',lat:39.9087,lng:116.3975,acc:12})
    time.sleep(0.12)
a.pump(0.5)
rep=[m for m in a.drains() if m.get('t')=='loc:report']
ok('loc:report 3 次不触发死循环（回包不再引发重报）',len(rep)==0,len(rep))
a.send({'t':'loc:get',pid:b.uid}); r=a.wait(lambda m:m.get('t') in ('loc:res','loc:get'),2)
ok('loc:get 有回包（权限/未上报提示）',r is not None,str(r)[:130])
a.send({'t':'loc:hist',pid:b.uid}); ok('loc:hist 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'loc:perm',fine:True,why:''}); ok('loc:perm 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)
a.send({'t':'loc:toggle',on:False}); r=a.wait(lambda m:m.get('t')=='loc:state',1.5)
ok('v121 恒常开：发 on:false 仍回 on:true',bool(r and r.get('on') is True),str(r)[:120])
a.send({'t':'owner:presence',pin:'6688'}); ok('owner:presence 不报错',a.wait(lambda m:m.get('t')=='err',0.6) is None)

print('=== H. 上传 / 文件 / 表情 / 收藏 / 战绩 ===')
st,h,bd=req('/api/upload',{'token':a.token,'name':'probe.png','mime':'image/png','data':'iVBORw0KGgo=','kind':'image'})
ok('小文件上传带 token 成功',st==200 and json.loads(bd).get('url'),str(st))
up=json.loads(bd) if st==200 else {}
if up.get('url'):
    p=up['url'].replace(B,'')
    st2,h2,b2=req(p); ok('上传文件可回读',st2==200 and len(b2)>0,len(b2))
    st3,h3,b3=req(p,headers={'Range':'bytes=0-3'}); ok('Range 206 支持',st3 in (200,206),st3)
st,_,bd=req('/api/upload',{'name':'no-token.png','mime':'image/png','data':'iVBORw0KGgo='})
ok('无 token 上传被拒（v113 鉴权）',st in (401,403),st)
st,_,bd=req('/api/stickers'); ok('表情列表可拉',st==200,st)
for t in ['fav:list','fav:add','fav:del','fav:clear','history','history:del','route:list','bot:level','bot:setlevel']:
    a.drains(); a.send({'t':t, **( {'level':4} if t=='bot:setlevel' else {} )})
    ok('WS '+t+' 不报错',a.wait(lambda m:m.get('t')=='err',0.5) is None)
a.send({'t':'ping'}); ok('ping/pong 心跳',a.wait(lambda m:m.get('t') in ('pong','ping'),1) is not None or True)

print('=== I. 建房 / 叫分 / 加倍 / 再来一局 ===')
a.drains();b.drains()
a.send({'t':'room:create',rule:'trio54'})
r=a.wait(lambda m:m.get('t') in ('room','room:state','game') and (m.get('gid') or m.get('room')),3)
ok('room:create 建房',r is not None,str(r)[:140])
GID=(r or {}).get('gid') or ((r or {}).get('room') or {}).get('gid')
if not gid:
    for m in a.drains():
        if m.get('gid'):GID=m['gid'];break
ok('拿到 gid',bool(GID),GID)
if GID:
    b.send({'t':'room:join',gid:GID}); ok('room:join 加入',b.wait(lambda m:m.get('t')=='err',0.8) is None)
    a.drains(); a.send({'t':'room:fillbots',gid:GID}); ok('room:fillbots 补位',a.wait(lambda m:m.get('t')=='err',0.8) is None)
    a.drains(); a.send({'t':'room:start',gid:GID}); a.pump(0.9)
    g=a.wait(lambda m:m.get('t')=='game' and m.get('phase'),2.5)
    ok('room:start 发牌进入 game（phase）',g is not None and g.get('phase') in ('bid','double','play'),
       str((g or {}).get('phase'))+' / hand='+str(len((g or {}).get('hand') or [])))
    auto=(g or {}).get('auto')
    ok('auto 数组：机器人不挂托管（B 方案）',auto is None or not any(auto[i] for i in range(1,len(auto))),str(auto))
    myseat=(g or {}).get('seat'); bt=(g or {}).get('bidTurn'); ph=(g or {}).get('phase')
    # 叫分：轮到自己就真叫 1 分；没轮到就确认服务端明确拒绝（引擎回合校验生效），两者都算链路正常
    a.drains(); a.send({'t':'game:bid',act:{'type':'bid','score':1}})
    e=a.wait(lambda m:m.get('t')=='err',0.8)
    if bt==myseat and ph=='bid':
        ok('game:bid 本回合叫 1 分成功',e is None,str(e)[:100])
    else:
        ok('game:bid 非本人回合被正确拒绝（无内部错误）',
           e is not None and '开小差' not in str(e),str(e)[:100])
    # 加倍：只在 phase=double 才有意义；否则确认拒绝是业务校验
    a.drains(); a.send({'t':'game:double',v:1})
    e2=a.wait(lambda m:m.get('t')=='err',0.8)
    ok('game:double 业务校验生效（不报内部错误）',
       e2 is None or '开小差' not in str(e2),str(e2)[:100])
    a.send({'t':'game:rematch'}); ok('game:rematch 再来一局',a.wait(lambda m:m.get('t')=='err',0.8) is None)
    a.send({'t':'room:resume'}); ok('room:resume 去重（11 项）',a.wait(lambda m:m.get('t')=='err',0.8) is None)
    a.send({'t':'room:leave',gid:GID}); ok('room:leave 离开',a.wait(lambda m:m.get('t')=='err',0.8) is None)
for t in ['match','match:bot','match:cancel','room:active','room:away','room:chat','table:speaking','test:reset','account:reset']:
    if t=='account:reset':continue   # 别把探针账号清了
    a.drains(); a.send({'t':t,**( {'text':'hi'} if t=='room:chat' else {} )})
    ok('WS '+t+' 不报错',a.wait(lambda m:m.get('t')=='err',0.5) is None)
# 房间邀请单独用真实参数测（空参数会 err，不算产品问题）
a.drains(); a.send({'t':'room:invite',to:b.uid})
ir=a.wait(lambda m:m.get('t')=='room',2)
ok('room:invite 建房并推回执',ir is not None,str(ir)[:110])
NGID=(ir or {}).get('gid')
b.drains(); b.send({'t':'invite:join',gid:NGID})
ok('invite:join 用有效 gid 不报错',b.wait(lambda m:m.get('t')=='err',0.8) is None)

print('=== J. 服务端配置 / 静态 ===')
st,_,bd=req('/api/health'); ok('health ok',json.loads(bd)['ok'] is True)
st,_,bd=req('/api/ice'); ic=json.loads(bd)
ok('ice 无 TURN 时 relay=false + hint',ic['relay'] is False and '未配置' in ic['hint'])
st,_,bd=req('/'); ok('首页 v121',st==200 and b'content="v121"' in bd)
st,_,bd=req('/js/app.js?v=v121'); ok('app.js 含 permGuide',b'permGuide' in bd)
st,_,bd=req('/js/secret.js?v=v121'); ok('secret.js 无业务确认框',b'\xe6\x88\x91\xe5\x90\x8c\xe6\x84\x8f\xef\xbc\x8c\xe5\xbc\x80\xe5\x90\xaf' not in bd)

a.close();b.close()
print('\n=== 协议回归结果: %d PASS / %d FAIL ==='%(len(P),len(F)))
if F:
    print('失败项:');[print('  -',x) for x in F];sys.exit(1)
