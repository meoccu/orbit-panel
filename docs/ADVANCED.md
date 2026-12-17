# 详细参数手册

Orbit Panel 把「常用配置」做成表单，把「内核级参数」做成可检索的结构化字段 + JSON 覆盖。所有写入都会先经过 `sing-box check`，非法配置不会落库。

![入站高级参数](images/advanced-inbound.png?v=87736d8384)

## 一、入站参数

入口：`入站节点 → 新增/编辑 → 高级参数（内核级）`。

### 1. 通用监听/性能

| 字段 | 路径 | 类型 | 说明 |
| --- | --- | --- | --- |
| TCP Fast Open | `tcp_fast_open` | bool | 减少握手往返；需内核支持 |
| TCP Multi Path | `tcp_multi_path` | bool | MPTCP；需内核支持 |
| UDP Fragment | `udp_fragment` | bool | UDP 分片，通常开启 |
| 地址复用 | `reuse_addr` | bool | 同端口多 socket 复用 |
| UDP 超时 | `udp_timeout` | duration | 如 `30s` / `5m` |
| TCP Keepalive | `tcp_keep_alive` | duration | 如 `5m` |
| Keepalive 间隔 | `tcp_keep_alive_interval` | duration | 如 `75s` |

### 2. TLS 细节

| 字段 | 路径 | 说明 |
| --- | --- | --- |
| 最低/最高 TLS 版本 | `tls.min_version` / `tls.max_version` | 1.0 / 1.1 / 1.2 / 1.3 |
| Cipher Suites | `tls.cipher_suites` | 数组，逗号分隔输入 |
| Curve 偏好 | `tls.curve_preferences` | 如 `X25519,P256` |
| TLS 握手超时 | `tls.handshake_timeout` | duration |
| Reality 时间差容忍 | `tls.reality.max_time_difference` | 客户端时钟偏差大时放宽，如 `1m` |

TLS 基础表单另含：

- 证书文件路径 / PEM 粘贴 / 一键生成自签证书；
- ALPN；
- ACME：域名、邮箱、证书密钥类型（p256/p384/rsa2048/rsa4096/ed25519）、HTTP-01/TLS-ALPN 替代端口；
- Reality：SNI、伪装站点、伪装端口、Short ID（多个用逗号）、密钥对重新生成。

### 3. 传输细节

| 传输 | 字段 | 说明 |
| --- | --- | --- |
| WebSocket | `transport.max_early_data` | 0-RTT 数据上限，0 关闭 |
| WebSocket | `transport.early_data_header_name` | 早期数据头 |
| gRPC | `transport.idle_timeout` / `ping_timeout` | 空闲与心跳超时 |
| gRPC | `transport.permit_without_stream` | 允许无流连接 |

### 4. 协议细节

| 协议 | 字段 |
| --- | --- |
| VLESS / VMess / Trojan | `multiplex.enabled`、`multiplex.padding` |
| Shadowsocks | `network`（TCP+UDP / 仅 TCP / 仅 UDP） |
| Hysteria2 | `ignore_client_bandwidth`、`bbr_profile`、`idle_timeout`、`keep_alive_period`、`stream_receive_window`、`connection_receive_window`、`max_concurrent_streams`、`initial_packet_size`、`disable_path_mtu_discovery` |
| TUIC | `zero_rtt_handshake`、`auth_timeout`、`heartbeat`、`idle_timeout`、`keep_alive_period`、接收窗口、并发流、初始包大小、禁用路径 MTU 发现 |
| AnyTLS | `padding_scheme`（每行一条） |

### 5. JSON 高级覆盖

「JSON 高级覆盖」会深度合并到生成后的 sing-box 入站对象：

```json
{
  "multiplex": { "enabled": true, "padding": true },
  "tls": { "min_version": "1.3", "reality": { "max_time_difference": "1m" } },
  "transport": { "max_early_data": 2048 }
}
```

规则：

- **不能覆盖** `type` / `tag` / `listen` / `listen_port` / `users`（面板管理身份、端口与用户）；
- 对象深度合并，数组和标量整体替换；
- 最大 200KB，禁止 `__proto__` / `constructor` / `prototype`；
- 提交时先做 `sing-box check`，失败会在抽屉顶部显示内核原始错误。

## 二、客户端参数

![客户端高级参数](images/advanced-client.png?v=efa972602f)

| 字段 | 说明 |
| --- | --- |
| 名称 / 邮箱标识 | 邮箱同时是 sing-box user 名与流量统计键 |
| 流量额度 | GB；0 表示不限；超额自动停用 |
| 有效期 | 永久 / 7 / 30 / 90 / 180 / 365 天 / 自定义日期（当天 23:59 失效） |
| IP 限制 | 记录用途（内核级并发 IP 限制需 nftables） |
| Flow | VLESS `xtls-rprx-vision`，要求 Reality/TLS |
| UUID | VLESS / VMess / TUIC；留空随机生成，可自定义 |
| 密码 / 用户密钥 | Trojan / SS / Hysteria2 / TUIC / AnyTLS；SS 必须是匹配 key 长度的 Base64 |
| 订阅令牌 | 修改会改变订阅地址；多个客户端填同一令牌会合并订阅 |
| 备注 / 启用状态 | 停用后从内核配置移除 |

服务端会在写入前校验凭证格式；修改后需要重新分发订阅。

## 三、批量客户端

客户端页「添加客户端」现在支持勾选多个入站：

- 同一用户名会为每个入站生成一条客户端记录；
- 自动共用同一个 `sub_token`，订阅地址会合并返回多个节点；
- UUID 在 VLESS / VMess / TUIC 之间复用；密码类协议共用密码；Shadowsocks 按各入站密钥长度自动生成；
- 邮箱标识在多入站时自动追加唯一后缀；
- 配额、到期、IP 限制分别作用于每条客户端记录。

接口：`POST /api/clients/bulk`，请求体包含 `inboundIds` 数组与常规客户端字段。

![批量客户端](images/bulk-clients.png?v=766cbc73af)

## 四、自定义订阅分组

入口：`订阅服务 → 新建分组`。

- 从全部客户端中任意勾选成员，创建命名分组；
- 支持编辑名称、增删成员、重置令牌、删除分组；
- 同一客户端可以同时属于多个分组；
- 分组订阅 `/sub/<groupToken>` 会按成员顺序返回节点，成员全部停用时返回 404；
- 删除分组不会删除客户端，也不影响客户端个人订阅。

![自定义订阅分组](images/subscription-groups.png?v=26ae375514)

## 五、出站与路由

入口：`系统设置 → 出站与路由`。

![出站与路由](images/routing.png?v=d460dab054)

### 出站

内置 `direct` 与 `block`，可添加：

- **direct**：可挂载源 IPv4 / IPv6（`inet4_bind_address` / `inet6_bind_address`），让直连出站从指定网卡 IP 发起连接
- SOCKS（5 / 4a / 4）、HTTP
- Shadowsocks、VMess、VLESS、Trojan
- Hysteria2、TUIC、AnyTLS
- WireGuard（基础字段 + JSON 补充）

![direct 出站挂载 IP](images/direct-outbound.png?v=d310bb404c)

添加出站时选择类型 `direct`，即可在「挂载 IPv4」下拉框选择服务器 IP（例如 `203.0.113.10` / `203.0.113.11`），IPv6 可手动填写。保存后把「默认出站」或路由规则指向这个 direct 出站，出站连接就会使用所选源 IP。

每个出站支持 TLS（SNI / 跳过证书校验）和高级 JSON 合并；保存时由 `sing-box check` 校验。

### 路由规则

按从上到下的顺序匹配，命中即停止：

- 匹配字段：`domain_suffix`、`domain_keyword`、`domain`、`ip_cidr`、`port`、`protocol`、`inbound`
- 选择 `inbound` 时，匹配值会变成**入站节点下拉框**，直接选择具体节点，不需要手填 tag
- 动作：`reject` 或路由到指定出站（direct / block / 自定义）
- 支持上移、下移调整优先级

`route.final` 由「默认出站」控制；未匹配流量走这里。修改点击「保存并应用」后生效，会短暂重载内核。

> 高级 JSON 中的 `route.rules` 会追加到图形化规则之后；`route.final` 仍由面板管理。

## 六、多 IP 选择

服务器绑定多个公网 IP 时，`系统设置 → 订阅 → 客户端连接 IP` 会自动列出全部 IPv4（含网卡名）。选择某个 IP 后：

- 新生成的节点分享链接与订阅链接使用该 IP；
- 订阅 URL 本身仍使用面板域名，不受影响；
- 某个节点需要单独使用另一个 IP 时，在入站编辑里填写「外部地址」即可覆盖全局设置。

![客户端连接 IP](images/ip-select.png?v=0b301c41d7)

## 七、自定义 DNS

入口：`系统设置 → DNS`。

![DNS 设置](images/dns-settings.png?v=bb1ee6015f)

- **启用自定义 DNS**：开启后，sing-box 为出站目标域名使用下方上游解析，不再使用 VPS 的 `/etc/resolv.conf`。
- **接管客户端 DNS**：开启后，经代理进入的 DNS 请求（`protocol: dns`）会命中 `hijack-dns` 规则，由自定义上游解析。
- **DNS 上游**：每行一个，最多 5 个。支持：
  - `1.1.1.1`、`8.8.8.8`（UDP 53）
  - `udp://`、`tcp://`
  - `tls://1.1.1.1`（DoT，853）
  - `quic://dns.adguard.com`（DoQ，853）
  - `https://dns.google/dns-query`（DoH）
  - `h3://...`、`local`
- **解析策略**：`prefer_ipv4`、`prefer_ipv6`、`ipv4_only`、`ipv6_only`、`as_is`。
- 列表**第一项**是默认解析器（`dns.final`）；其余条目不会自动 fallback，需要规则或后续扩展。

生成的配置会包含：

```json
{
  "dns": {
    "servers": [{ "type": "udp", "tag": "orbit-dns-1", "server": "1.1.1.1", "server_port": 53 }],
    "final": "orbit-dns-1",
    "strategy": "prefer_ipv4"
  },
  "route": {
    "rules": [{ "protocol": "dns", "action": "hijack-dns" }],
    "default_domain_resolver": { "server": "orbit-dns-1" }
  }
}
```

说明：

- DoH/DoT 使用域名时，面板会自动为它配置 bootstrap 解析器（优先使用另一个 IP 型上游，否则追加 `local`）；建议 DoH 直接写 IP，例如 `https://1.1.1.1/dns-query`。
- 只有**经过代理**的 DNS 才会被接管；客户端绕过代理直接问本地 DNS，仍然由设备决定。需要客户端把 DNS 指向代理（TUN/fake-ip 或手动设置 DNS）。
- 关闭开关后不再生成 `dns` 与 `default_domain_resolver`，恢复系统默认行为。

## 八、系统高级参数

入口：`系统设置 → 高级`。

![系统高级配置](images/advanced-settings.png?v=3df6a4f6f7)

### Clash API 模式

`rule` / `global` / `direct`，对应 `experimental.clash_api.default_mode`。面板统计使用连接接口，不受该模式影响。

### 根配置片段

可合并的根字段：

- `dns`
- `route`
- `ntp`
- `endpoints`
- `services`
- `certificate`
- `certificate_providers`（追加）
- `http_clients`
- `network_namespaces`
- `experimental`（会剥离 `clash_api` / `v2ray_api`，避免破坏面板统计）

不能覆盖：`inbounds`、`outbounds`、`log`、`route.final`。

示例（需 sing-box 1.11+ 的 typed DNS server 写法）：

```json
{
  "dns": {
    "servers": [
      { "type": "tls", "tag": "dns-google", "server": "8.8.8.8" }
    ]
  },
  "route": {
    "rules": [
      { "action": "reject", "domain_suffix": [".ads.example.com"] }
    ]
  }
}
```

保存流程：

1. 前端 JSON 解析；
2. 服务端合并候选设置；
3. 用当前内核执行 `sing-box check`；
4. 通过后才写入 SQLite 并重载内核；失败保持原设置不变。

### 其他系统级参数

| 页面 | 参数 |
| --- | --- |
| 常规 | 面板标题、外部地址、监听地址、端口、会话有效期 |
| 订阅 | 节点域名、更新间隔、Base64/Clash/sing-box/JSON 开关 |
| 流量策略 | 每月重置日、超额动作、到期动作 |
| 内核 | 可执行文件路径、日志级别、Clash/V2Ray 端口、自动启动/重启、安装/更新、配置预览 |
| 安全 | 登录限流、修改密码、TOTP、API Token |

## 九、哪些参数没有做成表单？

任何 sing-box 新增字段都可以通过「JSON 高级覆盖」或根配置片段使用；面板只保护它必须接管的字段。建议流程：

1. 先保存一个小 JSON，确认 `sing-box check` 通过；
2. 在「内核 → 配置预览」查看合并结果；
3. 再逐步增加参数；
4. 升级内核后重新检查（配置预览会显示错误）。

字段定义以 [sing-box 官方文档](https://sing-box.sagernet.org/configuration/) 与 `schema.json` 为准。
