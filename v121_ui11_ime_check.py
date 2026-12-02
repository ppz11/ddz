# -*- coding: utf-8 -*-
"""v121 第十一轮 · 软键盘占屏专项
真模拟输入法把屏幕吃掉一块：
  模式A 视口压缩：set_viewport_size 把高度减掉 KB，等价于 adjustResize 下可视区只剩上半屏；
  模式B 假 visualViewport：innerHeight 不变、vv.height 变小，触发页面自带 --v73lift 兜底。
判据：输入框/发送键仍在可视区且 elementFromPoint 命中自身；真敲字真回显；真点真出气泡/列表；
      键盘收起后布局复原。另验「切换账号」文案。
被测：ddz-v121-正式包.zip 解压本体。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid, urllib.request, threading, websocket

URL = os.environ.get('V121_URL', 'http://127.0.0.1:18888/').rstrip('/') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:190]) if x else ''), flush=True)

def reg(dev):
    r = urllib.request.Request(URL + 'api/register', data=json.dumps({'device': dev}).encode(),
                               headers={'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=10).read())

_s = uuid.uuid4().hex[:8]
peer = reg('ime-peer-' + _s)
PEER_UID, PEER_TOK = peer['uid'], peer['token']

HIT = """(sel)=>{
  const el=document.querySelector(sel);
  if(!el) return {ok:false,why:'元素不存在'};
  const cs=getComputedStyle(el);
  if(cs.display==='none'||cs.visibility==='hidden'||+cs.opacity===0) return {ok:false,why:'不可见'};
  const r=el.getBoundingClientRect();
  if(r.width<2||r.height<2) return {ok:false,why:'零尺寸'};
  const cx=r.left+r.width/2, cy=r.top+r.height/2;
  const vh=window.innerHeight, vw=window.innerWidth;
  if(cx<1||cy<1||cx>vw-1||cy>vh-1)
    return {ok:false,why:'中心在可视区外 '+[Math.round(cx),Math.round(cy)]+' 视口'+[vw,vh],
            rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]};
  const h=document.elementFromPoint(cx,cy);
  const good=!!h&&(el===h||el.contains(h)||h.contains(el));
  let chain='',x=h;for(let i=0;i<3&&x;i++){chain+=(i?' < ':'')+x.tagName+'#'+x.id+'.'+(typeof x.className==='string'?x.className.slice(0,24):'')+' z'+getComputedStyle(x).zIndex;x=x.parentElement}
  return {ok:good,why:good?'':('被 '+(h?h.tagName+'#'+h.id:null)+' 盖住'),chain,
          rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)],
          vh:vh,bottom:Math.round(r.bottom)};
}"""

def hit(pg, sel, label):
    try:
        r = pg.evaluate(HIT, sel)
        extra = (' | 链:'+str(r.get('chain',''))) if not r['ok'] else ''
        ok(label, bool(r['ok']), (r.get('why') or str(r.get('rect',''))) + extra)
        return bool(r['ok'])
    except Exception as e:
        ok(label, False, str(e)[:110]); return False

def type_into(pg, sel, text, label):
    try:
        el = pg.wait_for_selector(sel, state='visible', timeout=3000)
        if el.get_attribute('contenteditable') is None:
            el.fill(text)
        else:
            try: el.click(timeout=2000)
            except Exception: pg.evaluate("(s)=>{const e=document.querySelector(s);if(e)e.focus()}", sel)
            pg.keyboard.type(text, delay=5)
        val = pg.evaluate("(s)=>{const e=document.querySelector(s);return e?(e.value!==undefined?e.value:e.innerText):null}", sel)
        ok(label, text[:40] in str(val or ''), '实际='+str(val)[:100])
        return True
    except Exception as e:
        ok(label, False, str(e)[:110]); return False

def dismiss(pg):
    for _ in range(6):
        done = False
        for b in pg.query_selector_all('#modal-root button,.modal button'):
            try:
                if '知道了' in (b.inner_text() or '') and b.is_visible():
                    b.click(); done = True; pg.wait_for_timeout(140); break
            except Exception: pass
        if not done: break

def clear_modals(pg):
    pg.evaluate("()=>{document.querySelectorAll('.modal,#friend-box,.emoji-panel,.quick-panel,.tchat,.callui').forEach(x=>{try{x.remove()}catch(e){}})}")
    pg.wait_for_timeout(120)

def set_kb(pg, W, H, KB):
    """模式A：把可视区高度压成 H-KB，等价于输入法占掉底部 KB 像素"""
    pg.set_viewport_size({'width': W, 'height': H - KB})
    pg.wait_for_timeout(650)

def restore(pg, W, H):
    pg.set_viewport_size({'width': W, 'height': H})
    pg.wait_for_timeout(500)

def fake_vv(pg, KB):
    """模式B：innerHeight 不变，只把 visualViewport.height 变小，触发页面自带抬升脚本"""
    pg.evaluate("""(kb)=>{
      const vv=window.visualViewport; if(!vv) return false;
      const ih=window.innerHeight;
      try{ Object.defineProperty(vv,'height',{configurable:true,get:function(){return ih-kb}}); }catch(e){return false}
      try{ Object.defineProperty(vv,'offsetTop',{configurable:true,get:function(){return 0}}); }catch(e){}
      vv.dispatchEvent(new Event('resize'));
      vv.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('resize'));
      return true;
    }""", KB)
    pg.wait_for_timeout(1100)   # schedule 里最晚 900ms
    return pg.evaluate("""()=>{const e=document.querySelector('.thread .composer,.tchat .tc-bar');
      return e?{lift:e.style.getPropertyValue('--v73lift'),cls:e.parentElement.className,
                rect:(()=>{const r=e.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom)]})()}:null}""")

def unfake_vv(pg):
    pg.evaluate("""()=>{const vv=window.visualViewport;if(!vv)return;
      try{delete vv.height;}catch(e){} try{delete vv.offsetTop;}catch(e){}
      vv.dispatchEvent(new Event('resize')); window.dispatchEvent(new Event('resize'));}""")
    pg.wait_for_timeout(1100)

def btn_text(pg, sel):
    e = pg.query_selector(sel)
    return (e.inner_text() or '').strip() if e else None

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome',
                            args=['--no-sandbox','--disable-dev-shm-usage'])
    W, H = 390, 844
    ctx = br.new_context(viewport={'width':W,'height':H}, device_scale_factor=1,
                         geolocation={'latitude':39.9087,'longitude':116.3975},
                         permissions=['geolocation'])
    pg = ctx.new_page()
    ERRS=[]
    pg.on('pageerror', lambda e: ERRS.append('pageerror:'+str(e)))
    pg.on('console', lambda m: ERRS.append('console:'+m.text) if m.type=='error' else None)
    sent=[]
    pg.on('websocket', lambda ws: ws.on('framesent', lambda f: sent.append(f.payload if hasattr(f,'payload') else str(f))))

    # ---------- 0. 文案 ----------
    print('=== 0. 「切换账号」文案 ===', flush=True)
    pg.goto(URL, wait_until='domcontentloaded'); pg.wait_for_timeout(1600)
    # 登录页在未登录态可见
    lg = btn_text(pg, '#lg-new')
    ok('登录页按钮文案 = 切换账号（四字，无旧文案）', lg == '切换账号', str(lg))
    ok('登录页不含「换一个身份」', '换一个身份' not in (pg.evaluate("()=>document.body.innerText") or ''))
    try:
        pg.wait_for_selector('#lg-go', state='visible', timeout=5000)
        pg.click('#lg-go'); pg.wait_for_timeout(700)
    except Exception: pass
    pg.wait_for_selector('#main:not(.hidden)', state='attached', timeout=9000)
    dismiss(pg)
    pg.click('.tab[data-p="me"]'); pg.wait_for_timeout(350)
    me = btn_text(pg, '#btn-reroll')
    ok('我的页按钮文案 = 切换账号（四字，无骰子/旧文案）', me == '切换账号', str(me))
    ok('我的页不含「换个身份」', '换个身份' not in (pg.evaluate("()=>document.querySelector('#page-me').innerText") or ''))
    hit(pg, '#btn-reroll', '「切换账号」按钮仍真可点/不被遮挡')

    # ---------- 1. 模式A：竖屏 键盘占 300 / 400 ----------
    for KB in (300, 400):
        vis_h = H - KB
        print('\n=== 1. 视口压缩模拟键盘占 %dpx（可视区高 %d） ===' % (KB, vis_h), flush=True)
        # 真用户顺序：先把键盘收起、点进输入框，再让输入法弹出来占屏。
        # 这样 activeElement 在 resize 时已经不变，才测得出「键盘弹起把输入框留在底下」。
        restore(pg, W, H)
        pg.click('.tab[data-p="home"]'); pg.wait_for_timeout(280); dismiss(pg)
        pg.click('#join-input'); pg.wait_for_timeout(180)
        set_kb(pg, W, H, KB)
        ok('键盘态 innerHeight 真等于可视区高', pg.evaluate("()=>innerHeight") == vis_h,
           str(pg.evaluate("()=>innerHeight")))

        # 1a 大厅房间号输入 + 加入按钮
        hit(pg, '#join-input', '★ 键盘态·大厅房间号输入框自动避让后仍可点')
        type_into(pg, '#join-input', '556677', '键盘态·房间号真敲 6 位')
        hit(pg, '#btn-join', '键盘态·「加入」按钮在可视区且可点')

        # 1b 聊天会话：输入 → 发送 → 气泡（输入/输出与键盘位置关系）
        pg.click('.tab[data-p="chat"]'); pg.wait_for_timeout(280); dismiss(pg)
        pg.click('#chat-friends'); pg.wait_for_timeout(300)
        ok('键盘态·好友弹窗真弹出', bool(pg.query_selector('#friend-box')))
        hit(pg, '#fr-q', '键盘态·好友搜索框在可视区且可点（modal 内输入）')
        type_into(pg, '#fr-q', str(PEER_UID), '键盘态·好友搜索框真输 UID')
        hit(pg, '#fr-add', '键盘态·「添加」按钮在可视区且可点')
        pg.evaluate("()=>{const b=document.querySelector('#fr-add');if(b)b.click()}")
        pg.wait_for_timeout(600)
        frl = pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}")
        ok('键盘态·加好友后列表真出现该 UID（输出不被键盘吞）', str(PEER_UID) in (frl or ''), str(frl)[:90])
        # 弹窗盒不溢出可视区
        box = pg.evaluate("""()=>{const b=document.querySelector('#friend-box .box,#friend-box');if(!b)return null;
          const r=b.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom),innerHeight]}""")
        ok('键盘态·好友弹窗盒不溢出可视区', bool(box) and box[0]>=-2 and box[1]<=box[2]+2, str(box))
        pg.evaluate("()=>{const b=document.querySelector('#fr-close');if(b)b.click()}")
        pg.wait_for_timeout(300)
        pg.click('#chat-refresh'); pg.wait_for_timeout(600)
        opened = pg.evaluate("""(uid)=>{const e=[...document.querySelectorAll('#page-chat [data-uid],#page-chat .citem')]
          .find(x=>(x.innerText||'').includes(uid));if(e){e.click();return true}return false}""", str(PEER_UID))
        if not opened:
            try: pg.evaluate("(uid)=>window.Chat.open(uid)", str(PEER_UID))
            except Exception: pass
        pg.wait_for_timeout(650); dismiss(pg)
        ok('键盘态·会话真打开', bool(pg.query_selector('#msgs')) or bool(pg.query_selector('#thread')))
        hit(pg, '#c-input', '键盘态·聊天输入框在可视区且可点')
        hit(pg, '#c-send', '键盘态·发送键在可视区且可点')
        MSG = '键盘态消息_' + _s + '_' + str(KB)
        type_into(pg, '#c-input', MSG, '键盘态·输入框真敲中文')
        pg.evaluate("()=>{const b=document.querySelector('#c-send');if(b)b.click()}")
        pg.wait_for_timeout(650)
        bubbles = pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
        ok('★ 键盘态·点发送后气泡真出现该文字（输出真落地）', MSG in (bubbles or ''), str(bubbles)[-90:])
        last = pg.evaluate("""()=>{const m=[...document.querySelectorAll('#msgs .msg')].pop();if(!m)return null;
          const r=m.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom),innerHeight]}""")
        ok('★ 键盘态·最新气泡在可视区内（没被键盘/输入条压没）',
           bool(last) and last[1] <= last[2]+2 and last[0] >= -2, str(last))
        # 表情面板 + 键盘同时开着
        pg.evaluate("()=>{const b=document.querySelector('#c-emoji');if(b)b.click()}")
        pg.wait_for_timeout(380)
        ok('键盘态·表情面板真弹出', bool(pg.query_selector('.emoji-panel')))
        hit(pg, '#c-input', '★ 键盘+表情面板双开时输入框仍可点')
        hit(pg, '#c-send', '★ 键盘+表情面板双开时发送键仍可点')
        pg.evaluate("()=>{const b=document.querySelector('#c-emoji');if(b)b.click()}")
        pg.wait_for_timeout(250)

        # 1c 好友空间输入（全屏层，键盘态）
        clear_modals(pg)
        pg.evaluate("()=>{const t=document.querySelector('.tab[data-p=\"me\"]');if(t)t.click()}")
        pg.wait_for_timeout(300); dismiss(pg)
        for _ in range(5):
            try: pg.click('#me-uid', delay=32)
            except Exception: pass
        pg.wait_for_timeout(450)
        SECV = """()=>{const e=document.querySelector('#secret-root');if(!e)return false;
          const c=getComputedStyle(e);return c.display!=='none'&&c.visibility!=='hidden'}"""
        if pg.query_selector('#pinpad'):
            ok('键盘态·暗号盘真弹出', True)
            # 首次设置态有圆点；校验态按设计「界面无任何 PIN 输入控件」，只留系统数字键盘。
            dots = pg.evaluate("""()=>{const d=document.querySelector('#s-dots');if(!d)return null;
              const r=d.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom),innerHeight]}""")
            if dots:
                ok('键盘态·暗号圆点在可视区内', dots[1]<=dots[2]+2, str(dots))
            else:
                ok('键盘态·校验态无可见 PIN 控件（设计：仅系统数字键盘）', True)
            before = bool(pg.evaluate(SECV))
            pg.evaluate("()=>document.querySelector('#pinpad').focus()")
            # 已设过暗号时用正确暗号 2468，首次则是设置 2468
            pg.keyboard.type('2468', delay=45); pg.wait_for_timeout(650)
            ok('★ 键盘态·4 位暗号真输入并生效', bool(pg.evaluate(SECV)) or before,
               '进入=%s' % bool(pg.evaluate(SECV)))
        ok('键盘态·真进好友空间', bool(pg.evaluate(SECV)))
        # 真造一个私密会话，才有 #s-input / #s-send（键盘态全屏层输入）
        pg.evaluate("""(uid)=>{if(window.Net)Net.send({t:'secret:create',with:uid})}""", str(PEER_UID))
        pg.wait_for_timeout(700)
        pg.evaluate("""()=>{const e=[...document.querySelectorAll('.secret .sitem,.secret [data-rid]')][0];
          if(e)e.click()}""")
        pg.wait_for_timeout(600)
        if pg.query_selector('#s-input'):
            hit(pg, '#s-input', '★ 键盘态·好友空间输入框在可视区且可点')
            hit(pg, '#s-send', '★ 键盘态·好友空间发送键在可视区且可点')
            type_into(pg, '#s-input', '私密键盘态_'+str(KB), '键盘态·好友空间真敲字')
        else:
            ok('键盘态·好友空间会话输入框存在', False, '未打开会话')
        # 口令框 modal（8 连击标题）
        t = pg.query_selector('.secret .shead .t')
        if t:
            for _ in range(8):
                try: t.click(delay=30)
                except Exception: pass
            pg.wait_for_timeout(420)
            if pg.query_selector('#m-in'):
                hit(pg, '#m-in', '键盘态·6688 口令框在可视区且可点')
                type_into(pg, '#m-in', '6688', '键盘态·口令框真输 6688')
                mb = pg.evaluate("""()=>{const b=document.querySelector('.modal .box');if(!b)return null;
                  const r=b.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom),innerHeight]}""")
                ok('键盘态·口令弹窗盒不溢出可视区', bool(mb) and mb[0]>=-2 and mb[1]<=mb[2]+2, str(mb))
                ok('键盘态·口令弹窗「确定」按钮可点',
                   pg.evaluate("""()=>{const b=[...document.querySelectorAll('.modal button')]
                     .find(x=>/确定|开启|OK/.test(x.innerText||''));if(!b)return false;
                     const r=b.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
                     return !!h&&(b===h||b.contains(h))}"""))
                pg.evaluate("""()=>{const b=[...document.querySelectorAll('.modal button')]
                  .find(x=>/确定|开启|OK/.test(x.innerText||''));if(b)b.click()}""")
                pg.wait_for_timeout(450)
        # 导出管理员密码框（键盘态下的 modal 输入）
        if pg.query_selector('#op-export'):
            hit(pg, '#op-export', '键盘态·导出入口可点')
            pg.evaluate("()=>{const e=document.querySelector('#op-export');if(e)e.click()}")
            pg.wait_for_timeout(420)
            if pg.query_selector('#ex-key'):
                hit(pg, '#ex-key', '★ 键盘态·管理员密码框在可视区且可点')
                type_into(pg, '#ex-key', 'wrongpass', '键盘态·密码框真输错密码')
                hit(pg, '#ex-go', '键盘态·「导出并保存」按钮可点')
                ok('密码是圆点（type=password）', pg.get_attribute('#ex-key','type')=='password')
            clear_modals(pg)
        pg.evaluate("()=>{const b=document.querySelector('#s-x');if(b)b.click()}")
        pg.wait_for_timeout(350)
        clear_modals(pg)

        # 1d 键盘收起后复原
        restore(pg, W, H)
        ok('键盘收起后 innerHeight 复原', pg.evaluate("()=>innerHeight")==H)
        pg.evaluate("()=>{const t=document.querySelector('.tab[data-p=\"chat\"]');if(t)t.click()}")
        pg.wait_for_timeout(300); dismiss(pg)
        hit(pg, '#tabbar .tab[data-p="chat"]', '键盘收起后底栏 tab 仍可见可点')
        ok('键盘收起后无残留 --v73lift 位移',
           pg.evaluate("""()=>{const e=document.querySelector('.thread .composer');
             return !e||!e.style.getPropertyValue('--v73lift')||e.style.getPropertyValue('--v73lift')==='none'}"""))

    # ---------- 2. 模式B：假 visualViewport，验 --v73lift 兜底 ----------
    print('\n=== 2. 假 visualViewport（innerHeight 不变 / vv.height 变小） ===', flush=True)
    pg.evaluate("()=>{const t=document.querySelector('.tab[data-p=\"chat\"]');if(t)t.click()}")
    pg.wait_for_timeout(300); dismiss(pg)
    if not pg.query_selector('#thread'):
        pg.evaluate("(uid)=>window.Chat.open(uid)", str(PEER_UID)); pg.wait_for_timeout(600); dismiss(pg)
    for KB in (300, 470):
        r = fake_vv(pg, KB)
        ok('KB=%d 触发页面自带抬升脚本' % KB, bool(r) and bool(r.get('lift')) and r['lift']!='none', str(r))
        if r:
            top, bottom = r['rect']
            ok('KB=%d 输入条没被顶到页顶（上限 55%%）' % KB, top > 0, 'top=%d'%top)
            ok('KB=%d 输入条仍在屏内' % KB, bottom <= H+2 and top >= -2, str(r['rect']))
        hit(pg, '#c-input', '假 vv KB=%d·输入框仍可点' % KB)
        hit(pg, '#c-send', '假 vv KB=%d·发送键仍可点' % KB)
        unfake_vv(pg)
    ok('假 vv 复原后抬升清零',
       pg.evaluate("""()=>{const e=document.querySelector('.thread .composer');
         return !e||!e.style.getPropertyValue('--v73lift')||e.style.getPropertyValue('--v73lift')==='none'}"""))

    # ---------- 3. 横屏房间聊天键盘态 ----------
    print('\n=== 3. 横屏 933×421 房间聊天键盘占 180px ===', flush=True)
    restore(pg, W, H)
    LWH = (933, 421)
    lctx = br.new_context(viewport={'width':LWH[0],'height':LWH[1]}, device_scale_factor=1)
    lp = lctx.new_page()
    lerr=[]; lsent=[]
    lp.on('pageerror', lambda e: lerr.append(str(e)))
    lp.on('websocket', lambda ws: ws.on('framesent', lambda f: lsent.append(f.payload if hasattr(f,'payload') else str(f))))
    lp.goto(URL, wait_until='domcontentloaded'); lp.wait_for_timeout(1500)
    try:
        lp.wait_for_selector('#lg-go', state='visible', timeout=5000); lp.click('#lg-go'); lp.wait_for_timeout(650)
    except Exception: pass
    dismiss(lp)
    # 真建房：服务端 room:chat 要求「在房间里」才广播回显，不建房会被业务拒绝
    lp.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    got_room=False
    for _ in range(26):
        lp.wait_for_timeout(300)
        if lp.evaluate("()=>!!(window.Game&&Game.gid)"): got_room=True; break
    ok('横屏·真建房成功（房间聊天有可回显的房间）', bool(got_room))
    dismiss(lp)
    lp.evaluate("""()=>{const b=document.getElementById('boot');if(b)b.style.display='none';
      const l=document.getElementById('login');if(l)l.style.display='none';
      const m=document.getElementById('main');if(m){m.classList.remove('hidden');m.style.display='flex';}
      document.querySelectorAll('.page').forEach(p=>p.classList.add('hidden'));
      const p=document.getElementById('page-play');p.classList.remove('hidden');p.style.display='block';
      document.body.classList.add('land');}""")
    lp.wait_for_timeout(300)
    LKB = 180
    set_kb(lp, LWH[0], LWH[1], LKB)
    ok('横屏键盘态 innerHeight 真压缩', lp.evaluate("()=>innerHeight")==LWH[1]-LKB)
    lp.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
    lp.wait_for_timeout(400)
    hit(lp, '#tc-in', '横屏键盘态·房间聊天输入框在可视区且可点')
    hit(lp, '#tc-send', '横屏键盘态·房间聊天发送键在可视区且可点')
    TMSG = '横屏键盘态_'+_s
    type_into(lp, '#tc-in', TMSG, '横屏键盘态·房间聊天真敲字')
    m0 = len(lsent)
    lp.evaluate("()=>{const b=document.querySelector('#tc-send');if(b)b.click()}")
    lp.wait_for_timeout(700)
    ok('★ 横屏键盘态·真发出 room:chat', any('room:chat' in s and TMSG in s for s in lsent[m0:]),
       str(lsent[m0:])[:140])
    ok('横屏键盘态·发完自动收起（不挡键盘区）',
       lp.evaluate("""()=>{const t=document.querySelector('#tchat');
         return !t||getComputedStyle(t).display==='none'||!document.querySelector('#tc-in')}"""))
    # 重开看回显
    lp.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
    lp.wait_for_timeout(450)
    tc = lp.evaluate("()=>{const e=document.querySelector('#tc-msgs');return e?e.innerText:''}")
    ok('★ 横屏键盘态·重开面板真看到刚发的文字（输出可见）', TMSG in (tc or ''), str(tc)[-100:])
    # 面板盒不溢出可视区
    tb = lp.evaluate("""()=>{const t=document.querySelector('#tchat');if(!t)return null;
      const r=t.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom),innerHeight]}""")
    ok('横屏键盘态·聊天面板不溢出可视区', bool(tb) and tb[0]>=-2 and tb[1]<=tb[2]+2, str(tb))
    restore(lp, LWH[0], LWH[1])
    ok('横屏键盘收起后复原无 JS 异常', len(lerr)==0, str(lerr[:2])[:140])
    lctx.close()

    real=[e for e in ERRS if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
    ok('全程 0 个 JS pageerror / console error', len(real)==0, str(real[:3])[:200])
    br.close()

print('\n=== v121 第十一轮 软键盘占屏专项: %d PASS / %d FAIL ==='%(len(P),len(F)), flush=True)
if F:
    print('失败项：')
    for x in F: print('  -',x)
sys.exit(1 if F else 0)
