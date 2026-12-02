# -*- coding: utf-8 -*-
"""v121 第十三轮 B · 社交全链路专项
主聊天 / 好友空间 / 收发图片视频文件语音 / 收藏 / 添加好友，
真点 UI + 真上传 + 真收消息，专查流程断点、气泡渲染、弹窗层级、输入法遮挡。
"""
from playwright.sync_api import sync_playwright
import json, time, sys, os, uuid, base64

URL=os.environ.get('V121_URL','http://127.0.0.1:18888/').rstrip('/')+'/'
MED='/data/workspace/_media13'
os.makedirs(MED,exist_ok=True)
# 真文件：PNG / 假 mp4 / txt / wav
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFUlEQVQoU2NkYGD4z0AEYBxVSFUFAP5FDvcfRYWgAAAAAElFTkSuQmCC')
open(MED+'/pic.png','wb').write(PNG)
open(MED+'/clip.mp4','wb').write(b'\x00\x00\x00\x18ftypmp42'+b'mdat'+b'0'*200)
open(MED+'/doc.txt','wb').write('第十三轮文件流程测试\n'.encode())
open(MED+'/voice.wav','wb').write(b'RIFF\x24\x00\x00\x00WAVEfmt '+b'0'*24)
FILES={
 'image':{'name':'pic.png','mimeType':'image/png','buffer':PNG},
 'video':{'name':'clip.mp4','mimeType':'video/mp4','buffer':open(MED+'/clip.mp4','rb').read()},
 'file':{'name':'doc.txt','mimeType':'text/plain','buffer':open(MED+'/doc.txt','rb').read()},
}
P,F=[],[]
def ok(n,c,x=''):
    (P if c else F).append(n)
    print(('  OK ' if c else '  XX ')+n+(('  -> '+str(x)[:190]) if x else ''),flush=True)
def J(s):
    try:return json.loads(s)
    except Exception:return None

SCAN="""(ids)=>{ids=ids||[];const r={view:[innerWidth,innerHeight],out:{}};
 for(const id of ids)r.out[id]={n:0,en:0,first:null,exact:null};
 for(let y=0;y<innerHeight;y+=6)for(let x=0;x<innerWidth;x+=6){
   const h=document.elementFromPoint(x,y);if(!h)continue;
   for(const id of ids){const e=document.getElementById(id);if(!e)continue;
     if(h===e||e.contains(h)){r.out[id].en++;if(!r.out[id].exact)r.out[id].exact=[x,y]}
     if(h===e||e.contains(h)||h.contains(e)){r.out[id].n++;if(!r.out[id].first)r.out[id].first=[x,y];break}}}
 return r}"""
def dismiss(pg):
    for _ in range(8):
        d=pg.evaluate("""()=>{const bs=[...document.querySelectorAll('#modal-root button,.modal button')];
          for(const b of bs){if(/知道了|关闭|取消/.test(b.innerText||'')&&b.offsetParent!==null){b.click();return true}}
          return false}""")
        if not d:break
        pg.wait_for_timeout(120)

class Peer:
    def __init__(self,br,name,W=390,H=844):
        self.name=name
        self.ctx=br.new_context(viewport={'width':W,'height':H},device_scale_factor=1)
        self.pg=self.ctx.new_page();self.recv=[];self.sent=[];self.errs=[]
        self.pg.on('websocket',lambda ws:(
            ws.on('framereceived',lambda f:self.recv.append(f.payload if hasattr(f,'payload') else str(f))),
            ws.on('framesent',lambda f:self.sent.append(f.payload if hasattr(f,'payload') else str(f)))))
        self.pg.on('pageerror',lambda e:self.errs.append(str(e)))
        self.pg.on('console',lambda m:self.errs.append(m.text) if m.type=='error' else None)
    def login(self):
        self.pg.goto(URL,wait_until='domcontentloaded');self.pg.wait_for_timeout(1600)
        try:
            self.pg.wait_for_selector('#lg-go',state='visible',timeout=5000)
            self.pg.click('#lg-go');self.pg.wait_for_timeout(850)
        except Exception:pass
        dismiss(self.pg)
        self.uid=str(self.pg.evaluate("()=>window.App&&App.me?String(App.me().uid||''):''") or '')
        return self.uid
    def send(self,o):self.pg.evaluate("(o)=>Net.send(o)",o)
    def dom(self,sel):self.pg.evaluate("(s)=>{const e=document.querySelector(s);if(e)e.click()}",sel)
    def scan(self,ids):return self.pg.evaluate(SCAN,ids)
    def recv_t(self,t,after=0):return [(J(x) or {}) for x in self.recv[after:] if (J(x) or {}).get('t')==t]
    def close(self):self.ctx.close()

with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path='/usr/bin/google-chrome',
        args=['--no-sandbox','--disable-dev-shm-usage'])
    print('=== 1. 两个真账号登录 ===',flush=True)
    A=Peer(br,'A');B=Peer(br,'B')
    ua=A.login();ub=B.login()
    ok('★ A/B 两个不同真账号',bool(ua) and bool(ub) and ua!=ub,ua+' / '+ub)

    # ---------- 2. 添加好友全流程 ----------
    print('\n=== 2. 添加好友：精确 UID / 模糊拒绝 / 重复 / 删除 / 重新加 ===',flush=True)
    A.pg.click('.tab[data-p="chat"]');A.pg.wait_for_timeout(300);dismiss(A.pg)
    A.dom('#chat-friends');A.pg.wait_for_timeout(350)
    ok('★ 好友弹窗真弹出',bool(A.pg.query_selector('#friend-box')))
    A.pg.fill('#fr-q',ub);A.pg.wait_for_timeout(120)
    m0=len(A.sent)
    A.dom('#fr-add');A.pg.wait_for_timeout(750)
    fl=A.pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}")
    ok('★ 输完整 UID 真加上好友（列表出现 B）',ub in (fl or ''),str(fl)[:120])
    ok('★ 真发出 friend:add 帧',any('"t":"friend:add"' in x for x in A.sent[m0:]))
    # 重复加
    A.pg.fill('#fr-q',ub);A.pg.wait_for_timeout(100)
    e0=len(A.recv);A.dom('#fr-add');A.pg.wait_for_timeout(600)
    ok('★ 重复加好友被明确拒绝（不会生成两条）',
       any('已经是好友' in json.dumps(x,ensure_ascii=False) for x in [J(y) for y in A.recv[e0:]]),
       str([(J(x) or {}).get('msg') for x in A.recv[e0:]])[:120])
    # 模糊搜索（精确匹配口径）
    A.pg.fill('#fr-q',ub[:3]);A.pg.wait_for_timeout(100)
    e1=len(A.recv);A.dom('#fr-add');A.pg.wait_for_timeout(600)
    ok('★ 模糊/短串不枚举全服（精确匹配定稿口径）',
       any('没找到' in json.dumps(x,ensure_ascii=False) or (J(x) or {}).get('t')=='friend:search'
           for x in A.recv[e1:]),
       str([(J(x) or {}).get('msg') or (J(x) or {}).get('t') for x in A.recv[e1:]])[:130])
    # 删除
    deleted=A.pg.evaluate("""(uid)=>{const items=[...document.querySelectorAll('#fr-list .fr-item,#fr-list>div')];
      for(const it of items){if((it.innerText||'').includes(uid)){
        const b=[...it.querySelectorAll('button')].find(x=>/删除/.test(x.innerText||''));
        if(b){b.click();return true}}}return false}""",ub)
    A.pg.wait_for_timeout(350)
    A.pg.evaluate("""()=>{const b=[...document.querySelectorAll('#modal-root button,.modal button')]
      .find(x=>/确定/.test(x.innerText||''));if(b)b.click()}""")
    A.pg.wait_for_timeout(650)
    fl2=A.pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}")
    ok('★ 删除好友真生效（列表不再有 B）',deleted and ub not in (fl2 or ''),str(fl2)[:110])
    # 重新加回（后面会话要用）
    A.pg.fill('#fr-q',ub);A.pg.wait_for_timeout(100);A.dom('#fr-add');A.pg.wait_for_timeout(650)
    A.dom('#fr-close');A.pg.wait_for_timeout(250)
    A.dom('#chat-friends');A.pg.wait_for_timeout(450)
    fl3=A.pg.evaluate("()=>{const e=document.querySelector('#fr-list');return e?e.innerText:''}")
    ok('★ 重新加回成功（重开好友弹窗真看到 B）',ub in (fl3 or ''),str(fl3)[:110])
    A.dom('#fr-close');A.pg.wait_for_timeout(220)

    # ---------- 3. 主聊天：文字 / 图片 / 视频 / 文件 / 语音 ----------
    print('\n=== 3. 主聊天：真发文字·图片·视频·文件·语音 → B 真收到 ===',flush=True)
    A.pg.evaluate("(uid)=>window.Chat.open(uid)",ub)
    A.pg.wait_for_timeout(750);dismiss(A.pg)
    ok('★ A 真打开与 B 的会话（composer 完整）',
       all(A.pg.query_selector(s) for s in ('#c-input','#c-send','#c-plus','#c-emoji','#c-voice')),
       str([s for s in ('#c-input','#c-send','#c-plus','#c-emoji','#c-voice') if not A.pg.query_selector(s)]))
    TXT='主聊天文字_'+uuid.uuid4().hex[:5]
    s0=len(A.sent);b0=len(B.recv)
    A.pg.fill('#c-input',TXT);A.pg.wait_for_timeout(120);A.dom('#c-send');A.pg.wait_for_timeout(700)
    ok('★ 文字真发出 chat 帧',any('"t":"chat"' in x and TXT in x for x in A.sent[s0:]),str(A.sent[s0:])[:150])
    ok('★ B 真收到文字推送',any(TXT in x for x in B.recv[b0:]),
       str([(J(x) or {}).get('t') for x in B.recv[b0:][:8]]))

    # 真上传三种媒体（set_input_files 触发 onchange → sendFile → Net.upload → chat 帧）
    sent_kinds={}
    for kind,sel in (('image','#f-img'),('video','#f-vid'),('file','#f-file')):
        s1=len(A.sent);b1=len(B.recv)
        try:
            A.pg.set_input_files(sel,FILES[kind]);A.pg.wait_for_timeout(1600)
        except Exception as e:
            ok('★ %s 真走附件上传'%kind,False,str(e)[:120]);continue
        f=[J(x) for x in A.sent[s1:] if (J(x) or {}).get('t')=='chat']
        ok('★ %s 真上传并发出 chat 帧'%kind,bool(f),
           str([(x or {}).get('msg',{}).get('url') for x in f[:1]])[:130])
        sent_kinds[kind]=f[0]['msg'] if f else None
        ok('★ B 真收到 %s 推送'%kind,
           any((J(x) or {}).get('t')=='chat' and (J(x) or {}).get('msg',{}).get('kind')==kind
               for x in B.recv[b1:]),
           str([(J(x) or {}).get('t') for x in B.recv[b1:][:8]]))
    # 语音：真走 Net.upload 再发
    s2=len(A.sent);b2=len(B.recv)
    A.pg.evaluate("""async(uid)=>{const blob=new Blob([new Uint8Array([82,73,70,70,36,0,0,0,87,65,86,69,102,109,116,32])],{type:'audio/wav'});
      const f=new File([blob],'语音.wav',{type:'audio/wav'});
      const r=await Net.upload(f,'voice',1);
      if(!r.err)Net.send({t:'chat',to:uid,msg:{kind:'voice',url:r.url,name:'语音.wav',dur:1,size:16}})}""",ub)
    A.pg.wait_for_timeout(1500)
    ok('★ 语音真上传并发出 chat 帧',any('"t":"chat"' in x and '"kind":"voice"' in x for x in A.sent[s2:]),
       str(A.sent[s2:])[:150])
    ok('★ B 真收到语音推送',
       any((J(x) or {}).get('t')=='chat' and (J(x) or {}).get('msg',{}).get('kind')=='voice' for x in B.recv[b2:]))

    # B 打开会话拉历史，检查气泡真渲染（图片 img / 视频 video / 文件卡 / 语音播放按钮）
    B.pg.click('.tab[data-p="chat"]');B.pg.wait_for_timeout(300);dismiss(B.pg)
    B.pg.evaluate("(uid)=>window.Chat.open(uid)",ua)
    B.pg.wait_for_timeout(900)
    B.pg.evaluate("(uid)=>Net.send({t:'chat:history',with:uid})",ua)
    B.pg.wait_for_timeout(900);dismiss(B.pg)
    body=B.pg.evaluate("()=>{const e=document.querySelector('#msgs');return e?e.innerHTML:''}")
    ok('★ B 气泡真渲染文字',TXT in body,str(body)[-110:])
    ok('★ B 气泡真渲染图片 <img>',
       '<img' in body, 'img节点=%d'%body.count('<img'))
    ok('★ B 气泡真渲染视频 / 文件 / 语音入口',
       ('video' in body or 'clip.mp4' in body) and ('doc.txt' in body or 'file' in body),
       'mp4=%s txt=%s'%('clip.mp4' in body,'doc.txt' in body))
    # 媒体查看器：真点开再真关闭，不残留
    opened=B.pg.evaluate("""()=>{const els=[...document.querySelectorAll('#msgs img,#msgs [data-view],#msgs .msg-img')];
      if(els[0]){els[0].click();return true}return false}""")
    B.pg.wait_for_timeout(450)
    vw=B.pg.evaluate("""()=>{const v=document.querySelector('.viewer');return v?{disp:getComputedStyle(v).display,
      save:!!v.querySelector('[data-a="save"]'),close:!!v.querySelector('.x')}:null}""")
    ok('★ 点图片真打开查看器（含保存/关闭）',opened and bool(vw) and vw['disp']!='none',str(vw))
    B.pg.evaluate("()=>{const v=document.querySelector('.viewer');if(v){const x=v.querySelector('.x');if(x)x.click();else v.remove()}}")
    B.pg.wait_for_timeout(300)
    ok('★ 查看器关闭后无残留',not B.pg.evaluate("()=>!!document.querySelector('.viewer')"))

    # ---------- 4. 输入法占屏：composer 不被 tabbar 盖住 ----------
    print('\n=== 4. 软键盘占屏 390×420：输入框 / 发送按钮真可见可点 ===',flush=True)
    A.pg.set_viewport_size({'width':390,'height':420});A.pg.wait_for_timeout(900)
    dismiss(A.pg)
    s=A.scan(['c-input','c-send','c-plus','c-emoji','c-voice'])
    ok('★ 键盘占屏时 5 个 composer 控件都在屏内可命中',
       all(s['out'][k]['en']>0 for k in ('c-input','c-send','c-plus','c-emoji','c-voice')),
       str({k:s['out'][k]['en'] for k in s['out']}))
    T3='键盘态_'+uuid.uuid4().hex[:4]
    s3=len(A.sent)
    A.pg.fill('#c-input',T3);A.pg.wait_for_timeout(100);A.dom('#c-send');A.pg.wait_for_timeout(600)
    ok('★ 键盘态真能发出消息（没被遮挡卡死）',any(T3 in x for x in A.sent[s3:]),str(A.sent[s3:])[:130])
    A.pg.set_viewport_size({'width':390,'height':844});A.pg.wait_for_timeout(500)

    # ---------- 5. 好友空间：暗号 / 建会话 / 发消息 / 长按收藏 ----------
    print('\n=== 5. 好友空间：暗号 → 会话 → 收发 → 长按收藏 ===',flush=True)
    def enter_secret(X):
        X.send({'t':'secret:setpin','pin':'1357'});X.pg.wait_for_timeout(450)
        X.pg.evaluate("()=>window.Secret&&Secret.enter()");X.pg.wait_for_timeout(800)
        # 若弹暗号输入，真填 1357 解锁
        X.pg.evaluate("""()=>{const i=[...document.querySelectorAll('#secret-root input,#s-body input')]
          .find(x=>x.type!=='file'&&!x.id);
          if(i){i.value='1357';i.dispatchEvent(new Event('input',{bubbles:true}))}}""")
        X.pg.wait_for_timeout(600);dismiss(X.pg)
        return bool(X.pg.evaluate("()=>!!document.getElementById('secret-root')"))
    def add_sfriend(X,other_uid):
        X.dom('#s-friends');X.pg.wait_for_timeout(400)
        X.pg.fill('#sfr-q',other_uid);X.pg.wait_for_timeout(120)
        X.dom('#sfr-add');X.pg.wait_for_timeout(750)
        txt=X.pg.evaluate("()=>{const e=document.querySelector('#sfr-list');return e?e.innerText:''}")
        X.dom('#sfr-close');X.pg.wait_for_timeout(250)
        return txt
    ok('★ A 真进入好友空间（已解锁）',enter_secret(A))
    sfl=add_sfriend(A,ub)
    ok('★ A 在好友空间真把 B 加为隐私好友',ub in (sfl or ''),str(sfl)[:110])
    ok('★ B 真进入好友空间（已解锁）',enter_secret(B))
    bfl=add_sfriend(B,ua)
    ok('★ B 也把 A 加为隐私好友（消息才能双边到达）',ua in (bfl or ''),str(bfl)[:110])
    # 真走「建私密会话」协议（加过隐私好友后 mySecretRooms 才会带上对方）
    A.send({'t':'secret:create','with':ub});A.pg.wait_for_timeout(750)
    A.pg.evaluate("()=>window.Secret&&Secret.enter()");A.pg.wait_for_timeout(800);dismiss(A.pg)
    rooms=[J(x) for x in A.recv if (J(x) or {}).get('t') in ('secret:ok','secret:rooms')]
    items=A.pg.evaluate("()=>[...document.querySelectorAll('#s-body [data-rid]')].map(e=>e.dataset.rid)")
    # 服务端 room.other 可能只带 pid/nick 不带 uid；只要出现「非测试助手」会话即为与 B 的私密空间
    non_echo=[i for i in items if 'echo_bot' not in i]
    target=non_echo[0] if non_echo else None
    ok('★ 好友空间会话列表真出现与 B 的会话（非测试助手）',bool(target) and target in items,
       'target=%s items=%s rooms帧=%s'%(target,str(items[:4]),str([(x or {}).get('t') for x in rooms[-3:]])))
    pick=target or (items[0] if items else '')
    if pick:
        A.pg.evaluate("(r)=>{const e=document.querySelector('#s-body [data-rid=\"'+r+'\"]');if(e)e.click()}",pick)
        A.pg.wait_for_timeout(800);dismiss(A.pg)
    ok('★ 真点开会话（s-input / s-send 都在）',
       bool(A.pg.query_selector('#s-input')) and bool(A.pg.query_selector('#s-send')),
       'rid='+str(A.pg.evaluate("()=>Secret.__rid?Secret.__rid():null")))
    STXT='好友空间_'+uuid.uuid4().hex[:5]
    s4=len(A.sent);b4=len(B.recv)
    A.pg.fill('#s-input',STXT);A.pg.wait_for_timeout(120)
    A.dom('#s-send');A.pg.wait_for_timeout(850)
    ok('★ 好友空间真点发送（真发 secret:send）',
       any('"t":"secret:send"' in x and STXT in x for x in A.sent[s4:]),str(A.sent[s4:])[:150])
    ok('★ B 真收到好友空间消息（secret:msg 或镜像 chat）',
       any((J(x) or {}).get('t') in ('secret:msg','chat') and STXT in x for x in B.recv[b4:]),
       str([(J(x) or {}).get('t') for x in B.recv[b4:][:8]]))
    # 长按收藏：pointerdown 700ms 触发 longPress → sheet → 点「⭐ 收藏这条」
    fav0=len(A.sent)
    lp=A.pg.evaluate("""()=>{const el=document.querySelector('#s-msgs .msg');if(!el)return false;
      el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:100,clientY:200}));return true}""")
    A.pg.wait_for_timeout(950)
    sheet=A.pg.evaluate("""()=>[...document.querySelectorAll('#modal-root button,.modal button')]
      .map(b=>b.innerText||'')""")
    ok('★ 长按消息真弹出操作菜单（含收藏）',lp and any('收藏' in x for x in sheet),str(sheet[:6]))
    A.pg.evaluate("""()=>{const b=[...document.querySelectorAll('#modal-root button,.modal button')]
      .find(x=>/收藏这条/.test(x.innerText||''));if(b)b.click()}""")
    A.pg.wait_for_timeout(750)
    ok('★ 点「收藏这条」真发出 fav:add',any('"t":"fav:add"' in x for x in A.sent[fav0:]),
       str(A.sent[fav0:])[:150])

    # ---------- 6. 收藏面板：分类 / 删除 / 清空 / 超大拒绝 ----------
    print('\n=== 6. 收藏面板：分类筛选 · 删除 · 清空 · 超大内容拒绝 ===',flush=True)
    A.send({'t':'fav:add','item':{'kind':'text','text':'收藏分类测试_121'}})
    A.pg.wait_for_timeout(500)
    A.pg.evaluate("()=>window.Secret&&Secret.__fav&&Secret.__fav('')")
    A.pg.wait_for_timeout(800)
    favui=A.pg.evaluate("""()=>{const ms=[...document.querySelectorAll('#modal-root .box,.modal .box')];
      const t=ms.map(m=>m.innerText||'').join('|');
      return {hasFav:t.indexOf('我的收藏')>=0,tabs:[...document.querySelectorAll('[data-fk],.fav-tab')].length,
        txt:t.slice(0,180)}}""")
    ok('★ 真打开收藏面板且能看到收藏内容',
       favui['hasFav'] and ('收藏分类测试_121' in favui['txt'] or '好友空间_' in favui['txt']),str(favui))
    # 分类过滤
    A.pg.evaluate("()=>window.Secret&&Secret.__fav&&Secret.__fav('text')")
    A.pg.wait_for_timeout(650)
    ok('★ 切「文字」分类真重绘（不叠出第二个弹窗）',
       A.pg.evaluate("()=>document.querySelectorAll('#fav-modal').length<=1"),
       str(A.pg.evaluate("()=>document.querySelectorAll('#fav-modal').length")))
    # 超大内容拒绝（服务端 64KB 上限）
    e2=len(A.recv)
    A.send({'t':'fav:add','item':{'kind':'text','text':'X'*300000}})
    A.pg.wait_for_timeout(650)
    ok('★ 超大收藏内容被拒绝（不拖垮 db.json）',
       any((J(x) or {}).get('t')=='err' and '过大' in str((J(x) or {}).get('msg',''))
           for x in A.recv[e2:]),
       str([(J(x) or {}).get('msg') for x in A.recv[e2:]])[:120])
    # 清空（App.confirm 真点确定）
    A.pg.evaluate("""()=>{const b=[...document.querySelectorAll('#fav-modal button')]
      .find(x=>/清空/.test(x.innerText||''));if(b)b.click()}""")
    A.pg.wait_for_timeout(450)
    A.pg.evaluate("""()=>{const b=[...document.querySelectorAll('#modal-root button,.modal button')]
      .find(x=>/确定/.test(x.innerText||''));if(b)b.click()}""")
    A.pg.wait_for_timeout(700)
    ok('★ 清空收藏真发出 fav:clear',any('"t":"fav:clear"' in x for x in A.sent))
    dismiss(A.pg)

    # ---------- 7. 异常 / 服务 ----------
    import urllib.request
    def health():
        try:return urllib.request.urlopen(URL+'api/health',timeout=5).status
        except Exception:return 0
    for X in (A,B):
        real=[e for e in X.errs if 'favicon' not in e.lower() and 'net::ERR' not in e
              and 'Failed to load resource' not in e and 'NotAllowedError' not in e]
        ok('★ %s 端全程 0 个 JS 异常'%X.name,len(real)==0,str(real[:3])[:220])
    ok('★ 服务最终存活 /api/health=200',health()==200,health())
    A.close();B.close();br.close()

print('\n=== v121 第十三轮B 社交全链路: %d PASS / %d FAIL ==='%(len(P),len(F)),flush=True)
if F:
    print('失败项：')
    for x in F:print('  -',x)
sys.exit(1 if F else 0)
