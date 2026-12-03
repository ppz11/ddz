# -*- coding: utf-8 -*-
"""v121 第十八轮 · 新角度 B：WS 断线重连 / auth 恢复 / 牌局状态恢复

真 Chromium 里 monkeypatch WebSocket 拿到实例 → 真 close → 观察 Net 自动重连、
重新 auth、服务端房间是否还在、前端牌局状态是否恢复、是否重复发 room:resume、
断线期间对方发的消息重连后能否收到。
"""
from playwright.sync_api import sync_playwright
import json, os, time, sys, uuid

B=os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/');URL=B+'/'
W,H=844,390
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:200]) if x else ''),flush=True)
def J(s):
    try:return json.loads(s)
    except Exception:return None

PATCH = """(()=>{
  const Orig=window.WebSocket; window.__wsList=[];
  window.WebSocket=function(u,p){
    const w=new Orig(u,p); window.__wsList.push({url:u,ws:w});
    const oc=w.close.bind(w); w.close=function(){window.__wsList.push({closed:true,ws:w});return oc()};
    return w;
  };
  window.WebSocket.prototype=Orig.prototype;
  ['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(k=>{try{window.WebSocket[k]=Orig[k]}catch(e){}});
})()"""

def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(80)

class Peer:
    def __init__(self,br,name):
        self.name=name
        self.ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
        self.ctx.add_init_script(script=PATCH)
        self.pg=self.ctx.new_page();self.sent=[];self.recv=[];self.errs=[]
        self.pg.on('websocket',lambda ws:(
            ws.on('framereceived',lambda f:self.recv.append(f.payload if hasattr(f,'payload') else str(f))),
            ws.on('framesent',lambda f:self.sent.append(f.payload if hasattr(f,'payload') else str(f)))))
        self.pg.on('pageerror',lambda e:self.errs.append(str(e)))
    def login(self):
        self.pg.goto(URL,wait_until='domcontentloaded');self.pg.wait_for_timeout(1400)
        try:self.pg.click('#lg-go',timeout=5000);self.pg.wait_for_timeout(900)
        except Exception:pass
        dismiss(self.pg)
        return str(self.pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''") or '')
    def frames(self,t,after=0):return [(J(x) or {}) for x in self.sent[after:] if (J(x) or {}).get('t')==t]
    def close(self):self.ctx.close()

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    A=Peer(br,'A');ua=A.login()
    ok('★ A 真登录',bool(ua),ua)
    ok('★ WebSocket 实例已被捕获',A.pg.evaluate("()=>window.__wsList.filter(x=>x.ws).length")>=1,
       str(A.pg.evaluate("()=>window.__wsList.map(x=>x.url||'closed')"))[:160])

    # 真建房并推进到打牌
    A.pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    for _ in range(50):
        A.pg.wait_for_timeout(220)
        if A.pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    dismiss(A.pg)
    ok('★ 真建房进牌桌',A.pg.evaluate("()=>!!(window.Game&&Game.gid)"))
    end=time.time()+75
    while time.time()<end:
        dismiss(A.pg)
        st=A.pg.evaluate("()=>{const s=Game.state;return s?{p:s.phase,t:s.turn,seat:Game.seat}:null}")
        if st and st['p']=='play' and st['t']==st['seat']:break
        if st and st['p']=='bid':A.pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['p']=='double':A.pg.evaluate("()=>Net.send({t:'game:double',yes:false})")
        A.pg.wait_for_timeout(200)
    before=A.pg.evaluate("()=>({phase:Game.state&&Game.state.phase,hand:(Game.state&&Game.state.hand||[]).length,gid:Game.gid})")
    ok('★ 断线前真到打牌阶段',before['phase']=='play',str(before))

    # 断线期间：第二个真账号给 A 发私聊（测离线补投）
    Bp=Peer(br,'B');ub=Bp.login()
    ok('★ B 真登录（不同账号）',bool(ub) and ub!=ua,ua+' / '+ub)
    MSG='离线期间消息_'+uuid.uuid4().hex[:5]
    n0=len(A.recv)
    A.pg.evaluate("""()=>{const a=window.__wsList.filter(x=>x.ws&&x.ws.readyState===1);
      if(a.length) a[a.length-1].ws.close(); return a.length}""")
    A.pg.wait_for_timeout(260)
    ok('★ WS 真被断开',A.pg.evaluate("()=>window.__wsList.filter(x=>x.ws).every(x=>x.ws.readyState>1)"),
       str(A.pg.evaluate("()=>window.__wsList.filter(x=>x.ws).map(x=>x.ws.readyState)"))[:120])
    Bp.pg.evaluate("(o)=>Net.send({t:'chat',to:o.to,msg:{kind:'text',text:o.msg}})",{'to':ua,'msg':MSG})
    Bp.pg.wait_for_timeout(420)

    # 等待自动重连（schedule 700ms 起步）
    reconnected=False
    for _ in range(30):
        A.pg.wait_for_timeout(250)
        if A.pg.evaluate("()=>!!(window.Net&&Net.open)"):reconnected=True;break
    ok('★ Net 自动重连成功',reconnected,
       str(A.pg.evaluate("()=>({open:window.Net&&Net.open,n:window.__wsList.filter(x=>x.ws).length})"))[:150])
    auths=A.frames('auth')
    ok('★ 重连后重新发 auth（≥2 次）',len(auths)>=2,str(auths)[:160])

    # 服务端是否把房间还给我（room / game 回包）
    A.pg.wait_for_timeout(1400);dismiss(A.pg)
    after=A.pg.evaluate("()=>({phase:Game.state&&Game.state.phase,hand:(Game.state&&Game.state.hand||[]).length,gid:Game.gid})")
    ok('★ 重连后牌局状态仍在（没被清扫/没回大厅）',
       after['phase']=='play' and after['hand']==before['hand'] and after['gid']==before['gid'],
       '前=%s 后=%s'%(before,after))
    resumes=A.frames('room:resume')
    ok('★ 没有重复刷 room:resume（v114 去重生效）',len(resumes)<=3,
       '次数=%d'%len(resumes))

    # 设计口径（服务端 auth 2521-2535）：回来补一条 offline:digest 汇总，
    # 消息本身已 saveMsg 落库，点开会话时 chat:history 拉回。不是逐条重投。
    dig=[(J(x) or {}) for x in A.recv[n0:] if (J(x) or {}).get('t')=='offline:digest']
    ok('★ 重连后收到离线汇总 offline:digest',len(dig)>0,str(dig[-1:])[:170])
    # 真正要验的是「消息会不会丢」：真打开与 B 的会话，历史里必须能找到它
    A.pg.evaluate("(u)=>{try{Chat.open(u)}catch(e){}}",ub)
    A.pg.wait_for_timeout(900)
    bubbles=str(A.pg.evaluate("""()=>{const m=document.querySelector('#msgs')||document.querySelector('#thread');
      return m?m.innerText:''}""") or '')
    ok('★ 断线期间的私聊没丢（真打开会话能拉到历史）',MSG in bubbles,bubbles[-170:])

    # 再来一次：断线 → 立刻手动发一条，验证 queue 补发不丢
    A.pg.evaluate("""()=>{const a=window.__wsList.filter(x=>x.ws&&x.ws.readyState===1);
      if(a.length) a[a.length-1].ws.close()}""")
    A.pg.wait_for_timeout(200)
    Q='队列消息_'+uuid.uuid4().hex[:5]
    A.pg.evaluate("(o)=>Net.send({t:'chat',to:o.to,msg:{kind:'text',text:o.msg}})",{'to':ub,'msg':Q})
    for _ in range(30):
        A.pg.wait_for_timeout(250)
        if A.pg.evaluate("()=>!!(window.Net&&Net.open)"):break
    A.pg.wait_for_timeout(500)
    qsent=any(Q in s for s in A.sent[-60:])
    ok('★ 断线期间发的消息在重连后补发出去（queue 不丢）',qsent)
    Bp.pg.wait_for_timeout(700)
    qrecv=any(Q in (x or '') for x in Bp.recv[-60:])
    ok('★ 对方真收到这条补发消息',qrecv)

    real=[e for e in A.errs+Bp.errs if 'favicon' not in e.lower() and '101.201.106.149' not in e]
    ok('★ 两端 0 个 JS 异常',len(real)==0,str(real[:3])[:170])
    A.close();Bp.close();br.close()

print('\n=== v121 第十八轮 B · WS 断线重连: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
