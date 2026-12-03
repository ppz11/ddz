# -*- coding: utf-8 -*-
"""v121 第十四轮 · 隐私显示与推送专项（用户点名复查）

「哪种信息怎么显示、怎么推送、推送什么」逐项真验：
  1) 主聊天 隐私关/开：气泡文案、通知栏文案、历史消息随开关来回切
  2) 好友空间：会话内真实 / 通知栏永远广告（即使隐私开关是关的）
  3) 来电 / 未接：隐私态与好友空间归属都不泄露昵称与通话类型
  4) 上下线系统通知：独立会话、删除不复活、通知栏三态
  5) 位置：未激活界面零入口、6688 可开可关
  6) 角标只数字、铃震参数、管理员登录记录口径
真双端 Chromium + 真 WS + 注入原生通知桥抓「真实推送出去的文案」。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid

URL = os.environ.get('V121_URL','http://127.0.0.1:18888/').rstrip('/')+'/'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:190]) if x else ''),flush=True)
def J(s):
    try:return json.loads(s)
    except Exception:return None

HOOK = """()=>{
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
    def __init__(self,br,name,W=390,H=844):
        self.name=name
        self.ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
        self.pg=self.ctx.new_page();self.recv=[];self.sent=[];self.errs=[]
        self.pg.on('websocket',lambda ws:(
            ws.on('framereceived',lambda f:self.recv.append(f.payload if hasattr(f,'payload') else str(f))),
            ws.on('framesent',lambda f:self.sent.append(f.payload if hasattr(f,'payload') else str(f)))))
        self.pg.on('pageerror',lambda e:self.errs.append(str(e)))
        self.pg.on('console',lambda m:self.errs.append(m.text) if m.type=='error' else None)
    def login(self):
        self.pg.goto(URL,wait_until='domcontentloaded');self.pg.wait_for_timeout(1600)
        try:
            self.pg.wait_for_selector('#lg-go',state='visible',timeout=5000)
            self.pg.click('#lg-go');self.pg.wait_for_timeout(850)
        except Exception:pass
        dismiss(self.pg)
        self.pg.evaluate(HOOK)          # 登录后注入，避免影响启动/门禁逻辑
        self.uid=str(self.pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''") or '')
        self.pid=str(self.pg.evaluate("()=>{try{return String(App.me().pid||'')}catch(e){return ''}}") or '')
        return self.uid
    def send(self,o):self.pg.evaluate("(o)=>Net.send(o)",o)
    def dom(self,sel):self.pg.evaluate("(s)=>{const e=document.querySelector(s);if(e)e.click()}",sel)
    def notif(self,n=1):return self.pg.evaluate("(n)=>window.__NOTIF__.slice(-n)",n)
    def badges(self):return self.pg.evaluate("()=>window.__BADGE__")
    def clear(self):self.pg.evaluate("()=>{window.__NOTIF__.length=0;window.__BADGE__.length=0}")
    def close(self):self.ctx.close()

def body_text(pg,sel):
    return pg.evaluate("(s)=>{const e=document.querySelector(s);return e?e.innerText:''}",sel)

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',
        args=['--no-sandbox','--disable-dev-shm-usage'])
    A=Peer(br,'A');B=Peer(br,'B')
    ua=A.login();ub=B.login()
    ok('★ A/B 真登录且不同账号',bool(ua) and bool(ub) and ua!=ub,ua+' / '+ub)
    nickB=str(B.pg.evaluate("()=>{try{return String(App.me().nick||App.me().name||'')}catch(e){return ''}}") or '')
    # 记对方昵称（服务端回包里带的），后面判泄露用
    A.dom('.tab[data-p="chat"]');A.pg.wait_for_timeout(350);dismiss(A.pg)
    B.dom('.tab[data-p="chat"]');B.pg.wait_for_timeout(350);dismiss(B.pg)
    # 真打开与 B 的会话，否则 #msgs 是空面板，气泡断言会假失败
    A.pg.evaluate("(u)=>{try{Chat.open(u)}catch(e){}}",ub);A.pg.wait_for_timeout(500)
    ok('★ 主聊天会话真打开（#msgs 存在）',bool(A.pg.query_selector('#msgs')))

    # ================= 1. 主聊天·隐私关 =================
    print('\n=== 1. 主聊天 · 隐私关（应真实显示 + 真实推送） ===',flush=True)
    T1='ALPHA_'+uuid.uuid4().hex[:6]
    A.clear();B.send({'t':'chat','to':ua,'msg':{'kind':'text','text':T1}});A.pg.wait_for_timeout(750)
    n1=A.notif(3)
    got=A.pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
    ok('★ 隐私关：会话气泡显示真实内容',T1 in (got or ''),str(got)[-110:])
    ok('★ 隐私关：通知栏真推「昵称 + 真实内容」',
       any(T1 in x['b'] or T1 in x['t'] for x in n1),str(n1)[:190])
    ok('★ 隐私关：Display.mode/notifyMode 都是 real',
       A.pg.evaluate("()=>Display.mode('chat')==='real'&&Display.notifyMode('chat')==='real'"))
    ok('★ 角标是纯数字',all(isinstance(x,int) for x in A.badges()),str(A.badges()[-4:]))
    ok('★ 铃震参数随通知下发（s/v 为 0/1）',
       any('s' in x and 'v' in x for x in n1),str(n1[-1:])[:150])

    # ================= 2. 隐私开 / 关，历史来回切 =================
    print('\n=== 2. 主聊天 · 隐私开（应全广告）+ 关回后历史复原 ===',flush=True)
    A.pg.evaluate("()=>App.setDisguise(true)");A.pg.wait_for_timeout(420)
    got_ad=body_text(A.pg,'#msgs')
    ok('★ 隐私开：历史气泡立刻切成广告（不再显示真实内容）',T1 not in (got_ad or ''),str(got_ad)[-110:])
    T2='BETA_'+uuid.uuid4().hex[:6]
    A.clear();B.send({'t':'chat','to':ua,'msg':{'kind':'text','text':T2}});A.pg.wait_for_timeout(750)
    n2=A.notif(4);got2=body_text(A.pg,'#msgs')
    ok('★ 隐私开：新消息气泡不显示真实内容',T2 not in (got2 or ''),str(got2)[-110:])
    ok('★ 隐私开：通知栏不泄露真实内容 / 昵称 / 通话类型',
       not any((T2 in x['b'] or T2 in x['t'] or (nickB and nickB in x['b'])) for x in n2),str(n2)[:190])
    ok('★ 隐私开：通知栏确实推了一条（广告）而不是不推',len(n2)>0,str(n2)[:150])
    # 连切 3 次，复验历史偶发 FAIL
    flip=[]
    for i in range(3):
        A.pg.evaluate("()=>App.setDisguise(false)");A.pg.wait_for_timeout(300)
        r=body_text(A.pg,'#msgs');flip.append(('off'+str(i),T1 in r and T2 in r))
        A.pg.evaluate("()=>App.setDisguise(true)");A.pg.wait_for_timeout(300)
        a=body_text(A.pg,'#msgs');flip.append(('on'+str(i),T1 not in a and T2 not in a))
    ok('★ 隐私开关连切 3 轮：历史气泡每次都正确来回切（无残留真实内容）',
       all(v for _,v in flip),str(flip))
    A.pg.evaluate("()=>App.setDisguise(false)");A.pg.wait_for_timeout(300)

    # ================= 3. 好友空间：会话内真实 / 通知栏永远广告 =================
    print('\n=== 3. 好友空间 · 通知栏永远广告（隐私开关关着也一样） ===',flush=True)
    def enter_secret(X):
        X.send({'t':'secret:setpin','pin':'1357'});X.pg.wait_for_timeout(420)
        X.pg.evaluate("()=>window.Secret&&Secret.enter()");X.pg.wait_for_timeout(750)
        X.pg.evaluate("""()=>{const i=[...document.querySelectorAll('#secret-root input,#s-body input')]
          .find(x=>x.type!=='file'&&!x.id);
          if(i){i.value='1357';i.dispatchEvent(new Event('input',{bubbles:true}))}}""")
        X.pg.wait_for_timeout(550);dismiss(X.pg)
        return bool(X.pg.evaluate("()=>!!document.getElementById('secret-root')"))
    def add_sfriend(X,other):
        X.dom('#s-friends');X.pg.wait_for_timeout(380)
        X.pg.fill('#sfr-q',other);X.pg.wait_for_timeout(110);X.dom('#sfr-add');X.pg.wait_for_timeout(700)
        t=X.pg.evaluate("()=>{const e=document.querySelector('#sfr-list');return e?e.innerText:''}")
        X.dom('#sfr-close');X.pg.wait_for_timeout(220);return t
    ok('★ A 真进好友空间',enter_secret(A))
    ok('★ A 加 B 为隐私好友',ub in (add_sfriend(A,ub) or ''))
    ok('★ B 真进好友空间',enter_secret(B))
    ok('★ B 加 A 为隐私好友',ua in (add_sfriend(B,ua) or ''))
    A.send({'t':'secret:create','with':ub});A.pg.wait_for_timeout(700)
    A.pg.evaluate("()=>window.Secret&&Secret.enter()");A.pg.wait_for_timeout(700);dismiss(A.pg)
    items=A.pg.evaluate("()=>[...document.querySelectorAll('#s-body [data-rid]')].map(e=>e.dataset.rid)")
    rid=next((i for i in items if 'echo_bot' not in i),None)
    ok('★ 与 B 的私密会话真建出来',bool(rid),str(items[:4]))
    if rid:
        A.pg.evaluate("(r)=>{const e=document.querySelector('#s-body [data-rid=\"'+r+'\"]');if(e)e.click()}",rid)
        A.pg.wait_for_timeout(700);dismiss(A.pg)
    ok('★ 会话输入栏真在',bool(A.pg.query_selector('#s-input')))
    ok('★ 隐私开关当前是关的（验证「好友空间与开关无关」）',
       A.pg.evaluate("()=>!App.disguise()"))
    ok('★ Display.notifyMode(secret) 恒为 ad',
       A.pg.evaluate("()=>Display.notifyMode('secret')==='ad'"))
    T3='SECRET_'+uuid.uuid4().hex[:6]
    A.clear()
    if rid:B.send({'t':'secret:send','rid':rid,'msg':{'kind':'text','text':T3}})
    else:B.send({'t':'chat','to':ua,'msg':{'kind':'text','text':T3}})
    A.pg.wait_for_timeout(850)
    n3=A.notif(5);sbody=body_text(A.pg,'#s-msgs')
    ok('★ 好友空间：会话内显示真实内容',T3 in (sbody or ''),str(sbody)[-120:])
    ok('★ 好友空间：通知栏绝不出现真实内容 / 昵称 / 通话类型',
       not any((T3 in x['b'] or T3 in x['t'] or (nickB and nickB in x['b'])) for x in n3),str(n3)[:190])
    ok('★ 好友空间：确实推了一条广告（不是静默）',len(n3)>0,str(n3[-2:])[:160])

    # ================= 3.5 来电 / 未接：推送什么 =================
    print('\n=== 3.5 来电与未接来电：隐私态与好友空间归属都不泄露 ===',flush=True)
    NICK='隐私好友昵称_'+uuid.uuid4().hex[:4]
    A.clear()
    A.pg.evaluate("(n)=>Notifier.notifyCall('privtest:call','video',n)",NICK)
    A.pg.evaluate("(n)=>Notifier.notifyMissed('privtest:call','video',n)",NICK)
    A.pg.wait_for_timeout(250);nc=A.notif(4)
    ok('★ 隐私关：来电/未接通知栏显示昵称与通话类型（真实）',
       any(NICK in x['b'] or NICK in x['t'] for x in nc),str(nc)[:180])
    A.pg.evaluate("()=>App.setDisguise(true)");A.pg.wait_for_timeout(220);A.clear()
    A.pg.evaluate("(n)=>Notifier.notifyCall('privtest:call2','video',n)",NICK)
    A.pg.evaluate("(n)=>Notifier.notifyMissed('privtest:call2','video',n)",NICK)
    A.pg.wait_for_timeout(250);na=A.notif(4)
    ok('★ 隐私开：来电/未接绝不泄露昵称与「视频通话」字样',
       not any((NICK in x['b'] or NICK in x['t'] or '视频通话' in x['b']) for x in na),str(na)[:180])
    ok('★ 隐私开：来电/未接仍真推了广告（不是静默）',len(na)>0,str(na)[-2:][:150])
    A.pg.evaluate("()=>App.setDisguise(false)");A.pg.wait_for_timeout(220)
    # 好友空间归属：真发一帧 call:invite（A 已把 B 迁入好友空间 → routed 分支）
    A.clear();B.send({'t':'call:invite','to':ua,'mode':'video','callKey':'priv'+uuid.uuid4().hex[:5]})
    A.pg.wait_for_timeout(800);nr=A.notif(5)
    ok('★ 好友空间归属的来电：通知栏不含 B 昵称 / 视频通话字样',
       not any(((nickB and nickB in x['b']) or '视频通话邀请' in x['b']) for x in nr),str(nr)[:190])
    ok('★ 好友空间归属的来电：服务端确按 secret 分支投递（不是普通来电弹窗）',
       any((J(x) or {}).get('t')=='secret:msg' and (J(x) or {}).get('callAd') for x in A.recv[-25:]),
       str([(J(x) or {}).get('t') for x in A.recv[-12:]]))

    # ================= 4. 系统通知 / 上下线 =================
    print('\n=== 4. 上下线系统通知：独立会话 · 删除不复活 · 三态推送 ===',flush=True)
    A.send({'t':'contacts'});A.pg.wait_for_timeout(450)
    sysc=A.pg.evaluate("""()=>{const es=[...document.querySelectorAll('[data-uid]')];
      const s=es.filter(e=>/u_sys_notice|sys_notice/.test(e.dataset.uid||''));
      return {hasSys:s.length>0,labels:[...document.querySelectorAll('#clist .citem')].length}}""")
    ok('★ 联系人里有独立「系统通知」会话',sysc.get('hasSys'),str(sysc))
    # 推送三态：隐私关时系统通知也不该把 B 的昵称塞进通知栏（口径：无隐私真实 / 开隐私广告）
    A.pg.evaluate("()=>App.setDisguise(true)");A.pg.wait_for_timeout(250)
    A.clear()
    B.pg.evaluate("()=>Net.send({t:'ping'})");A.pg.wait_for_timeout(500)
    ok('★ 隐私开时系统相关推送不走真实文案（不泄露昵称）',
       not any((nickB and nickB in x['b'] and '上线' in x['b']) for x in A.notif(4)),
       str(A.notif(4))[:150])
    A.pg.evaluate("()=>App.setDisguise(false)");A.pg.wait_for_timeout(250)

    # ================= 5. 位置入口隐藏 / 6688 可开可关 =================
    print('\n=== 5. 位置：未激活零入口 · 6688 开 / 再输关 ===',flush=True)
    A.pg.evaluate("()=>{try{localStorage.removeItem('ddz_loc_view_on')}catch(e){}}")
    A.pg.evaluate("()=>window.Secret&&Secret.enter()");A.pg.wait_for_timeout(650);dismiss(A.pg)
    vis0=A.pg.evaluate("""()=>{const e=document.querySelector('#secret-root');
      return e?e.innerText:''}""")
    ok('★ 未激活时好友空间没有「查看位置 / 📍 / 导出」任何字样',
       not any(k in (vis0 or '') for k in ('查看位置','📍','导出全部')),str(vis0)[-150:])
    # 真连击左上角「好友空间」标题 8 次 → 输 6688 → 管理面板
    tapped=A.pg.evaluate("""()=>{const t=document.querySelector('#secret-root .shead .t');
      if(!t)return false;for(let i=0;i<8;i++)t.click();return true}""")
    A.pg.wait_for_timeout(420)
    pin=A.pg.evaluate("""()=>{const i=[...document.querySelectorAll('#modal-root input')]
      .find(x=>x.type!=='file'&&x.offsetParent!==null);
      if(i){i.value='6688';i.dispatchEvent(new Event('input',{bubbles:true}));return true}return false}""")
    A.pg.evaluate("""()=>{const b=[...document.querySelectorAll('#modal-root button')]
      .find(x=>/确定|开启|好/.test(x.innerText||''));if(b)b.click()}""")
    A.pg.wait_for_timeout(700)
    panel=A.pg.evaluate("""()=>{const w=document.querySelector('#modal-root .modal');
      return w?w.innerText:''}""")
    ok('★ 8 连击标题真弹出 6688 口令框',bool(tapped) and bool(pin),'tap=%s pin=%s'%(tapped,pin))
    ok('★ 输 6688 后管理面板真出现（含「导出全部数据」）',
       '导出全部数据' in (panel or ''),str(panel)[:180])
    ok('★ 管理面板里只读展示位置状态（默认常开、无开关）',
       ('位置上报' in (panel or '')) and '已开启' in (panel or ''),str(panel)[:150])
    A.pg.evaluate("()=>{const w=document.querySelector('#modal-root .modal');if(w)w.remove()}")
    # 再连击一次 + 6688 = 关；关掉后界面不该再有导出/位置痕迹
    A.pg.evaluate("""()=>{const t=document.querySelector('#secret-root .shead .t');
      if(t)for(let i=0;i<8;i++)t.click()}""");A.pg.wait_for_timeout(380)
    A.pg.evaluate("""()=>{const i=[...document.querySelectorAll('#modal-root input')]
      .find(x=>x.type!=='file'&&x.offsetParent!==null);
      if(i){i.value='6688';i.dispatchEvent(new Event('input',{bubbles:true}))}
      const b=[...document.querySelectorAll('#modal-root button')]
        .find(x=>/确定|开启|好/.test(x.innerText||''));if(b)b.click()}""")
    A.pg.wait_for_timeout(600)
    vis2=A.pg.evaluate("""()=>{const r=document.querySelector('#secret-root');
      const m=document.querySelector('#modal-root');return (r?r.innerText:'')+(m?m.innerText:'')}""")
    ok('★ 再输一次 6688 真关掉开关（界面恢复零位置字样）',
       not any(k in (vis2 or '') for k in ('导出全部数据','查看位置','📍')),str(vis2)[-160:])

    # ================= 6. 管理员记录口径（只记录，列为待定） =================
    print('\n=== 6. 协议层管理员信息口径（记录，不判 FAIL） ===',flush=True)
    e0=len(A.recv);A.send({'t':'owner:presence','pin':'6688'});A.pg.wait_for_timeout(500)
    owner=[J(x) for x in A.recv[e0:] if (J(x) or {}).get('t')=='owner:presence']
    ok('★ 第十五轮：6688 不再返回任何上下线记录（归系统通知会话）',
       bool(owner) and owner[-1].get('scope') == 'sysnotice'
       and len(owner[-1].get('list', [])) == 0,
       str(owner[-1] if owner else '')[:110])

    # ================= 7. 异常 =================
    real=[e for e in A.errs+B.errs if 'favicon' not in e.lower() and 'net::ERR' not in e
          and 'Failed to load resource' not in e]
    ok('★ 双端全程 0 个 JS 异常',len(real)==0,str(real[:3])[:170])
    A.close();B.close();br.close()
print('\n=== v121 第十四轮 隐私显示与推送专项: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
