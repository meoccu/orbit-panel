#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Orbit Panel — Standalone Linux Node Agent Installer (v2.0.0)
#
# Security, Architecture & Low-Memory Design:
#  - Installs ONLY the isolated `orbit-agent.mjs` daemon + `sing-box` binary.
#  - ZERO WebUI code, ZERO admin credentials, ZERO database files on VPS nodes.
#  - Uses a single-node scoped `orb_agent_*` token valid ONLY for `/agent/v1/*`.
#  - Supports both systemd VPS and minimal Docker/proot containers (non-systemd).
#  - Supports `--memory-limit <MB>` (default 128) with V8 heap caps, Go
#    GOMEMLIMIT/GOGC tuning, and systemd MemoryMax enforcement.
#  - User VPN traffic connects DIRECTLY to this VPS's public IPv4 / IPv6 and
#    NEVER traverses the control plane.
# ==============================================================================

PANEL_URL=""
AGENT_TOKEN=""
INSTALL_DIR="/opt/orbit-agent"
DATA_DIR="/var/lib/orbit-agent"
CORE_BIN="/var/lib/orbit-agent/bin/sing-box"
SINGBOX_VERSION="1.11.4"
MEMORY_LIMIT_MB="128"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --panel) PANEL_URL="${2%/}"; shift 2 ;;
    --token) AGENT_TOKEN="$2"; shift 2 ;;
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --home) DATA_DIR="$2"; shift 2 ;;
    --core-bin) CORE_BIN="$2"; shift 2 ;;
    --singbox-version) SINGBOX_VERSION="$2"; shift 2 ;;
    --memory-limit) MEMORY_LIMIT_MB="${2%M}"; MEMORY_LIMIT_MB="${MEMORY_LIMIT_MB%m}"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$PANEL_URL" || -z "$AGENT_TOKEN" ]]; then
  echo "Usage: curl -fsSL https://<domain>/agent/install.sh | sudo bash -s -- --panel https://<domain> --token orb_agent_xxx [--memory-limit 128]" >&2
  exit 1
fi

if [[ "$AGENT_TOKEN" != orb_agent_* ]]; then
  echo "Error: --token must be a node-scoped orb_agent_* token (never pass admin credentials)." >&2
  exit 1
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Please run as root (e.g. with sudo)." >&2
  exit 1
fi

# Calculate safe V8 heap + Go memory budgets from MEMORY_LIMIT_MB
if ! [[ "$MEMORY_LIMIT_MB" =~ ^[0-9]+$ ]] || [[ "$MEMORY_LIMIT_MB" -lt 64 ]]; then
  MEMORY_LIMIT_MB=128
fi
if [[ "$MEMORY_LIMIT_MB" -le 160 ]]; then
  NODE_HEAP_MB=24
  GO_MEM_MB=56
  GO_GC=20
  SYS_HIGH_MB=$((MEMORY_LIMIT_MB * 75 / 100))
  SYS_MAX_MB=$((MEMORY_LIMIT_MB - 8))
elif [[ "$MEMORY_LIMIT_MB" -le 512 ]]; then
  NODE_HEAP_MB=48
  GO_MEM_MB=$((MEMORY_LIMIT_MB / 2))
  GO_GC=25
  SYS_HIGH_MB=$((MEMORY_LIMIT_MB * 80 / 100))
  SYS_MAX_MB=$((MEMORY_LIMIT_MB - 16))
else
  NODE_HEAP_MB=96
  GO_MEM_MB=$((MEMORY_LIMIT_MB / 2))
  GO_GC=40
  SYS_HIGH_MB=$((MEMORY_LIMIT_MB * 85 / 100))
  SYS_MAX_MB="$MEMORY_LIMIT_MB"
fi

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  x86_64|amd64) ARCH="amd64"; NODE_ARCH="x64" ;;
  aarch64|arm64) ARCH="arm64"; NODE_ARCH="arm64" ;;
  *) echo "Unsupported CPU architecture: $ARCH_RAW" >&2; exit 1 ;;
esac

echo "[1/5] Ensuring prerequisites (curl, ca-certificates, xz) and Node.js (>= 20)..."
if ! command -v curl >/dev/null 2>&1 || ! command -v xz >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends curl ca-certificates xz-utils tar >/dev/null
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache curl ca-certificates xz tar >/dev/null
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q curl ca-certificates xz tar >/dev/null
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q curl ca-certificates xz tar >/dev/null
  fi
fi

NODE_BIN="$(command -v node || true)"
NODE_MAJOR=0
if [[ -n "$NODE_BIN" ]]; then
  NODE_MAJOR="$("$NODE_BIN" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
fi
if [[ "$NODE_MAJOR" -lt 20 ]]; then
  echo "      Installing Node.js 22 LTS (${NODE_ARCH}) into /usr/local..."
  NODE_VER="v22.14.0"
  TMP_NODE="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-linux-${NODE_ARCH}.tar.xz" -o "${TMP_NODE}/node.tar.xz"
  tar -xJf "${TMP_NODE}/node.tar.xz" -C /usr/local --strip-components=1
  rm -rf "$TMP_NODE"
  NODE_BIN="/usr/local/bin/node"
fi
echo "      Using Node.js: $("$NODE_BIN" -v) ($NODE_BIN) · Budget: ${MEMORY_LIMIT_MB}MB (V8=${NODE_HEAP_MB}MB, GOMEMLIMIT=${GO_MEM_MB}MiB)"

HAS_SYSTEMD=0
if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
  HAS_SYSTEMD=1
fi

echo "[2/5] Preparing directories..."
mkdir -p "$INSTALL_DIR" "$DATA_DIR/bin" "$DATA_DIR/core" "$DATA_DIR/certs" "$DATA_DIR/logs" /etc/orbit-agent
if [[ "$HAS_SYSTEMD" -eq 1 ]]; then
  id -u orbit >/dev/null 2>&1 || useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin orbit
fi

echo "[3/5] Installing sing-box (${ARCH})..."
if [[ ! -x "$CORE_BIN" ]]; then
  TMP_SB="$(mktemp -d)"
  SB_URL="https://github.com/SagerNet/sing-box/releases/download/v${SINGBOX_VERSION}/sing-box-${SINGBOX_VERSION}-linux-${ARCH}.tar.gz"
  curl -fsSL "$SB_URL" -o "${TMP_SB}/sing-box.tar.gz"
  tar -xzf "${TMP_SB}/sing-box.tar.gz" -C "$TMP_SB"
  install -m 0755 "${TMP_SB}/sing-box-${SINGBOX_VERSION}-linux-${ARCH}/sing-box" "$CORE_BIN"
  rm -rf "$TMP_SB"
fi
echo "      sing-box ready: $("$CORE_BIN" version | head -n 1)"

echo "[4/5] Downloading standalone orbit-agent.mjs (agent-only, zero WebUI)..."
curl -fsSL "${PANEL_URL}/agent/orbit-agent.mjs" -o "${INSTALL_DIR}/orbit-agent.mjs"
chmod 0755 "${INSTALL_DIR}/orbit-agent.mjs"

cat > /etc/orbit-agent/config.json <<EOF
{
  "panelUrl": "${PANEL_URL}",
  "agentToken": "${AGENT_TOKEN}",
  "homeDir": "${DATA_DIR}",
  "coreBin": "${CORE_BIN}",
  "gomemlimit": "${GO_MEM_MB}MiB",
  "gogc": "${GO_GC}"
}
EOF
chmod 0600 /etc/orbit-agent/config.json

if [[ "$HAS_SYSTEMD" -eq 1 ]]; then
  chown -R orbit:orbit "$INSTALL_DIR" "$DATA_DIR" /etc/orbit-agent
  echo "[5/5] Installing hardened systemd service (MemoryMax=${SYS_MAX_MB}M)..."
  cat > /etc/systemd/system/orbit-agent.service <<EOF
[Unit]
Description=Orbit Panel Node Agent (Direct-Connect sing-box)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=orbit
Group=orbit
WorkingDirectory=${INSTALL_DIR}
Environment=GOMEMLIMIT=${GO_MEM_MB}MiB
Environment=GOGC=${GO_GC}
ExecStart=${NODE_BIN} --max-old-space-size=${NODE_HEAP_MB} --v8-pool-size=1 ${INSTALL_DIR}/orbit-agent.mjs --config /etc/orbit-agent/config.json
Restart=always
RestartSec=2
LimitNOFILE=1048576
MemoryHigh=${SYS_HIGH_MB}M
MemoryMax=${SYS_MAX_MB}M
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=${DATA_DIR}

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable --now orbit-agent
  sleep 2
  systemctl status orbit-agent --no-pager || true
  echo ""
  echo "Orbit Node Agent installed and running (systemd, limit=${MEMORY_LIMIT_MB}MB)!"
  echo "Check live logs: journalctl -u orbit-agent -f"
else
  echo "[5/5] Container/non-systemd mode detected: installing background supervisor..."
  cat > /usr/local/bin/orbit-agent-supervisor.sh <<EOF
#!/usr/bin/env bash
export GOMEMLIMIT="${GO_MEM_MB}MiB"
export GOGC="${GO_GC}"
LOG_FILE="${DATA_DIR}/logs/agent.log"
while true; do
  # Keep log file compact (< 2MB)
  if [[ -f "\$LOG_FILE" ]] && [[ "\$(wc -c < "\$LOG_FILE" 2>/dev/null || echo 0)" -gt 2097152 ]]; then
    tail -n 500 "\$LOG_FILE" > "\${LOG_FILE}.tmp" && mv "\${LOG_FILE}.tmp" "\$LOG_FILE"
  fi
  "${NODE_BIN}" --max-old-space-size=${NODE_HEAP_MB} --v8-pool-size=1 "${INSTALL_DIR}/orbit-agent.mjs" --config /etc/orbit-agent/config.json >> "\$LOG_FILE" 2>&1 || true
  sleep 2
done
EOF
  chmod 0755 /usr/local/bin/orbit-agent-supervisor.sh

  cat > /usr/local/bin/orbit-agent-ctl <<EOF
#!/usr/bin/env bash
PID_FILE="${DATA_DIR}/agent-supervisor.pid"
LOG_FILE="${DATA_DIR}/logs/agent.log"
case "\${1:-status}" in
  start)
    if [[ -f "\$PID_FILE" ]] && kill -0 "\$(cat "\$PID_FILE")" 2>/dev/null; then
      echo "orbit-agent already running (pid=\$(cat "\$PID_FILE"))"
      exit 0
    fi
    setsid /usr/local/bin/orbit-agent-supervisor.sh </dev/null >/dev/null 2>&1 &
    echo \$! > "\$PID_FILE"
    sleep 2
    echo "orbit-agent started (supervisor pid=\$(cat "\$PID_FILE"))"
    ;;
  stop)
    if [[ -f "\$PID_FILE" ]]; then
      kill -- -"\$(cat "\$PID_FILE")" 2>/dev/null || kill "\$(cat "\$PID_FILE")" 2>/dev/null || true
      rm -f "\$PID_FILE"
    fi
    pkill -f "orbit-agent.mjs" 2>/dev/null || true
    pkill -f "/var/lib/orbit-agent/bin/sing-box" 2>/dev/null || true
    echo "orbit-agent stopped"
    ;;
  restart)
    "\$0" stop
    sleep 1
    "\$0" start
    ;;
  status)
    ps aux | grep -E "orbit-agent|sing-box" | grep -v grep || echo "not running"
    ;;
  logs)
    tail -n "\${2:-50}" "\$LOG_FILE" 2>/dev/null || echo "no logs yet"
    ;;
  *)
    echo "Usage: orbit-agent-ctl {start|stop|restart|status|logs}"
    exit 1
    ;;
esac
EOF
  chmod 0755 /usr/local/bin/orbit-agent-ctl
  /usr/local/bin/orbit-agent-ctl restart
  echo ""
  echo "Orbit Node Agent installed and running (container supervisor, limit=${MEMORY_LIMIT_MB}MB)!"
  echo "Manage: orbit-agent-ctl {status|logs|restart|stop}"
fi
