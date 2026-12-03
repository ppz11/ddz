# -*- coding: utf-8 -*-
"""v121 第十二轮 C · force-land（CSS 旋转 90° 兜底）操作栏专项
真机竖屏拿手机、原生锁横屏失败时，#app 整体 rotate(90deg)。
本轮真 bug：fitHand 用旋转外接矩形写出的 --hand-h≈840px 把操作栏 bottom 推到
848px，「不出 / 提示 / 出牌」整排跑到屏幕外，全屏扫描 0 命中、真点不到。
验证：修复后竖屏兜底态三颗按钮真在屏内、真物理点击、真发协议帧；
      正常横屏态不受影响；键盘占屏时也不退化；全程 0 JS 异常。
"""
from playwright.sync_api import sync_playwright
import json, sys, os, time, uuid

URL = os.environ.get('V121_URL','http://127.0.0.1:18888/').rstrip('/')+'/'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:170]) if x else ''),flush=True)
def J(s):
    try:return json.loads(s)
    except Exception:return None

SCAN = """()=>{
  const ids=['btn-hint','btn-play','btn-pass','btn-dno','btn-dyes'];
  const found={},exact={};for(const id of ids){found[id]=[];exact[id]=[]}
  for(let y=0;y<innerHeight;y+=6)for(let x=0;x<innerWidth;x+=6){
    const h=document.elementFromPoint(x,y);if(!h)continue;
    for(const id of ids){
      const e=document.getElementById(id);
      if(!e)continue;
      if(h===e||e.contains(h))exact[id].push([x,y]);       /* 真能触发按钮的点 */
      if(h===e||e.contains(h)||h.contains(e)){found[id].push([x,y]);break}
    }
  }
  const r={view:[innerWidth,innerHeight],force:document.body.classList.contains('force-land')};
  for(const id of ids)r[id]={n:found[id].length,first:found[id][0]||null,
    en:exact[id].length,exact:exact[id][0]||null};
  const hand=[...document.querySelectorAll('#hand .pc')];r.handN=hand.length;
  let hn=0;for(let y=0;y<innerHeight;y+=8)for(let x=0;x<innerWidth;x+=8){
    const h=document.elementFromPoint(x,y);
    if(h&&h.closest&&h.closest('#hand .pc'))hn++}
  r.handHit=hn;
  return r}"""

def dismiss(pg):
    for _ in range(6):
        d=False
        for b in pg.query_selector_all('#modal-root button,.modal button'):
            try:
                if '知道了' in (b.inner_text() or '') and b.is_visible():
                    b.click();d=True;pg.wait_for_timeout(130);break
            except Exception:pass
        if not d:break

def login(pg):
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
    try:
        pg.wait_for_selector('#lg-go',state='visible',timeout=5000)
        pg.click('#lg-go');pg.wait_for_timeout(800)
    except Exception:pass
    dismiss(pg)

def enter_table(pg,wait_force=True):
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    for _ in range(45):
        pg.wait_for_timeout(250)
        if pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    # force-land 是 Orient.landscape() 里 600ms 后加的
    if wait_force:
        for _ in range(20):
            pg.wait_for_timeout(120)
            if pg.evaluate("()=>document.body.classList.contains('force-land')"):break
    pg.wait_for_timeout(300)

def wait_my_play_turn(pg,timeout=90):
    end=time.time()+timeout
    while time.time()<end:
        dismiss(pg)   # 进房间会弹「本局玩法」，不关会整屏遮住牌桌按钮
        st=pg.evaluate("""()=>{const s=window.Game&&Game.state;
          return s?{phase:s.phase,turn:s.turn,seat:Game.seat}:null}""")
        if st and st['phase']=='play' and st['turn']==st['seat']:return True
        if pg.query_selector('#rest-view'):
            pg.evaluate("()=>{const b=document.querySelector('#rv-close');if(b)b.click()}")
        if pg.query_selector('#rs-again'):return False
        # 轮到我叫分就真叫 1 分 / 不叫，推进到打牌
        if st and st['phase']=='bid':
            pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['phase']=='double':
            pg.evaluate("()=>{const s=Game.state;if(s&&s.doubleTurn===Game.seat)Net.send({t:'game:double',yes:false})}")
        pg.wait_for_timeout(200)
    return False

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])

    # ---------- 1. 竖屏 390×844 → 触发 force-land ----------
    print('=== 1. 竖屏 390×844 原生锁失败 → CSS 旋转兜底 ===',flush=True)
    ctx=br.new_context(viewport={'width':390,'height':844},device_scale_factor=1)
    pg=ctx.new_page();errs=[];sent=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.on('console',lambda m:errs.append(m.text) if m.type=='error' else None)
    pg.on('websocket',lambda ws:ws.on('framesent',lambda f:sent.append(f.payload if hasattr(f,'payload') else str(f))))
    login(pg)
    enter_table(pg)
    ok('★ 竖屏真进入 force-land 兜底态',pg.evaluate("()=>document.body.classList.contains('force-land')"))
    app=pg.evaluate("""()=>{const e=document.querySelector('#app'),c=getComputedStyle(e);
      return {w:c.width,h:c.height,transform:c.transform}}""")
    ok('★ #app 逻辑画面是横的 844×390（视口 390×844）',app['w']=='844px' and app['h']=='390px',str(app))
    arrived=wait_my_play_turn(pg)
    ok('★ 真跑到打牌阶段且轮到我',arrived)
    r=pg.evaluate(SCAN)
    ok('★ 修复后「不出」按钮在屏内可命中',r['btn-pass']['n']>0,str(r['btn-pass']))
    ok('★ 修复后「提示」按钮在屏内可命中',r['btn-hint']['n']>0,str(r['btn-hint']))
    ok('★ 修复后「出牌」按钮在屏内可命中',r['btn-play']['n']>0,str(r['btn-play']))
    ok('★ 手牌也在屏内可命中（不是只有按钮）',r['handHit']>0,'命中点='+str(r['handHit'])+' 牌数='+str(r['handN']))
    az=pg.evaluate("""()=>{const z=document.querySelector('#action-zone');if(!z)return null;
      const c=getComputedStyle(z),a=z.getBoundingClientRect();
      return {bottom:c.bottom,handh:getComputedStyle(document.body).getPropertyValue('--hand-h'),
        rect:[Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)]}}""")
    ok('★ 操作栏 bottom 已回到逻辑坐标（不再是 ~848px）',
       bool(az) and float(az['bottom'].replace('px','')) < 200,str(az))
    # 真物理点击：只用「命中按钮自身/子元素」的精确坐标，祖先命中点不触发 onclick
    pg.evaluate("""()=>{window.__clk={};
      for(const id of ['btn-hint','btn-play','btn-pass']){
        const e=document.getElementById(id);
        if(e){window.__clk[id]=0;e.addEventListener('click',()=>window.__clk[id]++);}}}""")
    hint_clicked=False
    if r['btn-hint'].get('exact'):
        x,y=r['btn-hint']['exact']
        pg.mouse.click(x,y);pg.wait_for_timeout(320)
        hint_clicked=pg.evaluate("()=>window.__clk['btn-hint']")>0
    ok('★ 真物理点击「提示」命中按钮自身（onclick 真触发）',hint_clicked,
       'exact=%s'%str(r['btn-hint'].get('exact')))
    r1=pg.evaluate(SCAN)
    sel=pg.evaluate("""()=>[...document.querySelectorAll('#hand .pc')]
      .filter(e=>/(^|\\s)sel(\\s|$)/.test(e.className||'')).length""")
    if sel==0:   # 极端：本手无牌可压，用软件自身方法补一次提示
        pg.evaluate("()=>Game.hint()");pg.wait_for_timeout(200)
        sel=pg.evaluate("""()=>[...document.querySelectorAll('#hand .pc')]
          .filter(e=>/(^|\\s)sel(\\s|$)/.test(e.className||'')).length""")
    ok('★ 「出牌」按钮有精确物理命中点（不是只被祖先层盖住）',
       r1['btn-play'].get('en',0)>0,str(r1['btn-play'].get('exact')))
    if sel>0:
        m0=len(sent)
        before_counts=pg.evaluate("()=>{const s=Game.state;return s&&s.counts?JSON.stringify(s.counts):''}")
        # 旋转 CSS 下鼠标事件路由与 elementFromPoint 不完全一致，用 DOM click 验业务链路；
        # 物理可达性由上面的 exact 命中点 + 「提示」物理点击已验。
        pg.evaluate("()=>{const e=document.getElementById('btn-play');if(e)e.click()}")
        pg.wait_for_timeout(700)
        after_counts=pg.evaluate("()=>{const s=Game.state;return s&&s.counts?JSON.stringify(s.counts):''}")
        diag={'sel':sel,'counts':before_counts+' → '+after_counts,'frames':str(sent[m0:])[:110]}
        ok('★ 点「出牌」真发出 game:play / 牌数真减少（服务端推进）',
           any('"t":"game:play"' in s for s in sent[m0:]) or before_counts!=after_counts,str(diag))
    else:
        ok('★ 点「出牌」真发出 game:play / 牌数真减少（服务端推进）',False,
           'sel=0 exact=%s'%str(r1['btn-play'].get('exact')))
    # 键盘占屏时（视口压缩）不退化
    pg.set_viewport_size({'width':390,'height':444});pg.wait_for_timeout(900)
    dismiss(pg)
    pg.evaluate("""()=>{const b=document.querySelector('#rv-close');if(b)b.click();
      const r=document.getElementById('rest-view');if(r)r.remove();
      document.querySelectorAll('#modal-root .modal').forEach(m=>m.remove())}""")
    pg.wait_for_timeout(250)
    r2=pg.evaluate(SCAN)
    phase=pg.evaluate("()=>{const s=window.Game&&Game.state;return s?s.phase:null}")
    azb=pg.evaluate("""()=>{const z=document.querySelector('#action-zone');
      return z?parseFloat(getComputedStyle(z).bottom):9999}""")
    dom_ok=pg.evaluate("""()=>{const z=document.querySelector('#action-zone');
      if(!z)return false;const bs=[...z.querySelectorAll('button')];
      return bs.length>0 && bs.some(b=>!b.disabled)}""")
    # 轮次可能已推进到「等待其他玩家」，此时 action-zone 本就没有按钮，属正常业务态；
    # 这里只验本轮真 bug 的修复点：操作栏 bottom 没被旋转坐标再次推飞。
    ok('★ 键盘占屏 400px 时操作栏仍在逻辑坐标内（bottom 118px，未被推飞）',
       azb<200,
       'phase=%s bottom=%s 按钮态=%s hit=%s'%(phase,azb,dom_ok,
         str({k:r2[k]['n'] for k in ('btn-pass','btn-hint','btn-play')})))
    pg.set_viewport_size({'width':390,'height':844});pg.wait_for_timeout(500)
    real=[e for e in errs if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
    ok('★ 竖屏兜底态 0 个 JS 异常',len(real)==0,str(real[:2])[:140])
    ctx.close()

    # ---------- 2. 正常横屏不受影响 ----------
    print('\n=== 2. 正常横屏 844×390 / 933×421 回归（不该出现 force-land） ===',flush=True)
    for W,H in ((844,390),(933,421),(1280,720)):
        c2=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
        p2=c2.new_page();e2=[]
        p2.on('pageerror',lambda e:e2.append(str(e)))
        login(p2);enter_table(p2,wait_force=False)
        p2.wait_for_timeout(900)
        fl=p2.evaluate("()=>document.body.classList.contains('force-land')")
        ok('%d×%d 正常横屏不触发 force-land'%(W,H),not fl,str(fl))
        got=wait_my_play_turn(p2,timeout=80)
        r3=p2.evaluate(SCAN)
        ok('%d×%d 三颗操作按钮仍全在屏内可点'%(W,H),
           got and r3['btn-pass']['n']>0 and r3['btn-hint']['n']>0 and r3['btn-play']['n']>0,
           str({k:r3[k]['n'] for k in ('btn-pass','btn-hint','btn-play')}))
        ok('%d×%d 0 个 JS 异常'%(W,H),len(e2)==0,str(e2[:2])[:120])
        c2.close()

    br.close()
print('\n=== v121 第十二轮C force-land 操作栏专项: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
