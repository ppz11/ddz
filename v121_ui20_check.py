# -*- coding: utf-8 -*-
"""v121c · 三修真 Chromium 验收（第二版：修正测试构造与判据）
  A 出牌：真实 .pc 克隆 12 张，v121d 起为每张露 30%（压 70%），左上角点数区零遮挡
  B 倒计时：同回合内严格递减；换回合才重置 30；状态刷新不回跳；与「剩 N 张」分开
  C 表情面板：2 行 × 4 列、格子比例贴合表情、与操作栏几何零重叠、点击零穿透
真服务 + 真 WS + 真牌桌，四档 CSS 等效视口。
"""
from playwright.sync_api import sync_playwright
import os, time, sys

B = os.environ.get('V121_URL', 'http://127.0.0.1:18888').rstrip('/')
URL = B + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:230]) if x else ''), flush=True)

def enter_table(pg):
    pg.goto(URL, wait_until='domcontentloaded'); pg.wait_for_timeout(1500)
    try: pg.click('#lg-go', timeout=5000); pg.wait_for_timeout(800)
    except Exception: pass
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    end = time.time() + 75
    while time.time() < end:
        pg.evaluate("""()=>{document.querySelectorAll('#modal-root .modal').forEach(m=>m.remove())}""")
        st = pg.evaluate("()=>{const s=Game.state;return s?{p:s.phase,t:s.turn,seat:Game.seat}:null}")
        if st and st['p'] == 'play': break
        if st and st['p'] == 'bid': pg.evaluate("()=>{const s=Game.state;if(s&&s.bidTurn===Game.seat)Game.bid({type:'bid',score:1})}")
        if st and st['p'] == 'double': pg.evaluate("()=>Net.send({t:'game:double',yes:false})")
        pg.wait_for_timeout(200)
    pg.evaluate("""()=>{const r=document.getElementById('rest-view');if(r)r.remove();
      document.querySelectorAll('#modal-root .modal').forEach(m=>m.remove())}""")
    pg.wait_for_timeout(350)
    return pg.evaluate("()=>{const s=Game.state;return s?s.phase:'none'}")

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome',
                            args=['--no-sandbox', '--disable-dev-shm-usage'])
    for W, H, tag in [(933, 421, '真机CSS'), (844, 390, '基准横屏'),
                      (1280, 720, '2K横屏'), (2560, 1440, '4K横屏')]:
        print('\n--- 视口 %d×%d (%s) ---' % (W, H, tag), flush=True)
        ctx = br.new_context(viewport={'width': W, 'height': H}, device_scale_factor=1)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        ph = enter_table(pg)
        ok(tag + ' 真进牌桌 play 阶段', ph == 'play', ph)

        # ===== A 出牌叠放：用真实 .pc 克隆，结构与产品完全一致 =====
        a = pg.evaluate("""()=>{
          const src=document.querySelector('#page-play .hand .pc');
          const host=document.querySelector('#played')||document.querySelector('#my-played');
          if(!src||!host)return{err:'no card/host'};
          const box=document.createElement('div');box.className='pmine';
          const row=document.createElement('div');row.className='prow stack';row.id='probe-row';
          row.style.setProperty('--ovr','-0.70');
          for(let i=0;i<12;i++){const c=src.cloneNode(true);c.classList.remove('sel');row.appendChild(c)}
          box.appendChild(row);host.appendChild(box);
          const pcs=[...row.querySelectorAll('.pc')],r0=pcs[0].getBoundingClientRect(),
                r1=pcs[1].getBoundingClientRect(),w=r0.width,gap=r1.left-r0.left;
          // 第 2 张牌左侧 0~25% 宽、整高的 5×3 网格：点数+花色就在这一块
          let hit=0,tot=0;
          for(let dy=1;dy<=3;dy++)for(let dx=1;dx<=5;dx++){
            const x=r1.left+w*(dx/24),y=r1.top+r1.height*(dy/4);
            const h=document.elementFromPoint(x,y);tot++;
            if(h&&(h===pcs[1]||pcs[1].contains(h)))hit++}
          const cs=getComputedStyle(row);
          const res={w:Math.round(w),gap:Math.round(gap),expose:Math.round(gap/w*1000)/10,
            hit:hit,tot:tot,flexWrap:cs.flexWrap,overflowX:getComputedStyle(row).overflowX,
            ml:getComputedStyle(pcs[1]).marginLeft,n:pcs.length};
          row.remove();box.remove();return res}""")
        # v121d：用户改定为「重叠 70% / 露 30%」，判据同步改为 25~40%
        ok(tag + ' A1 每张露出 25~40%（压 70%）', 25 <= a.get('expose', 0) <= 40, a)
        ok(tag + ' A2 左上角点数花色区 15/15 点命中本张牌', a.get('hit') == a.get('tot') and a.get('tot') > 0, a)
        ok(tag + ' A3 横向一行不换行', a.get('flexWrap') == 'nowrap', a.get('flexWrap'))
        ok(tag + ' A4 牌多可横向滑动，不靠压紧', a.get('overflowX') in ('auto', 'scroll'), a.get('overflowX'))

        # ===== B 倒计时：按 (gid,turn) 分组，同回合必须严格递减 =====
        samples = []
        for i in range(6):
            samples.append(pg.evaluate("""()=>{const e=document.querySelector('#page-play .clock b');
              const s=Game.state;return {v:e?e.textContent:null,turn:s?s.turn:-1,gid:Game.gid||''}}"""))
            pg.wait_for_timeout(430)
        nums = []
        for s in samples:
            try: nums.append(int(s['v']))
            except Exception: nums.append(None)
        ok(tag + ' B1 圆圈里是真数字 1..30', all(x is not None and 1 <= x <= 30 for x in nums), [s['v'] for s in samples])
        # 同 (gid,turn) 连续段内：不回跳、且至少递减一次
        groups, cur = [], [samples[0]]
        for s in samples[1:]:
            if s['gid'] == cur[-1]['gid'] and s['turn'] == cur[-1]['turn']: cur.append(s)
            else: groups.append(cur); cur = [s]
        groups.append(cur)
        bad, sawDec = [], False
        for g in groups:
            v = []
            for s in g:
                try: v.append(int(s['v']))
                except Exception: v.append(None)
            for j in range(1, len(v)):
                if v[j] is None or v[j-1] is None: continue
                if v[j] > v[j-1]: bad.append((v[j-1], v[j]))
                if v[j] < v[j-1]: sawDec = True
        ok(tag + ' B2 同回合严格递减、无回跳', len(bad) == 0 and sawDec,
           {'vals': [s['v'] for s in samples], 'turns': [s['turn'] for s in samples], 'bad': bad, 'sawDec': sawDec})
        # 同回合制造一次状态刷新 + resize，数字不回跳；换回合/换局的重置属正常
        before = pg.evaluate("""()=>{const e=document.querySelector('#page-play .clock b');
          const s=Game.state;return {v:e?e.textContent:null,turn:s?s.turn:-1,gid:Game.gid||''}}""")
        pg.evaluate("""()=>{try{window.dispatchEvent(new Event('resize'))}catch(e){}}""")
        pg.wait_for_timeout(250)
        after = pg.evaluate("""()=>{const e=document.querySelector('#page-play .clock b');
          const s=Game.state;return {v:e?e.textContent:null,turn:s?s.turn:-1,gid:Game.gid||''}}""")
        same_turn = (before['turn'] == after['turn'] and before['gid'] == after['gid'])
        try: nb, na = int(before['v']), int(after['v'])
        except Exception: nb, na = None, None
        ok(tag + ' B3 同回合 resize 后不回到 30',
           (not same_turn) or (nb is not None and na is not None and na <= nb),
           {'same_turn': same_turn, 'before': before, 'after': after})
        # 与「剩 N 张」分开
        sp = pg.evaluate("""()=>{const cv=document.querySelector('#page-play .cnt .cv'),
            ck=document.querySelector('#page-play .clock');
            if(!cv||!ck)return{found:false};
            const a=cv.getBoundingClientRect(),b=ck.getBoundingClientRect();
            return{found:true,gap:Math.round(b.left-a.right),
              overlap:!(b.left>=a.right||a.left>=b.right||b.top>=a.bottom||a.top>=b.bottom)}}""")
        ok(tag + ' B4 秒数圆圈与剩张数不重叠', (not sp.get('found')) or (not sp.get('overlap')), sp)

        # ===== C 表情面板 2×4 =====
        pg.evaluate("()=>{const b=document.getElementById('btn-table-stick');if(b)b.click()}")
        pg.wait_for_timeout(320)
        c = pg.evaluate("""()=>{
          const p=document.getElementById('stick-panel');if(!p)return{found:false};
          const g=p.querySelector('.sp-grid'),cells=[...g.querySelectorAll('.sp-i,.sp-e')];
          const cs=getComputedStyle(g),pr=p.getBoundingClientRect(),gr=g.getBoundingClientRect();
          const act=document.querySelector('#page-play #action-zone')||
                    document.querySelector('#page-play .acts');
          const ar=act?act.getBoundingClientRect():null;
          const col=cs.gridTemplateColumns.split(' ').filter(x=>x.trim()).length;
          const c0=cells[0]?cells[0].getBoundingClientRect():null;
          const c4=cells[4]?cells[4].getBoundingClientRect():null;
          const ratio=c0?(c0.height/c0.width):0;
          let vis=0;for(const e of cells){const r=e.getBoundingClientRect();
            const cx=r.left+r.width/2,cy=r.top+r.height/2;
            if(cx>=gr.left-1&&cx<=gr.right+1&&cy>=gr.top-1&&cy<=gr.bottom+1)vis++}
          let hitAct=false;
          if(ar)hitAct=!(pr.right<=ar.left||ar.right<=pr.left||pr.bottom<=ar.top||ar.bottom<=pr.top);
          return{found:true,col:col,cellW:c0?Math.round(c0.width):0,
            cellH:c0?Math.round(c0.height):0,ratio:Math.round(ratio*100)/100,
            cells:cells.length,vis:vis,hasRow2:!!c4&&c4.top>c0.top+2,
            panel:[Math.round(pr.left),Math.round(pr.top),Math.round(pr.right),Math.round(pr.bottom)],
            actRect:ar?[Math.round(ar.left),Math.round(ar.top),Math.round(ar.right),Math.round(ar.bottom)]:null,
            hitAct:hitAct,topInScreen:pr.top>=-1,z:getComputedStyle(p).zIndex}}""")
        ok(tag + ' C1 表情面板打开', bool(c.get('found')), c)
        if c.get('found'):
            ok(tag + ' C2 网格 4 列', c.get('col') == 4, c.get('col'))
            ok(tag + ' C3 两行都有格子（第 5 个在第二行）', bool(c.get('hasRow2')))
            ok(tag + ' C4 一屏可见 8 个（2 行 × 4 列）', c.get('vis') == 8, c.get('vis'))
            r = c.get('ratio', 0)
            ok(tag + ' C5 格子比例 0.85~1.25（不扁不窄）', 0.85 <= r <= 1.25, r)
            ok(tag + ' C6 面板与操作栏几何零重叠', not c.get('hitAct'), [c.get('panel'), c.get('actRect')])
            ok(tag + ' C7 面板顶不出屏', bool(c.get('topInScreen')), c.get('panel'))
            pen = pg.evaluate("""()=>{const cells=[...document.querySelectorAll('#stick-panel .sp-grid .sp-i,#stick-panel .sp-grid .sp-e')];
              let bad=[];for(let i=0;i<Math.min(8,cells.length);i++){const e=cells[i],a=e.getBoundingClientRect();
                const h=document.elementFromPoint(a.left+a.width/2,a.top+a.height/2);
                if(!h||!(h===e||e.contains(h)))bad.push(i+1)}
              return{bad:bad,n:Math.min(8,cells.length)}}""")
            ok(tag + ' C8 前 8 格点击全部零穿透', len(pen.get('bad', [])) == 0, pen)

        ok(tag + ' 无 JS 异常', len(errs) == 0, errs[:3])
        ctx.close()
    br.close()

print('\n===== 汇总：PASS %d / FAIL %d =====' % (len(P), len(F)))
for x in F: print('  FAIL:', x)
sys.exit(1 if F else 0)
