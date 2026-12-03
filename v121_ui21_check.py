# -*- coding: utf-8 -*-
"""v121d · 两修真 Chromium 验收
  A 出牌：压 70% / 露 30% 的紧凑叠牌；每张牌左上角「点数 + 花色」仍完整可见
          （含一次出 20 张的 tiny 卡场景），不换行、超宽横滑
  B 表情面板：仍两行四列、零穿透；整体较 v121c 下移 8 CSS px，且仍不碰操作栏
真服务 + 真 WS + 真牌桌，四档 CSS 等效视口。
"""
from playwright.sync_api import sync_playwright
import os, time, sys
B=os.environ.get('V121_URL','http://127.0.0.1:18888').rstrip('/');URL=B+'/'
P,F=[],[]
def ok(n,c,x=''):
 (P if c else F).append(n)
 print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:240]) if x else ''),flush=True)
def enter(pg):
 pg.goto(URL,wait_until='domcontentloaded');pg.wait_for_timeout(1500)
 try:pg.click('#lg-go',timeout=5000);pg.wait_for_timeout(800)
 except:pass
 pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
 end=time.time()+75
 while time.time()<end:
  pg.evaluate("()=>{document.querySelectorAll('#modal-root .modal').forEach(m=>m.remove())}")
  st=pg.evaluate("()=>{const s=Game.state;return s?{p:s.phase}:null}")
  if st and st['p']=='play':break
  if st and st['p']=='bid':pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
  if st and st['p']=='double':pg.evaluate("()=>Net.send({t:'game:double',yes:false})")
  pg.wait_for_timeout(200)
 pg.evaluate("()=>{const r=document.getElementById('rest-view');if(r)r.remove();document.querySelectorAll('#modal-root .modal').forEach(m=>m.remove())}")
 pg.wait_for_timeout(350)
 return pg.evaluate("()=>{const s=Game.state;return s?s.phase:'none'}")

PROBE="""(o)=>{
 // 必须取「非 joker」牌：joker 用 .jk-corner 渲染，根本没有 .rk/.su 元素。
 // 上一版探针随机克隆到 joker，2K/4K 上假报「点数/花色不存在」。
 let src=document.querySelector('#page-play .hand .pc:not(.joker)');
 if(!src){src=document.createElement('div');src.className='pc mini';
   src.innerHTML='<span class="rk">6</span><span class="su">♠</span>'}
 const host=document.querySelector('#played')||document.querySelector('#my-played');
 if(!host)return{err:'no host'};
 const box=document.createElement('div');box.className='pmine';
 const row=document.createElement('div');row.className='prow stack';row.id='probe-row';
 row.style.setProperty('--ovr','-0.70');
 // tiny 卡模拟「一次出 20 张」的真实尺寸类
 for(let i=0;i<o.n;i++){const c=src.cloneNode(true);c.classList.remove('sel','mini','tiny');
   if(o.tiny)c.classList.add('tiny');else c.classList.add('mini');row.appendChild(c)}
 box.appendChild(row);host.appendChild(box);
 const pcs=[...row.querySelectorAll('.pc')],r0=pcs[0].getBoundingClientRect(),r1=pcs[1].getBoundingClientRect();
 const w=r0.width,gap=r1.left-r0.left,expose=gap;
 // 第 2 张牌的「点数 + 花色」必须完整落在露出区，且 display 不是 none
 function vis(sel){const e=pcs[1].querySelector(sel);if(!e)return{found:false};
   const a=e.getBoundingClientRect(),cs=getComputedStyle(e);
   const left=a.left-r1.left;
   return{found:true,left:Math.round(left),w:Math.round(a.width),
     fullyVisible:cs.display!=='none'&&left>=0&&(left+a.width)<=expose+0.6,
     display:cs.display,fs:cs.fontSize}}
 const rk=vis('.rk'),su=vis('.su');
 // 露出区网格命中（确认露出部分真属于本张牌，没被前一张浮层盖）
 let hit=0,tot=0;
 for(let dy=1;dy<=3;dy++)for(let dx=1;dx<=3;dx++){
   const x=r1.left+expose*(dx/4),y=r1.top+r1.height*(dy/4);
   const h=document.elementFromPoint(x,y);tot++;
   if(h&&(h===pcs[1]||pcs[1].contains(h)))hit++}
 const cs=getComputedStyle(row);
 const res={n:o.n,tiny:o.tiny,w:Math.round(w),gap:Math.round(gap),
   exposePct:Math.round(gap/w*1000)/10,rk:rk,su:su,hit:hit,tot:tot,
   flexWrap:cs.flexWrap,overflowX:getComputedStyle(row).overflowX,ml:getComputedStyle(pcs[1]).marginLeft};
 row.remove();box.remove();return res}"""

with sync_playwright() as pw:
 br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--disable-dev-shm-usage'])
 for W,H,tag in [(933,421,'真机CSS'),(844,390,'基准横屏'),(1280,720,'2K横屏'),(2560,1440,'4K横屏')]:
  print('\n--- %d×%d (%s) ---'%(W,H,tag),flush=True)
  ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
  pg=ctx.new_page();errs=[]
  pg.on('pageerror',lambda e:errs.append(str(e)))
  pg.on('console',lambda m:errs.append(m.text) if m.type=='error' else None)
  ok(tag+' 真进牌桌 play',enter(pg)=='play')

  for n,tiny,label in [(12,False,'12张 mini'),(20,True,'20张 tiny')]:
   a=pg.evaluate(PROBE,{'n':n,'tiny':tiny})
   ok(tag+' A1 %s 紧凑叠放：露出 25~40%%'%(label),25<=a.get('exposePct',0)<=40,a)
   ok(tag+' A2 %s 点数 .rk 完整在露出区且可见'%label,
      a['rk'].get('found') and a['rk'].get('fullyVisible'),a['rk'])
   ok(tag+' A3 %s 花色 .su 完整在露出区且可见'%label,
      a['su'].get('found') and a['su'].get('fullyVisible'),a['su'])
   ok(tag+' A4 %s 露出区 9/9 点命中本张牌'%label,a.get('hit')==a.get('tot') and a.get('tot')>0,[a.get('hit'),a.get('tot')])
   ok(tag+' A5 %s 不换行 + 可横滑'%label,a.get('flexWrap')=='nowrap' and a.get('overflowX') in ('auto','scroll'),[a.get('flexWrap'),a.get('overflowX')])

  # 倒计时仍真走秒（防回归）
  vals=[]
  for i in range(5):
   vals.append(pg.evaluate("()=>{const e=document.querySelector('#page-play .clock b');return e?e.textContent:null}"))
   pg.wait_for_timeout(460)
  try:nums=[int(v) for v in vals]
  except:nums=[]
  ok(tag+' B1 倒计时仍严格递减',len(nums)==5 and all(nums[i]<=nums[i-1] for i in range(1,5)) and nums[0]>nums[-1],vals)

  # joker 牌没有 .rk/.su，靠左上角 .jk-corner 认牌；紧凑叠放下也必须落在露出区
  jk=pg.evaluate("""()=>{const src=document.querySelector('#page-play .hand .pc.joker');
   const host=document.querySelector('#played');if(!src||!host)return{skip:true};
   const box=document.createElement('div');box.className='pmine';
   const row=document.createElement('div');row.className='prow stack';row.style.setProperty('--ovr','-0.70');
   for(let i=0;i<8;i++){const c=src.cloneNode(true);c.classList.remove('sel');row.appendChild(c)}
   box.appendChild(row);host.appendChild(box);
   const pcs=[...row.querySelectorAll('.pc')],r1=pcs[1].getBoundingClientRect(),r0=pcs[0].getBoundingClientRect();
   const expose=r1.left-r0.left;
   const cor=pcs[1].querySelector('.jk-corner');
   const a=cor?cor.getBoundingClientRect():null;
   const res={skip:false,expose:Math.round(expose),
     cornerLeft:a?Math.round(a.left-r1.left):null,cornerW:a?Math.round(a.width):null,
     fullyVisible:!!a&&(a.left-r1.left)>=0&&(a.left-r1.left+a.width)<=expose+0.6,
     text:cor?cor.textContent:null};
   row.remove();box.remove();return res}""")
  ok(tag+' B2 joker 角标在露出区可见（或本局无王跳过）',
     jk.get('skip') or jk.get('fullyVisible'),jk)

  # 表情面板：下移 8px 且仍零重叠
  pg.evaluate("()=>{const b=document.getElementById('btn-table-stick');if(b)b.click()}")
  pg.wait_for_timeout(320)
  c=pg.evaluate("""()=>{const p=document.getElementById('stick-panel');if(!p)return{found:false};
   const g=p.querySelector('.sp-grid'),cells=[...g.querySelectorAll('.sp-i,.sp-e')],cs=getComputedStyle(g);
   const pr=p.getBoundingClientRect(),gr=g.getBoundingClientRect();
   const act=document.querySelector('#page-play #action-zone')||document.querySelector('#page-play .acts');
   const ar=act?act.getBoundingClientRect():null;
   const col=cs.gridTemplateColumns.split(' ').filter(x=>x.trim()).length;
   const c0=cells[0]?cells[0].getBoundingClientRect():null,c4=cells[4]?cells[4].getBoundingClientRect():null;
   let vis=0;for(const e of cells){const r=e.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;
    if(cx>=gr.left-1&&cx<=gr.right+1&&cy>=gr.top-1&&cy<=gr.bottom+1)vis++}
   let hitAct=false;if(ar)hitAct=!(pr.right<=ar.left||ar.right<=pr.left||pr.bottom<=ar.top||ar.bottom<=pr.top);
   let bad=[];for(let i=0;i<Math.min(8,cells.length);i++){const e=cells[i],r=e.getBoundingClientRect();
    const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if(!h||!(h===e||e.contains(h)))bad.push(i+1)}
   // 用户诉求是「不穿透到下面的按钮」：按钮矩形才是判据主体，
   // #action-zone 上沿含空白 padding 且随按钮数量在 189~194 间抖动，只作余量记录。
   const bs=[...document.querySelectorAll('#page-play #action-zone .btn,#page-play .acts .btn')];
   let hitBtn=false,btnTop=null;
   if(bs.length){btnTop=Math.round(Math.min(...bs.map(b=>b.getBoundingClientRect().top)));
    for(const b of bs){const q=b.getBoundingClientRect();
      if(!(pr.right<=q.left||q.right<=pr.left||pr.bottom<=q.top||q.bottom<=pr.top)){hitBtn=true;break}}}
   return{found:true,col:col,vis:vis,hasRow2:!!c4&&c4.top>c0.top+2,hitBtn:hitBtn,btnTop:btnTop,
    ratio:c0?Math.round(c0.height/c0.width*100)/100:0,
    top:Math.round(pr.top),bottom:Math.round(pr.bottom),actTop:ar?Math.round(ar.top):null,
    hitAct:hitAct,bad:bad,csTop:getComputedStyle(p).top}}""")
  ok(tag+' C1 表情面板 4 列 2 行 / 可见 8 格',c.get('found') and c.get('col')==4 and c.get('vis')==8 and c.get('hasRow2'),c)
  ok(tag+' C2 格子比例 0.85~1.25',0.85<=c.get('ratio',0)<=1.25,c.get('ratio'))
  # 843 档 v121c 基准 top=0，下移 8 后就是 8；不能写死 12
  ok(tag+' C3 面板顶较 v121c 下移 8px（top ≥ 8）',c.get('found') and c.get('top')>=8,{'top':c.get('top'),'csTop':c.get('csTop')})
  gapPx=(c.get('actTop') or 0)-(c.get('bottom') or 0)
  ok(tag+' C4 下移后仍与三颗按钮零重叠',
     c.get('found') and not c.get('hitBtn'),
     {'bottom':c.get('bottom'),'btnTop':c.get('btnTop'),'hitBtn':c.get('hitBtn')})
  ok(tag+' C4b 与操作栏容器上沿留 ≥4px 余量',
     c.get('found') and gapPx>=4,
     {'bottom':c.get('bottom'),'actTop':c.get('actTop'),'gapPx':gapPx})
  ok(tag+' C5 前 8 格点击零穿透',len(c.get('bad',[]))==0,c.get('bad'))
  ok(tag+' 无 JS 异常',len(errs)==0,errs[:3])
  ctx.close()
 br.close()
print('\n===== 汇总：PASS %d / FAIL %d ====='%(len(P),len(F)))
for x in F:print('  FAIL:',x)
sys.exit(1 if F else 0)
