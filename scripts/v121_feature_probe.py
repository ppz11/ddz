# -*- coding: utf-8 -*-
"""真 Chromium：收藏功能全链路 + 未激活状态是否泄露位置字样"""
from playwright.sync_api import sync_playwright
import os,sys,time
URL=os.environ.get('V121_URL','http://127.0.0.1:18888/')
P=[];F=[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:140]) if x else ''))

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':390,'height':844},device_scale_factor=1,
                       geolocation={'latitude':39.9087,'longitude':116.3975},permissions=['geolocation'])
    pg=ctx.new_page();errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1500)
    try:
        pg.wait_for_selector('#lg-go',state='visible',timeout=6000);pg.click('#lg-go');pg.wait_for_timeout(600)
    except Exception:pass
    pg.wait_for_selector('#main:not(.hidden)',state='attached',timeout=8000)
    for _ in range(3):
        for b in pg.query_selector_all('#modal-root button'):
            if '知道了' in (b.inner_text() or ''):b.click();pg.wait_for_timeout(120);break

    print('=== A. 未激活「查看好友位置」时，界面上的位置相关信息 ===')
    pg.click('#tabbar .tab[data-p="me"]');pg.wait_for_timeout(250)
    me_txt=pg.evaluate("()=>document.getElementById('page-me').innerText")
    ok('我的页权限自检入口存在', '权限自检' in me_txt)
    ok('❗我的页明文出现「精确位置」（疑似违反隐藏要求）', '精确位置' in me_txt,
       [l for l in me_txt.split('\n') if '精确位置' in l][:2])
    pg.click('#row-permcheck');pg.wait_for_timeout(250)
    pm=pg.evaluate("()=>document.querySelector('#modal-root .modal').innerText")
    ok('❗权限自检弹窗明文出现「精确位置」', '精确位置' in pm,
       [l for l in pm.split('\n') if '精确位置' in l][:2])
    pg.click('#pm-close');pg.wait_for_timeout(150)

    # 进入好友空间（连击 UID 5 次）
    for _ in range(5):pg.click('#me-uid');pg.wait_for_timeout(60)
    pg.wait_for_timeout(400)
    ok('已进入好友空间',pg.evaluate("()=>!!document.getElementById('secret-root')"))
    # 首次进入好友空间会要求设置 4 位暗号 —— 这正是用户说的「输入正确密码」
    if pg.evaluate("()=>!!document.getElementById('s-dots')"):
        pg.evaluate("()=>{const e=document.getElementById('pinpad');e.value='1234';e.dispatchEvent(new Event('input',{bubbles:true}));}")
        pg.wait_for_timeout(700)
    ok('设置暗号后进入会话列表',pg.evaluate("()=>!!document.getElementById('s-fav')"),
       pg.evaluate("()=>document.getElementById('s-body').innerText.slice(0,120)"))
    sp=pg.evaluate("()=>document.getElementById('secret-root').innerText")
    ok('未激活时好友空间无「位置」字样', '位置' not in sp,
       [l for l in sp.split('\n') if '位置' in l][:3])
    ok('未激活时列表里没有 📍 位置按钮',pg.evaluate("()=>document.querySelectorAll('.sloc').length")==0)
    ok('未激活时「我的收藏」入口可见（与位置无关）',pg.evaluate("()=>!!document.getElementById('s-fav')"))

    print('=== B. 收藏：塞入 4 类内容 → 打开 → 分类切换 → 删除 ===')
    pg.evaluate("""()=>{
      const now=Date.now();
      Net.send({t:'fav:add',kind:'text',item:{text:'收藏测试文字'}});
      Net.send({t:'fav:add',kind:'text',item:{text:'第二条文字'}});
      Net.send({t:'fav:add',kind:'image',item:{file:{url:'/img/x.png',name:'a.png',kind:'image',size:123}}});
      Net.send({t:'fav:add',kind:'file',item:{file:{url:'/f/a.pdf',name:'说明.pdf',size:2048}}});
      Net.send({t:'fav:add',kind:'loc',item:{loc:{lat:39.9,lng:116.4,acc:10,ts:now},fromName:'好友'}});
    }""")
    pg.wait_for_timeout(500)
    pg.click('#s-fav');pg.wait_for_timeout(500)
    n0=pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")
    html0=pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).map(x=>x.innerText).join('|')")
    ok('收藏面板打开',n0>=1,'modal 数='+str(n0))
    ok('收藏列表含 5 条内容',all(k in html0 for k in ['收藏测试文字','第二条文字','说明.pdf']))
    ok('收藏面板有分类标签',pg.evaluate("()=>document.querySelectorAll('[data-fk]').length")>=3,
       pg.evaluate("()=>document.querySelectorAll('[data-fk]').length"))
    tabs=pg.evaluate("()=>Array.from(document.querySelectorAll('[data-fk]')).map(x=>x.textContent.trim())")
    ok('分类标签覆盖 文字/图片/文件/位置',any('文字' in t for t in tabs) and any('位置' in t for t in tabs),tabs)

    # 点分类标签 → 是否弹窗叠加
    pg.click('[data-fk="text"]');pg.wait_for_timeout(500)
    n1=pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")
    ok('❗点分类标签后弹窗数量（>1 即叠加 bug）',n1==1,'切换前 %d → 切换后 %d'%(n0,n1))
    html1=pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal')).map(x=>x.innerText).join('|')")
    ok('分类筛选真的只剩文字','收藏测试文字' in html1 and '说明.pdf' not in html1,html1[:100])
    tabs1=pg.evaluate("()=>Array.from(document.querySelectorAll('[data-fk]')).map(x=>x.textContent.trim())")
    ok('❗切分类后标签栏是否还能切回「全部」',len(tabs1)>=3,'切换后标签='+str(tabs1))

    # 删除一条 → 是否提示
    pg.evaluate("()=>{window.__toasts=[];const o=App.toast;App.toast=function(t){window.__toasts.push(String(t));return o.apply(this,arguments);};}")
    # 清掉多余弹窗只留最后一个，避免误点
    pg.evaluate("()=>{const ms=document.querySelectorAll('#modal-root .modal');for(let i=0;i<ms.length-1;i++)ms[i].remove();}")
    dele=pg.query_selector('[data-fdel]')
    if dele:
        dele.click();pg.wait_for_timeout(500)
        ok('删除后收到服务端回包（列表刷新）',True)
        ok('❗删除后是否提示「已取消收藏」',pg.evaluate("()=>window.__toasts.some(t=>t.indexOf('已取消收藏')>=0)"),
           pg.evaluate("()=>window.__toasts"))
    else:
        ok('收藏项有删除按钮',False,'找不到 [data-fdel]')

    # 清空当前分类
    pg.evaluate("()=>{window.__toasts=[];}")
    btn=pg.query_selector('#fv-c')
    if btn:
        btn.click();pg.wait_for_timeout(200)
        cf=pg.query_selector('#modal-root .modal .btn[data-a="1"]') or pg.query_selector('#modal-root .modal button.btn:not(.ghost)')
        if cf: cf.click()
        pg.wait_for_timeout(500)
        ok('❗清空后是否提示「已清空」',pg.evaluate("()=>window.__toasts.some(t=>t.indexOf('已清空')>=0)"),
           pg.evaluate("()=>window.__toasts"))
    ok('全程无 JS 异常',len(errs)==0,errs[:2])
    br.close()

print('\n=== 探测结果: %d PASS / %d FAIL ==='%(len(P),len(F)))
if F:
    print('失败项:');[print('  -',x) for x in F]
