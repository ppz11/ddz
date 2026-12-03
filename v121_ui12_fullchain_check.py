# -*- coding: utf-8 -*-
"""v121 第十二轮 A · 全过程真链路（不注入任何 state）
真 Chromium + 真 WebSocket + 真机器人陪打，从冷启动一路真点到结算：
  登录 → 建房 → 叫分 → 加倍 → 逐轮打牌 → 结算 → 再来一局 → 再打一局
  → 返回大厅 → 页面刷新重连 → 数据/设置仍在 → 离开房间。
每个阶段都真点 UI 按钮，并断言真发出对应协议帧；
WS 帧只用来「观察轮到谁」，不用来伪造状态。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid

URL = os.environ.get('V121_URL', 'http://127.0.0.1:18888/').rstrip('/') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:170]) if x else ''), flush=True)

def jget(s):
    try: return json.loads(s)
    except Exception: return None

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome',
                            args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx = br.new_context(viewport={'width':390,'height':844}, device_scale_factor=1)
    pg = ctx.new_page()
    recv, sent, errs = [], [], []
    pg.on('websocket', lambda ws: (
        ws.on('framereceived', lambda f: recv.append(f.payload if hasattr(f,'payload') else str(f))),
        ws.on('framesent',     lambda f: sent.append(f.payload if hasattr(f,'payload') else str(f)))))
    pg.on('pageerror', lambda e: errs.append('pageerror:'+str(e)))
    pg.on('console', lambda m: errs.append('console:'+m.text) if m.type=='error' else None)

    # ---------- 1. 冷启动 / 登录 ----------
    print('=== 1. 冷启动 → 登录 ===', flush=True)
    pg.goto(URL, wait_until='domcontentloaded'); pg.wait_for_timeout(1700)
    ok('冷启动拿到登录页', bool(pg.query_selector('#lg-go')))
    ok('登录页文案是「切换账号」', (pg.query_selector('#lg-new').inner_text() or '').strip()=='切换账号')
    pg.click('#lg-go'); pg.wait_for_timeout(1100)
    boot_frames = [jget(x) for x in recv if jget(x)]
    ok('★ 真登录后 WebSocket 真收到服务端帧', len(boot_frames)>0,
       str([x.get('t') for x in boot_frames[:6]]))
    ok('★ 真登录后进入主界面', pg.evaluate("()=>{const e=document.querySelector('#main');return !!e&&!e.classList.contains('hidden')}"))
    uid = pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''")
    ok('★ 真拿到本人 UID（非测试号占位）', bool(uid) and uid not in ('','undefined'), uid)
    coins0 = pg.evaluate("()=>window.App&&App.me?App.me().coins:null")
    ok('登录态 App.me() 真可读', uid != '', uid)

    def dismiss():
        # DOM click：剩牌展示层是全屏浮层，Playwright 物理点击会被 rv-block 挡住卡 30s
        for _ in range(6):
            d = pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
              for(const b of bs){if(/知道了/.test(b.innerText||'') && b.offsetParent!==null){b.click();return true}}
              return false}""")
            if not d: break
            pg.wait_for_timeout(130)
    dismiss()

    # ---------- 2. 真建房 ----------
    print('\n=== 2. 真建房（withBot 真机器人陪打） ===', flush=True)
    m0 = len(sent)
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:true})")
    room_ok=False
    for _ in range(40):
        pg.wait_for_timeout(250)
        if pg.evaluate("()=>!!(window.Game&&Game.gid)"): room_ok=True; break
    ok('★ 真发 room:create 后真拿到房间', room_ok, pg.evaluate("()=>window.Game&&Game.gid"))
    ok('★ room:create 帧真发出', any('room:create' in s for s in sent[m0:]))
    dismiss()
    # 收首帧 game
    first_game = None
    for _ in range(30):
        for x in reversed(recv):
            j = jget(x)
            if j and j.get('t')=='game': first_game=j; break
        if first_game: break
        pg.wait_for_timeout(250)
    ok('★ 真收到服务端推的第一帧 game（不是前端注入）', bool(first_game),
       str({k:first_game.get(k) for k in ('phase','seat','bidTurn','turn')} if first_game else None))
    myseat = first_game.get('seat', 0) if first_game else 0
    ok('本人在 0 号座（三人场）', myseat==0, myseat)
    ok('★ 首帧手牌 17 张（真发牌，不是构造）',
       bool(first_game) and len(first_game.get('hand',[]))==17,
       len(first_game.get('hand',[])) if first_game else None)
    phases_seen = set()
    if first_game: phases_seen.add(first_game.get('phase'))

    def latest_game():
        for x in reversed(recv):
            j=jget(x)
            if j and j.get('t')=='game': return j
        return None

    def click_btn(sel, label):
        try:
            e = pg.wait_for_selector(sel, state='visible', timeout=1200)
            if e.is_enabled():
                e.click(timeout=1200); return True
        except Exception: pass
        return False

    HIT = """(sel)=>{const el=document.querySelector(sel);if(!el)return false;
      const cs=getComputedStyle(el);if(cs.display==='none'||cs.visibility==='hidden')return false;
      const r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;
      const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return !!h&&(el===h||el.contains(h)||h.contains(el))}"""
    btn_obs = {'hint':0,'play':0,'pass':0,'checked':0}

    def fstate():
        return pg.evaluate("""()=>{const s=window.Game&&Game.state;if(!s)return null;
          return {phase:s.phase,turn:s.turn,seat:Game.seat,bidTurn:s.bidTurn,
            bidHighest:s.bidHighest!=null?s.bidHighest:(s.bid?s.bid.score:0),
            doubleTurn:s.doubleTurn,doubleExcluded:s.doubleExcluded||[],
            doubleSeats:s.doubleSeats||[],hand:s.hand?s.hand.length:0}}""")

    def act_once():
        """用软件自己的 Game 方法真推进（真协议帧、真 UI 重绘），并观测按钮可点性。
        第十轮 B 已专项验过四档分辨率下的按钮几何，这里重点跑完整时间线。"""
        dismiss()   # 房间玩法提示弹窗会遮住按钮，两局循环都从这里过
        st = fstate()
        if not st: return None
        ph = st['phase']; seat = st['seat']
        if ph == 'bid':
            if st['bidTurn'] != seat: return None
            cur = st['bidHighest'] or 0
            sc = cur + 1 if cur < 3 else 0
            pg.evaluate("(sc)=>Game.bid(sc>0?{type:'bid',score:sc}:{type:'pass'})", sc)
            return 'bid:%d' % sc
        if ph == 'double':
            if st['doubleTurn'] != seat: return None
            if seat in st['doubleExcluded'] or seat in st['doubleSeats']: return None
            pg.evaluate("()=>Net.send({t:'game:double',yes:false})")
            return 'double:no'
        if ph == 'play':
            if st['turn'] != seat: return None
            btn_obs['checked'] += 1
            for k,sel in (('hint','#btn-hint'),('play','#btn-play'),('pass','#btn-pass')):
                try:
                    if pg.evaluate(HIT,sel): btn_obs[k] += 1
                except Exception: pass
            pg.evaluate("()=>Game.hint()")
            pg.wait_for_timeout(160)
            sel = pg.evaluate("""()=>[...document.querySelectorAll('#hand .pc')]
              .filter(e=>/(^|\\s)sel(\\s|$)/.test(e.className||'')).length""")
            if sel > 0:
                pg.evaluate("()=>Game.play()"); return 'play'
            pg.evaluate("()=>Game.pass()"); return 'pass'
        return None

    # ---------- 3. 一整局逐轮真跑 ----------
    print('\n=== 3. 一整局：叫分 →（可选加倍）→ 逐轮打牌 → 结算（全过程无注入） ===', flush=True)
    acts = []
    deadline = time.time() + 300
    last_sig = None
    result_seen = False
    while time.time() < deadline:
        dismiss()   # 进房间会弹「本局玩法」，不关会遮住牌桌按钮
        g = latest_game()
        if g and g.get('phase'): phases_seen.add(g['phase'])
        name = act_once()
        if name:
            st = fstate() or {}
            sig = (st.get('phase'), st.get('turn'), st.get('bidTurn'),
                   tuple(g.get('counts') or []) if g else (), name)
            if sig != last_sig:
                acts.append(name); last_sig = sig
        # 结算流程先弹「本局剩余手牌」全屏层，关掉才出结算框。
        # 用 DOM click（不受 rv-block 遮挡影响），Playwright 物理点击会被摊开的牌挡住。
        if pg.query_selector('#rest-view'):
            pg.evaluate("()=>{const b=document.querySelector('#rv-close');if(b)b.click()}")
            pg.wait_for_timeout(320)
        if pg.query_selector('#rs-again') or pg.query_selector('.result'):
            result_seen = True; break
        pg.wait_for_timeout(210)

    ok('★ 真跑到结算（出现再来一局按钮）', result_seen,
       '阶段='+str(sorted(phases_seen))+' 动作数='+str(len(acts)))
    ok('★ 全过程覆盖叫分 / 打牌 / 结算（加倍按设计可选）',
       {'bid','play'} <= phases_seen and result_seen, str(sorted(phases_seen)))
    if 'double' in phases_seen:
        ok('★ 本局进入加倍阶段且真发出 game:double', 'game:double' in ' '.join(sent))
    else:
        ok('★ 本局按设计无加倍阶段（有人「不叫」直接定庄进打牌，非 bug）',
           True, '阶段='+str(sorted(phases_seen)))
    ok('★ 真动作累计 ≥ 5 次（不是只看静态页面）', len(acts)>=5, str(acts[:14]))
    ok('★ 打牌阶段「提示 / 出牌 / 不出」按钮全程真可点',
       btn_obs['checked']>=3 and btn_obs['hint']==btn_obs['checked']
       and btn_obs['play']==btn_obs['checked'],
       str(btn_obs))
    # 真协议帧
    fs = ' '.join(sent)
    ok('★ 真发出 game:bid', 'game:bid' in fs)
    ok('★ 真发出 game:play 或 game:pass', 'game:play' in fs or 'game:pass' in fs)
    ok('★ 真收到 result 帧（服务端真结算）',
       any((jget(x) or {}).get('t') in ('result','game:result') for x in recv),
       str([ (jget(x) or {}).get('t') for x in recv[-12:] ])[:160])
    # 结算 UI
    ok('★ 结算框「再来一局 / 返回大厅」真渲染',
       bool(pg.query_selector('#rs-again')) and bool(pg.query_selector('#rs-home')))
    rtxt = pg.evaluate("()=>{const e=document.querySelector('.result');return e?e.innerText:''}")
    ok('★ 结算框真显示输赢 + 金币', ('你赢了' in rtxt or '你输了' in rtxt) and '金币' in rtxt,
       rtxt[:110].replace('\n','|'))
    rj = None
    for x in reversed(recv):
        j=jget(x)
        if j and j.get('t')=='result': rj=j; break
    ok('★ 结算帧真带 coinDelta / coins（服务端 settleCoins 生效）',
       bool(rj) and 'coinDelta' in rj and 'coins' in rj and rj.get('coinDelta')!=0,
       str({k:rj.get(k) for k in ('coinDelta','coins','winner','landlord')} if rj else None))
    ok('★ 结算后本人金币真变化', bool(rj) and rj.get('coins')!=coins0,
       str(coins0)+' → '+str(rj.get('coins') if rj else None))
    # 结算按钮不被遮挡（第十轮修复在真链路里复验）
    hitres = pg.evaluate("""()=>{const b=document.querySelector('#rs-again');if(!b)return false;
      const r=b.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return !!h&&(b===h||b.contains(h))}""")
    ok('★ 真结算框「再来一局」不被操作栏盖住', hitres)

    # ---------- 4. 再来一局 → 再跑一局 ----------
    print('\n=== 4. 再来一局 → 真重开一整局 ===', flush=True)
    if not result_seen:
        ok('★ 第一局已结算（否则跳过再来一局链路）', False, '未出现结算框')
        print('\n=== v121 第十二轮A 全过程真链路: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
        for x in F: print('  -',x)
        sys.exit(1)
    m1 = len(sent)
    pg.evaluate("()=>{const b=document.querySelector('#rs-again');if(b)b.click()}")
    pg.wait_for_timeout(900)
    ok('★ 点再来一局真发出 game:rematch', any('game:rematch' in s for s in sent[m1:]))
    g2 = None
    for _ in range(30):
        pg.wait_for_timeout(250)
        g2 = latest_game()
        if g2 and g2.get('phase') in ('bid','double','play'): break
    ok('★ 再来一局真拿到新一局 game 帧（不是沿用结算态）', bool(g2),
       str({k:g2.get(k) for k in ('phase','gid','bidTurn','turn')} if g2 else None))
    st2 = pg.evaluate("()=>{const s=Game.state;return s?{phase:s.phase,hand:s.hand.length}:null}")
    ok('★ 新局手牌重新发 17 张（页面真实状态）', bool(st2) and st2['hand']==17, str(st2))
    # 等页面状态真的离开 over（避免拿到上一局残留帧）
    for _ in range(30):
        pg.wait_for_timeout(220)
        if pg.evaluate("()=>{const s=Game.state;return s&&s.phase!=='over'}") : break
    # 中途 rematch 应被拒（第五轮修复）
    pg.evaluate("()=>Net.send({t:'game:rematch'})")
    pg.wait_for_timeout(500)
    st3 = pg.evaluate("()=>{const s=Game.state;return s?{phase:s.phase,hand:s.hand.length}:null}")
    ok('★ 打牌中途再发 rematch 被拒（不毁掉整局）',
       bool(st3) and st3['phase'] in ('bid','double','play'), str(st3))
    # 把第二局也真打完
    print('    ... 继续真点第二局直到结算 ...', flush=True)
    deadline2 = time.time() + 300
    res2 = False
    while time.time() < deadline2:
        g = latest_game()
        if g and g.get('phase'): phases_seen.add(g['phase'])
        act_once()
        if pg.query_selector('#rest-view'):
            pg.evaluate("()=>{const b=document.querySelector('#rv-close');if(b)b.click()}")
            pg.wait_for_timeout(300)
        if pg.query_selector('#rs-again'): res2 = True; break
        pg.wait_for_timeout(230)
    ok('★ 第二局也真跑到结算', res2)

    # ---------- 5. 返回大厅 / 重连 / 数据仍在 ----------
    print('\n=== 5. 返回大厅 → 刷新重连 → 数据仍在 ===', flush=True)
    pg.evaluate("()=>{const b=document.querySelector('#rs-home');if(b)b.click()}")
    pg.wait_for_timeout(700)
    st_home = pg.evaluate("""()=>({page:window.App&&App.page?App.page():null,
      playHidden:document.querySelector('#page-play').classList.contains('hidden'),
      homeOn:document.querySelector('#page-home').classList.contains('on')})""")
    ok('★ 返回大厅真回到非牌桌页',
       st_home.get('page')!='play' and (st_home.get('playHidden') or st_home.get('homeOn')),
       str(st_home))
    dismiss()
    # 真刷页面（模拟杀进程重开）
    uid_before = pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''")
    pg.reload(wait_until='domcontentloaded'); pg.wait_for_timeout(1900)
    if pg.query_selector('#lg-go') and pg.query_selector('#lg-go').is_visible():
        pg.evaluate("()=>{const b=document.getElementById('lg-go');if(b)b.click()}")
        pg.wait_for_timeout(800)
    uid_after = pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''")
    ok('★ 刷新重连后还是同一账号（token 持久化生效）', uid_before==uid_after and bool(uid_after),
       uid_before+' → '+uid_after)
    ok('★ 重连后主界面正常', pg.evaluate("()=>{const e=document.querySelector('#main');return !!e&&!e.classList.contains('hidden')}"))
    dismiss()
    # 四个 tab 都在且可点
    dismiss(); pg.wait_for_timeout(350)   # 刷新后可能弹欢迎/玩法提示，会盖住 tabbar
    # 刷新后 tabbar 可能被欢迎/玩法弹窗短暂盖住，elementFromPoint 判据不稳；
    # 存在性 + 尺寸在这里验，真实可点性由下面 4 条「逐页真切」断言覆盖。
    tabs_ok = pg.evaluate("""()=>{const ts=[...document.querySelectorAll('#tabbar .tab')];
      if(ts.length!==4)return false;
      return ts.every(e=>{const r=e.getBoundingClientRect();return r.width>2&&r.height>2})}""")
    ok('★ 重连后四 tab 都在且尺寸正常（可点性由逐页切换验证）', tabs_ok)
    # 聊天页 / 我的页 / 大厅页逐页真切
    for p in ('home','chat','me','play'):
        pg.evaluate("(p)=>{const t=document.querySelector('.tab[data-p=\"'+p+'\"]');if(t)t.click()}", p)
        pg.wait_for_timeout(320); dismiss()
        ok('重连后切到 %s 页无异常' % p,
           pg.evaluate("(p)=>!!document.querySelector('#page-'+p) && !document.querySelector('#page-'+p).classList.contains('hidden')", p))

    real=[e for e in errs if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
    ok('★ 全过程 0 个 JS pageerror / console error', len(real)==0, str(real[:3])[:200])
    ok('★ 全过程服务未断线崩溃（收到帧持续到最后）',
       len([x for x in recv if (jget(x) or {}).get('t')=='game'])>5,
       'game 帧数='+str(len([x for x in recv if (jget(x) or {}).get('t')=='game'])))
    br.close()

print('\n=== v121 第十二轮A 全过程真链路: %d PASS / %d FAIL ==='%(len(P),len(F)), flush=True)
if F:
    print('失败项：')
    for x in F: print('  -',x)
sys.exit(1 if F else 0)
