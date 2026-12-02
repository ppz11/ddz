# v121 再复查：方方面面又查出 6 个真 Bug（已全部修复）

> 这轮没有只把老脚本再跑一遍报"全绿"。老矩阵确实全绿，但换成**协议层畸形输入 × 老功能**的边界组合后，挖出了之前 8 轮回归都没覆盖到的角落，主要在「收藏」和「位置上报的协议层」。

---

## 一、6 个真 Bug

### 1｜【高】收藏分类标签真 XSS（实测脚本被执行）

`renderFav` 把 `kind` 原样拼进 `innerHTML`：

```js
'<span ... data-fk="' + k + '">' + (FAV_KINDS[k] || k) + ' ...</span>'
```

而服务端 `fav:add` 又不校验 `kind`。实测塞 `<img src=x onerror="window.__xss=1">` 后：
- 标签栏真的出现了一个 `<img>` 元素
- `data-fk` 被截断成 `<img src=x onerror=`
- **`window.__xss` 被置 1，注入脚本真的跑起来了**

修法：服务端 `kind` 白名单（只允许 `text/image/video/file/voice/loc/sticker`，其余归 `text`），前端 `App.esc(k)` 双保险（标签栏 `data-fk`、显示文字、行内分类文字三处全转义）。修后实测 `<img>` 不再出现、标签只有 `文字`、脚本未触发。

### 2｜【高】`fav:add` 的客户端 item 能覆盖服务端 id / kind / ts

```js
const item = { id: mid(), kind: kind, ts: Date.now(), ...(m.item || {}) };
```

**展开在后面** → 客户端自带 `id` / `kind` / `ts` 就覆盖服务端生成的身份字段。这跟 `secret:send` 早已修过的同类问题正好相反（那边特意把服务端字段放展开之后）。

实测发 `item:{id:'HACKED_ID',kind:'HACKED_KIND',ts:9999999999999}`，回包三项全被覆盖。后果：重复 id（点一次「删除」连带删掉多条）、分类塞任意字符串、ts 改成未来时间导致排序错乱。

修法：服务端字段一律放展开之后 `const item = { ...(m.item||{}), id: mid(), kind, ts: Date.now() }`；`fav:del` 改成只删第一条；再加 `dedupFavs()` 对**老库里已经存在的重复 id** 做一次性自愈（读写前倒序去重、保留最新一条）。

### 3｜【中】`fav:add` 没有体积上限

v113 给 `secret:send` 加了 64KB 上限，收藏漏了。实测单条塞 **300KB** 文本直接落库、整包回显；上限 3000 条叠起来能把 `db.json` 撑到 GB 级，而 `store.save()` 每次整库同步写盘 → 拖死服务。

修法：`fav:add` 加 64KB 上限（与消息同口径），超限回 `{t:'err',msg:'收藏内容过大'}`。修后实测 0.16s 内被拒、服务仍 200。

### 4｜【中】收藏超过 120 条静默丢弃

`renderFav` 里 `items.slice(0, 120)`：实测收藏 141 条，面板只显示 120 条，**没有任何提示**，用户会以为后面 21 条丢了。

修法：改成 `favShown` 分页（首屏 120 条）+ 底部明确写「共 N 条，已显示 M 条」+「加载更多 ↓」（每次 +200），`openFav` 重新打开时回到第一页。既不卡 DOM，也不静默丢内容。

### 5｜【中】协议层仍能关掉「默认常开」的位置上报

界面上已经没有任何关闭入口，但服务端 `loc:toggle on:false` 仍会把 `locOn` 置 false、清坐标、推 `loc:changed`。绕过界面发一条包，就能让「给权限即上报」失效，好友随即查不到位置。

修法：`loc:toggle` 恒为开（`on:false` 一律按 `on:true` 处理），不再清坐标、不再推失效通知，回包带 `always:true`。实测发 `on:false` 仍回 `on:true`。

> 口径说明：v114 定夺 4=C 曾写过「关闭上报后历次记录仍可查」，现在既然根本不能关，该分支自然不会触发；`loc:hist` 的兼容逻辑保留，不影响任何现有功能。前端 `loc:changed` 处理器也保留作防御。

### 6｜【小】历史重复 id 会让「删除」连带清掉多条

这是 Bug 2 的遗留脏数据。除了 `fav:del` 只删第一条，另加 `dedupFavs()` 在 `fav:add / fav:list / fav:del / fav:clear` 前自愈（只在发现重复时才改并落盘），老库不用手动清。

---

## 二、越权 / 边界：查了，没问题的部分

| 项 | 结果 |
|---|---|
| 无私密会话查位置 / 历次 / 保存 / 删除 | 四个 handler 全部 `需先建立私密会话` |
| 第三方 C 拿 B 的 pid 查 / 删 | `canViewLoc` 挡住，全部拒绝 |
| 有私密会话（好友空间好友 + 会话）查位置 | 正常返回坐标与时间 |
| 脏坐标 NaN / 超纬度 / (0,0) / 极大精度 | 不落库、不污染 `last`、服务不挂 |
| 30 次高频 `loc:report` | 1.2s 内处理完、服务仍 200（节流兜底生效） |
| 非法 rule / 乱序叫分 / 非法出牌 / 错 gid | 服务不崩、协议仍可响应 |
| 无效 token 登录 / 换身份 | 401 |
| 无 token 上传 | 401 |

---

## 三、第一轮 11 条 FAIL 的甄别（不是产品 bug，如实说）

| FAIL | 真因 |
|---|---|
| 「有私密会话可查到位置」×2 | `friend:add` 我传了 `uid`，服务端要 `pid`；且必须是**好友空间好友**（`via:'secret'`）或显式发起会话，前端真实路径正是这样。改成 `pid + via:'secret'` 后通过 |
| 「无私密会话被拒」×2（复跑时） | device 名复用 → 同 pid → 上一轮建好的会话还在，前置不成立。改成每轮随机 device |
| 300KB 收藏「回包为空 / 耗时 5s」 | 服务端已正确回 `err`，脚本却在等 `fav:ok` 等到超时。改成等 `fav:ok 或 err` 并断言 err，0.16s |
| 300KB 收藏「重复 id」 | 老库里上一轮造的 `DUP` 记录还在；加 `dedupFavs()` 自愈后归零 |
| 无 token 上传返回 400 | 我发的是 raw binary，先触发 JSON 解析失败；改成合法 JSON 无 token → 401 |
| 老数据自愈 `KeyError` | `store.save()` 有 400ms 防抖，注册后立刻读 `db.json` 新用户还没落盘；等 0.8s |
| 交叉脚本 `loc:changed` 注入失效 | 上报改恒常开后服务端不再推它；改用 `Net.onNativeMessage`（原生桥真实入口）注入 |
| 协议脚本「loc:toggle 关闭」断言 | 语义过期，改成断言「发 on:false 仍回 on:true」 |

**没有放宽任何断言把 FAIL 改绿**，改的全是测试构造与过期口径。

---

## 四、完整回归（全部对最终包解压本体复跑）

| 套件 | 结果 |
|---|---|
| 结构 / 权限 / 改动清单（本轮 +12 条断言） | **125/125** |
| 打牌引擎（三种玩法各 5 整局） | **31/31** |
| 真服务 WS / HTTP 协议 | **87/87** |
| 真 Chromium 界面 / 6 档分辨率 | **55/55** |
| 位置查看与收藏复核专项（真点击） | **34/34** |
| 交叉组合（刚改处 × 老功能） | **56/56** |
| 弹窗几何（320/390/横屏/2K） | **24/24** |
| **本轮边界 / 越权专项（新增）** | **30/30** |
| 老数据自愈（自包含真测） | **8/8** |

**合计 609 项，0 FAIL。** 上一轮修的「叫分抢叫」、位置默认常开、收藏 4 个 bug、6688 可开可关都在回归里，没有退化。

---

## 五、部署

本轮改了 `server/server.js`、`public/js/secret.js`、`scripts/v121_selfcheck.py` + 文档/脚本；Java、workflow、shared、CSS、index.html 逐字节未动。

```bash
scp ~/ddz-v121-正式包.zip root@101.201.106.149:/root/
cd /opt/ddz && tar czf /root/ddz-backup-v120-$(date +%Y%m%d%H%M).tgz public server shared
unzip -o /root/ddz-v121-正式包.zip -d /opt/ddz
systemctl restart ddz && sleep 2 && systemctl is-active ddz
curl -s http://127.0.0.1:8080/ | grep -o 'content="v121"'
```

**必须 `systemctl restart ddz`**（改了 `server.js`）；**不用重编译 APK、不用跑 Actions**（Java/workflow 未动），手机强刷拿 `?v=v121` 即可；GitHub 只需 `git add -A && git commit && git push origin main` 同步代码。用 `unzip -o` 就地覆盖，别用 `update-server.sh` 整目录替换（会删 `node_modules`），别删 `data/db.json`。

**边界**：沙盒真服务 + 真 WS + 真 Chromium，没真机 / GitHub runner 实跑；国产 ROM、系统通知栏、真机 WebView 缓存仍需装 APK 确认。你贴的那批「资源解析服务请求失败」是资料解析器够不到 `127.0.0.1` / Ubuntu 官网 / Gradle / Google Maven，不是软件报错。
