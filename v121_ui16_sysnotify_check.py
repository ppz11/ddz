# -*- coding: utf-8 -*-
"""v121 第十六轮 · 全服上下线也弹通知栏 / 铃震 / 角标

用户定夺：弹真实消息还是营销广告，看【是否开了隐私模式】以及
【会话是否被拉入了好友空间】——完全沿用既有 Notifier v92 三态口径：
  未拉入好友空间 + 隐私关  → 真实「昵称：已上线 / 已离线」
  未拉入好友空间 + 隐私开  → 营销广告
  已拉入好友空间（不论开关）→ 营销广告
真 Chromium（注入原生通知桥抓真实推送文案）+ 真 WS 账号触发上下线事件。
"""
from playwright.sync_api import sync_playwright
import json, time, urllib.request, urllib.error, websocket, sys, os, uuid

B = os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/')
WSU = B.replace('http://','ws://').replace('https://','wss://')+'/'
URL = B+'/'
DB = '/data/workspace/_v121final5/data/db.json'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:210]) if x else ''),flush=True)
def J(s):
    try:return json.loads(s)
    except Exception:return None
def req(path,data=None):
    d=None if data is None else json.dumps(data).encode()
    h={'Content-Type':'application/json'} if d else {}
    r=urllib.request.Request(B+path,data=d,headers=h)
    try:
        with urllib.request.urlopen(r,timeout=12) as f:return f.status,f.read()
    except urllib.error.HTTPError as e:return e.code,e.read()

HOOK="""()=>{
  window.__NOTIF__=[];window.__BADGE__=[];window.__CANCEL__=[];
  window.DDZNative={
    notifyMsg:function(t,b,id){window.__NOTIF__.push({t:String(t),b:String(b),id:id})},
    notifyMsgEx:function(t,b,id,badge,s,v){window.__NOTIF__.push({t:String(t),b:String(b),id:id,badge:badge,s:s,v:v})},
    setBadge:function(n){window.__BADGE__.push(n)},
    cancelNotify:function(id){window.__CANCEL__.push(id)},
    startPush:function(){},wsStart:function(){},wsAlert:function(){},
    setOrientation:function(){},setImmersive:function(){},setPicking:function(){},
    vibrate:function(){},speak:function(){},ttsReady:function(){return 0},
    ttsStop:function(){},ttsTune:function(){},startRecord:function(){},
    saveCached:function(){return 'ok'},saveFile:function(){return 'ok'},
    cacheBase:function(){return ''},cacheFetch:function(){return ''}
  }}"""
def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(110)

class Peer:
    def __init__(self,br,name):
        self.name=name
        self.ctx=br.new_context(viewport={'width':390,'height':844},device_scale_factor=1)
        self.pg=self.ctx.new_page();self.recv=[];self.errs=[]
        self.pg.on('websocket',lambda ws:ws.on('framereceived',
            lambda f:self.recv.append(f.payload if hasattr(f,'payload') else str(f))))
        self.pg.on('pageerror',lambda e:self.errs.append(str(e)))
        self.pg.on('console',lambda m:self.errs.append(m.text) if m.type=='error' else None)
    def login(self):
        self.pg.goto(URL,wait_until='domcontentloaded');self.pg.wait_for_timeout(1600)
        try:self.pg.click('#lg-go',timeout=5000);self.pg.wait_for_timeout(850)
        except Exception:pass
        dismiss(self.pg);self.pg.evaluate(HOOK)
        self.uid=str(self.pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''") or '')
        self.pg.evaluate("()=>App.setDisguise(false)")
        return self.uid
    def send(self,o):self.pg.evaluate("(o)=>Net.send(o)",o)
    def evs(self,pid=None,after=0):
        out=[]
        for x in self.recv[after:]:
            m=J(x)
            if m and m.get('t')=='sys:event' and m.get('ev'):
                if pid is None or str(m['ev'].get('pid'))==str(pid):out.append(m['ev'])
        return out
    def notif(self):return self.pg.evaluate("()=>window.__NOTIF__")
    def badges(self):return self.pg.evaluate("()=>window.__BADGE__")
    def cancel(self):return self.pg.evaluate("()=>window.__CANCEL__")
    def clear(self):
        self.pg.evaluate("""()=>{window.__NOTIF__.length=0;window.__BADGE__.length=0;
          window.__CANCEL__.length=0;
          try{Object.keys(Notifier.__pending()).forEach(k=>Notifier.cancelByKey(k))}catch(e){}
          window.__NOTIF__.length=0;window.__BADGE__.length=0;window.__CANCEL__.length=0}""")
    def ad(self,seed):return self.pg.evaluate("(s)=>ADS.notifyFor(s)",seed)
    def close(self):self.ctx.close()

class WSC:
    """纯 WS 账号：用来触发真实上下线事件。"""
    def __init__(self,tag,token=None,uid=None):
        self.tag=tag
        if token is None:
            st,b=req('/api/register',{'device':'u16-'+tag+'-'+uuid.uuid4().hex[:5]})
            self.reg=json.loads(b);self.uid=self.reg['uid'];self.token=self.reg['token']
        else:
            self.uid=uid;self.token=token;self.reg=None
        self.ws=websocket.create_connection(WSU,timeout=6);self.frames=[]
        self.send({'t':'auth','token':self.token});self.pump(1.0)
        self.pid=self._pid()
    def _pid(self):
        try:
            d=json.load(open(DB,encoding='utf-8'))
            return str((d['users'].get(str(self.uid)) or {}).get('pid') or '')
        except Exception:return ''
    def send(self,o):self.ws.send(json.dumps(o,ensure_ascii=False))
    def pump(self,sec=0.5):
        self.ws.settimeout(0.15);end=time.time()+sec
        while time.time()<end:
            try:
                f=self.ws.recv()
                if f:self.frames.append(f)
            except Exception:pass
        self.ws.settimeout(6)
    def myevents(self):
        return [J(x) for x in self.frames if (J(x) or {}).get('t')=='sys:event'
                and str((J(x).get('ev') or {}).get('pid'))==str(self.pid)]
    def close(self):
        try:self.ws.close()
        except Exception:pass

def reconnect(old):
    """同 token 重连：先断（离线事件）再连（上线事件），pid 不变。"""
    old.close();time.sleep(0.7)
    return WSC(old.tag+'-r',token=old.token,uid=old.uid)

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',
        args=['--no-sandbox','--disable-dev-shm-usage'])
    A=Peer(br,'A');ua=A.login()
    ok('★ A 真登录（Chromium）',bool(ua),ua)

    print('\n=== 1. 协议层：本人上下线不给自己推事件 ===',flush=True)
    X=WSC('self');X.pump(0.9)
    ok('★ 本人登录时自己收不到 sys:event（不给自己弹通知）',
       len(X.myevents())==0 and bool(X.pid),str(X.myevents()[:2])[:150])
    X.close()

    print('\n=== 2. 未开隐私 + 未拉入好友空间 → 真实「昵称：已上线」 ===',flush=True)
    A.clear();m0=len(A.recv)
    C1=WSC('C1');A.pg.wait_for_timeout(950);dismiss(A.pg)
    ev1=(A.evs(C1.pid,m0) or [{}])[-1]
    ok('★ A 收到 C1 的全服上线事件',bool(ev1) and ev1.get('online') is True,str(ev1)[:170])
    n1=A.notif()
    ok('★ 真弹了一条通知（不是静默）',len(n1)>0,str(n1[-2:])[:190])
    last=n1[-1] if n1 else {}
    ok('★ 通知是真实文案：标题=昵称、内容=已上线',
       bool(ev1) and last.get('t')==str(ev1.get('nick') or '') and '已上线' in str(last.get('b') or ''),
       str(last)[:190])
    ad1=A.ad('sysev_'+str(ev1.get('id') or ''))
    ok('★ 不是营销广告（与 ADS 稳定文案不同）',
       last.get('t')!=ad1['title'] and last.get('b')!=ad1['body'],str(ad1)[:150])
    ok('★ 铃震随通知下发（s=1, v=1）',last.get('s')==1 and last.get('v')==1,str(last)[:150])
    ok('★ 角标是纯数字且 ≥1',all(isinstance(x,int) for x in A.badges())
       and any(x>=1 for x in A.badges()),str(A.badges()[-4:]))

    print('\n=== 3. 开了隐私 + 未拉入 → 营销广告（不泄露昵称） ===',flush=True)
    A.pg.evaluate("()=>App.setDisguise(true)");A.pg.wait_for_timeout(320)
    ok('★ 隐私开关确实开了',A.pg.evaluate("()=>!!App.disguise()"))
    A.clear();m0=len(A.recv)
    C2=WSC('C2');A.pg.wait_for_timeout(950);dismiss(A.pg)
    ev2=(A.evs(C2.pid,m0) or [{}])[-1]
    n2=A.notif();l2=n2[-1] if n2 else {}
    ad2=A.ad('sysev_'+str(ev2.get('id') or ''))
    ok('★ 隐私开：仍真推了一条通知（铃震/角标照给）',
       len(n2)>0 and l2.get('s')==1 and l2.get('v')==1,str(l2)[:190])
    ok('★ 隐私开：推的是 ADS 稳定营销广告',
       l2.get('t')==ad2['title'] and l2.get('b')==ad2['body'],str(ad2)[:150])
    ok('★ 隐私开：通知里不含 C2 昵称 / 不含「已上线」',
       str(ev2.get('nick') or '') not in (str(l2.get('t'))+str(l2.get('b')))
       and '已上线' not in str(l2.get('b') or ''),str(l2)[:190])

    print('\n=== 4. 未开隐私 + 会话已拉入好友空间 → 广告（与开关无关） ===',flush=True)
    A.pg.evaluate("()=>App.setDisguise(false)");A.pg.wait_for_timeout(300)
    C3=WSC('C3')
    A.send({'t':'friend:add','q':C3.uid,'via':'secret'});A.pg.wait_for_timeout(900);dismiss(A.pg)
    ok('★ A 真把 C3 拉进好友空间（ChatRoute.has=true）',
       A.pg.evaluate("(p)=>!!(window.ChatRoute&&ChatRoute.has(p))",C3.pid),
       'C3.pid=%s'%C3.pid)
    ok('★ 隐私开关此刻确为关（证明广告只由好友空间归属决定）',
       A.pg.evaluate("()=>!App.disguise()"))
    A.clear();m0=len(A.recv)
    C3b=reconnect(C3);A.pg.wait_for_timeout(1100);dismiss(A.pg)
    ev4=(A.evs(C3.pid,m0) or [{}])[-1]
    ok('★ 加好友之后 C3 真产生了新的上线事件',
       bool(ev4) and ev4.get('online') is True,str(ev4)[:170])
    n4=A.notif();l4=n4[-2] if len(n4)>=2 else (n4[-1] if n4 else {})
    # 找与 ev4 对应的那条（离线 + 上线共两条，取最后一条 = 上线）
    l4=n4[-1] if n4 else {}
    ad4=A.ad('sysev_'+str(ev4.get('id') or ''))
    ok('★ 好友空间归属：推的是 ADS 稳定营销广告',
       l4.get('t')==ad4['title'] and l4.get('b')==ad4['body'],str(ad4)[:150])
    ok('★ 好友空间归属：不泄露 C3 昵称 / 不出现「已上线」',
       str(ev4.get('nick') or '') not in (str(l4.get('t'))+str(l4.get('b')))
       and '已上线' not in str(l4.get('b') or ''),str(l4)[:190])
    ok('★ 好友空间归属：铃震 / 角标照给',l4.get('s')==1 and l4.get('v')==1,str(l4)[:150])

    print('\n=== 5. 开隐私 + 已拉入 → 仍是广告（双条件叠加） ===',flush=True)
    A.pg.evaluate("()=>App.setDisguise(true)");A.pg.wait_for_timeout(300)
    A.clear();m0=len(A.recv)
    C3c=reconnect(C3b);A.pg.wait_for_timeout(1100);dismiss(A.pg)
    ev5=(A.evs(C3.pid,m0) or [{}])[-1]
    n5=A.notif();l5=n5[-1] if n5 else {}
    ad5=A.ad('sysev_'+str(ev5.get('id') or ''))
    ok('★ 双条件叠加仍推 ADS 营销广告',
       l5.get('t')==ad5['title'] and l5.get('b')==ad5['body'],str(ad5)[:150])
    ok('★ 双条件叠加不泄露昵称',str(ev5.get('nick') or '') not in
       (str(l5.get('t'))+str(l5.get('b'))),str(l5)[:190])
    A.pg.evaluate("()=>App.setDisguise(false)");A.pg.wait_for_timeout(250)

    print('\n=== 6. 角标逐条累加 + 打开系统通知会话后精确归零 ===',flush=True)
    A.clear()
    m0=len(A.recv)
    ds=[]
    for i in range(3):
        d=WSC('D'+str(i));ds.append(d);A.pg.wait_for_timeout(850);dismiss(A.pg)
    evs=A.evs(after=m0)
    ok('★ 连续 3 人上线产生 3 条全服事件',len(evs)>=3,str(len(evs)))
    bd=A.badges()
    ok('★ 每条都让角标 +1（累计到 ≥3）',len(bd)>=3 and bd[-1]>=3,str(bd[-6:]))
    ok('★ 通知都登记在「系统通知会话」同一个 key 下',
       A.pg.evaluate("""()=>{const p=Notifier.__pending();
          return Object.keys(p).filter(k=>k==='chat:u_sys_notice').length===1
                 && p['chat:u_sys_notice'].length>=3}"""),
       str(A.pg.evaluate("()=>Notifier.__pending()"))[:170])
    A.pg.evaluate("()=>Chat.open('u_sys_notice')");A.pg.wait_for_timeout(750);dismiss(A.pg)
    ok('★ 打开系统通知会话后按 key 精确撤销通知',len(A.cancel())>0,str(A.cancel()[-4:]))
    ok('★ 打开会话后角标归零',bool(A.badges()) and A.badges()[-1]==0,str(A.badges()[-5:]))
    ok('★ 系统通知会话里仍能看到全服上下线（第十五轮不退化）',
       A.pg.evaluate("""()=>{const e=document.querySelector('#msgs');
          const t=e?e.innerText:'';return /已上线|已离线/.test(t)}"""),
       str(A.pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText.slice(-120):''}"))[:150])

    print('\n=== 7. 双响与异常回归 ===',flush=True)
    ok('★ presence 帧没有额外推通知（不与 sys:event 双响）',
       len(A.notif())<=len(evs)+2,str(len(A.notif())))
    real=[e for e in A.errs if 'favicon' not in e.lower()]
    ok('★ A 端 0 个 JS 异常',len(real)==0,str(real[:3])[:170])
    ok('★ 服务仍活',req('/api/health')[0]==200)

    for x in [C1,C2,C3b,C3c]+ds:
        try:x.close()
        except Exception:pass
    A.close();br.close()

print('\n=== v121 第十六轮 全服上下线通知专项: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
