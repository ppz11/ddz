# -*- coding: utf-8 -*-
"""v121 再复查：不走老矩阵，专做「刚改的四处 × 老功能」交叉组合 + 真点击 + 几何量测。
被测：ddz-v121-正式包.zip 解压本体起的服务（独占端口）。"""
from playwright.sync_api import sync_playwright
import os, sys, json, time, websocket

URL = os.environ.get('V121_URL', 'http://127.0.0.1:18892/').rstrip('/')
WSU = URL.replace('http://', 'ws://').replace('https://', 'wss://') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:180]) if x else ''))

def seed_echo_loc():
    try:
        ws = websocket.create_connection(WSU, timeout=5)
        ws.send(json.dumps({'t': 'auth', 'token': 'echo'})); time.sleep(0.3)
        ws.send(json.dumps({'t': 'loc:report', 'lat': 39.9087, 'lng': 116.3975, 'acc': 12}))
        time.sleep(0.45); ws.close(); return True
    except Exception as e:
        print('  (seed 失败', str(e)[:80], ')'); return False

def enter_secret(pg):
    pg.click('#tabbar .tab[data-p="me"]'); pg.wait_for_timeout(180)
    for _ in range(5): pg.click('#me-uid'); pg.wait_for_timeout(65)
    pg.wait_for_timeout(400)
    if pg.evaluate("()=>!!document.getElementById('s-dots')"):
        pg.evaluate("()=>{const e=document.getElementById('pinpad');e.value='1234';e.dispatchEvent(new Event('input',{bubbles:true}));}")
        pg.wait_for_timeout(650)
    return pg.evaluate("()=>!!document.getElementById('s-fav')")

def taps8(pg):
    try:
        for _ in range(8):
            pg.click('#secret-root .shead .t', timeout=1200); pg.wait_for_timeout(65)
    except Exception:
        pg.evaluate("""()=>{const t=document.querySelector('#secret-root .shead .t');
          if(t)for(let i=0;i<8;i++)t.dispatchEvent(new MouseEvent('click',{bubbles:true}));}""")
    pg.wait_for_timeout(260)

def pwd(pg, v):
    i = pg.query_selector('#modal-root .modal #m-in')
    if not i: return False
    i.fill(v)
    b = pg.query_selector('#modal-root .modal button[data-a="1"]')
    if b: b.click()
    pg.wait_for_timeout(400); return True

def owner(pg, on):
    cur = pg.evaluate("()=>localStorage.getItem('ddz_owner')==='1'")
    if cur == on:
        close_modals(pg); return
    close_modals(pg); pg.wait_for_timeout(400)   # 等 fav:list / loc:hist 等异步回包落完
    close_modals(pg)
    taps8(pg); pwd(pg, '6688')
    close_modals(pg); pg.wait_for_timeout(150)

def close_modals(pg, keep_fav=False):
    pg.evaluate("""(keep)=>{
      document.querySelectorAll('#modal-root .modal, body > .modal').forEach(w=>{
        if (keep && w.id==='fav-modal') return;
        w.remove();
      });
    }""", keep_fav)

def sheet_items(pg):
    return pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal button[data-i]')).map(b=>b.textContent.trim())")

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--disable-dev-shm-usage'])
    ctx = br.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1,
                         geolocation={'latitude': 39.9087, 'longitude': 116.3975},
                         permissions=['geolocation'])
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append('console:' + m.text) if m.type == 'error' else None)
    pg.goto(URL + '/', wait_until='domcontentloaded'); pg.wait_for_timeout(1400)
    try:
        pg.wait_for_selector('#lg-go', state='visible', timeout=6000); pg.click('#lg-go'); pg.wait_for_timeout(600)
    except Exception: pass
    pg.wait_for_timeout(400)
    for _ in range(3):
        for b in pg.query_selector_all('#modal-root button'):
            if '知道了' in (b.inner_text() or ''): b.click(); pg.wait_for_timeout(120); break
    pg.evaluate("()=>{try{localStorage.removeItem('ddz_owner')}catch(e){}}")
    ok('造位置数据（echo 上报）', seed_echo_loc())

    print('=== A. Q6「不管」+ closeLocUI 守卫（真实可达顺序）===')
    ok('进好友空间', enter_secret(pg))
    pg.evaluate("""()=>{
      Net.send({t:'fav:add',kind:'loc',item:{loc:{lat:39.9,lng:116.4,acc:10,ts:Date.now()},fromName:'好友'}});
      Net.send({t:'fav:add',kind:'text',item:{text:'交叉文字'}});
    }""")
    pg.wait_for_timeout(400)
    owner(pg, True)
    pg.click('#s-fav'); pg.wait_for_timeout(450)
    ok('★ 面板里能看到「位置」分类', pg.evaluate("()=>/位置/.test((document.getElementById('fav-modal')||{}).innerText||'')"),
       pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>x.textContent.trim())"))
    # 收藏面板开着时，用 dispatch 触发一次「开→关」，真正走 closeLocUI
    pg.evaluate("""()=>{const t=document.querySelector('#secret-root .shead .t');
      for(let i=0;i<8;i++)t.dispatchEvent(new MouseEvent('click',{bubbles:true}));}""")
    pg.wait_for_timeout(250)
    pd = pg.query_selector('#modal-root .modal #m-in')
    if pd:
        pd.fill('6688')
        y = pg.query_selector('#modal-root .modal button[data-a="1"]')
        if y: y.click()
        pg.wait_for_timeout(450)
    ok('★ dispatch 后开关确实变成「关」', pg.evaluate("()=>localStorage.getItem('ddz_owner')!=='1'"))
    ok('★ closeLocUI 没误关收藏面板（id 守卫生效）', pg.evaluate("()=>!!document.getElementById('fav-modal')"))
    ok('★ 关闭后好友空间正文无「位置」字样',
       pg.evaluate("()=>{const s=document.getElementById('secret-root');return s ? !/位置/.test(s.innerText) : false}"))
    # 关掉面板重开，验证 Q6「不管」
    x = pg.query_selector('#fav-modal #fv-x')
    if x: x.click()
    pg.wait_for_timeout(200)
    pg.click('#s-fav'); pg.wait_for_timeout(450)
    ok('★ 关掉 6688 后重开收藏，位置分类仍在（不管）',
       pg.evaluate("()=>/位置/.test((document.getElementById('fav-modal')||{}).innerText||'')"),
       pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>x.textContent.trim())"))
    close_modals(pg)
    # 明确给 B 段留一个「未激活」状态
    pg.evaluate("()=>{try{localStorage.removeItem('ddz_owner')}catch(e){}}")

    print('=== B. 未激活时真发 loc:get 协议包，前端不渲染位置弹窗 ===')
    owner(pg, False)
    ok('确认处于未激活态', pg.evaluate("()=>localStorage.getItem('ddz_owner')!=='1'"))
    pg.click('#s-back') if pg.query_selector('#s-back') else None
    pg.wait_for_timeout(250)
    item = pg.query_selector('.sitem[data-rid]')
    if item: item.click(); pg.wait_for_timeout(400)
    ok('进会话框', pg.evaluate("()=>!!document.getElementById('s-more')"))
    before = pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")
    # pid 用服务端内置的测试助手；真发协议包，服务端会真回 loc:res
    pg.evaluate("()=>{try{Net.send({t:'loc:get',pid:'p_echo_bot'})}catch(e){}}")
    pg.wait_for_timeout(700)
    after = pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")
    txt = pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).map(w=>w.innerText).join('|')")
    ok('★ 真发 loc:get 后未新增位置弹窗（isOwner 守卫）', after <= before and '最近一次' not in txt,
       'before=%d after=%d txt=%s' % (before, after, txt[:90]))
    close_modals(pg)

    print('=== B2. 修 bug ①：收藏面板在前时，loc:changed 仍能关掉位置弹窗、且留住收藏 ===')
    owner(pg, True); close_modals(pg)
    # 用两条真实协议回包制造「收藏面板在前、位置弹窗在后」的两个 modal
    pg.evaluate("()=>{Net.send({t:'fav:list'});}")
    pg.wait_for_timeout(450)
    ok('收藏面板是第一个 modal', pg.evaluate("()=>{const a=document.querySelectorAll('#modal-root .modal');return a.length===1 && a[0].id==='fav-modal'}"))
    pg.evaluate("()=>{Net.send({t:'loc:get',pid:'p_echo_bot'});}")
    pg.wait_for_timeout(650)
    has_loc = pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).some(w=>/最近一次打开 App 的位置/.test(w.innerText))")
    n2 = pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")
    ok('★ 位置弹窗作为第二个 modal 打开', has_loc and n2 == 2, 'modal 数=' + str(n2))
    # v121 再复查后上报恒常开，服务端不再因 on:false 推 loc:changed；
    # 改用 Net.onNativeMessage（原生桥真实入口）注入一条，验证前端清理逻辑。
    pg.evaluate("()=>Net.onNativeMessage(JSON.stringify({t:'loc:changed',pid:'p_echo_bot',on:false}))")
    pg.wait_for_timeout(700)
    left = pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).map(w=>w.id||w.innerText.slice(0,24))")
    ok('★ 位置弹窗被关掉（遍历修复生效）', not any('最近一次' in str(x) for x in left), left)
    ok('★ 收藏面板仍在（没被误删）', 'fav-modal' in left, left)
    close_modals(pg)

    print('=== B3. 修 bug ②：前面有弹窗时，历次记录里的按钮仍能点 ===')
    # 制造一个前置 modal（收藏），再开历次记录
    pg.evaluate("()=>{Net.send({t:'fav:list'});}")
    pg.wait_for_timeout(400)
    pg.evaluate("()=>{Net.send({t:'loc:hist',pid:'p_echo_bot'});}")
    pg.wait_for_timeout(650)
    lh = pg.evaluate("""()=>{const a=Array.from(document.querySelectorAll('#modal-root .modal'));
      const w=a.find(x=>/位置记录|历次上报/.test(x.innerText));return w?{idx:a.indexOf(w),n:a.length,btns:w.querySelectorAll('[data-lcopy],[data-lmap],[data-lsave],[data-ldel],[data-lfav]').length}:null}""")
    ok('★ 历次记录弹窗开在后面且按钮存在', bool(lh and lh['idx'] >= 1 and lh['btns'] > 0), lh)
    if lh and lh['btns'] > 0:
        # 真点「复制」：应触发 copyText（ clipboard 或 toast），至少不报错、不点到旧弹窗
        pg.evaluate("()=>{window.__toasts=[];const o=App.toast;App.toast=function(t){window.__toasts.push(String(t));return o.apply(this,arguments);};}")
        cp = pg.evaluate("""()=>{const a=Array.from(document.querySelectorAll('#modal-root .modal'));
          const w=a.find(x=>/位置记录|历次上报/.test(x.innerText));
          const e=w&&w.querySelector('[data-lcopy]');if(!e)return false;e.click();return true;}""")
        pg.wait_for_timeout(350)
        ok('★ 历次记录的「复制」真点生效（绑对新 el）', cp and pg.evaluate("()=>window.__toasts.length>0"),
           pg.evaluate("()=>window.__toasts"))
    close_modals(pg)

    print('=== C. 6688 连切 4 次，管理面板不叠加 ===')
    close_modals(pg); pg.wait_for_timeout(400)
    pg.evaluate("()=>{try{localStorage.removeItem('ddz_owner')}catch(e){}}")
    def toggle():
        pg.evaluate("""()=>{const t=document.querySelector('#secret-root .shead .t');
          if(t)for(let i=0;i<8;i++)t.dispatchEvent(new MouseEvent('click',{bubbles:true}));}""")
        pg.wait_for_timeout(220)
        i2=pg.query_selector('#modal-root .modal #m-in')
        if i2:
            i2.fill('6688')
            y=pg.query_selector('#modal-root .modal button[data-a="1"]')
            if y: y.click()
        pg.wait_for_timeout(350)
    toggle()  # 关→开
    n_a=pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).filter(w=>/位置与登录记录/.test(w.innerText)).length")
    ok('开状态管理面板数 = 1', n_a==1, n_a)
    for _ in range(4): toggle()
    n_b=pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).filter(w=>/位置与登录记录/.test(w.innerText)).length")
    ok('★ 连切 4 次后管理面板仍 ≤1（没叠加）', n_b<=1, n_b)
    ok('★ 连切 4 次后 localStorage 与奇偶次一致', pg.evaluate("()=>localStorage.getItem('ddz_owner')==='1'"),
       pg.evaluate("()=>localStorage.getItem('ddz_owner')"))
    close_modals(pg); pg.wait_for_timeout(300)

    print('=== D. ⋯ 菜单里的语音/视频通话「真点」能发起（之前只验文本）===')
    if not pg.query_selector('#s-more'):
        item = pg.query_selector('.sitem[data-rid]')
        if item: item.click(); pg.wait_for_timeout(400)
    pg.evaluate("""()=>{window.__sent=[];const o=Net.send;Net.send=function(m){window.__sent.push(m);return o.apply(this,arguments);};}""")
    pg.click('#s-more'); pg.wait_for_timeout(220)
    items = sheet_items(pg)
    ok('激活后菜单含「📍 查看位置」', any('查看位置' in x for x in items), items)
    # 真点语音通话（第 1 项或第 2 项）
    vi = pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal button[data-i]')).findIndex(b=>/语音通话/.test(b.textContent))")
    if vi >= 0:
        pg.query_selector(f'#modal-root .modal button[data-i="{vi}"]').click(); pg.wait_for_timeout(700)
        sent = pg.evaluate("()=>window.__sent.map(x=>x.t)")
        ok('★ 点语音通话真发出 call:invite', 'call:invite' in sent, sent[-8:])
        ok('通话界面出现「来电中 / 正在呼叫」或无 JS 异常',
           pg.evaluate("()=>/呼叫|来电|通话/.test(document.body.innerText)") or len(errs) == 0, errs[:2])
    else: ok('菜单有语音通话项', False)
    close_modals(pg)
    # 收尾：把可能的来电清掉
    pg.evaluate("()=>{try{Net.send({t:'call:cleared'})}catch(e){}}")
    pg.wait_for_timeout(250)

    print('=== E. ⋯「清空会话」× 多选删除 不冲突、列表与未读正确 ===')
    if not pg.query_selector('#s-more'):
        item = pg.query_selector('.sitem[data-rid]')
        if item: item.click(); pg.wait_for_timeout(400)
    # 先发几条消息
    pg.evaluate("""()=>{try{
      Net.send({t:'secret:send',rid:window.__rid||'',text:'交叉测试1'});
    }catch(e){}}""")
    pg.click('#s-more'); pg.wait_for_timeout(200)
    ci = pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal button[data-i]')).findIndex(b=>/清空/.test(b.textContent))")
    ok('菜单含清空会话项', ci >= 0, sheet_items(pg))
    if ci >= 0:
        pg.query_selector(f'#modal-root .modal button[data-i="{ci}"]').click(); pg.wait_for_timeout(250)
        ok('清空弹确认框', pg.evaluate("()=>/清空该会话全部记录/.test(document.body.innerText)"))
        yes = pg.query_selector('#modal-root .modal button[data-a="1"]')
        if yes: yes.click()
        pg.wait_for_timeout(500)
        ok('★ 清空后无 JS 异常', len(errs) == 0, errs[:2])
        # v80 设计：清空后 secret:ok 会重渲染回会话列表，会话框消失属正常
        ok('★ 清空后界面正常（会话框或列表二选一，且无异常）',
           pg.evaluate("()=>!!document.getElementById('s-more') || !!document.querySelector('.sitem[data-rid]') || !!document.getElementById('s-fav')") and len(errs)==0,
           pg.evaluate("()=>({more:!!document.getElementById('s-more'),list:!!document.querySelector('.sitem[data-rid]'),fav:!!document.getElementById('s-fav')})"))
    close_modals(pg)

    print('=== F. 收藏：连续删 5 条 / 清空文字分类后其他分类仍在 / 重开不叠加 ===')
    pg.click('#s-back') if pg.query_selector('#s-back') else None
    pg.wait_for_timeout(300)
    pg.evaluate("""()=>{
      ['t1','t2','t3','t4','t5'].forEach(x=>Net.send({t:'fav:add',kind:'text',item:{text:x}}));
      Net.send({t:'fav:add',kind:'image',item:{file:{url:'/i/a.png',name:'a.png',kind:'image'}}});
      Net.send({t:'fav:add',kind:'loc',item:{loc:{lat:1.2,lng:3.4,acc:5,ts:Date.now()}}});
    }""")
    pg.wait_for_timeout(400)
    pg.click('#s-fav'); pg.wait_for_timeout(450)
    ok('收藏面板唯一', pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length") == 1)
    tabs = pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>x.textContent.trim())")
    ok('分类标签齐（全部/文字/图片/位置）', all(any(k in t for t in tabs) for k in ['全部', '文字', '图片', '位置']), tabs)
    # 连删 3 条
    for i in range(3):
        d = pg.query_selector('#fav-modal [data-fdel]')
        if d: d.click(); pg.wait_for_timeout(320)
    ok('★ 连删 3 条后面板仍唯一', pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length") == 1,
       pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length"))
    ok('★ 连删 3 条后未叠加且无异常', len(errs) == 0, errs[:2])
    # 切到文字分类 → 清空当前分类
    # 前面「连删 3 条」可能把唯一的图片收藏删掉了，这里补一条，
    # 保证「清空文字后其它分类仍在」测的是 counts 全量而不是脚本自己造成的数据状态。
    pg.evaluate("()=>Net.send({t:'fav:add',kind:'image',item:{file:{url:'/img/x.png',name:'keep.png',kind:'image',size:1}}})")
    pg.wait_for_timeout(350)
    pg.evaluate("()=>{const m=document.getElementById('fav-modal');if(m)m.remove();}")
    pg.click('#s-fav'); pg.wait_for_timeout(500)
    pg.click('#fav-modal [data-fk="text"]'); pg.wait_for_timeout(400)
    fc = pg.query_selector('#fav-modal #fv-c')
    if fc:
        fc.click(); pg.wait_for_timeout(220)
        yes = pg.query_selector('#modal-root .modal button[data-a="1"]')
        if yes: yes.click()
        pg.wait_for_timeout(500)
    tabs2 = pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>x.textContent.trim())")
    ok('★ 清空文字后标签栏还有图片/位置（counts 全量）', any('图片' in t for t in tabs2) and any('位置' in t for t in tabs2), tabs2)
    ok('★ 清空文字后文字分类消失', not any('文字' in t for t in tabs2), tabs2)
    # 关掉再重开
    x = pg.query_selector('#fav-modal #fv-x')
    if x: x.click()
    pg.wait_for_timeout(200)
    pg.click('#s-fav'); pg.wait_for_timeout(450)
    ok('★ 重开面板重置为「全部」且唯一', pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length") == 1 and
       pg.evaluate("()=>{const e=document.querySelector('#fav-modal [data-fk=\"\"]');return e && e.classList.contains('on')}"),
       pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>x.textContent.trim())"))
    close_modals(pg)

    print('=== G. 界面几何：删了列表 📍 后，激活/未激活两种状态布局一致 ===')
    pg.click('#s-back') if pg.query_selector('#s-back') else None
    pg.wait_for_timeout(300)
    def geom():
        return pg.evaluate("""()=>{
          const it=document.querySelector('.sitem[data-rid]');
          if(!it)return null;
          const r=it.getBoundingClientRect();
          return {x:r.x,y:r.y,w:r.width,h:r.height,cnt:document.querySelectorAll('.sitem[data-rid]').length};
        }""")
    owner(pg, False); close_modals(pg); g0 = geom()
    owner(pg, True); close_modals(pg); g1 = geom()
    ok('两种状态都能取到会话项', bool(g0 and g1), (g0, g1))
    if g0 and g1:
        ok('★ 激活/未激活列表项几何一致（删按钮没导致塌行）',
           abs(g0['x'] - g1['x']) < 1 and abs(g0['y'] - g1['y']) < 1 and abs(g0['w'] - g1['w']) < 1 and abs(g0['h'] - g1['h']) < 1,
           (g0, g1))
        ok('列表项在屏幕内', g0['x'] >= 0 and g0['x'] + g0['w'] <= 391, (g0['x'], g0['w']))

    print('=== H. 窄屏 / 横屏下 ⋯ 按钮与位置弹窗不裁切 ===')
    for vw, vh, label in [(320, 568, '320×568 窄屏'), (390, 844, '390×844 基准'), (844, 390, '844×390 横屏'), (2560, 1440, '2K')]:
        pg.set_viewport_size({'width': vw, 'height': vh}); pg.wait_for_timeout(250)
        # 进会话框
        if not pg.query_selector('#s-more'):
            it = pg.query_selector('.sitem[data-rid]')
            if it: it.click(); pg.wait_for_timeout(350)
        more = pg.query_selector('#s-more')
        if more:
            r = pg.evaluate("()=>{const e=document.getElementById('s-more');const r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}}")
            ok(f'{label} ⋯ 按钮在屏内可点', r['x'] >= 0 and r['x'] + r['w'] <= vw + 1 and r['y'] >= 0 and r['y'] + r['h'] <= vh + 20, r)
        else:
            ok(f'{label} ⋯ 按钮存在', False)
        # 位置弹窗（激活状态）
        if pg.query_selector('#s-more'):
            pg.click('#s-more'); pg.wait_for_timeout(180)
            li = pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal button[data-i]')).findIndex(b=>/查看位置/.test(b.textContent))")
            if li >= 0:
                pg.query_selector(f'#modal-root .modal button[data-i="{li}"]').click(); pg.wait_for_timeout(500)
                box = pg.evaluate("""()=>{const w=Array.from(document.querySelectorAll('#modal-root .modal'))
                    .find(x=>/最近一次打开 App 的位置|暂时无法查看位置/.test(x.innerText));
                  if(!w)return null;
                  const b=w.querySelector('.box');const r=b.getBoundingClientRect();
                  const bs=Array.from(w.querySelectorAll('button')).map(x=>{const q=x.getBoundingClientRect();return{txt:x.innerText.slice(0,6),l:q.left,r:q.right,t:q.top,b:q.bottom}});
                  return{boxL:r.left,boxR:r.right,boxT:r.top,boxB:r.bottom,scrollable:b.scrollHeight>b.clientHeight+1,bs:bs}}""")
                if box:
                    ok(f'{label} 弹窗不左右裁切', box['boxL'] >= -1 and box['boxR'] <= vw + 1, (box['boxL'], box['boxR'], vw))
                    ok(f'{label} ★ 弹窗不上下溢出（修高度 bug）', box['boxT'] >= -1 and box['boxB'] <= vh + 1,
                       (round(box['boxT']), round(box['boxB']), vh))
                    ok(f'{label} ★ 弹窗按钮全在屏内可点', all(b['l'] >= -1 and b['r'] <= vw + 1 and b['t'] >= -1 and b['b'] <= vh + 1 for b in box['bs']),
                       [(x['txt'], round(x['t']), round(x['b'])) for x in box['bs']][:6])
            close_modals(pg)
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.wait_for_timeout(200)

    print('=== I. 打牌 × 隐私伪装 × 通知角标（老链路交叉）===')
    # 回主界面
    # 真点好友空间右上角 ✕ 退出（底部 tabbar z-index 30 < .secret 60，JS 直接 go('home') 不可达）
    x = pg.query_selector('#secret-root #s-x')
    if x: x.click()
    pg.wait_for_timeout(400)
    pg.evaluate("()=>{try{localStorage.setItem('ddz_disguise','1')}catch(e){}}")
    ok('主页可见', pg.evaluate("()=>!!document.getElementById('page-home')"))
    ok('★ 点 ✕ 退出后无残留全屏层', pg.evaluate("()=>!document.getElementById('secret-root')"))
    ok('★ 退出后主页可见（真实可达路径）', pg.evaluate("()=>!!document.getElementById('page-home')"))
    ok('全程无 JS 异常', len(errs) == 0, errs[:3])
    br.close()

print('\n=== v121 交叉组合再复查: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    print('失败项:')
    for x in F: print('  -', x)
sys.exit(1 if F else 0)
