# TURN 中继：完整部署 / 开启 / 验证步骤 + 相关文件清单

> 目标：让「一台手机连 WiFi、另一台连 4G」也能真·语音通话和视频通话，
> 界面显示「视频通话中」，而不是降级成「语音通话 · 按住说话，松开对方立即听到」。

---

## 一、先说清楚：TURN 解决什么问题

| 场景 | 不装 TURN | 装好 TURN |
|---|---|---|
| 两台手机同一个 WiFi / 同局域网 | ✅ 真·语音+视频（host/srflx 直连） | ✅ 真·语音+视频 |
| 一台 WiFi、一台 4G / 跨运营商 / 对称 NAT | ❌ 连不上 → 自动降级「按住说话」 | ✅ 媒体流经服务器中继，仍是真·通话 |
| 公共 STUN | 国内常被阻断，不可靠 | 仍保留作首选，失败时退回 TURN |

**软件层本来就完整**：信令 `call:signal`（offer/answer/candidate 转发）、WebRTC `RTCPeerConnection`、
`ontrack` 渲染画面、摄像头/麦克风权限放行，全都在。缺的只是服务器上的 TURN 中继。
**不用改 APK 架构、不用配 HTTPS**（Capacitor 页面跑在 `https://localhost`，本身就是安全上下文）。

---

## 二、相关文件清单（全部在 `ddz-v100.zip` 里）

| 文件 | 作用 |
|---|---|
| `scripts/setup-turn.sh` | **一键部署**：探测公网 IP → 装 coturn → 写 `/etc/turnserver.conf` → 开机自启 → 放行防火墙 → 打印要加的环境变量 |
| `scripts/verify-turn.js` | **命令行自检**：查 `/api/ice` 的 relay / turn 地址 / 临时凭证；加 `--deep` 会用正确凭证调 `turnutils_uclient` 真实 Allocate |
| `public/verify-turn.html` | **浏览器自检页**（最贴近真机）：强制 `iceTransportPolicy='relay'` 收集 ICE 候选，看到 `typ relay` 才算真的可用。访问 `http://<服务器>:8080/verify-turn.html` |
| `server/server.js` | `iceConfig()` 读 `TURN_SECRET / TURN_URLS / TURN_HOST / TURN_USER / TURN_PASS`，生成 coturn 临时凭证；`GET /api/ice` 下发配置 |
| `public/js/call.js` | `loadIce()` / **`refreshIce()`（v100 新增）** 每次通话前重新拉 `/api/ice`；`setupRtc()` 等刷新完成再建连；`rtcWatch` 有中继时给 18 秒；检测到 `typ relay` 会提示「已通过服务器中转接通」 |
| `public/index.html` | 版本号 / `?v=v100` 破缓存（手机强刷才能拿到新 JS） |
| `v100_TURN完整部署开启验证步骤.md` | 本文档 |
| `v100_自检结果.txt` | 全量回归结果 |

服务器侧（由脚本生成，不在包里）：

| 文件 | 作用 |
|---|---|
| `/etc/turnserver.conf` | coturn 配置：`use-auth-secret` + `static-auth-secret` + 中继端口段 49152-65535 |
| `/etc/systemd/system/ddz.service`（用 `systemctl edit ddz`） | 3 行 `Environment=TURN_*` |
| `/var/log/turnserver.log` | Allocate 报错排错用 |

---

## 三、完整步骤

### 步骤 0｜前置确认

```bash
# 在服务器上（root）
systemctl is-active ddz                 # ddz 在跑
curl -s http://127.0.0.1:8080/api/ice  # 现在应返回 relay:false
```

准备：**服务器公网 IP**、云厂商控制台能改安全组、手机装的是 v100 编译出来的新 APK。

### 步骤 1｜部署 coturn（一条命令）

```bash
scp ~/ddz-v100.zip root@101.201.106.149:/root/
cd /opt/ddz && unzip -o /root/ddz-v100.zip -d /opt/ddz

bash /opt/ddz/scripts/setup-turn.sh
# 或手动指定公网 IP（脚本探测不到时）：
# bash /opt/ddz/scripts/setup-turn.sh 101.201.106.149
```

脚本会做：
1. 探测公网 IP（`api.ipify.org` / `ifconfig.me`）
2. `apt install coturn`（或 yum）
3. 生成随机 `TURN_SECRET`，写 `/etc/turnserver.conf`：
   - `listening-port=3478`、`external-ip=<公网IP>`
   - `use-auth-secret` + `static-auth-secret=<随机>`
   - `min-port=49152` `max-port=65535`
4. `systemctl enable/restart coturn`
5. `ufw` / `firewall-cmd` 放行 UDP 3478、UDP 49152-65535
6. **打印 3 行环境变量**和后续命令

> ⚠ **云厂商安全组必须手动放行 UDP 3478 与 UDP 49152-65535**，脚本只能改系统内防火墙。
> 这一步漏了，后面所有验证都会「有 turn 地址但 0 个 relay 候选」。

### 步骤 2｜把 3 行加进 ddz 服务（脚本会打印实际值）

```bash
systemctl edit ddz
```

在 `[Service]` 下加（用脚本打印的真实值替换）：

```ini
[Service]
Environment=TURN_SECRET=<脚本生成的32字节hex>
Environment=TURN_URLS=turn:101.201.106.149:3478,turn:101.201.106.149:3478?transport=tcp
Environment=TURN_HOST=101.201.106.149
```

三个变量含义：
- `TURN_SECRET` ↔ 必须和 `/etc/turnserver.conf` 的 `static-auth-secret` **完全一致**
- `TURN_URLS` ↔ 必须写**公网 IP**，不能写 `127.0.0.1` 或内网 IP
- `TURN_HOST` ↔ v100 修好了，服务端现在真的会读它；不写 `TURN_URLS` 时用它兜底

### 步骤 3｜重启并确认配置被读到

```bash
systemctl daemon-reload
systemctl restart ddz coturn
sleep 2
systemctl is-active ddz coturn

curl -s http://127.0.0.1:8080/api/ice | python3 -m json.tool
```

期望（关键 3 项）：

```json
{
  "ok": true,
  "relay": true,
  "iceServers": [
    { "urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
    { "urls": ["turn:101.201.106.149:3478", "turn:101.201.106.149:3478?transport=tcp"],
      "username": "1795447400:ddz",
      "credential": "<base64 HMAC>" }
  ],
  "hint": "已配置 TURN 中继"
}
```

> `relay:true` **只证明服务端读到了配置**，不代表 UDP 真的通。必须做第 ④ 步。

### 步骤 4｜三级验证（按可信度从低到高，建议全做）

**① 命令行读配置**

```bash
node /opt/ddz/scripts/verify-turn.js
# 从外网/手机网络测：DDZ_URL=http://101.201.106.149:8080 node /opt/ddz/scripts/verify-turn.js
```

会逐项打印 `relay` / `turn:` 地址数 / 是否有临时凭证；没配好时直接给出 5 条排查清单。

**② 真实 Allocate（证明 coturn 能分配中继地址）**

```bash
node /opt/ddz/scripts/verify-turn.js --deep
```

脚本会**从 `/api/ice` 取服务端算好的 `username`/`credential`** 去调 `turnutils_uclient`，
看到 `Total allocate` / `relay address` 即通过。

> ❗ 别写 `turnutils_uclient -u ddz -w <TURN_SECRET>` —— coturn 用 `use-auth-secret`，
> 用户名必须是 `<时间戳>:ddz`、密码是 `base64(HMAC-SHA1(secret, 用户名))`，
> 那种写法一定失败。v99 的 `setup-turn.sh` 里给过这条错命令，**v100 已改掉**。

**③ 浏览器强制 relay 收集候选（最贴近真机）**

手机或电脑浏览器打开：

```
http://101.201.106.149:8080/verify-turn.html
```

点「开始检测」→ 页面用 `iceTransportPolicy:'relay'` 建 `RTCPeerConnection` 并收集 ICE 候选。

- ✅ 出现 **`typ relay`** 候选 → TURN 真的可用，跨网络能通
- ❌ 有 `turn:` 地址但 **0 个 relay 候选** → coturn 没起来 / UDP 3478 或 49152-65535 没放行 / 安全组没开 / secret 不一致

**④ 最终真机双网验证（唯一能 100% 定论的）**

1. 手机 A 连 **WiFi**，手机 B 关 WiFi 走 **4G**（最好不同运营商）
2. A 给 B 打**视频通话**
3. B 接听后，两边都应显示 **「视频通话中」**、能看到画面、听到声音；A 可能弹一句「已通过服务器中转接通（双方不在同一网络）」
4. 如果显示 **「语音通话 · 按住说话，松开对方立即听到」** → 中继没生效，回到下面排错表

**手机侧**：v100 起每次通话都会自动刷新 `/api/ice`，**管理员部署完 TURN 后，已经开着的 App 不用杀进程重开**；但第一次验证前建议杀进程重开一次，确保拿到 `?v=v100` 的新 JS。

### 步骤 5｜排错表

| 现象 | 原因 / 处理 |
|---|---|
| `/api/ice` 仍 `relay:false` | 环境变量没进 ddz（`systemctl cat ddz \| grep TURN`）；改完必须 `daemon-reload && restart ddz` |
| 本机 `curl 127.0.0.1` 报 false、外网报 true | 只设了 `TURN_SECRET` 没设 `TURN_URLS/TURN_HOST` 时 `guessTurnHost` 对 localhost 返回空 → 用 `DDZ_URL=http://公网IP:8080` 重跑，或把三个变量都配上 |
| 有 `turn:` 地址、0 个 relay 候选 | 云安全组 UDP 3478 / 49152-65535 没开；`systemctl is-active coturn`；`tail -50 /var/log/turnserver.log` |
| `turnutils_uclient` 认证失败 | `TURN_SECRET` 与 `/etc/turnserver.conf` 的 `static-auth-secret` 不一致；或用了错误的 `-u ddz -w secret` 写法 |
| 候选有 relay 但真机仍降级 | 手机装的是旧 APK / 旧 JS → 杀进程重开或清 WebView 缓存；确认 `/` 返回 `content="v100"` |
| 双方都显示「正在呼叫」但接听后黑屏 | 摄像头权限没给 / 对方 WebView 不支持该编码；见 `public/js/app.js` 的编码错误明确提示 |
| 同一 WiFi 也连不上 | 查 `call:signal` 是否正常（`v100` 已修 ICE 候选早到被丢弃的 bug） |

---

## 四、v100 针对「开启 TURN 是否生效」修的 3 个问题

1. **【关键】ICE 配置只在 App 启动时拉一次**
   `call.js` 原来 `init()` 里 `loadIce()` 一次，服务器后来部署 TURN，已开着 App / 前台服务保活的用户拿不到新配置 —— 「开启了却依然跨网打不通」。
   现在 `start / onInvite / accept / onAccept / acceptSecret` 五个入口都调 `refreshIce()` 强制重拉，
   `setupRtc()` 会**等刷新完成再建 RTCPeerConnection**（`setupRtcNow`），保证用最新 turn 地址与凭证。
   专项实测（服务器先不开 TURN、App 已启动 → 模拟管理员开启 → 直接打电话）：**8/8**，两端建连配置里都出现了 `turn:`，无需重开 App。

2. **`TURN_HOST` 环境变量声明了却从未读取**
   `server.js` 里 `let TURN_HOST = ''` 从没赋值，而 `setup-turn.sh` 让用户配 `Environment=TURN_HOST=...`，等于白配。
   改成 `process.env.TURN_HOST || ''`。

3. **`setup-turn.sh` 的自检命令在 `use-auth-secret` 模式下必然失败**
   原命令 `turnutils_uclient -T -u ddz -w <secret>` 认证方式错了。改成指向 `verify-turn.js` / `verify-turn.html` 三级验证，并写明正确凭证规则。

另外新增 `scripts/verify-turn.js`、`public/verify-turn.html` 两个验证工具。

---

## 五、本轮「各项功能 + 打牌」复查结果

**打牌专项（真服务端 + 真 WS，三种玩法各跑完整一局）33/33**：
`trio54` 三人 54 张、`duo37` 叫分加倍、`cut37` 减牌竞叫，覆盖发牌张数、叫分/竞叫阶段、加倍、出牌、跑到 `result`、
`winnerSide`/`coinDelta`/`coins`、金币按结算变化、战绩写入、战绩无 `let46`、**再来一局重新发牌并跑完**。
另跑完整一局到金币战绩 10/10。

其余全量（全部对 `ddz-v100.zip` 解压本体复跑）：

| 模块 | 结果 |
|---|---|
| 按钮矩阵（真点击 75 项） | 75/75 |
| 浏览器全量 / 交叉浏览器 / 交叉 WS | 51/51、16/16、14/14 |
| v96 专项 / v96 WS / v95 专项 | 32/32、17/17、26/26 |
| v93 WS / v92 全量 WS | 11/11、26/26 |
| v99 专项（BGM 时机/文件保存/编码提示/缓存） | 19/19 |
| q5 媒体（图片/视频/文件 发送→播放→保存→缓存） | 17/17 |
| Q1 跨网 WebRTC / 真实 Call 视频通话 / TURN 热开启 | 8/8、5/5、8/8 |
| uploads 自愈 | 8/8 |
| JS 语法 / 页面异常 | 0 失败 / 0 |

**未发现新的功能或打牌 bug。** 唯一一条 50/51 是老断言写死 `?v=v99`，升 v100 后过期，改成通用 `?v=v` 后 51/51；
不是产品问题，也没有把 FAIL 改绿掩盖。

---

## 六、部署 v100（不装 TURN 也要做，因为改了 `server.js` 和 `call.js`）

```bash
scp ~/ddz-v100.zip root@101.201.106.149:/root/
cd /opt/ddz && tar czf /root/ddz-backup-v99-$(date +%Y%m%d%H%M).tgz public server shared scripts android-src
unzip -o /root/ddz-v100.zip -d /opt/ddz
systemctl restart ddz && sleep 2 && systemctl is-active ddz

curl -s http://127.0.0.1:8080/ | grep -o 'content="v100"'
curl -s http://127.0.0.1:8080/api/ice | grep -o '"relay":[a-z]*'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/verify-turn.html
```

**这次 `server.js` 改了，必须 `systemctl restart ddz`。**
Java 相对 v99 没改 → **不用重编译 APK**；前端手机杀进程重开拿 `?v=v100` 新 JS 即可。

> 不装 TURN 也能用：同一 WiFi 下真·语音/视频已经可用（8/8 + 5/5 已验），
> 只有跨网络架构才需要走上面步骤 1~4。

---

## 七、如实说明

- 沙盒里**没有两台真机、没有两个运营商网络**。「配好 TURN 后 4G↔WiFi 100% 通」没有实机证据，
  只能由「强制 relay 时无 TURN 必失败」+ 标准 WebRTC/TURN 行为推断，且依赖云安全组放行 UDP 端口。
- `verify-turn.js --deep` 需要服务器装了 `turnutils_uclient`（`apt install coturn` 自带）；没装会明确提示改用浏览器页。
- 三级验证里 **③ 浏览器 relay 候选** 和 **④ 真机双网通话** 是唯二能证明「媒体流真的能走中继」的手段，
  ① `relay:true` 只证明配置读到了。请把 ④ 做完再下结论。
- 编码 100% 播放仍受限于系统 WebView 解码器，网页层兜底到「明确说明 + 保存给系统播放器」；服务端转码未做。
- 聊天里那批 `资源解析服务请求失败` 是文档预览够不到 `127.0.0.1` / Gradle / Google Maven，不是软件故障。
