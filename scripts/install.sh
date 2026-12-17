#!/usr/bin/env bash
# Orbit Panel installer for systemd-based Linux servers.
# Usage: sudo bash scripts/install.sh [options]
set -euo pipefail

APP_DIR="${ORBIT_APP_DIR:-/opt/orbit-panel}"
DATA_DIR="${ORBIT_DATA_DIR:-/var/lib/orbit-panel}"
SERVICE_NAME="orbit-panel"
SERVICE_USER="${ORBIT_SERVICE_USER:-orbit}"
PANEL_PORT="${ORBIT_PORT:-8080}"
ADMIN_USER="${ORBIT_ADMIN_USER:-admin}"
ADMIN_PASSWORD="${ORBIT_ADMIN_PASSWORD:-}"
BUILD_CORE=0
CORE_VERSION=""

usage() {
  cat <<'EOF'
用法: sudo bash scripts/install.sh [选项]

  --app-dir DIR       安装目录（默认 /opt/orbit-panel）
  --data-dir DIR      数据目录（默认 /var/lib/orbit-panel）
  --port PORT         面板端口（默认 8080）
  --user NAME         运行用户（默认 orbit）
  --admin-user NAME   初始化管理员用户名（默认 admin）
  --admin-password P  非交互初始化密码（至少 8 位）
  --build-core        用 Go 从源码编译带 v2ray_api 的内核（推荐，需 Go 1.24+）
  --core-version V    指定 sing-box 版本（默认 1.14.4）
  -h, --help          显示帮助

环境变量同样可用：ORBIT_APP_DIR / ORBIT_DATA_DIR / ORBIT_PORT /
ORBIT_ADMIN_USER / ORBIT_ADMIN_PASSWORD / ORBIT_SERVICE_USER
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-dir) APP_DIR="$2"; shift 2;;
    --data-dir) DATA_DIR="$2"; shift 2;;
    --port) PANEL_PORT="$2"; shift 2;;
    --user) SERVICE_USER="$2"; shift 2;;
    --admin-user) ADMIN_USER="$2"; shift 2;;
    --admin-password) ADMIN_PASSWORD="$2"; shift 2;;
    --build-core) BUILD_CORE=1; shift;;
    --core-version) CORE_VERSION="$2"; shift 2;;
    -h|--help) usage; exit 0;;
    *) echo "未知参数: $1" >&2; usage; exit 1;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "✘ 请使用 root 运行（sudo bash scripts/install.sh）" >&2
  exit 1
fi

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ ! -f "$SRC_DIR/package.json" || ! -d "$SRC_DIR/src" ]]; then
  echo "✘ 请在 Orbit Panel 源码目录内运行该脚本" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "✘ 未找到 Node.js，请安装 Node.js 22.16+（推荐 24 LTS）" >&2
  exit 1
fi
NODE_BIN="$(command -v node)"
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
NODE_MINOR="$("$NODE_BIN" -p "process.versions.node.split('.')[1]")"
if (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 16) )); then
  echo "✘ Node.js 版本过低：$("$NODE_BIN" -v)，需要 22.16+（推荐 24）" >&2
  exit 1
fi

echo "→ 安装目录: $APP_DIR"
echo "→ 数据目录: $DATA_DIR"
echo "→ Node.js:  $("$NODE_BIN" -v) ($NODE_BIN)"

if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
  echo "→ 已创建系统用户 $SERVICE_USER"
fi

run_as() {
  if command -v runuser >/dev/null 2>&1; then
    runuser -u "$SERVICE_USER" -- "$@"
  else
    sudo -u "$SERVICE_USER" "$@"
  fi
}

mkdir -p "$APP_DIR" "$DATA_DIR" "$DATA_DIR/bin"
install -d -m 0755 "$APP_DIR"
for item in bin src public scripts package.json README.md LICENSE; do
  if [[ -e "$SRC_DIR/$item" ]]; then
    cp -a "$SRC_DIR/$item" "$APP_DIR/"
  fi
done
chown -R "$SERVICE_USER":"$SERVICE_USER" "$APP_DIR" "$DATA_DIR"

cat > /etc/orbit-panel.env <<EOF
ORBIT_HOME=$DATA_DIR
NODE_ENV=production
EOF
chmod 600 /etc/orbit-panel.env

# Store the requested port in the panel settings (the UI manages it afterwards).
run_as env HOME="$DATA_DIR" ORBIT_HOME="$DATA_DIR" \
  "$NODE_BIN" "$APP_DIR/bin/orbit.mjs" config --port "$PANEL_PORT" >/dev/null

echo "→ 安装 sing-box 内核"
if [[ "$BUILD_CORE" -eq 1 ]]; then
  if ! command -v go >/dev/null 2>&1; then
    echo "✘ --build-core 需要 Go 1.24+，请先安装 https://go.dev/dl/" >&2
    exit 1
  fi
  run_as env HOME="$DATA_DIR" ORBIT_HOME="$DATA_DIR" \
    bash "$APP_DIR/scripts/build-core.sh" "${CORE_VERSION:-1.14.4}"
else
  CORE_ARGS=()
  if [[ -n "$CORE_VERSION" ]]; then CORE_ARGS=(--version "$CORE_VERSION"); fi
  run_as env HOME="$DATA_DIR" ORBIT_HOME="$DATA_DIR" \
    "$NODE_BIN" "$APP_DIR/bin/orbit.mjs" core install "${CORE_ARGS[@]}"
  echo "⚠ 官方 sing-box 构建不含 with_v2ray_api，逐用户流量统计不可用。"
  echo "  如需精确配额统计，请使用: sudo bash scripts/install.sh --build-core"
fi

if [[ -n "$ADMIN_PASSWORD" ]]; then
  echo "→ 初始化管理员 $ADMIN_USER"
  if run_as env HOME="$DATA_DIR" ORBIT_HOME="$DATA_DIR" \
      "$NODE_BIN" "$APP_DIR/bin/orbit.mjs" setup --username "$ADMIN_USER" --password "$ADMIN_PASSWORD"; then
    echo "✔ 管理员已创建"
  else
    echo "ℹ 面板已初始化，跳过创建管理员"
  fi
fi

echo "→ 安装 systemd 服务"
sed -e "s#__APP_DIR__#$APP_DIR#g" \
    -e "s#__DATA_DIR__#$DATA_DIR#g" \
    -e "s#__NODE_BIN__#$NODE_BIN#g" \
    -e "s#__SERVICE_USER__#$SERVICE_USER#g" \
    "$APP_DIR/scripts/orbit-panel.service" > "/etc/systemd/system/${SERVICE_NAME}.service"
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null
systemctl restart "$SERVICE_NAME"
sleep 1

echo
echo "✔ Orbit Panel 已安装并启动"
echo "  面板地址: http://<服务器IP>:$PANEL_PORT"
echo "  服务管理: systemctl status $SERVICE_NAME / journalctl -u $SERVICE_NAME -f"
echo "  环境变量: /etc/orbit-panel.env"
if [[ -z "$ADMIN_PASSWORD" ]]; then
  echo "  首次访问面板时需要创建管理员账号。"
fi
echo "  防火墙提示: 放行面板端口 $PANEL_PORT 及后续创建的节点端口（含 UDP）。"
