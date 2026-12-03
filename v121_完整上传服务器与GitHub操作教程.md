# v121 完整部署教程 · 上传服务器 + 上传 GitHub

> **两个包任选其一**：`ddz-v121-正式包.zip`（含全部历史报告与预览图，较大）
> 和 `ddz-v121-部署代码包-手机版.zip`（只含运行/编译代码与本轮文档，较小，手机下载更稳）。
> 两者**代码本体逐字节一致**。下面写的 MD5 是**正式包**的；如果你下的是手机版精简包，
> 校验值不同是正常的，按文件名区分即可，不用重新下载。

> 照着从上往下敲即可。本教程对应本轮交付的 **`ddz-v121-正式包.zip`**。
> 包信息：大小 **6,544,497 字节（约 6.2 MB）**，条目 **396**，
> MD5 **`75204e5af8a92105d7addcbee9540fc2`**。
> 如果你手上有多个同名 zip，**只认这个 MD5**，旧包请弃用。

> **修订 A（2026-12-02）**：修复 GitHub Actions 编译报 `onBackPressed() is already defined`
> 与 `cannot find symbol: Context` 两个 Java 错误。只改了
> `android-src/capacitor/MainActivity.java` 与 `.github/workflows/build-apk.yml`，
> 服务器上的 `public/` / `server/` / `shared/` **完全没变** —— 已经部署过服务器的不用重传、不用重启。
>
> **修订 B（2026-12-02，最新）**：按 4 张真机截图修 4 个界面问题
> （表情点穿透、输入法挡输入条、出牌叠太紧、等待文案换行）。
> 只改 `public/css/app.css`、`public/js/game.js`、`public/index.html`，
> 补 `public/icon-512.png`；**`server.js` / Java / workflow 一行未动**。
> 服务器 `unzip -o` 覆盖即可、**不用重启**；手机杀进程重开。
> 若还要重编 APK，**先把修订 B 的 `public/` 也 push 到 GitHub 再跑 Actions**（见 3.2 节）。

## 你的固定环境（下面所有命令都按这些写死，不用再猜路径）

| 项 | 值 |
|---|---|
| 本地操作电脑 | `rthf@rthf-pc` |
| 本地仓库工作树 | **`/home/rthf/ddz`** |
| GitHub 仓库 | **`git@github.com:ppz11/ddz.git`**（网页 `https://github.com/ppz11/ddz`） |
| 分支 | **`main`** |
| 服务器 | `root@101.201.106.149`，目录 `/opt/ddz`，服务 `ddz`，端口 `8080` |
| Actions 工作流 | 「**编译安卓安装包**」（`.github/workflows/build-apk.yml`，手动 `workflow_dispatch`） |
| 编译产物 | Artifact **`ddz-apk`** → `ddz.apk` |
| 编译参数 | `server_url=http://101.201.106.149:8080`，`app_name=PP斗地主` |

> 这些来自交接卡与 v58/v63/v68/v100/v120 的部署记录，不是猜的。
> 仓库用 SSH 地址，所以本机要已配好 GitHub SSH key；若 `git remote -v` 显示的是
> HTTPS 地址，照常 push 即可（能推通就行）。

---

## 开始前：三个必须先知道的前提

| 项 | 结论 |
|---|---|
| 线上现状 | 服务器目前仍是 **v103**（v104~v121 此前都只看了图、没装） |
| 这次是什么 | **一次性从 v103 跨到 v121**，包含全部 18 轮修复 |
| 要不要重启服务 | **要，必须重启**。本包 `server.js` 相对 v103 改了很多，不重启跑的还是旧进程 |
| 要不要重编译 APK | 页面部分**不用**；但要让「一次位置授权 / 拒绝即门禁 / 保存文件能被文件管理扫到 / 权限自检页」这些 **Java 原生能力**生效，需要跑一次 Actions（见第三节，按需） |
| 数据会不会丢 | 不会。`data/db.json` 不在包里，只要别删它 |

**最新一版（修订 B）只改 3 个前端文件 + 补 1 个图标**：`public/css/app.css`、
`public/js/game.js`、`public/index.html`、`public/icon-512.png`。
整包相对线上 v103 仍是全套修复，所以按「完整部署」走。

---

# 第一部分 · 上传到服务器（必做）

服务器：`101.201.106.149`，目录 `/opt/ddz`，服务名 `ddz`，端口 `8080`。

## 0. 先把包放到 `rthf@rthf-pc` 上并核对 MD5

用**电脑端元宝**（或把手机元宝里的文件转发到电脑）把 `ddz-v121-正式包.zip`
放到 `rthf@rthf-pc` 的家目录 `/home/rthf/`，然后：

```bash
cd /home/rthf
md5sum ~/ddz-v121-正式包.zip
```

输出必须是 `75204e5af8a92105d7addcbee9540fc2`。对不上就别往下走，重新下载。

## 1. scp 上传到服务器

在 **`rthf@rthf-pc`** 上执行：

```bash
scp /home/rthf/ddz-v121-正式包.zip root@101.201.106.149:/root/
```

> 若这台机器不是 Linux，用 WinSCP / FileZilla 把文件放到服务器 `/root/`，文件名保持不变。

## 2. 登录服务器、备份（可回滚）

```bash
ssh root@101.201.106.149
cd /opt/ddz
tar czf /root/ddz-backup-v103-$(date +%Y%m%d%H%M).tgz public server shared
md5sum /root/ddz-v121-正式包.zip
```

最后一条同样应输出 `75204e5af8a92105d7addcbee9540fc2`。

## 3. 确认依赖还在（**很关键**）

```bash
ls /opt/ddz/server/node_modules/ws >/dev/null 2>&1 && echo "依赖 OK" || echo "依赖缺失"
```

本包**不含 `node_modules`**，所以必须用 `unzip -o` 就地覆盖来保留它。
**绝对不要直接跑包里的 `update-server.sh`** —— 那个脚本会 `rm -rf /opt/ddz/server`
整目录替换，把依赖删掉，服务会因 `require('ws')` 起不来。

若提示「依赖缺失」：

```bash
cd /opt/ddz/server && npm install ws --no-audit --no-fund
```

## 4. 就地覆盖

```bash
cd /opt/ddz
unzip -o /root/ddz-v121-正式包.zip -d /opt/ddz
```

`-o` = 覆盖同名文件、保留其余文件。所以 `data/`、`server/node_modules/` 都原样留着。

## 5. 重启服务（本次不能省）

```bash
systemctl restart ddz && sleep 2 && systemctl is-active ddz
```

预期输出 `active`。

> 如果你的服务器不是 systemd 管的：
> ```bash
> pkill -f "/opt/ddz/server/server.js"; sleep 1
> cd /opt/ddz/server && PORT=8080 nohup node server.js > /tmp/ddz.log 2>&1 &
> ```

## 6. 八条自检（全部符合才算部署成功）

```bash
curl -s http://127.0.0.1:8080/ | grep -o 'content="v121"'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/stickers
curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8080/api/export/locations'
grep -c 'if (!okUrl) return false;' /opt/ddz/public/js/net.js
grep -c "classList.toggle('table-kb'" /opt/ddz/public/index.html
grep -c 'if (personOf(vu).pid === mePid) return;' /opt/ddz/server/server.js
```

**预期依次是**：
`content="v121"` / `200` / `200` / `200` / **`401`**（不带 token 导出必须被拒）/
`1` / `1` / `1`。

> 第 5 条为什么是 401：导出接口要求登录 + 管理员密码，裸访问必须拒绝。
> 若返回 200，说明服务器跑的还是旧进程 → 回到第 5 步重启。

再跑一次官方诊断脚本，看进程 / 端口 / 安全组 / APK 内烧录地址：

```bash
bash /opt/ddz/check-server.sh
```

## 7. 手机端

**不用装新 APK**（页面是 App 启动时从服务器远程拉取的）。
把 App **杀进程重开**一次即可拿到新页面；不行就再强刷一次。
判断有没有生效：好友空间 → 连击标题输 `6688` → 面板里应有「⬇ 导出全部数据」，
点开输 `zyt` 能下载 `ddz-all.tar.gz`；打牌时发动态表情应是右半部偏上的小图、无底色。

---

# 第二部分 · 上传到 GitHub（必做，保持仓库与服务器一致）

**在 `rthf@rthf-pc` 上操作，全程固定目录 `/home/rthf/ddz`。**
这正是 v58 / v63 / v68 / v100 / v120 那一贯的做法：**先清空工作树但保留 `.git`，再解压整包**。
不用 `unzip -o` 直接覆盖，是为了避免仓库里残留旧 Java / 旧 workflow —— Actions 里有 20 多条
原生能力硬校验，读到旧文件会编译失败。

## 1. 先确认远端和分支，别推错地方

```bash
cd /home/rthf/ddz
git remote -v
git branch --show-current
git status --short
```

**预期**：
- `origin` 是 `git@github.com:ppz11/ddz.git`（或同一仓库的 HTTPS 地址）
- 当前分支 `main`，不是就 `git checkout main`
- 若 `cd` 报「没有那个目录」，说明仓库被挪过，用下面这条找出来：
  ```bash
  find /home/rthf -maxdepth 3 -name .git -type d 2>/dev/null
  ```
  找到后把本教程里所有 `/home/rthf/ddz` 换成那一层的目录。

## 2. 清空工作树（保留 `.git`）→ 解压整包

```bash
cd /home/rthf/ddz
find . -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} +
unzip -o /home/rthf/ddz-v121-正式包.zip -d .
ls server/server.js public/index.html .github/workflows/build-apk.yml
```

> `find ... ! -name '.git'` 只删仓库里的内容、保留远程配置和提交历史，
> **不会动这台电脑上别的东西**。包里自带 `.gitignore`，
> 已排除 `node_modules/ www/ android/ data/ *.log`，
> 所以 `git add -A` 不会把数据库、依赖、日志提交上去。

## 3. 提交并推送

```bash
cd /home/rthf/ddz
git add -A
git commit -m "v121: 全套修复（权限/私有存储/位置/收藏/导出/表情/键盘/断线容错）"
git push origin main
```

**push 规则**（v57 迁移记录里踩过）：**第一次不要带 `-f`**，规则集会拒。
若被拒，先 `git pull --rebase origin main` 再 push；仍不行才用
`git push --force-with-lease origin main`，别用 `--force`。

> **push 之后不会自动编译 APK**：`.github/workflows/build-apk.yml` 的触发方式是
> `workflow_dispatch`（手动），不是 `on: push`。这是正常的，不是失败。

推送完成后打开 `https://github.com/ppz11/ddz`，确认最新 commit 在 `main` 上、
`public/js/net.js` 里能看到 `if (!okUrl) return false;`。

---

# 第三部分 · 什么时候要跑 Actions 重编 APK（按需，不是必做）

**先判断**：你手机上现在装的 APK 是不是 v103 时期那个老包？
如果是，下面这些**原生层**功能不会生效（网页改不了 Java）：

- 首次安装只弹**一次**位置授权、拒绝后全屏门禁遮住大厅
- 保存文件走 MediaStore、自动补后缀、文件管理里能直接看到
- Android 14 后台保活、`allowBackup=false`、私有目录不被扫描
- 「我的 → 🛡 权限自检与开启引导」页

**页面 / 界面 / 打牌 / 聊天 / 位置 / 收藏 / 导出这些全部不需要重编**，强刷就有。

需要重编时，按这个点：

1. 打开 `https://github.com/ppz11/ddz` → **Actions** → 左侧 **「编译安卓安装包」** → **Run workflow**
2. 分支选 **`main`**；`server_url` 填 `http://101.201.106.149:8080`；
   `app_name` 保持 `PP斗地主` → 点 **Run workflow**
3. 等变绿（约几分钟；首次可能重试一次依赖刷新，属正常）
4. 该次运行页底部 **Artifacts** → 下载 **`ddz-apk`** → 解出 `ddz.apk`
5. 放到服务器供手机下载（可选但推荐）。在 **`rthf@rthf-pc`** 上，假设下载到了
   `/home/rthf/Downloads/ddz.apk`：

```bash
scp /home/rthf/Downloads/ddz.apk root@101.201.106.149:/opt/ddz/public/ddz.apk
```

> 下载目录若不同，用 `ls /home/rthf/Downloads/*.apk` 看一眼再改路径。

手机浏览器打开 `http://101.201.106.149:8080/ddz.apk` 下载安装，装完杀进程重开一次。

> ⚠️ **顺序不能反**：workflow 里 `npm run build:www` 读的是**仓库里的 `public/`**，
> 所以一定要先完成第二部分的 push，再跑 Actions，编出来的包才带 v121 页面。
> workflow 里有 20 多条原生能力硬校验，缺任何一条会直接构建失败——这是保护，不是 bug。

## 3.1 编译报 Java 错误时的最小重推（修订 A）

如果你的 Actions 已经跑过一次、报的是下面这两条：

```
MainActivity.java:1422: error: method onBackPressed() is already defined
MainActivity.java:735:  error: cannot find symbol: variable Context
```

那说明仓库里已经是旧的 v121 Java（前面的「原生能力校验」已通过，只有这两处编译错误）。
**不用重新解压整包、不用重传服务器、不用重启服务** —— 只替换 2 个文件再 push：

```bash
cd /home/rthf/ddz
rm -rf /tmp/ddz-fix && mkdir -p /tmp/ddz-fix
unzip -qo /home/rthf/ddz-v121-正式包.zip -d /tmp/ddz-fix
cp -f /tmp/ddz-fix/android-src/capacitor/MainActivity.java android-src/capacitor/MainActivity.java
cp -f /tmp/ddz-fix/.github/workflows/build-apk.yml .github/workflows/build-apk.yml
git add android-src/capacitor/MainActivity.java .github/workflows/build-apk.yml
git commit -m "v121 修订A: 修复编译（重复 onBackPressed / 裸 Context）"
git push origin main
```

然后回到 `https://github.com/ppz11/ddz/actions/workflows/build-apk.yml`，
再点一次 **Run workflow**（分支 `main`，参数不变）。失败的那次运行不用删、不用管，
会自动多出一条新运行。

> 如果你**还没做过第二部分的完整 push**，那就别走这个最小步骤，按第 2 节
> 「清空工作树 → 解压整包 → push」完整走一遍即可，整包里已经包含修复。

## 3.2 修订 B（真机截图四修）的增量步骤

这次又改了 3 个前端文件。**如果你准备重编 APK，必须先把它 push 到 GitHub** ——
workflow 的 `npm run build:www` 读的是仓库里的 `public/`，不 push 的话
编出来的 APK 内嵌的仍是旧页面（表情穿透、键盘挡输入条都还在）。

**服务器（只改静态资源，不用重启、不用碰 data/）：**

```bash
cd /opt/ddz && unzip -o /root/ddz-v121-正式包.zip -d /opt/ddz
curl -s http://127.0.0.1:8080/ | grep -o 'content="v121"'
```

手机**杀进程重开**即可：资源 query 已从 `?v=v121` 改成 `?v=v121b`，
WebView 会强制拉新 `app.css` / `game.js`，不会拿旧缓存。
（若你是从线上 v103 第一次全量部署，仍按第一部分走完整流程并 `systemctl restart ddz`。）

**GitHub（在 `rthf@rthf-pc` 上）：**

```bash
cd /home/rthf/ddz
rm -rf /tmp/ddz-fixb && mkdir -p /tmp/ddz-fixb
unzip -qo /home/rthf/ddz-v121-正式包.zip -d /tmp/ddz-fixb
cp -f /tmp/ddz-fixb/public/css/app.css public/css/app.css
cp -f /tmp/ddz-fixb/public/js/game.js public/js/game.js
cp -f /tmp/ddz-fixb/public/index.html public/index.html
cp -f /tmp/ddz-fixb/public/icon-512.png public/icon-512.png
git add -A && git commit -m "v121 修订B: 真机截图四修" && git push origin main
```

然后再回第 3 节点 **Run workflow**（分支 `main`，参数不变）。
顺序：**修订 A push → 修订 B push → Actions**，反了会编出旧页面。

---

# 第四部分 · 管理员密码（部署后看一眼）

- 软件内导出：好友空间 → 连击标题输 **`6688`** → 面板「⬇ 导出全部数据」→ 输 **`zyt`**。
- `6688` 只是**界面开关**（可开可关、一直有效、与上下线无关）；服务端导出/管理接口**不认 6688**，只认 `zyt`。
- 服务器上的三个导出脚本不带密码也跑不动：`node scripts/export-all.js` 会报「需要管理员密码」并退出。
- **想换密码**（建议正式上线前换掉）：编辑 `/opt/ddz/server/admin-key.js` 里
  `process.env.DDZ_ADMIN_KEY || 'zyt'` 的 `'zyt'`，改成你自己的字符串，然后
  `systemctl restart ddz`。改完软件里也要输新值。
  也可不改代码、只设环境变量 `DDZ_ADMIN_KEY=新密码` 后重启，效果一样。

---

# 第五部分 · 回滚（万一要退回）

```bash
cd /opt/ddz
ls -lt /root/ddz-backup-v103-*.tgz          # 看第 2 步实际生成的备份文件名
BK=$(ls -t /root/ddz-backup-v103-*.tgz | sed -n '1p')
tar xzf "$BK" -C /opt/ddz
systemctl restart ddz
curl -s http://127.0.0.1:8080/ | grep -o 'content="v'
```

`data/` 没动过，回滚不丢账号 / 金币 / 战绩 / 聊天 / 位置 / 收藏。

---

# 第六部分 · 排障速查

| 现象 | 处理 |
|---|---|
| 页面还是旧版 | 手机杀进程重开；先 `curl` 确认服务器返回 `content="v121"` |
| 第 6 步导出接口返回 200 而不是 401 | 服务没重启，或旧进程还在 → 重新 `systemctl restart ddz` |
| 服务起不来 | `journalctl -u ddz -n 50`；十有八九 `node_modules/ws` 被删 → 第 3 步补依赖 |
| `unzip` 后中文文件名乱码 | 只影响文档名，不影响代码；用 `unzip -O UTF-8 -o ...` 重解一次 |
| 手机连不上服务器 | `bash /opt/ddz/check-server.sh`；重点看阿里云**安全组**是否放行 TCP 8080 |
| 端口不是 8080 | `systemctl show -p Environment ddz` 看 `PORT=`，把教程里 URL 换成实际端口 |
| `cd /home/rthf/ddz` 报目录不存在 | `find /home/rthf -maxdepth 3 -name .git -type d 2>/dev/null` 找出真实工作树，替换全文路径 |
| `git remote -v` 不是 `ppz11/ddz` | **停**，别 push；先确认是不是推错仓库 |
| GitHub push 被拒 | 第一次别带 `-f`（规则集会拒）；先 `git pull --rebase origin main`，仍不行用 `git push --force-with-lease origin main` |
| push 报 SSH / Permission denied | 本机 GitHub SSH key 没配好；`ssh -T git@github.com` 验证，或把 remote 换成 HTTPS |
| Actions 构建失败在「原生能力校验」 | 说明仓库里的 Java / workflow 没同步完整 → 回到第二部分重新执行「清空 + 解压整包 + push」 |
| 输 `zyt` 提示密码不正确 | 服务端 `admin-key.js` 与重启没生效，或改过密码；按第四部分核对 |

---

# 附 · 全新服务器首次安装（仅当 `/opt/ddz` 不存在时才用）

现有服务器请跳过本节。

```bash
mkdir -p /opt/ddz
unzip -o /root/ddz-v121-正式包.zip -d /opt/ddz
cd /opt/ddz/server && npm install ws --no-audit --no-fund
NODE=$(command -v node)
cat > /etc/systemd/system/ddz.service <<EOF
[Unit]
Description=DDZ Server
After=network.target
[Service]
Type=simple
WorkingDirectory=/opt/ddz/server
Environment=PORT=8080
ExecStart=$NODE /opt/ddz/server/server.js
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now ddz
curl -s http://127.0.0.1:8080/ | grep -o 'content="v121"'
```

最后别忘了在**阿里云控制台安全组**放行 TCP `8080`。

---

## 完成标志（三个都满足）

1. 服务器 `systemctl is-active ddz` = `active`，首页返回 `content="v121"`，裸访问导出接口 = `401`
2. GitHub `main` 上有本次 commit，仓库 `public/js/net.js` 含 `if (!okUrl) return false;`
3. 手机杀进程重开后能看到新界面：点表情不再穿透到「提示/出牌」、键盘弹出后输入条和发送键在顶部可见、一次出多张牌能看清每张、「等待上家出牌…」不换行







---

## 附：v121g 定稿增量（2026-12-03，最终版）

本版含**全部历史修复 + 第廿三轮定稿**：身份水印恢复、竖线 84px（剩 N 张区收窄且居中）、
两人场左下空金色框消失、框宽 +30、圆框 48px、出牌露 40%、表情 +20%、金色虚线、
999 带 4 提示修复、Java 编译修复。

只改前端（`public/css/app.css`、`public/index.html`）；`server/server.js` / Java / workflow / engine 逐字节未动。
但 `server.js` 启动会加载 `shared/engine.js`（历史修复）→ 覆盖后顺手重启。

```bash
# ① 服务器
cd /opt/ddz && unzip -o /root/ddz-v121-正式包.zip -d /opt/ddz
systemctl restart ddz && sleep 2 && systemctl is-active ddz

# ② 电脑（已部署过 v121d/e/f 的话，增量 push 两个文件即可）
cd /home/rthf/ddz && rm -rf /tmp/ddz-g && mkdir -p /tmp/ddz-g
unzip -qo /home/rthf/ddz-v121-正式包.zip -d /tmp/ddz-g
cp -f /tmp/ddz-g/public/index.html public/index.html
cp -f /tmp/ddz-g/public/css/app.css public/css/app.css
git add -A && git commit -m "v121g: 水印恢复/竖线84px/剩N张居中" && git push origin main
```

③ `https://github.com/ppz11/ddz/actions/workflows/build-apk.yml` → **Run workflow**（分支 main，参数不变）→ 下载 `ddz-apk` → 覆盖安装到手机。

**顺序固定：先 push，再 Run workflow。** 若服务器/GitHub/手机还停在更早版本，按本教程正文「完整部署」从头走一遍即可，整包已含全部修复。
