#!/usr/bin/env bash
# ============================================================================
# ddz TURN 中继一键部署（让「一个 WiFi、一个 4G」也能真·语音/视频通话）
#
# 背景：v99 实测结论
#   · 同一 WiFi / 同局域网：WebRTC 用 host/srflx 候选直连，语音+视频都通
#   · 跨运营商 / 4G↔WiFi / 对称 NAT：必须走 TURN 中继；不配就降级「按住说话」
#   · 软件层信令（call:signal 转发 offer/answer/candidate）已完整，无需改代码
#   · Capacitor 页面是 https://localhost（安全上下文），摄像头/麦克风可用
#
# 用法（在服务器上以 root 执行）：
#   bash scripts/setup-turn.sh                 # 自动探测公网 IP
#   bash scripts/setup-turn.sh 1.2.3.4        # 或手动指定公网 IP
#
# 执行完按脚本最后打印的三行去改 /etc/systemd/system/ddz.service 并重启。
# ============================================================================
set -euo pipefail

PUB_IP="${1:-}"
if [ -z "$PUB_IP" ]; then
  PUB_IP="$(curl -s --max-time 5 https://api.ipify.org 2>/dev/null || true)"
fi
if [ -z "$PUB_IP" ]; then
  PUB_IP="$(curl -s --max-time 5 http://ifconfig.me 2>/dev/null || true)"
fi
if [ -z "$PUB_IP" ]; then
  echo "✘ 探测不到公网 IP，请手动传入：bash $0 <公网IP>"; exit 1
fi

TURN_SECRET="$(openssl rand -hex 24)"
echo "==> 公网 IP: $PUB_IP"
echo "==> 安装 coturn ..."
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq coturn
elif command -v yum >/dev/null 2>&1; then
  yum install -y coturn
else
  echo "✘ 未识别的包管理器，请手动安装 coturn"; exit 1
fi

cat > /etc/turnserver.conf <<EOF
# ddz WebRTC TURN（由 scripts/setup-turn.sh 生成）
listening-port=3478
tls-listening-port=5349
listening-ip=0.0.0.0
relay-ip=$PUB_IP
external-ip=$PUB_IP
min-port=49152
max-port=65535
fingerprint
use-auth-secret
static-auth-secret=$TURN_SECRET
realm=ddz
total-quota=100
stale-nonce=600
no-multicast-peers
no-loopback-peers
no-cli
log-file=/var/log/turnserver.log
simple-log
EOF

# 开机自启
if [ -f /etc/default/coturn ]; then
  sed -i 's/^#*TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn || true
  grep -q 'TURNSERVER_ENABLED' /etc/default/coturn || echo 'TURNSERVER_ENABLED=1' >> /etc/default/coturn
fi
systemctl enable coturn 2>/dev/null || true
systemctl restart coturn
sleep 1
systemctl is-active coturn

echo "==> 放行防火墙（UDP 3478 + 中继端口段 49152-65535）"
if command -v ufw >/dev/null 2>&1; then
  ufw allow 3478/udp  >/dev/null 2>&1 || true
  ufw allow 3478/tcp  >/dev/null 2>&1 || true
  ufw allow 49152:65535/udp >/dev/null 2>&1 || true
fi
if command -v firewall-cmd >/dev/null 2>&1; then
  firewall-cmd --permanent --add-port=3478/udp >/dev/null 2>&1 || true
  firewall-cmd --permanent --add-port=3478/tcp >/dev/null 2>&1 || true
  firewall-cmd --permanent --add-port=49152-65535/udp >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
fi
echo "    ⚠ 云厂商安全组也要放行 UDP 3478 与 UDP 49152-65535，否则跨网仍不通"

echo
echo "================ 接下来把这 3 行加进 ddz 服务环境 ================"
echo "  systemctl edit ddz    # 在 [Service] 下加："
echo "  Environment=TURN_SECRET=$TURN_SECRET"
echo "  Environment=TURN_URLS=turn:$PUB_IP:3478,turn:$PUB_IP:3478?transport=tcp"
echo "  Environment=TURN_HOST=$PUB_IP"
echo "  # 配完 TURN 后手机端不必强制重开 App：v100 起每次通话会自动刷新 /api/ice；"
echo "  # 但保险起见，第一次验证前建议杀进程重开一次，确保拿到新的前端 JS。"
echo
echo "  然后："
echo "  systemctl daemon-reload && systemctl restart ddz coturn"
echo
echo "  验证（三选一，按可信度从低到高）："
echo "  ① curl -s http://127.0.0.1:8080/api/ice"
echo "       应返回 relay:true 且带 turn: 地址（只证明配置已读到，不证明 UDP 真的通）"
echo "  ② node /opt/ddz/scripts/verify-turn.js"
echo "       用 /api/ice 返回的临时凭证调 turnutils_uclient 真实分配中继地址"
echo "  ③ 浏览器打开 http://$PUB_IP:8080/verify-turn.html"
echo "       点「开始检测」，强制 iceTransportPolicy=relay，看到 typ relay 候选才算真的可用"
echo "  注意：coturn 用 use-auth-secret，用户名必须是 <时间戳>:ddz、密码是 HMAC-SHA1，"
echo "        直接 turnutils_uclient -u ddz -w '$TURN_SECRET' 一定失败，别用那种写法。"
echo
echo "  两台手机分别用 WiFi 和 4G 打一次视频：界面应显示「视频通话中」，"
echo "  而不是「语音通话 · 按住说话，松开对方立即听到」。"
echo "====================================================================="
