# -*- coding: utf-8 -*-
"""第十七轮 · 关键对照：键盘与聊天面板的「先后顺序」是否影响发送键物理可点

真实用户顺序 = 先点开房间聊天 → 点输入框 → 键盘弹出。
本脚本显式分两序，各自全物理视口扫描 + 输出遮挡链 + 真点一次。
"""
from playwright.sync_api import sync_playwright
import json,os,time
B=os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/');URL=B+'/'
W,H=844,390
def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(90)
SCAN="""()=>{
 const e=document.querySelector('#tc-send'); const i=document.querySelector('#tc-in');
 const out={inner:[innerWidth,innerHeight],rects:{},chains:{},hits:{}};
 for(const [k,el] of [['tc-in',i],['tc-send',e]]){
   if(!el){out.rects[k]=null;continue}
   const r=el.getBoundingClientRect();out.rects[k]=[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)];
   const cx=r.left+r.width/2,cy=r.top+r.height/2,h=document.elementFromPoint(cx,cy);
   let ch='',x=h;for(let n=0;n<5&&x;n++){ch+=(n?' < ':'')+x.tagName+'#'+x.id+'.'+(typeof x.className==='string'?x.className.slice(0,16):'');x=x.parentElement}
   out.chains[k]=ch;
   let cnt=0,first=null;
   for(let y=0;y<innerHeight;y+=3)for(let X=0;X<innerWidth;X+=3){
     const q=document.elementFromPoint(X,y);
     if(q&&(q===el||el.contains(q))){cnt++;if(!first)first=[X,y]}
   }
   out.hits[k]={n:cnt,first:first};
 }
 const t=document.getElementById('tchat');
 out.tchat=t?{disp:getComputedStyle(t).display,rect:(()=>{const r=t.getBoundingClientRect();return [Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]})()}:null;
 return out}"""
def open_tc(pg):
    for _ in range(3):
        if pg.query_selector('#tc-in'):return True
        pg.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
        pg.wait_for_timeout(320);dismiss(pg)
    return bool(pg.query_selector('#tc-in'))
def close_tc(pg):
    pg.evaluate("""()=>{const b=document.querySelector('#tc-x');if(b)b.click();
      const t=document.getElementById('tchat');if(t&&!t.classList.contains('hidden')){}}""")
    pg.wait_for_timeout(220)
with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
    pg=ctx.new_page();pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
    try:pg.click('#lg-go',timeout=5000);pg.wait_for_timeout(850)
    except Exception:pass
    dismiss(pg);pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    for _ in range(50):
        pg.wait_for_timeout(220)
        if pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    end=time.time()+75
    while time.time()<end:
        dismiss(pg)
        st=pg.evaluate("()=>{const s=Game.state;return s?{p:s.phase,t:s.turn,seat:Game.seat}:null}")
        if st and st['p']=='play' and st['t']==st['seat']:break
        if st and st['p']=='bid':pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['p']=='double':pg.evaluate("()=>Net.send({t:'game:double',yes:false})")
        pg.wait_for_timeout(200)

    for order in ('先开面板再弹键盘','先弹键盘再开面板'):
        for KB in (140,200):
            pg.set_viewport_size({'width':W,'height':H});pg.wait_for_timeout(350)
            close_tc(pg);dismiss(pg)
            if order=='先开面板再弹键盘':
                open_tc(pg);pg.evaluate("()=>{const e=document.querySelector('#tc-in');if(e)e.focus()}");pg.wait_for_timeout(200)
                pg.set_viewport_size({'width':W,'height':H-KB});pg.wait_for_timeout(520)
            else:
                pg.set_viewport_size({'width':W,'height':H-KB});pg.wait_for_timeout(420)
                open_tc(pg);pg.evaluate("()=>{const e=document.querySelector('#tc-in');if(e)e.focus()}");pg.wait_for_timeout(220)
            d=pg.evaluate(SCAN)
            print('\n=== %s · KB=%d ==='%(order,KB),flush=True)
            print(json.dumps(d,ensure_ascii=False,indent=1)[:1800],flush=True)
            # 再触发一次同尺寸 resize（真机键盘弹出常伴随 resize），看是否自愈
            pg.evaluate("()=>window.dispatchEvent(new Event('resize'))");pg.wait_for_timeout(420)
            d2=pg.evaluate(SCAN)
            print('  再 dispatch resize 后 hits:',d2['hits'],flush=True)
    ctx.close();br.close()
print('DONE')
