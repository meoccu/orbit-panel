# Orbit Panel 重制蓝图（REMAKE BLUEPRINT）

> 状态：活文档。任何接手的 AI / 开发者 **先读本文件，再读 `docs/REMAKE_HANDOFF.md`**。
> 约束：**不部署**；只做本地重构 + 测试；**自底向上**；每个原子任务结束时保证 `npm test` 全绿并更新 HANDOFF。
> 版本管理：仓库已于 2026-12-09 `git init`，基线提交 `baseline: orbit-panel v1.1 snapshot before remake`。每完成一个原子任务提交一次。

---

## 1. 目标（来自用户原话，逐条可验收）

| # | 用户诉求 | 对应工作包 |
|---|---|---|
| G1 | 优化链接 | WP2 链接引擎 |
| G2 | 优化 WebUI 的 UI | WP6（最后做） |
| G3 | 订阅客户端获取用户节点信息"显示单一" | WP2 节点命名模板 + 信息节点 + 多端点 |
| G4 | 用户余量和到期获取的问题 | WP1 账户/配额单一事实源 |
| G5 | 各种订阅方式（含 Clash）与 IPv6 显示不全 | WP2 YAML 序列化器、多端点（v4/v6）、UA 自动识别 |
| G6 | session（历史会话）里的各种问题 | HANDOFF 的 Issue Ledger，逐条核销 |
| G7 | Agent 多次转发的延迟问题 | WP3（多跳/中转出站、连接复用；多节点 Agent 设计落地） |
| G8 | 占用（资源）和证书问题 | WP4 |

## 2. 分层与依赖方向（自底向上，严禁反向依赖）

```
L0  util / validate / yaml（纯函数，无 IO）
L1  domain/*（纯业务规则：quota/账户状态/节点命名/端点解析）——只依赖 L0
L2  store（SQLite schema + 迁移 + CRUD）——只依赖 L0
L3  core/*（sing-box 配置生成、链接、订阅渲染、内核进程、统计）——依赖 L0/L1
L4  service（编排：校验→预检→落库→应用）——依赖 L1/L2/L3
L5  server（HTTP 路由、鉴权、订阅入口）——依赖 L4
L6  public/（WebUI）——只通过 HTTP API
```

规则：
- L1 必须是**纯函数**，所有"余量/到期/是否可用/节点名"的判断只能在 L1 里写一次，其它层调用。
- L3 渲染器（clash/singbox/base64）只接受**已解析好的 entries**，不访问数据库。
- 任何 YAML 输出必须走 `src/core/yaml.mjs`（结构化序列化），禁止字符串拼接。

## 3. 关键设计决策（ADR）

### ADR-1 账户（accounts）是配额/到期/启停的单一事实源（解决 G4）
- 现状缺陷：v1.1 的"多节点客户端"= 多条 `clients` 行共享 `sub_token`，但**配额、已用、到期都存在每一行**：
  - 订阅头 `total` = 各节点配额之和（N 个节点 → N 倍额度）；
  - 超额判定按单行，用户实际可用 N 倍流量；
  - 各行到期时间可以不一致，客户端显示的到期 = 最小值，但面板 UI 显示别的值；
  - 单节点 PATCH 会让同组数据漂移。
- 决策：新增 `accounts` 表（主键 `token` = 订阅令牌）。**配额、到期、账户启停、自动停用原因、IP 限制、备注、名称**都在账户上。
- 已用流量**不单独存储**：账户已用 = `SUM(clients.used_up/used_down WHERE sub_token = token)`。逐节点计数是唯一原始数据，账户值永远是派生值 → 不可能漂移。
- `clients` 行退化为"账户在某入站上的凭据 + 节点级开关 + 节点级流量计数"。旧列 `clients.quota_bytes / expires_at` 保留但**不再读取**（仅为兼容老备份）。
- 迁移（幂等，启动时与恢复备份后执行）：每个缺账户的 `sub_token` 建账户：
  - quota = 所有行配额 > 0 时取最大值，否则 0（不限）；
  - expires_at = 非空最小值；enabled = 任一行启用；auto_disabled = 所有停用行都是自动停用；name/limit_ip/note 取最早一行。
- 节点是否下发到内核 = `clientIsActive(row)` = 节点启用 ∧ 账户启用 ∧ 未过期 ∧ 未超额（L1 `domain/account.mjs`）。
- 自动停用写在**账户**上（`auto_disabled=1, disabled_reason='quota'|'expired'`）；每月重置**只恢复 `quota` 原因**的账户（修复：旧代码把过期用户也恢复，30 秒后又停用，导致内核反复重启）。
- 订阅头：单账户 `total=quota`；自定义分组跨账户时 `upload/download` 求和，`total` = 全部有限额时求和否则 0，`expire` = 最小非空值。

### ADR-2 订阅：一个链接适配所有客户端（解决 G3/G5）
- `/sub/:token` 默认按 `User-Agent` 自动识别：clash/mihomo/stash/clash-verge/flclash → Clash YAML；sing-box/SFA/SFI/SFM/hiddify → sing-box JSON；其余 → Base64。`?format=` 或 `/sub/:token/<format>` 强制指定。
- 节点名 = 模板（`settings.sub.nameTemplate`，默认 `{remark}`，可用 `{remark} {proto} {transport} {tls} {family} {port}`），多端点时自动追加 `IPv4/IPv6` 或端点标签；名称全局去重。
- 可选"信息节点"（`settings.sub.infoNodes`，默认开）：在节点列表最前面插入 `剩余流量：x GB`、`到期：yyyy-mm-dd`（不限/永久同样显示），指向 `127.0.0.1:1` 的假节点；账户不可用时**只**返回信息节点（客户端能看到"已过期/流量已用尽"而不是更新失败）。
- 多端点（IPv4 + IPv6 + 备用 IP）：端点来源优先级 `inbound.externalHost`（可逗号分隔多个）→ `settings.sub.hosts[]`（`{host,label}`）→ `settings.sub.host` → 请求 Host。每个端点生成一个节点。IPv6 在 URI 中加方括号，在 Clash/sing-box 中不加。
- Clash：`ipv6: true`；`proxy-groups` 含 `select`（节点选择）+ `url-test`（自动选择）；httpupgrade 用 `network: ws` + `ws-opts.v2ray-http-upgrade: true`（旧实现输出了无效的 `http-opts`）；信息节点使用 `type: socks5` 指向 `127.0.0.1:1`，只放进"节点选择"分组的末尾用于展示，不进入 `url-test` 自动选择。
- Shadowsocks 2022 链接按 SIP022：`ss://method:password@host:port`，userinfo **不做 base64**（百分号编码）。
- sing-box 客户端配置采用 1.12+ 新 DNS 结构；`selector` + `urltest`；`route.default_domain_resolver`；`sniff` + `hijack-dns` 规则动作。

### ADR-3 统计采集省资源（解决 G8 占用）
- V2Ray Stats gRPC：**复用一个 HTTP/2 会话**（旧实现每秒新建/关闭一次 h2 连接）。断线自动重建。
- Clash `/connections` 轮询：保持 1s，但仅在有 WebUI 订阅者（SSE/近期 API 访问）时 1s，否则降到 5s（WP4）。
- 流量落库批量事务（已有），enforce 30s。

### ADR-4 多跳/中转延迟（G7，WP3 设计，下一阶段实现）
- "跳板"场景（如 `203.0.113.10` 作为入口转发到 `203.0.113.11`）推荐：入口节点用 sing-box `direct` 出站 + `detour`/或者 Reality/AnyTLS 中转出站，开启 `multiplex`（h2mux/smux，padding 可选）与 `tcp_fast_open`；落地节点只接受中转 IP。
- 多节点 Agent（`docs/MULTI_NODE_AGENT.md`）：控制面 Agent 主动外连 + HTTP/2 长连接 + 全量配置 revision；数据面不经过面板，**面板永不在数据路径上**。
- 延迟优化手段（按收益排序）：①消除不必要的中转跳数（客户端直连可直连的入口）；②中转链路启用 mux 复用避免每连接 TLS 握手；③TFO + BBR（已有）；④UDP 协议（Hy2/TUIC）作为中转承载；⑤为中转链路选择同区域/同 ASN。

### ADR-5 证书（G8，WP4）
- 统一证书目录 `certs/managed/<domain>/{fullchain,privkey}.pem`；面板启动与每 6h 扫描，解析到期时间，30 天内告警（API + Dashboard）。
- 证书文件 mtime 变化 → 触发一次 `applyCore('证书更新')`（替代"同步后重启整个面板"的 hook）。
- 校验：证书与私钥配对（`crypto.X509Certificate.checkPrivateKey`）、链完整性、域名覆盖 SNI；不配对时禁止保存入站。

## 4. 工作包与阶段

| 阶段 | 工作包 | 内容 | 验收 |
|---|---|---|---|
| P0 | 蓝图 | 本文件 + HANDOFF + git 基线 | 文档存在 |
| P1 | WP1 账户/配额 | `domain/account.mjs`、`accounts` 表与迁移、store/service/stats 改造 | 单测：配额聚合/到期/超额/迁移/每月重置；API 测试通过 |
| P2 | WP2 链接/订阅 | `core/yaml.mjs`、`domain/endpoints.mjs`、`domain/naming.mjs`、links/subscription 重写、UA 识别、信息节点、IPv6 | 单测：每协议 × v4/v6/双栈、Clash YAML 可被解析（用内置最小 YAML 解析器回读断言）、SIP022 |
| P3 | WP3 中转/延迟 | 中转出站向导（relay outbound）、mux/TFO 选项、Agent MVP 协议骨架 | 单测 + 本地 sing-box e2e |
| P4 | WP4 资源/证书 | h2 会话复用、轮询降频、日志/缓存上限、证书扫描/配对校验/热应用 | 单测 + 长跑内存观测脚本 |
| P5 | WP5 API 收口 | API 文档同步、CLI help TypeError、版本号 1.2.0、Issue Ledger 清零 | 全部测试 + smoke |
| P6 | WP6 WebUI | 客户端页（账户视角）、订阅弹窗（UA 说明/信息节点/端点预览）、证书/节点健康、响应式 | 截图验收（本地） |

## 5. 编码规范
- Node ≥ 22.16，零运行时依赖，ES Modules，`node:test`。
- 新增纯逻辑必须带单测；改动 store 必须带迁移 + 迁移单测。
- 不在日志/文档中写入任何密码、订阅令牌、私钥。
- 用户可见文案用中文；代码注释英文。
