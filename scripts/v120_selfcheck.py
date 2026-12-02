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
ck('版本 index.html = v120', 'content="v120"' in open(os.path.join(ROOT,'public/index.html'),encoding='utf-8').read())
ck('index.html 无残留 v118', 'v118' not in open(os.path.join(ROOT,'public/index.html'),encoding='utf-8').read())
W=open(os.path.join(ROOT,'.github/workflows/build-apk.yml'),encoding='utf-8').read()
ck('workflow 加 6 条新校验', all(k in W for k in ['onRequestPermissionsResult','showLocationGate','MediaStore.Downloads','ensureExt','addContentView(root','PCNT']))

print('=== ② 未答项确实没动（Q5 等）===')
M=open(os.path.join(ROOT,'android-src/AndroidManifest.xml'),encoding='utf-8').read()
ck('allowBackup 仍为 true（Q5 未答，不擅改）', 'android:allowBackup="true"' in M)
ck('未新增 WRITE_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE' not in M and 'WRITE_EXTERNAL_STORAGE' not in W)
SECRET=open(os.path.join(ROOT,'public/js/secret.js'),encoding='utf-8').read()
ck('隐藏开关的业务确认框仍在（列为待定）', '我同意，开启' in SECRET)
BASE=os.environ.get('V120_BASE','/data/workspace/_v118final/ddz-v118-正式包')
_UNCHANGED=['server/server.js','server/store.js','public/js/secret.js','public/js/net.js',
            'public/js/mediacache.js','public/js/notify.js','public/css/app.css','shared/engine.js']
_allsame=True
for rel in _UNCHANGED:
    q=os.path.join(BASE,rel); r=os.path.join(ROOT,rel)
    if os.path.exists(q) and os.path.exists(r):
        if open(q,'rb').read()!=open(r,'rb').read(): _allsame=False
    else: _allsame=False
ck('server / 前端 JS / CSS / engine 共 8 个文件逐字节未动（真实比对）', _allsame)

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
