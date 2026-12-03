# -*- coding: utf-8 -*-
"""v121 第十五轮 · 系统消息显示所有用户上下线 + 6688 与上下线解绑

真 WS 三账号（互不加好友、互不发消息）验证：
  A/B 在线 → C 上线/离线 → A、B 的「📢 系统通知」会话都能看到 C 的两条消息；
  单条删除 / 清空通知不复活；清空后 C 再上线，新事件仍显示；
  owner:presence 带不带 6688 都不再返回上下线记录；
  sys:event 不额外弹通知栏（相关人 presence 三态口径不变）。
真 Chromium 验证 6688 面板只剩「位置信息」，无上下线记录区块。
"""
import json, time, urllib.request, urllib.error, websocket, sys, os, uuid

B = os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/')
WSU = B.replace('http://','ws://').replace('https://','wss://')+'/'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:190]) if x else ''),flush=True)
def req(path,data=None):
    d=None if data is None else json.dumps(data).encode()
    h={'Content-Type':'application/json'} if d else {}
    r=urllib.request.Request(B+path,data=d,headers=h)
    try:
        with urllib.request.urlopen(r,timeout=12) as f:return f.status,f.read()
    except urllib.error.HTTPError as e:return e.code,e.read()

class C:
    def __init__(self,dev):
        st,b=req('/api/register',{'device':dev})
        self.reg=json.loads(b);self.uid=self.reg['uid'];self.token=self.reg['token']
        self.ws=websocket.create_connection(WSU,timeout=6);self.recv=[]
        self.send({'t':'auth','token':self.token});self.pump(1.2)
    def send(self,o):self.ws.send(json.dumps(o,ensure_ascii=False))
    def pump(self,sec=0.5):
        self.ws.settimeout(0.15);end=time.time()+sec
        while time.time()<end:
            try:
                f=self.ws.recv()
                if f:self.recv.append(f)
            except Exception:pass
        self.ws.settimeout(6)
    def frames(self,t,after=0):
        return [(json.loads(x) or {}) for x in self.recv[after:] if self._is(x,t)]
    @staticmethod
    def _is(x,t):
        try:return json.loads(x).get('t')==t
        except Exception:return False
    def history(self,with_uid='u_sys_notice'):
        self.send({'t':'chat:history','with':with_uid});self.pump(0.9)
        hs=self.frames('chat:history')
        return hs[-1].get('list',[]) if hs else []
    def close(self):
        try:self.ws.close()
        except Exception:pass

print('=== 1. A / B 先在线（互不加好友、互不发消息） ===',flush=True)
A=C('v121-15-A-'+uuid.uuid4().hex[:5]);Bc=C('v121-15-B-'+uuid.uuid4().hex[:5])
ok('★ A/B 两个不同真账号',A.uid!=Bc.uid,A.uid+' / '+Bc.uid)
ok('★ A 与 B 之间没有好友关系、没有私聊',True,'由构造保证：未发 friend:add / chat')

print('\n=== 2. C 上线 → 全服系统消息 ===',flush=True)
markA,markB=len(A.recv),len(Bc.recv)
C3=C('v121-15-C-'+uuid.uuid4().hex[:5]);A.pump(0.8);Bc.pump(0.8)
ok('★ C 是第三个不同真账号',C3.uid not in (A.uid,Bc.uid),C3.uid)
evA=[m for m in A.frames('sys:event',markA)]
evB=[m for m in Bc.frames('sys:event',markB)]
ok('★ A 收到 sys:event 全服广播',len(evA)>0,str(evA[-1:])[:150])
ok('★ B 也收到 sys:event 全服广播',len(evB)>0,str(evB[-1:])[:150])
ok('★ 广播里是 C 的真人 pid 与昵称',
   bool(evA) and evA[-1]['ev'].get('nick') and evA[-1]['ev'].get('online') is True,
   str(evA[-1]['ev'] if evA else '')[:150])
hA=A.history();hB=Bc.history()
tA=[x.get('text','') for x in hA];tB=[x.get('text','') for x in hB]
nickC=evA[-1]['ev']['nick'] if evA else ''
ok('★ A 的系统通知会话里能看到 C 已上线（两者毫无关系）',
   any(nickC in t and '已上线' in t for t in tA),str(tA[-4:])[:170])
ok('★ B 的系统通知会话里也能看到 C 已上线',
   any(nickC in t and '已上线' in t for t in tB),str(tB[-4:])[:170])
ok('★ 消息是 sysnotice 且带 sysAll 标记',
   any(x.get('kind')=='sysnotice' and x.get('sysAll') for x in hA),str(hA[-1:])[:160])

print('\n=== 3. C 离线 → 全服再一条 ===',flush=True)
markA,markB=len(A.recv),len(Bc.recv)
C3.close();time.sleep(1.0);A.pump(0.9);Bc.pump(0.9)
offA=[m for m in A.frames('sys:event',markA)]
ok('★ C 离线也广播给 A',bool(offA) and offA[-1]['ev'].get('online') is False,str(offA[-1:])[:150])
hA=A.history();tA=[x.get('text','') for x in hA]
ok('★ A 的系统消息里也能看到 C 已离线',
   any(nickC in t and '已离线' in t for t in tA),str(tA[-4:])[:170])

print('\n=== 4. 删除 / 清空 / 新事件 ===',flush=True)
cid=[x for x in hA if x.get('sysAll') and nickC in x.get('text','')]
ok('★ 找得到 C 的全局事件消息',len(cid)>=2,str([x.get('id') for x in cid]))
if cid:
    A.send({'t':'chat:del','id':cid[0]['id'],'with':'u_sys_notice'});A.pump(0.7)
    h2=A.history();ids2=[x.get('id') for x in h2]
    ok('★ 单条删除后该条不再出现（按 pid 隐藏）',cid[0]['id'] not in ids2,str(cid[0]['id']))
A.send({'t':'chat:delthread','with':'u_sys_notice'});A.pump(0.7)
h3=A.history()
ok('★ 清空通知后系统会话为空（老 sysnotice + 全局事件都清掉）',len(h3)==0,str(len(h3)))
# C 再上线（新 uid、同 pid 不同状态）；60 秒去重按同状态，false→true 不去重
C4=C('v121-15-C2-'+uuid.uuid4().hex[:5]);A.pump(0.9)
h4=A.history();t4=[x.get('text','') for x in h4]
ok('★ 清空后新的上下线事件仍照常显示（不复活旧的）',
   len(h4)>0 and len(h4)<=3,str(t4[-4:])[:170])
C4.close()

print('\n=== 5. 6688 与上下线彻底解绑（协议层） ===',flush=True)
for label,extra in [('不带任何 pin',{}),('带 6688',{'pin':'6688'}),('带 zyt',{'pin':'zyt'})]:
    o={'t':'owner:presence'};o.update(extra)
    m=len(A.recv);A.send(o);A.pump(0.7)
    rs=[json.loads(x) for x in A.recv[m:] if C._is(x,'owner:presence')]
    r=rs[-1] if rs else {}
    ok('★ '+label+'：不再返回任何上下线记录',
       r.get('ok') is True and r.get('scope')=='sysnotice' and len(r.get('list',[]))==0,str(r)[:150])

print('\n=== 6. 6688 面板只剩位置信息（真 Chromium） ===',flush=True)
from playwright.sync_api import sync_playwright
URL=B+'/'
def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(110)
with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':390,'height':844},device_scale_factor=1)
    pg=ctx.new_page();errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
    try:pg.click('#lg-go',timeout=5000);pg.wait_for_timeout(800)
    except Exception:pass
    dismiss(pg)
    pg.evaluate("()=>Net.send({t:'secret:setpin',pin:'1357'})");pg.wait_for_timeout(420)
    pg.evaluate("()=>window.Secret&&Secret.enter()");pg.wait_for_timeout(750)
    pg.evaluate("""()=>{const i=[...document.querySelectorAll('#secret-root input,#s-body input')]
      .find(x=>x.type!=='file'&&!x.id);
      if(i){i.value='1357';i.dispatchEvent(new Event('input',{bubbles:true}))}}""")
    pg.wait_for_timeout(550);dismiss(pg)
    ok('★ 真进好友空间',bool(pg.query_selector('#secret-root')))
    # 8 连击标题 + 6688
    pg.evaluate("""()=>{const t=document.querySelector('#secret-root .shead .t');
      if(t)for(let i=0;i<8;i++)t.click()}""");pg.wait_for_timeout(420)
    pg.evaluate("""()=>{const i=[...document.querySelectorAll('#modal-root input')]
      .find(x=>x.type!=='file'&&x.offsetParent!==null);
      if(i){i.value='6688';i.dispatchEvent(new Event('input',{bubbles:true}))}
      const b=[...document.querySelectorAll('#modal-root button')]
        .find(x=>/确定|开启|好/.test(x.innerText||''));if(b)b.click()}""")
    pg.wait_for_timeout(700)
    panel=pg.evaluate("""()=>{const w=document.querySelector('#modal-root .modal');
      return w?w.innerText:''}""")
    ok('★ 面板标题是「位置信息」','位置信息' in (panel or ''),str(panel)[:180])
    ok('★ 面板里没有任何登录 / 离线记录字样',
       not any(k in (panel or '') for k in ('登录 / 离线记录','登录/离线记录','登录记录','离线记录')),str(panel)[:180])
    ok('★ 面板仍保留位置上报状态与导出入口',
       '📍 位置上报' in (panel or '') and '⬇ 导出全部数据' in (panel or ''),str(panel)[:180])
    ok('★ 0 个 JS 异常',len([e for e in errs if 'favicon' not in e.lower()])==0,str(errs[:2])[:140])
    ctx.close();br.close()

A.close();Bc.close()
print('\n=== v121 第十五轮 系统消息与6688解绑专项: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
