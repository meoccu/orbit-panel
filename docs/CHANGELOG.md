# Changelog

## v1.1.0 — 2026-11-11

### 客户端与订阅合并

- 客户端按 `sub_token` 聚合：一个客户端可包含多个节点，客户端页显示“客户端 + N 节点”。
- 新建客户端支持多选节点；编辑中可增删节点、合并多个已有客户端。
- 订阅弹窗提供 Base64 / Clash / sing-box / JSON 四种格式、二维码、复制、打开与令牌重置。
- 配置变更延迟重启 sing-box，先返回 HTTP 响应；列表每 6 秒自动刷新，GET 请求网络失败自动重试，修复保存后“网络错误/必须刷新”。

### 实时数据与节点测试

- 自定义 sing-box 内核在 Clash 连接元数据中补充 `user` / `inbound`，在线用户表的来源 IP、连接数、流量可实时更新。
- 入站卡片新增“测试”：DNS、公网/本地 TCP、UDP 监听、Reality 伪装域名 TLS 握手延迟。
- 自动同步 Let's Encrypt 证书，TLS 协议预设自动填充证书路径与域名。

### 网络优化

- 服务端启用 BBR、fq、TCP Fast Open、UDP 缓冲区扩大、MTU 探测。
- 入站默认启用 `tcp_fast_open`（QUIC 协议除外）。
- Nginx 面板启用 HTTP/2、上游 keepalive、gzip；面板进程 keepalive 65s。

## v1.0.0 — 2026-11-08

首个可运行版本。

### 功能

- 单节点 sing-box 控制台：入站 / 客户端 / 订阅 / 流量 / 日志 / 设置
- 支持 VLESS（Reality / TLS / ACME / WS / gRPC / HTTPUpgrade）、VMess、Trojan、Shadowsocks 2022、Hysteria2、TUIC v5、AnyTLS
- 客户端配额、到期、自动停用、每月流量重置
- 细粒度参数：入站监听/TLS/传输/协议高级字段、JSON 内核级覆盖、客户端自定义 UUID/密码/订阅令牌、DNS/路由/服务根配置
- 系统设置保存前 `sing-box check` 校验，非法高级配置不落库
- 订阅：Base64 / Clash YAML / sing-box JSON / JSON，含流量与到期响应头
- 内核配置生成 → `sing-box check` → 原子写入 → 重启；崩溃自动重启
- V2Ray Stats gRPC 精确统计（需 `with_v2ray_api` 内核）与 Clash API 连接视图
- 实时日志（SSE）、系统资源、审计日志
- 安全：scrypt、HMAC 会话、CSRF、登录限流、TOTP、API Token、CSP
- 备份 / 恢复、CLI 工具、systemd 安装脚本、Docker 镜像

### 验证

- 多入站批量添加客户端，共享订阅令牌
- 图形化出站（SOCKS/HTTP/SS/VMess/VLESS/Trojan/Hysteria2/TUIC/AnyTLS/WireGuard）与路由规则
- 修复 `attrs.on` 导致卡片/顶部按钮点击无响应的问题
- 自定义 DNS：开关、上游列表、hijack-dns、DoT/DoQ/DoH 支持
- 添加出站支持 `direct` 类型挂载源 IPv4 / IPv6
- 自定义订阅分组：任意客户端组合、增删成员、重置令牌
- 多 IP 服务器：自动检测网卡 IP，可选择客户端连接地址
- 路由规则 `inbound` 匹配改为入站节点下拉选择
- 保存成功提示延长至 9 秒，并增加顶栏常驻“已保存”状态
- 41 个单元 / API 测试
- 真实 sing-box 端到端：8 种协议 + 每用户流量统计
- Headless Edge 桌面与移动端截图验证
