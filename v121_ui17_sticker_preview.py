# -*- coding: utf-8 -*-
"""v121 第十七轮 · 牌桌动态表情「大小 / 位置」效果预览图生成

只出图，不改任何产品代码（用户明确「选完再改」）。
背景是真实横屏牌桌（844×390 真建房推进到打牌阶段）的截图；
表情卡片用与线上 #big-sticker 同款 bs-card 结构 + 内置动态表情 SVG，
按 4 组参数注入，逐张截图并用 PIL 加中文参数标注。
"""
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont
import os, time, json, urllib.request, uuid, io, base64

B = os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/')
URL = B+'/'
OUT = '/data/workspace/v121_预览图'
os.makedirs(OUT,exist_ok=True)
FONT = '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc'
W,H = 844,390

# 与线上 Stickers.svgOf('laugh') 同款：大笑动态表情（用 data URI 保证截图稳定）
EMOJI_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<circle cx="50" cy="52" r="44" fill="#ffd45e" stroke="#c99a3a" stroke-width="3"/>
<ellipse cx="30" cy="44" rx="5" ry="8" fill="#2b2233"/>
<ellipse cx="70" cy="44" rx="5" ry="8" fill="#2b2233"/>
<path d="M28 62q22 26 44 0z" fill="#2b2233"/>
<ellipse cx="24" cy="58" rx="7" ry="4.5" fill="#ff7a90" opacity=".75"/>
<ellipse cx="76" cy="58" rx="7" ry="4.5" fill="#ff7a90" opacity=".75"/>
<path d="M12 22l4 8 8 1-6 6 2 9-8-5-8 5 2-9-6-6 8-1z" fill="#fff3b0"/>
<path d="M86 18l3 6 6 1-4 4 1 7-6-4-6 4 1-7-4-4 6-1z" fill="#fff3b0"/>
</svg>"""
EMOJI_URI = 'data:image/svg+xml;base64,'+base64.b64encode(EMOJI_SVG.encode()).decode()

# 4 组参数：现状 + 3 个候选项
# cx/cy 为卡片中心在屏幕上的百分比；cw/ch 卡片尺寸；iw/ih 表情图尺寸
OPTS = [
  dict(key='现状', title='现状（对照）', cw=700, ch=286, iw=640, ih=230, cx=50, cy=50,
       note='太大 · 屏幕正中 · 盖住牌桌', badge='现状'),
  dict(key='A', title='选项 A · 中号 / 右半部正中', cw=240, ch=180, iw=200, ih=140, cx=75, cy=50,
       note='卡片 240×180 · 表情 200×140 · 中心 (75%, 50%)', badge='A'),
  dict(key='B', title='选项 B · 小号 / 右半部正中', cw=170, ch=128, iw=136, ih=94, cx=75, cy=50,
       note='卡片 170×128 · 表情 136×94 · 中心 (75%, 50%)', badge='B'),
  dict(key='C', title='选项 C · 中号 / 右半部偏上', cw=240, ch=180, iw=200, ih=140, cx=75, cy=40,
       note='卡片 240×180 · 表情 200×140 · 中心 (75%, 40%)', badge='C'),
]

def reg(tag):
    d=json.dumps({'device':'pv17-'+tag+'-'+uuid.uuid4().hex[:5]}).encode()
    r=urllib.request.Request(B+'/api/register',data=d,headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(r,timeout=10) as f:return json.loads(f.read())

def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(90)

INJECT = """(o)=>{
  const old=document.getElementById('preview-layer'); if(old) old.remove();
  const st=document.createElement('style'); st.id='preview-css';
  st.textContent=`
    #preview-layer{position:fixed!important;inset:0!important;z-index:99999!important;
      pointer-events:none!important;background:rgba(2,14,10,.18)!important}
    #preview-layer .bs-card{position:absolute!important;left:${o.cx}%!important;top:${o.cy}%!important;
      transform:translate(-50%,-50%)!important;width:${o.cw}px!important;height:${o.ch}px!important;
      background:rgba(4,26,20,.96)!important;border:1px solid rgba(243,201,107,.45)!important;
      border-radius:16px!important;box-shadow:0 16px 40px rgba(0,0,0,.6)!important;
      display:flex!important;flex-direction:column!important;align-items:center!important;
      justify-content:center!important;gap:6px!important;overflow:hidden!important}
    #preview-layer .bs-nick{font-size:11px!important;color:#8fd8b4!important;line-height:1!important}
    #preview-layer img{width:${o.iw}px!important;height:${o.ih}px!important;object-fit:contain!important}
    #preview-layer .bs-tip{font-size:9px!important;color:#cfe8dc!important;line-height:1!important}
    #preview-layer .bs-close{position:absolute!important;top:5px!important;right:7px!important;
      width:18px!important;height:18px!important;line-height:16px!important;border-radius:50%!important;
      text-align:center!important;background:#e94560!important;color:#fff!important;font-size:13px!important}
    #preview-layer .axis{position:absolute!important;inset:0!important;pointer-events:none!important}
    #preview-layer .axis .vline{position:absolute!important;left:50%!important;top:0!important;bottom:0!important;
      width:1px!important;background:rgba(255,255,255,.10)!important;border-left:1px dashed rgba(255,255,255,.18)!important}
    #preview-layer .axis .rline{position:absolute!important;left:75%!important;top:0!important;bottom:0!important;
      width:1px!important;border-left:1px dashed rgba(243,201,107,.55)!important}
    #preview-layer .axis .hline{position:absolute!important;top:50%!important;left:0!important;right:0!important;
      height:1px!important;border-top:1px dashed rgba(255,255,255,.12)!important}
  `;
  document.head.appendChild(st);
  const L=document.createElement('div'); L.id='preview-layer';
  L.innerHTML='<div class="vline"></div><div class="rline"></div><div class="hline"></div>'+
    '<div class="bs-card"><span class="bs-close">×</span><span class="bs-nick">对手 发来动态表情</span>'+
    '<img src="'+o.uri+'" alt=""><span class="bs-tip">点任意处关闭 · 3 秒后自动消失</span></div>';
  document.getElementById('app').appendChild(L);
  return true}"""

def font(sz):
    try:return ImageFont.truetype(FONT,sz)
    except Exception:return ImageFont.load_default()

def annotate(img,opt):
    """在截图下方加一条参数说明带"""
    bar=68
    canvas=Image.new('RGB',(img.width,img.height+bar),(10,26,20))
    canvas.paste(img,(0,0))
    d=ImageDraw.Draw(canvas)
    y=img.height
    d.rectangle([0,y,img.width,y+bar],fill=(8,30,23))
    d.line([(0,y),(img.width,y)],fill=(243,201,107),width=2)
    f1=font(21);f2=font(15)
    d.rectangle([14,y+14,52,y+52],fill=(243,201,107))
    d.text((33,y+33),opt['badge'],font=font(24),fill=(8,30,23),anchor='mm')
    d.text((66,y+12),opt['title'],font=f1,fill=(255,236,170))
    d.text((66,y+40),opt['note'],font=f2,fill=(168,205,188))
    return canvas

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',
        args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
    pg=ctx.new_page()
    pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1600)
    try:pg.click('#lg-go',timeout=5000);pg.wait_for_timeout(850)
    except Exception:pass
    dismiss(pg)
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    for _ in range(50):
        pg.wait_for_timeout(220)
        if pg.evaluate("()=>!!(window.Game&&Game.gid)"):break
    dismiss(pg)
    end=time.time()+75
    while time.time()<end:
        dismiss(pg)
        st=pg.evaluate("()=>{const s=Game.state;return s?{p:s.phase,t:s.turn,seat:Game.seat}:null}")
        if st and st['p']=='play' and st['t']==st['seat']:break
        if st and st['p']=='bid':pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['p']=='double':pg.evaluate("()=>Net.send({t:'game:double',yes:false})")
        pg.wait_for_timeout(200)
    pg.evaluate("""()=>{const r=document.getElementById('rest-view');if(r)r.remove();
      document.querySelectorAll('#modal-root .modal').forEach(m=>m.remove());
      const b=document.getElementById('big-sticker');if(b)b.classList.add('hidden')}""")
    pg.wait_for_timeout(350)
    print('牌桌阶段=',pg.evaluate("()=>Game.state&&Game.state.phase"),flush=True)

    shots=[]
    for o in OPTS:
        o=dict(o);o['uri']=EMOJI_URI
        pg.evaluate(INJECT,o);pg.wait_for_timeout(280)
        raw=pg.screenshot()
        img=Image.open(io.BytesIO(raw)).convert('RGB')
        ann=annotate(img,o)
        p=os.path.join(OUT,'效果预览_%s.png'%o['key'])
        ann.save(p)
        shots.append((o,ann,img))
        print('已出图:',p,ann.size,flush=True)

    # 总览：2×2 拼图，每格带标题
    pad=14; cellw=W; cellh=H+68
    total=Image.new('RGB',(cellw*2+pad*3,cellh*2+pad*3+52),(6,20,15))
    d=ImageDraw.Draw(total)
    d.text((pad,12),'打牌界面 · 动态表情大小与位置  ·  4 组效果对比（真实牌桌截图）',
           font=font(25),fill=(255,236,170))
    for i,(o,ann,img) in enumerate(shots):
        x=pad+(i%2)*(cellw+pad); y=52+pad+(i//2)*(cellh+pad)
        total.paste(ann,(x,y))
        d.rectangle([x,y,x+cellw-1,y+cellh-1],outline=(243,201,107),width=2)
    overview=os.path.join(OUT,'效果预览_总览.png')
    total.save(overview)
    print('总览:',overview,total.size,flush=True)
    ctx.close();br.close()
print('DONE')
