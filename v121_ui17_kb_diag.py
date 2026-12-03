# -*- coding: utf-8 -*-
"""第十七轮 · 牌桌键盘态输入框/发送键「物理可触达」精确诊断
对 KB=140 / 200 两态，输出 rect、transform、visualViewport、全物理视口命中扫描，
判断 elementFromPoint 扫不到究竟是「旋转坐标系判据差异」还是「真被顶出可视区」。
"""
from playwright.sync_api import sync_playwright
import json,os,time,uuid,urllib.request
B=os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/');URL=B+'/'
W,H=844,390
def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(90)
DIAG="""()=>{
 const out={inner:[innerWidth,innerHeight],vv:null,trans:{},rects:{},hits:{}};
 try{const v=window.visualViewport;if(v)out.vv={w:v.width,h:v.height,ot:v.offsetTop,ol:v.offsetLeft,scale:v.scale}}catch(e){}
 for(const id of ['app','pages','page-play','tchat','tc-in','tc-send','btn-table-chat']){
   const e=document.getElementById(id)||document.querySelector(id);if(!e)continue;
   const cs=getComputedStyle(e);const r=e.getBoundingClientRect();
   out.trans[id]={transform:cs.transform,position:cs.position,z:cs.zIndex,display:cs.display};
   out.rects[id]=[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)];
 }
 for(const id of ['tc-in','tc-send']){
   const e=document.getElementById(id)||document.querySelector(id);if(!e){out.hits[id]={found:false};continue}
   let n=0,first=null,minY=1e9,maxY=-1;
   for(let y=0;y<innerHeight;y+=3)for(let x=0;x<innerWidth;x+=3){
     const h=document.elementFromPoint(x,y);
     if(h&&(h===e||e.contains(h))){n++;if(!first)first=[x,y];minY=Math.min(minY,y);maxY=Math.max(maxY,y)}
   }
   out.hits[id]={found:true,n:n,first:first,yRange:[minY,maxY]};
 }
 return out}"""
with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
    pg=ctx.new_page();pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
    try:pg.click('#lg-go',timeout=5000);pg.wait_for_timeout(850)
    except Exception:pass
    dismiss(pg)
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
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
    for KB in (0,140,200):
        if KB:pg.set_viewport_size({'width':W,'height':H-KB})
        else:pg.set_viewport_size({'width':W,'height':H})
        pg.wait_for_timeout(450)
        # 每态重新打开面板
        for _ in range(3):
            if pg.query_selector('#tc-in'):break
            pg.evaluate("()=>{const b=document.querySelector('#btn-table-chat');if(b)b.click()}")
            pg.wait_for_timeout(300);dismiss(pg)
        pg.evaluate("()=>{const e=document.querySelector('#tc-in');if(e)e.focus()}")
        pg.wait_for_timeout(200)
        d=pg.evaluate(DIAG)
        print('\n===== KB=%d 可视区=%d ====='%(KB,H-KB),flush=True)
        print(json.dumps(d,ensure_ascii=False,indent=1)[:3000],flush=True)
        # 真点一次，确认业务链路
        n0=len(pg.evaluate("()=>0") or [])
        pg.evaluate("""()=>{const e=document.querySelector('#tc-in');
          if(e){e.value='诊断'+%d;e.dispatchEvent(new Event('input',{bubbles:true}))}}"""%KB)
        pg.evaluate("()=>{const b=document.querySelector('#tc-send');if(b)b.click()}")
        pg.wait_for_timeout(400)
        print('发送后 tc-in 还在?',bool(pg.query_selector('#tc-in')),flush=True)
    ctx.close();br.close()
print('DONE')
