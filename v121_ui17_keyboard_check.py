# -*- coding: utf-8 -*-
"""v121 第十七轮 · 键盘弹出时三处输入框 + 发送键可见性复查（只读，不改产品代码）

场景：
  ① 聊天界面      #c-input  / #c-send    竖屏 390×844
  ② 好友空间界面  #s-input  / #s-send    竖屏 390×844
  ③ 打牌房间聊天  #tc-in    / #tc-send   横屏 844×390
键盘模拟：
  模式A 视口压缩（adjustResize）：高度减 KB，等价于输入法占掉底部 KB 像素
  模式B 假 visualViewport：innerHeight 不变、vv.height 减小，触发页面自带抬升
每个态量：rect 是否完整在可视区、中心点命中链、能否真输入、点发送能否真发出帧、
键盘收起后是否复原。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid, urllib.request

B = os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/')
URL = B+'/'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:210]) if x else ''),flush=True)
def J(s):
    try:return json.loads(s)
    except Exception:return None
def reg(tag):
    d=json.dumps({'device':'kb17-'+tag+'-'+uuid.uuid4().hex[:5]}).encode()
    r=urllib.request.Request(B+'/api/register',data=d,headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(r,timeout=10) as f:return json.loads(f.read())

# 量一个元素：rect 在可视区内 + 中心点命中自身/子元素
GEO = """(o)=>{
 const sel=o.sel, vh=o.vh, vw=o.vw;
 const e=document.querySelector(sel); if(!e) return {found:false};
 const a=e.getBoundingClientRect();
 const r={found:true,rect:[Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)]};
 r.inside = a.left>=-1 && a.top>=-1 && a.right<=vw+1 && a.bottom<=vh+1 && a.width>0 && a.height>0;
 const cx=a.left+a.width/2, cy=a.top+a.height/2;
 const h=document.elementFromPoint(cx,cy);
 let ch='',x=h;for(let i=0;i<4&&x;i++){ch+=(i?' < ':'')+x.tagName+'#'+x.id;x=x.parentElement}
 r.hitSelf = !!h && (h===e || e.contains(h));
 r.chain = ch;
 return r}"""
# 旋转 CSS（强制横屏）下 getBoundingClientRect 与 elementFromPoint 坐标系不一致，
# 中心点单点判定会误报；改用全屏网格扫描：只要可视区里有物理点真命中目标即算可点。
HIT_SCAN = """(o)=>{
 const e=document.querySelector(o.sel); if(!e) return {found:false,n:0,first:null};
 const vw=o.vw, vh=o.vh; let n=0, first=null;
 for(let y=2;y<vh;y+=6) for(let x=2;x<vw;x+=6){
   const h=document.elementFromPoint(x,y);
   if(h && (h===e||e.contains(h))){n++; if(!first)first=[x,y]}
 }
 return {found:true,n:n,first:first}}"""

def reopen_tc(pg):
    """每轮键盘态前重新打开房间聊天面板（发完会自动收起，是设计不是 bug）"""
    for _ in range(3):
        if pg.query_selector('#tc-in'):return True
        pg.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
        pg.wait_for_timeout(320);dismiss(pg)
    return bool(pg.query_selector('#tc-in'))

def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(90)

class Peer:
    def __init__(self,br,name,W,H):
        self.name=name;self.W=W;self.H=H
        self.ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
        self.pg=self.ctx.new_page();self.recv=[];self.sent=[];self.errs=[]
        self.pg.on('websocket',lambda ws:(
            ws.on('framereceived',lambda f:self.recv.append(f.payload if hasattr(f,'payload') else str(f))),
            ws.on('framesent',lambda f:self.sent.append(f.payload if hasattr(f,'payload') else str(f)))))
        self.pg.on('pageerror',lambda e:self.errs.append(str(e)))
    def login(self):
        self.pg.goto(URL,wait_until='domcontentloaded');self.pg.wait_for_timeout(1600)
        try:self.pg.click('#lg-go',timeout=5000);self.pg.wait_for_timeout(850)
        except Exception:pass
        dismiss(self.pg)
        self.uid=str(self.pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''") or '')
        return self.uid
    def send(self,o):self.pg.evaluate("(o)=>Net.send(o)",o)
    def frames(self,t,after=0):return [(J(x) or {}) for x in self.sent[after:] if (J(x) or {}).get('t')==t]
    def close(self):self.ctx.close()

def set_kb(pg,W,H,KB):
    pg.set_viewport_size({'width':W,'height':H-KB});pg.wait_for_timeout(420)
def unset_kb(pg,W,H):
    pg.set_viewport_size({'width':W,'height':H});pg.wait_for_timeout(420)

def check_pair(pg, label, W, H, KB, inp_sel, send_sel, send_t, fill_js, use_scan=False):
    """在键盘态里量一对输入框/发送键，并真输入 + 真点发送"""
    vh=H-KB
    ok(label+' · 键盘态 innerHeight 真等于可视区高',pg.evaluate("()=>innerHeight")==vh,
       pg.evaluate("()=>innerHeight"))
    gi=pg.evaluate(GEO,{'sel':inp_sel,'vw':W,'vh':vh})
    gs=pg.evaluate(GEO,{'sel':send_sel,'vw':W,'vh':vh})
    ok(label+' · 输入框完整在可视区内',gi.get('found') and gi.get('inside'),str(gi)[:190])
    ok(label+' · 发送键完整在可视区内',gs.get('found') and gs.get('inside'),str(gs)[:190])
    if use_scan:
        hi=pg.evaluate(HIT_SCAN,{'sel':inp_sel,'vw':W,'vh':vh})
        hs=pg.evaluate(HIT_SCAN,{'sel':send_sel,'vw':W,'vh':vh})
        ok(label+' · 输入框有真实物理命中点（全屏扫描）',hi.get('found') and hi.get('n',0)>0,
           '命中点=%s 首点=%s'%(hi.get('n'),hi.get('first')))
        ok(label+' · 发送键有真实物理命中点（全屏扫描）',hs.get('found') and hs.get('n',0)>0,
           '命中点=%s 首点=%s'%(hs.get('n'),hs.get('first')))
    else:
        ok(label+' · 输入框中心点命中自身（未被遮挡）',gi.get('found') and gi.get('hitSelf'),
           str(gi.get('chain'))[:150])
        ok(label+' · 发送键中心点命中自身（未被遮挡）',gs.get('found') and gs.get('hitSelf'),
           str(gs.get('chain'))[:150])
    # 真输入
    txt='KB17_'+uuid.uuid4().hex[:5]
    try:pg.evaluate(fill_js,txt);pg.wait_for_timeout(160)
    except Exception as e:ok(label+' · 真输入文字',False,str(e)[:120]);return
    got=pg.evaluate("(s)=>{const e=document.querySelector(s);return e?((e.value!==undefined&&e.value!==null)?e.value:e.innerText):''}",inp_sel)
    ok(label+' · 键盘态真能敲进文字',txt in str(got),str(got)[:100])
    # 真点发送（DOM click：旋转 CSS 下 Playwright 物理点击路由不可靠，业务链路用它验）
    n0=len(_SENT[0])
    pg.evaluate("(s)=>{const e=document.querySelector(s);if(e)e.click()}",send_sel)
    pg.wait_for_timeout(650)
    frames=[(J(x) or {}) for x in _SENT[0][n0:] if (J(x) or {}).get('t')==send_t]
    ok(label+' · 键盘态点发送真发出 '+send_t+' 帧',len(frames)>0,str(frames[-1:])[:170])

_SENT=[[]]
def attach_sent(peer):
    # 用 WS framesent 已经收集，这里做个引用给 check_pair 用
    _SENT[0]=peer.sent

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',
        args=['--no-sandbox','--disable-dev-shm-usage'])
    W,H=390,844
    A=Peer(br,'A',W,H);ua=A.login()
    Bp=Peer(br,'B',W,H);ub=Bp.login()
    ok('★ 两个真账号登录',bool(ua) and bool(ub) and ua!=ub,ua+' / '+ub)
    attach_sent(A)

    print('\n=== ① 聊天界面：#c-input / #c-send（竖屏 390×844） ===',flush=True)
    A.pg.evaluate("(u)=>{try{Chat.open(u)}catch(e){}}",ub);A.pg.wait_for_timeout(600)
    ok('★ 聊天会话真打开',bool(A.pg.query_selector('#c-input')))
    A.pg.evaluate("()=>{const e=document.querySelector('#c-input');if(e)e.focus()}")
    for KB in (300,400):
        set_kb(A.pg,W,H,KB)
        check_pair(A.pg,'聊天 KB=%d'%KB,W,H,KB,'#c-input','#c-send','chat',
            "(t)=>{const e=document.querySelector('#c-input');if(e){e.innerText=t;e.dispatchEvent(new Event('input',{bubbles:true}))}}")
        unset_kb(A.pg,W,H)
    ok('★ 键盘收起后聊天输入栏复原',A.pg.evaluate(GEO,{'sel':'#c-send','vw':W,'vh':H}).get('inside'))

    print('\n=== ② 好友空间：#s-input / #s-send（竖屏 390×844） ===',flush=True)
    def enter_secret(X):
        X.send({'t':'secret:setpin','pin':'1357'});X.pg.wait_for_timeout(420)
        X.pg.evaluate("()=>window.Secret&&Secret.enter()");X.pg.wait_for_timeout(720)
        X.pg.evaluate("""()=>{const i=[...document.querySelectorAll('#secret-root input,#s-body input')]
          .find(x=>x.type!=='file'&&!x.id);
          if(i){i.value='1357';i.dispatchEvent(new Event('input',{bubbles:true}))}}""")
        X.pg.wait_for_timeout(560);dismiss(X.pg)
        return bool(X.pg.query_selector('#secret-root'))
    def add_sf(X,other):
        X.pg.evaluate("()=>{const b=document.querySelector('#s-friends');if(b)b.click()}");X.pg.wait_for_timeout(350)
        X.pg.fill('#sfr-q',other);X.pg.wait_for_timeout(110)
        X.pg.evaluate("()=>{const b=document.querySelector('#sfr-add');if(b)b.click()}");X.pg.wait_for_timeout(650)
        X.pg.evaluate("()=>{const b=document.querySelector('#sfr-close');if(b)b.click()}");X.pg.wait_for_timeout(220)
    ok('★ A 真进好友空间',enter_secret(A))
    add_sf(A,ub);enter_secret(Bp);add_sf(Bp,ua)
    A.send({'t':'secret:create','with':ub});A.pg.wait_for_timeout(650)
    A.pg.evaluate("()=>window.Secret&&Secret.enter()");A.pg.wait_for_timeout(650);dismiss(A.pg)
    items=A.pg.evaluate("()=>[...document.querySelectorAll('#s-body [data-rid]')].map(e=>e.dataset.rid)")
    rid=next((i for i in items if 'echo_bot' not in i),None)
    if rid:
        A.pg.evaluate("(r)=>{const e=document.querySelector('#s-body [data-rid=\"'+r+'\"]');if(e)e.click()}",rid)
        A.pg.wait_for_timeout(680);dismiss(A.pg)
    ok('★ 好友空间会话真打开',bool(A.pg.query_selector('#s-input')),str(rid))
    if A.pg.query_selector('#s-input'):
        A.pg.evaluate("()=>{const e=document.querySelector('#s-input');if(e)e.focus()}")
        # secret:send 帧
        for KB in (300,400):
            set_kb(A.pg,W,H,KB)
            check_pair(A.pg,'好友空间 KB=%d'%KB,W,H,KB,'#s-input','#s-send','secret:send',
                "(t)=>{const e=document.querySelector('#s-input');if(e){e.value=t;e.dispatchEvent(new Event('input',{bubbles:true}))}}")
            unset_kb(A.pg,W,H)
        ok('★ 键盘收起后好友空间输入栏复原',
           A.pg.evaluate(GEO,{'sel':'#s-send','vw':W,'vh':H}).get('inside'))
        A.pg.evaluate("()=>{try{Secret.close&&Secret.close()}catch(e){};try{App.go('home')}catch(e){}}")
        A.pg.wait_for_timeout(380);dismiss(A.pg)

    print('\n=== ③ 打牌房间聊天：#tc-in / #tc-send（横屏 844×390） ===',flush=True)
    TW,TH=844,390
    G=Peer(br,'G',TW,TH);ug=G.login();attach_sent(G)
    ok('★ 牌桌账号真登录（横屏视口）',bool(ug),ug)
    G.send({'t':'room:create','rule':'trio54','withBot':True})
    for _ in range(50):
        G.pg.wait_for_timeout(220)
        if G.pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    dismiss(G.pg)
    ok('★ 真建房进牌桌',G.pg.evaluate("()=>!!(window.Game&&Game.gid)"))
    # 推进到打牌阶段（真实按钮或注入）
    end=time.time()+75
    while time.time()<end:
        dismiss(G.pg)
        st=G.pg.evaluate("()=>{const s=Game.state;return s?{p:s.phase,t:s.turn,seat:Game.seat}:null}")
        if st and st['p']=='play' and st['t']==st['seat']:break
        if st and st['p']=='bid':G.pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['p']=='double':G.pg.evaluate("()=>Net.send({t:'game:double',yes:false})")
        G.pg.wait_for_timeout(200)
    ok('★ 真推进到打牌阶段',G.pg.evaluate("()=>Game.state&&Game.state.phase==='play'"))
    # 真机常见：竖屏登录 → 转横屏（部分 WebView 只发 resize、不发 orientationchange）。
    # 这里模拟一次，确认不会把正常横屏误判成「键盘压缩」而把 table-kb 一直挂着。
    G.pg.set_viewport_size({'width':390,'height':844});G.pg.wait_for_timeout(420)
    G.pg.set_viewport_size({'width':TW,'height':TH});G.pg.wait_for_timeout(560)
    G.pg.evaluate("()=>{try{document.activeElement&&document.activeElement.blur&&document.activeElement.blur()}catch(e){}}")
    G.pg.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
    G.pg.wait_for_timeout(480);dismiss(G.pg)
    ok('★ 房间聊天面板真打开',bool(G.pg.query_selector('#tc-in')))
    ok('★ 竖屏→横屏（无 orientationchange）不误判键盘态',
       not G.pg.evaluate("()=>document.body.classList.contains('table-kb')"),
       str(G.pg.evaluate("()=>({h:innerHeight,cls:document.body.className})"))[:150])
    if reopen_tc(G.pg):
        G.pg.evaluate("()=>{const e=document.querySelector('#tc-in');if(e)e.focus()}")
        for KB in (140,200):
            # 上一轮发完会自动收起面板（设计），每轮前必须重新打开
            ok('牌桌 KB=%d · 本轮开始前聊天面板真打开'%KB,reopen_tc(G.pg))
            set_kb(G.pg,TW,TH,KB)
            ok('牌桌 KB=%d · table-kb 键盘态类已置位'%KB,
               G.pg.evaluate("()=>document.body.classList.contains('table-kb')"))
            check_pair(G.pg,'牌桌 KB=%d'%KB,TW,TH,KB,'#tc-in','#tc-send','room:chat',
                "(t)=>{const e=document.querySelector('#tc-in');if(e){e.value=t;e.dispatchEvent(new Event('input',{bubbles:true}))}}",
                use_scan=True)
            unset_kb(G.pg,TW,TH)
        ok('★ 键盘收起后牌桌输入栏复原',reopen_tc(G.pg) and
           G.pg.evaluate(GEO,{'sel':'#tc-send','vw':TW,'vh':TH}).get('inside'))
        # 反证：横屏正常态下发送键仍可点（不退化）
        ok('★ 横屏正常态发送键仍在可视区',reopen_tc(G.pg) and
           G.pg.evaluate(GEO,{'sel':'#tc-send','vw':TW,'vh':TH}).get('inside'))
        ok('★ 横屏正常态发送键有真实物理命中点',
           G.pg.evaluate(HIT_SCAN,{'sel':'#tc-send','vw':TW,'vh':TH}).get('n',0)>0,
           str(G.pg.evaluate(HIT_SCAN,{'sel':'#tc-send','vw':TW,'vh':TH}))[:150])

    print('\n=== ④ 模式B：假 visualViewport（页面自带抬升兜底） ===',flush=True)
    A.pg.evaluate("(u)=>{try{Chat.open(u)}catch(e){}}",ub);A.pg.wait_for_timeout(500)
    A.pg.evaluate("""()=>{
      const vv=window.visualViewport; if(!vv)return;
      try{Object.defineProperty(vv,'height',{configurable:true,get:()=>window.innerHeight-320})}catch(e){}
      window.dispatchEvent(new Event('resize'));
    }""")
    A.pg.wait_for_timeout(550)
    gi=A.pg.evaluate(GEO,{'sel':'#c-input','vw':W,'vh':H-320})
    gs=A.pg.evaluate(GEO,{'sel':'#c-send','vw':W,'vh':H-320})
    ok('★ 模式B：聊天输入框仍在可视区（vv 抬升兜底）',gi.get('found') and gi.get('inside'),str(gi)[:180])
    ok('★ 模式B：聊天发送键仍在可视区',gs.get('found') and gs.get('inside'),str(gs)[:180])

    real=[e for e in A.errs+Bp.errs+G.errs if 'favicon' not in e.lower()]
    ok('★ 三端 0 个 JS 异常',len(real)==0,str(real[:3])[:170])
    A.close();Bp.close();G.close();br.close()

print('\n=== v121 第十七轮 键盘弹出输入栏可见性: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
