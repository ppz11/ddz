# -*- coding: utf-8 -*-
"""v121：全局 .modal .box 改动后，逐个弹窗在三档分辨率下量几何 + 成功态位置弹窗"""
from playwright.sync_api import sync_playwright
import os,sys,json,time,websocket
URL=os.environ.get('V121_URL','http://127.0.0.1:18892/').rstrip('/')
WSU=URL.replace('http://','ws://')+'/'
P=[];F=[]
def ok(n,c,x=''):
    (P if c else F).append(n);print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:150]) if x else ''))
def seed():
    try:
        w=websocket.create_connection(WSU,timeout=5)
        w.send(json.dumps({'t':'auth','token':'echo'}));time.sleep(0.3)
        w.send(json.dumps({'t':'loc:report','lat':39.9087,'lng':116.3975,'acc':12}));time.sleep(0.45);w.close();return True
    except Exception as e:print(' seed fail',e);return False
def boxinfo(pg):
    return pg.evaluate("""()=>{const w=Array.from(document.querySelectorAll('#modal-root .modal')).pop();if(!w)return null;
      const b=w.querySelector('.box');if(!b)return null;const r=b.getBoundingClientRect();
      const bs=Array.from(w.querySelectorAll('button')).map(x=>{const q=x.getBoundingClientRect();return{t:x.innerText.slice(0,6),l:q.left,r:q.right,t:q.top,b:q.bottom}});
      return{l:r.left,r:r.right,t:r.top,b:r.bottom,n:bs.length,bs:bs,text:w.innerText.slice(0,30)}}""")
def all_in(pg,vw,vh,bi):
    if not bi:return False,'no box'
    if bi['l']<-1 or bi['r']>vw+1 or bi['t']<-1 or bi['b']>vh+1:return False,'box '+str((round(bi['t']),round(bi['b']),vh))
    bad=[x for x in bi['bs'] if x['l']<-1 or x['r']>vw+1 or x['t']<-1 or x['b']>vh+1]
    return not bad,[(x['t'],round(x['t']),round(x['b'])) for x in bad][:4]

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    for vw,vh,label in [(320,568,'320×568'),(390,844,'390×844'),(844,390,'844×390 横屏')]:
        ctx=br.new_context(viewport={'width':vw,'height':vh},geolocation={'latitude':39.9,'longitude':116.4},permissions=['geolocation'])
        pg=ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(URL+'/',wait_until='domcontentloaded');pg.wait_for_timeout(1300)
        try:pg.wait_for_selector('#lg-go',state='visible',timeout=5000);pg.click('#lg-go');pg.wait_for_timeout(500)
        except Exception:pass
        pg.wait_for_timeout(300)
        for _ in range(3):
            for b in pg.query_selector_all('#modal-root button'):
                if '知道了' in (b.inner_text() or ''):b.click();pg.wait_for_timeout(100);break
        print('===',label,'通用弹窗 ===')
        # ① prompt（输入 ID）
        pg.evaluate("()=>{try{App.prompt('标题','说明',function(){})}catch(e){}}");pg.wait_for_timeout(250)
        bi=boxinfo(pg);good,why=all_in(pg,vw,vh,bi)
        ok(label+' prompt 输入框/按钮在屏内',good,why or (bi and bi['text']))
        pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').forEach(w=>w.remove())")
        # ② confirm
        pg.evaluate("()=>{try{App.confirm('确认标题','确认说明',function(){})}catch(e){}}");pg.wait_for_timeout(250)
        bi=boxinfo(pg);good,why=all_in(pg,vw,vh,bi)
        ok(label+' confirm 按钮在屏内',good,why or (bi and bi['text']))
        pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').forEach(w=>w.remove())")
        # ③ sheet 多项
        pg.evaluate("()=>{try{App.sheet([['一',function(){}],['二',function(){}],['三',function(){}],['四',function(){}],['五',function(){}]])}catch(e){}}");pg.wait_for_timeout(250)
        bi=boxinfo(pg);good,why=all_in(pg,vw,vh,bi)
        ok(label+' sheet 5 项按钮在屏内',good,why or (bi and bi['text']))
        pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').forEach(w=>w.remove())")
        # ④ 玩法说明弹窗（firstTipOf）
        pg.evaluate("()=>{try{App.firstTipOf('本局玩法','三人斗地主，叫分加倍后出牌，先出完者胜')}catch(e){}}");pg.wait_for_timeout(250)
        bi=boxinfo(pg);good,why=all_in(pg,vw,vh,bi)
        ok(label+' 玩法说明在屏内',good,why or (bi and bi['text']))
        pg.evaluate("()=>document.querySelectorAll('#modal-root .modal').forEach(w=>w.remove())")
        # ⑤ 成功态位置弹窗
        ok(label+' 造成功态位置',seed())
        pg.evaluate("()=>{try{localStorage.setItem('ddz_owner','1')}catch(e){}}")
        pg.click('#tabbar .tab[data-p="me"]');pg.wait_for_timeout(150)
        for _ in range(5):pg.click('#me-uid');pg.wait_for_timeout(60)
        pg.wait_for_timeout(380)
        if pg.evaluate("()=>!!document.getElementById('s-dots')"):
            pg.evaluate("()=>{const e=document.getElementById('pinpad');e.value='1234';e.dispatchEvent(new Event('input',{bubbles:true}));}")
            pg.wait_for_timeout(600)
        it=pg.query_selector('.sitem[data-rid]')
        if it:it.click();pg.wait_for_timeout(330)
        pg.click('#s-more');pg.wait_for_timeout(180)
        li=pg.evaluate("()=>Array.from(document.querySelectorAll('#modal-root .modal button[data-i]')).findIndex(b=>/查看位置/.test(b.textContent))")
        if li>=0:pg.query_selector(f'#modal-root .modal button[data-i="{li}"]').click();pg.wait_for_timeout(600)
        bi=boxinfo(pg)
        ok(label+' ★ 成功态位置弹窗是成功态',bool(bi and ('最近一次' in bi['text'] or '暂时' not in bi['text'])),bi and bi['text'])
        good,why=all_in(pg,vw,vh,bi)
        ok(label+' ★ 成功态 4 个按钮全在屏内可点',good,why or (bi and [(x['t'],round(x['t']),round(x['b'])) for x in bi['bs']]))
        ok(label+' 无 JS 异常',len(errs)==0,errs[:2])
        ctx.close()
    br.close()
print('\n=== 弹窗几何专项: %d PASS / %d FAIL ==='%(len(P),len(F)))
if F:
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
