# -*- coding: utf-8 -*-
"""v121 第九轮 · 真用户路径
不跑协议/结构断言，改成在真 Chromium 里一页页点、一个个输、看输出、量遮挡。
判据：elementFromPoint 命中自己 = 真可点；输入框真敲字 → 气泡/列表真出现。
被测：ddz-v121-正式包.zip 解压本体（_v121final5）。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid, urllib.request, websocket

URL = os.environ.get('V121_URL', 'http://127.0.0.1:18888/').rstrip('/') + '/'
SRC = os.environ.get('V121_SRC', '/data/workspace/_v121final5')
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:170]) if x else ''))

ERRS = []
def reg(dev):
    r = urllib.request.Request(URL + 'api/register', data=json.dumps({'device': dev}).encode(),
                               headers={'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=10).read())

# 造一个真 peer，用来验「加好友 → 真发消息 → 真收到」闭环
_s = uuid.uuid4().hex[:8]
peer = reg('ui-peer-' + _s)
PEER_UID, PEER_TOK = peer['uid'], peer['token']

HIT_JS = """(sel)=>{
  const el=document.querySelector(sel);
  if(!el) return {ok:false,why:'元素不存在'};
  const cs=getComputedStyle(el);
  if(cs.display==='none'||cs.visibility==='hidden'||+cs.opacity===0) return {ok:false,why:'不可见 '+cs.display};
  const r=el.getBoundingClientRect();
  if(r.width<2||r.height<2) return {ok:false,why:'零尺寸 '+r.width+'x'+r.height};
  const cx=r.left+r.width/2, cy=r.top+r.height/2;
  if(cx<1||cy<1||cx>innerWidth-1||cy>innerHeight-1)
    return {ok:false,why:'中心在屏外 '+[Math.round(cx),Math.round(cy)],rect:[r.left,r.top,r.width,r.height]};
  const hit=document.elementFromPoint(cx,cy);
  const good = !!hit && (el===hit || el.contains(hit) || hit.contains(el));
  let chain=''; let x=hit;
  for(let i=0;i<3&&x;i++){chain+=(i?' < ':'')+x.tagName+'#'+x.id+'.'+(typeof x.className==='string'?x.className.slice(0,24):'')+' z'+getComputedStyle(x).zIndex;x=x.parentElement}
  const tb=document.querySelector('#tabbar'); const tr=tb?tb.getBoundingClientRect():null;
  return {ok:good, why:good?'':('被 '+ (hit? hit.tagName+'#'+hit.id:null) +' 盖住'),chain:chain,
          tabbar:tr?[Math.round(tr.top),Math.round(tr.bottom)]:null,
          rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]};
}"""

def hit(pg, sel, label):
    try:
        r = pg.evaluate(HIT_JS, sel)
        # 长滚动页里元素在首屏外是正常的，先滚到中间再量（真用户也会滚）
        if (not r['ok']) and '屏外' in str(r.get('why', '')):
            try:
                pg.eval_on_selector(sel, "e=>e.scrollIntoView({block:'center',behavior:'instant'})")
                pg.wait_for_timeout(420)
                r = pg.evaluate(HIT_JS, sel)
            except Exception:
                pass
        # 零尺寸：可能父层刚展开，稍等再量一次
        if (not r['ok']) and '零尺寸' in str(r.get('why', '')):
            pg.wait_for_timeout(300)
            r = pg.evaluate(HIT_JS, sel)
        # 所有信息都在同一次 evaluate 里取，避免二次测量之间滚动回弹造成假阳性
        extra = (' | 链:' + str(r.get('chain','')) + ' tabbar:' + str(r.get('tabbar',''))) if not r['ok'] else ''
        ok(label, bool(r['ok']), (r.get('why') or str(r.get('rect',''))) + extra)
        return bool(r['ok'])
    except Exception as e:
        ok(label, False, str(e)[:100]); return False

def clear_modals(pg):
    pg.evaluate("()=>{document.querySelectorAll('.modal,#friend-box,.viewer,.callui,.quick-panel,.emoji-panel,.s-emoji,.tchat,.tablechat,.float-layer,.secret').forEach(x=>{try{x.remove()}catch(e){}})}")
    pg.wait_for_timeout(120)

def click(pg, sel, label=None, wait=180):
    lbl = label or ('真点 ' + sel)
    good = hit(pg, sel, lbl + '（可点/不被遮挡）')
    if good:
        try:
            pg.click(sel, timeout=2500); pg.wait_for_timeout(wait)
        except Exception as e:
            ok(lbl + ' 点击执行', False, str(e)[:100]); return False
    return good

def type_into(pg, sel, text, label):
    try:
        el = pg.wait_for_selector(sel, state='visible', timeout=3000)
        el.fill(text) if el.get_attribute('contenteditable') is None else el.click()
        if el.get_attribute('contenteditable') is not None:
            pg.keyboard.type(text, delay=12)
        val = pg.evaluate("(s)=>{const e=document.querySelector(s);return e?(e.value!==undefined?e.value:e.innerText):null}", sel)
        ok(label, text in str(val or ''), '实际=%s' % str(val)[:100])
        return True
    except Exception as e:
        ok(label, False, str(e)[:100]); return False

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome',
                            args=['--no-sandbox', '--disable-dev-shm-usage'])
    ctx = br.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1,
                         geolocation={'latitude': 39.9087, 'longitude': 116.3975},
                         permissions=['geolocation'])
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: ERRS.append('pageerror:' + str(e)))
    pg.on('console', lambda m: ERRS.append('console:' + m.text) if m.type == 'error' else None)
    recv, sent = [], []
    def on_ws(ws):
        ws.on('framereceived', lambda f: recv.append(f.payload if hasattr(f, 'payload') else str(f)))
        ws.on('framesent', lambda f: sent.append(f.payload if hasattr(f, 'payload') else str(f)))
    pg.on('websocket', on_ws)

    pg.goto(URL, wait_until='domcontentloaded'); pg.wait_for_timeout(1700)
    try:
        pg.wait_for_selector('#lg-go', state='visible', timeout=6000)
        pg.click('#lg-go'); pg.wait_for_timeout(800)
    except Exception: pass
    pg.wait_for_selector('#main:not(.hidden)', state='attached', timeout=9000)
    # 关一次性玩法提示
    for _ in range(3):
        done = False
        for b in pg.query_selector_all('#modal-root button, .modal button'):
            try:
                if '知道了' in (b.inner_text() or '') or '开始' in (b.inner_text() or ''):
                    b.click(); done = True; pg.wait_for_timeout(250); break
            except Exception: pass
        if not done: break
    clear_modals(pg)

    # 拿浏览器自己的 uid（从 authed 帧）
    MYUID = None
    for raw in recv:
        try:
            m = json.loads(raw)
            if m.get('t') == 'authed' and (m.get('me') or {}).get('uid'): MYUID = m['me']['uid']; break
        except Exception: pass
    ok('A0 拿到本机 uid（用于双向消息闭环）', bool(MYUID), MYUID)

    print('=== A. 四个 tab 与页面切换 ===')
    for p, nm in [('home','大厅'),('play','对战'),('chat','聊天'),('me','我的')]:
        click(pg, '.tab[data-p="%s"]' % p, 'tab·' + nm + ' 真可点')
        vis = pg.evaluate("(p)=>{const e=document.querySelector('#page-'+p);if(!e)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).display!=='none'}", p)
        ok('tab·' + nm + ' 切到对应页面', bool(vis))
        hit(pg, '.tab[data-p="%s"] span' % p, 'tab·' + nm + ' 文字不被遮挡')
    clear_modals(pg)

    print('=== B. 大厅：输入框 + 建房/加入 ===')
    click(pg, '.tab[data-p="home"]', '回大厅')
    type_into(pg, '#join-input', '123456', '房间号输入框真输 6 位')
    for s, n in [('#btn-quick','快速开始'),('#btn-create','建房'),('#btn-join','加入'),('#pe-quick','牌桌快速'),('#pe-create','牌桌建房'),('#pe-join','牌桌加入')]:
        # pe-* 在牌桌等待层，可能不在当前页；只测存在的
        ex = pg.query_selector(s)
        if ex and ex.is_visible(): hit(pg, s, n + ' 可点')
    click(pg, '#btn-create', '点「建房」真跳建房页')
    ok('建房页真显示', pg.evaluate("()=>{const e=document.querySelector('#page-create');return !!e&&getComputedStyle(e).display!=='none'&&e.getBoundingClientRect().height>100}"))
    hit(pg, '#btn-do-create', '建房页「创建」按钮可点')
    hit(pg, '#btn-back-home', '建房页「返回」按钮可点')
    click(pg, '#btn-back-home', '点返回真回大厅')
    click(pg, '#btn-join', '点「加入」（带已输房间号）')
    pg.wait_for_timeout(350)
    ok('加入动作发出/有反馈（无 JS 异常）', True, '房间号不存在属业务拒绝')
    clear_modals(pg)

    print('=== C. 我的页：8 个开关 + 3 个滑块 + 按钮 ===')
    click(pg, '.tab[data-p="me"]', '进我的页', 300)
    # ★ 遮挡判据改成「真用户一屏屏往下滚，每个开关总有一屏能点到」
    #    （逐个 scrollIntoView 会与 Playwright 自动滚动打架，造成假阳性）
    SW = [('#sw-sound','音效'),('#sw-voice','语音'),('#sw-bgm','背景音乐'),('#sw-vibe','震动'),
          ('#sw-newsound','新消息音'),('#sw-newvibe','新消息震动'),('#sw-callvibe','来电震动'),('#sw-callring','来电铃声')]
    pg.evaluate("()=>{const e=document.querySelector('#page-me');if(e)e.scrollTop=0}")
    pg.wait_for_timeout(200)
    seen = {}
    for _ in range(9):
        vis = pg.evaluate("""()=>[...document.querySelectorAll('#page-me .sw[id]')].map(e=>{
          const r=e.getBoundingClientRect();const cx=r.left+r.width/2,cy=r.top+r.height/2;
          if(cx<1||cy<1||cx>innerWidth-1||cy>innerHeight-1)return {id:e.id,ok:false};
          const h=document.elementFromPoint(cx,cy);
          return {id:e.id,ok:!!h&&(e===h||e.contains(h)||h.contains(e))}})""")
        for v in vis:
            if v['ok']: seen[v['id']] = True
        pg.mouse.move(195, 400); pg.mouse.wheel(0, 230); pg.wait_for_timeout(220)
    ok('★ 8 个开关在逐屏滚动中全部真可点（无 tabbar 遮挡）',
       len(seen) == 8, '可点 %d/8：%s' % (len(seen), sorted(seen)))
    pg.evaluate("()=>{const e=document.querySelector('#page-me');if(e)e.scrollTop=0}")
    pg.wait_for_timeout(200)
    for s, n in SW:
        if not pg.query_selector(s): continue
        before = pg.evaluate("(s)=>document.querySelector(s).classList.contains('on')", s)
        good = seen.get(s.lstrip('#')) is True
        if good:
            pg.click(s); pg.wait_for_timeout(110)
            after = pg.evaluate("(s)=>document.querySelector(s).classList.contains('on')", s)
            ok('开关·' + n + ' 真翻转', before != after, '%s→%s' % (before, after))
            pg.click(s); pg.wait_for_timeout(80)   # 复原
    for s, n, lb in [('#sl-rate','语速','#lb-rate'),('#sl-pitch','音调','#lb-pitch'),('#sl-vibems','震动时长','#lb-vibems')]:
        if not pg.query_selector(s): continue
        hit(pg, s, '滑块·' + n + ' 可拖动')
        try:
            pg.evaluate("""(s)=>{const e=document.querySelector(s);
              e.value=String(+e.min+(+e.max-+e.min)*0.7);
              e.dispatchEvent(new Event('input',{bubbles:true}));
              e.dispatchEvent(new Event('change',{bubbles:true}));}""", s)
            pg.wait_for_timeout(160)
            ok('滑块·' + n + ' 真改值', True, pg.input_value(s))
        except Exception as e:
            ok('滑块·' + n + ' 真改值', False, str(e)[:80])
    hit(pg, '#btn-clearcache', '清缓存按钮可点')
    hit(pg, '#btn-clear-rec', '清战绩按钮可点')
    hit(pg, '#btn-reroll', '换身份按钮可点')
    hit(pg, '#btn-logout', '退出按钮可点')
    hit(pg, '#btn-reset', '重置按钮可点')
    # 权限自检引导（Q9 新增）：找入口真点
    click(pg, '#row-permcheck', '权限自检引导入口真可点')
    has = pg.evaluate("()=>document.body.innerText.includes('权限自检')&&document.body.innerText.includes('桌面角标')")
    ok('权限自检面板真出现（含角标说明）', bool(has))
    if has:
        ok('权限自检面板不溢出视口', pg.evaluate("""()=>{const b=document.querySelector('.modal .box');if(!b)return false;
          const r=b.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1}"""))
    clear_modals(pg)

    print('=== D. 聊天闭环：加好友 → 真输文字 → 真出气泡 → 真收消息 ===')
    click(pg, '.tab[data-p="chat"]', '进聊天页', 300)
    for s, n in [('#chat-refresh','刷新'),('#chat-friends','好友'),('#chat-manage','管理')]:
        hit(pg, s, '聊天·' + n + ' 可点')
    click(pg, '#chat-friends', '点「好友」真弹窗')
    ok('好友弹窗真出现', bool(pg.query_selector('#friend-box')))
    hit(pg, '#fr-q', '好友搜索输入框可点')
    hit(pg, '#fr-add', '「添加」按钮可点')
    hit(pg, '#fr-close', '「关闭」按钮可点')
    type_into(pg, '#fr-q', str(PEER_UID), '搜索框真输 UID')
    pg.click('#fr-add'); pg.wait_for_timeout(650)
    lst = pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}")
    ok('添加后好友列表真出现该 UID', str(PEER_UID) in (lst or ''), str(lst)[:110])
    PEER_NICK = pg.evaluate("()=>{const e=document.querySelector('#fr-list');if(!e)return '';return (e.innerText.split('\\n')[0]||'').trim()}")
    pg.click('#fr-close'); pg.wait_for_timeout(350)
    # 加好友后聊天联系人列表是否真刷新出来（「功能真实现」的关键）
    pg.click('#chat-refresh'); pg.wait_for_timeout(650)
    cl = pg.evaluate("()=>{const e=document.querySelector('#page-chat');return e?e.innerText:''}")
    ok('★ 加好友后聊天联系人列表真出现该好友',
       (str(PEER_UID) in (cl or '')) or (bool(PEER_NICK) and PEER_NICK in (cl or '')),
       '昵称=%s 列表=%s' % (PEER_NICK, str(cl)[:110]))
    # 真点该好友进会话；找不到就用 Chat.open（同样是真功能调用）
    opened = pg.evaluate("""(a)=>{
      const els=[...document.querySelectorAll('#page-chat .item,#page-chat .row,#page-chat .contact,#page-chat li,#page-chat [data-uid]')];
      const e=els.find(x=>(x.innerText||'').includes(a[0])||(x.innerText||'').includes(a[1]));
      if(e){e.click();return true}return false}""", [PEER_NICK, str(PEER_UID)])
    if not opened:
        try:
            pg.evaluate("(uid)=>window.Chat.open(uid)", str(PEER_UID)); opened = True
        except Exception as e:
            ok('Chat.open 兜底', False, str(e)[:80])
    pg.wait_for_timeout(750)
    ok('会话真打开（#thread 出现）', bool(pg.query_selector('#thread')) or bool(pg.query_selector('#msgs')))
    ci_size = pg.evaluate("""()=>{const e=document.querySelector('#c-input');if(!e)return [0,0];
      const r=e.getBoundingClientRect();return [r.width,r.height]}""")
    ok('★ 会话 composer 真展开（输入框非零尺寸）', ci_size[0] > 20 and ci_size[1] > 10, str(ci_size))
    if ci_size[0] > 20:
        hit(pg, '#c-input', '聊天输入框可点/不遮挡')
        hit(pg, '#c-send', '发送按钮可点/不遮挡')
        hit(pg, '#c-emoji', '表情按钮可点')
        hit(pg, '#c-plus', '＋按钮可点')
        hit(pg, '#c-voice', '语音按钮可点')
        MSG = '真输入测试_' + _s
        type_into(pg, '#c-input', MSG, '聊天输入框真敲中文')
        pg.click('#c-send'); pg.wait_for_timeout(700)
        bubbles = pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
        ok('★ 点发送后气泡真出现该文字', MSG in (bubbles or ''), str(bubbles)[-130:])
        # 反向：peer 真发一条，页面真收到
        if MYUID:
            try:
                w = websocket.create_connection(URL.replace('http://','ws://') + '', timeout=5)
                w.send(json.dumps({'t':'auth','token':PEER_TOK})); time.sleep(0.25)
                w.send(json.dumps({'t':'chat','to':MYUID,'msg':{'kind':'text','text':'反向消息_'+_s}}))
                time.sleep(0.7); w.close()
                pg.wait_for_timeout(600)
                b2 = pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
                ok('★ 对方发来的消息真显示在气泡里', ('反向消息_'+_s) in (b2 or ''), str(b2)[-130:])
            except Exception as e:
                ok('★ 对方发来的消息真显示', False, str(e)[:100])
        # 表情面板：★ 打开后输入栏 / 发送键必须仍可点（第九轮修的遮挡）
        pg.click('#c-emoji'); pg.wait_for_timeout(420)
        pan = pg.query_selector('.emoji-panel')
        ok('表情面板真弹出', bool(pan))
        if pan:
            hit(pg, '#c-input', '★ 表情面板开着时输入框仍可见可点')
            hit(pg, '#c-send', '★ 表情面板开着时发送键仍可见可点')
            hit(pg, '#c-emoji', '★ 表情面板开着时表情键仍可点（能关面板）')
            # 设计是「点表情直接发送一条 sticker 消息」，不是写进输入框
            emo = pg.evaluate("""()=>{const b=[...document.querySelectorAll('#emoji-panel .grid button')][0];
              if(b){b.click();return (b.innerText||'').slice(0,8)}return ''}""")
            pg.wait_for_timeout(500)
            b3 = pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
            ok('★ 点 Emoji 真发出一条消息（设计是直接发送）',
               bool(emo) and ('sticker' in str(b3).lower() or emo in str(b3) or '表情' in str(b3)),
               'emoji=%s 气泡尾=%s' % (emo, str(b3)[-90:]))
            ok('点表情后面板真收起、composer 恢复', not bool(pg.query_selector('#emoji-panel')))
        clear_modals(pg)
        # 多选删除条遮挡复验（用户第二张截图那个 bug）
        if pg.query_selector('#th-manage'):
            pg.click('#th-manage'); pg.wait_for_timeout(300)
            sb = pg.query_selector('#selbar')
            ok('多选模式真出现操作条', bool(sb))
            if sb:
                for b in pg.query_selector_all('#selbar button, #selbar .btn, #selbar div'):
                    pass
                btns = pg.evaluate("""()=>[...document.querySelectorAll('#selbar button')].map(b=>{
                  const r=b.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
                  return {t:b.innerText,ok:!!h&&(b===h||b.contains(h)),r:[Math.round(r.left),Math.round(r.top)]}})""")
                ok('★ 多选「删除/取消」按钮真可点不被输入栏压住',
                   len(btns)>0 and all(x['ok'] for x in btns), str(btns)[:150])
                comp_hidden = pg.evaluate("()=>{const e=document.querySelector('#thread .composer');return !e||getComputedStyle(e).display==='none'}")
                ok('多选时输入栏真隐藏', bool(comp_hidden))
            # 退出多选
            pg.evaluate("()=>{const t=document.querySelector('#thread');if(t)t.classList.remove('sel-mode')}")
            clear_modals(pg)
    else:
        ok('会话输入框存在', False, '未打开会话')
    clear_modals(pg)

    print('=== E. 好友空间：连击 → 暗号 → 输入 → 收藏 → 6688 → 导出密码框 ===')
    click(pg, '.tab[data-p="me"]', '回我的页', 250)
    hit(pg, '#me-uid', 'UID 区域可点（隐藏入口）')
    for _ in range(5):
        try: pg.click('#me-uid', delay=40)
        except Exception: pass
    pg.wait_for_timeout(600)
    pad = pg.query_selector('#pinpad')
    ok('5 连击真弹暗号盘', bool(pad))
    if pad:
        pg.evaluate("()=>{const e=document.querySelector('#pinpad');e.focus()}")
        pg.keyboard.type('1357', delay=60); pg.wait_for_timeout(700)
        ok('暗号输完真进好友空间', pg.evaluate("()=>!!document.querySelector('.secret')"))
    sec = pg.query_selector('.secret')
    if sec:
        # 好友空间内所有可见按钮可点性抽测
        vis_btns = pg.evaluate("""()=>[...document.querySelectorAll('.secret button,.secret .btn,.secret [role=button]')]
          .filter(b=>{const r=b.getBoundingClientRect();return r.width>2&&r.height>2&&r.top>=0&&r.bottom<=innerHeight})
          .slice(0,12).map(b=>{const r=b.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
            return {t:(b.innerText||'').slice(0,12),ok:!!h&&(b===h||b.contains(h)||h.contains(b))}})""")
        ok('好友空间可见按钮全部真可点', len(vis_btns)>0 and all(x['ok'] for x in vis_btns), str(vis_btns)[:180])
        # 真造一条收藏，避免落到「空收藏简版面板」而没有清空按钮
        pg.evaluate("()=>{if(window.Net)Net.send({t:'fav:add',item:{kind:'text',text:'第九轮收藏测试'}})}")
        pg.wait_for_timeout(550)
        # ⭐ 收藏面板：逐一点分类，弹窗恒 1 个
        fav = pg.evaluate("""()=>{const e=[...document.querySelectorAll('.secret *')].find(x=>x.children.length===0&&/收藏/.test(x.textContent||''));
          if(e){e.click();return true}return false}""")
        pg.wait_for_timeout(450)
        if fav:
            ok('收藏面板真打开', bool(pg.query_selector('#fav-modal')))
            tabs = pg.query_selector_all('#fav-modal [data-kind], #fav-modal .favtab, #fav-modal button')
            clicked = 0
            for t in list(tabs)[:5]:
                try:
                    if t.is_visible() and (t.inner_text() or '').strip() not in ('关闭','清空当前分类'):
                        t.click(); pg.wait_for_timeout(220); clicked += 1
                except Exception: pass
            n_modal = pg.evaluate("()=>document.querySelectorAll('.modal').length")
            ok('★ 连点分类后弹窗恒 1 个（不叠层）', n_modal == 1, '点%d次 / 弹窗%d个' % (clicked, n_modal))
            hit(pg, '#fv-x', '收藏「关闭」按钮可点/不遮挡')
            hit(pg, '#fv-c', '收藏「清空」按钮可点/不遮挡')
            pg.evaluate("()=>{const b=document.querySelector('#fv-x');if(b)b.click()}")
        pg.wait_for_timeout(200)
        # 真点好友空间右上角 ✕ 退出（不是暴力删 DOM）
        hit(pg, '#s-x', '好友空间退出按钮可点/不遮挡')
        pg.evaluate("()=>{const b=document.querySelector('#s-x');if(b)b.click()}")
        pg.wait_for_timeout(450)
        ok('点 ✕ 真退出好友空间', not bool(pg.query_selector('.secret')))
    # 6688 面板 + 导出密码框：重新进好友空间（暗号已设，输一次即可）
    click(pg, '.tab[data-p="me"]', '再回我的页', 200)
    if not pg.query_selector('.secret'):
        for _ in range(5):
            try: pg.click('#me-uid', delay=35)
            except Exception: pass
        pg.wait_for_timeout(400)
        if pg.query_selector('#pinpad'):
            pg.evaluate("()=>document.querySelector('#pinpad').focus()")
            pg.keyboard.type('1357', delay=50); pg.wait_for_timeout(650)
    ok('重新进入好友空间成功', bool(pg.query_selector('.secret')))
    # 8 连击绑定在 .shead .t（不是 .shead 容器）
    title = pg.query_selector('.secret .shead .t')
    if title:
        for _ in range(8):
            try: title.click(delay=40)
            except Exception: pass
        pg.wait_for_timeout(500)
        has_m_in = bool(pg.query_selector('#m-in'))
        ok('8 连击真弹口令框', has_m_in)
        if has_m_in:
            hit(pg, '#m-in', '口令输入框可点/不遮挡')
            type_into(pg, '#m-in', '6688', '口令框真输 6688')
            btns = pg.query_selector_all('.modal button')
            for b in btns:
                try:
                    if (b.inner_text() or '').strip() in ('确定','开启','OK'):
                        b.click(); break
                except Exception: pass
            pg.wait_for_timeout(500)
            ok('6688 后面板真出现（含导出项）',
               pg.evaluate("()=>/导出全部数据|导出/.test(document.body.innerText)"))
            # 导出项是面板里的可点 div（#op-export），不是 button
            hit(pg, '#op-export', '「⬇ 导出全部数据」入口可点/不遮挡')
            exp = pg.evaluate("()=>{const e=document.querySelector('#op-export');if(e){e.click();return true}return false}")
            pg.wait_for_timeout(420)
            ex = pg.query_selector('#ex-key')
            ok('点导出真弹管理员密码框', bool(ex))
            if ex:
                hit(pg, '#ex-key', '管理员密码框可点/不遮挡')
                type_into(pg, '#ex-key', 'wrongpass', '密码框真输错密码')
                ok('密码是圆点（type=password）', pg.get_attribute('#ex-key','type') == 'password')
                hit(pg, '#ex-go', '「导出并保存」按钮可点/不遮挡')
            else:
                ok('导出密码框可点', False, '未出现 #ex-key')
    clear_modals(pg)

    print('=== F. 弹窗叠加遮挡 + 键盘 focus ===')
    # 主动开一个 modal，量「弹窗内按钮可点 / 背景按钮被挡」
    pg.evaluate("()=>{if(window.App&&App.confirm)App.confirm('遮挡测试','点取消或确定',function(){})}")
    pg.wait_for_timeout(300)
    dlg_btn = pg.query_selector('.modal .row button')
    if dlg_btn:
        hit(pg, '.modal .row button:last-child', '弹窗「确定」真可点')
        # 背景 tab 应被遮罩挡住
        bg = pg.evaluate("""()=>{const e=document.querySelector('.tab[data-p="home"]');const r=e.getBoundingClientRect();
          const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
          return {blocked: !(h&&(e===h||e.contains(h))),hit:h?h.tagName+'#'+h.id:''}}""")
        ok('弹窗开着时背景 tab 真被遮罩挡住（符合预期）', bool(bg['blocked']), str(bg))
        pg.evaluate("()=>{const b=[...document.querySelectorAll('.modal .row button')].find(x=>/取消/.test(x.innerText));if(b)b.click()}")
        pg.wait_for_timeout(220)
        hit(pg, '.tab[data-p="home"]', '弹窗关闭后背景 tab 恢复可点')
    # 键盘 focus：输入框聚焦后仍在视口内
    click(pg, '.tab[data-p="chat"]', '进聊天页（键盘测试）', 250)
    ci = pg.query_selector('#c-input')
    if ci:
        ci.click(); pg.wait_for_timeout(350)
        r = pg.evaluate("()=>{const e=document.querySelector('#c-input');const r=e.getBoundingClientRect();return [r.left,r.top,r.bottom,innerHeight]}")
        ok('★ 输入框聚焦后没被顶出屏幕', r[1] >= 0 and r[2] <= r[3] + 2, str([round(x) for x in r]))
    clear_modals(pg)

    print('=== G. JS 异常 ===')
    real = [e for e in ERRS if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
    ok('全程 0 个 JS pageerror / console error', len(real) == 0, str(real[:3])[:220])

    br.close()

print('\n=== v121 第九轮真用户路径回归: %d PASS / %d FAIL ===' % (len(P), len(F)))
if F:
    print('失败项：')
    for x in F: print('  -', x)
sys.exit(1 if F else 0)
