# -*- coding: utf-8 -*-
"""v121 真 Chromium 全界面 / 权限自检 / Q7 / 跨分辨率回归"""
from playwright.sync_api import sync_playwright
import json,time,sys,os
URL=os.environ.get('V121_URL','http://127.0.0.1:18888/')
SRC=os.environ.get('V121_SRC','/data/workspace/_v121base')
P=[];F=[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:130]) if x else ''))
errs=[]

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':390,'height':844},device_scale_factor=1,
                       geolocation={'latitude':39.9087,'longitude':116.3975},
                       permissions=['geolocation'])
    pg=ctx.new_page()
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.on('console',lambda m:errs.append('console:'+m.text) if m.type=='error' else None)
    sent=[]
    pg.on('websocket',lambda ws: ws.on('framesent',lambda f: sent.append(f.payload if hasattr(f,'payload') else str(f))))
    pg.goto(URL,wait_until='domcontentloaded'); pg.wait_for_timeout(1600)
    # 浏览器里没有 APK 的自动登录态：boot 注册完会停在登录页，需真点「进入牌桌」
    try:
        pg.wait_for_selector('#lg-go',state='visible',timeout=6000)
        pg.click('#lg-go'); pg.wait_for_timeout(700)
    except Exception as e:
        pass
    pg.wait_for_selector('#main:not(.hidden)',state='attached',timeout=8000)

    print('=== A. 启动 / 登录 / 四 tab ===')
    ok('页面标题与版本',pg.evaluate("()=>document.querySelector('meta[name=\"ddz-build\"]').content")=='v121')
    ok('App / Net / Chat / Secret 初始化',pg.evaluate("()=>!!(window.App&&window.Net&&window.Chat&&window.Secret&&window.Game)"))
    # 关掉一次性玩法提示
    for _ in range(3):
        btns=pg.query_selector_all('#modal-root button')
        hit=False
        for b in btns:
            if '知道了' in (b.inner_text() or ''):
                b.click();hit=True;pg.wait_for_timeout(150);break
        if not hit:break
    ok('首屏无残留遮挡弹窗',pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")==0)
    for tab,page in [('home','page-home'),('play','page-play'),('chat','page-chat'),('me','page-me')]:
        pg.click('#tabbar .tab[data-p="%s"]'%tab);pg.wait_for_timeout(220)
        ok('tab '+tab+' 切到 '+page,pg.evaluate("(p)=>!document.getElementById(p).classList.contains('hidden')",page))

    print('=== B. Q9 权限自检引导页（浏览器降级 + 模拟真机）===')
    pg.click('#tabbar .tab[data-p="me"]');pg.wait_for_timeout(250)
    ok('我的页有权限自检入口',pg.evaluate("()=>!!document.getElementById('row-permcheck')"))
    tip0=pg.evaluate("()=>document.getElementById('perm-tip').textContent")
    ok('浏览器模式 tip 显示',tip0 in ('浏览器模式','点击检查'),tip0)
    pg.click('#row-permcheck');pg.wait_for_timeout(250)
    html=pg.evaluate("()=>document.querySelector('#modal-root .modal').innerHTML")
    ok('弹窗含 5 项权限标题',all(k in html for k in ['精确位置','相机','麦克风','通知','后台保活']))
    ok('弹窗含桌面角标说明','桌面角标' in html)
    ok('浏览器模式显示降级说明','无法读取本机权限状态' in html)
    ok('浏览器模式不显示「去系统设置」','去系统设置开启' not in html)
    ok('浏览器模式 5 项均为「未接入原生」',html.count('未接入原生')==5,html.count('未接入原生'))
    pg.click('#pm-close');pg.wait_for_timeout(150)
    ok('弹窗可关闭',pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")==0)

    # 模拟真机原生桥（在页面加载后注入，重新触发绑定）
    pg.evaluate("""()=>{
      window.__opened=false;
      window.DDZNative={ permState:()=>JSON.stringify({native:true,fine:true,camera:false,mic:true,notif:false,push:true,sdk:33}),
                         openSettings:()=>{window.__opened=true;} };
    }""")
    pg.click('#row-permcheck');pg.wait_for_timeout(250)
    html2=pg.evaluate("()=>document.querySelector('#modal-root .modal').innerHTML")
    ok('真机模式显示实时状态（3 已开启 / 2 未开启）',html2.count('已开启')==3 and html2.count('未开启')==2,
       '开=%d 未=%d'%(html2.count('已开启'),html2.count('未开启')))
    ok('真机模式出现「去系统设置开启」',pg.evaluate("()=>!!document.getElementById('pm-go')"))
    ok('真机模式不显示降级说明','无法读取本机权限状态' not in html2)
    pg.click('#pm-go');pg.wait_for_timeout(150)
    ok('点去设置调用原生 openSettings（未重复申请权限）',pg.evaluate("()=>window.__opened") is True)
    ok('点去设置后弹窗关闭',pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').length")==0)

    print('=== C. 我的页其余控件 ===')
    for sid in ['sw-sound','sw-voice','sw-bgm','sw-newsound','sw-newvibe','sw-callvibe','sw-callring']:
        el=pg.query_selector('#'+sid)
        if el:
            before=pg.evaluate("(s)=>document.getElementById(s).classList.contains('on')",sid)
            el.click();pg.wait_for_timeout(90)
            after=pg.evaluate("(s)=>document.getElementById(s).classList.contains('on')",sid)
            ok('开关 '+sid+' 可切换',before!=after)
    nb=pg.evaluate("()=>document.getElementById('notify-tip').textContent")
    pg.click('#row-notifytest');pg.wait_for_timeout(350)
    na=pg.evaluate("()=>document.getElementById('notify-tip').textContent")
    ok('通知自检执行并刷新状态',na!='未检测' and na!='',nb+' -> '+na)

    print('=== D. Q7 修正：首次给位置权限后默认自动上报，开关不可见、无需再开 ===')
    # 冷启动到现在，前端应已自动发出 loc:report（模拟了系统已授予精确位置 + 坐标）
    auto_rep=[x for x in sent if isinstance(x,str) and '"t":"loc:report"' in x]
    ok('冷启动自动发出 loc:report（不用开任何开关）',len(auto_rep)>0,str(auto_rep[:1])[:120])
    auto_perm=[x for x in sent if isinstance(x,str) and '"t":"loc:perm"' in x]
    ok('同时回执 loc:perm fine=true',any('"fine":true' in x for x in auto_perm),str(auto_perm[:1])[:110])
    ok('没有发 loc:toggle 去「开开关」',not any('"t":"loc:toggle"' in str(x) for x in sent))
    ok('页面里不存在可见的位置圆点按钮 #s-loc',pg.evaluate("()=>!document.getElementById('s-loc')"))
    ok('页面里不存在「我同意，开启」确认框','我同意，开启' not in pg.evaluate("()=>document.body.innerText"))
    SEC=open(os.path.join(SRC,'public/js/secret.js'),encoding='utf-8').read()
    ok('源码里已无手动启闭函数 askLoc / doReport','function askLoc()' not in SEC and 'function doReport' not in SEC)
    # 进入好友空间复核标题栏真的没有圆点
    pg.click('#tabbar .tab[data-p="me"]');pg.wait_for_timeout(180)
    for _ in range(5):
        pg.click('#me-uid');pg.wait_for_timeout(60)
    pg.wait_for_timeout(350)
    ok('进入好友空间后标题栏仍无位置开关',pg.evaluate("()=>!document.getElementById('s-loc')"))
    ok('好友空间无「位置上报开关」字样','位置上报开关' not in pg.evaluate("()=>document.body.innerText"))

    # 退出好友空间全屏层，否则会拦截 tabbar 点击
    pg.evaluate("()=>{try{window.Secret&&Secret.close();}catch(e){}}")
    pg.wait_for_timeout(200)
    print('=== E. 强制横屏 / V4 版式 / 底部 tab ===')
    pg.click('#tabbar .tab[data-p="play"]');pg.wait_for_timeout(900)
    ok('竖屏进打牌 → body.force-land 强制横过来',
       pg.evaluate("()=>document.body.classList.contains('force-land')"))
    ok('显示「请把手机横过来」角标',
       pg.evaluate("()=>{const h=document.getElementById('rotate-hint');return !!h&&getComputedStyle(h).display!=='none';}"))
    tabinfo=pg.evaluate("""()=>Array.from(document.querySelectorAll('#tabbar .tab')).map(t=>{
        const s=t.querySelector('span'),r=s.getBoundingClientRect(),tr=t.getBoundingClientRect();
        return {txt:s.textContent,cx:(r.left+r.right)/2,tcx:(tr.left+tr.right)/2};
    })""")
    ok('底部 4 个 tab 文字各自居中',all(abs(x['cx']-x['tcx'])<1.2 for x in tabinfo),
       ';'.join('%.1f'%abs(x['cx']-x['tcx']) for x in tabinfo))
    ok('底部 tab 顶部浅金虚线',pg.evaluate("()=>getComputedStyle(document.querySelector('#tabbar')).borderTopStyle")=='dashed')
    ok('四个区域之间有竖虚线',pg.evaluate("()=>getComputedStyle(document.querySelector('#tabbar .tab + .tab')).borderLeftStyle")=='dashed')
    ok('V4 密度固化（无十档切换条）',pg.evaluate("()=>!document.getElementById('skinbar')"))

    print('=== F. 跨分辨率 6 档（720p 及以上）===')
    cases=[('720p 16:9',1280,720),('720p 20:9',1560,720),('基准 2.8K',933,421),
           ('2K 19.5:9',2400,1080),('折叠 4:3',1600,1200),('桌面 2K',2560,1440)]
    for name,w,h in cases:
        pg.set_viewport_size({'width':w,'height':h});pg.wait_for_timeout(260)
        r=pg.evaluate("""()=>({sw:document.documentElement.scrollWidth,iw:window.innerWidth,
            tabs:document.querySelectorAll('#tabbar .tab').length,
            body:document.body.scrollWidth})""")
        ok(name+' 无横向溢出',r['sw']<=r['iw']+2,'sw=%d iw=%d'%(r['sw'],r['iw']))
        ok(name+' 四 tab 完整',r['tabs']==4)

    print('=== G. JS 异常 ===')
    real=[e for e in errs if 'favicon' not in e and 'net::ERR' not in e and 'Failed to load resource' not in e]
    ok('页面无 JS 异常 / 控制台错误',len(real)==0,str(real[:3])[:160])
    br.close()

print('\n=== UI 回归: %d PASS / %d FAIL ==='%(len(P),len(F)))
if F:
    print('失败项:');[print('  -',x) for x in F];sys.exit(1)
