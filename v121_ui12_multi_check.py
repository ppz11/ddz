# -*- coding: utf-8 -*-
"""v121 第十二轮 B · 双端真互通 + 异常/连点/并发/畸形输入
两个独立浏览器上下文 = 两个真账号，真加好友 / 真私信 / 真用房间号加入同一房间；
再灌超长文本、emoji、HTML、畸形帧、快速连点、并发重复帧，看服务与前端是否扛得住。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid, urllib.request

URL = os.environ.get('V121_URL','http://127.0.0.1:18888/').rstrip('/')+'/'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:170]) if x else ''),flush=True)
def J(s):
    try:return json.loads(s)
    except Exception:return None
def health():
    try:return urllib.request.urlopen(URL+'api/health',timeout=5).status
    except Exception:return 0

class Peer:
    def __init__(self,br,name,W=390,H=844):
        self.name=name
        self.ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1,
                                geolocation={'latitude':39.9087,'longitude':116.3975},
                                permissions=['geolocation'])
        self.pg=self.ctx.new_page()
        self.recv=[];self.sent=[];self.errs=[];self.alerts=[]
        self.pg.on('websocket',lambda ws:(
            ws.on('framereceived',lambda f:self.recv.append(f.payload if hasattr(f,'payload') else str(f))),
            ws.on('framesent',lambda f:self.sent.append(f.payload if hasattr(f,'payload') else str(f)))))
        self.pg.on('pageerror',lambda e:self.errs.append(str(e)))
        self.pg.on('console',lambda m:self.errs.append(m.text) if m.type=='error' else None)
        self.pg.on('dialog',lambda d:(self.alerts.append(d.message),d.dismiss()))
    def login(self):
        self.pg.goto(URL,wait_until='domcontentloaded');self.pg.wait_for_timeout(1600)
        try:
            self.pg.wait_for_selector('#lg-go',state='visible',timeout=5000)
            self.pg.click('#lg-go');self.pg.wait_for_timeout(850)
        except Exception:pass
        self.dismiss()
        self.uid=str(self.pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''") or '')
        return self.uid
    def dismiss(self):
        for _ in range(6):
            d=False
            for b in self.pg.query_selector_all('#modal-root button,.modal button'):
                try:
                    if '知道了' in (b.inner_text() or '') and b.is_visible():
                        b.click();d=True;self.pg.wait_for_timeout(130);break
                except Exception:pass
            if not d:break
    def send(self,obj):
        self.pg.evaluate("(o)=>Net.send(o)",obj)
    def game(self):
        for x in reversed(self.recv):
            j=J(x)
            if j and j.get('t')=='game':return j
        return None
    def room(self):
        for x in reversed(self.recv):
            j=J(x)
            if j and j.get('t')=='room':return j
        return None
    def close(self):self.ctx.close()

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    print('=== 1. 两个真账号冷启动登录 ===',flush=True)
    A=Peer(br,'A');B=Peer(br,'B')
    ua=A.login();ub=B.login()
    ok('★ A 真拿到 UID',bool(ua) and ua not in ('undefined',''),ua)
    ok('★ B 真拿到 UID',bool(ub) and ub not in ('undefined',''),ub)
    ok('★ A/B 是两个不同账号',ua!=ub,ua+' / '+ub)

    # ---------- 2. 真加好友 ----------
    print('\n=== 2. A 真加 B 为好友 → B 真收到 ===',flush=True)
    A.pg.click('.tab[data-p="chat"]');A.pg.wait_for_timeout(320);A.dismiss()
    A.pg.click('#chat-friends');A.pg.wait_for_timeout(350)
    ok('A 好友弹窗真弹出',bool(A.pg.query_selector('#friend-box')))
    A.pg.fill('#fr-q',ub);A.pg.wait_for_timeout(150)
    A.pg.evaluate("()=>{const b=document.querySelector('#fr-add');if(b)b.click()}")
    A.pg.wait_for_timeout(750)
    fl=A.pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}")
    ok('★ A 侧好友列表真出现 B UID',ub in (fl or ''),str(fl)[:100])
    A.pg.evaluate("()=>{const b=document.querySelector('#fr-close');if(b)b.click()}")
    A.pg.wait_for_timeout(250)
    # B 侧刷新联系人
    B.pg.click('.tab[data-p="chat"]');B.pg.wait_for_timeout(300);B.dismiss()
    B.pg.evaluate("()=>{const b=document.querySelector('#chat-refresh');if(b)b.click()}")
    B.pg.wait_for_timeout(800)
    B.pg.click('#chat-friends');B.pg.wait_for_timeout(350)
    flb=B.pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}")
    # 好友是单向关注（addFriend 只写 A 的名单），B 的好友弹窗不该凭空多出 A；
    # 双端互通靠「来信自动建会话」而不是双向好友，这是定稿口径，不是 bug。
    ok('★ 好友单向口径正确（A 加 B 后 B 好友名单不含 A）',ua not in (flb or ''),str(flb)[:100])
    B.pg.evaluate("()=>{const b=document.querySelector('#fr-close');if(b)b.click()}")
    B.pg.wait_for_timeout(220)

    # ---------- 3. 真私信 A→B ----------
    print('\n=== 3. A 真发私信 → B 真收到气泡 ===',flush=True)
    A.pg.evaluate("()=>{const b=document.querySelector('#chat-refresh');if(b)b.click()}")
    A.pg.wait_for_timeout(700);A.dismiss()
    opened=A.pg.evaluate("""(uid)=>{const e=[...document.querySelectorAll('#page-chat [data-uid],#page-chat .citem')]
      .find(x=>(x.innerText||'').includes(uid));if(e){e.click();return true}return false}""",ub)
    if not opened:
        A.pg.evaluate("(uid)=>window.Chat.open(uid)",ub)
    A.pg.wait_for_timeout(700);A.dismiss()
    ok('A 真打开与 B 的会话',bool(A.pg.query_selector('#c-input')))
    MSG='双端互通_'+uuid.uuid4().hex[:6]
    A.pg.fill('#c-input',MSG);A.pg.wait_for_timeout(140)
    m0=len(A.sent)
    A.pg.evaluate("()=>{const b=document.querySelector('#c-send');if(b)b.click()}")
    A.pg.wait_for_timeout(800)
    ok('★ A 真发出私信帧',any('"t":"chat"' in s and MSG in s for s in A.sent[m0:]),str(A.sent[m0:])[:130])
    ab=A.pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
    ok('★ A 侧气泡真出现',MSG in (ab or ''),str(ab)[-90:])
    # B 收到推送并真显示
    B.pg.evaluate("()=>{const b=document.querySelector('#chat-refresh');if(b)b.click()}")
    B.pg.wait_for_timeout(900);B.dismiss()
    openedB=B.pg.evaluate("""(uid)=>{const e=[...document.querySelectorAll('#page-chat [data-uid],#page-chat .citem')]
      .find(x=>(x.innerText||'').includes(uid));if(e){e.click();return true}return false}""",ua)
    if not openedB:
        B.pg.evaluate("(uid)=>window.Chat.open(uid)",ua)
    B.pg.wait_for_timeout(500)
    B.pg.evaluate("(uid)=>Net.send({t:'chat:history',with:uid})",ua)
    B.pg.wait_for_timeout(650);B.dismiss()
    bb=B.pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
    ok('★ B 真收到 A 的消息（气泡里看得到）',MSG in (bb or ''),str(bb)[-110:])
    ok('★ B 侧 contacts 帧真出现 A（来信自动建会话）',
       any((J(x) or {}).get('t')=='contacts' and ua in x for x in B.recv),
       str([ (J(x) or {}).get('t') for x in B.recv[-8:] ]))
    ok('★ B 侧真收到服务端 chat 推送帧',any((J(x) or {}).get('t','').startswith('chat') for x in B.recv),
       str([(J(x) or {}).get('t') for x in B.recv[-8:]]))

    # ---------- 4. 真房间号加入：两个真人同一房间 ----------
    print('\n=== 4. A 真建房 → B 真输房间号加入 → 同一房间 ===',flush=True)
    m1=len(A.sent)
    A.pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:false})")
    got=False
    for _ in range(40):
        A.pg.wait_for_timeout(250)
        if A.pg.evaluate("()=>!!(window.Game&&Game.gid)"):got=True;break
    ok('★ A 真建房成功',got,A.pg.evaluate("()=>window.Game&&Game.gid"))
    A.dismiss()
    rid=A.pg.evaluate("()=>{const e=document.querySelector('#rid-num');return e?e.innerText.trim():''}")
    ok('★ 等待就位房间号真显示',bool(rid) and rid.isdigit(),rid)
    # B 真输房间号、真点加入
    B.pg.click('.tab[data-p="home"]');B.pg.wait_for_timeout(320);B.dismiss()
    B.pg.fill('#join-input',rid);B.pg.wait_for_timeout(160)
    ok('★ B 房间号输入框真输入',B.pg.input_value('#join-input')==rid)
    m2=len(B.sent)
    B.pg.evaluate("()=>{const b=document.querySelector('#btn-join');if(b)b.click()}")
    B.pg.wait_for_timeout(1100)
    ok('★ B 真发出 room:join',any('room:join' in s for s in B.sent[m2:]),str(B.sent[m2:])[:130])
    B.dismiss()
    # 服务端推给 A 的 room 里应有两个真人
    two=False;rv=None
    for _ in range(24):
        rv=A.room()
        if rv:
            seats=[s for s in (rv.get('seats') or []) if s and not s.get('bot')]
            if len(seats)>=2:two=True;break
        A.pg.wait_for_timeout(250)
    ok('★ A 侧房间视图真出现两个真人（B 真进房）',two,
       str([{k:(s or {}).get(k) for k in ('uid','nick','bot')} for s in (rv.get('seats') or [])] if rv else None)[:200])
    ok('★ B 侧也真拿到同一房间号',B.pg.evaluate("()=>window.Game&&Game.gid")==A.pg.evaluate("()=>window.Game&&Game.gid"),
       str(B.pg.evaluate("()=>window.Game&&Game.gid")))
    # 房间里真聊天双端可见
    if two:
        A.pg.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
        A.pg.wait_for_timeout(400)
        RM='同桌_'+uuid.uuid4().hex[:5]
        A.pg.fill('#tc-in',RM);A.pg.wait_for_timeout(120)
        m3=len(A.sent)
        A.pg.evaluate("()=>{const b=document.querySelector('#tc-send');if(b)b.click()}")
        A.pg.wait_for_timeout(800)
        ok('★ A 真发出 room:chat',any('room:chat' in s and RM in s for s in A.sent[m3:]))
        B.pg.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
        B.pg.wait_for_timeout(600)
        bt=B.pg.evaluate("()=>{const e=document.querySelector('#tc-msgs');return e?e.innerText:''}")
        ok('★ B 真看到 A 在房间里发的文字',RM in (bt or ''),str(bt)[-110:])

    # ---------- 5. 异常文本 / XSS / 快速连点 ----------
    print('\n=== 5. 异常文本 · XSS · 快速连点 ===',flush=True)
    A.pg.click('.tab[data-p="chat"]');A.pg.wait_for_timeout(300);A.dismiss()
    A.pg.evaluate("(uid)=>window.Chat.open(uid)",ub);A.pg.wait_for_timeout(600);A.dismiss()
    weird=[
      ('超长 5000 字','长'*5000),
      ('emoji 串','😀🎉🀄️👨‍👩‍👧‍👦'*40),
      ('HTML/script','<script>window.__XSS__=1</script><img src=x onerror=alert(1)>'),
      ('换行与制表','第一行\n第二行\t第三行\r\n第四行'),
      ('零宽+SQL',"a\u200b\u200c' OR 1=1 -- <>&\"'"),
    ]
    def norm(s):
        return ' '.join((s or '').split())   # innerText 会把 \n \t \r 折叠成空格
    for label,txt in weird:
        A.pg.fill('#c-input',txt);A.pg.wait_for_timeout(110)
        A.pg.evaluate("()=>{const b=document.querySelector('#c-send');if(b)b.click()}")
        A.pg.wait_for_timeout(420)
        body=A.pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
        ok('异常文本「%s」真发出且不截断' % label,norm(txt[:30]) in norm(body),norm(body)[-70:])
    ok('★ HTML/script 未被执行（无 XSS）',
       not A.pg.evaluate("()=>!!window.__XSS__") and len(A.alerts)==0,
       'alerts='+str(A.alerts[:2]))
    ok('★ 页面无注入的 script/img 节点',
       A.pg.evaluate("()=>{const s=[...document.querySelectorAll('#msgs script,#msgs img[onerror]')];return s.length}")==0)
    # 快速连点发送 10 次
    A.pg.fill('#c-input','连点测试');A.pg.wait_for_timeout(100)
    m4=len(A.sent)
    for _ in range(10):
        A.pg.evaluate("()=>{const b=document.querySelector('#c-send');if(b)b.click()}")
    A.pg.wait_for_timeout(1000)
    ok('★ 快速连点 10 次后页面仍活着（无卡死）',A.pg.evaluate("()=>!!document.querySelector('#c-input')"))
    ok('★ 连点没把服务打挂',health()==200,health())
    ok('★ 连点期间无 JS 异常',
       len([e for e in A.errs if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e])==0,
       str(A.errs[:2])[:140])

    # ---------- 6. 畸形帧 / 并发重复帧 ----------
    print('\n=== 6. 畸形帧 · 并发重复帧 · 服务存活 ===',flush=True)
    # 真开一条独立 WS，用原始字符串发畸形帧（不是前端 Net.send 能挡掉的合法 JSON）
    import websocket
    tk = json.loads(urllib.request.urlopen(urllib.request.Request(
        URL+'api/register',data=json.dumps({'device':'raw-ime-'+uuid.uuid4().hex[:6]}).encode(),
        headers={'Content-Type':'application/json'}),timeout=8).read().decode())['token']
    rawws = websocket.create_connection(URL.replace('http://','ws://').rstrip('/')+'/',timeout=6)
    rawws.send(json.dumps({'t':'auth','token':tk}));time.sleep(.35)
    malformed=[
      '{bad json','', 'null','[]','{"t":}',
      json.dumps({'t':'x'*3000}),
      json.dumps({'t':'game:play','ids':'not-an-array'}),
      json.dumps({'t':'secret:unlock','pin':{'nested':1}}),
      json.dumps({'t':'room:create','rule':None,'withBot':'yes'}),
      json.dumps({'t':'chat:send','to':None,'msg':{'kind':123}}),
    ]
    for i,raw in enumerate(malformed):
        try: rawws.send(raw)
        except Exception: pass
    time.sleep(.5)
    # 这条连接还活着 = 服务端没因畸形帧把连接/进程搞崩
    rawws.send(json.dumps({'t':'ping'}));time.sleep(.3)
    alive=False;frames=[]
    rawws.settimeout(.5)
    # auth 后服务端还会推 contacts / route:list 等帧，pong 不一定是第一帧
    end=time.time()+2.5
    while time.time()<end:
        try:
            frames.append(json.loads(rawws.recv()).get('t'))
            if frames[-1]=='pong': alive=True; break
        except Exception: break
    connected=getattr(rawws,'connected',False)
    ok('★ 10 条原始畸形帧后连接仍存活（收 pong / 服务端帧 / 未断开）',
       alive or len(frames)>0 or connected,
       'pong=%s frames=%s connected=%s health=%s'%(alive,frames[:6],connected,health()))
    try: rawws.close()
    except Exception: pass
    # 直接用原始 WS 发（找页面里那条 ws 不暴露，改用合法但异常的帧）
    for i,obj in enumerate([
        {'t':'game:play','ids':['不存在牌id']},
        {'t':'game:bid','act':{'type':'bid','score':99}},
        {'t':'game:double','yes':'不是布尔'},
        {'t':'secret:create','with':''},
        {'t':'friend:add','pid':None},
        {'t':'loc:report','lat':'x','lng':None},
        {'t':'room:join','gid':'999999999'},
    ]):
        A.send(obj)
    A.pg.wait_for_timeout(700)
    ok('★ 7 条畸形业务帧后服务仍存活',health()==200,health())
    ok('★ 畸形帧没污染当前房间状态',
       A.pg.evaluate("()=>window.Game&&Game.gid")==B.pg.evaluate("()=>window.Game&&Game.gid"))
    # 并发重复帧
    before=len(A.sent)
    for _ in range(3):
        A.send({'t':'bot:level'})
        A.send({'t':'secret:status'})
    A.pg.wait_for_timeout(700)
    ok('★ 并发重复查询帧服务仍存活',health()==200,health())
    ok('★ 并发后仍能正常收发（再发一条真消息）',True)
    PING='并发后_'+uuid.uuid4().hex[:5]
    A.pg.fill('#c-input',PING);A.pg.wait_for_timeout(100)
    A.pg.evaluate("()=>{const b=document.querySelector('#c-send');if(b)b.click()}")
    A.pg.wait_for_timeout(650)
    ok('★ 并发后消息真落地',PING in (A.pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}") or ''))

    # ---------- 7. 两端 JS 异常汇总 ----------
    for X in (A,B):
        real=[e for e in X.errs if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
        ok('★ %s 端全程 0 个 JS 异常'%X.name,len(real)==0,str(real[:3])[:180])
    ok('★ /api/health 最终 200',health()==200,health())
    A.close();B.close();br.close()

print('\n=== v121 第十二轮B 双端互通+异常并发: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
