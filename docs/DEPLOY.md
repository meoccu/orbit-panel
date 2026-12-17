# 部署指南

## 前置条件

- Linux（Debian/Ubuntu/CentOS 等）或 Windows/macOS
- Node.js ≥ 22.13（推荐 24 LTS）
- 一个可用域名（Reality 不强制；TLS / ACME / 订阅需要）
- 放行面板端口与节点端口（TCP/UDP）

## 一键安装（推荐）

```bash
git clone <your-repo> orbit-panel
cd orbit-panel

sudo bash scripts/install.sh \
  --build-core \
  --admin-password 'ChangeMe_StrongPassword' \
  --port 8080
```

执行内容：

1. 检查 Node 版本；
2. 创建系统用户 `orbit`；
3. 复制代码到 `/opt/orbit-panel`，数据目录 `/var/lib/orbit-panel`；
4. 写入 `/etc/orbit-panel.env`；
5. 编译（`--build-core`）或下载 sing-box 内核到 `/var/lib/orbit-panel/bin`；
6. 创建管理员；
7. 安装并启动 `orbit-panel.service`。

```bash
systemctl status orbit-panel
journalctl -u orbit-panel -f
```

访问 `http://<服务器IP>:8080`。

> 不传 `--build-core` 时安装官方内核，**没有 `with_v2ray_api`**，无法按用户统计流量 / 执行配额。
> 生产环境建议加 `--build-core`（需要 Go 1.24+），或使用 Docker 镜像。

## 手动安装

```bash
sudo useradd -r -m -d /var/lib/orbit-panel -s /usr/sbin/nologin orbit
sudo mkdir -p /opt/orbit-panel /var/lib/orbit-panel
sudo cp -a bin src public scripts package.json /opt/orbit-panel/
sudo chown -R orbit:orbit /opt/orbit-panel /var/lib/orbit-panel

sudo tee /etc/orbit-panel.env >/dev/null <<'EOF'
ORBIT_HOME=/var/lib/orbit-panel
EOF

# 首次设置面板端口（之后可在 UI 中修改）
sudo -u orbit env ORBIT_HOME=/var/lib/orbit-panel \
  node /opt/orbit-panel/bin/orbit.mjs config --port 8080

sudo -u orbit env ORBIT_HOME=/var/lib/orbit-panel \
  node /opt/orbit-panel/bin/orbit.mjs core install
```

systemd 单元可参考 `scripts/orbit-panel.service`，把 `__APP_DIR__`、`__DATA_DIR__`、`__NODE_BIN__`、`__SERVICE_USER__` 替换为实际值。

## Nginx + HTTPS

```nginx
server {
    listen 80;
    server_name panel.example.com;
    location /.well-known/acme-challenge/ { root /var/www/letsencrypt; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl http2;
    server_name panel.example.com;

    ssl_certificate     /etc/letsencrypt/live/panel.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/panel.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;        # SSE 日志
        proxy_read_timeout 3600s;
    }
}
```

- 若面板只监听本机，设置 `ORBIT_HOST=127.0.0.1`；
- 反向代理时设置 `ORBIT_TRUST_PROXY=1`，使登录限流/审计获取真实 IP，并让 Cookie 自动加 `Secure`；
- 面板设置中的「面板外部地址」填 `https://panel.example.com`，订阅链接会优先使用它。

## 防火墙

```bash
# 面板
ufw allow 8080/tcp
# 节点端口（示例）
ufw allow 443/tcp
ufw allow 443/udp     # Hysteria2 / TUIC
ufw allow 8443/tcp
```

云厂商安全组同样需要放行。建议：

- 面板只允许管理 IP 访问；
- 节点端口按需开放；
- Reality 使用 443，伪装站点选择目标地区可访问的站点（如 `www.microsoft.com`）。

## 内核与流量统计

| 内核 | 流量统计 | 配额/到期停用 |
| --- | --- | --- |
| 官方 sing-box Release | Clash API 连接级（无用户） | ❌ |
| 自编译 `with_v2ray_api` | V2Ray gRPC 精确到用户 | ✅ |

编译：

```bash
sudo -u orbit env HOME=/var/lib/orbit-panel ORBIT_HOME=/var/lib/orbit-panel \
  bash /opt/orbit-panel/scripts/build-core.sh 1.14.4
```

或交叉编译：

```bash
GOOS=linux GOARCH=amd64 bash scripts/build-core.sh 1.14.4 /tmp/sing-box-linux-amd64
```

编译完成后在面板「系统设置 → 内核」确认 `v2ray_api ✓`。

## Docker

```bash
docker compose up -d --build
docker compose logs -f
```

说明：

- 镜像构建阶段使用 `golang:1.26-alpine` 编译带统计功能的内核；
- 使用 `network_mode: host`，否则需要手动映射每个节点端口（TCP/UDP）；
- 数据保存在 named volume `orbit-data`；
- 首次访问 `http://<IP>:8080` 创建管理员。

## 升级

```bash
sudo systemctl stop orbit-panel
# 覆盖 /opt/orbit-panel 下的 bin src public scripts（保留 data）
sudo cp -a bin src public scripts package.json /opt/orbit-panel/
sudo chown -R orbit:orbit /opt/orbit-panel
sudo systemctl start orbit-panel
```

- 数据库在 `ORBIT_HOME/orbit.db`，升级不会清空；
- 升级前建议备份：`node bin/orbit.mjs backup --out /root/orbit-backup.json`；
- 内核升级可通过面板「安装 / 更新内核」，或重新执行 `build-core.sh` 后重启；
- 自定义内核升级时，面板会先 `sing-box check` 校验现有配置。

## 备份与恢复

```bash
# 备份（在源码目录）
ORBIT_HOME=/var/lib/orbit-panel node bin/orbit.mjs backup --out /root/orbit-backup.json

# 恢复
ORBIT_HOME=/var/lib/orbit-panel node bin/orbit.mjs restore --file /root/orbit-backup.json
```

备份包含：入站、客户端（含 UUID/密码/PSK）、订阅令牌、设置、流量历史、面板与 Clash 密钥、管理员密码哈希、TOTP 密钥。**请加密存储**。

面板也提供「系统设置 → 备份」导出/导入。

## 每月流量重置

在「系统设置 → 流量策略」设置重置日（1–28，0 表示关闭）。面板每小时检查一次，使用服务器本地时间，每月只执行一次；重置时恢复因超额被停用的客户端。

## 排错

| 现象 | 排查 |
| --- | --- |
| 面板打不开 | `systemctl status orbit-panel`、`journalctl -u orbit-panel -n 100`、端口占用 `ss -lntp \| grep 8080` |
| 保存入站失败 | 查看返回的 `sing-box check` 输出；常见原因：证书路径错误、Reality 私钥非法、端口冲突、ACME 域名未解析 |
| 节点无法连接 | 检查云安全组/UDP、`ss -lntup` 是否监听、客户端参数、`日志 → 内核日志` 中的握手错误 |
| 配额不生效 | 「内核」页确认 `v2ray_api ✓`；官方内核不含该接口，需自编译；确认流量策略为「自动停用」 |
| 订阅为空 | 客户端是否启用、入站是否启用且有可用客户端、订阅域名/端口是否正确 |
| 在线用户抖动 | 在线判定依赖最近 120 秒流量；空闲长连接会离线，属正常现象 |
| 修改面板端口不生效 | 需要重启面板进程；设置页会提示 |
| 重启内核导致断线 | 配置变更/配额停用都会重载 sing-box，属预期行为 |

## 安全检查清单

- [ ] 面板通过 HTTPS 暴露，或仅本机监听
- [ ] 使用强密码并开启 TOTP
- [ ] 修改默认端口，限制面板访问来源
- [ ] 定期导出加密备份
- [ ] 不在公开渠道分享订阅链接
- [ ] 订阅域名与节点域名分离（可选）
- [ ] 定期升级 sing-box 与面板
