# 架构设计

## 目标

Orbit Panel 是一个**单节点、单进程**的 sing-box 控制台：

- 管理一台服务器上的一个 sing-box 实例；
- 用 SQLite 保存入站、客户端、订阅与流量数据；
- 把面板操作翻译为 sing-box 配置，校验后热重启；
- 通过 V2Ray Stats（精确）和 Clash API（实时连接）观测流量；
- 生成客户端可直接导入的订阅。

非目标：多节点调度、Telegram Bot、动态用户 API（这些属于 3x-ui 的扩展能力）。

## 进程模型

```
orbit-panel (node)
 ├── HTTP server (panel API + SPA + /sub)
 ├── StatsService (1s tick)
 ├── LogTail (700ms poll)
 └── sing-box (child process, stdout/stderr → data/logs/core.log)
      ├── Clash API 127.0.0.1:9090
      └── V2Ray Stats 127.0.0.1:9091 (仅自定义内核)
```

- 核心子进程通过**文件描述符**直接写日志文件（`stdio: ['ignore', fd, fd]`），避免管道依赖，面板侧用 `LogTail` 增量读取。
- 面板退出时会停止内核；启动时清理残留 `core.pid`。
- 内核异常退出后按指数退避自动重启（1s → 30s，最多 12 次），并记录 `lastError`。
- 配置变更通过**串行队列**（`CoreManager.enqueue`）避免并发重启。

## 数据模型

| 表 | 用途 | 关键字段 |
| --- | --- | --- |
| `meta` | 内部键值 | `settings`（JSON）、`secrets`（面板/Clash 密钥）、`lastTrafficReset` |
| `admins` | 管理员 | `password_hash`（scrypt）、`totp_secret`（AES-GCM）、`session_version` |
| `inbounds` | 入站 | `tag`、`protocol`、`listen`、`port`、`options`/`tls`/`transport`（JSON）、`advanced`（内核级覆盖）、`external_host/port` |
| `clients` | 客户端 | `email`（统计标识）、`uuid`/`password`、`sub_token`、`quota_bytes`、`used_up/down`、`expires_at`、`auto_disabled` |
| `traffic_daily` | 日流量 | `(day, client_id)` 主键，`up/down` |
| `audit_log` | 审计 | 操作者、动作、详情、IP |
| `api_tokens` | API 令牌 | SHA-256 哈希、前缀、最近使用 |

- 金额类字段（字节）使用 INTEGER；时间使用毫秒时间戳；布尔值存 0/1。
- `sub_token` 不唯一：同一令牌下的多个客户端会合并为一个订阅。
- SQLite 使用 WAL + `busy_timeout=5000`；`foreign_keys=ON`，删除入站级联删除客户端。

## 配置生成流水线

```
DB rows
  → buildCoreConfig()
      ├── 过滤：enabled / 未过期 / 未超额
      ├── 生成 users（email 作为 name，用于统计）
      ├── TLS（none / file / ACME / Reality）
      ├── 传输（ws / grpc / httpupgrade）
      └── experimental（clash_api + 可选 v2ray_api）
  → CoreManager.apply()
      ├── sing-box check -c tmp.json -D data/core
      ├── 失败 → 抛 CORE_CONFIG_INVALID，不写入
      ├── 原子写入 config.json + last-good.json
      └── 运行中 → stop → start；停止 → 仅写文件
```

- **高级参数**：每个入站可带 `advanced` JSON，深度合并到生成对象；`type/tag/listen/listen_port/users` 始终由面板覆盖回原值，保证身份与用户列表不被误改。
- **根配置片段**：`settings.core.extraConfig` 只允许 `dns/route/ntp/endpoints/services/certificate/certificate_providers/http_clients/network_namespaces/experimental`；合并前剥离 `clash_api`/`v2ray_api`，并拒绝 `inbounds/outbounds/log`，防止面板自身接口被覆盖。
- **保存前校验**：入站/客户端变更先构建候选配置并 `check`；系统设置的候选值同样先校验，再写 SQLite，因此非法 DNS/路由片段不会污染现有配置。

- 每次入站/客户端变更前还会执行一次 **preflight**：把候选变更放入内存配置并 `check`，避免先写数据库再失败。
- 入站没有可用客户端时会被跳过（sing-box 拒绝空 users），并在 UI / 仪表盘展示跳过原因。
- 新入站校验时会注入一个临时客户端，确保 TLS/传输/协议字段真的能被内核接受。

## 核心管理状态机

```
stopped ──start──▶ running ──exit(≠0)──▶ error ──backoff──▶ running
   ▲                  │
   └──────stop────────┘
```

- `missing`：未安装内核；`starting/stopping`：过渡态。
- `sing-box check` 在每次应用前执行；安装内核时会先停止进程，替换二进制后恢复运行。
- 端口冲突在服务层校验（面板端口、Clash/V2Ray API 端口、其他启用入站的监听端口）。

## 统计

### 主通道：V2Ray Stats gRPC（精确）

自定义内核构建包含 `with_v2ray_api` 时启用：

```json
"experimental": {
  "v2ray_api": {
    "listen": "127.0.0.1:9091",
    "stats": { "enabled": true, "users": ["alice@node"], "inbounds": ["vless-443-1"], "outbounds": ["direct"] }
  }
}
```

- 内核按 `email` 启动计数器，名称：`user>>><email>>>traffic>>>uplink|downlink`。
- 面板每秒用 HTTP/2 调用 `QueryStats`（`patterns=["user>>>"]`, `reset=true`），把增量累加到内存，再每 5 秒批量写库。
- 使用 `reset=true` 让内核原子清零，避免基线漂移；面板崩溃时最多丢失一个采样周期。
- 无需 protobuf 运行时：内置最小 protobuf 编解码。

### 辅助通道：Clash API

`GET /connections` 提供：连接 ID、源/目标、网络、上传/下载累计值、入站标签。

- 用于实时连接列表、速率回退、活跃连接展示；
- 官方内核没有用户字段，因此**不能**用于按用户计费；
- 连接关闭后记录即消失，因此即使自定义内核不可用，统计也只能作为近似值。

### 在线判定

- V2Ray 统计中最近 120 秒有流量的用户视为在线；
- Clash 连接列表中的用户会刷新 `lastSeen`；
- 前端每 5 秒拉取仪表盘。

### 配额与到期

- 每 30 秒扫描启用客户端：`used >= quota` 或 `expires_at <= now` → `enabled=0, auto_disabled=1`，审计，然后重载内核。
- 每月 `resetDay` 执行一次全量流量清零，并恢复 `auto_disabled` 客户端（手动停用的不恢复）。
- 客户端被过滤后不会进入新配置；连接在重启时中断，这是 sing-box 的运行模型限制。

## 订阅

- 订阅令牌是客户端行上的随机 24 字节 base64url 字符串。
- `/sub/:token` 过滤停用客户端，聚合其所属入站生成链接；同一 `sub_token` 的客户端会合并。
- 链接地址优先级：入站 `external_host/port` → 设置 `sub.host` → 请求 Host（自动回退）。
- 生成四种格式：Base64、Clash YAML（内置轻量 YAML 序列化）、sing-box 客户端配置、JSON。
- 响应头携带 `subscription-userinfo`、`profile-title`、`profile-update-interval`。

## 鉴权与安全

- 密码：scrypt（16 MiB 内存，N=16384），存储格式 `scrypt$N$r$p$salt$hash`。
- 会话：`base64url(payload).base64url(HMAC-SHA256)`，payload 含 `aid/ver/csrf/exp`；`session_version` 变更使旧会话全部失效。
- CSRF：写操作要求 `X-CSRF-Token`；API Token 认证绕过 CSRF（Token 本身即凭证）。
- TOTP：RFC 6238，SHA-1/6 位/30 秒，允许 ±1 窗口；密钥用面板密钥派生 AES-256-GCM 加密。
- 限流：登录按 IP + 用户名（默认 8 次 / 10 分钟），另有 IP 总限；订阅按 IP 300 次/分钟。
- HTTP：CSP、`X-Frame-Options: DENY`、`nosniff`、`no-referrer`、HSTS（HTTPS 时）。
- 静态资源：`path.resolve` 后校验前缀，阻止目录穿越；JS/CSS 使用 `no-cache` + ETag。
- 备份文件包含敏感信息，文档明确提示加密保管。

## 前端

- 无打包器：`public/index.html` 加载 `assets/js/app.js`（ES Module）与本地 QR 库。
- Hash 路由：`#/dashboard`、`#/inbounds`、`#/clients`、`#/subscriptions`、`#/logs`、`#/settings/<tab>`。
- `app.js` 负责会话、Shell、顶栏动作、用户菜单、密码/TOTP 弹窗和路由生命周期。
- 视图各自管理数据轮询与清理；离开路由时调用 `destroy()` 停止定时器 / SSE。
- DOM 通过小型 `h()` 构建，所有用户数据走 `textContent`，不拼接 HTML。
- 图表为手写 SVG（面积图 + 悬浮十字线、迷你 sparkline），无图表库。
- 日志使用 SSE；失败时 EventSource 自动重连，暂停时继续缓冲。

## 扩展指南

新增协议：

1. 在 `src/core/config.mjs` 的 `PROTOCOLS` 中声明 `auth/tlsModes/transports/defaultPort`；
2. 在 `buildInbound/coreUser` 中生成 sing-box 字段；
3. 在 `src/core/links.mjs` 增加分享链接 / outbound / Clash 映射；
4. 在 `normalizeOptions` 中校验协议参数；
5. 在 `scripts/e2e-singbox.mjs` 增加真实连接用例。

新增面板能力：在 `src/service.mjs` 写业务方法，在 `src/server.mjs` 注册路由，在 `test/api.test.mjs` 增加覆盖。
