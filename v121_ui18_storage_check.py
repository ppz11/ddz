# -*- coding: utf-8 -*-
"""v121 第十八轮 · 新角度 A：localStorage 毒化容错（真 Chromium）

真机上旧版残留 / 系统清理到一半 / WebView 写入被中断 / 用户导入畸形表情包，
都会在 localStorage 留下截断 JSON 或类型错误的值。前端多处 JSON.parse 若没有
兜底，启动即抛异常 → 后面按钮绑定全部不执行 → 白屏或「点了没反应」。

做法：add_init_script 在 app.js 之前把每个 key 毒化，真打开页面、真点登录、
真进大厅、真建房，逐项验「能启动 / 能登录 / 能点 / 0 JS 异常」。
"""
from playwright.sync_api import sync_playwright
import json, os, time, sys, urllib.request, uuid

B = os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/')
URL = B+'/'
W,H = 390,844
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:190]) if x else ''),flush=True)

KEYS = [
 'ddz_auth','ddz_set','ddz_dev','ddz_owner','ddz_server_override',
 'ddz_custom','ddz_botlv','ddz_loc_on','ddz_secret_pin','ddz_secret_on',
 'ddz_notice_seen','ddz_stickers_user','ddz_stickers_global','ddz_stickers_def',
 'ddz_stickers_sync','ddz_stickers_syncver','ddz_stickers_big','ddz_stickers_defuser',
 'ddz_chat_draft','ddz_fav_tab','ddz_pin','ddz_locperm_why',
]
POISONS = [
 ('截半',   '{"a":1'),
 ('非JSON', '<<<broken>>>'),
 ('类型错', '{"a":1}'),       # 期望数组的 key 拿到对象
 ('null',   'null'),
 ('超长',   '"'+'x'*60000+'"'),
]

def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(70)

def check_one(br,key,val,tag):
    ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
    # 页面脚本之前注入毒值（值直接嵌入，add_init_script 在文档脚本前执行）
    script = "try{localStorage.setItem(%s,%s)}catch(e){}" % (json.dumps(key), json.dumps(val))
    ctx.add_init_script(script=script)
    pg=ctx.new_page();errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    try:
        pg.goto(URL,wait_until='domcontentloaded',timeout=12000)
        pg.wait_for_timeout(900)
        # ① 页面真的渲染出登录界面
        lg=pg.query_selector('#lg-go')
        boot=pg.evaluate("()=>({ready:document.readyState,body:document.body?document.body.innerText.length:0})")
        ok('%s · 页面未白屏（登录按钮在 + body 有内容）'%tag, bool(lg) and boot['body']>10, str(boot))
        # ② 真点「切换账号/登录」进大厅
        if lg:
            try:pg.click('#lg-go',timeout=4000)
            except Exception:pass
            pg.wait_for_timeout(1100);dismiss(pg)
            main=pg.evaluate("()=>{const m=document.getElementById('main');return !!(m&&!m.classList.contains('hidden'))}")
            ok('%s · 真能登录进大厅'%tag,main,
               str(pg.evaluate("()=>({main:document.getElementById('main')&&document.getElementById('main').className,login:document.getElementById('login')&&document.getElementById('login').className})"))[:150])
            # ③ 大厅按钮 onclick 绑定真的执行了（毒化若让 init 中断，这里必挂）
            bound=pg.evaluate("""()=>{const b=document.getElementById('btn-create')||document.querySelector('[onclick]');
              return !!(b&&(b.onclick||b.getAttribute('onclick')))}""")
            ok('%s · 大厅按钮绑定仍在（init 没被异常截断）'%tag,bound)
            # ④ 0 个 JS 异常（过滤 favicon 与沙盒跨域噪声）
            real=[e for e in errs if 'favicon' not in e.lower()
                  and 'CORS policy' not in e and '101.201.106.149' not in e
                  and 'ERR_FAILED' not in e]
            ok('%s · 0 个 JS 异常'%tag,len(real)==0,str(real[:2])[:170])
        else:
            ok('%s · 真能登录进大厅'%tag,False,'登录按钮都没渲染')
            ok('%s · 大厅按钮绑定仍在'%tag,False)
            ok('%s · 0 个 JS 异常'%tag,False,str(errs[:2])[:170])
    except Exception as e:
        ok('%s · 页面能打开'%tag,False,str(e)[:170])
    ctx.close()

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',
        args=['--no-sandbox','--disable-dev-shm-usage'])
    # 先跑一遍基线（干净存储）
    print('\n=== 0. 干净基线 ===',flush=True)
    ctx=br.new_context(viewport={'width':W,'height':H});pg=ctx.new_page()
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1000)
    ok('★ 干净基线登录按钮在',bool(pg.query_selector('#lg-go')))
    ctx.close()

    # 先只毒 ddz_auth 与 ddz_set（最核心两处），快速看有没有系统性白屏
    print('\n=== 1. 核心 key 全毒值扫描 ===',flush=True)
    for key in ('ddz_auth','ddz_set','ddz_custom','ddz_stickers_user','ddz_stickers_global'):
        for tag,val in POISONS:
            check_one(br,key,val,'%s/%s'%(key,tag))

    print('\n=== 2. 其余 key 用「截半」毒值抽查 ===',flush=True)
    for key in KEYS:
        if key in ('ddz_auth','ddz_set','ddz_custom','ddz_stickers_user','ddz_stickers_global'):continue
        check_one(br,key,POISONS[0][1],key+'/截半')

    br.close()

print('\n=== v121 第十八轮 A · localStorage 毒化容错: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
