# Orbit Panel 重制交接账本（REMAKE HANDOFF）

> 活文档：**所有本地重制工作（P0–P6）已按自底向上顺序完成，已彻底抛弃 Cloudflare Workers / D1 / Wrangler 方案，回归 100% 纯自托管 Node.js + SQLite + 多节点直连 Agent 架构，未执行任何线上部署。**

## 0. 快速恢复与验收命令

```powershell
cd /path/to/orbit-panel
git log --oneline -n 10
npm test                                                           # 70/70 单元 + HTTP API 集成测试
$env:ORBIT_CORE_BIN='./data/bin/sing-box.exe'
npm run test:e2e                                                   # 9/9 真实 sing-box 全协议 + 流量统计端到端
node bin/orbit.mjs help                                            # CLI 帮助与命令检查
```

- 零 npm 运行时依赖、零构建步骤、零 Cloudflare 依赖（`worker/`、`wrangler.jsonc`、`package-lock.json`、`node_modules/`、`public/agent/` 副本已全部清除）。
- 仅本地重制与验证，未触碰任何线上服务器或生产数据。

## 1. 架构定型（纯自托管 Node.js + SQLite + 多节点 Agent）

- **控制面**：单进程零依赖 Node.js 22+（`node:sqlite` WAL 模式 + `src/server.mjs` + `src/service.mjs` + `src/agent/gateway.mjs`），既可直接托管本机 `sing-box`（`node_id = 1`），又可管理多台远程 VPS 节点。
- **数据面**：每台远程 VPS 运行独立自包含纯节点守护进程 `agent/bin/orbit-agent.mjs`（由面板直接通过 `GET /agent/install.sh` 与 `GET /agent/orbit-agent.mjs` 下发，无重复副本），仅持有单节点 `orb_agent_*` Token（`/api/*` 管理接口强制返回 `401` 隔离），用户 VPN 流量直连对应节点公网 IPv4 / IPv6，控制面绝不参与数据转发。
- **订阅与协议层**：
  - 账户级单一事实源（`accounts` 表）：彻底修复多节点 `N × 配额`、到期时间漂移与月度重置复活过期账户问题。
  - 结构化 YAML 序列化器（`src/core/yaml.mjs`）：安全转义 IPv6 冒号与非 ASCII 字符，消除手写拼接 Bug。
  - 多端点双栈解析（`src/domain/endpoints.mjs`）：优先级 `inbound.externalHost` → 节点 `publicHost` → `sub.hosts` → `sub.host` → 请求 Host，完整支持 IPv4 / IPv6 双栈与节点标签。
  - 全客户端自适应（`src/core/subscription.mjs` + `src/core/sub-page.mjs`）：同一 `/sub/:token` 浏览器打开展示精美订阅详情页（余量/到期/一键导入/直连节点列表），客户端按 UA 自动返回 Clash/Mihomo YAML、sing-box 1.12+ JSON、Surge 配置或 Base64（SS2022 遵循 SIP022）。
- **资源与证书**：
  - 持久 HTTP/2 gRPC 连接池（`GrpcSessionPool`）+ Clash API 自适应轮询降频（无 UI 访问时 1s → 5s）+ protobuf varint 修复。
  - 证书管理中心（`src/domain/cert.mjs` + `certificates` 表 + 托管目录 `certs/managed/` 60 秒热监测自动应用配置），SPKI DER 公私钥配对校验、SAN 覆盖检测、30 天到期告警。

## 2. 阶段进度

| 阶段 | 状态 | 说明 | 验收结果 |
|---|---|---|---|
| P0 蓝图/账本/git 基线 | DONE | LF 规范化、蓝图与交接账本 | — |
| P1 WP1 账户/配额单一事实源 | DONE | `src/domain/account.mjs`、`accounts` 表与迁移、stats/service 重构 | `npm test` 通过 |
| P2 WP2 链接/YAML/双栈/订阅引擎 | DONE | `yaml.mjs`、`endpoints.mjs`、`naming.mjs`、SIP022、Clash/sing-box/Surge/UA 适配 | `npm test` + E2E 9/9 |
| P3 WP3 多跳低延迟中转 & 多节点 Agent | DONE | `src/domain/relay.mjs`（h2mux+TFO+拓扑诊断）、`src/agent/`、`agent/bin/orbit-agent.mjs`、`scripts/install-agent.sh` | `npm test` 通过 |
| P4 WP4 资源占用 & 证书全生命周期 & 订阅详情页 | DONE | 持久 gRPC 池、自适应轮询、SPKI 证书配对/到期告警/文件热监测、HTML 订阅页、CLI 修复 | `npm test` 通过 |
| P5 WP5 抛弃 Cloudflare、纯 Node.js 控制面收口 | DONE | 移除 `worker/`、`wrangler.jsonc`、`wrangler` 依赖与全部 CF/Edge 分支；补齐多节点 `applyCore` 自动推送、分节点端口隔离、`/agent/install.sh` 直出、`/agent/v1/config` hash、安全隔离 401 修复、TUIC `skip-cert-verify` 修复 | `npm test` (70/70) + E2E (9/9) |
| P6 WP6 WebUI 全面重制 | DONE | 深浅双主题、节点集群页、证书中心、账户视角客户端/订阅页、分节点路由/出站与拓扑诊断、零 CF 残留 | 全部前端/Agent 语法校验 + API 联调通过 |

## 3. Issue Ledger（全量闭环）

| ID | 来源 | 问题 | 最终落地方案 | 状态 |
|---|---|---|---|---|
| U1 | 本次 | 用户余量/到期获取不准 | `accounts` 表单一事实源 + `src/domain/account.mjs` + `POST /api/client-groups/:token/reset` | VERIFIED |
| U2 | 本次 | 订阅客户端节点信息显示单一 | 命名模板（自动去重冗余词）+ 状态信息节点 + 浏览器精美订阅详情页（`src/core/sub-page.mjs`） | VERIFIED |
| U3 | 本次 | Clash 显示不全 | 结构化 `src/core/yaml.mjs`（引号转义 IPv6 与非 ASCII）、Mihomo `v2ray-http-upgrade`、`ipv6: true`、DNS、`select`/`url-test`/`fallback` 分组、修复 `tls.insecure`（含 TUIC） | VERIFIED |
| U4 | 本次 | IPv6 显示不全 | `networkAddresses()` 同时枚举 IPv4 与公网 IPv6、`endpoints.mjs` 双栈展开、节点级 IPv4/IPv6 路由与直连策略 | VERIFIED |
| U5 | 本次 | 优化链接 | SS2022 遵循 SIP022、全 7 协议 IPv6 `[host]` 规范、客户端 `flow` 覆盖、`tls.insecure` 自签支持 | VERIFIED |
| U6 | 本次 | Agent 多次转发延迟 & 多节点架构 | `src/domain/relay.mjs`（自动 h2mux + TFO + 环路/跳数诊断）+ 纯节点直连 `orbit-agent.mjs` + hash 短路/revision 合并/长轮询推送 | VERIFIED |
| U7 | 本次 | 资源占用问题 | 持久 HTTP/2 gRPC 连接池、Clash API 空闲降频、protobuf varint 编码、Agent V8/Go 内存预算（`--memory-limit`） | VERIFIED |
| U8 | 本次 | 证书问题 | `src/domain/cert.mjs`（SPKI 公私钥配对、SAN 校验、30 天到期告警）、证书管理中心 UI/API、托管目录 mtime 变化热应用 | VERIFIED |
| U9 | 本次 | WebUI 全面优化 | 深浅双主题、节点集群/证书中心/客户端订阅体验全面升级，彻底去除 Cloudflare/Edge 残留 | VERIFIED |
| S1–S18 | 会话 | 历史会话全部遗留问题（含 S5 多 IP、S9 跳板中转、S11 QUIC 编辑报错、S16 账户合并、S17 多协议可用性、S18 `admins` CLI） | 已在各对应层根治并覆盖单测/E2E（注：公网 UDP 连通性仍需部署时在云安全组放行） | VERIFIED |
| A1 | 审计 | `bin/orbit.mjs help` TypeError | `usage` 返回 Promise / 兼容非 Promise 调用，单测验收 | VERIFIED |
| A2 | 审计 | 月度重置复活已过期账户 | `disabled_reason` 区分 `quota` / `expired`，仅恢复 `quota` 且未过期账户 | VERIFIED |
| A3 | 审计 | 停用/过期账户订阅返回 404 | 保留有效 Token 的状态信息节点与精确 `subscription-userinfo` 响应头 | VERIFIED |
| A4 | 审计 | Windows CRLF 破坏 Linux 脚本 | `.gitattributes` 强制 LF | VERIFIED |
| A5 | 审计 | `updateInbound` 回滚漏字段 | 回滚补全 `advanced` 与 `node_id`，端口冲突按 `nodeId` 隔离 | VERIFIED |
| A6 | 审计 | `encodeQuery` >127 字节长度编码错误 | 标准 protobuf `writeVarint` + 单测验收 | VERIFIED |
| A7 | 审计 | `resolveAuth` 拒绝 `orb_agent_*` 返回 `undefined` 导致 500 | 返回标准空鉴权对象，严格返回 `401` + 单测验收 | VERIFIED |
| A8 | 审计 | Clash TUIC 代理重复 `skip-cert-verify: false` 覆盖 `tls.insecure` | 统一全协议尊重 `Boolean(tls.insecure)` + 单测验收 | VERIFIED |

## 4. 下一步建议（供用户决定）

当前本地代码已处于**可编译、70/70 单测通过、9/9 真实 `sing-box` E2E 通过、零 Cloudflare 依赖**的干净完成态。后续按需可选：
1. 在本地启动面板（`npm start`）并在浏览器肉眼巡检深浅主题与所有页面交互；
2. 确认无误后，由你决定何时、以何种方式部署到目标服务器（当前严格遵循「先不部署」原则）。

## 5. 变更日志

- 2026-12-09 P0–P4：完成 git 基线、账户单一事实源、YAML/链接/双栈订阅引擎、多节点直连 Agent 与中转延迟优化、持久 gRPC 池与证书管理、HTML 订阅页。
- 2026-12-16 P5–P6 收口（去 Cloudflare）：彻底删除 `worker/`、`wrangler.jsonc`、`package-lock.json`、`node_modules/`、`public/agent/` 与全部 Cloudflare/Edge 代码及文案；补齐纯 Node.js 控制面多节点自动推送、分节点端口隔离、`/agent/install.sh` & `/agent/orbit-agent.mjs` 直出、`/agent/v1/config` sha256 hash、托管证书热监测、`/api/routing/analyze` 字段对齐、修复 Agent Token 访问 `/api/*` 500→401 安全漏洞及 Clash TUIC `skip-cert-verify` 覆盖 Bug；70/70 单测 + 9/9 真实 `sing-box` E2E 全绿。
