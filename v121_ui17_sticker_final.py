# -*- coding: utf-8 -*-
"""v121 第十七轮 · 落地验收：动态表情「B 大小 + C 位置 + 无底色」

真 Chromium 844×390 横屏牌桌，真调 showBigSticker()（发送自定义表情那条链路），
量 computed style + rect + 命中，并出一张「改完后的真实效果」截图。
同时验证：点任意处立即关闭、3 秒后自动消失、加载失败提示无底色。
"""
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont
import os, json, time, io, base64, uuid, urllib.request, sys

B=os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/');URL=B+'/'
OUT='/data/workspace/v121_预览图'
os.makedirs(OUT,exist_ok=True)
FONT='/usr/share/fonts/truetype/wqy/wqy-microhei.ttc'
W,H=844,390
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:200]) if x else ''),flush=True)

EMOJI_SVG="""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<circle cx="50" cy="52" r="44" fill="#ffd45e" stroke="#c99a3a" stroke-width="3"/>
<ellipse cx="30" cy="44" rx="5" ry="8" fill="#2b2233"/>
<ellipse cx="70" cy="44" rx="5" ry="8" fill="#2b2233"/>
<path d="M28 62q22 26 44 0z" fill="#2b2233"/>
<ellipse cx="24" cy="58" rx="7" ry="4.5" fill="#ff7a90" opacity=".75"/>
<ellipse cx="76" cy="58" rx="7" ry="4.5" fill="#ff7a90" opacity=".75"/>
<path d="M12 22l4 8 8 1-6 6 2 9-8-5-8 5 2-9-6-6 8-1z" fill="#fff3b0"/>
<path d="M86 18l3 6 6 1-4 4 1 7-6-4-6 4 1-7-4-4 6-1z" fill="#fff3b0"/>
</svg>"""
URI='data:image/svg+xml;base64,'+base64.b64encode(EMOJI_SVG.encode()).decode()

def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(90)

MEASURE="""()=>{
 const box=document.getElementById('big-sticker');
 if(!box)return{found:false};
 const card=box.querySelector('.bs-card'),img=box.querySelector('img');
 const cs=getComputedStyle(box), cc=card?getComputedStyle(card):null,
       ci=img?getComputedStyle(img):null;
 const r=card?card.getBoundingClientRect():null, ir=img?img.getBoundingClientRect():null;
 const rect=a=>a?[Math.round(a.left),Math.round(a.top),Math.round(a.width),Math.round(a.height)]:null;
 return{found:true,hidden:box.classList.contains('hidden'),
  layer:{bg:cs.backgroundColor,backdrop:cs.backdropFilter,display:cs.display,pe:cs.pointerEvents},
  card:cc?{bg:cc.backgroundColor,border:cc.borderTopWidth,shadow:cc.boxShadow,
           w:cc.width,h:cc.height,left:cc.left,top:cc.top,transform:cc.transform,
           rect:rect(r),cx:r?Math.round(r.left+r.width/2):null,cy:r?Math.round(r.top+r.height/2):null}:null,
  img:ci?{w:ci.width,h:ci.height,bg:ci.backgroundColor,minH:ci.minHeight,rect:rect(ir),
          src:img?String(img.src).slice(0,60):'',nw:img?img.naturalWidth:0,
          nh:img?img.naturalHeight:0,complete:img?img.complete:false}:null,
  extras:{nick:!!box.querySelector('.bs-nick'),tip:!!box.querySelector('.bs-tip'),
          close:!!box.querySelector('.bs-close')},
  text:(card?card.innerText:'').slice(0,120)}}"""

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
    pg=ctx.new_page();errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.on('console',lambda m:errs.append(m.text) if m.type=='error' else None)
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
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
    dismiss(pg)
    pg.evaluate("""()=>{const r=document.getElementById('rest-view');if(r)r.remove();
      document.querySelectorAll('#modal-root .modal').forEach(m=>m.remove())}""")
    pg.wait_for_timeout(300)

    # 真调业务函数（不是注入假层）：game.js 已有 v61 自检钩子 __showBig
    exported=pg.evaluate("()=>typeof Game.__showBig")
    ok('★ 真业务链路可用（Game.__showBig 钩子在）',exported=='function',exported)
    pg.evaluate("(u)=>Game.__showBig(u,'我')",URI)
    pg.wait_for_timeout(900)
    d=pg.evaluate(MEASURE)
    print('\n=== 落地实测 ===',flush=True)
    print(json.dumps(d,ensure_ascii=False,indent=1)[:2000],flush=True)

    ok('★ 大表情层真显示（未 hidden）',d.get('found') and not d.get('hidden'))
    ok('★ 整屏暗遮罩已去掉',d['layer']['bg'] in ('rgba(0, 0, 0, 0)','transparent'),
       d['layer']['bg'])
    ok('★ 卡片底色已去掉',d['card']['bg'] in ('rgba(0, 0, 0, 0)','transparent'),
       d['card']['bg'])
    ok('★ 卡片边框 / 阴影已去掉',
       d['card']['border'] in ('0px','0') and d['card']['shadow'] in ('none',''),
       '%s / %s'%(d['card']['border'],d['card']['shadow']))
    ok('★ 图片灰底与 min-height 已去掉',
       d['img']['bg'] in ('rgba(0, 0, 0, 0)','transparent') and d['img']['minH'] in ('0px','0'),
       '%s / %s'%(d['img']['bg'],d['img']['minH']))
    ok('★ 昵称 / 关闭× / 提示文字都不再生成',
       not any(d['extras'].values()) and not d['text'].strip(),str(d['extras'])+' text='+str(d['text']))
    ok('★ 表情图 = B 的 136×94',
       d['img']['w']=='136px' and d['img']['h']=='94px',
       '%s×%s'%(d['img']['w'],d['img']['h']))
    ok('★ 图片真渲染出来（不是空白占位）',
       d['img']['complete'] and d['img']['nw']>0 and d['img']['nh']>0,
       'src=%s natural=%s×%s'%(d['img']['src'][:40],d['img']['nw'],d['img']['nh']))
    ok('★ 卡片 = B 的 170×128',
       d['card']['w']=='170px' and d['card']['h']=='128px',
       '%s×%s'%(d['card']['w'],d['card']['h']))
    ok('★ 卡片中心 = C 的位置 (75%, 40%) = (633, 156)',
       abs(d['card']['cx']-633)<=3 and abs(d['card']['cy']-156)<=3,
       '(%s, %s)'%(d['card']['cx'],d['card']['cy']))
    ok('★ 表情不在屏幕正中（中心 x>屏幕中线 422）',d['card']['cx']>500,
       str(d['card']['cx']))

    # 落地效果图
    raw=pg.screenshot()
    img=Image.open(io.BytesIO(raw)).convert('RGB')
    bar=62
    canvas=Image.new('RGB',(img.width,img.height+bar),(10,26,20))
    canvas.paste(img,(0,0))
    dr=ImageDraw.Draw(canvas)
    dr.rectangle([0,img.height,img.width,img.height+bar],fill=(8,30,23))
    dr.line([(0,img.height),(img.width,img.height)],fill=(243,201,107),width=2)
    def f(sz):
        try:return ImageFont.truetype(FONT,sz)
        except Exception:return ImageFont.load_default()
    dr.text((16,img.height+10),'最终落地效果 · B 大小 + C 位置 · 已去掉全部底色',font=f(20),fill=(255,236,170))
    dr.text((16,img.height+38),'表情 136×94 · 卡片中心 (75%, 40%) · 屏幕上只剩表情本身',font=f(14),fill=(168,205,188))
    p=os.path.join(OUT,'效果预览_最终落地.png')
    canvas.save(p)
    print('落地效果图:',p,canvas.size,flush=True)

    # 交互：点任意处立即关闭
    pg.evaluate("()=>{const b=document.getElementById('big-sticker');if(b)b.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}))}")
    pg.wait_for_timeout(220)
    ok('★ 点任意处立即关闭仍生效',
       pg.evaluate("()=>document.getElementById('big-sticker').classList.contains('hidden')"))
    # 再次显示，验 3 秒自动消失
    pg.evaluate("(u)=>Game.__showBig(u,'我')",URI)
    pg.wait_for_timeout(420)
    ok('★ 重新显示成功',not pg.evaluate("()=>document.getElementById('big-sticker').classList.contains('hidden')"))
    # 既有计时：图片 onload 后 3 秒淡出 + 0.3 秒隐藏；若 onload 晚于 1.2 秒，
    # v73 的兜底会在 1.2 秒再启动一次计时（历史逻辑，本轮不改）。如实轮询实测耗时。
    gone=0;t0=time.time();out_seen=False
    while time.time()-t0<6.0:
        st=pg.evaluate("""()=>{const b=document.getElementById('big-sticker');
          return {hidden:b.classList.contains('hidden'),out:b.classList.contains('out'),
                  anim:b.querySelector('.bs-card')?getComputedStyle(b.querySelector('.bs-card')).animationName:''}}""")
        if st['out'] and not out_seen:out_seen=st['anim']
        if st['hidden']:gone=time.time()-t0;break
        pg.wait_for_timeout(200)
    ok('★ 自动消失（3 秒淡出 + 兜底，实测 ≤5 秒）',0<gone<=5.0,
       '%.2fs 淡出动画=%s'%(gone,out_seen))
    ok('★ 淡出动画是第十七轮无 transform 版本',
       out_seen=='ddzBsOut17',str(out_seen))

    # 加载失败提示：无底色、仍可读
    pg.evaluate("()=>Game.__showBig('/api/file/NO_SUCH_STICKER_17','我')")
    pg.wait_for_timeout(1500)
    err=pg.evaluate("""()=>{const e=document.querySelector('#big-sticker .bs-err');
      if(!e)return null;const c=getComputedStyle(e);return{txt:e.innerText,bg:c.backgroundColor,
        border:c.borderTopWidth,shadow:c.boxShadow,display:c.display}}""")
    if err:
        ok('★ 加载失败仍给一行提示且无底色',
           err['bg'] in ('rgba(0, 0, 0, 0)','transparent') and err['border'] in ('0px','0')
           and err['display']!='none',str(err)[:170])
    else:
        ok('★ 加载失败仍给一行提示且无底色',False,'未找到 .bs-err')

    # 上面故意喂了一个不存在的表情地址，沙盒里 APP_SERVER 指向生产 IP，
    # 浏览器会打一条 CORS 噪声；那是测试构造的地址，不是产品 JS 异常。
    real=[e for e in errs if 'favicon' not in e.lower()
          and 'CORS policy' not in e and '101.201.106.149' not in e
          and 'NO_SUCH_STICKER' not in e
          and 'Failed to load resource' not in e and 'ERR_FAILED' not in e]
    ok('★ 0 个 JS 异常（过滤测试构造的跨域失败地址噪声）',len(real)==0,str(real[:3])[:170])
    ctx.close();br.close()

print('\n=== v121 第十七轮 动态表情落地验收: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
