#!/usr/bin/env bash
# Build a sing-box core with the V2Ray stats API enabled.
# Usage: scripts/build-core.sh [version] [output]
# Env: GOOS / GOARCH for cross-compilation (default: host)
set -euo pipefail

VERSION="${1:-1.14.4}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${2:-$ROOT/data/bin/sing-box}"
TAGS="with_v2ray_api,with_quic,with_clash_api,with_acme,with_utls"

if ! command -v go >/dev/null 2>&1; then
  echo "✘ 未找到 Go。请安装 Go 1.24+：https://go.dev/dl/" >&2
  exit 1
fi

GO_VERSION="$(go env GOVERSION 2>/dev/null | sed 's/^go//')"
echo "→ Go $GO_VERSION, sing-box v$VERSION"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "→ 获取 sing-box 源码"
if command -v git >/dev/null 2>&1; then
  git clone --depth 1 --branch "v$VERSION" https://github.com/SagerNet/sing-box "$TMP/src"
else
  curl -fsSL "https://github.com/SagerNet/sing-box/archive/refs/tags/v$VERSION.tar.gz" -o "$TMP/src.tar.gz"
  mkdir -p "$TMP/src"
  tar -xzf "$TMP/src.tar.gz" -C "$TMP/src" --strip-components=1
fi

PATCH_FILE="$ROOT/scripts/patches/clash-user-metadata.patch"
if [ -f "$PATCH_FILE" ]; then
  echo "→ 应用 Clash 连接用户元数据补丁"
  (cd "$TMP/src" && patch -p1 < "$PATCH_FILE")
fi

echo "→ 编译（$TAGS）"
mkdir -p "$(dirname "$OUT")"
(
  cd "$TMP/src"
  CGO_ENABLED=0 go build \
    -tags "$TAGS" \
    -trimpath \
    -ldflags "-s -w -X github.com/sagernet/sing-box/constant.Version=$VERSION" \
    -o "$OUT" ./cmd/sing-box
)
chmod +x "$OUT"

echo "→ 校验"
"$OUT" version
echo "✔ 已生成: $OUT"
echo "  在面板「系统设置 → 内核 → 可执行文件路径」中留空即可使用该内核（默认 data/bin/sing-box）。"
