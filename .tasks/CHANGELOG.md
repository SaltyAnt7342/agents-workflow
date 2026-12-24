# 协同规范变更记录

> 只增不改。每条记录包含：版本、状态、会签方、变更类型、兼容性、验收、关联提交。
> 规范正文见 `DISPATCH_SPEC_V2_2.md`；历史版本见 `archive/`。

---

## 2026-12-19 · v2.2.4 · PATCH（Gemini Helium 接入、前代型号自动让位与 GPT-6.3-Astra 同步）

**状态：** 已落地（非破坏性路由升级与模型识别修复）
**性质：** PATCH（不改变 V2.1 预算/身份与 V2.2 R0/R1/R2 闸门机制，升级快速执行与仲裁模型）
**背景：**
1. Google 发布 **Gemini Helium**（`gemini-helium-low/medium/high/xhigh`，不含版本号），实时 `GetCascadeModelConfigData` 已将 `gemini-4-hydrogen-*` 标为 `The precursor to Helium for speed and efficiency`，并把 `Orchestrator (Neon)` / `Orchestrator (Carbon)` 描述更新为分流至 Helium；`Orchestrator (Argon)` 已从实时列表下线。
2. 原 `model-router.mjs` 正则要求 `gemini-<version>-<series>-<effort>` 格式，且无版本号模型代际号回落为 `0`，导致动态同步无法将 `g1-signer` / `decompose` / `auto` 从 `gemini-4-hydrogen-high`（代际 4）切换至 `gemini-helium-high`（代际 0）。
3. OpenAI/Codex 本地模型缓存 `~/.codex/models_cache.json` 中 **`gpt-6.3-astra`** 已上线（`priority: 1`），最新可见 Sol 仍为 `gpt-6.2-sol`（无 `6.3-sol`）。

### 变更内容
- **Helium 识别与前代让位（`model-router.mjs` + `sync-models.mjs`）**：
  - 兼容无版本号 `gemini-<series>-<effort>` 模型 ID 解析，补充 `helium` / `helium-{low,medium,high,xhigh}` 基准别名，保留 `hydrogen*` 显式调用。
  - 新增 `isPrecursorAntigravityEntry()` 识别 `precursor/predecessor to <X>` 标记；排序时在配额健康前提下让非前代模型优先，并给无版本号 `helium` 设置默认代际 `4.5`（不阻挡未来 `gemini-5-*` 自动晋级）。
  - `DEFAULT_ANTIGRAVITY_MODEL` 与快速执行角色离线兜底切至 `gemini-helium-high`；Codex `arbiter` 离线兜底切至 `gpt-6.3-astra`。
  - `MODEL_ROUTING.md` 的 Orchestrator 分流说明改为动态跟随 `g1Signer` 系列名（当前显示 `Helium 分流`），并新增「已探测前代模型」段落。
- **文档与规范同步**：更新 `dsh-dispatch/SKILL.md`、`antigravity-bridge/README.md`、`TEMPLATE.md`、`DISPATCH_SPEC_V2_2.md` 中的快速执行模型（Helium）与 Codex 仲裁/高难模型（`gpt-6.3-astra`）。

### 关联文件
- `antigravity-bridge/{model-router,sync-models,model-router.test,lib,antigravity-mcp-server,antigravity-dispatch}.mjs`
- `antigravity-bridge/README.md`、`.agents/skills/dsh-dispatch/SKILL.md`
- `.tasks/{DISPATCH_SPEC_V2_2,TEMPLATE,CHANGELOG,MODEL_ROUTING}.md`、`.tasks/MODEL_ROUTING.json`

---

## 2026-11-24 · v2.2.3 · PATCH（Gemini 4 Carbon 接入、Argon 退场替换与动态模型自适应路由）

**状态：** 已落地（非破坏性路由增强与动态自更新机制）
**性质：** PATCH（不改变 V2.1 预算/身份与 V2.2 R0/R1/R2 闸门机制，升级模型路由与自动化适配层）
**背景：**
1. Google 正式开放 **Gemini 4 Carbon**（`gemini-4-carbon-low/medium/high`，定位 `For your hardest, long-horizon tasks`）与 **Orchestrator (Carbon)**（`gemini-pro-orchestrator`），同时 `Gemini 4 Argon` 与 `Gemini 3.8 Flash` 在实时 RPC 中标记为 `Leaving Soon`（将于 2026-11-30 退场）。
2. 原桥接层采用静态别名字典，每次厂商发布新模型或退场旧模型都需人工改代码与文档，且 `orchestrator-argon` 曾指向错误的旧字符串 `gemini-pro-orchestrator-g1-pro`。

### 变更内容
- **Carbon 接入与 Argon 替换**：
  - 新增 `carbon` / `carbon-low` / `carbon-medium` / `carbon-high` 与 `orchestrator-carbon`（`gemini-pro-orchestrator`），并将默认 `orchestrator` 别名指向 `Orchestrator (Carbon)`。
  - G3 高危签署、架构终审与死锁仲裁升级为 `gemini-4-carbon-high`（需 `xhigh` 档时备选 `gemini-4-neon-xhigh`）；G1 维持 `gemini-4-hydrogen-high`，G2 维持 `gemini-4-neon-medium`，`≤3` 文件快速闭环维持 `Orchestrator (Neon)`（`gemini-pro-orchestrator-neon`）。
  - 旧别名 `argon` / `argon-*` / `orchestrator-argon`（以及显式传入的已退场 ID）自动平滑迁移至对应 Carbon 模型，防止 11 月 30 日退场后静默降级为 `flash`。
- **动态模型自适应引擎（`model-router.mjs` + `sync-models.mjs`）**：
  - 运行时实时查询 Antigravity `GetCascadeModelConfigData` 与 `~/.codex/models_cache.json`、DSH 配置，自动发现新发布模型、识别 `Leaving Soon` / 不可用模型并剔除冷备池（`claude-*`/`gpt-oss-*`）。
  - `antigravity_task` / `antigravity-dispatch.mjs` 与 `codex_task` / `codex-dispatch.mjs` 均新增语义 `role` 参数与 `model="auto"`，后续新模型发布无需手动修改提示词或别名表即可自动选用更优候选。
  - `sync-models.mjs` 自动生成并幂等更新 `.tasks/MODEL_ROUTING.{json,md}`、`.agents/skills/dsh-dispatch/SKILL.md` 的受控路由区块以及 DSH `subagent-codex` 模型配置，并在 MCP 桥启动及 `scripts/dispatch-maintain.sh status|check|sync-models` 时自动触发。

### 关联文件
- `antigravity-bridge/{model-router,sync-models,model-router.test}.mjs`
- `antigravity-bridge/{lib,antigravity-mcp-server,antigravity-dispatch,codex-lib,codex-mcp-server,codex-dispatch,dsh-mcp-server}.mjs`
- `scripts/dispatch-maintain.sh`、`.gitignore`、`antigravity-bridge/README.md`、`README.md`、`.agents/skills/dsh-dispatch/SKILL.md`
- `.tasks/{DISPATCH_SPEC_V2_2,DISPATCH_SPEC_A_TO_K,TEMPLATE,CHANGELOG,MODEL_ROUTING}.md`、`.tasks/MODEL_ROUTING.json`

---

## 2026-11-19 · v2.2.2 · PATCH（Antigravity Neon/Orchestrator(Neon) 与 Codex 6.2 路由升级）

**状态：** 已落地（非破坏性路由与桥接别名升级）
**性质：** PATCH（不改变 V2.1 预算/身份与 V2.2 R0/R1/R2 闸门机制，仅刷新 Antigravity 与 Codex 模型选型）
**背景：**
1. Google 发布 **Gemini 4 Neon**，Antigravity 内置 `Orchestrator` 拆分为 `Orchestrator (Neon)`（`gemini-pro-orchestrator-neon`）与 `Orchestrator (Argon)`（`gemini-pro-orchestrator-g1-pro`），同时 `Gemini 4 Carbon` 当前不可用（`Unavailable`）。
2. Codex 可用模型已升级至 **`gpt-6.2-sol`** / **`gpt-6.2-astra`**；`codex-lib.mjs` 默认值及规范文档同步从 `6.1-sol` / `6-astra` 迁至 `6.2` 系列。

### 变更内容
- **Antigravity 分工收敛**：`Gemini 4 Hydrogen (High)` 保留用于需求拆解、探索、写任务单与 G1 签署；本机 `≤3` 文件就地闭环升级为 `Orchestrator (Neon)`；`Gemini 4 Neon` 接管 G2 签署（`Medium`）与 G3 高危签署/架构终审/死锁仲裁（`High` / `XHigh`）；`Argon` 退居过渡备选；内置 Claude（`Opus 5.5` / `Sonnet 5.5`）继续仅作人工点名特批冷备。
- **桥接别名补全**：`antigravity-bridge/lib.mjs`（同步更新 `antigravity-mcp-server.mjs` 与 `antigravity-dispatch.mjs`）新增 `neon` / `neon-low` / `neon-medium` / `neon-high` / `neon-xhigh` 与 `orchestrator-neon` / `orchestrator-argon` 别名，并将默认 `orchestrator` 别名指向 `gemini-pro-orchestrator-neon`（经本机 `GetCascadeModelConfigData` RPC 实测确认）。
- **Codex 6.2 升级**：`antigravity-bridge/codex-lib.mjs` 将 `DEFAULT_MODEL` 升级为 `gpt-6.2-sol`、`ARBITER_MODEL` 升级为 `gpt-6.2-astra`；同步更新 `~/.dsh/profiles/desktop/cordis.patch.yml` 的 `subagent-codex` 模型与全部调度规范文档。

### 关联文件
- `antigravity-bridge/{lib,antigravity-mcp-server,antigravity-dispatch,codex-lib,codex-dispatch,codex-mcp-server}.mjs`
- `antigravity-bridge/codex-lib.test.mjs`、`antigravity-bridge/README.md`、`README.md`、`.agents/skills/dsh-dispatch/SKILL.md`
- `.tasks/{DISPATCH_SPEC_V2_2,DISPATCH_SPEC_A_TO_K,TEMPLATE,CHANGELOG}.md`
- `~/.dsh/profiles/desktop/cordis.patch.yml`

---

## 2026-11-13 · v2.2.1 · PATCH（模型调用标准与配额池路由升级）

**状态：** 已落地（非破坏性路由与桥接参数升级）
**性质：** PATCH（不改变 V2.1 预算/身份与 V2.2 R0/R1/R2 闸门机制，仅刷新模型选型与配额路由）
**背景：**
1. Google 发布 Gemini 4 系列：`Gemini 4 Hydrogen` 全面取代 `3.8 Flash`；Antigravity 新增 `Orchestrator (Argon)` 动态规划执行模式。
2. Antigravity 内置 Claude/GPT 周配额极少，`Argon` 为按周重置池；Codex（`gpt-6.1-sol` / `gpt-6-astra`）可承担更多高推理档（`high`/`xhigh`）写码与审查；DSH 侧 `deepseek-v4.1-flash` 综合表现优于 `V4-Pro`。

### 变更内容
- **Antigravity 路由**：`Gemini 3.8 Flash` 下线退场；拆单/探索/G1–G2 签署使用 `gemini-4-hydrogen-high` / `gemini-4-hydrogen-xhigh`；本机 `≤3` 文件小改用 `Orchestrator (Argon)` 或 `Hydrogen High` 就地闭环；`gemini-4-argon-high` 保留给 G3 高危终审；内置 Claude/GPT（如 `Opus 5.5`）移出常规流，仅作人工点名特批冷备。
- **Codex 升级双主力**：`codex-lib.mjs` / `codex-mcp-server.mjs` / `codex-dispatch.mjs` 新增 `reasoning_effort` 参数（默认 `high`，支持 `xhigh`），`gpt-6.1-sol` 与 `gpt-6-astra` 主动承担核心模块编码（`workspace-write`）及 R1/R2 深度审查与仲裁（`read-only`）。
- **DSH 收敛与配置修复**：DSH 执行平面统一为 `deepseek-v4.1-flash`（移除 `V4-Pro`）；修复 `~/.dsh/profiles/desktop/cordis.patch.yml` 中 `subagent-codex` 残留的 `gpt-5.6-sol` 为 `gpt-6.1-sol`。
- **桥接解锁**：`antigravity-bridge/lib.mjs` 与 `antigravity-mcp-server.mjs` 默认模型切换为 `gemini-4-hydrogen-high`，移除旧版三档枚举限制并支持 `hydrogen` / `hydrogen-xhigh` / `argon` / `orchestrator` 等别名映射。

### 关联文件
- `antigravity-bridge/{lib,antigravity-mcp-server,antigravity-dispatch,codex-lib,codex-mcp-server,codex-dispatch}.mjs`
- `antigravity-bridge/README.md`、`README.md`、`.agents/skills/dsh-dispatch/SKILL.md`
- `.tasks/{DISPATCH_SPEC_V2_2,DISPATCH_SPEC_A_TO_K,TEMPLATE,CHANGELOG}.md`
- `~/.dsh/profiles/desktop/cordis.patch.yml`

---

## 2026-11-07 · v2.2.0 · RATIFIED / LOCKED

**状态：** 三方会签锁定（Antigravity / Codex GPT-6.1 Sol / DSH）
**取代：** v2.1.0（`DISPATCH_SPEC_V2_1.md`，保留为历史基线）
**性质：** 规范性变更（执行前评审闸门 + 评审证据模型 + R2 签署分权）
**承接：** V2.1 的 `task_id` 身份、月度 50/30/80 预算、每笔请求前闸门、真实中断、冻结协议继续有效

### 为什么改

Codex 对 V2.1 的执行链做了工程级复核，确认“预算闸门”只约束了花多少钱，没有约束“谁在什么证据下批准动手”。缺口有五个：

1. 没有独立评审即可开工，作者可以自证自签。
2. 评审结论没有绑定代码基线、写作用域和 diff，旧 PASS 可被挪用到新改动。
3. R0 没有机器白名单校验，路径逃逸、越界写入只能靠自觉。
4. R2 由 Codex 起草后缺少非 Codex 的正式签署，存在同厂商自审。
5. R2 只有一次“总评”，没有区分“执行前方案批准”和“post-diff 终审”。

### 新增

- **B1 评审证据只读**：DSH 对 `.tasks/reviews/**` 始终只读；不得创建、修改、删除、重命名、暂存或提交评审证据。`SCHEMA.json` 作为规范文件仅通过修订流程变更。
- **B2 六元组 `RBT-6`**：`task_id`、`base_commit`、`scope_hash`、`plan_hash`、`diff_hash`、`reviewer_id`；任一字段变化即 `E_REVIEW_TUPLE_DRIFT`，按矩阵重新评审。
- **B3 R0 白名单与 `r0_check`**：默认拒绝、路径/符号链接/二进制/密钥校验、scope 哈希重算、门级只升不降；R0 PASS 只能由机器给出，任何 LLM 不得豁免。
- **M4 作者回避与签署分权**：`author_id` 不得担任 R1/R2；R2 由 Codex 起草，PASS 必须由非 Codex、非作者模型签署；无合格签署人则 `E_NO_ELIGIBLE_SIGNER`。
- **M5 R2 分阶段留证**：`R2-PLAN`（执行前方案审批）与 `R2-DIFF`（post-diff 终审）两份记录缺一不可；`R2-DIFF` 必须引用同一六元组的 `R2-PLAN`。
- **记录契约**：`.tasks/reviews/SCHEMA.json` 定义四类记录、六元组、哈希链、attestation 与不变量。
- **验收矩阵 V1–V16**：覆盖越界、漂移、作者自审、Codex 自签、缺阶段证据、门级下调、只读违规等。

### 修改

- 完成定义：V2.1 §11.4 的 PASS 追加“存在与当前六元组匹配的 R2-DIFF PASS”。
- 任务单：新增 `author_id`、`gate_class`、`base_commit`、`scope_manifest`、`plan`、`review` 段。
- 结果单：新增 `r0_check`、`r1_review_id`、`r2_plan_review_id`、`r2_diff_review_id`、`review_tuple` 字段。
- `CONSTITUTION.md`：新增评审闸门、作者回避、只读边界与完成定义。
- `README.md`：现行规范切到 V2.2，新增评审证据目录与状态说明。

### 不变

- 月度预算 ¥50 停单 / ¥30 应急 / ¥80 熔断，桌面长会话照常计入。
- `task_id` / `session_id` 解耦；`fresh=true` 继承计数；`max_steps` 为规范名。
- 每笔模型请求前判定；超时真实中断；压缩阈值与保留比例成对。
- 按上下文形状路由；`reasoningEffort` 无 `medium`；Codex 固定开销。

### 兼容性

> **P0 生效说明：** 本轮完成规范与配套文档定稿、会签及 Git 提交。P1 合入前执行人工门禁。机器自动化阻断自 P1 实现并通过验收后生效。

- **Bootstrap**：本提交是 V2.2 自身的定稿提交，以三方会签为批准依据，不套用尚未生效的 R0/R1/R2 记录；后续规范修改 MUST 走 V2.2 §14/§7。
- **非破坏性（预算/身份）**：不改变 `dsh_task` 的必填参数与账本字段；V2.1 的任务继续可读。
- **新增阻断（评审）**：G1–G3 写任务必须有 R2-PLAN 才能执行；P0 阶段由人工检查，P1 后由桥接/CI 强制。
- **P0 诚实标注**：本轮只完成规范、配套文档、Schema 与会签提交；`r0_check`、写保护、CI 门禁均未实现。
- **人工门禁**：P1 合入前由人逐项批准；不得宣称机器自动化阻断已生效。

### 验收

- 文档：本文件、`DISPATCH_SPEC_V2_2.md`、`README.md`、`TEMPLATE.md`、`CONSTITUTION.md` 的字段与规则一致。
- Schema：`.tasks/reviews/SCHEMA.json` 可被 JSON Schema Draft 2020-12 解析；R0/R1/R2-PLAN/R2-DIFF 样例均可通过；Codex 签 R2、R0 带 plan_hash、R2-DIFF 缺 plan 引用均被拒绝。
- 规范：V2.2 §12 的 V1–V16 为 P1 验收矩阵；P0 只做人工等价核对。
- 提交：仅 `.tasks/` 变更；提交信息 `docs(dispatch): ratify V2.2 pre-execution review-gate spec`。

### 文件

| 文件 | 变更 |
| :--- | :--- |
| `.tasks/DISPATCH_SPEC_V2_2.md` | 新增，ratified 正文 |
| `.tasks/DISPATCH_SPEC_V2_1.md` | 头部标记 superseded，保留历史 |
| `.tasks/CHANGELOG.md` | 新增，本记录 |
| `.tasks/README.md` | 更新现行规范、评审目录、状态与规则 |
| `.tasks/TEMPLATE.md` | 任务单/结果单新增评审字段 |
| `.tasks/CONSTITUTION.md` | 新增评审闸门、作者回避、只读与完成定义 |
| `.tasks/reviews/SCHEMA.json` | 新增，评审记录 Schema 与不变量 |

### 关联提交

- `docs(dispatch): ratify V2.2 pre-execution review-gate spec`（本次提交，仅 `.tasks/`）

---

## 2026-11-06 · v2.1.0 · RATIFIED / LOCKED

**状态：** 三方会签锁定（Antigravity / Codex GPT-6.1 Sol / DSH）
**取代：** v2.0（`DISPATCH_SPEC_V2.md`，保留为历史基线）
**性质：** 规范性变更（预算模型 + 身份模型 + 执行闸门）
**签署基线：** 2026-11-06 23:06，11 月 MTD ¥34.88 / 3,006 calls

### 为什么改

Codex 的工程级静态审查确认了 v2.0 的四个结构性缺口：

1. 月度预算没有覆盖桌面长会话，存在 ¥50/¥80 之外的“影子支出”。
2. `session_id` 同时承担执行上下文与预算身份，`fresh` 重开可以洗掉已消耗步数与金额。
3. `sdk-client.mjs` 超时只删除等待 Promise，后台继续跑；“每 10 步自检”会穿透 8 步上限；压缩只改 `thresholdRatio` 会触发 `config.ts` 加载校验崩溃。
4. “工作量百分比”不可执行且诱导凑比例；“谁写初版谁闭环”缺少熔断上限，可能无限自循环。

### 新增

- **A1 月度三段预算**：¥50 停单线 / ¥30 应急额度 / ¥80 绝对熔断线；桌面长会话、子代理、压缩、检索、fresh 重跑全部纳入；以 cost-meter `costCny` 为唯一结算源。
- **A2 身份解耦**：`task_id` 承载任务身份与累计预算，`session_id` 只承载执行上下文；任务账本 `.tasks/ledger/<task_id>.json`；`fresh=true` 继承计数；`fresh=true` + `session_id` 直接 `E_FRESH_SESSION_CONFLICT`；跨任务续跑 `E_SESSION_TASK_MISMATCH`。
- **A3 真实阻断**：`abortTask()` 写前记录 → 封 generation → SIGTERM/SIGKILL → 拒绝等待者 → 惰性重启；所有超时路径必须调用；当前 SDK 无 `session/cancel`，杀进程是唯一可证明中断。
- **A3 每笔请求前闸门**：每次 `step/start` O(1) 判定，禁止每 10 步抽样；运行时 `agent/pre-step` guard 为零穿透第一道，桥接判定为第二道。
- **A4 删除工作量百分比**：v2.0 §8 的 60% / 70% / 25% / 10% / 5% 全部废止；路由只看“任务上下文形状”。
- **A5 闭环熔断**：作者负责到跑通门禁，但触线即冻结现场（不回滚、不删文件），写 FAIL + 最小复现，交 Codex Astra/Antigravity 仲裁；冻结期间禁止原 `task_id` 再发请求。
- **验收矩阵 T1–T10**：fresh 继承、互斥、跨任务、100 步穿透、真实超时、压缩成对、月度 50/80、桌面计入、连续失败冻结。

### 修改

- 预算：`¥50/月 + ¥80 硬顶` → `¥50 停单 + ¥30 应急 + ¥80 熔断`（包含关系，不是叠加）。
- 闸门：`max_calls` 单一计数 → `max_steps` 为规范名，`max_calls` 仅兼容别名；两者不一致报 `E_BUDGET_CONFIG_CONFLICT`。
- 压缩：`thresholdRatio 0.8 / retainRatio 0.16` → `0.08 / 0.02`，必须成对；1M 窗口下约 80K 触发、18.7K 保留。
- 结果单：新增 `task_id`、`steps_used`、`cost_cny`、`ledger_version`、`abort_reason`。
- 桥接：`dsh_task` 新增 `task_id`（硬必填）、`fresh`、`max_steps`、`budget_cny`；`task_id` 缺失不再静默放行。

### 删除

- 所有“工作量/思考时间/现金/调用数百分比”配额。
- “每 10 步自检一次”的执行方式。
- 无 `task_id` 的兼容放行（fail closed）。
- “作者必须闭环”作为无限重试的理由。

### 兼容性

- **破坏性：** 旧 `dsh_task` 调用若不带 `task_id` 将失败；调用方必须在升级时补齐任务身份与上限。
- **保留：** 旧 `session_id` 仍可续跑，但必须同时给 `task_id`；`max_calls` 仍可用，但不得与 `max_steps` 冲突。
- **不追溯：** 签署前已发生费用不重算；2026-11 按过渡条款执行，2026-12-01 起完整月度池。
- **未合入 P0 的边界：** 规范已生效，但机器闸门未合入前不得宣称“已自动执行”；验收报告必须区分“规范要求”与“实测行为”。

### 验收

- 文档：本文件、`DISPATCH_SPEC_V2_1.md`、`README.md`、`TEMPLATE.md` 字段一致。
- 补丁：`.tasks/patches/compaction-basic.v2.1.patch.yml` 的 `retainRatio (0.02) < thresholdRatio (0.08)`，可被 `compaction-basic` 加载校验接受。
- 反向用例：只设 `thresholdRatio: 0.08` 必须报 `retainRatio (0.16) must be less than the resolved thresholdRatio (0.08)`。
- 代码闸门：T1–T10 由 §13 的 P0 补丁实现并回归；未实现项不得标记“已生效”。

### 文件

| 文件 | 变更 |
| :--- | :--- |
| `.tasks/DISPATCH_SPEC_V2_1.md` | 新增，ratified 正文 |
| `.tasks/DISPATCH_SPEC_V2.md` | 头部标记 superseded，保留历史 |
| `.tasks/CHANGELOG.md` | 新增，本记录 |
| `.tasks/README.md` | 更新现行规范、字段与续跑规则 |
| `.tasks/TEMPLATE.md` | 任务单/结果单新增 `task_id`、上限、实测字段 |
| `.tasks/patches/compaction-basic.v2.1.patch.yml` | 新增，压缩成对补丁 |

### 关联提交

- `docs(dispatch): ratify V2.1 budget-closure spec`（本次提交，仅 `.tasks/`）

---

## 2026-11-06 · v2.0.0 · SUPERSEDED

- 成本优先版：实测基线、按上下文形状路由、四闸门、默认不 resume、桥接改造方向。
- 状态：已被 v2.1.0 取代；正文保留在 `.tasks/DISPATCH_SPEC_V2.md`，不再作为执行依据。
- 已知缺口：桌面未纳入预算、`session_id` 承载预算身份、超时未真实中断、每 10 步自检、压缩比例未成对、工作量百分比、闭环无熔断。

---

## 2026-11-05 · v1.0 · ARCHIVED

- A–K 契约：路由、原位闭环、失败续跑、配额刀刃化、Codex 固定开销。
- 快照：`archive/DISPATCH_SPEC_A_TO_K.2026-11-05.md`。
- 状态：归档，不删；与 v2.x 冲突时以 v2.1 为准。

- 2026-12-24 2.2.1-local，本机按用户要求调整路径A/B、Astra路由、审查分级与统计。未重新会签，不影响原版身份、预算和门禁。原版保留在archive中。
