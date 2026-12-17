# API 参考

基础路径：`/api`。除公开接口外，均需要登录 Cookie 或 API Token。

## 认证

### 会话登录

```bash
curl -c jar.txt -X POST http://127.0.0.1:8080/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"YourPassword"}'
```

响应：

```json
{
  "authenticated": true,
  "admin": { "id": 1, "username": "admin", "totpEnabled": false },
  "csrf": "…"
}
```

Cookie `orbit_session` 为 HttpOnly。所有非 GET 请求需要发送 `X-CSRF-Token: <csrf>`。

启用 TOTP 后，登录请求额外携带 `"totp": "123456"`；缺失时返回 `401 TOTP_REQUIRED`。

### API Token

```
Authorization: Bearer orb_...
```

Token 在「系统设置 → 安全 → API Token」创建，只显示一次。Token 拥有管理员权限，不要求 CSRF。

### 首次初始化

```http
POST /api/auth/setup
{ "username": "admin", "password": "********", "title": "Orbit Panel" }
```

仅在无管理员时可用。

## 错误格式

```json
{ "error": { "code": "CORE_CONFIG_INVALID", "message": "sing-box 校验失败：…", "details": "…" } }
```

常见状态码：`400` 参数错误、`401` 未登录、`403` CSRF/权限、`404` 不存在、`409` 冲突（端口/邮箱/已初始化）、`413` 请求体过大、`429` 限流、`500` 内部错误。

## 公开接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/auth/session` | 会话 / 初始化状态 |
| POST | `/api/auth/login` | 登录 |
| POST | `/api/auth/setup` | 初始化管理员 |
| GET | `/sub/:token` | Base64 订阅 |
| GET | `/sub/:token/clash` | Clash YAML |
| GET | `/sub/:token/singbox` | sing-box 客户端配置 |
| GET | `/sub/:token/json` | JSON 链接列表 |

## 需要认证

### 元数据与概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/meta` | 协议能力矩阵、预设、SS 方法 |
| GET | `/api/dashboard` | 统计、核心状态、系统信息、在线/连接 |
| GET | `/api/system/info` | 系统资源 |
| GET | `/api/audit?limit=100` | 审计日志 |

### 入站

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/inbounds` | 列表（包含客户端、在线、流量） |
| POST | `/api/inbounds` | 创建 |
| GET | `/api/inbounds/:id` | 详情 |
| PATCH | `/api/inbounds/:id` | 更新 |
| DELETE | `/api/inbounds/:id` | 删除 |
| POST | `/api/inbounds/:id/toggle` | `{ "enabled": true }` |

创建示例（VLESS Reality）：

```json
{
  "protocol": "vless",
  "remark": "香港 · Reality",
  "listen": "::",
  "port": 443,
  "tls": {
    "mode": "reality",
    "serverName": "www.microsoft.com",
    "reality": {
      "handshakeServer": "www.microsoft.com",
      "handshakePort": 443,
      "privateKey": "…",
      "publicKey": "…",
      "shortIds": ["abcd1234"]
    }
  },
  "transport": { "type": "tcp" },
  "options": { "flow": "xtls-rprx-vision" },
  "advanced": {
    "tcp_fast_open": true,
    "udp_timeout": "5m",
    "tls": { "min_version": "1.3", "reality": { "max_time_difference": "1m" } }
  }
}
```

`advanced` 会深度合并到生成的 sing-box 入站对象，用于暴露面板表单未覆盖的内核参数；`type` / `tag` / `listen` / `listen_port` / `users` 不允许覆盖。保存时先经 `sing-box check` 校验。

TLS 模式：

- `none`
- `tls`：`certificatePath`/`keyPath`，或 `certificate`/`key`（PEM）
- `acme`：`serverName` 为签发域名
- `reality`：仅 VLESS

### 批量创建客户端

`POST /api/clients/bulk`

```json
{
  "inboundIds": [1, 2, 3],
  "name": "张三",
  "quotaBytes": 0,
  "expiresInDays": 30,
  "email": "zhangsan@example.com"
}
```

同一用户名会在每个入站创建一条客户端记录，并共享一个 `sub_token`；客户端页会按 `sub_token` 聚合成**一个客户端 + 多个节点**。返回 `{ "clients": [...], "core": {...} }`。最多 20 个入站，失败时自动回滚已创建的记录。

创建入站时传 `"autoClient": true` 会自动生成一个名为 `default` 的客户端；面板新建表单默认勾选此选项。

### 客户端分组（多节点客户端）

一个客户端由同一 `sub_token` 下的多条节点记录组成；订阅地址自动合并全部节点。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/client-groups` | 聚合后的客户端列表（含订阅地址与节点） |
| GET | `/api/client-groups/:token` | 单个客户端详情 |
| PATCH | `/api/client-groups/:token` | 批量更新名称/额度/到期/启用/IP 限制/备注 |
| DELETE | `/api/client-groups/:token` | 删除客户端及全部节点 |
| POST | `/api/client-groups/:token/nodes` | 增加节点：`{ "inboundIds": [2,3], "name": "...", ... }` |
| DELETE | `/api/client-groups/:token/nodes/:clientId` | 移除一个节点（至少保留一个） |
| POST | `/api/client-groups/:token/rotate` | 重置整个客户端的订阅令牌 |
| POST | `/api/client-groups/merge` | 合并多个客户端：`{ "tokens": ["...","..."] }` |

返回的 `urls` 包含 `base64` / `clash` / `singbox` / `json` 四种订阅地址；这就是客户端的“连接链接”。

### 自定义订阅分组

```http
GET    /api/subscription-groups
POST   /api/subscription-groups
PATCH  /api/subscription-groups/:id
DELETE /api/subscription-groups/:id
POST   /api/subscription-groups/:id/rotate
```

创建 / 更新请求：

```json
{
  "name": "家庭共享",
  "clientIds": [1, 3, 5]
}
```

每个分组拥有独立 `token`，公共订阅地址为 `/sub/<token>`，支持 `/clash`、`/singbox`、`/json` 后缀。分组与客户端是多对多关系，增删成员不会修改客户端个人订阅。

### 客户端

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/clients?search=` | 全部客户端 |
| POST | `/api/inbounds/:id/clients` | 创建客户端 |
| GET | `/api/clients/:id` | 详情 |
| PATCH | `/api/clients/:id` | 更新 |
| DELETE | `/api/clients/:id` | 删除 |
| POST | `/api/clients/:id/toggle` | `{ "enabled": true }` |
| POST | `/api/clients/:id/reset` | 清零流量、恢复自动停用 |
| POST | `/api/clients/:id/rotate-credential` | 重新生成 UUID/密码/PSK |
| POST | `/api/clients/:id/rotate-subscription` | 轮换订阅令牌 |
| GET | `/api/clients/:id/subscription` | 链接、二维码数据、订阅地址 |

创建示例：

```json
{
  "name": "Alice",
  "email": "alice@node",
  "quotaBytes": 107374182400,
  "expiresInDays": 30,
  "limitIp": 3,
  "enabled": true,
  "subToken": "可选：绑定已有订阅"
}
```

`expiresAt` 也可直接传毫秒时间戳或日期字符串；`null` 表示永久。

更新时还可以直接修改凭证与订阅令牌：

```json
{
  "uuid": "22222222-2222-4222-8222-222222222222",
  "password": "new-password-or-psk",
  "subToken": "existing_or_new_token_123456"
}
```

- `uuid` 仅 VLESS / VMess / TUIC；
- `password` 仅 Trojan / Shadowsocks / Hysteria2 / TUIC / AnyTLS；
- Shadowsocks 的 password 是匹配密钥长度的 Base64 用户 PSK；
- `subToken` 填写新值会拆分出新的订阅分组。

### 订阅分组

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/subscriptions` | 按令牌聚合的订阅分组 |

### 内核

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/core/status` | 状态、版本、features、安装进度 |
| POST | `/api/core/start` | 启动 |
| POST | `/api/core/stop` | 停止 |
| POST | `/api/core/restart` | 重启 |
| GET | `/api/core/config` | 预览完整配置（脱敏） |
| POST | `/api/core/check` | 校验当前配置 |
| GET | `/api/core/latest` | 检查最新版本 |
| POST | `/api/core/install` | 后台下载安装 `{ "version": "1.14.4" }` |
| GET | `/api/core/install/status` | 安装进度 |

### 日志

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/logs?source=core\|panel&lines=300` | 最近日志 |
| GET | `/api/logs/stream?source=core` | SSE：`init` / `line` / `reset` |
| DELETE | `/api/logs?source=core` | 清空（内核日志会截断文件） |

SSE 帧：

```
event: init
data: {"lines":[{"text":"…","level":"info"}]}

event: line
data: {"text":"…","level":"warn","at":1760000000000}
```

### 设置、备份、工具

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/settings` | 面板设置 + 初始化/内核状态 |
| PATCH | `/api/settings` | 部分更新（深合并） |
| GET | `/api/backup` | 下载 JSON 备份 |
| POST | `/api/restore` | 导入备份（覆盖） |
| GET | `/api/tokens` | Token 列表（不含明文） |
| POST | `/api/tokens` | 创建 `{ "name": "…" }` |
| DELETE | `/api/tokens/:id` | 删除 |
| GET | `/api/tools/reality-keypair` | 生成 Reality 密钥对 |
| POST | `/api/tools/tls-keypair` | 生成自签证书 `{ "host": "…" }` |
| GET | `/api/tools/ss-key?method=…` | 生成 SS2022 服务端密钥 |

### 管理员安全

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/logout` | 注销 |
| POST | `/api/auth/password` | 修改密码（会使其他会话失效） |
| POST | `/api/auth/totp/setup` | 生成 TOTP 密钥与 otpauth URL |
| POST | `/api/auth/totp/enable` | `{ "code": "123456" }` |
| POST | `/api/auth/totp/disable` | `{ "password": "…", "code": "…" }` |

## 设置结构

```json
{
  "panel": { "title": "Orbit Panel", "listen": "0.0.0.0", "port": 8080, "publicUrl": "", "sessionDays": 7 },
  "core": { "binaryPath": "", "logLevel": "info", "clashPort": 9090, "v2rayPort": 9091, "clashMode": "rule", "extraConfig": {}, "autoStart": true, "autoRestart": true },
  "sub": { "host": "node.example.com", "pathPrefix": "sub", "intervalHours": 12, "enableClash": true, "enableSingbox": true, "enableJson": true },
  "dns": { "enabled": false, "servers": ["1.1.1.1"], "hijack": true, "strategy": "prefer_ipv4" },
  "traffic": { "resetDay": 1, "quotaAction": "disable", "expireAction": "disable" },
  "security": { "loginRateLimit": 8 },
  "ui": { "accent": "aurora" }
}
```

`PATCH` 支持部分对象，例如：

```json
{ "sub": { "host": "node.example.com" } }
```

`sub.pathPrefix` 为预留字段（当前订阅路径固定为 `/sub/<token>`）；修改 `panel.port/listen` 返回 `requiresRestart: true`，需要重启面板进程；修改内核端口会立即重载内核。

`core.extraConfig` 会合并到 sing-box 根配置，可包含 `dns` / `route` / `ntp` / `endpoints` / `services` / `certificate` / `certificate_providers` / `http_clients` / `network_namespaces` / `experimental`（会剥离 `clash_api` 与 `v2ray_api`）。`inbounds`、`outbounds`、`log`、`route.final` 不允许覆盖。传入 `null` 或 `{}` 可清空。保存前会用 `sing-box check` 校验，失败返回 `400 CORE_CONFIG_INVALID` 且不写入。

`GET /api/meta` 与 `GET /api/system/info` 会返回 `networkIps`，例如：

```json
[{ "address": "203.0.113.10", "interface": "eth0" }, { "address": "203.0.113.11", "interface": "eth0:1" }]
```

`settings.sub.host` 可设为其中任意 IP 或域名，节点分享链接会使用该地址；入站的 `externalHost` 优先于全局设置。

`routing` 用于图形化出站与路由：

```json
{
  "routing": {
    "final": "direct",
    "outbounds": [
      { "type": "socks", "tag": "upstream", "server": "127.0.0.1", "server_port": 1080, "version": "5" },
      { "type": "direct", "tag": "direct-10", "inet4_bind_address": "203.0.113.10" }
    ],
    "rules": [
      { "domain_suffix": [".example.com"], "action": "route", "outbound": "upstream" },
      { "ip_cidr": ["203.0.113.0/24"], "action": "reject" }
    ]
  }
}
```

`final` 必须是 `direct`、`block` 或某个自定义出站标签；`rules` 顺序即匹配优先级。修改 `routing` 会触发内核重载，并先执行 `sing-box check`。

`dns` 控制自定义 DNS：

```json
{
  "dns": {
    "enabled": true,
    "servers": ["1.1.1.1", "https://dns.google/dns-query"],
    "hijack": true,
    "strategy": "prefer_ipv4"
  }
}
```

- `enabled`：开启后生成 `dns.servers`、`dns.final` 与 `route.default_domain_resolver`，代理出站域名不再使用系统 DNS。
- `servers`：最多 5 个，支持裸 IP、`udp://`、`tcp://`、`tls://`、`quic://`、`https://`、`h3://`、`local`。
- `hijack`：开启时在 `route.rules` 最前面插入 `{ "protocol": "dns", "action": "hijack-dns" }`，接管经代理进入的 DNS 查询。
- DoH/DoT 若是域名，会自动配置 bootstrap 解析器；建议优先使用 IP 形式的 DoH。
- 修改会触发内核重载并通过 `sing-box check` 校验。

备份文件包含：设置、面板/Clash 密钥、管理员（含密码哈希与加密 TOTP 密钥）、入站（含 `advanced`）、客户端、日流量、订阅分组、API Token 哈希、`lastTrafficReset`。
