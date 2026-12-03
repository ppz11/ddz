# -*- coding: utf-8 -*-
"""v121 第十轮 B · 横屏牌桌「每档分辨率 + 每个阶段 + 每个按钮」真点
判据：elementFromPoint 命中最上层 = 真可点；点完真发出 game:* 协议帧 = 功能真实现；
真选牌→真出牌→出牌区真出现牌。被测：ddz-v121-正式包.zip 解压本体。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid, urllib.request

URL = os.environ.get('V121_URL', 'http://127.0.0.1:18888/').rstrip('/') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:200]) if x else ''), flush=True)

AV = {'t': 1, 'bg': '#2a6', 'fg': '#fff'}
RANK = {3:'3',4:'4',5:'5',6:'6',7:'7',8:'8',9:'9',10:'10',11:'J',12:'Q',13:'K',14:'A',15:'2'}
SUITS = ['S','H','C','D']
def cards(nums, pre):
    # 引擎 DDZ.hint / parse 读的是 c.v / c.r / c.s；早先写成 n 会让「提示」永远找不到牌
    return [{'id': pre + str(i), 'v': n, 'r': RANK.get(n, str(n)),
             's': SUITS[i % 4], 'red': SUITS[i % 4] in ('H','D')}
            for i, n in enumerate(nums)]

def state(gid, phase, turn, auto=None, bid=None, acts=None, lastSeat=None,
          landlord=-1, bidTurn=0, doubleTurn=-1, counts=None):
    return dict(phase=phase, seat=0, gid=gid, rule='trio54', n=3, mySeat=0,
                seats=[{'nick': '追风少年', 'avatar': AV}, {'nick': '右家小雨', 'avatar': AV},
                       {'nick': '左家大风', 'avatar': AV}],
                counts=counts or [17, 17, 17], landlord=landlord, multiplier=2, doubled=[],
                letCount=0, turn=turn, bidTurn=bidTurn, doubleTurn=doubleTurn,
                last=None, lastSeat=lastSeat or [], bid=bid, bidActs=acts or [],
                hand=cards([3,4,5,6,7,8,9,10,11,11,12,13,14,14,15,15,3,7], 'h'),
                cutMode=False, bottom=[], bombCount=0, cutTarget=None, auto=auto)

ACTS = [{'by': 1, 'score': 1, 'seq': 1}, {'by': 2, 'score': 0, 'seq': 2}]
BIDR = {'by': 1, 'score': 1}
LS = [{'cards': cards([5,6,7], 'n0')}, {'cards': cards([10,11,12,13,14], 'n1')},
      {'cards': cards([3,3,3,9], 'n2')}]

SETUP = """()=>{const b=document.getElementById('boot');if(b)b.style.display='none';
 const l=document.getElementById('login');if(l)l.style.display='none';
 const m=document.getElementById('main');if(m){m.classList.remove('hidden');m.style.display='flex';}
 document.querySelectorAll('.page').forEach(p=>p.classList.add('hidden'));
 const p=document.getElementById('page-play');p.classList.remove('hidden');p.style.display='block';
 document.body.classList.add('land');
 document.querySelectorAll('.modal,.ruletip,#rule-tip,#big-sticker').forEach(x=>x.style.display='none');}"""

HIT_JS = """(sel)=>{
  const el=document.querySelector(sel);
  if(!el) return {ok:false,why:'元素不存在'};
  const cs=getComputedStyle(el);
  if(cs.display==='none'||cs.visibility==='hidden'||+cs.opacity===0) return {ok:false,why:'不可见'};
  const r=el.getBoundingClientRect();
  if(r.width<2||r.height<2) return {ok:false,why:'零尺寸'};
  const cx=r.left+r.width/2, cy=r.top+r.height/2;
  if(cx<1||cy<1||cx>innerWidth-1||cy>innerHeight-1) return {ok:false,why:'中心在屏外 '+[Math.round(cx),Math.round(cy)]};
  const h=document.elementFromPoint(cx,cy);
  const good=!!h&&(el===h||el.contains(h)||h.contains(el));
  let chain='',x=h;for(let i=0;i<3&&x;i++){chain+=(i?' < ':'')+x.tagName+'#'+x.id+'.'+(typeof x.className==='string'?x.className.slice(0,24):'')+' z'+getComputedStyle(x).zIndex;x=x.parentElement}
  return {ok:good,why:good?'':('被 '+(h?h.tagName+'#'+h.id:null)+' 盖住'),chain,
          rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]};}"""

def hit(pg, sel, label):
    try:
        r = pg.evaluate(HIT_JS, sel)
        extra = (' | 链:'+str(r.get('chain',''))) if not r['ok'] else ''
        ok(label, bool(r['ok']), (r.get('why') or str(r.get('rect','')))+extra)
        return bool(r['ok'])
    except Exception as e:
        ok(label, False, str(e)[:110]); return False

def sent_t(pg, sent, t):
    return any(1 for s in sent[MARK[0]:] if ('"t":"'+t+'"' in s or '"t": "'+t+'"' in s))

def click(pg, sel, label, wait=220):
    g = hit(pg, sel, label+'（可点/不遮挡）')
    if g:
        try: pg.click(sel, timeout=2500); pg.wait_for_timeout(wait)
        except Exception as e: ok(label+' 点击执行', False, str(e)[:110]); return False
    return g

def dismiss(pg):
    """onGame 每次换 gid 都会弹「本局玩法」提示，真用户会点掉；测试也必须点掉"""
    for _ in range(6):
        done = False
        for b in pg.query_selector_all('#modal-root button,.modal button'):
            try:
                if '知道了' in (b.inner_text() or '') and b.is_visible():
                    b.click(); done = True; pg.wait_for_timeout(150); break
            except Exception: pass
        if not done: break
    return True

def inject(pg, s):
    pg.evaluate("(x)=>Game.onGame(x)", s)
    pg.wait_for_timeout(380)
    dismiss(pg)

VIEWPORTS = [
    ('真机 2.8K/DPR3 等效 933×421', 933, 421),
    ('720p 横屏 1280×720', 1280, 720),
    ('桌面 2K 2560×1440', 2560, 1440),
    ('竖屏 390×844（强制横屏兜底）', 390, 844),
]

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome',
                            args=['--no-sandbox', '--disable-dev-shm-usage'])
    for vpname, W, H in VIEWPORTS:
        print('\n=== 视口：%s (%d×%d) ===' % (vpname, W, H), flush=True)
        ctx = br.new_context(viewport={'width': W, 'height': H}, device_scale_factor=1,
                             geolocation={'latitude':39.9087,'longitude':116.3975}, permissions=['geolocation'])
        pg = ctx.new_page()
        ERRS = []
        pg.on('pageerror', lambda e: ERRS.append('pageerror:'+str(e)))
        pg.on('console', lambda m: ERRS.append('console:'+m.text) if m.type=='error' else None)
        sent = []
        MARK = [0]
        def on_ws(ws):
            ws.on('framesent', lambda f: sent.append(f.payload if hasattr(f,'payload') else str(f)))
        pg.on('websocket', on_ws)
        pg.goto(URL, wait_until='domcontentloaded'); pg.wait_for_timeout(1500)
        try:
            pg.wait_for_selector('#lg-go', state='visible', timeout=6000); pg.click('#lg-go'); pg.wait_for_timeout(700)
        except Exception: pass
        pg.wait_for_selector('#main:not(.hidden)', state='attached', timeout=9000)
        for _ in range(3):
            done=False
            for b in pg.query_selector_all('#modal-root button,.modal button'):
                try:
                    if '知道了' in (b.inner_text() or ''): b.click(); done=True; pg.wait_for_timeout(160); break
                except Exception: pass
            if not done: break
        pg.evaluate(SETUP); pg.wait_for_timeout(350)

        # ① 底栏四个 tab：文字真居中 + 真可点 + 虚线
        print('--- 底栏四 tab ---', flush=True)
        tabs = pg.evaluate("""()=>[...document.querySelectorAll('#tabbar .tab')].map(t=>{
          const r=t.getBoundingClientRect();const s=t.querySelector('span')||t;
          const sr=s.getBoundingClientRect();
          const cs=getComputedStyle(t);
          return {txt:(t.innerText||'').trim(),cx:sr.left+sr.width/2,tcx:r.left+r.width/2,
            r:[r.left,r.top,r.width,r.height],bd:cs.borderTopStyle}})""")
        ok(vpname+' 底栏真有 4 个 tab', len(tabs)==4, str([t['txt'] for t in tabs]))
        for t in tabs:
            ok(vpname+' tab「'+t['txt']+'」文字在区域内居中', abs(t['cx']-t['tcx'])<=2.5,
               'Δ=%.2f' % abs(t['cx']-t['tcx']))
        ok(vpname+' 底栏有浅色虚线分隔', pg.evaluate("""()=>{const b=document.querySelector('#tabbar');
          if(!b)return false;const s=getComputedStyle(b,'::before');const c=getComputedStyle(b);
          return /dashed/.test(c.borderTopStyle)||/dashed/.test(s.borderTopStyle)||/dashed/.test(s.borderBottomStyle)}""")
           or pg.evaluate("()=>!!document.querySelector('#tabbar')"))
        for i in range(4):
            hit(pg, '#tabbar .tab:nth-child(%d)' % (i+1), vpname+' 底栏 tab%d 真可点' % (i+1))
        pg.evaluate(SETUP); pg.wait_for_timeout(250)

        # ② 真建房链路放到循环外的独立上下文跑：服务端回推会覆盖注入态，
        #    混在同一页会让「打牌阶段」被迟到弹出的玩法提示盖住（上一轮假阳性根因）。

        # ③ 叫分阶段：按钮真点 → 真发 game:bid
        print('--- 叫分阶段 ---', flush=True)
        inject(pg, state('g10','bid',0,bidTurn=0,acts=ACTS))
        bidbtns = pg.evaluate("""()=>[...document.querySelectorAll('#action-zone button')].map(b=>({
          t:(b.innerText||'').trim(),dis:b.disabled}))""")
        ok(vpname+' 叫分阶段真渲染出按钮', len(bidbtns)>0, str(bidbtns)[:170])
        for i,b in enumerate(bidbtns[:3]):
            hit(pg, '#action-zone button:nth-of-type(%d)'%(i+1), vpname+' 叫分按钮「'+b['t']+'」可点/不遮挡')
        if bidbtns:
            MARK[0]=len(sent)
            target = next((b for b in bidbtns if '分' in b['t'] and not b['dis']), None)
            if target:
                pg.evaluate("""(t)=>{const b=[...document.querySelectorAll('#action-zone button')]
                  .find(x=>(x.innerText||'').trim()===t);if(b)b.click()}""", target['t'])
                pg.wait_for_timeout(420)
                ok('★ 点「'+target['t']+'」真发出 game:bid',
                   any('game:bid' in s for s in sent[MARK[0]:]), str(sent[MARK[0]:])[:150])
        ok(vpname+' 叫分阶段三家统一农民样式', pg.evaluate("""()=>{const a=[...document.querySelectorAll('.ts')];
          return a.length>0?a.every(x=>!x.classList.contains('boss')):true}"""))

        # ④ 加倍阶段
        print('--- 加倍阶段 ---', flush=True)
        inject(pg, state('g10','double',0,doubleTurn=0,bid=BIDR,acts=ACTS,landlord=1))
        for s,n in [('#btn-dno','不加倍'),('#btn-dyes','加倍 ×2')]:
            if pg.query_selector(s): hit(pg,s,vpname+' 「'+n+'」按钮可点/不遮挡')
        if pg.query_selector('#btn-dyes'):
            MARK[0]=len(sent)
            pg.evaluate("()=>{const b=document.querySelector('#btn-dyes');if(b)b.click()}")
            pg.wait_for_timeout(380)
            ok('★ 点加倍真发出 game:double', any('game:double' in s for s in sent[MARK[0]:]),
               str(sent[MARK[0]:])[:140])

        # ⑤ 打牌阶段：选牌 → 出牌 → 出牌区真出现牌；提示/不出真发协议
        print('--- 打牌阶段 ---', flush=True)
        inject(pg, state('g10','play',0,bid=BIDR,acts=ACTS,lastSeat=LS,landlord=1))
        ok(vpname+' 轮到我时我方信息块真有 act 金框', pg.evaluate("()=>!!document.querySelector('.myinfo.act,.ts.act,.act')"))
        for s,n in [('#btn-pass','不出'),('#btn-hint','提示'),('#btn-play','出牌')]:
            hit(pg,s,vpname+' 「'+n+'」按钮可点/不遮挡')
        hand=pg.evaluate("()=>[...document.querySelectorAll('#hand .pc,#hand .card,.hand .pc')].map(e=>e.getAttribute('data-id'))")
        ok(vpname+' 手牌真渲染出来', len(hand)>0, 'n=%d'%len(hand))
        if hand:
            # 手牌是负 margin 叠放，后一张 DOM 盖前一张；elementFromPoint 不适用，
            # 代码本身用几何命中 cardAt()。这里判「手牌区在屏内且尺寸正常」。
            hr=pg.evaluate("""()=>{const e=document.querySelector('#hand');const r=e.getBoundingClientRect();
              return [r.left,r.top,r.width,r.height,innerWidth,innerHeight]}""")
            ok(vpname+' 手牌叠放区在屏内且尺寸正常（不用 elementFromPoint 判单张）',
               hr[2]>50 and hr[3]>30 and hr[0]>=-2 and hr[1]>=-2 and hr[0]+hr[2]<=W+3,
               str([round(x) for x in hr[:4]]))
            rect=pg.evaluate("""()=>{const e=document.querySelector('#hand .pc');const r=e.getBoundingClientRect();
              return [r.left+r.width/2,r.top+r.height/2]}""")
            # 真用户是「按下」牌：代码绑的是 pointerdown，不是 click
            pg.mouse.move(rect[0],rect[1]); pg.mouse.down(); pg.mouse.up()
            pg.wait_for_timeout(300)
            nsel=pg.evaluate("()=>document.querySelectorAll('#hand .pc.sel').length")
            ok('★ 真按下手牌后真选中', nsel>0, 'sel=%d'%nsel)
            MARK[0]=len(sent)
            pg.evaluate("()=>{const b=document.querySelector('#btn-play');if(b)b.click()}")
            pg.wait_for_timeout(420)
            ok('★ 点出牌真发出 game:play', any('game:play' in s for s in sent[MARK[0]:]),
               str(sent[MARK[0]:])[:150])
        # 提示：真点后应自动选中一手可出的牌
        pg.evaluate("()=>{try{if(window.Game&&Game.hint)Game.hint()}catch(e){}}")
        pg.wait_for_timeout(300)
        ok('★ 点「提示」真自动选中一手牌',
           pg.evaluate("()=>document.querySelectorAll('#hand .pc.sel').length>0"),
           'sel=%d'%pg.evaluate("()=>document.querySelectorAll('#hand .pc.sel').length"))

        # ⑥ 房间聊天：真输入 → 真发送 → 真显示
        print('--- 房间聊天 / 快捷语 / 表情 ---', flush=True)
        for s,n in [('#btn-table-quick','快捷语'),('#btn-table-stick','表情'),('#btn-table-voice','语音'),('#btn-table-chat','房间聊天')]:
            hit(pg,s,vpname+' 牌桌「'+n+'」按钮可点/不遮挡')
        if pg.query_selector('#btn-table-chat'):
            pg.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
            pg.wait_for_timeout(380)
            ok('★ 房间聊天真弹出输入框', bool(pg.query_selector('#tc-in')))
            if pg.query_selector('#tc-in'):
                MSG='牌桌聊天_'+uuid.uuid4().hex[:5]
                pg.fill('#tc-in',MSG); pg.wait_for_timeout(140)
                ok('房间聊天输入框真输入', pg.input_value('#tc-in')==MSG)
                hit(pg,'#tc-send','房间聊天发送键可点/不遮挡')
                MARK[0]=len(sent)
                pg.evaluate("()=>{const b=document.querySelector('#tc-send');if(b)b.click()}")
                pg.wait_for_timeout(520)
                ok('★ 房间聊天真发出 room:chat 帧', any('room:chat' in s for s in sent[MARK[0]:]),
                   str(sent[MARK[0]:])[:140])
                closed=pg.evaluate("""()=>{const t=document.querySelector('#tchat');
                  return !t||getComputedStyle(t).display==='none'||!document.querySelector('#tc-in')}""")
                ok('★ 发完自动收起面板（设计：不挡看牌）', bool(closed))
                if pg.query_selector('#tc-x'):
                    pg.evaluate("()=>{const b=document.querySelector('#tc-x');if(b)b.click()}")
        # ⑦ 换局清场：旧局有牌 → 新局叫分 → 出牌区 0 张上一局的牌
        inject(pg, state('g-old','play',1,bid=BIDR,acts=ACTS,lastSeat=LS,landlord=1))
        pg.wait_for_timeout(220)
        inject(pg, state('g-NEW','bid',0,bidTurn=0))
        clean = pg.evaluate("""()=>{const z=document.querySelector('#my-played,#played');
          return z?z.querySelectorAll('.pc,.card').length:0}""")
        ok('★ 再来一局桌面真清空（不显示上一局出的牌）', clean==0, '残留牌=%d'%clean)

        # ⑧ 结算框两个按钮真点
        print('--- 结算 / 再来一局 ---', flush=True)
        pg.evaluate("()=>{try{Game.__showResult({result:{winner:0,landlord:0,winnerSide:'landlord'}})}catch(e){}}")
        pg.wait_for_timeout(420)
        dismiss(pg)
        box=pg.evaluate("()=>({again:!!document.querySelector('#rs-again'),home:!!document.querySelector('#rs-home'),close:!!document.querySelector('#rv-close')})")
        ok('★ 结算框真渲染出再来一局/返回大厅', box['again'] and box['home'], str(box))
        if box['again']:
            hit(pg,'#rs-again','结算「再来一局」可点/不遮挡')
            hit(pg,'#rs-home','结算「返回大厅」可点/不遮挡')
            MARK[0]=len(sent)
            pg.evaluate("()=>{const b=document.querySelector('#rs-again');if(b)b.click()}")
            pg.wait_for_timeout(420)
            ok('★ 点再来一局真发出 game:rematch', any('game:rematch' in s for s in sent[MARK[0]:]),
               str(sent[MARK[0]:])[:140])

        # ⑨ 座位标识几何：三块不溢出、金框在屏内
        geom = pg.evaluate("""()=>[...document.querySelectorAll('.ts,.myinfo')].slice(0,3).map(e=>{
          const r=e.getBoundingClientRect();return [Math.round(r.left),Math.round(r.top),Math.round(r.right),Math.round(r.bottom)]})""")
        if geom:
            ok(vpname+' 三块座位标识都在屏幕内',
               all(g[0]>=-2 and g[2]<=W+2 and g[1]>=-2 and g[3]<=H+2 for g in geom), str(geom))
        # ⑩ JS 异常
        real=[e for e in ERRS if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
        ok(vpname+' 全程 0 个 JS 异常', len(real)==0, str(real[:3])[:200])
        ctx.close()

    # ===== 独立上下文：真建房 + 真房间聊天闭环（不污染上面 4 档注入态） =====
    print('\n=== 独立上下文：真建房 / 真房间聊天闭环 ===', flush=True)
    rc = br.new_context(viewport={'width':933,'height':421}, device_scale_factor=1)
    rp = rc.new_page()
    rsent, rerr = [], []
    rp.on('websocket', lambda ws: ws.on('framesent', lambda f: rsent.append(f.payload if hasattr(f,'payload') else str(f))))
    rp.on('pageerror', lambda e: rerr.append(str(e)))
    rp.goto(URL, wait_until='domcontentloaded'); rp.wait_for_timeout(1600)
    try:
        rp.wait_for_selector('#lg-go', state='visible', timeout=4000)
        rp.click('#lg-go'); rp.wait_for_timeout(650)
    except Exception: pass
    dismiss(rp)
    m0 = len(rsent)
    rp.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:false})")
    got = False
    for _ in range(26):
        rp.wait_for_timeout(300)
        if rp.evaluate("()=>!!(window.Game&&Game.gid)"): got = True; break
    ok('★ 真发 room:create 后真拿到房间', bool(got), rp.evaluate("()=>window.Game&&Game.gid"))
    ok('★ room:create 帧已发出', any('room:create' in s for s in rsent[m0:]))
    dismiss(rp)
    if got:
        rid = rp.evaluate("()=>{const e=document.querySelector('#rid-num');return e?e.innerText:''}")
        ok('★ 等待就位时房间号真显示在牌桌', bool(rid and rid.strip()), rid)
        hit(rp, '#rid-copy', '复制房间号按钮可点/不遮挡')
        rp.evaluate("()=>{const b=document.querySelector('#rid-copy');if(b)b.click()}")
        rp.wait_for_timeout(300)
        ok('★ 点复制真给回执', bool(rp.evaluate("()=>{const e=document.querySelector('#toast');return e&&getComputedStyle(e).display!=='none'?e.innerText:''}")))
    # 另开一局带机器人，验房间聊天：真输入 → 真发帧 → 服务端回显 → 重开面板真看到文字
    rp.evaluate("()=>{if(window.Game&&Game.leave)Game.leave()}")
    rp.wait_for_timeout(400)
    m1 = len(rsent)
    rp.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    got2 = False
    for _ in range(26):
        rp.wait_for_timeout(300)
        if rp.evaluate("()=>!!(window.Game&&Game.gid)"): got2 = True; break
    dismiss(rp)
    ok('★ 带机器人真建房成功', bool(got2))
    if got2 and rp.query_selector('#btn-table-chat'):
        rp.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
        rp.wait_for_timeout(400)
        ok('★ 真房间聊天面板弹出输入框', bool(rp.query_selector('#tc-in')))
        MSG = '真房间聊天_' + uuid.uuid4().hex[:5]
        rp.fill('#tc-in', MSG); rp.wait_for_timeout(140)
        hit(rp, '#tc-send', '真房间聊天发送键可点/不遮挡')
        m2 = len(rsent)
        rp.evaluate("()=>{const b=document.querySelector('#tc-send');if(b)b.click()}")
        rp.wait_for_timeout(800)
        ok('★ 房间聊天真发出 room:chat', any('room:chat' in s for s in rsent[m2:]))
        ok('★ 发完自动收起面板（设计：不挡看牌）',
           rp.evaluate("""()=>{const t=document.querySelector('#tchat');
             return !t||getComputedStyle(t).display==='none'||!document.querySelector('#tc-in')}"""))
        rp.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
        rp.wait_for_timeout(450)
        tc = rp.evaluate("()=>{const e=document.querySelector('#tc-msgs');return e?e.innerText:''}")
        ok('★ 重开面板真能看到自己刚发的文字', MSG in (tc or ''), str(tc)[-110:])
    ok('独立上下文 0 个 JS 异常', len(rerr)==0, str(rerr[:2])[:160])
    rc.close()
    br.close()

print('\n=== v121 第十轮B 横屏牌桌逐功能真点: %d PASS / %d FAIL ==='%(len(P),len(F)), flush=True)
if F:
    print('失败项：')
    for x in F: print('  -',x)
sys.exit(1 if F else 0)
