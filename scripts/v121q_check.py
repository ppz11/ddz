# -*- coding: utf-8 -*-
"""v121 复核：位置查看两层 + 6688 可开可关 + ⋯ 菜单 + 收藏 3 个 bug 修复
真服务 + 真 Chromium，全部真点击。"""
from playwright.sync_api import sync_playwright
import os,sys,json,time,websocket
def seed_echo_loc():
    '''让「测试助手」(echo 账号) 真上报一次位置，才能测到成功态弹窗结构'''
    wsu=URL.rstrip('/').replace('http://','ws://').replace('https://','wss://')+'/'
    try:
        ws=websocket.create_connection(wsu,timeout=5)
        ws.send(json.dumps({'t':'auth','token':'echo'}))
        time.sleep(0.35)
        ws.send(json.dumps({'t':'loc:report','lat':39.9087,'lng':116.3975,'acc':12}))
        time.sleep(0.5);ws.close();return True
    except Exception as e:
        print('  (seed_echo_loc 失败:',str(e)[:90],')');return False
URL=os.environ.get('V121_URL','http://127.0.0.1:18888/')
P=[];F=[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:170]) if x else ''))

def enter_secret(pg):
    pg.click('#tabbar .tab[data-p="me"]');pg.wait_for_timeout(200)
    for _ in range(5): pg.click('#me-uid');pg.wait_for_timeout(65)
    pg.wait_for_timeout(450)
    if pg.evaluate("()=>!!document.getElementById('s-dots')"):
        pg.evaluate("()=>{const e=document.getElementById('pinpad');e.value='1234';e.dispatchEvent(new Event('input',{bubbles:true}));}")
        pg.wait_for_timeout(700)
    return pg.evaluate("()=>!!document.getElementById('secret-root')")

def taps8(pg):
    for _ in range(8): pg.click('#secret-root .shead .t');pg.wait_for_timeout(70)
    pg.wait_for_timeout(250)

def answer_pwd(pg,val):
    inp=pg.query_selector('#modal-root .modal #m-in')
    if not inp: return False
    inp.fill(val)
    btn=pg.query_selector('#modal-root .modal button[data-a="1"]')
    if btn: btn.click()
    pg.wait_for_timeout(450)
    return True

def sheet_items(pg):
    return pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal button[data-i]')).map(b=>b.textContent.trim())")

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':390,'height':844},device_scale_factor=1,
                       geolocation={'latitude':39.9087,'longitude':116.3975},permissions=['geolocation'])
    pg=ctx.new_page();errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1400)
    try:
        pg.wait_for_selector('#lg-go',state='visible',timeout=6000);pg.click('#lg-go');pg.wait_for_timeout(600)
    except Exception:pass
    pg.wait_for_timeout(500)
    for _ in range(3):
        for b in pg.query_selector_all('#modal-root button'):
            if '知道了' in (b.inner_text() or ''):b.click();pg.wait_for_timeout(120);break
    # 保证从「未激活」开始
    pg.evaluate("()=>{try{localStorage.removeItem('ddz_owner')}catch(e){}}")

    print('=== A. Q1/Q2：进好友空间要先输暗号，位置查看另行激活 ===')
    ok('能进入好友空间（4 位暗号）',enter_secret(pg))
    sp=pg.evaluate("()=>document.getElementById('secret-root').innerText")
    ok('未激活时好友空间无「位置」字样','位置' not in sp,[l for l in sp.split('\n') if '位置' in l][:3])
    ok('未激活时列表无 📍 按钮',pg.evaluate("()=>document.querySelectorAll('.sloc,[data-loc]').length")==0)
    ok('未激活时「⭐ 收藏」入口仍在',pg.evaluate("()=>!!document.getElementById('s-fav')"))

    print('=== B. Q3：6688 是可开可关的切换开关 ===')
    taps8(pg);ok('8 连击弹出功能开关口令框',pg.evaluate("()=>!!document.querySelector('#modal-root .modal #m-in')"))
    ptxt=pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).map(x=>x.innerText).join('|')")
    ok('口令框文案中性，不含「位置」','位置' not in ptxt,ptxt[:110])
    answer_pwd(pg,'1234')
    ok('口令错误不激活',pg.evaluate("()=>localStorage.getItem('ddz_owner')!=='1'"))
    # 再开一次输对
    taps8(pg);answer_pwd(pg,'6688')
    ok('输对 6688 → 开启',pg.evaluate("()=>localStorage.getItem('ddz_owner')==='1'"))
    ok('开启后出现「位置与登录记录」管理面板',pg.evaluate("()=>/位置与登录记录/.test(document.body.innerText)"))
    # 关掉管理面板
    cb=pg.query_selector('#op-close')
    if cb: cb.click();pg.wait_for_timeout(200)
    # 再输一次 6688 应关闭
    taps8(pg);ok('开启状态下 8 连击仍弹口令框（可关）',pg.evaluate("()=>!!document.querySelector('#modal-root .modal #m-in')"))
    answer_pwd(pg,'6688')
    ok('再输一次 6688 → 关闭',pg.evaluate("()=>localStorage.getItem('ddz_owner')!=='1'"))
    ok('关闭后管理面板被移除',pg.evaluate("()=>!/位置与登录记录/.test(document.body.innerText)"))
    sp2=pg.evaluate("()=>document.getElementById('secret-root').innerText")
    ok('关闭后好友空间又无「位置」字样','位置' not in sp2,[l for l in sp2.split('\n') if '位置' in l][:3])

    print('=== C. Q4：查看位置唯一入口在会话框顶部 ⋯ 菜单 ===')
    # 进会话框
    item=pg.query_selector('.sitem[data-rid]')
    if item: item.click();pg.wait_for_timeout(450)
    ok('已进入好友会话框',pg.evaluate("()=>!!document.getElementById('s-more')"))
    ok('顶部无独立 📍 位置按钮',pg.evaluate("()=>!document.getElementById('s-locv')"))
    ok('顶部只留一个 ⋯ 按钮',pg.evaluate("()=>document.querySelectorAll('#s-body #s-more').length")==1)
    pg.click('#s-more');pg.wait_for_timeout(250)
    items=sheet_items(pg)
    ok('未激活时 ⋯ 菜单没有位置项',not any('位置' in x for x in items),items)
    ok('⋯ 菜单含语音/视频/清空',any('语音' in x for x in items) and any('清空' in x for x in items),items)
    pg.query_selector('#modal-root .modal button[data-i="-1"]').click();pg.wait_for_timeout(150)
    # 激活后再看
    taps8(pg);answer_pwd(pg,'6688')
    cb=pg.query_selector('#op-close')
    if cb: cb.click();pg.wait_for_timeout(200)
    # 8 连击在会话框里也能触发（标题在 shead）
    pg.click('#s-more');pg.wait_for_timeout(250)
    items2=sheet_items(pg)
    ok('激活后 ⋯ 菜单出现「📍 查看位置」',any('查看位置' in x for x in items2),items2)
    ok('激活后仍只有这一个位置入口',pg.evaluate("()=>document.querySelectorAll('#s-locv,.sloc,[data-loc]').length")==0)
    pg.query_selector('#modal-root .modal button[data-i="-1"]').click();pg.wait_for_timeout(150)

    print('=== D. Q5：点开仍是「最近一次 + 历次记录」两步 ===')
    ok('测试助手已上报一次位置（造成功态数据）',seed_echo_loc())
    # 若 ⋯ 菜单还开着，先关掉再重开
    for b in pg.query_selector_all('#modal-root .modal button[data-i="-1"]'):
        b.click();pg.wait_for_timeout(120)
    pg.click('#s-more');pg.wait_for_timeout(200)
    locbtn=pg.query_selector('#modal-root .modal button[data-i="0"]')
    if locbtn and '查看位置' in locbtn.inner_text():
        locbtn.click();pg.wait_for_timeout(600)
        dlg=pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).map(x=>x.innerText).join('|')")
        ok('位置弹窗含「最近一次」+「历次记录」按钮','最近一次' in dlg and '历次记录' in dlg,dlg[:160])
        for b in pg.query_selector_all('#modal-root .modal button'):
            if b.inner_text().strip() in ('关闭','知道了'):b.click();pg.wait_for_timeout(150);break
    else:
        ok('⋯ 菜单位置项可点',False,'未找到')

    print('=== E. 收藏：3 个真 bug 修复 ===')
    pg.click('#s-back');pg.wait_for_timeout(350)
    pg.evaluate("""()=>{
      const now=Date.now();
      Net.send({t:'fav:add',kind:'text',item:{text:'收藏测试文字'}});
      Net.send({t:'fav:add',kind:'text',item:{text:'第二条文字'}});
      Net.send({t:'fav:add',kind:'image',item:{file:{url:'/img/x.png',name:'a.png',kind:'image',size:123}}});
      Net.send({t:'fav:add',kind:'file',item:{file:{url:'/f/a.pdf',name:'说明.pdf',size:2048}}});
      Net.send({t:'fav:add',kind:'loc',item:{loc:{lat:39.9,lng:116.4,acc:10,ts:now},fromName:'好友'}});
      window.__toasts=[];const o=App.toast;App.toast=function(t){window.__toasts.push(String(t));return o.apply(this,arguments);};
    }""")
    pg.wait_for_timeout(400)
    pg.click('#s-fav');pg.wait_for_timeout(500)
    n0=pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")
    ok('收藏面板打开',n0>=1,'modal 数='+str(n0))
    ok('面板带唯一 id fav-modal',pg.evaluate("()=>document.querySelectorAll('#fav-modal').length")==1)
    tabs0=pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>x.textContent.trim())")
    ok('分类标签覆盖 文字/图片/文件/位置',all(any(k in t for t in tabs0) for k in ['文字','图片','文件','位置']),tabs0)
    # 切分类
    pg.click('#fav-modal [data-fk="text"]');pg.wait_for_timeout(500)
    n1=pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")
    ok('修复①：点分类不再叠出第二个弹窗',n1==1,'%d → %d'%(n0,n1))
    html1=pg.evaluate("()=>document.querySelector('#fav-modal').innerText")
    ok('分类筛选只剩文字','收藏测试文字' in html1 and '说明.pdf' not in html1,html1[:110])
    tabs1=pg.evaluate("()=>Array.from(document.querySelectorAll('#fav-modal [data-fk]')).map(x=>x.textContent.trim())")
    ok('修复②：切分类后标签栏仍能切回图片/文件/位置',any('图片' in t for t in tabs1) and any('文件' in t for t in tabs1),tabs1)
    # 切回全部
    pg.click('#fav-modal [data-fk=""]');pg.wait_for_timeout(450)
    ok('能切回「全部」',pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")==1)
    # 删除
    pg.evaluate("()=>{window.__toasts=[];}")
    dele=pg.query_selector('#fav-modal [data-fdel]')
    if dele:
        dele.click();pg.wait_for_timeout(500)
        ok('修复③：删除后提示「已取消收藏」',pg.evaluate("()=>window.__toasts.some(t=>t.indexOf('已取消收藏')>=0)"),pg.evaluate("()=>window.__toasts"))
        ok('删除后仍只有一个收藏面板',pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")==1)
    else: ok('收藏项有删除按钮',False)
    # 清空
    pg.evaluate("()=>{window.__toasts=[];}")
    fc=pg.query_selector('#fav-modal #fv-c')
    if fc:
        fc.click();pg.wait_for_timeout(250)
        yes=pg.query_selector('#modal-root .modal button[data-a="1"]')
        if yes: yes.click()
        pg.wait_for_timeout(550)
        ok('修复③：清空后提示「已清空」',pg.evaluate("()=>window.__toasts.some(t=>t.indexOf('已清空')>=0)"),pg.evaluate("()=>window.__toasts"))
        ok('清空后不叠加弹窗',pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")<=1)
    else: ok('收藏面板有清空按钮',False)
    ok('全程无 JS 异常',len(errs)==0,errs[:2])
    br.close()

print('\n=== v121 复核专项: %d PASS / %d FAIL ==='%(len(P),len(F)))
if F:
    print('失败项:')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
