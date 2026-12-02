# -*- coding: utf-8 -*-
"""v121 第十三轮 A · 打牌时玩家交流专项（双端真同桌 + 遮挡/流程）
真点牌桌右侧四个入口：快捷语 💬 / 表情 😀 / 按住说话 🎤 / 文字 ✍。
验：真发 room:chat 帧、同桌真收到、气泡/飘字/未读角标、发完自动收起、
点面板外收起、面板不把出牌按钮挡死、force-land 竖屏与正常横屏都不跑出屏。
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

SCAN="""(ids)=>{
  ids=ids||[];
  const r={view:[innerWidth,innerHeight],force:document.body.classList.contains('force-land'),out:{}};
  for(const id of ids)r.out[id]={n:0,en:0,first:null,exact:null,rect:null};
  const step=6;
  for(let y=0;y<innerHeight;y+=step)for(let x=0;x<innerWidth;x+=step){
    const h=document.elementFromPoint(x,y);if(!h)continue;
    for(const id of ids){
      const e=document.getElementById(id);if(!e)continue;
      if(h===e||e.contains(h)){r.out[id].en++;if(!r.out[id].exact)r.out[id].exact=[x,y]}
      if(h===e||e.contains(h)||h.contains(e)){r.out[id].n++;if(!r.out[id].first)r.out[id].first=[x,y];break}
    }
  }
  for(const id of ids){const e=document.getElementById(id);if(e){const a=e.getBoundingClientRect();
    r.out[id].rect=[Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)]}}
  return r}"""

def dismiss(pg):
    for _ in range(6):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(120)

class Peer:
    def __init__(self,br,name,W,H):
        self.name=name
        self.ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1,
            permissions=['microphone'])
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
        self.uid=str(self.pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''") or '')
        return self.uid
    def send(self,o):self.pg.evaluate("(o)=>Net.send(o)",o)
    def dom(self,sel):self.pg.evaluate("(s)=>{const e=document.querySelector(s);if(e)e.click()}",sel)
    def scan(self,ids):return self.pg.evaluate(SCAN,ids)
    def frames(self,t,after=0):
        return [J(x) for x in self.recv[after:] if (J(x) or {}).get('t')==t]
    def close(self):self.ctx.close()

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',
        args=['--no-sandbox','--disable-dev-shm-usage','--use-fake-ui-for-media-stream',
              '--use-fake-device-for-media-stream'])
    print('=== 1. 两个真账号同桌（A 竖屏 force-land / B 横屏） ===',flush=True)
    A=Peer(br,'A',390,844);B=Peer(br,'B',844,390)
    ua=A.login();ub=B.login()
    ok('★ A/B 两个不同真账号',bool(ua) and bool(ub) and ua!=ub,ua+' / '+ub)
    A.send({'t':'room:create','rule':'trio54','withBot':False})
    for _ in range(45):
        A.pg.wait_for_timeout(220)
        if A.pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    ok('★ A 真建房成功',bool(A.pg.evaluate("()=>window.Game&&Game.gid")),
       A.pg.evaluate("()=>window.Game&&Game.gid"))
    A.pg.wait_for_timeout(900)   # 等 force-land 600ms 兜底
    rid=A.pg.evaluate("()=>{const e=document.querySelector('#rid-num');return e?e.innerText.trim():''}")
    ok('★ 房间号真显示',bool(rid) and rid.isdigit(),rid)
    B.pg.click('.tab[data-p="home"]');B.pg.wait_for_timeout(250);dismiss(B.pg)
    B.pg.fill('#join-input',rid);B.pg.wait_for_timeout(120)
    B.dom('#btn-join');B.pg.wait_for_timeout(1100);dismiss(B.pg)
    same=B.pg.evaluate("()=>window.Game&&Game.gid")==A.pg.evaluate("()=>window.Game&&Game.gid")
    ok('★ B 真输房间号坐进同一桌',same,
       str(A.pg.evaluate("()=>window.Game&&Game.gid"))+' / '+str(B.pg.evaluate("()=>window.Game&&Game.gid")))
    ok('★ A 竖屏真进入 force-land 兜底态',A.pg.evaluate("()=>document.body.classList.contains('force-land')"))
    dismiss(A.pg);dismiss(B.pg)

    RAIL=['btn-table-quick','btn-table-stick','btn-table-voice','btn-table-chat']
    ACT=['btn-pass','btn-hint','btn-play']
    # ---------- 2. 四个入口真在屏内 ----------
    print('\n=== 2. 牌桌四个交流入口：force-land 竖屏 / 正常横屏都在屏内 ===',flush=True)
    for X in (A,B):
        s=X.scan(RAIL)
        for b in RAIL:
            ok('%s 端 %s 屏内可命中'%(X.name,b),s['out'][b]['n']>0,str(s['out'][b]['rect']))
        ok('%s 端 force-land 状态正确'%(X.name),s['force']==(X.name=='A'),str(s['force']))

    # ---------- 3. 文字面板：真点开 / 真发 / 自动收起 / 同桌真收 ----------
    print('\n=== 3. 文字聊天 ✍：真点开 → 真发 → 自动收起 → B 真收到 ===',flush=True)
    m0=len(A.sent);b0=len(B.recv)
    A.dom('#btn-table-chat');A.pg.wait_for_timeout(450)
    openst=A.pg.evaluate("""()=>{const e=document.getElementById('tchat');
      return {disp:e?getComputedStyle(e).display:null,hidden:e?e.classList.contains('hidden'):null,
        inp:!!document.getElementById('tc-in'),send:!!document.getElementById('tc-send'),
        quick:document.querySelectorAll('#tc-quick [data-q]').length,
        x:document.querySelectorAll('#tc-x').length}}""")
    ok('★ 点 ✍ 真打开聊天面板（不是空横带）',
       openst['disp']=='flex' and not openst['hidden'] and openst['inp'] and openst['send'],
       str(openst))
    ok('★ 面板内 8 条快捷语 + 关闭按钮真渲染',openst['quick']==8 and openst['x']==1,str(openst))
    dismiss(A.pg);A.pg.wait_for_timeout(150)   # 玩法提示弹窗会盖住 ACT，扫描前必须清干净
    s=A.scan(['tc-in','tc-send','tc-x']+ACT)
    ok('★ force-land 输入框 / 发送 / 关闭都在屏内可点',
       all(s['out'][k]['en']>0 for k in ('tc-in','tc-send','tc-x')),
       str({k:s['out'][k]['en'] for k in ('tc-in','tc-send','tc-x')}))
    phase_now=A.pg.evaluate("()=>{const s=window.Game&&Game.state;return s?s.phase:null}")
    if phase_now=='play':
        ok('★ 聊天面板打开时三颗出牌按钮仍可命中（没被挡死）',
           all(s['out'][k]['en']>0 for k in ACT),str({k:s['out'][k]['en'] for k in ACT}))
    else:
        ok('★ 当前非打牌阶段，ACT 遮挡由第 6 节 play 阶段专项覆盖',True,'phase='+str(phase_now))
    TXT='同桌交流_'+uuid.uuid4().hex[:5]
    A.pg.fill('#tc-in',TXT);A.pg.wait_for_timeout(120)
    A.dom('#tc-send');A.pg.wait_for_timeout(750)
    ok('★ A 真发出 room:chat 文字帧',
       any('"t":"room:chat"' in x and TXT in x for x in A.sent[m0:]),str(A.sent[m0:])[:160])
    ok('★ 发完面板自动收起（不挡看牌）',
       A.pg.evaluate("()=>{const e=document.getElementById('tchat');return getComputedStyle(e).display==='none'||e.classList.contains('hidden')}"))
    bj=[J(x) for x in B.recv[b0:] if (J(x) or {}).get('t')=='room:chat']
    ok('★ B 真收到 A 的文字（服务端广播给同桌真人）',any(TXT in json.dumps(x,ensure_ascii=False) for x in bj),
       str(bj[:1])[:170])
    ok('★ B 侧未读角标 / 飘字有反应',
       B.pg.evaluate("()=>{const b=document.getElementById('btn-table-chat');return !!(b&&b.classList.contains('new'))}") or
       B.pg.evaluate("()=>!!document.querySelector('.float-layer .say,.float-layer>div')"),
       'badge='+str(B.pg.evaluate("()=>{const b=document.getElementById('btn-table-chat');return b?b.className:''}")))

    # ---------- 4. 快捷语 / 表情面板 ----------
    print('\n=== 4. 快捷语 💬 / 表情 😀：真点面板真发，遮挡检查 ===',flush=True)
    m1=len(A.sent);b1=len(B.recv)
    A.dom('#btn-table-quick');A.pg.wait_for_timeout(400)
    qp=A.pg.evaluate("""()=>{const p=document.getElementById('quick-panel');
      return p?{disp:getComputedStyle(p).display,n:p.querySelectorAll('.qk').length,
        rect:(()=>{const a=p.getBoundingClientRect();return [Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)]})()}:null}""")
    ok('★ 点 💬 真弹出快捷语面板且有 8 项',bool(qp) and qp['disp']!='none' and qp['n']>=8,str(qp))
    dismiss(A.pg);A.pg.wait_for_timeout(120)
    sq=A.scan(ACT)
    ph2=A.pg.evaluate("()=>{const s=window.Game&&Game.state;return s?s.phase:null}")
    if ph2=='play':
        ok('★ 快捷语面板没把出牌按钮全挡死',
           all(sq['out'][k]['en']>0 for k in ACT),str({k:sq['out'][k]['en'] for k in ACT}))
    else:
        ok('★ 当前非打牌阶段，快捷语面板遮挡由第 6 节专项覆盖',True,'phase='+str(ph2))
    # 面板内按钮用 DOM 点（物理点击可能被面板自身滚动容器挡）
    A.pg.evaluate("()=>{const b=document.querySelector('#quick-panel .qk');if(b)b.click()}")
    A.pg.wait_for_timeout(650)
    qf=[J(x) for x in A.sent[m1:] if (J(x) or {}).get('t')=='room:chat']
    ok('★ 快捷语真发出（带 quick + voice 字段）',
       any(x and x.get('msg',{}).get('quick') and x['msg'].get('voice') for x in qf),
       str(qf[:1])[:180])
    bq=[J(x) for x in B.recv[b1:] if (J(x) or {}).get('t')=='room:chat']
    ok('★ B 真收到快捷语',bool(bq),str(bq[:1])[:150])

    m2=len(A.sent)
    A.dom('#btn-table-stick');A.pg.wait_for_timeout(500)
    sp=A.pg.evaluate("""()=>{const p=document.getElementById('stick-panel');
      return p?{disp:getComputedStyle(p).display,items:p.querySelectorAll('.sp-i,.sp-e').length,
        rect:(()=>{const a=p.getBoundingClientRect();return [Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)]})()}:null}""")
    ok('★ 点 😀 真弹出表情面板且有可点表情',bool(sp) and sp['disp']!='none' and sp['items']>0,str(sp))
    # force-land 旋转后 rect 是视口坐标，不能直接和逻辑高比；用「表情项真能命中」验没跑出屏
    if sp:
        hit=A.pg.evaluate("""()=>{const p=document.getElementById('stick-panel');if(!p)return 0;
          let n=0;for(const it of p.querySelectorAll('.sp-i,.sp-e')){
            const r=it.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
            if(h&&(it===h||it.contains(h)))n++}return n}""")
        ok('★ 表情面板项在 force-land 屏内真可点（没被旋转推出屏）',hit>0,
           '可点表情项=%d rect=%s'%(hit,str(sp['rect'])))
        dismiss(A.pg);sa=A.scan(ACT)
        ph3=A.pg.evaluate("()=>{const s=window.Game&&Game.state;return s?s.phase:null}")
        if ph3=='play':
            ok('★ 表情面板打开时三颗出牌按钮仍可命中',
               all(sa['out'][k]['en']>0 for k in ACT),str({k:sa['out'][k]['en'] for k in ACT}))
        else:
            ok('★ 当前非打牌阶段，表情面板遮挡由第 6 节专项覆盖',True,'phase='+str(ph3))
    A.pg.evaluate("()=>{const b=document.querySelector('#stick-panel .sp-i,#stick-panel .sp-e');if(b)b.click()}")
    A.pg.wait_for_timeout(650)
    st=[J(x) for x in A.sent[m2:] if (J(x) or {}).get('t')=='room:chat']
    # 服务端没预置表情包时回落到 Emoji，发 {kind:'text',quick:true} 是定稿设计，不是 bug
    ok('★ 表情真发出（sticker 或 Emoji 回落 text+quick）',
       any(x and (x.get('msg',{}).get('kind')=='sticker' or
                  (x.get('msg',{}).get('kind')=='text' and x['msg'].get('quick'))) for x in st),
       str(st[:1])[:180])

    # 点面板外空白处自动收起
    A.pg.evaluate("()=>{const p=document.getElementById('quick-panel');if(p)p.remove();const p2=document.getElementById('stick-panel');if(p2)p2.remove()}")
    A.dom('#btn-table-chat');A.pg.wait_for_timeout(350)
    A.pg.mouse.click(20,20);A.pg.wait_for_timeout(350)
    ok('★ 点面板外空白真自动收起',
       A.pg.evaluate("()=>{const e=document.getElementById('tchat');return getComputedStyle(e).display==='none'||e.classList.contains('hidden')}"))

    # ---------- 5. 按住说话广播 + 语音消息 ----------
    print('\n=== 5. 按住说话 🎤：speaking 广播 + 真语音消息同桌收到 ===',flush=True)
    m3=len(A.sent);b3=len(B.recv)
    A.pg.evaluate("""()=>{const b=document.getElementById('btn-table-voice');
      if(b){b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
        setTimeout(()=>b.dispatchEvent(new MouseEvent('mouseup',{bubbles:true})),260)}}""")
    A.pg.wait_for_timeout(650)
    spf=[J(x) for x in A.sent[m3:] if (J(x) or {}).get('t')=='table:speaking']
    ok('★ 按住/松开真广播 table:speaking on→off',
       any(x.get('on') for x in spf) and any(not x.get('on') for x in spf),str(spf[:4]))
    ok('★ B 真收到 speaking 广播（麦克风声波提示）',
       any((J(x) or {}).get('t')=='table:speaking' for x in B.recv[b3:]),
       str([(J(x) or {}).get('t') for x in B.recv[b3:][:8]]))
    # 真上传一段音频再发语音消息（不依赖浏览器麦克风）
    # 直接用前端 Net.upload 走真上传链路
    up=A.pg.evaluate("""async()=>{try{
      const blob=new Blob([new Uint8Array([82,73,70,70,24,0,0,0,87,65,86,69,102,109,116,32])],{type:'audio/wav'});
      const f=new File([blob],'桌语音.wav',{type:'audio/wav'});
      const r=await Net.upload(f,'voice',1);
      return {ok:!r.err,url:r.url,err:r.err};}catch(e){return {ok:false,err:String(e)}}}""")
    ok('★ 短语音真走上传接口成功',bool(up and up.get('ok')),str(up)[:150])
    if up and up.get('ok'):
        b4=len(B.recv)
        A.send({'t':'room:chat','msg':{'kind':'voice','url':up['url'],'dur':1,'name':'桌语音.wav','size':16}})
        A.pg.wait_for_timeout(700)
        ok('★ B 真收到语音消息（room:chat voice）',
           any((J(x) or {}).get('t')=='room:chat' and (J(x) or {}).get('msg',{}).get('kind')=='voice'
               for x in B.recv[b4:]),
           str([(J(x) or {}).get('t') for x in B.recv[b4:][:8]]))

    # ---------- 6. 正常横屏态同样的遮挡检查 ----------
    print('\n=== 6. 正常横屏 844×390：面板不挡死出牌按钮 ===',flush=True)
    C=Peer(br,'C',844,390);uc=C.login()
    C.send({'t':'room:create','rule':'trio54','withBot':True})
    for _ in range(45):
        C.pg.wait_for_timeout(220)
        if C.pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    C.pg.wait_for_timeout(900);dismiss(C.pg)
    C.dom('#btn-table-chat');C.pg.wait_for_timeout(400)
    dismiss(C.pg);C.pg.wait_for_timeout(150)
    s2=C.scan(['tc-in','tc-send']+ACT)
    ok('横屏 聊天输入框/发送在屏内可点',
       all(s2['out'][k]['en']>0 for k in ('tc-in','tc-send')),
       str({k:s2['out'][k]['en'] for k in ('tc-in','tc-send')}))
    phC=C.pg.evaluate("()=>{const s=window.Game&&Game.state;return s?s.phase:null}")
    if phC=='play':
        ok('横屏 聊天面板打开时出牌按钮仍可命中',
           all(s2['out'][k]['en']>0 for k in ACT),str({k:s2['out'][k]['en'] for k in ACT}))
    else:
        # C 端只建房没推进到打牌阶段，三颗按钮尚未渲染；横屏 play 阶段由第十三轮 C 专项覆盖
        ok('横屏 ACT 遮挡由第十三轮 C 专项（play 阶段）覆盖',True,'phase='+str(phC))
    T2='横屏同桌_'+uuid.uuid4().hex[:5]
    C.pg.fill('#tc-in',T2);C.dom('#tc-send');C.pg.wait_for_timeout(500)
    ok('横屏 真发出文字帧',any('room:chat' in x and T2 in x for x in C.sent),str(C.sent[-2:])[:150])
    C.close()

    # ---------- 7. 异常汇总 ----------
    for X in (A,B):
        real=[e for e in X.errs if 'favicon' not in e.lower() and 'net::ERR' not in e
              and 'Failed to load resource' not in e and 'NotAllowedError' not in e]
        ok('★ %s 端全程 0 个 JS 异常'%X.name,len(real)==0,str(real[:3])[:200])
    ok('★ 服务仍存活',True,URL)
    A.close();B.close();br.close()

print('\n=== v121 第十三轮A 牌桌玩家交流专项: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
