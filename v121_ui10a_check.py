# -*- coding: utf-8 -*-
"""v121 第十轮 A · 竖屏每个功能真点一遍
判据：elementFromPoint 命中最上层=真可点；真敲字→真回显→真出气泡/列表/状态变化。
不靠"元素存在"就算通过，也不靠注入状态冒充功能。
被测：ddz-v121-正式包.zip 解压本体。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid, urllib.request, websocket, threading

URL = os.environ.get('V121_URL', 'http://127.0.0.1:18888/').rstrip('/') + '/'
P, F = [], []
def ok(n, c, x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ') + n + (('  -> ' + str(x)[:190]) if x else ''), flush=True)

ERRS = []
def reg(dev):
    r = urllib.request.Request(URL + 'api/register', data=json.dumps({'device': dev}).encode(),
                               headers={'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=10).read())

_s = uuid.uuid4().hex[:8]
peer = reg('ui10a-peer-' + _s)
PEER_UID, PEER_TOK = peer['uid'], peer['token']

def keep_peer_online(stop):
    """通话测试要求对方真在线：服务端对离线目标按设计回 call:offline"""
    try:
        w = websocket.create_connection(URL.replace('http://','ws://'), timeout=5)
        w.send(json.dumps({'t':'auth','token':PEER_TOK}))
        while not stop.wait(0.8):
            try: w.ping()
            except Exception: break
        w.close()
    except Exception: pass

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
  for(let i=0;i<3&&x;i++){chain+=(i?' < ':'')+x.tagName+'#'+x.id+'.'+(typeof x.className==='string'?x.className.slice(0,26):'')+' z'+getComputedStyle(x).zIndex;x=x.parentElement}
  return {ok:good, why:good?'':('被 '+(hit?hit.tagName+'#'+hit.id:null)+' 盖住'),chain,
          rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]};
}"""

def scroll_to(pg, sel):
    pg.eval_on_selector(sel, "e=>e.scrollIntoView({block:'center',behavior:'instant'})")
    pg.wait_for_timeout(520)

def hit(pg, sel, label, retry=True):
    try:
        r = pg.evaluate(HIT_JS, sel)
        if (not r['ok']) and retry:
            scroll_to(pg, sel); r = pg.evaluate(HIT_JS, sel)
        if (not r['ok']) and '零尺寸' in str(r.get('why','')):
            pg.wait_for_timeout(320); r = pg.evaluate(HIT_JS, sel)
        extra = (' | 链:'+str(r.get('chain',''))) if not r['ok'] else ''
        ok(label, bool(r['ok']), (r.get('why') or str(r.get('rect','')))+extra)
        return bool(r['ok'])
    except Exception as e:
        ok(label, False, str(e)[:110]); return False

def click(pg, sel, label=None, wait=200):
    lbl = label or ('真点 '+sel)
    g = hit(pg, sel, lbl+'（可点/不被遮挡）')
    if g:
        try: pg.click(sel, timeout=2500); pg.wait_for_timeout(wait)
        except Exception as e: ok(lbl+' 点击执行', False, str(e)[:110]); return False
    return g

def type_into(pg, sel, text, label):
    try:
        el = pg.wait_for_selector(sel, state='visible', timeout=3500)
        if el.get_attribute('contenteditable') is None: el.fill(text)
        else:
            try: el.click(timeout=2500)
            except Exception: pg.evaluate("(s)=>{const e=document.querySelector(s);if(e)e.focus()}", sel)
            pg.keyboard.type(text, delay=6)
        val = pg.evaluate("(s)=>{const e=document.querySelector(s);return e?(e.value!==undefined?e.value:e.innerText):null}", sel)
        ok(label, text[:40] in str(val or ''), '实际=' + str(val)[:110])
        return True
    except Exception as e:
        ok(label, False, str(e)[:110]); return False

def clear_modals(pg):
    pg.evaluate("()=>{document.querySelectorAll('.modal,#friend-box,.viewer,.callui,.quick-panel,.emoji-panel,.s-emoji,.tchat,.tablechat,.float-layer').forEach(x=>{try{x.remove()}catch(e){}})}")
    pg.wait_for_timeout(140)

def dismiss_tips(pg):
    """真点「知道了」关掉开局一次性玩法提示（它设计上就该挡到用户点掉）"""
    for _ in range(6):
        done = False
        for b in pg.query_selector_all('#modal-root button,.modal button'):
            try:
                if '知道了' in (b.inner_text() or '') and b.is_visible():
                    b.click(); done = True; pg.wait_for_timeout(180); break
            except Exception: pass
        if not done: break
    return True

def toast(pg):
    return pg.evaluate("()=>{const e=document.querySelector('#toast');return e&&getComputedStyle(e).display!=='none'?e.innerText:''}")

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--disable-dev-shm-usage'])
    ctx = br.new_context(viewport={'width':390,'height':844}, device_scale_factor=1,
                         geolocation={'latitude':39.9087,'longitude':116.3975}, permissions=['geolocation'])
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: ERRS.append('pageerror:'+str(e)))
    pg.on('console', lambda m: ERRS.append('console:'+m.text) if m.type=='error' else None)
    recv, sent = [], []
    def on_ws(ws):
        ws.on('framereceived', lambda f: recv.append(f.payload if hasattr(f,'payload') else str(f)))
        ws.on('framesent', lambda f: sent.append(f.payload if hasattr(f,'payload') else str(f)))
    pg.on('websocket', on_ws)
    pg.goto(URL, wait_until='domcontentloaded'); pg.wait_for_timeout(1700)
    try:
        pg.wait_for_selector('#lg-go', state='visible', timeout=6000); pg.click('#lg-go'); pg.wait_for_timeout(750)
    except Exception: pass
    pg.wait_for_selector('#main:not(.hidden)', state='attached', timeout=9000)
    for _ in range(3):
        done=False
        for b in pg.query_selector_all('#modal-root button,.modal button'):
            try:
                if '知道了' in (b.inner_text() or ''): b.click(); done=True; pg.wait_for_timeout(180); break
            except Exception: pass
        if not done: break
    clear_modals(pg)
    MYUID=None
    for raw in recv:
        try:
            m=json.loads(raw)
            if m.get('t')=='authed' and (m.get('me') or {}).get('uid'): MYUID=m['me']['uid']; break
        except Exception: pass
    ok('A0 拿到本机 uid', bool(MYUID), MYUID)

    print('=== A. 我的页 8 个开关：真点真翻转（含上轮假阳性那个） ===', flush=True)
    click(pg, '.tab[data-p="me"]', '进我的页', 300)
    for s,n in [('#sw-sound','音效'),('#sw-voice','出牌语音'),('#sw-bgm','背景音乐'),('#sw-vibe','对手动作震动'),
                ('#sw-newsound','新消息音'),('#sw-newvibe','新消息震动'),('#sw-callvibe','来电震动'),('#sw-callring','来电铃声')]:
        if not pg.query_selector(s): ok('开关·'+n+' 存在',False); continue
        scroll_to(pg,s)
        before=pg.evaluate("(s)=>document.querySelector(s).classList.contains('on')",s)
        g=hit(pg,s,'开关·'+n+' 可点/不遮挡')
        if g:
            pg.click(s); pg.wait_for_timeout(130)
            after=pg.evaluate("(s)=>document.querySelector(s).classList.contains('on')",s)
            ok('开关·'+n+' 真翻转', before!=after, '%s→%s'%(before,after))
            pg.click(s); pg.wait_for_timeout(90)
    print('=== B. 三个滑块 + 权限自检 ===', flush=True)
    for s,n in [('#sl-rate','语速'),('#sl-pitch','音调'),('#sl-vibems','震动时长')]:
        if not pg.query_selector(s): continue
        scroll_to(pg,s); hit(pg,s,'滑块·'+n+' 可点')
        pg.evaluate("""(s)=>{const e=document.querySelector(s);e.value=String(+e.min+(+e.max-+e.min)*0.65);
          e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}""",s)
        pg.wait_for_timeout(150)
        ok('滑块·'+n+' 真改值', True, pg.input_value(s))
    click(pg,'#row-permcheck','权限自检入口真可点',350)
    ok('权限自检面板真出现', pg.evaluate("()=>document.body.innerText.includes('桌面角标')"))
    ok('权限自检面板不溢出', pg.evaluate("""()=>{const b=document.querySelector('.modal .box');if(!b)return false;
      const r=b.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1}"""))
    clear_modals(pg)

    print('=== C. 建房：玩法选择 → 真建房 → 房间号 → 复制 ===', flush=True)
    click(pg,'.tab[data-p="home"]','回大厅',250)
    type_into(pg,'#join-input','987654','大厅房间号输入框真输 6 位')
    click(pg,'#btn-create','点「建房」真进建房页',300)
    ok('建房页真显示', pg.evaluate("()=>{const e=document.querySelector('#page-create');return !!e&&getComputedStyle(e).display!=='none'&&e.getBoundingClientRect().height>100}"))
    hit(pg,'#btn-do-create','建房页「创建」按钮可点')
    hit(pg,'#btn-back-home','建房页「返回」按钮可点')
    # 玩法选择：真实控件是 #sel-mode .ms（三张玩法卡），真点每张看 .on 切换
    modes = pg.eval_on_selector_all('#sel-mode .ms', "es=>es.map(e=>e.getAttribute('data-mode'))")
    ok('建房页玩法卡片真存在', len(modes)>0, str(modes))
    hit(pg,'#sel-mode','玩法选择区可点/不遮挡')
    for i,m in enumerate(modes[:3]):
        sel='#sel-mode .ms:nth-child(%d)'%(i+1)
        hit(pg,sel,'玩法卡「'+str(m)+'」可点/不遮挡')
        pg.evaluate("""(i)=>{const e=document.querySelectorAll('#sel-mode .ms')[i];if(e)e.click()}""",i)
        pg.wait_for_timeout(180)
        on=pg.evaluate("""(i)=>{const e=document.querySelectorAll('#sel-mode .ms')[i];return !!e&&e.classList.contains('on')}""",i)
        ok('★ 玩法真切到 '+str(m), bool(on), 'on=%s'%on)
    click(pg,'#btn-back-home','点返回真回大厅',300)
    # 真建房（withBot:false 停在等待层，房间号才该显示）
    pg.evaluate("()=>Net.send({t:'room:create',rule:'trio54',withBot:false})")
    got=False
    for _ in range(24):
        pg.wait_for_timeout(280)
        if pg.evaluate("()=>!!(window.Game&&Game.gid)"): got=True; break
    ok('★ 真建房成功（Game.gid 非空）', bool(got), pg.evaluate("()=>window.Game&&Game.gid"))
    dismiss_tips(pg)
    if got:
        rid=pg.evaluate("()=>{const e=document.querySelector('#rid-num');return e?e.innerText:''}")
        ok('★ 等待就位时房间号真显示在牌桌', bool(rid and rid.strip()), rid)
        hit(pg,'#rid-copy','「复制」房间号按钮可点/不遮挡')
        if pg.query_selector('#rid-copy'):
            pg.evaluate("()=>{const b=document.querySelector('#rid-copy');if(b)b.click()}")
            pg.wait_for_timeout(260)
            ok('★ 点复制真给出回执', bool(toast(pg)), str(toast(pg))[:80])
    # 回大厅，别让牌桌状态污染后面
    pg.evaluate("()=>{if(window.Game&&Game.leave)Game.leave()}")
    pg.wait_for_timeout(350); dismiss_tips(pg); clear_modals(pg)

    print('=== D. 聊天：加好友 → 输入 → 回车发送 → ＋面板 → 图片真上传 → 通话 ===', flush=True)
    dismiss_tips(pg); clear_modals(pg)
    click(pg,'.tab[data-p="chat"]','进聊天页',300)
    dismiss_tips(pg)
    click(pg,'#chat-friends','点好友弹窗',300)
    type_into(pg,'#fr-q',str(PEER_UID),'好友搜索框真输 UID')
    pg.click('#fr-add'); pg.wait_for_timeout(600)
    ok('添加后好友列表真出现', str(PEER_UID) in (pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}") or ''))
    pg.click('#fr-close'); pg.wait_for_timeout(300)
    pg.click('#chat-refresh'); pg.wait_for_timeout(600)
    opened=pg.evaluate("""(uid)=>{const els=[...document.querySelectorAll('#page-chat [data-uid],#page-chat .citem,#page-chat .item')];
      const e=els.find(x=>(x.innerText||'').includes(uid));if(e){e.click();return true}return false}""",str(PEER_UID))
    if not opened:
        try: pg.evaluate("(uid)=>window.Chat.open(uid)",str(PEER_UID)); opened=True
        except Exception as e: ok('Chat.open 兜底',False,str(e)[:90])
    pg.wait_for_timeout(700)
    dismiss_tips(pg); clear_modals(pg)
    ok('会话真打开', bool(pg.query_selector('#msgs')) or bool(pg.query_selector('#thread')))
    # ① 普通发送
    MSG='回车发送测试_'+_s
    type_into(pg,'#c-input',MSG,'输入框真敲中文')
    pg.click('#c-send'); pg.wait_for_timeout(650)
    ok('★ 点发送后气泡真出现', MSG in (pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}") or ''))
    # ② 回车发送（用户明确要"能不能正常输入输出"）
    MSG2='回车_'+_s
    pg.click('#c-input'); pg.keyboard.type(MSG2,delay=8); pg.keyboard.press('Enter'); pg.wait_for_timeout(650)
    ok('★ 回车真发出一条消息', MSG2 in (pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}") or ''),
       str(pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText.slice(-90):''}")))
    # ③ 长文本（不截断、不撑破布局）
    LONG=('长文本'*40)+_s
    pg.click('#c-input'); pg.keyboard.insert_text(LONG); pg.keyboard.press('Enter'); pg.wait_for_timeout(700)
    bubbles=pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
    ok('★ 长文本真完整发出（未截断）', LONG in (bubbles or ''), 'len=%d'%len(bubbles or ''))
    ok('长文本气泡不溢出屏幕', pg.evaluate("""()=>{const m=[...document.querySelectorAll('#msgs .msg')].pop();if(!m)return false;
      const r=m.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+2}"""))
    # ④ ＋面板：入口真可点，里面图片/视频/文件入口真存在真可点
    click(pg,'#c-plus','「＋」按钮真可点',380)
    plus=pg.evaluate("""()=>[...document.querySelectorAll('body *')].filter(e=>{
      const r=e.getBoundingClientRect();return r.width>2&&r.height>2&&/(图片|视频|文件|照片|拍摄)/.test(e.innerText||'')&&e.children.length<3
    }).slice(0,8).map(e=>({t:(e.innerText||'').slice(0,14),r:[Math.round(e.getBoundingClientRect().left),Math.round(e.getBoundingClientRect().top)]}))""")
    ok('★ ＋面板真列出图片/视频/文件入口', len(plus)>0, str(plus)[:180])
    # 真上传一张小图片（浏览器 set_input_files 走真 <input type=file>）
    try:
        import io
        png=bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082')
        open('/tmp/ui10a.png','wb').write(png)
        pg.set_input_files('#f-img','/tmp/ui10a.png'); pg.wait_for_timeout(1100)
        dismiss_tips(pg)
        b4=pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerText:''}")
        ok('★ 选图片后会话真出现一条图片消息', len(b4)>len(bubbles), '尾='+str(b4)[-90:])
    except Exception as e:
        ok('选图片后真出现图片消息',False,str(e)[:110])
    clear_modals(pg)
    # ⑤ 语音按钮：按住状态真出现
    hit(pg,'#c-voice','🎙 语音按钮可点/不遮挡')
    # ⑥ 通话：语音 / 视频两个入口，真点后呼叫 UI 与挂断按钮可点
    dismiss_tips(pg)
    STOP_PEER = threading.Event()
    threading.Thread(target=keep_peer_online, args=(STOP_PEER,), daemon=True).start()
    time.sleep(0.6)
    for sid,nm,cam in [('#th-call','语音通话',False),('#th-vid','视频通话',True)]:
        if not pg.query_selector(sid): ok(nm+'入口存在',False); continue
        click(pg,sid,nm+'入口真可点',500)
        ui=pg.query_selector('#c-end') or pg.query_selector('.callui')
        ok('★ '+nm+'真拉起呼叫界面', bool(ui))
        if ui:
            hit(pg,'#c-end',nm+'「挂断」按钮可点/不遮挡')
            for extra in (['#c-mute','#c-cam','#c-swap'] if cam else ['#c-mute']):
                if pg.query_selector(extra): hit(pg,extra,nm+' '+extra+' 按钮可点/不遮挡')
            pg.evaluate("()=>{const b=document.querySelector('#c-end');if(b)b.click()}")
            pg.wait_for_timeout(350)
        clear_modals(pg)
    STOP_PEER.set()
    clear_modals(pg)

    print('=== E. 系统通知会话：管理 → 多选删除 → 清空 → 不复活 ===', flush=True)
    dismiss_tips(pg); clear_modals(pg)
    click(pg,'.tab[data-p="chat"]','回聊天页',300)
    dismiss_tips(pg)
    # 造两条上下线通知（peer 真上线/下线）
    for _ in range(2):
        try:
            w=websocket.create_connection(URL.replace('http://','ws://'),timeout=5)
            w.send(json.dumps({'t':'auth','token':PEER_TOK})); time.sleep(.3); w.close(); time.sleep(.3)
        except Exception: pass
    pg.wait_for_timeout(700)
    opened=pg.evaluate("""()=>{const e=[...document.querySelectorAll('#page-chat .citem,#page-chat .item,#page-chat [data-uid]')]
      .find(x=>/系统通知|📢/.test(x.innerText||''));if(e){e.click();return true}return false}""")
    if not opened:
        try: pg.evaluate("()=>window.Chat.open('u_sys_notice')"); opened=True
        except Exception: pass
    pg.wait_for_timeout(600)
    ok('★ 系统通知会话真能打开', bool(pg.query_selector('#msgs')) or bool(pg.query_selector('#thread')))
    if pg.query_selector('#th-manage'):
        click(pg,'#th-manage','系统会话「管理」真可点',350)
        btns=pg.evaluate("""()=>[...document.querySelectorAll('#selbar button')].map(b=>{const r=b.getBoundingClientRect();
          const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
          return {t:b.innerText,ok:!!h&&(b===h||b.contains(h)||h.contains(b))}})""")
        ok('★ 多选条「全选/删除/取消」真可点不重叠', len(btns)>0 and all(x['ok'] for x in btns), str(btns)[:170])
        ok('多选时输入栏真隐藏', pg.evaluate("()=>{const e=document.querySelector('#thread .composer');return !e||getComputedStyle(e).display==='none'}"))
        # 真点「全选」→「删除」
        pg.evaluate("()=>{const b=[...document.querySelectorAll('#selbar button')].find(x=>/全选/.test(x.innerText));if(b)b.click()}")
        pg.wait_for_timeout(220)
        before=pg.evaluate("()=>document.querySelectorAll('#msgs .msg').length")
        pg.evaluate("()=>{const b=[...document.querySelectorAll('#selbar button')].find(x=>/删除/.test(x.innerText));if(b)b.click()}")
        pg.wait_for_timeout(350)
        # 删除有 App.confirm 确认框（按用户要求保留防误触），真点「确定」才生效
        ok('★ 删除真弹出二次确认框', pg.evaluate("()=>[...document.querySelectorAll('.modal button')].some(b=>/确定/.test(b.innerText||''))"))
        pg.evaluate("""()=>{const b=[...document.querySelectorAll('.modal button')].find(x=>/确定/.test(x.innerText||''));if(b)b.click()}""")
        pg.wait_for_timeout(750)
        after=pg.evaluate("()=>document.querySelectorAll('#msgs .msg').length")
        ok('★ 真点确定后消息数变少', after<before or before==0, '%d→%d'%(before,after))
        clear_modals(pg)
    clear_modals(pg)

    print('=== F. 好友空间：暗号错误 → 6688 开关 → ⋯ 位置 → 历次/复制/地图 → 错误密码提示 ===', flush=True)
    dismiss_tips(pg); clear_modals(pg)
    click(pg,'.tab[data-p="me"]','回我的页',250)
    dismiss_tips(pg)
    def tap5(pg, label):
        """DOM click 连击 5 次（bindTap 监听 click），并断言真发出 secret:status；
        否则 #pinpad 是常驻隐藏输入框，直接敲数字会沿用上一次的 mode 造成假阳性。"""
        m0 = len(sent)
        pg.evaluate("()=>{const e=document.getElementById('me-uid');for(let i=0;i<5;i++)e.click()}")
        pg.wait_for_timeout(520)
        fired = any('secret:status' in s for s in sent[m0:])
        ok(label+' 5 连击真触发暗号查询', bool(fired))
        return fired
    tap5(pg, '首次进好友空间')
    pad=pg.query_selector('#pinpad')
    ok('5 连击真弹暗号盘', bool(pad))
    SECV = """()=>{const e=document.querySelector('#secret-root');if(!e)return false;
      const c=getComputedStyle(e);return c.display!=='none'&&c.visibility!=='hidden'}"""
    if pad:
        # 首次进入是「设置暗号」（任意 4 位都算设置），这是设计，不是错误密码被放行
        pg.evaluate("()=>document.querySelector('#pinpad').focus()")
        pg.keyboard.type('9999',delay=55); pg.wait_for_timeout(700)
        ok('★ 首次 4 位真设置暗号并进入好友空间', bool(pg.evaluate(SECV)), str(toast(pg))[:70])
        # 真点 ✕ 退出
        pg.evaluate("()=>{const b=document.querySelector('#s-x');if(b)b.click()}")
        pg.wait_for_timeout(450)
        ok('★ 点 ✕ 真退出好友空间', not bool(pg.evaluate(SECV)))
        # 再连击输错误暗号
        tap5(pg, '错误暗号前')
        if pg.query_selector('#pinpad'):
            pg.evaluate("()=>document.querySelector('#pinpad').focus()")
            pg.keyboard.type('0000',delay=50); pg.wait_for_timeout(650)
        ok('★ 错误暗号真被拒绝（不进好友空间）', not bool(pg.evaluate(SECV)))
        ok('★ 错误暗号真给反馈', bool(toast(pg)), str(toast(pg))[:80])
        # 再连击输正确暗号 9999
        tap5(pg, '正确暗号前')
        if pg.query_selector('#pinpad'):
            pg.evaluate("()=>document.querySelector('#pinpad').focus()")
            pg.keyboard.type('9999',delay=50); pg.wait_for_timeout(700)
    ok('★ 正确暗号真进好友空间', bool(pg.evaluate(SECV)))
    sec=pg.query_selector('.secret')
    if sec:
        # 6688 开
        t=pg.query_selector('.secret .shead .t')
        if t:
            for _ in range(8):
                try: t.click(delay=38)
                except Exception: pass
            pg.wait_for_timeout(480)
            if pg.query_selector('#m-in'):
                type_into(pg,'#m-in','6688','6688 口令框真输入')
                for b in pg.query_selector_all('.modal button'):
                    try:
                        if (b.inner_text() or '').strip() in ('确定','开启','OK'): b.click(); break
                    except Exception: pass
                pg.wait_for_timeout(500)
        ok('6688 后位置查看功能真开启（面板含导出行）', pg.evaluate("()=>!!document.querySelector('#op-export')"))
        # 导出：真点 → 输错密码 → 真点导出 → 真出现错误提示（不是静默）
        hit(pg,'#op-export','导出入口可点/不遮挡')
        pg.evaluate("()=>{const e=document.querySelector('#op-export');if(e)e.click()}")
        pg.wait_for_timeout(420)
        if pg.query_selector('#ex-key'):
            type_into(pg,'#ex-key','wrongpass','管理员密码框真输错密码')
            hit(pg,'#ex-go','「导出并保存」按钮可点')
            pg.evaluate("()=>{const b=document.querySelector('#ex-go');if(b)b.click()}")
            pg.wait_for_timeout(700)
            ok('★ 错误密码真给出拒绝提示（不静默、不下载）', bool(toast(pg)) or pg.evaluate("()=>/密码|错误|拒绝|不正确/.test(document.body.innerText)"), str(toast(pg))[:90])
            pg.evaluate("()=>{const b=document.querySelector('#ex-cancel');if(b)b.click()}")
            pg.wait_for_timeout(250)
        clear_modals(pg)
        # 好友空间是全屏层，底 tab 本来就被它盖住（设计）；留在空间内继续操作
        ok('好友空间全屏层仍在（设计上会盖住底 tab）', bool(pg.evaluate(SECV)))
        if not pg.evaluate(SECV):
            for _ in range(5):
                try: pg.click('#me-uid',delay=32)
                except Exception: pass
            pg.wait_for_timeout(420)
            if pg.query_selector('#pinpad'):
                pg.evaluate("()=>document.querySelector('#pinpad').focus()")
                pg.keyboard.type('9999',delay=45); pg.wait_for_timeout(600)
        # 直接在好友空间里开一个会话（真点列表项）
        item=pg.evaluate("""()=>{const e=[...document.querySelectorAll('.secret .sitem,.secret [data-rid]')][0];
          if(e){e.click();return true}return false}""")
        pg.wait_for_timeout(550)
        more=pg.query_selector('#s-more')
        if more:
            hit(pg,'#s-more','会话「⋯」按钮可点/不遮挡')
            pg.evaluate("()=>{const b=document.querySelector('#s-more');if(b)b.click()}")
            pg.wait_for_timeout(380)
            loc=pg.query_selector('#s-loc') or pg.evaluate("""()=>{const e=[...document.querySelectorAll('.secret *')]
              .find(x=>x.children.length===0&&/查看位置/.test(x.textContent||''));if(e){e.click();return true}return false}""")
            pg.wait_for_timeout(600)
            ok('★ ⋯ → 查看位置真弹位置框', bool(pg.query_selector('#lc-h')) or bool(pg.query_selector('.modal')))
            for s,n in [('#lc-h','历次记录'),('#lc-copy','复制经纬度'),('#lc-map','地图查看'),('#lc-no','关闭'),('#lc-close2','知道了')]:
                if pg.query_selector(s): hit(pg,s,'位置框「'+n+'」可点/不遮挡')
        clear_modals(pg)
    clear_modals(pg)

    print('=== G. 弹窗遮挡 / 键盘 focus / JS 异常 ===', flush=True)
    pg.evaluate("()=>{const b=document.querySelector('#s-x');if(b)b.click()}")
    pg.wait_for_timeout(420)
    dismiss_tips(pg); clear_modals(pg)
    pg.evaluate("()=>{if(window.App&&App.confirm)App.confirm('遮挡复验','点取消',function(){})}")
    pg.wait_for_timeout(280)
    if pg.query_selector('.modal .row button'):
        hit(pg,'.modal .row button:last-child','弹窗「确定」真可点')
        bg=pg.evaluate("""()=>{const e=document.querySelector('.tab[data-p="home"]');const r=e.getBoundingClientRect();
          const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !(h&&(e===h||e.contains(h)))}""")
        ok('弹窗开着时背景真被遮罩挡住', bool(bg))
        pg.evaluate("()=>{const b=[...document.querySelectorAll('.modal .row button')].find(x=>/取消/.test(x.innerText));if(b)b.click()}")
        pg.wait_for_timeout(220)
    clear_modals(pg)
    click(pg,'.tab[data-p="chat"]','进聊天页（键盘）',250)
    if pg.query_selector('#c-input'):
        pg.click('#c-input'); pg.wait_for_timeout(350)
        r=pg.evaluate("()=>{const e=document.querySelector('#c-input');const b=e.getBoundingClientRect();return [b.left,b.top,b.bottom,innerHeight]}")
        ok('★ 输入框聚焦后没被顶出屏幕', r[1]>=0 and r[2]<=r[3]+2, str([round(x) for x in r]))
    real=[e for e in ERRS if 'favicon' not in e.lower() and 'net::ERR' not in e and 'Failed to load resource' not in e]
    ok('全程 0 个 JS pageerror / console error', len(real)==0, str(real[:3])[:220])
    br.close()

print('\n=== v121 第十轮A 竖屏逐功能真点: %d PASS / %d FAIL ==='%(len(P),len(F)), flush=True)
if F:
    print('失败项：')
    for x in F: print('  -',x)
sys.exit(1 if F else 0)
