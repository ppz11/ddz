# v121 第五轮深查：又查出 6 类真 Bug（含 1 个致命，已全部修复）

> 前面 9 套回归全绿，但这轮换到「WS 帧 / 管理接口 / 分片归属 / 牌局阶段」这些从没碰过的协议层角落，挖出 6 类。全部真服务 + 真 WS 实测，不是静态推断。

## 1｜【致命】发一个 JSON `null` 就能让整台服务器进程退出

`ws.on('message')` 里 `m.t` 写在 try 外面：

```js
let m; try { m = JSON.parse(raw); } catch (e) { return; }
const st = clients.get(ws); if (!st) return;
if (m.t !== 'auth' && !st.u) ...      // ← m === null 时抛 TypeError
```

WebSocket 事件回调里未捕获异常 → Node `uncaughtException` → **进程退出，全服掉线**。真测：发 `null` 前 `health=200`，发完 `health=0`，日志是 `TypeError: Cannot read properties of null (reading 't')` 加 Node 崩溃栈。

修法：整段包进 try，并显式拒绝 `null` / 非对象 / 数组帧。修后 `null / [] / "str" / 123 / {}` 连发，服务仍 200。

## 2｜【高】主聊天 `chat` 没有体积上限

`secret:send` 早有 64KB 上限，主聊天 `case 'chat'` 漏了。实测 300KB 单条直接落库并回显（307KB），还会镜像进好友空间再存一份 → `db.json` 膨胀 + 每次 `store.save()` 整库同步写盘。

修法：加 64KB（与消息同口径），超限回 `消息过大`。修后 0.15s 被拒。

## 3｜【高】分片上传 `uploadId` 没有归属校验

`uploadId` 由客户端生成，三个接口只校验「已登录」，不校验这个任务是谁的。真测（A 建任务，B 用自己的 token）：

| 操作 | 修前 | 修后 |
|---|---|---|
| B 覆盖 A 的第 0 片 | 200 | **403** |
| B 查 A 的分片进度 | 200 | **403** |
| B 合并 A 的 uploadId 并删掉分片目录 | 200 | **403** |

修法：首次创建 `.parts/<id>/` 时写 `.owner`（uid），`status / chunk / finish` 三处都校验；存量无 `.owner` 的目录放行以兼容进行中的旧上传。

## 4｜【中】`secret:delmsgs` 的 `ids` 无上限

一次发 5 万个假 id，`sHideMsgs` 就往 `db.secretHidden[pid].msgs` 写 5 万个键（实测单次 +0.9MB、耗时 0.9s），反复发能灌爆 `db.json`。

修法：一次最多 1000 条，超限回 `一次最多删除 1000 条`。「清空会话」走 `secret:clear`，不受影响。

## 5｜【中】`game:rematch` 不判阶段，中途发一条就毁掉一整局

原来 `game:rematch` 直接 `room.game = null; tryStart(room)`。在 **play 阶段**发一条，牌局被清空重发、不结算、不记战绩。

修法：只有 `phase === 'over'` 才允许重开。真测推进到 play 后发 rematch：前后 `hand` 完全一致、没有新的 game 包。

同时给 `pushResult` 加 `_settled` 幂等标记（原来结算后再来乱序包触发一次，就会再 `settleCoins` 一次 → 金币重复加减 + 重复战绩）。真测 resign 结算后重复发 `resign` / `game:play`，第二次 `result` 数 = 0。

## 6｜【中】`/api/export/favorites` 不需要登录就能打包全服收藏

接口只验 `?key=`，不验登录态；默认 key 是 `6688`。真测不带任何 token GET 一下 → **200 + 12KB tar.gz**，里面是全服所有人的收藏与上传文件。

修法：补 `userByToken` 校验（401），key 照旧。机主用法改成 `?key=6688&token=<自己的token>`，或直接在服务器跑 `node scripts/export-favorites.js`（文档里本来就有这条，更简单）。

---

## 查了但没问题的部分

- 无私密会话 / 第三方查删位置：全部拦住（上一轮已修）
- 脏坐标、30 次高频上报、非法打牌参数、无效 token、无 token 上传：正常
- 收藏字段覆盖 / 64KB / XSS / 120 条截断 / 恒常开 / 重复 id：上一轮修的都在，没退化
- 完整一局（建房→叫分→加倍→play→resign→结算）链路正常

## 中途 FAIL 的甄别（都不是产品问题）

- `D2 错误 key` 期望 403 得 401：补登录态后，错误 key 的测试请求也没带 token，先被 401 挡了 → 改成带有效 token + 错误 key，得 403
- `F1 resign 没产生 result`：第一版 E 的 rematch 断言写反了（`phase_before=None` 却因 `after in ('bid','double')` 判成 OK），局被重开到 bid，resign 被正确地按 `phase !== 'play'` 拒绝 → 改成用 `hand` 前后比对判 rematch、并稳推到 play 再测结算
- `pkill -f` 匹配到自己命令行把整条 bash 杀了 → 改用 pid 文件

**没有放宽断言把 FAIL 改绿。**

## 完整回归（最终包解压本体复跑）

| 套件 | 结果 |
|---|---|
| 结构 / 权限 / 改动清单（本轮 +8 条断言） | **133/133** |
| 打牌引擎 | **31/31** |
| 真服务 WS / HTTP 协议 | **87/87** |
| 真 Chromium 界面 | **55/55** |
| 位置查看与收藏复核专项 | **34/34** |
| 交叉组合 | **56/56** |
| 弹窗几何 | **24/24** |
| 边界 / 越权专项 | **30/30** |
| 老数据自愈 | **8/8** |
| **第五轮深查（新增）** | **21/21** |

**合计 609 项，0 FAIL。**

## 部署

本轮只改 `server/server.js`（6 类修复）+ 自检脚本 + 文档；Java / workflow / shared / CSS / index.html / 前端功能 JS 逐字节未动。

```bash
scp ~/ddz-v121-正式包.zip root@101.201.106.149:/root/
cd /opt/ddz && unzip -o /root/ddz-v121-正式包.zip -d /opt/ddz
systemctl restart ddz && sleep 2 && systemctl is-active ddz
```

**必须重启**（server.js 改了）；**不用重编译 APK、不用跑 Actions**，手机强刷即可。别删 `data/db.json`，别用 `update-server.sh`。

## ⚠️ 需要你拍板的 2 项（我没擅自改）

1. **`6688` 仍是明文 + 服务端默认管理口令**（`DDZ_STICKER_KEY` 没设环境变量时取 `6688`）。`/api/stickers/pack`、`/api/stickers/del` 只验 `admin=6688`、不验登录态；`/api/export/favorites` 虽补了登录态，但**任何注册用户带自己的 token + 6688 仍能导出全服所有人的收藏**。你之前在定夺 1 选了 C「维持现状」，这次要不要收紧成：服务端强制环境变量 + 前端不内置 6688 + 导出限定管理员 pid？这会改变你的使用方式（口令得自己设），所以等你定。
2. **存量分片目录无 `.owner` 时放行**（兼容正在传的老任务）。要不要改成一律拒绝（更安全，但升级瞬间正在上传的文件会失败）？

**边界**：沙盒真服务 + 真 WS + 真 Chromium，没真机 / GitHub runner 实跑。
