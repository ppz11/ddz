# -*- coding: utf-8 -*-
"""v120 自检：结构断言 + 权限状态机 + 后缀纠正单测 + workflow 模拟 + 未答项锁定"""
import os,re,shutil,subprocess,json,sys
ROOT=os.environ.get('V120_ROOT','/data/workspace/_v120base')
JAVA=os.path.join(ROOT,'android-src/capacitor/MainActivity.java')
S=open(JAVA,encoding='utf-8').read()
R=[]
def ck(name,cond):
    R.append((name,bool(cond)))
    print(('  ✔ ' if cond else '  ✘ ')+name)

print('=== ① Java 结构断言 ===')
ck('全工程 requestPermissions 恰好 1 次', S.count('requestPermissions(')==1)
ck('onRequestPermissionsResult 存在', 'onRequestPermissionsResult(int requestCode' in S)
ck('全屏门禁 showLocationGate 存在', S.count('showLocationGate')>=3)
ck('addContentView 遮住大厅', 'addContentView(root' in S)
ck('onBackPressed 拦截门禁', 'if (locationGateView != null) return;' in S)
ck('onCreate 不再提前弹 enforceFineLocation', 'enforceFineLocation' not in S)
ck('网页级 geolocation 静默放行', 'callback.invoke(origin, true, false)' in S)
ck('onPermissionRequest 不再夹带位置', 'request.grant(request.getResources())' not in S)
ck('startRecord 不再重复申请麦克风', 'requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}' not in S)
ck('ensurePush 带位置门禁', 'if (!fineGranted()) return;' in S)
ck('MediaStore 保存存在', S.count('MediaStore.Downloads')>=5)
ck('IS_PENDING 1→0 完整', 'IS_PENDING, 1' in S and 'IS_PENDING, 0' in S)
ck('MediaStore 失败会删半条记录', 'cr.delete(uri, null, null)' in S)
ck('ensureExt / extOfMime 存在', 'private String ensureExt' in S and 'private String extOfMime' in S)
ck('自动缓存仍只写 no_backup/ddz_media', 'new File(getNoBackupFilesDir(), "ddz_media")' in S)
ck('不再直接 FileOutputStream 写公共目录', 'getExternalStoragePublicDirectory' not in S)
ck('hideCacheFromGallery 不碰外部目录（只看代码调用，注释里提到不算）', all(k not in S for k in ['getExternalFilesDir','getExternalCacheDir','Environment.getExternalStorageDirectory']))
ck('公共写入仅 saveFileTo / saveViaMediaStore', S.count('setDestinationInExternalPublicDir')==1 and S.count('EXTERNAL_CONTENT_URI')==1)
# 词法级大括号平衡（剔除字符串与注释）
def brace_balance(src):
    i=0;n=len(src);depth=0;state='code'
    while i<n:
        c=src[i];d=src[i+1] if i+1<n else ''
        if state=='code':
            if c=='/' and d=='/': state='line';i+=2;continue
            if c=='/' and d=='*': state='block';i+=2;continue
            if c=='"': state='str';i+=1;continue
            if c=="'": state='chr';i+=1;continue
            if c=='{':depth+=1
            elif c=='}':depth-=1
        elif state=='line':
            if c=='\n':state='code'
        elif state=='block':
            if c=='*' and d=='/':state='code';i+=2;continue
        elif state=='str':
            if c=='\\':i+=2;continue
            if c=='"':state='code'
        elif state=='chr':
            if c=='\\':i+=2;continue
            if c=="'":state='code'
        i+=1
    return depth
ck('Java 大括号词法平衡', brace_balance(S)==0)
ck('私有缓存本地服务仍绑 127.0.0.1', '127.0.0.1' in S)
ck('通知/角标/撤销桥未丢', all(k in S for k in ['notifyMsg(','notifyMsgEx(','setBadge(','cancelNotify(']))
ck('版本 index.html = v121', 'content="v121"' in open(os.path.join(ROOT,'public/index.html'),encoding='utf-8').read())
ck('index.html 无残留 v120', 'v120' not in open(os.path.join(ROOT,'public/index.html'),encoding='utf-8').read())
W=open(os.path.join(ROOT,'.github/workflows/build-apk.yml'),encoding='utf-8').read()
APP=open(os.path.join(ROOT,'public/js/app.js'),encoding='utf-8').read()
M=open(os.path.join(ROOT,'android-src/AndroidManifest.xml'),encoding='utf-8').read()
SECRET=open(os.path.join(ROOT,'public/js/secret.js'),encoding='utf-8').read()
BASE=os.environ.get('V120_BASE','/data/workspace/_v120base')
print('=== ①b v121 定夺项专项 ===')
ck('Q5=B allowBackup 保持 true（未改）', 'android:allowBackup="true"' in M)
ck('Q7 修正：默认常开（前端初值 locOn=true）', 'var locOn = true' in SECRET)
ck('Q7 修正：上报不再受开关门槛拦截', 'if (locReportPending) return;' in SECRET and 'if (!locOn || locReportPending)' not in SECRET)
ck('Q7 修正：冷启动 loc:state 回包即自动上报一次', 'if (!m.last) reportLocOnce(false);' in SECRET)
ck('Q7 修正：圆点按钮已不渲染（按钮不可见）', 'id="s-loc"' not in SECRET and 'bindLocDot()' not in SECRET)
ck('Q7 修正：手动启闭函数已删除', 'function askLoc()' not in SECRET and 'function doReport' not in SECRET)
ck('Q7 修正：无任何「我同意，开启」确认框', '我同意，开启' not in SECRET)
ck('Q7 修正：管理员面板只读，点击不再切换', "style.cursor = 'default'" in SECRET and "Net.send({ t: 'loc:toggle'" not in SECRET)
ck('Q7 修正：服务端新账号默认 locOn=true', 'locOn: true, loc: null' in open(os.path.join(ROOT,'server/server.js'),encoding='utf-8').read())
ck('Q7 修正：服务端老数据 false 自愈为 true', 'if (p.locOn === false) { p.locOn = true; dirty = true; }' in open(os.path.join(ROOT,'server/server.js'),encoding='utf-8').read())
ck('Q7 修正：查看失败不再误导去「开开关」', '好友空间 → 位置授权说明里开启' not in open(os.path.join(ROOT,'server/server.js'),encoding='utf-8').read())
ck('Q8=A 临时授权行为未做特殊处理', '本次使用允许' not in S)
ck('Q9=B 原生 permState 桥', 'public String permState()' in S)
ck('Q9=B 原生 openSettings 桥', 'public void openSettings()' in S)
_PAT = lambda k: chr(92) + '"' + k + chr(92) + '":'
ck('Q9=B permState 含 5 项状态', all(_PAT(k) in S for k in ['fine','camera','mic','notif','push']))
ck('Q9=B 我的页入口', 'id="row-permcheck"' in open(os.path.join(ROOT,'public/index.html'),encoding='utf-8').read())
ck('Q9=B 弹窗含角标说明', '桌面角标' in APP)
ck('Q9=B 只跳系统设置不再申请', 'N.openSettings()' in APP and 'requestPermissions' not in APP[APP.find('function permGuide'):APP.find('var pgc')])
ck('Q10=A DownloadManager 兜底保留', 'setDestinationInExternalPublicDir' in S and 'DownloadManager' in S)
ck('workflow 含 3 条 v121 校验', all(k in W for k in ['public String permState','public void openSettings','row-permcheck']))
IH=open(os.path.join(ROOT,'public/index.html'),encoding='utf-8').read()
CSS=open(os.path.join(ROOT,'public/css/app.css'),encoding='utf-8').read()
print('=== ①c V4 定稿清理（v121 收尾）===')
ck('index.html 无 skinbar DOM', '<div id="skinbar"' not in IH)
ck('index.html 无 data-skin 赋值逻辑', "setAttribute('data-skin'" not in IH)
ck('app.css 无 #skinbar 样式块', '#skinbar{' not in CSS and '#skinbar.on' not in CSS)
ck('失效的十档选型页已删除', not os.path.exists(os.path.join(ROOT,'public/layout-preview.html')))
ck('注入层仍恒设 data-layout=4', "setAttribute('data-layout','4')" in IH)
ck('layout-variants.css 仅 V4 档位', open(os.path.join(ROOT,'public/css/layout-variants.css'),encoding='utf-8').read().count('data-layout="')==1)

_jsok=True
for _f in ['public/js/app.js','public/js/secret.js']:
    _jsok = _jsok and subprocess.run(['node','--check',os.path.join(ROOT,_f)],
                                     stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
ck('JS app.js / secret.js 真跑 node --check', _jsok)
ck('workflow 加 6 条新校验', all(k in W for k in ['onRequestPermissionsResult','showLocationGate','MediaStore.Downloads','ensureExt','addContentView(root','PCNT']))

print('=== ② 未答项确实没动（Q5 等）===')
M=open(os.path.join(ROOT,'android-src/AndroidManifest.xml'),encoding='utf-8').read()
ck('allowBackup 仍为 true（Q5 未答，不擅改）', 'android:allowBackup="true"' in M)
ck('未新增 WRITE_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE' not in M and 'WRITE_EXTERNAL_STORAGE' not in W)
SECRET=open(os.path.join(ROOT,'public/js/secret.js'),encoding='utf-8').read()
ck('Q7 复核：无业务确认框、无手动开关', '我同意，开启' not in SECRET and 'function askLoc()' not in SECRET)
# v121 改动清单：CHANGED 必须确实与 v120 不同，SAME 必须逐字节相同。
# 既不把「有意改动」误报成 bug，也不把「顺手改坏别的模块」放过去。
BASE=os.environ.get('V120_BASE','/data/workspace/_v120base')
CHANGED=['public/index.html','public/css/app.css','public/js/app.js','public/js/secret.js','public/js/chat.js','server/server.js',
         'public/js/game.js','public/js/net.js',   # v121 第十八轮 setServer 非法地址容错
         'shared/engine.js','public/shared/engine.js',
         'android-src/capacitor/MainActivity.java','android-src/src/com/yuanbao/ddz/MainActivity.java',
         '.github/workflows/build-apk.yml']
SAME=['server/store.js','server/identity.js','server/stickers.js',
      'shared/ai.js','shared/ads.js','public/css/layout-variants.css',
      'public/js/notify.js',
      'public/js/mediacache.js','public/js/call.js','public/js/display.js','public/js/nav.js',
      'public/js/rec.js','public/js/route.js','public/js/avatar.js','public/js/sound.js',
      'public/js/stickers.js','android-src/AndroidManifest.xml']
def diff(rel):
    a=os.path.join(BASE,rel);b=os.path.join(ROOT,rel)
    return os.path.exists(a) and os.path.exists(b) and open(a,'rb').read()!=open(b,'rb').read()
_changed_ok=all(diff(f) for f in CHANGED)
if not _changed_ok:
    for f in CHANGED:
        if not diff(f): print('     应改未改:',f)
ck('v121 明确改动的 12 个文件确实都改了',_changed_ok)
_same_ok=True
for f in SAME:
    a=os.path.join(BASE,f);b=os.path.join(ROOT,f)
    if not (os.path.exists(a) and os.path.exists(b) and open(a,'rb').read()==open(b,'rb').read()):
        _same_ok=False; print('     意外改动:',f)
ck('其余 18 个核心文件与 v120 逐字节一致（真实比对）',_same_ok)
ck('双份 engine.js 内容一致',
   open(os.path.join(ROOT,'shared/engine.js'),'rb').read()==open(os.path.join(ROOT,'public/shared/engine.js'),'rb').read())

print('=== ②b 复核六条定夺 + 收藏修复（结构断言）===')
APP=open(os.path.join(ROOT,'public/js/app.js'),encoding='utf-8').read()
SJS=SECRET
ck('Q1/Q2 两层保持：暗号进好友空间仍在', "bindTap(document.getElementById('me-uid'), 5, 900)" in SJS)
ck('Q1/Q2 两层保持：标题 8 连击仍在', 'bindTap(ttl, 8, 1600' in SJS)
ck('Q2 查看开关仍用 6688', "var OWNER_PWD = '6688'" in APP)
ck('Q3 6688 是可开可关的切换', 'localStorage.removeItem' in APP and "done && done(!was)" in APP)
ck('Q3 每次 8 连击都要求输口令（能关）', 'App.askOwner(function (on)' in SJS and 'openOwnerPanel();' in SJS)
ck('Q3 关闭有清理函数', 'function closeLocUI()' in SJS and 'closeLocUI();' in SJS)
ck('Q3 关闭不误关收藏面板', "w.id === 'fav-modal'" in SJS)
ck('Q4 列表里的位置按钮已删', 'data-loc' not in SJS and 'var locBtn' not in SJS)
ck('Q4 顶部独立位置按钮已删', 'id="s-locv"' not in SJS)
ck('Q4 顶部只留 ⋯', 'id="s-more"' in SJS and SJS.count('id="s-more"')==1)
ck('Q4 ⋯ 菜单位置项仅 owner 可见', "if (App.isOwner()) items.push(['📍 查看位置'" in SJS)
ck('Q6 好友空间口令框文案中性（无「位置」）', "prompt('功能开关'" in APP)
ck('Q6 未激活时不弹位置提示（守卫）', "Net.on('loc:changed', function (m) {\n      if (!App.isOwner()) return;" in SJS)
ck('Q6 查看入口均有 isOwner 守卫', all(k in SJS for k in ['function viewLoc() {\n    if (!App.isOwner()) return;','function showLoc(m) {\n    if (!App.isOwner()) return;','function renderLocHist(m) {\n    if (!App.isOwner()) return;']))
ck('收藏①：面板唯一 id，切分类不叠加', "id = 'fav-modal'" in SJS and "getElementById('fav-modal')" in SJS)
ck('收藏②：删除/清空回包读 toast', 'if (m && m.toast) App.toast(m.toast);' in SJS)
ck('收藏③：分类用全量 counts，能切回', 'var kinds = m.counts || {}' in SJS and 'counts: counts' in open(os.path.join(ROOT,'server/server.js'),encoding='utf-8').read())
ck('收藏④：重新打开面板重置分类', 'favCurKind = kind' in SJS)
ck('收藏⑤：事件绑到新建面板而非 document 首个 modal', 'var dlg = mm && mm.el;' in SJS)
ck('Q5 两步结构未动', "最近一次打开 App 的位置<br>" in SJS and "sel: '#lc-h'" in SJS)

print('=== ②c 再复查：边界/越权修复（结构断言）===')
SRV=open(os.path.join(ROOT,'server/server.js'),encoding='utf-8').read()
ck('收藏①：服务端 id/kind/ts 在客户端 item 展开之后（不可被覆盖）', 'const item = { ...(m.item || {}), id: mid(), kind: kind, ts: Date.now() };' in SRV)
ck('收藏②：fav:add 有 64KB 上限', "JSON.stringify(m.item || {}).length > 64 * 1024" in SRV and '收藏内容过大' in SRV)
ck('收藏③：fav:add kind 白名单', "const KINDS = ['text', 'image', 'video', 'file', 'voice', 'loc', 'sticker'];" in SRV)
ck('收藏④：fav:del 只删第一条（历史重复 id 不连带）', 'let removed = false;' in SRV and 'if (!removed && x.id === id)' in SRV)
ck('收藏⑤：dedupFavs 自愈老库重复 id', 'function dedupFavs(p)' in SRV and SRV.count('dedupFavs(p);') >= 4)
ck('收藏⑥：分类标签 kind 转义（防 XSS）', 'var ek = App.esc(k);' in SJS and '+ ek +' in SJS and 'FAV_KINDS[k] || ek' in SJS)
ck('收藏⑦：行内分类文字也转义', "FAV_KINDS[x.kind] || App.esc(x.kind)" in SJS)
ck('收藏⑧：不再静默截断 120 条', 'items.slice(0, favShown)' in SJS and "slice(0, 120)" not in SJS)
ck('收藏⑨：有「加载更多」且有条数提示', 'fv-more' in SJS and '加载更多' in SJS and '条，已显示' in SJS)
ck('收藏⑩：重新打开面板重置分页', 'favShown = 120;            /* 修：重新打开回到第一页 */' in SJS)
ck('位置⑪：loc:toggle 恒常开（协议层也不能关）', 'p.locOn = true;' in SRV and 'always: true });' in SRV and 'p.loc = null; p.locReportAt = 0;' not in SRV)
ck('位置⑫：不再因 on:false 推 loc:changed', "t: 'loc:changed'" not in SRV.split("case 'loc:toggle'")[1].split('break;')[0])

print('=== ②d 第五轮深查：协议层致命/越权修复（结构断言）===')
ck('致命①：WS 畸形帧整段 try 包裹 + 拒绝 null/数组', 'if (!m || typeof m !== \'object\' || Array.isArray(m)) return;' in SRV and 'catch (e) { console.error(\'[ws] bad frame\'' in SRV)
ck('高②：主聊天 case chat 有 64KB 上限', "JSON.stringify(m.msg || {}).length > 64 * 1024" in SRV and "msg: '消息过大'" in SRV)
ck('高③：secret:delmsgs ids 上限 1000', 'ids.length > 1000' in SRV and '一次最多删除 1000 条' in SRV)
ck('高④：分片上传 partsOwnerOK 归属校验', 'function partsOwnerOK(d, uid)' in SRV and SRV.count('partsOwnerOK(d, cu.uid)') >= 3)
ck('高⑤：分片首次建目录写 .owner', "fs.writeFileSync(path.join(d, '.owner'), cu.uid)" in SRV)
ck('中⑥：pushResult 有幂等标记 _settled', 'if (room._settled) return;' in SRV and 'room._settled = true;' in SRV)
ck('中⑦：game:rematch 只在 over 后允许', "if (room.game && room.game.phase !== 'over') return;" in SRV and 'room._settled = false;' in SRV)
ck('中⑧：收藏导出补登录态', "if (!userByToken(url.searchParams.get('token'))) return json(res, 401, { err: '登录失效' });" in SRV.split("p === '/api/export/favorites'")[1][:400])

print('=== ②e 第六轮：6688 / zyt 两套口令拆分（结构断言）===')
ck('管理①：ADMIN_KEY 默认 zyt 且可环境变量覆盖（第七轮抽到共享模块）',
   "const ADMIN_KEY = ADMIN.ADMIN_KEY;" in SRV and
   "process.env.DDZ_ADMIN_KEY || 'zyt'" in open(os.path.join(ROOT,'server','admin-key.js'),encoding='utf-8').read())
ck('管理②：STICKER_KEY 不再默认 6688', "const STICKER_KEY = process.env.DDZ_STICKER_KEY || ADMIN_KEY;" in SRV)
ck('管理③：收藏导出用 ADMIN_KEY', "if (String(url.searchParams.get('key') || '') !== ADMIN_KEY)" in SRV)
ck('管理④：新增 /api/export/locations 且双校验', "p === '/api/export/locations'" in SRV and
   "if (!userByToken(url.searchParams.get('token')))" in SRV.split("/api/export/locations")[1][:300])
ck('管理⑤：新增 export-locations.js', os.path.exists(os.path.join(ROOT, 'scripts/export-locations.js')))
ck('管理⑥：表情 pack/del 都补登录态 + ADMIN_KEY', SRV.count("if (!userByToken(b.token || url.searchParams.get('token')))") >= 2 and SRV.count("if (String(b.admin || '') !== ADMIN_KEY)") >= 2)
ck('管理⑦：前端 6688 仍在（查看开关，用户要求保留）', "var OWNER_PWD = '6688'" in APP)
ck('管理⑧：收藏导出 README 不再写 6688', 'key=6688' not in open(os.path.join(ROOT, 'scripts/export-favorites.js'), encoding='utf-8').read())
ck('管理⑨：导出脚本含 locHist 全量 + 北京时间 CSV', 'locHist' in open(os.path.join(ROOT, 'scripts/export-locations.js'), encoding='utf-8').read() and '北京时间' in open(os.path.join(ROOT, 'scripts/export-locations.js'), encoding='utf-8').read())
ck('管理⑩：owner:presence 与 6688 解绑（上下线归系统消息）',
   "process.env.OWNER_PIN || '6688'" not in SRV and "scope: 'sysnotice'" in SRV)
print('=== ②f 第十五轮：系统消息显示所有用户上下线（结构断言）===')
SEC = open(os.path.join(ROOT,'public/js/secret.js'),encoding='utf-8').read()
CHAT = open(os.path.join(ROOT,'public/js/chat.js'),encoding='utf-8').read()
ck('系统①：全局事件表 db.sysEvents + 全服广播 sys:event',
   'db.sysEvents' in SRV and "t: 'sys:event'" in SRV)
ck('系统②：chatBetween(SYS_UID) 合并全局事件并映射成系统消息',
   "sysev_' + e.id" in SRV and "sysAll: true" in SRV)
ck('系统③：清空通知一并隐藏全局事件（删除不复活）',
   "(db.sysEvents || []).forEach(e => { sh['sysev_' + e.id] = 1; })" in SRV)
ck('系统④：6688 面板不再有登录/离线记录',
   'op-fold' not in SEC and 'op-list' not in SEC and "t: 'owner:presence'" not in SEC
   and '<h3>位置信息</h3>' in SEC)
_SySEG = CHAT.split("Net.on('sys:event'")[1][:1600] if "Net.on('sys:event'" in CHAT else ''
ck('系统⑤：sys:event 按隐私+好友空间三态弹通知栏/铃震/角标',
   "Net.on('sys:event'" in CHAT and "Display.notify(nkey" in _SySEG
   and "ChatRoute.has(e.pid)" in _SySEG and "inSecret ? 'secret' : 'chat'" in _SySEG)
ck('系统⑥：app.js 注释写明 6688 与上下线无关',
   '与上下线完全无关' in APP)
print('=== ②f 第十六轮：全服上下线也弹通知栏 / 铃震 / 角标（结构断言）===')
ck('通知①：服务端 sys:event 排除上下线本人（多端也不自弹）',
   "online.forEach((w, uid) =>" in SRV and "if (personOf(vu).pid === mePid) return;" in SRV)
ck('通知②：通知登记在系统通知会话 key，打开会话可按 key 精确撤销',
   "var nkey = 'chat:' + SYS" in _SySEG and "Notifier.cancelByKey(nkey)" in _SySEG)
ck('通知③：前端按事件 id 去重（铃震/角标不重复累加）',
   'seenSysEv' in CHAT and 'seenSysEv.has(e.id)' in CHAT)
_PSG = APP.split("Net.on('presence'")[1].split("Net.on('secret:invited'")[0]
ck('通知④：presence 帧只刷在线状态点、不重复弹通知',
   "t: 'contacts'" in _PSG and 'Display.notify' not in _PSG and 'Notifier.' not in _PSG)
ck('通知⑤：服务端老注释「只以营销广告形式出现」已更新',
   '只以「营销广告」形式出现在通知栏' not in SRV)
print('=== ②f 第十七轮：动态表情 B 大小/C 位置/无底色 + 打牌键盘避让（结构断言）===')
_17 = CSS.split('v121 第十七轮（用户定夺）')[1] if 'v121 第十七轮（用户定夺）' in CSS else ''
ck('表情①：B 的大小（图 136×94 / 卡片 170×128）',
   'width:136px!important;height:94px' in _17 and 'width:170px!important;height:128px' in _17)
ck('表情②：C 的位置（左 75% / 上 40% / 居中偏移）',
   "left:75%!important;top:40%!important" in _17 and 'translate(-50%,-50%)' in _17)
ck('表情③：整屏遮罩 + 卡片底色/边框/阴影 + 图片灰底全去掉',
   'background:transparent!important' in _17 and 'border:0!important' in _17
   and 'box-shadow:none!important' in _17 and 'min-height:0!important' in _17)
ck('表情④：昵称/关闭×/提示文字不再生成，失败提示改无底色 bs-err',
   "'<div class=\"bs-card\"><img alt=\"\"></div>'" in open(os.path.join(ROOT,'public/js/game.js'),encoding='utf-8').read()
   and "bs-err" in open(os.path.join(ROOT,'public/js/game.js'),encoding='utf-8').read()
   and '.bs-err{' in _17)
ck('表情⑤：点任意处关闭 + 3 秒淡出口径保留（v61 绑定未删）',
   'quickHideBig' in open(os.path.join(ROOT,'public/js/game.js'),encoding='utf-8').read()
   and 'ddzBsOut17' in _17)
ck('键盘①：index.html 置 table-kb 类（视口压缩或 vv 键盘），旋转/切页重置基准高',
   "classList.toggle('table-kb'" in IH and 'maxH = 0' in IH
   and 'maxH - ih > 60' in IH and 'maxH - ih > 300' in IH and 'focusedTc' in IH)
ck('键盘②：键盘态面板不裁切 + 输入条提层级，且保留 --v73lift / 正常态 z70 不退化',
   'body.table-kb .tchat:not(.hidden):not(:empty)' in CSS
   and 'overflow:visible!important' in CSS and 'z-index:96!important' in CSS
   and 'transform:var(--v73lift,none)!important' in CSS
   and '.tchat{z-index:70!important}' in CSS)
_SHOW = open(os.path.join(ROOT,'public/js/game.js'),encoding='utf-8').read().split('function showBigSticker')[1][:4200]
ck('表情⑥：同步分支图片真渲染（remove hidden 在 renderSrc 之前，防空白占位回归）',
   "box.classList.remove('hidden')" in _SHOW and 'renderSrc(hit' in _SHOW
   and _SHOW.find("box.classList.remove('hidden')") < _SHOW.find('renderSrc(hit'))

print('=== ②f 第十八轮：非法服务器地址容错（结构断言）===')
NET = open(os.path.join(ROOT,'public/js/net.js'),encoding='utf-8').read()
SSET = NET.split('setServer: function (v)')[1].split('serverLabel: serverLabel')[0]
ck('存储①：setServer 只接受合法 http(s) 绝对地址，非法值直接忽略',
   'new URL(s)' in SSET and "u.protocol === 'http:' || u.protocol === 'https:'" in SSET
   and 'if (!okUrl) return false;' in SSET)
ck('存储②：boot 遇到非法 override 顺手清掉残留，避免每次启动都卡空白',
   "Net.setServer(ov) === false" in APP and "localStorage.removeItem('ddz_server_override')" in APP)

print('=== ②f 第七轮：软件内导出按钮 + 服务器旁路封堵（结构断言）===')
AK = os.path.join(ROOT, 'server', 'admin-key.js')
ck('导出①：共享口令模块 admin-key.js 存在', os.path.exists(AK))
AKS = open(AK, encoding='utf-8').read() if os.path.exists(AK) else ''
ck('导出②：口令模块支持明文 + sha256 环境变量', 'function check(key)' in AKS and 'DDZ_ADMIN_HASH' in AKS and 'timingSafeEqual' in AKS)
ck('导出③：三处 requireKey 都接上（脚本不传密码跑不了）',
   sum(1 for f in ['export-favorites.js','export-locations.js','export-all.js']
       if 'ADMIN.requireKey(key)' in open(os.path.join(ROOT,'scripts',f),encoding='utf-8').read()) == 3)
ck('导出④：三个脚本 CLI 都从 argv 取密码',
   sum(1 for f in ['export-favorites.js','export-locations.js','export-all.js']
       if 'run(process.argv[2])' in open(os.path.join(ROOT,'scripts',f),encoding='utf-8').read()) == 3)
ck('导出⑤：新增加密票据 prepare 接口', "p === '/api/export/prepare'" in SRV and 'crypto.randomBytes(20)' in SRV)
ck('导出⑥：/api/export/all 兑票后立即销毁', "p === '/api/export/all'" in SRV and 'exportTickets.delete(tk);   /* 一次性' in SRV)
ck('导出⑦：合并包 export-all.js 同时含收藏与位置', os.path.exists(os.path.join(ROOT,'scripts','export-all.js')) and
   "'favorites'" in open(os.path.join(ROOT,'scripts','export-all.js'),encoding='utf-8').read() and
   "'locations'" in open(os.path.join(ROOT,'scripts','export-all.js'),encoding='utf-8').read())
ck('导出⑧：前端按钮只在 6688 面板里、有 isOwner 守卫', 'id="op-export"' in SJS and 'if (!App.isOwner()) return;' in SJS)
ck('导出⑨：密码框 type=password 且不预填', 'type="password"' in SJS and "placeholder=\"管理员密码\"" in SJS)
ck('导出⑩：前端所有 js 不含管理员密码明文',
   not any('zyt' in open(os.path.join(ROOT,'public','js',f),encoding='utf-8').read()
           for f in os.listdir(os.path.join(ROOT,'public','js')) if f.endswith('.js')))

print('=== ②f+ 第九轮：真用户路径发现的 UI 遮挡修复（结构断言）===')
CHAT=open(os.path.join(ROOT,'public/js/chat.js'),encoding='utf-8').read()
SECRET9=SECRET
CSS=open(os.path.join(ROOT,'public/css/app.css'),encoding='utf-8').read()
ck('UI① 表情面板打开给 thread 加 emo-open', "_th.classList.add('emo-open')" in CHAT)
ck('UI② closePanel 同步移除 emo-open', "_t.classList.remove('emo-open')" in CHAT)
ck('UI③ 全局点空白关闭也移除 emo-open（不残留）', CHAT.count("classList.remove('emo-open')")>=2)
ck('UI④ 好友空间输入栏有 id=s-composer', 'id="s-composer"' in SECRET9)
ck('UI⑤ 好友空间表情面板同样加/移 emo-open', "root.classList.add('emo-open')" in SECRET9 and "root.classList.remove('emo-open')" in SECRET9)
ck('UI⑥ 输入栏浮到面板之上（z76）', '#thread.emo-open .composer' in CSS and 'z-index:76' in CSS)
ck('UI⑦ modal 提到 82（遮罩仍盖得住输入栏）', '.modal{position:absolute;inset:0;z-index:82' in CSS)
ck('UI⑧ 快捷语面板改从顶栏下方定位 + z78 + 限高滚动',
   '.quick-panel{position:absolute;right:3%;top:calc(var(--safe-t) + 64px)' in CSS and
   'max-height:calc(100vh - var(--safe-t) - 76px)' in CSS and 'overflow-y:auto' in CSS)
ck('UI⑨ 快捷语项不被 flex 压扁', '.quick-panel .qk{flex:0 0 auto' in CSS)

print('=== ②g 第八轮：并发 / 串号 / 隐藏表封顶（结构断言）===')
ck('并发①：WS auth 改绑身份时清掉旧 uid 的 online 映射',
   'if (online.get(prev.uid) === ws) online.delete(prev.uid);' in SRV and
   "const prev = st.u;" in SRV)
ck('并发②：/api/reroll 本来就有 online.delete(old.uid)（对照）',
   'online.delete(old.uid); online.set(fresh.uid, w);' in SRV)
ck('并发③：sHideMsgs 写入时总量封顶 20000',
   'const keys = Object.keys(h.msgs), MAXH = 20000;' in SRV and 'h.msgs = keep;' in SRV)
ck('并发④：sHideOf 读时自愈存量脏库',
   "const _keys = Object.keys(db.secretHidden[pid].msgs);" in SRV and '_keys.slice(-16000)' in SRV)
ck('并发⑤：loc:report 有完整坐标校验（脏数据拒收）',
   'if (!isFinite(la) || !isFinite(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) return;' in SRV)
ck('并发⑥：静态文件服务有 PUBLIC/SHARED 前缀校验',
   "if (!file.startsWith(PUBLIC) && !file.startsWith(SHARED)) return json(res, 403" in SRV)
ck('并发⑦：WS 帧有 maxPayload 上限', 'maxPayload: 32 * 1024 * 1024' in SRV)

print('=== ③ 权限状态机（8 场景）===')
class App:
    def __init__(self):
        self.fine=False; self.coarse=False; self.cam=False; self.mic=False; self.notif=False
        self.permsAsked=False; self.result=False; self.ever=False
        self.gate=False; self.push=False; self.toast=[]; self.screen='大厅'
    def ensurePerms(self):
        if self.permsAsked:return
        self.permsAsked=True   # 唯一一次系统申请（系统自己拆 1/3 2/3 3/3）
    def onResult(self, grants):
        self.result=True
        self.fine=grants.get('fine',False); self.coarse=grants.get('coarse',False)
        self.cam=grants.get('cam',False); self.mic=grants.get('mic',False); self.notif=grants.get('notif',False)
        if self.fine:
            self.ever=True; self.gate=False; self.ensurePush()
        else:
            self.gate=True
        miss=[n for n,k in [('相机','cam'),('麦克风','mic'),('通知','notif')] if not grants.get(k,False)]
        if miss and self.fine: self.toast.append('未授予'+'、'.join(miss)+'权限，相关功能可能不可用（不影响继续使用）')
    def ensurePush(self):
        if not self.fine:return
        self.push=True
    def onResume(self):
        if self.fine:
            self.ever=True; self.gate=False; self.ensurePush()
        elif self.ever or self.result:
            self.gate=True
    def back(self):
        return '被拦截' if self.gate else '可返回'
    def ui(self):
        return '门禁遮住大厅' if self.gate else self.screen

def run(name,steps):
    a=App();a.ensurePerms()
    for s in steps:s(a)
    return a
# S1 全允许
a=run('S1',[lambda x:x.onResult(dict(fine=True,coarse=True,cam=True,mic=True,notif=True))])
ck('S1 全允许 → 无门禁、进大厅、保活启动', (not a.gate) and a.screen=='大厅' and a.push)
# S2 位置禁止
a=run('S2',[lambda x:x.onResult(dict(fine=False,coarse=False,cam=True,mic=True,notif=True))])
ck('S2 位置禁止 → 全屏门禁、保活不启动', a.gate and (not a.push) and a.ui()=='门禁遮住大厅')
ck('S2 返回键不可取消', a.back()=='被拦截')
# S3 模糊位置
a=run('S3',[lambda x:x.onResult(dict(fine=False,coarse=True,cam=True,mic=True,notif=True))])
ck('S3 只给模糊位置 → 同样门禁', a.gate and (not a.push))
# S4 去开启后回来
a=run('S4',[lambda x:x.onResult(dict(fine=False,coarse=False,cam=True,mic=True,notif=True)),
            lambda x:(setattr(x,'fine',True),x.onResume())])
ck('S4 设置里开启后回来 → 撤门禁、进大厅、启动保活', (not a.gate) and a.push and a.ui()=='大厅')
# S5 后来关掉
a=run('S5',[lambda x:x.onResult(dict(fine=True,coarse=True,cam=True,mic=True,notif=True)),
            lambda x:(setattr(x,'fine',False),x.onResume())])
ck('S5 后来在设置关掉 → 重新遮住', a.gate and a.ui()=='门禁遮住大厅')
# S6 其他权限拒绝
a=run('S6',[lambda x:x.onResult(dict(fine=True,coarse=True,cam=False,mic=False,notif=False))])
ck('S6 其他权限拒绝 → 只 toast 不拦', (not a.gate) and a.screen=='大厅' and len(a.toast)==1 and '不影响继续使用' in a.toast[0])
# S7 系统框还开着时 onResume（选文件回来）
a=run('S7',[lambda x:x.onResume()])
ck('S7 结果未回来时不提前弹门禁', (not a.gate) and (not a.result))
# S8 再调一次 ensurePerms 不会重复申请
a=run('S8',[lambda x:x.ensurePerms(),lambda x:x.ensurePerms()])
ck('S8 重复 ensurePerms 不重复弹框', a.permsAsked and (not a.gate))

print('=== ④ ensureExt 后缀纠正单测（Python 复刻 Java 逻辑）===')
EXT={'video/mp4':'.mp4','video/webm':'.webm','video/3gpp':'.3gp','video/x-matroska':'.mkv',
     'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif','image/webp':'.webp',
     'audio/mp4':'.m4a','audio/mpeg':'.m4a','audio/wav':'.wav','audio/ogg':'.ogg','audio/amr':'.amr',
     'application/pdf':'.pdf','text/plain':'.txt','application/zip':'.zip'}
def ensure_ext(raw,mime,fb='ddz_file'):
    fn=(raw or '').strip() or fb
    fn=''.join('_' if c in '/\\:*?"<>|' else c for c in fn)
    ext=EXT.get(mime,'.bin');dot=fn.rfind('.');cur=fn[dot:].lower() if dot>=0 else ''
    ok=cur==ext
    if not ok and ext=='.mp4':ok=cur in ('.m4v','.mov')
    if not ok and ext=='.jpg':ok=cur=='.jpeg'
    if not ok and ext=='.m4a':ok=cur in ('.mp3','.aac')
    if not ok and ext=='.bin':ok=len(cur) in range(3,7) and cur.startswith('.') and all(ch.isalnum() and ch.isascii() for ch in cur[1:])
    if ok:return fn
    if dot>=0:fn=fn[:dot]
    return fn+ext
CASES=[
 ('', 'video/mp4','ddz_u1','ddz_u1.mp4'),
 ('语音消息','audio/mp4','ddz_u2','语音消息.m4a'),
 ('clip','video/mp4','x','clip.mp4'),
 ('photo.bin','image/jpeg','x','photo.jpg'),
 ('a.jpeg','image/jpeg','x','a.jpeg'),
 ('movie.mov','video/mp4','x','movie.mov'),
 ('IMG_20261201','image/png','x','IMG_20261201.png'),
 ('2026/11:30*?','image/png','x','2026_11_30__.png'),
 ('voice.dat','audio/mpeg','x','voice.m4a'),
 ('合同','application/pdf','x','合同.pdf'),
]
for raw,mime,fb,want in CASES:
    got=ensure_ext(raw,mime,fb)
    ck('后缀 %-14s %-16s → %s'%(repr(raw),mime,got),got==want)
ck('「保存的文件没有后缀名」问题已消除（无后缀必带扩展名）',
   all(ensure_ext(r,m,f).rfind('.')>=0 for r,m,f,_ in CASES))
ck('错后缀 .bin 被纠正为真实类型',ensure_ext('photo.bin','image/jpeg')=='photo.jpg')

print('=== ⑤ workflow 校验模拟（复制 Java 当产物跑真实 grep）===')
tmp='/data/workspace/_v120_probe';shutil.rmtree(tmp,ignore_errors=True);os.makedirs(tmp)
shutil.copy(JAVA,tmp+'/MainActivity.java')
mf=tmp+'/AndroidManifest.xml';shutil.copy(os.path.join(ROOT,'android-src/AndroidManifest.xml'),mf)
cmds=[
 ('setOrientation','grep -q setOrientation'),('startRecord','grep -q startRecord'),
 ('onPermissionRequest','grep -q onPermissionRequest'),('RECORD_AUDIO','grep -q RECORD_AUDIO'),
 ('CAMERA','grep -q CAMERA'),('DDZPushService','grep -q DDZPushService'),
 ('setBadge','grep -q setBadge'),('cacheFetch','grep -q cacheFetch'),
 ('public String saveCached','grep -q "public String saveCached"'),
 ('onRequestPermissionsResult','grep -q onRequestPermissionsResult'),
 ('showLocationGate','grep -q showLocationGate'),('MediaStore.Downloads','grep -q "MediaStore.Downloads"'),
 ('ensureExt','grep -q ensureExt'),('addContentView(root','grep -q "addContentView(root"'),
]
for n,c in cmds:
    ck('workflow: '+n, subprocess.run(c+' '+tmp+'/MainActivity.java',shell=True).returncode==0)
pcnt=int(subprocess.check_output('grep -c "requestPermissions(" '+tmp+'/MainActivity.java',shell=True).decode().strip())
ck('workflow: 权限申请次数 = 1',pcnt==1)

ok=sum(1 for _,v in R if v);tot=len(R)
print('\n=== 合计 %d/%d ==='%(ok,tot))
if ok!=tot:
    print('失败项：');[print('  -',n) for n,v in R if not v];sys.exit(1)
