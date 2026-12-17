# 协议与客户端说明

> 每个入站都支持「高级参数」与 JSON 覆盖，完整字段清单见 [`ADVANCED.md`](ADVANCED.md)。

## 协议矩阵

| 协议 | 认证 | 传输 | TLS | 说明 |
| --- | --- | --- | --- | --- |
| VLESS | UUID | TCP / WS / gRPC / HTTPUpgrade | none / TLS / ACME / Reality | 推荐 Reality + Vision |
| VMess | UUID | TCP / WS / gRPC / HTTPUpgrade | none / TLS / ACME | 兼容性最好 |
| Trojan | 密码 | TCP / WS / gRPC | TLS / ACME | 必须 TLS |
| Shadowsocks 2022 | PSK | TCP + UDP | — | 多用户；客户端密码为 `serverPSK:userPSK` |
| Hysteria2 | 密码 | QUIC | TLS / ACME | 只走 UDP；支持带宽与 Salamander 混淆 |
| TUIC v5 | UUID + 密码 | QUIC | TLS / ACME | 0-RTT、拥塞控制 |
| AnyTLS | 密码 | TCP | TLS / ACME | TLS 内多路复用与填充 |

## 分享链接

### VLESS

```
vless://<uuid>@<host>:<port>?encryption=none&security=reality&sni=www.microsoft.com&fp=chrome&pbk=<publicKey>&sid=<shortId>&spx=/&flow=xtls-rprx-vision&type=tcp#<name>
```

- `pbk` 是 Reality 公钥（面板自动生成）；
- `sid` 是 Short ID；
- `flow=xtls-rprx-vision` 仅 Reality/TLS + TCP；
- WS：`type=ws&path=/ws&host=<host header>`；
- gRPC：`type=grpc&serviceName=orbit`。

### Shadowsocks 2022

- 服务端入站密码为 server PSK；
- 每个客户端在服务端配置里是独立的 user PSK；
- 客户端链接使用 `base64url("method:serverPSK:userPSK")`，面板已自动拼接。

### Hysteria2

```
hysteria2://<password>@<host>:443?sni=<domain>&alpn=h3&insecure=0&obfs=salamander&obfs-password=<pw>#<name>
```

### TUIC

```
tuic://<uuid>:<password>@<host>:443?sni=<domain>&alpn=h3&congestion_control=bbr&udp_relay_mode=native#<name>
```

### AnyTLS

```
anytls://<password>@<host>:443?sni=<domain>&alpn=h2,http/1.1&insecure=0#<name>
```

## 客户端兼容性

| 客户端 | VLESS Reality | Hysteria2 | TUIC | AnyTLS | SS2022 |
| --- | --- | --- | --- | --- | --- |
| sing-box 1.11+ | ✅ | ✅ | ✅ | ✅ | ✅ |
| v2rayN 6.x | ✅ | ✅ | 较新版本 | 视版本 | ✅ |
| Shadowrocket | ✅ | ✅ | ✅ | 视版本 | ✅ |
| NekoBox / NekoRay | ✅ | ✅ | ✅ | 较新版本 | ✅ |
| Clash Verge / Mihomo | ✅ | ✅ | ✅ | 较新版本 | ✅ |

> 客户端版本差异较大，若某个协议不可用，优先升级客户端或用 sing-box 官方客户端验证。

## TLS 说明

### 文件证书

- 面板保存证书/私钥**路径**，sing-box 直接读取；适合已有 Let's Encrypt 证书的场景；
- 也可以粘贴 PEM 内容，由面板写入 `config.json`（敏感字段在预览时脱敏）。

### 自签证书

「新增入站 → TLS → 生成自签证书」调用 `sing-box generate tls-keypair`。客户端需要开启「允许不安全」或跳过证书校验。仅建议测试或内网使用。

### ACME

- 由 sing-box 的 `certificate_providers`（type: acme）自动申请；
- 需要域名解析到本机，并放行 80/443；
- 面板生成 `certificate_providers` 与 TLS 引用；证书缓存在 `data/certs/acme/<inboundId>`。

### Reality

- 仅 VLESS；
- 需要一个真实可访问的 TLS 站点作为伪装目标（SNI 与 handshake 通常相同）；
- 面板用 Node `crypto` 生成 X25519 密钥对，公钥写入订阅；
- 修改 SNI/密钥后必须重新分发订阅；
- `xtls-rprx-vision` 需要 Reality 或 TLS，且传输为 TCP。

## 端口与 UDP

- Hysteria2 / TUIC 使用 **UDP**，云安全组和本机防火墙都要放行 UDP；
- Shadowsocks 入站同时监听 TCP/UDP；
- 同一端口不能被两个启用入站复用；面板在创建/编辑时校验；
- 面板端口、Clash API 端口、V2Ray 统计端口不能作为入站端口。

## 流量统计精确性

- 使用自编译内核（`with_v2ray_api`）时，按 `email` 统计上行/下行，配额判定准确；
- 使用官方内核时，只有 Clash API 的连接级数据（无用户字段），面板会在仪表盘与设置页提示；
- 每月重置按自然日执行，重置日超过当月天数时在月末执行（面板按 `day >= resetDay` 判断）。

## 常见配置示例

### VLESS Reality（推荐）

```json
{
  "protocol": "vless",
  "port": 443,
  "tls": {
    "mode": "reality",
    "serverName": "www.microsoft.com",
    "reality": { "handshakeServer": "www.microsoft.com", "handshakePort": 443 }
  },
  "transport": { "type": "tcp" },
  "options": { "flow": "xtls-rprx-vision" }
}
```

### VLESS WS + CDN

```json
{
  "protocol": "vless",
  "port": 8080,
  "tls": { "mode": "none" },
  "transport": { "type": "ws", "path": "/orbit", "host": "cdn.example.com" },
  "externalHost": "cdn.example.com",
  "externalPort": 443
}
```

> CDN 回源到面板端口时，外部端口填 443；面板生成的订阅会使用外部地址。

### Hysteria2

```json
{
  "protocol": "hysteria2",
  "port": 443,
  "tls": { "mode": "tls", "serverName": "hy.example.com", "certificatePath": "/etc/ssl/hy.crt", "keyPath": "/etc/ssl/hy.key", "alpn": ["h3"] },
  "options": { "upMbps": 200, "downMbps": 500, "obfs": { "type": "salamander", "password": "obfs-secret" } }
}
```
