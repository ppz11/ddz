# -*- coding: utf-8 -*-
"""v121 第十三轮 C · 牌桌交流浮层遮挡专项（核心）
必须在真「打牌阶段且轮到我」测：三颗按钮 btn-pass/btn-hint/btn-play 才存在。
对比基线 / 打开房间聊天✍ / 快捷语💬 / 表情😀 四种状态下的可命中点，
验证 v121 第十三轮 CSS 修复（交流浮层 z70 < 操作栏 z74/75）。
两档：390×844 竖屏 force-land、844×390 正常横屏。
"""
from playwright.sync_api import sync_playwright
import sys,os,time
URL=os.environ.get('V121_URL','http://127.0.0.1:18888/').rstrip('/')+'/'
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:190]) if x else ''),flush=True)
SCAN="""(ids)=>{ids=ids||[];const r={out:{},view:[innerWidth,innerHeight],modals:[]};
 for(const id of ids)r.out[id]={n:0,en:0,exact:null,rect:null};
 for(let y=0;y<innerHeight;y+=6)for(let x=0;x<innerWidth;x+=6){
   const h=document.elementFromPoint(x,y);if(!h)continue;
   for(const id of ids){const e=document.getElementById(id);if(!e)continue;
     if(h===e||e.contains(h)){r.out[id].en++;if(!r.out[id].exact)r.out[id].exact=[x,y]}
     if(h===e||e.contains(h)||h.contains(e)){r.out[id].n++;break}}}
 for(const id of ids){const e=document.getElementById(id);if(e){const a=e.getBoundingClientRect();
   r.out[id].rect=[Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)]}}
 r.modals=[...document.querySelectorAll('#modal-root .modal,.modal')]
   .filter(m=>getComputedStyle(m).display!=='none').map(m=>(m.innerText||'').slice(0,40));
 return r}"""
def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}return false}""")
        if not d:break
        pg.wait_for_timeout(110)

def run(br,W,H,label):
    print('\n=== %s (%d×%d) ==='%(label,W,H),flush=True)
    ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
    pg=ctx.new_page();errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.on('console',lambda m:errs.append(m.text) if m.type=='error' else None)
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
    try:
        pg.wait_for_selector('#lg-go',state='visible',timeout=5000)
        pg.click('#lg-go');pg.wait_for_timeout(800)
    except Exception:pass
    dismiss(pg)
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    for _ in range(45):
        pg.wait_for_timeout(220)
        if pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    pg.wait_for_timeout(1100)
    # 推进到打牌阶段且轮到我（持续关玩法提示，真叫分）
    end=time.time()+100;arrived=False
    while time.time()<end:
        dismiss(pg)
        st=pg.evaluate("""()=>{const s=window.Game&&Game.state;
          return s?{p:s.phase,t:s.turn,seat:Game.seat}:null}""")
        if st and st['p']=='play' and st['t']==st['seat']:arrived=True;break
        if st and st['p']=='bid':
            pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['p']=='double':
            pg.evaluate("()=>{const s=Game.state;if(s&&s.doubleTurn===Game.seat)Net.send({t:'game:double',yes:false})}")
        if pg.query_selector('#rest-view'):
            pg.evaluate("()=>{const b=document.querySelector('#rv-close');if(b)b.click()}")
        pg.wait_for_timeout(200)
    ok('%s ★ 真推进到打牌阶段且轮到我'%label,arrived)
    if not arrived:
        ctx.close();return
    dismiss(pg);pg.wait_for_timeout(250)
    ACT=['btn-pass','btn-hint','btn-play']
    def hit(ids):return pg.evaluate(SCAN,ids)['out']
    base=hit(ACT)
    ok('%s 基线三颗按钮全部可命中'%label,all(base[k]['en']>0 for k in ACT),
       str({k:base[k]['en'] for k in ACT}))

    # ① 房间聊天 ✍
    pg.evaluate("()=>{const b=document.getElementById('btn-table-chat');if(b)b.click()}")
    pg.wait_for_timeout(420);dismiss(pg);pg.wait_for_timeout(150)
    a=hit(ACT+['tc-in','tc-send'])
    ok('%s ★ 打开聊天✍后三颗出牌按钮仍可命中（修复点）'%label,
       all(a[k]['en']>0 for k in ACT),str({k:a[k]['en'] for k in ACT}))
    ok('%s ★ 聊天面板输入框/发送本身也可点'%label,
       a['tc-in']['en']>0 and a['tc-send']['en']>0,
       str({k:a[k]['en'] for k in ('tc-in','tc-send')}))
    # 真发一条文字，确认流程没被层级改动打断
    pg.fill('#tc-in','遮挡专项_'+str(int(time.time())));pg.wait_for_timeout(100)
    pg.evaluate("()=>{const b=document.getElementById('tc-send');if(b)b.click()}")
    pg.wait_for_timeout(600)
    ok('%s ★ 聊天面板真能发消息且发完自动收起'%label,
       pg.evaluate("()=>{const e=document.getElementById('tchat');return getComputedStyle(e).display==='none'||e.classList.contains('hidden')}"))

    # ② 快捷语 💬
    pg.evaluate("()=>{const b=document.getElementById('btn-table-quick');if(b)b.click()}")
    pg.wait_for_timeout(400);dismiss(pg);pg.wait_for_timeout(120)
    q=hit(ACT)
    ok('%s ★ 快捷语💬面板打开时三颗按钮仍可命中'%label,
       all(q[k]['en']>0 for k in ACT),str({k:q[k]['en'] for k in ACT}))
    pg.evaluate("()=>{const p=document.getElementById('quick-panel');if(p)p.remove()}")

    # ③ 表情 😀
    pg.evaluate("()=>{const b=document.getElementById('btn-table-stick');if(b)b.click()}")
    pg.wait_for_timeout(480);dismiss(pg);pg.wait_for_timeout(120)
    s=hit(ACT)
    ok('%s ★ 表情😀面板打开时三颗按钮仍可命中'%label,
       all(s[k]['en']>0 for k in ACT),str({k:s[k]['en'] for k in ACT}))
    st_hit=pg.evaluate("""()=>{const p=document.getElementById('stick-panel');if(!p)return 0;
      let n=0;for(const it of p.querySelectorAll('.sp-i,.sp-e')){
        const r=it.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        if(h&&(it===h||it.contains(h)))n++}return n}""")
    ok('%s ★ 表情项本身也在屏内可点'%label,st_hit>0,'可点项=%d'%st_hit)
    z=pg.evaluate("""()=>{const t=document.querySelector('.tchat'),p=document.getElementById('stick-panel');
      return {tchat:t?getComputedStyle(t).zIndex:null,stick:p?getComputedStyle(p).zIndex:null}}""")
    # v121c：第十三轮用「z-index 低于操作栏」防穿透，第十九轮起改为
    # 「面板几何不重叠 + z-index 高于操作栏」双保险。断言随设计更新：
    # 面板矩形与操作栏矩形零交集，且所有表情项点击命中自身。
    ov=pg.evaluate("""()=>{const p=document.getElementById('stick-panel');
      const a=document.querySelector('#page-play #action-zone')||document.querySelector('#page-play .acts');
      if(!p||!a)return{found:false};const x=p.getBoundingClientRect(),y=a.getBoundingClientRect();
      return{found:true,overlap:!(x.right<=y.left||y.right<=x.left||x.bottom<=y.top||y.bottom<=x.top),
        panel:[Math.round(x.left),Math.round(x.top),Math.round(x.right),Math.round(x.bottom)],
        act:[Math.round(y.left),Math.round(y.top),Math.round(y.right),Math.round(y.bottom)]}}""")
    ok('%s ★ 表情面板与操作栏几何零重叠（v121c 口径）'%label,
       ov.get('found') and not ov.get('overlap'),str(ov))
    ok('%s ★ 交流浮层层级记录'%label,
       z['stick'] is not None and int(z['stick'])>=90,str(z))
    real=[e for e in errs if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
    ok('%s ★ 0 个 JS 异常'%label,len(real)==0,str(real[:2])[:150])
    ctx.close()

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    run(br,390,844,'竖屏 force-land')
    run(br,844,390,'正常横屏')
    br.close()
print('\n=== v121 第十三轮C 牌桌交流遮挡专项: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
