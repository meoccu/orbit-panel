# ◍ Orbit Panel

Orbit Panel 是一款自托管的 [sing-box](https://github.com/SagerNet/sing-box) 多节点管理面板，参考了 [3x-ui](https://github.com/MHSanaei/3x-ui) 的产品设计。你可以集中管理入站、客户端、订阅和流量配额。

## 界面预览

点击截图可查看原图。节点、流量、资源占用、日志及运行状态均为演示数据，订阅链接和二维码仅用于展示。

| 浅色概览 | 深色概览 |
| :---: | :---: |
| [![浅色概览](docs/images/dashboard.png?v=0ea852051c)](docs/images/dashboard.png) | [![深色概览](docs/images/dashboard-dark.png?v=2576a775d5)](docs/images/dashboard-dark.png) |

| 节点集群 | 入站节点 |
| :---: | :---: |
| [![节点集群](docs/images/nodes.png?v=457e422a2c)](docs/images/nodes.png) | [![入站节点](docs/images/inbounds.png?v=d825d03151)](docs/images/inbounds.png) |

| 客户端与配额 | 分享与订阅 |
| :---: | :---: |
| [![客户端与配额](docs/images/clients.png?v=64ce0052ed)](docs/images/clients.png) | [![分享与订阅](docs/images/share.png?v=6de7240027)](docs/images/share.png) |

| 多节点客户端 | 客户端高级参数 |
| :---: | :---: |
| [![多节点客户端](docs/images/bulk-clients.png?v=766cbc73af)](docs/images/bulk-clients.png) | [![客户端高级参数](docs/images/advanced-client.png?v=efa972602f)](docs/images/advanced-client.png) |

| 共享订阅分组 | IPv4 与 IPv6 地址 |
| :---: | :---: |
| [![共享订阅分组](docs/images/subscription-groups.png?v=26ae375514)](docs/images/subscription-groups.png) | [![IPv4 与 IPv6 地址](docs/images/ip-select.png?v=0b301c41d7)](docs/images/ip-select.png) |

| 出站与路由 | 按入站分流 |
| :---: | :---: |
| [![出站与路由](docs/images/routing.png?v=d460dab054)](docs/images/routing.png) | [![按入站分流](docs/images/route-inbound.png?v=a91b28c273)](docs/images/route-inbound.png) |

| 直连出站地址 | DNS 设置 |
| :---: | :---: |
| [![直连出站地址](docs/images/direct-outbound.png?v=d310bb404c)](docs/images/direct-outbound.png) | [![DNS 设置](docs/images/dns-settings.png?v=bb1ee6015f)](docs/images/dns-settings.png) |

| 入站高级参数 | 系统高级配置 |
| :---: | :---: |
| [![入站高级参数](docs/images/advanced-inbound.png?v=87736d8384)](docs/images/advanced-inbound.png) | [![系统高级配置](docs/images/advanced-settings.png?v=3df6a4f6f7)](docs/images/advanced-settings.png) |

| 内核管理 | 运行日志 |
| :---: | :---: |
| [![内核管理](docs/images/core.png?v=a1c3de8b14)](docs/images/core.png) | [![运行日志](docs/images/logs.png?v=415074e7e4)](docs/images/logs.png) |

### 手机端

<p align="center"><a href="docs/images/mobile.png"><img src="docs/images/mobile.png?v=9a43177d84" width="340" alt="手机端概览与底部导航"></a></p>

Orbit Panel 由 **零 npm 依赖的 Node.js 后端**、**原生 ES Modules 前端（无构建步骤）** 与 **sing-box 进程管理** 组成。一个进程即可完成入站配置、客户端凭证、流量统计、配额/到期控制、订阅分发、实时日志与备份恢复。

> 参阅 [项目交接](docs/REMAKE_HANDOFF.md)、[部署说明](docs/DEPLOY.md) 和 [多节点 Agent 设计](docs/MULTI_NODE_AGENT.md)。

---

## 功能概览

| 模块 | 能力 |
| --- | --- |
| 入站管理 | VLESS（Reality / TLS / ACME / WS / gRPC / HTTPUpgrade）、VMess、Trojan、Shadowsocks 2022、Hysteria2、TUIC v5、AnyTLS |
| 客户端 | 一个客户端可绑定多个节点，统一名称/配额/到期/启用状态；UUID/密码/PSK 自动生成，支持流量配额、到期、启用/停用、重置流量/密钥/订阅、IP 限制记录 |
| 订阅 | 每个客户端随机订阅令牌；Base64 / Clash YAML / sing-box JSON / JSON 四种格式；`subscription-userinfo` 流量与到期头；连接地址即合并订阅链接 |
| 细粒度参数 | 入站监听/TLS/传输/协议高级字段、客户端 UUID/密码/订阅令牌、DNS/路由/服务根配置、内核级 JSON 覆盖，全部经 `sing-box check` 校验 |
| 多节点客户端 | 一次选择多个入站创建同一客户端；也可在客户端编辑中随时增删节点、合并已有客户端 |
| 自定义订阅分组 | 任意组合客户端创建命名分组，支持随时增删成员、重置令牌、删除分组；作为高级共享订阅入口 |
| 自动证书 | 自动发现 Let's Encrypt 证书并同步到面板目录，创建 Hysteria2/TUIC/AnyTLS/TLS 入站时自动填充证书路径与域名 |
| 节点测试 | 服务器侧测试 DNS、TCP/UDP 监听、公网回环与 Reality 伪装域名 TLS 握手延迟 |
| 多 IP 选择 | 自动检测服务器所有 IPv4，可在订阅设置中选择客户端连接 IP（也可手填域名），并支持入站级外部地址覆盖 |
| 自定义 DNS | 开关式启用自定义 DNS 上游（UDP/TCP/DoT/DoQ/DoH/DoH3/local），代理出站域名解析不再走 VPS 系统 DNS；可接管经代理进入的 53 端口查询 |
| 出站与路由 | 图形化添加 SOCKS / HTTP / Shadowsocks / VMess / VLESS / Trojan / Hysteria2 / TUIC / AnyTLS / WireGuard 出站；direct 出站可挂载源 IP；按域名、IP、端口、协议、入站配置路由规则，支持拒绝与自定义出站 |
| 统计 | 每用户上行/下行、实时速率、在线用户、活跃连接、30 天趋势；**精确统计需要带 `with_v2ray_api` 的内核** |
| 核心管理 | 配置生成 → `sing-box check` 校验 → 原子写入 → 热重启；崩溃自动重启与退避；PID/日志管理 |
| 可观测性 | 内核日志与面板日志实时 SSE、级别过滤、搜索、导出；系统 CPU/内存/磁盘/运行时间 |
| 安全 | scrypt 密码哈希、HMAC 会话、CSRF、登录限流、TOTP 两步验证、API Token、CSP/安全响应头 |
| 运维 | SQLite 数据、JSON 备份/恢复、每月流量重置、systemd/Docker 部署、CLI 工具 |

[查看截图 · 入站节点](docs/images/inbounds.png)

### 细粒度参数

除常用协议表单外，每个入站都提供「高级参数（内核级）」：

- **监听/性能**：TCP Fast Open、MPTCP、UDP Fragment、reuse_addr、UDP/TCP 超时；
- **TLS**：TLS 版本区间、Cipher Suites、Curve 偏好、握手超时、Reality 时间差、ACME 邮箱/密钥类型/替代端口；
- **传输**：WS 0-RTT early data、gRPC idle/ping/permit-without-stream；
- **协议**：Mux 与填充、SS TCP/UDP、Hysteria2 BBR/窗口/MTU、TUIC 0-RTT/心跳/窗口、AnyTLS padding；
- **JSON 覆盖**：任意 sing-box 字段深度合并（type/tag/listen/port/users 受保护）；
- **客户端**：自定义 UUID/密码/PSK、订阅令牌、Flow、配额、到期、IP 限制；
- **系统**：Clash 模式、DNS/路由/NTP/endpoints/services 根配置片段，保存前用 `sing-box check` 校验。

[查看截图 · 高级参数](docs/images/advanced-inbound.png)

完整字段清单与 JSON 覆盖规则见 [`docs/ADVANCED.md`](docs/ADVANCED.md)。

### 多节点客户端与订阅

- 「客户端与订阅 → 新建客户端」先选一个或多个节点，再填写名称/配额/到期；所有节点共用同一订阅令牌，客户端列表显示为**一个客户端 + N 个节点**。
- 新建入站时默认会**自动生成一个 `default` 客户端**（可在表单取消勾选）；没有客户端的节点不会进入任何订阅，入站卡片会显示「还没有客户端」提示和快捷添加按钮。
- 客户端行「订阅」直接给出合并订阅地址（Base64 / Clash / sing-box / JSON），并带二维码；连接地址本身就是订阅链接，导入客户端后自动拉取全部节点。
- 「编辑」可随时增删节点、修改名称/配额/到期/启用/IP 限制/备注；勾选多个客户端可一键合并。
- 订阅页的「共享分组」仍保留，用于创建跨客户端的任意组合订阅（高级用法）。

[查看截图 · 新建客户端时选择多个入站节点](docs/images/bulk-clients.png)

### 出站路由与节点测试

- 「系统设置 → 出站与路由」支持添加常见代理出站、配置默认出站，以及按域名/IP/端口/协议/入站匹配的路由规则（路由到出站或 reject）。
- 入站卡片「测试」可探测 DNS、公网/本地 TCP、UDP 监听和 Reality 伪装域名 TLS 握手延迟，用于判断节点可用性与伪装站延迟。

[查看截图 · 出站与路由](docs/images/routing.png)

### 自定义订阅分组与多 IP

- 「客户端与订阅 → 共享分组」可任意勾选客户端，组成一个可增删成员的订阅地址；支持编辑、重置令牌、删除，且不影响客户端个人订阅。
- 在「系统设置 → 订阅 → 直连多端点地址」中选择服务器 IP，或填写 IPv4 / IPv6 地址列表。入站外部地址和节点公网地址优先于全局设置。

[查看截图 · 自定义订阅分组](docs/images/subscription-groups.png)

[查看截图 · 直连多端点地址与 IP 选择](docs/images/ip-select.png)

### 自动证书

- 面板会自动发现 `/etc/letsencrypt/live/*` 证书，并由 `orbit-sync-certs` 同步到 `/var/lib/orbit-panel/certs/managed`（权限属于面板用户）；续期 hook 会自动刷新。
- 新建 Hysteria2 / TUIC / AnyTLS / 其他 TLS 入站时，会默认选中已有证书并自动填充证书路径、私钥路径和域名。
- 也可以切换到 ACME 自动签发，或手动填写证书路径。

### 自定义 DNS

`系统设置 → DNS` 提供总开关、DNS 上游列表和「接管客户端 DNS」开关：

- 启用后，代理目标域名使用配置的 DNS 解析，不再使用 VPS 的 `/etc/resolv.conf`
- 支持 `1.1.1.1`、`tls://1.1.1.1`、`https://dns.google/dns-query`、`quic://...`、`local`
- 开启接管后，经代理进入的 DNS 查询会被 `hijack-dns` 到自定义上游
- 客户端仍绕过代理直接向本地 DNS 发查询时，设备 DNS 不会被服务器强制改变；需要在客户端把 DNS 交给代理

[查看截图 · DNS 设置](docs/images/dns-settings.png)

---

## 协议支持

| 协议 | 传输 | TLS 模式 | 状态 |
| --- | --- | --- | --- |
| VLESS | TCP / WS / gRPC / HTTPUpgrade | none / TLS / ACME / **Reality** | ✅ e2e 验证（含 Reality + Vision） |
| VMess | TCP / WS / gRPC / HTTPUpgrade | none / TLS / ACME | ✅ e2e 验证 |
| Trojan | TCP / WS / gRPC | TLS / ACME | ✅ e2e 验证 |
| Shadowsocks 2022 | TCP + UDP | — | ✅ e2e 验证（多用户） |
| Hysteria2 | QUIC | TLS / ACME | ✅ e2e 验证（UDP/QUIC） |
| TUIC v5 | QUIC | TLS / ACME | ✅ e2e 验证（UDP/QUIC） |
| AnyTLS | TCP | TLS / ACME | ✅ e2e 验证 |

> 端到端测试会真实启动 sing-box 服务端与客户端，通过每种协议访问本地 HTTP 源站，并校验每用户流量落库，见 [`scripts/e2e-singbox.mjs`](scripts/e2e-singbox.mjs)。

---

## 快速开始

### 环境要求

- **Node.js ≥ 22.16**（推荐 24 LTS；`node:sqlite` 在该版本起无需实验标志）
- 一个 sing-box 内核（安装在 `data/bin/sing-box` 或自定义路径）
- Linux / macOS / Windows 均可运行

### 1. 启动面板

```bash
cd orbit-panel
node bin/orbit.mjs core install   # 下载官方 sing-box 到 data/bin
node bin/orbit.mjs start
```

打开 `http://127.0.0.1:8080`，首次访问会引导创建管理员账号。

### 2. 关于流量统计（重要）

sing-box 官方 Releases **没有编译 `with_v2ray_api`**。没有该统计接口时，面板只能读取 Clash API 的连接列表（其中不包含用户字段），**无法按用户统计流量，也无法执行配额与到期自动停用**。

要获得完整的每用户统计，请编译带统计接口的内核：

```bash
# 需要 Go 1.24+
bash scripts/build-core.sh          # 产物: data/bin/sing-box
# 或指定版本 / 路径
bash scripts/build-core.sh 1.14.4 ./data/bin/sing-box
```

Windows 可使用：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-core.ps1
```

编译参数：`with_v2ray_api,with_quic,with_clash_api,with_acme,with_utls`。面板启动时会读取内核 `version` 输出中的 Tags 自动判断能力，并在「系统设置 → 内核」中展示。

> 在线用户表的来源 IP / 连接数依赖 Clash 连接元数据中的 `user` 字段。`scripts/build-core.sh` 会自动应用 `scripts/patches/clash-user-metadata.patch` 补丁；如果改用官方预编译内核，这一列会退化为 `—`，但不影响流量统计与节点功能。

### 3. 创建第一个节点

1. 进入「入站节点 → 新增入站」，推荐预设 **VLESS · Reality**；
2. 保存后进入「客户端与订阅 → 新建客户端」，勾选一个或多个节点；
3. 创建完成后会自动弹出合并订阅地址，复制或扫码导入客户端；
4. 在「系统设置 → 订阅」中设置节点域名（也可在设置中配置），否则订阅链接使用当前面板域名。

[查看截图 · 客户端](docs/images/clients.png) · [查看截图 · 分享与订阅](docs/images/share.png)

---

## 架构

```mermaid
flowchart LR
  B[Browser SPA] -->|HTTP + CSRF| S[Node.js HTTP Server]
  S --> A[Auth / Rate limit / TOTP]
  S --> API[API routes]
  API --> SVC[OrbitService]
  SVC --> DB[(SQLite / node:sqlite)]
  SVC --> CFG[Config builder]
  CFG --> M[CoreManager]
  M -->|check + atomic write| C[(config.json)]
  M -->|spawn / restart| SB[sing-box]
  SB -->|Clash API 9090| ST[StatsService]
  SB -->|V2Ray Stats gRPC 9091| ST
  ST -->|per-user deltas| DB
  S -->|/sub/:token| SUB[Subscription builder]
  SUB --> L[share links / Clash / sing-box JSON]
```

- **无外部运行时依赖**：后端只使用 Node 内置模块（`http`、`node:sqlite`、`crypto`、`http2`、`zlib`）。无需 `npm install`。
- **前端零构建**：`public/` 下的 HTML/CSS/ES Modules 直接由面板托管，改完刷新即可。
- **配置即代码**：数据模型 → `sing-box` JSON；每次变更都先 `sing-box check`，失败则保留旧配置并回滚。
- **统计双通道**：V2Ray Stats gRPC（精确、按用户）为主，Clash API（连接、速率）为辅。
- **单节点架构**：一个面板管理一台服务器上的一个 sing-box 实例，专注稳定与可观测性。

更完整的设计说明见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，详细参数见 [`docs/ADVANCED.md`](docs/ADVANCED.md)。

---

## 订阅格式

| 地址 | 内容 |
| --- | --- |
| `/sub/<token>` | Base64 节点链接列表（v2rayN / v2rayNG / Shadowrocket） |
| `/sub/<token>/clash` | Clash / Mihomo YAML（proxies + proxy-groups + MATCH） |
| `/sub/<token>/singbox` | 可直接运行的 sing-box 客户端 JSON（mixed inbound + outbounds） |
| `/sub/<token>/json` | 链接与节点名 JSON，便于第三方集成 |

响应头包含：

```http
subscription-userinfo: upload=123; download=456; total=789; expire=1760000000
profile-title: base64:...
profile-update-interval: 12
```

同一客户端可绑定已有订阅令牌，把多个入站的节点合并为一个订阅。

---

## CLI

```bash
node bin/orbit.mjs start                  # 启动面板（默认）
node bin/orbit.mjs setup --username admin # 初始化管理员
node bin/orbit.mjs reset-password --username admin
node bin/orbit.mjs status                 # 状态摘要
node bin/orbit.mjs doctor                 # 环境自检
node bin/orbit.mjs config --port 8080     # 查看/修改面板基础设置
node bin/orbit.mjs core install [--version 1.14.4]
node bin/orbit.mjs core update
node bin/orbit.mjs core version
node bin/orbit.mjs backup [--out file.json]
node bin/orbit.mjs restore --file file.json
```

环境变量：

| 变量 | 说明 |
| --- | --- |
| `ORBIT_HOME` | 数据目录（默认 `./data`） |
| `ORBIT_HOST` / `ORBIT_PORT` | 覆盖面板监听地址/端口 |
| `ORBIT_CORE_BIN` | sing-box 可执行文件路径 |
| `ORBIT_TRUST_PROXY` | 设为 `1` 时信任 `X-Forwarded-For/Proto` |
| `ORBIT_LOG_LEVEL` | `debug/info/warn/error` |

---

## 部署

### 一键安装（systemd）

```bash
sudo bash scripts/install.sh --build-core --admin-password 'YourStrongPass'
```

脚本会创建 `orbit` 用户、安装到 `/opt/orbit-panel`、数据放 `/var/lib/orbit-panel`、写入 `/etc/orbit-panel.env`、安装并启动 `orbit-panel.service`。

### Docker

```bash
docker compose up -d --build
```

镜像会在构建阶段编译带 `with_v2ray_api` 的内核，并使用 host 网络以便节点端口直通。

### Nginx 反向代理

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off;          # SSE 日志
    proxy_read_timeout 3600s;
}
```

完整部署、防火墙、证书、升级与排错见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

---

## 安全模型

- 密码使用 scrypt（N=16384, r=8, p=1）哈希，恒定时间比较；
- 会话为 HMAC-SHA256 签名 Cookie（HttpOnly / SameSite=Lax / 可选 Secure），支持会话版本失效；
- 所有写操作要求 `X-CSRF-Token`（Session）或 Bearer API Token；
- 登录按 IP + 用户名限流，失败审计；
- TOTP 密钥使用面板密钥派生的 AES-256-GCM 加密存储；
- CSP（`script-src 'self'`）、`X-Frame-Options: DENY`、`nosniff`、无 Referrer；
- 静态文件路径解析限制在 `public/` 内；
- 备份文件包含 Reality 私钥、客户端凭证、密码哈希与 TOTP 密钥，请加密保管。

> 面板默认监听 `0.0.0.0:8080`。生产环境建议只监听 `127.0.0.1` 并通过 Nginx + HTTPS 暴露，同时开启两步验证。

---

## 已知边界

- **配额/到期停用会重启 sing-box**：sing-box 没有运行期删除用户的 API，移除超额用户需要重载配置，在线连接会短暂中断。
- **IP 限制仅记录**：面板不做内核级并发 IP 限制（需要 nftables/eBPF 才能可靠实现）。
- **ACME 需要公网域名与 80/443 端口**：证书由 sing-box 的 `certificate_providers` 自动申请；面板负责生成配置。
- **在线判定**：以最近 120 秒内有流量或出现在 Clash 连接列表中为准，空闲长连接可能显示离线。
- **单节点**：不包含 3x-ui 的多节点/Telegram Bot 能力，聚焦单机节点管理。
- 订阅令牌是访问凭证，请勿公开管理地址；泄漏后可在客户端行重置订阅。

---

## 测试

```bash
npm test            # 41 个单元 / API 测试
npm run test:e2e    # 真实 sing-box 端到端（8 种协议 + 流量统计）
ORBIT_URL=http://127.0.0.1:8080 ORBIT_USER=admin ORBIT_PASS=... npm run smoke   # 对运行中的面板做冒烟检查
```

`test:e2e` 需要可用的内核二进制，可通过 `ORBIT_CORE_BIN` 指定。

---

## 项目结构

```
orbit-panel/
├── bin/orbit.mjs              # CLI 入口
├── src/
│   ├── app.mjs                # 服务装配
│   ├── server.mjs             # HTTP / API / 静态资源 / SSE
│   ├── service.mjs            # 业务逻辑（入站、客户端、订阅、设置）
│   ├── store.mjs              # SQLite 数据层
│   ├── auth.mjs               # 密码 / 会话 / TOTP / 限流
│   ├── core/
│   │   ├── config.mjs         # 数据模型 → sing-box 配置
│   │   ├── manager.mjs        # 进程守护 / 校验 / 安装内核
│   │   ├── stats.mjs          # V2Ray gRPC + Clash API 统计
│   │   ├── links.mjs          # 分享链接 / Clash / sing-box outbound
│   │   ├── subscription.mjs   # 订阅聚合
│   │   └── logtail.mjs        # 日志跟随
│   └── util.mjs, settings.mjs, validate.mjs …
├── public/                    # WebUI（无构建）
├── scripts/                   # 安装 / 编译内核 / e2e / smoke
├── test/                      # node:test
├── docs/                      # 架构 / API / 部署 / 协议说明
├── Dockerfile
└── docker-compose.yml
```

---

## 参考项目

- [MHSanaei/3x-ui](https://github.com/MHSanaei/3x-ui) —— 面板的信息架构、客户端/流量/订阅模型参考
- [SagerNet/sing-box](https://github.com/SagerNet/sing-box) —— 代理内核、协议与 API 能力

本项目为独立实现，未复制上述项目的源代码。

## License

Orbit Panel Non-Commercial License
