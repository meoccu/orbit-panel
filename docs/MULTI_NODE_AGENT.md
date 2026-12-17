# Orbit Panel 多节点 Agent 方案（设计稿）

> 版本：v0.1  
> 日期：2026-12-09  
> 状态：**设计稿，尚未实现**。当前线上/源码仍是单节点面板。  
> 适用项目：`orbit-panel`

> **术语澄清**：当前 v1.1 已有的“多节点客户端”只是**同一台面板服务器上的多个入站**通过 `sub_token` 聚合，并不是多台独立服务器。本文的“多节点 Agent”是在此之上增加**跨服务器**的 Agent 控制面；两者不要混为一谈。

---

## 0. 一句话方案

把当前“面板直接管理本机 sing-box”的单机结构，拆成：

```text
                ┌──────────────────────────────┐
                │  Orbit Control Plane (面板)   │
                │  Web UI / API / SQLite        │
                │  Node Registry / Scheduler    │
                └──────────────┬───────────────┘
                               │ mTLS + HTTP/2（Agent 主动外连）
          ┌────────────────────┼────────────────────┐
          ▼                    ▼                    ▼
   ┌─────────────┐      ┌─────────────┐      ┌─────────────┐
   │ orbit-agent │      │ orbit-agent │      │ orbit-agent │
   │ node A      │      │ node B      │      │ node C      │
   │ sing-box    │      │ sing-box    │      │ sing-box    │
   └─────────────┘      └─────────────┘      └─────────────┘
```

- **Control Plane**：保留现有面板 UI/API/SQLite，新增节点注册、节点级配置分发、统计聚合。
- **Agent**：部署在每台节点机上，负责本机 sing-box 生命周期、配置校验/原子落盘/重启、统计采集、日志上传。
- **Agent 主动连接面板**：每台节点只需要出站访问面板的 Agent 端口，不要求面板反向连节点；适合 NAT/云主机。
- **面板仍是唯一事实源**：客户端、配额、路由、证书路径、订阅都由面板生成；Agent 只执行和上报，避免“面板/节点两套数据”。
- **兼容当前单机**：新增 `node_id='local'` 默认值，现有入站/客户端/订阅 URL 不变。

---

## 1. 为什么需要 Agent

当前实现（v1.0/v1.1）是单进程模型：

- 面板进程直接 `spawn` 本机 `/var/lib/orbit-panel/bin/sing-box`；
- 配置写在面板本机 `core/config.json`；
- 统计从本机 `127.0.0.1:9090/9091` 读取；
- 所有入站/客户端都在一个 SQLite 里，没有 `node_id` 概念。

要扩到多节点，直接让面板 SSH 到每台机器执行命令是最差方案：

- 需要保存 root/SSH 凭据，权限过大；
- 每台机器防火墙/NAT 配置不同；
- 没有心跳、版本、回滚、幂等；
- 面板和节点状态容易漂移；
- 节点重启/面板重启后不可观测。

Agent 方案把“节点操作”收敛成受控 API：

| 能力 | 说明 |
| --- | --- |
| 注册/证书 | 一次性 enrollment token，mTLS 身份 |
| 心跳 | 版本、内核状态、配置 revision、资源 |
| 配置下发 | 全量配置 + hash + revision，Agent 校验后原子应用 |
| 回滚 | 新配置 check/启动失败回退 last-good |
| 统计上报 | V2Ray Stats 增量 + Clash 连接快照 |
| 日志 | 按需上传尾部日志，不默认全量 |
| 命令 | 固定白名单：重启、升级、诊断、证书轮换、drain |
| 离线 | 面板不可用时 Agent 维持现状并缓存有限统计 |

---

## 2. 设计原则

1. **Control Plane 是唯一事实源**：只有面板数据库决定“应该是什么配置”。
2. **Agent 不暴露公网控制端口**：Agent 主动外连面板；节点只对客户端开放业务端口。
3. **配置全量、幂等、可回滚**：每次下发完整 sing-box 配置 + revision/hash，不依赖增量补丁。
4. **没有任意 shell**：Agent 只执行固定命令，不接受面板传来的 shell 字符串。
5. **最少权限**：Agent 运行在 `orbit` 用户；需要 443/80 时给 `CAP_NET_BIND_SERVICE`，否则用非特权端口。
6. **故障隔离**：面板挂了不影响现有节点转发；单节点 Agent 挂了不影响其他节点。
7. **兼容单机**：单机模式 = 一个 `local` 节点，不强迫用户立刻迁移。
8. **可观测**：任何下发都有 command id、结果、耗时、错误、审计。

---

## 3. 角色与组件

### 3.1 Control Plane（面板）

新增模块：

- `NodeRegistry`：节点、证书、标签、版本、在线状态。
- `AgentGateway`：mTLS HTTP/2 服务，处理 enroll/heartbeat/config/result/stats/logs。
- `NodeScheduler`：选择目标节点、生成 revision、下发命令、超时重试。
- `NodeStatsAggregator`：合并每节点流量/连接/在线用户。
- `NodeUI`：节点列表、节点详情、全局/单节点视图。

现有模块改造：

- `src/core/config.mjs`：生成配置时按 `node_id` 过滤入站/出站/证书/路由。
- `src/service.mjs`：入站创建/更新/删除时带 `node_id`；客户端仍属于入站。
- `src/store.mjs`：新增 `nodes`、`node_credentials`、`node_commands`、`node_metrics` 等表；`inbounds.node_id`。
- `src/server.mjs`：新增 `/api/nodes/*` 与 `/agent/v1/*`。
- 前端：节点切换、节点健康、节点级入站列表、跨节点批量创建。

### 3.2 Agent（节点）

建议复用当前 `src/core` 的成熟逻辑，做成独立可执行包：

```text
orbit-agent
 ├── config loader（本地固定路径）
 ├── mTLS HTTP/2 client
 ├── ConfigApplier
 │    ├── write temp
 │    ├── sing-box check
 │    ├── atomic replace
 │    ├── stop/start
 │    └── health check / rollback
 ├── StatsSampler（V2Ray API + Clash API）
 ├── LogTail（按需上传）
 └── CommandExecutor（白名单）
```

Agent 语言选择：

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| **Node.js（推荐先做）** | 复用现有 `core/config`、`core/manager`、stats 代码；零依赖；开发快 | 单进程内存约 30–60MB；每台 1GB 小机需评估 |
| Go | 单二进制、内存低、部署简单 | 需要重写配置生成/统计逻辑，维护两套代码 |
| Rust | 最低资源 | 开发成本最高 |

**建议**：MVP 用 Node.js Agent，先把协议和数据模型跑通；节点规模超过 100 或内存敏感时再评估 Go 重写。Agent 必须能和面板版本解耦，协议向后兼容。

---

## 4. 通信协议

### 4.1 传输

推荐：

- **TLS 1.3 + mTLS**
- **HTTP/2 长连接**，Agent 主动连接 `panel:9443`
- JSON 消息（与现有零依赖风格一致），事件流用分帧 JSON
- 备用 **长轮询** `/agent/v1/sync`，用于 HTTP/2 被中间设备阻断的环境

不推荐：

- Agent 开公网控制端口让面板反向连；
- 纯 WebSocket（Node 内置无 ws 服务端，需额外依赖）；
- 每 1 秒轮询配置（浪费请求，延迟也不一定低）。

### 4.2 连接生命周期

```text
agent start
  → 读取本地 cert/key + node_id
  → TLS 连接 panel:9443（SNI agent.example.com）
  → POST /agent/v1/hello
  → 面板返回 node 状态、当前 revision、心跳间隔
  → 建立 HTTP/2 流
  → 每 10s heartbeat
  → 面板有变更时推送 config/command
  → Agent 执行后上报 result
  → 断线指数退避重连（1s→30s）
```

### 4.3 消息类型

| 方向 | 消息 | 作用 |
| --- | --- | --- |
| Agent→Panel | `hello` | 身份、版本、启动时间、当前 revision |
| Agent→Panel | `heartbeat` | 存活、内核状态、资源、证书到期、配置 hash |
| Panel→Agent | `config` | 全量配置、revision、hash、是否立即应用 |
| Agent→Panel | `config_result` | check/启动结果、耗时、错误、实际 revision |
| Panel→Agent | `command` | restart/stop/start/upgrade/diagnostics/rotate_cert/drain |
| Agent→Panel | `command_result` | 命令结果、退出码、日志片段 |
| Agent→Panel | `stats` | 用户流量增量、连接快照、在线用户 |
| Agent→Panel | `log_chunk` | 按需日志尾部（限制大小/频率） |
| Panel→Agent | `ack` | 统计/日志确认，避免重传 |

### 4.4 幂等与顺序

- 面板生成 `revision`（单调递增）和 `command_id`（UUID）。
- Agent 记录最后成功应用的 revision；重复收到相同 revision 直接返回成功。
- 配置命令按 revision 排序；旧 revision 不覆盖新 revision。
- stats 使用 `(node_id, sequence)` 去重；面板按 sequence 落库。
- 所有命令带超时；超时后面板重试同 `command_id`，Agent 必须幂等。

---

## 5. 节点注册与证书

### 5.1 注册流程

1. 面板创建“待注册节点”，生成一次性 enrollment token（默认 30 分钟、单次使用）。
2. 运维在节点执行安装脚本：

   ```bash
   curl -fsSL https://panel.example.com/agent/install.sh \
     | sudo bash -s -- \
         --panel https://panel.example.com:9443 \
         --token <one-time-token> \
         --name hk-01
   ```

3. Agent 生成私钥/CSR，向 `/agent/v1/enroll` 提交 token + CSR + 机器信息。
4. 面板校验 token，签发短周期客户端证书（建议 90 天，自动续期）。
5. Agent 保存 `node_id`、证书、面板地址到 `/var/lib/orbit-agent/`。
6. 面板创建 `nodes` 记录，状态 `online`。

### 5.2 证书

- 面板维护自己的 Agent CA（不要复用面板 HTTPS 证书）。
- Agent 证书 SAN 可为 `node_id`/节点名；面板按证书指纹绑定 `node_id`。
- 证书自动续期：到期前 30 天 Agent 申请 renew；失败告警。
- enrollment token 只存哈希；使用后立即失效。
- 可选：注册时绑定初始 IP，但不要强绑定（云主机 IP 会变）。

### 5.3 节点身份

`nodes` 表建议字段：

| 字段 | 说明 |
| --- | --- |
| `id` | 内部自增/UUID |
| `node_uid` | Agent 证书绑定的稳定 UUID |
| `name` | 显示名，如 `hk-01` |
| `region` | 地区/机房 |
| `labels` | JSON，如 `{"line":"cn2","role":"edge"}` |
| `public_host` | 客户端连接地址，可覆盖订阅域名 |
| `status` | pending/online/offline/maintenance/draining |
| `agent_version` | Agent 版本 |
| `core_version` | sing-box 版本 |
| `last_seen_at` | 最后心跳 |
| `last_revision` | 最后成功配置 revision |
| `cert_fingerprint` | mTLS 指纹 |
| `cert_expires_at` | 证书到期 |
| `created_at` | 创建时间 |

---

## 6. 数据模型改造

### 6.1 新增表

```sql
nodes (
  id, node_uid, name, region, labels, public_host,
  status, agent_version, core_version,
  last_seen_at, last_revision, cert_fingerprint, cert_expires_at,
  created_at, updated_at
)

node_credentials (
  id, node_id, kind, secret_hash, fingerprint,
  expires_at, last_used_at, created_at
)

node_commands (
  id, node_id, command_id, type, payload, revision,
  status, attempts, last_error, created_at, completed_at
)

node_metrics (
  id, node_id, ts, cpu, memory, disk_free,
  core_state, config_hash, uptime_seconds
)

node_stats_pending  -- 可选：面板离线时 Agent 本地 spool / 面板暂存
```

### 6.2 现有表

- `inbounds` 增加 `node_id INTEGER NOT NULL DEFAULT 1`（1 = local）。
- `clients` 不直接加 `node_id`，通过 `inbound_id` 继承；也可以冗余存储便于查询。
- `traffic_daily` 保持 `(day, client_id)`；但客户端跨节点时，同一 `sub_token` 聚合。
- `subscription_groups` 可跨节点。
- `settings` 保持全局；节点级覆盖后续再做（`node_settings`）。

### 6.3 迁移

```sql
-- 单机升级时
INSERT INTO nodes (...) VALUES (1, 'local', '本机', ...);
ALTER TABLE inbounds ADD COLUMN node_id INTEGER NOT NULL DEFAULT 1;
```

- 现有订阅 token、客户端 email、流量记录全部保留；
- 现有入站自动归属 `local`；
- 现有 `/sub/<token>` 行为不变；
- 单机模式继续直接由面板本机 Agent 管理，或先保留本地 `CoreManager` 兼容路径。

---

## 7. 配置分发流程

### 7.1 面板侧

1. 用户保存入站/客户端/分组；
2. 面板完成业务校验和 `sing-box check`（可在面板本机做静态校验）；
3. 生成目标节点的**完整配置**；
4. 写入 `node_commands`，revision +1；
5. 通过 Agent 连接推送 `config`；
6. Agent 返回 `config_result`；
7. 面板更新 `nodes.last_revision` / 入站状态；
8. 失败时 UI 显示节点级错误，不回滚数据库（配置未生效，但数据已保存），允许重试/修复。

> 与当前单机“先写 DB 再 apply”不同：多节点下必须允许“数据库已保存、节点未应用”的中间态，并在 UI 明确显示。

### 7.2 Agent 侧

```text
收到 config(revision, hash, config)
  → if revision <= last_revision: return ok(already applied)
  → 写 /var/lib/orbit-agent/config/candidate.json
  → sing-box check -c candidate.json -D ...
  → 失败: return check_failed，保持当前配置
  → 成功:
      cp config.json config.last-good.json
      atomic rename candidate → config.json
      stop core / start core
      health check（进程存在 + API 可达 + 10s 内无 fatal）
      失败: 回滚 last-good 并重启，返回 failed
  → last_revision=revision
  → 返回 applied
```

### 7.3 并发

- 同一节点同一时间只允许一个配置应用；Agent 内部串行队列。
- 面板对同一节点只保留最新待应用 revision；旧命令标记 `superseded`。
- 用户连续保存多次时，Agent 只应用最新版本，减少重启。

---

## 8. 统计与在线状态

### 8.1 现有单机统计

- V2Ray Stats：`user>>><email>>>traffic>>>uplink/downlink`，精确到用户；
- Clash API：连接、来源 IP、目标；
- 单机面板直接 `127.0.0.1:9091/9090`。

### 8.2 多节点

- 每个 Agent 运行自己的 `StatsSampler`，每 5 秒聚合：
  - 每用户 up/down 增量；
  - 当前连接快照（user/sourceIP/inbound/dest）；
  - 速率、在线状态。
- 通过 `stats` 消息上报；面板聚合：
  - 全局在线用户按 `email` 合并（同一用户跨节点）；
  - 节点维度保留；
  - 订阅 `subscription-userinfo` 仍按客户端总聚合。
- Agent 本地 spool：
  - 面板离线时最多缓存 60 分钟/固定条数；
  - 重连后按 sequence 补传，面板去重；
  - 超过上限丢弃最旧并记录本地告警。

### 8.3 时间与时钟

- Agent 使用 UTC 时间戳 + 单调 sequence；
- 面板记录接收时间，不信任节点本地时间用于计费；
- 偏差 > 5 分钟告警。

---

## 9. 控制命令

固定白名单（不带参数或参数严格 schema）：

| 命令 | 说明 |
| --- | --- |
| `restart_core` | 重启 sing-box |
| `stop_core` / `start_core` | 手动停/启 |
| `apply_config` | 下发配置（也可由 config 消息触发） |
| `upgrade_core` | 安装指定版本 sing-box（下载 URL/哈希由面板给） |
| `upgrade_agent` | 升级 Agent 自身（下载 URL/哈希/签名） |
| `rotate_cert` | 轮换 Agent 证书 |
| `collect_diagnostics` | 收集版本、磁盘、进程、配置摘要、日志尾部 |
| `drain` | 停止接受新连接（若 sing-box 支持优雅 drain，否则只标记维护） |
| `reboot` | 可选，高风险，默认不提供 |

**禁止**：任意 shell、任意文件读写、任意 URL 下载（必须面板签名/哈希）。

---

## 10. 安全设计

- mTLS：Agent 证书由面板 CA 签发；面板拒绝未知指纹。
- enrollment token：一次性、哈希存储、短 TTL、可撤销。
- 面板 Agent 端口只对 Agent 网段/安全组开放；不暴露公网管理 UI。
- Agent 进程降权：`orbit` 用户，`NoNewPrivileges`、`ProtectSystem=strict`、私有 tmp。
- 低端口：`CAP_NET_BIND_SERVICE` 或使用 1024+ 端口。
- 配置文件 0600；证书私钥 0600。
- 面板下发的配置做 schema 校验；Agent 仍执行 `sing-box check`。
- 命令/配置带 revision/hash；防重放。
- 审计：谁在什么时间对哪个节点下发了什么命令。
- 面板数据库是最高敏感资产：包含所有客户端 UUID/密码、TLS 私钥、证书；备份加密。
- 不要把 Agent root 密码/SSH key 存在面板。

---

## 11. 网络与端口

| 端口 | 位置 | 用途 | 暴露 |
| --- | --- | --- | --- |
| 8443/tcp | 面板 | Web UI/API（现有） | 管理 IP |
| 9443/tcp | 面板 | Agent mTLS 接入 | 仅 Agent 网段 |
| 业务端口 | 节点 | VLESS/VMess/Trojan/SS/Hy2/TUIC/AnyTLS | 客户端 |
| 80/tcp | 面板 | ACME/跳转 | 公网 |
| 443/tcp,udp | 节点 | 常用业务端口 | 客户端 |

- Agent **出站**连接面板 9443；节点无需开放 Agent 入站。
- 如果面板在 CDN/反代后，Agent 端口应单独直连，不要走 CDN。
- 节点公网地址与订阅域名可不同：`nodes.public_host` + `settings.sub.host`。
- 多 IP 节点（例如 `.199`/`.203` 同机）仍视为**一个 Agent/一个节点**，不要重复注册。

---

## 12. UI/UX 改造

### 12.1 新页面

- 节点列表：名称、地区、在线、Agent/内核版本、最后心跳、入站数、在线用户、流量、证书到期。
- 节点详情：状态、revision、配置 hash、资源、命令历史、日志、测试。
- 全局概览：所有节点聚合 + 异常节点。

### 12.2 入站/客户端

- 新建入站：选择节点（默认当前节点）；节点不可用则禁止保存或标记草稿。
- 入站列表：按节点筛选；每行显示节点徽标。
- 批量创建客户端：选择多个节点上的入站；同一 `sub_token`。
- 订阅：可生成“全局订阅”或“指定节点订阅”；节点地址使用节点 `public_host`。
- 客户端编辑：增加节点时只能选该客户端已有节点之外的目标。

### 12.3 迁移体验

- 首次升级：自动创建 `local` 节点，现有入站全部归入；
- 单机模式 UI 与现在一致，不强迫选择节点；
- 新增“接入节点”向导：生成 token → 复制安装命令 → 等待上线。

---

## 13. 部署与运维

### 13.1 Agent 安装

```bash
curl -fsSL https://panel.example.com/agent/install.sh | sudo bash -s -- \
  --panel https://panel.example.com:9443 \
  --token <one-time-token> \
  --name hk-01 \
  --region hk
```

安装内容：

- `/usr/local/bin/orbit-agent`
- `/etc/orbit-agent/config.json`（panel URL、node name，0600）
- `/var/lib/orbit-agent/`（证书、状态、缓存）
- `orbit-agent.service`（systemd，`Restart=always`）
- 可选：`sing-box` 二进制和 `orbit` 用户

### 13.2 systemd

```ini
[Service]
User=orbit
ExecStart=/usr/local/bin/orbit-agent run --config /etc/orbit-agent/config.json
Restart=always
RestartSec=2
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/orbit-agent
```

### 13.3 升级

- Agent 自升级：面板下发签名 URL/哈希；Agent 下载到临时目录，校验，原子替换，重启自身；
- 失败自动回退旧二进制；
- 分批灰度：先 `canary` 标签节点，再全量；
- 面板与 Agent 协议版本兼容窗口至少 2 个 minor。

### 13.4 故障处理

| 故障 | 行为 |
| --- | --- |
| 面板宕机 | Agent 保留当前配置，sing-box 继续运行；统计 spool；重连 |
| Agent 宕机 | systemd 重启；sing-box 由 Agent 管理，重启期间节点短暂中断 |
| Agent 与面板断网 | 节点继续转发；配置不更新；面板标记 offline |
| 新配置 check 失败 | 不落盘，保持旧配置，面板显示错误 |
| 新配置启动失败 | 回滚 last-good，节点恢复；面板告警 |
| Agent 证书过期 | 无法连接；需重新 enroll 或提前续期告警 |
| 时钟漂移 | 统计按 sequence 去重，时间仅展示；告警 |

---

## 14. 兼容与迁移路径

### Phase 0：单机稳定（当前）

- 保留现有 `CoreManager` 本机路径；
- 补 `nodes` 表和 `inbounds.node_id` 默认值；
- 不改订阅 URL。

### Phase 1：本地 Agent（dogfood）

- 实现 Agent 和面板 AgentGateway；
- 让 `local` 节点通过 Agent 管理；
- 面板仍可直接管理本机作为 fallback；
- 验证配置下发、回滚、统计、日志。

### Phase 2：多节点 MVP

- 节点注册/心跳/证书；
- 节点级入站/客户端；
- 全局订阅；
- 节点列表/详情；
- 单节点故障隔离。

### Phase 3：生产增强

- 批量操作、灰度升级、drain、诊断包；
- 统计 spool/重放；
- 控制平面 HA（可选）；
- 节点自动扩缩/标签调度（可选）。

### 回滚策略

- 数据库迁移只加列/表，可回退；
- Agent 与旧面板不兼容时，Agent 拒绝连接并保留旧配置；
- 面板可强制将节点切回“本机直管”模式（仅 local）。

---

## 15. 测试策略

### 15.1 单元/契约

- Agent 协议 schema 校验；
- revision/command_id 幂等；
- 配置 check 失败回滚；
- stats sequence 去重；
- 证书 enroll/renew/revoke。

### 15.2 集成

- Docker Compose：1 panel + 3 agent + 3 sing-box；
- 每个 Agent 创建 VLESS/VMess/Trojan/SS/Hy2/TUIC/AnyTLS；
- 订阅包含所有节点，客户端逐节点可用；
- 面板停掉，节点继续转发；恢复后统计补齐；
- Agent 停掉，节点短暂中断后 systemd 恢复；
- 错误配置回滚；
- 证书过期/时间漂移。

### 15.3 压测

- 100 节点 × 5s 心跳/统计；
- 1000 客户端；
- 面板 SQLite 写入、心跳风暴、断线重连风暴；
- 观察 1C/1GB 面板的内存/CPU；必要时限流/批量写。

---

## 16. 监控与告警

必须有的告警：

- 节点离线 > 2 个心跳周期；
- Agent 证书 30 天内到期；
- 配置 revision 落后 > 5 分钟；
- 内核 stopped/error；
- 节点磁盘 < 10%；
- 面板 Agent 端口 5xx/连接失败率；
- 统计上报中断；
- 节点时钟偏差 > 5 分钟。

建议指标：

- `orbit_node_up`
- `orbit_agent_last_seen_seconds`
- `orbit_node_config_revision`
- `orbit_node_core_state`
- `orbit_node_online_users`
- `orbit_node_traffic_bytes_total`
- `orbit_agent_cert_expires_seconds`

---

## 17. 代码改动清单

新增：

```text
agent/
  bin/orbit-agent.mjs
  src/agent.mjs
  src/applier.mjs
  src/stats.mjs
  src/transport.mjs
  src/commands.mjs
src/agent/
  gateway.mjs
  registry.mjs
  commands.mjs
  stats-aggregator.mjs
public/assets/js/views/nodes.js
docs/MULTI_NODE_AGENT.md
```

修改：

- `src/store.mjs`：nodes/commands/metrics + `inbounds.node_id`；
- `src/service.mjs`：node 过滤、节点级操作；
- `src/server.mjs`：`/api/nodes/*`、`/agent/v1/*`；
- `public/assets/js/app.js`：节点路由/导航；
- `public/assets/js/views/inbounds.js`、`client-groups.js`：节点选择；
- `scripts/install.sh`、新增 `scripts/install-agent.sh`；
- `docs/API.md`、`docs/ARCHITECTURE.md`、`docs/DEPLOY.md`。

---

## 18. 工作量估算

以 1 名熟悉现有代码的开发者估算（不含长期运维）：

| 阶段 | 内容 | 估算 |
| --- | --- | --- |
| 设计/协议 | 本文细化、schema、评审 | 2–3 天 |
| Agent MVP | 注册、mTLS、心跳、配置应用、回滚 | 5–7 天 |
| 面板 Gateway | 连接管理、命令队列、节点 API | 4–6 天 |
| 数据模型/迁移 | nodes、node_id、兼容单机 | 2–3 天 |
| UI | 节点列表/详情、节点选择、全局订阅 | 4–6 天 |
| 统计聚合 | per-node stats、spool、去重 | 3–5 天 |
| 测试/压测 | 集成、故障、100 节点 | 4–6 天 |
| 文档/部署 | 安装脚本、升级、运维 | 2–3 天 |
| **合计** | MVP 可上线 | **约 4–6 周** |

生产级（灰度升级、HA、告警、审计完善）再加 2–4 周。

---

## 19. 关键决策（需要确认）

1. **Agent 语言**：Node.js 先做，还是直接 Go？
2. **传输**：HTTP/2 长连接 + 长轮询 fallback，是否接受？
3. **配置所有权**：面板全量生成（推荐），还是 Agent 本地生成？
4. **单机兼容**：`local` 节点是否必须走 Agent，还是保留本机直管 fallback？
5. **证书**：面板自建 Agent CA，还是复用现有 Let's Encrypt/ACME？
6. **统计**：面板离线时 Agent spool 时长/上限？
7. **节点分组/调度**：是否需要按标签自动选择节点，还是人工指定？
8. **控制平面 HA**：短期是否接受单面板单点？
9. **Agent 自动升级**：是否允许自动升级，还是只允许手动/灰度？
10. **端口**：Agent 控制端口用 9443 还是其他；是否允许自定义？

---

## 20. 结论

- 多节点不是“再开几个面板”，而是把**配置、统计、生命周期**从本机进程抽象成受控 Agent 协议。
- 推荐路线：**Control Plane 唯一事实源 + Node.js Agent + mTLS HTTP/2 + 全量配置 revision + 幂等命令 + 回滚**。
- 先做单机 `local` Agent 验证协议，再做多节点 UI/统计，最后做灰度和 HA。
- 当前代码可以平滑迁移：`node_id='local'` 默认值保证现有入站、客户端、订阅 token 不受影响。
- 最大风险不是协议，而是**统计一致性、离线行为、证书生命周期、配置回滚**；这四项必须在 MVP 前设计好。
