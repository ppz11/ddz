# -*- coding: utf-8 -*-
"""v121 第十四轮 B · force-land 竖屏「房间聊天发送键被出牌按钮盖住」真诊断
第十三轮 B 回归 175/1：仅 390×844 旋转兜底态出现。
真量 tchat / tc-bar / tc-send / action-zone / 三颗按钮的 rect 与命中链，
供修复后复验：发送键可点 且 不出/提示/出牌 三颗仍可点。
"""
from playwright.sync_api import sync_playwright
import os,sys,time,json
URL=os.environ.get('V121_URL','http://127.0.0.1:18888/').rstrip('/')+'/'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n);print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:200]) if x else ''),flush=True)

SCAN="""(ids)=>{const r={view:[innerWidth,innerHeight],out:{},rects:{},chains:{}};
 for(const id of ids)r.out[id]={n:0,en:0,exact:null};
 for(const id of ids){const e=document.getElementById(id)||document.querySelector(id);
   if(e){const a=e.getBoundingClientRect();r.rects[id]=[Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)];
     const cx=a.left+a.width/2,cy=a.top+a.height/2,h=document.elementFromPoint(cx,cy);
     let ch='',x=h;for(let i=0;i<5&&x;i++){ch+=(i?' < ':'')+x.tagName+'#'+x.id+'.'+(typeof x.className==='string'?x.className.slice(0,18):'');x=x.parentElement}
     r.chains[id]=ch||'null'}}
 for(let y=0;y<innerHeight;y+=6)for(let x=0;x<innerWidth;x+=6){
   const h=document.elementFromPoint(x,y);if(!h)continue;
   for(const id of ids){const e=document.getElementById(id)||document.querySelector(id);if(!e)continue;
     if(h===e||e.contains(h)){r.out[id].en++;if(!r.out[id].exact)r.out[id].exact=[x,y]}
     if(h===e||e.contains(h)||h.contains(e)){r.out[id].n++;break}}}
 return r}"""
IDS=['tc-send','.tchat .tc-bar','#tchat','btn-pass','btn-hint','btn-play','#action-zone','#tc-input']

def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(110)

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':390,'height':844},device_scale_factor=1)
    pg=ctx.new_page();errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
    try:pg.click('#lg-go',timeout=5000);pg.wait_for_timeout(800)
    except Exception:pass
    dismiss(pg)
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    for _ in range(45):
        pg.wait_for_timeout(220)
        if pg.evaluate("()=>!!(Game&&Game.gid)"):break
    for _ in range(20):
        pg.wait_for_timeout(120)
        if pg.evaluate("()=>document.body.classList.contains('force-land')"):break
    end=time.time()+90
    while time.time()<end:
        dismiss(pg)
        st=pg.evaluate("""()=>{const s=Game.state;return s?{phase:s.phase,turn:s.turn,seat:Game.seat}:null}""")
        if st and st['phase']=='play' and st['turn']==st['seat']:break
        if st and st['phase']=='bid':
            pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['phase']=='double':
            pg.evaluate("()=>{const s=Game.state;if(s&&s.doubleTurn===Game.seat)Net.send({t:'game:double',yes:false})}")
        if pg.query_selector('#rest-view'):
            pg.evaluate("()=>{const b=document.querySelector('#rv-close');if(b)b.click()}")
        pg.wait_for_timeout(190)
    ok('★ 真到打牌阶段且轮到我',pg.evaluate("()=>Game.state.phase==='play'&&Game.state.turn===Game.seat"))
    ok('★ force-land 兜底态',pg.evaluate("()=>document.body.classList.contains('force-land')"))
    # 打开房间聊天（右侧 rail 第四个 ✍）
    pg.evaluate("""()=>{const b=[...document.querySelectorAll('#page-play button,#page-play .ic,#page-play [onclick]')]
      .find(x=>/✍|聊天/.test(x.innerText||x.getAttribute('onclick')||''));
      if(b)b.click();else if(window.Game&&Game.toggleTableChat)Game.toggleTableChat()}""")
    pg.wait_for_timeout(500);dismiss(pg)
    opened=pg.evaluate("""()=>{const t=document.querySelector('#tchat');
      return t?{disp:getComputedStyle(t).display,html:t.innerHTML.slice(0,120)}:null}""")
    ok('★ 房间聊天面板真打开',bool(opened) and opened['disp']!='none',str(opened)[:160])
    # 关键：真点输入框并输入（触发键盘避让 keepFocusVisible），第十轮 B 的失败就发生在这之后
    if pg.query_selector('#tc-in'):
        pg.fill('#tc-in','牌桌聊天_输入态');pg.wait_for_timeout(450)
    r=pg.evaluate(SCAN,IDS)
    print('\n--- 真输入后几何（键盘避让态） ---',flush=True)
    print(json.dumps(r,ensure_ascii=False,indent=1)[:2600],flush=True)
    ok('★ 真输入后发送键仍可命中（反证第十轮 B 构造态 FAIL）',
       r['out']['tc-send']['en']>0,
       'en=%d chain=%s'%(r['out']['tc-send']['en'],r['chains'].get('tc-send','')[:120]))
    ok('★ 三颗操作按钮仍可命中（修复不能把它们压掉）',
       all(r['out'][k]['en']>0 for k in ('btn-pass','btn-hint','btn-play')),
       str({k:r['out'][k]['en'] for k in ('btn-pass','btn-hint','btn-play')}))
    ok('★ 0 个 JS 异常',len(errs)==0,str(errs[:2])[:140])
    ctx.close();br.close()
print('\n=== 第十四轮B force-land 发送键诊断: %d PASS / %d FAIL ==='%(len(P),len(F)))
sys.exit(1 if F else 0)
