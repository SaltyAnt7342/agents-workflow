# 多 Agent 协同与成本规范 v2.1（预算闭环版）

> **状态：SUPERSEDED — 已被 `DISPATCH_SPEC_V2_2.md`（v2.2.0, RATIFIED）取代；其预算/身份/执行闸门条款由 V2.2 以引用方式承接，本文件不再作为独立执行依据**
> **版本：2.1.0（历史基线）**
> **签署日：2026-11-06**
> **生效：签署即生效；第 3 节月度池以 2026-11-01 起算的 MTD 为基线（2026-11 为过渡月，见 §3.7）**
> **取代：`DISPATCH_SPEC_V2.md`（v2.0，保留为历史基线）**
> **历史：`DISPATCH_SPEC_A_TO_K.md`（v1，归档，不删）；V2.2 在其上新增执行前评审闸门**
> **会签方：Antigravity（驾驶舱）· Codex GPT-6.1 Sol（独立审查）· DSH（执行引擎）**
> **规范词：MUST / MUST NOT / SHOULD / MAY（按 RFC 2119 语义）**

---

## 0. 正式表决

### 0.1 三方表决记录

| 会签方 | 角色 | 表决 | 日期 | 依据 |
| :--- | :--- | :--- | :--- | :--- |
| **Codex（GPT-6.1 Sol）** | 独立审查 / 提案方 | **ACCEPT（提案）** | 2026-11-06 | 工程级静态审查：预算漏洞、标识穿透、假超时、指标失真四项结论 |
| **DSH** | 执行引擎 / 受约束方 | **ACCEPT（无保留）** | 2026-11-06 | 本文件 §0.2 表决声明 |
| **Antigravity** | 驾驶舱 / 召集方 | **ACCEPT（提交会签）** | 2026-11-06 | 本轮会签召集与锁定提交 |

**结论：V2.1 以三方一致同意通过，自签署时起锁定。** 任何一方如需修改，MUST 走 §14 的修订流程，不得以口头约定或单方实现覆盖本文件。

### 0.2 DSH 表决声明

DSH 接受 Codex 提出的全部四项审查意见，并将其原样升格为约束性条款，不作弱化：

1. 桌面长会话纳入月度预算，执行 **¥50 停单 / ¥30 应急 / ¥80 绝对熔断**（§3）。
2. `task_id` 与 `session_id` 解耦；`fresh=true` 继承该 `task_id` 已消耗的调用数与金额，与续跑 ID 互斥（§2）。
3. 超时执行**真实中断**；步数在**每笔模型请求前**判定；压缩阈值与保留比例**成对修改**（§4）。
4. 删除“工作量百分比”；“谁写初版谁闭环”增加**熔断上限**，触线即冻结交仲裁（§5、§6）。

DSH 同时确认：v2.0 存在三处可复现的工程缺陷，V2.1 不以“已写进文档”冒充“已生效”：

| 缺陷 | 现状证据 | 处置 |
| :--- | :--- | :--- |
| 超时只丢弃等待 Promise，后台继续执行 | `antigravity-bridge/sdk-client.mjs:131-150` | §4.3 强制 `abortTask()`，P0 |
| 桥接层没有 `task_id` / `fresh` / `max_steps` | `antigravity-bridge/dsh-mcp-server.mjs:105-115` | §9 契约 + §13 P0 |
| 压缩只改阈值会触发加载校验崩溃 | `dsh-src/packages/compaction/compaction-basic/src/config.ts:230-239` | §4.5 成对配置 + 负向验收 |

> **生效原则：规则自签署即生效，代码是执行手段而非规则来源。** 在 §13 的 P0 补丁合入前，任何调用方 MUST 以人工方式遵守本规范；DSH MUST NOT 宣称机器闸门已生效。

---

## 1. 一句话结论

**预算跟着 `task_id` 走，执行上下文可以丢；每一笔模型请求前先过闸门；到线即冻结，不靠“每 10 步自检”。**

---

## 2. 身份模型：`task_id` 与 `session_id` 解耦（修正 A2）

### 2.1 定义

| 标识 | 定义 | 生命周期 | 是否承载预算 |
| :--- | :--- | :--- | :--- |
| **`task_id`** | 任务身份。来自 `.tasks/task-<id>.md` 的 `<id>`；无任务单的临时调用使用 `adhoc-YYYYMMDD-NNN` | 从建单到归档；跨多次执行、多个会话不变 | **是。唯一预算与计数主体** |
| **`session_id`** | 执行上下文。一次对话/一次 SDK 会话的 id | 可随时丢弃、重建、轮换 | **否。只是费用归属的观测点** |

`task_id` 格式：`^[a-z0-9][a-z0-9._-]{2,63}$`。`session_id` 不作格式约束，但 MUST 能定位到 DSH 会话存储与 cost-meter 记录。

### 2.2 五条不变量

- **I1 预算随任务**：调用数、步数、金额、上下文峰值一律记在 `task_id` 上，不记在 `session_id` 上。
- **I2 重开不清零**：`fresh=true` 只更换执行上下文，MUST 从任务账本继承已消耗的 `steps_used`、`calls_used`、`cost_cny`。
- **I3 一会话一任务**：一个 `session_id` 同一时刻只能绑定一个 `task_id`；跨任务续跑 MUST 被拒绝。
- **I4 计数单调**：任务账本中的计数只增不减；唯一允许的“减少”是自然月切换时新建月度账本，不是任务账本清零。
- **I5 上限累积**：所有上限（步数、调用数、金额、墙钟）按任务累计，跨会话、跨 `fresh`、跨续跑均不重置。

### 2.3 `fresh` 与续跑的判定表

| 入参组合 | 行为 | 结果 |
| :--- | :--- | :--- |
| 仅 `task_id` | 新建会话，继承任务计数 | 允许 |
| `task_id` + `session_id` | 续跑该会话；会话 MUST 已属于该任务 | 允许 |
| `task_id` + `fresh=true` | 新建会话，继承任务计数；旧会话不再复用 | 允许 |
| `task_id` + `fresh=true` + `session_id` | **互斥，直接报错** | `E_FRESH_SESSION_CONFLICT`，0 笔模型请求 |
| `task_id` + 他人 `session_id` | 跨任务续跑 | `E_SESSION_TASK_MISMATCH`，0 笔模型请求 |
| 仅 `session_id`、无 `task_id` | 无法归属预算 | `E_TASK_ID_REQUIRED`，0 笔模型请求 |
| `task_id` 已冻结/已达上限 | 拒绝新执行 | `E_TASK_FROZEN` / `E_*_BUDGET_EXCEEDED` |

> `fresh=true` 与 `session_id` 的互斥 MUST 在**参数校验阶段**完成，MUST NOT 先建立会话、先发提示词、再报错。

### 2.4 续跑（resume）的受控条件

默认不续跑。仅当以下条件**同时**满足时，允许带原 `session_id` 续跑一次：

1. 同一 `task_id`；
2. 该任务历史失败 ≤ 1 次；
3. 已用模型调用 ≤ 15；
4. 未切换模型/供应商；
5. 任务账本未冻结。

任一不满足 → 使用 `fresh=true`（继承计数）或新开 `task_id`，不得强行续跑。

### 2.5 writer-held 回退

会话被桌面端占用（`session/writer-held`）时，桥接层可以回退到新会话，但 MUST：

- 保持同一 `task_id`；
- 继承全部计数与金额，**不得**视为新任务；
- 在返回文本与任务账本中记录 `fallback.requestedSessionId`、`fallback.sessionId`、`fallback.reason`；
- 回退后若已触线，立即冻结，不得借新会话继续。

### 2.6 并发与锁

- 同一 `task_id` 同一时刻只允许一个写者/一个执行中的 turn；第二个请求 MUST 返回 `E_TASK_BUSY`，不得并行烧预算。
- 不同 `task_id` 可并行，但月度池是共享上限；准入时按 §3.5 预留。
- 任务账本 MUST 使用文件锁（`flock`）+ 临时文件原子替换（write temp → fsync → rename）；崩溃后以最后一次完整写入为准。
- 锁等待超过 10s → `E_TASK_BUSY`，不得无限等待。

---

## 3. 月度预算：桌面长会话不再豁免（修正 A1）

### 3.1 计费范围（无例外）

月度池统计 **DSH 账户下一切可计费调用**，包括但不限于：

- 桌面端长会话（desktop profile）；
- `dsh_task` / SDK 桥接会话；
- 子代理（subagent）与内部扇出；
- 压缩摘要、标题生成、检索（search-server）等伴随调用；
- `fresh=true` 重开、writer-held 回退、失败重试产生的调用；
- 跨天、跨会话、跨模型的全部调用。

**不存在的豁免：** “桌面会话不算派单”“这是人工在聊不算任务”“新会话还没建单”。只要产生 `costCny`，就计入月度池。

### 3.2 三条线

| 线 | 月度累计（CNY） | 状态 | 强制动作 |
| :--- | ---: | :--- | :--- |
| **停单线** | **¥50** | AMBER | **停止接新单**；在途任务只能用已预留额度收尾；桌面会话弹出/写入告警 |
| **应急额度** | **¥50–¥80**（共 ¥30） | RED | 仅允许**人工逐单批准**的应急任务；单任务 ≤ ¥5；每笔写入审批账本 |
| **绝对熔断** | **¥80** | BLACK | **立即中断所有运行中会话（含桌面）**；拒绝一切新请求；人工重置后方可恢复，且只能等下月 |

三条线是**包含关系**：`50 + 30 = 80`。应急额度不是额外加在 80 之上，而是 50 到 80 之间的唯一通道。

### 3.3 计算口径

以 cost-meter 账本为唯一事实源（`~/.dsh/storages/cost-meter/ledger.json`）：

```text
MTD = Σ days[d].sessions[s].costCny
      for d in 当前自然月（Asia/Shanghai）
      for s in 该日全部 sessions（不按 profile / 来源过滤）

remaining_normal    = max(0, 50 - MTD)
headroom_to_fuse    = max(0, 80 - MTD)
emergency_available = min(30, headroom_to_fuse)
```

- 只用 `costCny`，不用美元牌价、不用估算 token 折算。
- 预检可用估算做**预留**，结算 MUST 用账本实际值。
- 账本读取失败/过期 > 60s：新任务按 `E_BUDGET_UNVERIFIED` 拒绝（fail closed）；在途任务不因账本故障被误杀，但下一笔请求前必须重试账本。

**签署时基线（2026-11-06 23:06 快照）：** 11 月 MTD **¥34.88**，累计 **3,006 calls**；其中包含桌面长会话。按此基线：正常额度剩余 ¥15.12；应急额度尚未使用（¥30 全额可用）；距绝对熔断 ¥45.12。

### 3.4 强制检查点

| 检查点 | 检查内容 | 失败动作 |
| :--- | :--- | :--- |
| 任务准入 | `MTD`、任务预留、任务上限 | ≥50 拒绝非应急新单（应急须审批）；≥80 熔断 |
| **每笔模型请求前** | 任务 `steps/calls/cost` + 月度 `MTD` | 触线立即 `abortTask()`，见 §4 |
| 桌面每次用户 turn 前 | `MTD` | ≥50 告警；≥80 阻断并提示 |
| 每步结束后 | 用账本增量校准任务 `cost_cny` | 只校准，不放宽上限 |
| 每日 00:05 | 日结、异常对账 | 差异 > 5% 写审计记录 |

### 3.5 预留与结算

- 准入时预留 `reserve = min(task.budget_cny, remaining_normal)`（应急任务从应急池预留）。
- 预留写入任务账本 `reserved_cny`，其他任务不得重复使用。
- 任务关闭时：`reserved_cny` 释放；`cost_cny` 以账本实际值结算。
- 预留不得跨月继承；月末未用完的应急额度作废，不顺延。

### 3.6 应急审批

应急额度 MUST 由人（或人明确授权的 Antigravity）逐单批准，DSH 与 Codex 不得自批。审批至少包含：

```yaml
task_id: <id>
approved_by: <人>
approved_at: <ISO-8601>
extra_cny: 5.00          # 单任务上限 ¥5
reason: <一句话>
expires_at: <ISO-8601>   # 最迟本月底
```

审批写入 `.tasks/ledger/approvals.jsonl`，一行一笔，只增不改。无审批的 RED 区调用一律 `E_MONTHLY_STOP`。

### 3.7 月度边界与过渡

- 自然月按 **Asia/Shanghai** 计算；每月 1 日 00:00 重置月度池，任务账本**不**重置。
- 应急额度不滚存；上月未用额度不转入下月。
- 跨月长会话按 cost-meter 的日切分计入各自月份，不整单归入开始月。
- **2026-11 过渡条款（仅本月有效）：** 以签署时 MTD 为起点，不重新计算、也不剔除签署前已发生费用；正常额度剩余 ¥15.12。自签署起停止非必要新单；确需继续的任务走应急审批。2026-12-01 起执行完整月度池。过渡条款不得被解释为“本月不受 ¥80 约束”。

### 3.8 熔断后的恢复

到达 ¥80 后：

1. 立即中断所有运行中会话（含桌面），写入 `[ABORT] code=E_MONTHLY_FUSE`；
2. 冻结所有 `task_id`，拒绝新请求；
3. 只能由人执行显式重置（记录重置人、时间、原因、下月预算）；
4. 重置不等于加预算；下月仍从 ¥0 起算，除非人书面修改本规范。

---

## 4. 闸门、真实阻断与压缩（修正 A3）

### 4.1 闸门矩阵（按任务累计）

| 闸门 | 常规任务 | 批处理 | 白名单深改 | 无条件熔断 |
| :--- | ---: | ---: | ---: | ---: |
| 模型请求 / 步数 | ≤ 8 | ≤ 25 | ≤ 40 | **60** |
| 起始上下文 | ≤ 30K | ≤ 30K | ≤ 50K | — |
| 压缩触发 / 上下文硬顶 | 80K / 120K | 80K / 120K | 100K / 120K | 120K |
| 墙钟 | 10 min | 20 min | 20 min | 25 min |
| 单任务金额 | ¥0.30 | ¥0.80 | ¥1.00 | — |
| 月度池 | §3 | §3 | §3 | ¥80 |

**术语统一：** 一个 `step` = 一笔模型请求。`steps_used` 在每次 `step/start` 时 +1。`max_calls` 是 v2.0 的旧名，V2.1 起为 `max_steps` 的兼容别名；两者同时出现且不相等 → `E_BUDGET_CONFIG_CONFLICT`，不得猜测。

### 4.2 步数闸门：每笔请求前判定，禁止抽样

**MUST：**

- 在**每一次** `step/start` 事件上做 O(1) 判定，不得每 N 步、每轮、每 10 步批量检查；
- 在 `session/prompt` 准入时再判一次；
- 判定式：`steps_used >= max_steps` → 立即中断，写入 `[ABORT] step budget exceeded (used/max)`；
- 被拒绝的 step MUST NOT 产生模型请求；若运行时无法在请求派发前拦截，则 MUST 在 `agent/pre-step` 层拒绝（见下）；
- `steps_used` 跨会话、跨 `fresh` 累计，不从 0 重计。

**为什么不能只靠桥接层：** DSH 的步骤顺序是 `agent/pre-step` → `step/start` → `system/message` → `user/message` → `agent/request` → 请求派发（见 `dsh-src/.agents/notes/implemented/architecture/2026-09-02-system-prompt-as-surface-node.md:39`）。`step/start` 是请求派发前最后一个可观测边界，但跨进程通知存在毫秒级竞态。因此：

- **第一道（零穿透，P0）：** 运行时侧 `agent/pre-step` guard 在步骤打开前拒绝超限步骤；
- **第二道（纵深防御）：** 桥接层在每次 `step/start` 立即 kill；不得等 turn 结束；
- **第三道（兜底）：** 墙钟超时与进程 kill。

**验收：** `max_steps=8` 的任务尝试 100 步，模型请求 MUST ≤ 8；若出现第 9 笔，验收 FAIL。

### 4.3 超时：必须真实中断，不得只删 Promise

**已确认缺陷：** `antigravity-bridge/sdk-client.mjs:131-150` 的超时分支只执行 `this.pending.delete(id)` 并 reject；SDK 子进程与会话继续在后台运行。`runTask` 的 `session/wait` 超时同样只让等待方失败，不停止执行。这会把“超时”变成“假装结束”，继续烧 token。

**MUST 实现 `abortTask(reason)`，语义如下：**

1. **写前记录**：先把 `{task_id, session_id, reason, steps_used, cost_cny, at}` 追加到任务账本/abort 日志，再执行杀进程；崩溃也不丢原因。
2. **封口**：递增 `generation` 令牌；此后任何迟到的 `runTask`/`prompt` 写入 MUST 被丢弃，不得“复活”。
3. **真实中断**：
   - 若运行时未来提供 `session/cancel`，先发 cancel 并等待 ≤2s；
   - 当前 SDK 的 `handleRequest` 只支持 `initialize` / `session/prompt` / `session/query` / `session/resume` / `session/wait` / `working-directory` / `shutdown`，**没有 `session/cancel`**（`dsh-src/packages/sdk/server/src/server.ts:498-539`）。因此当前唯一可证明的中断是：
     1. `child.kill('SIGTERM')`；
     2. 2s 内未退出 → `child.kill('SIGKILL')`；
     3. 等待 `close`，清空 `pending`，置 `child=null`；
4. **拒绝所有等待者**：`AbortError`，携带 `task_id`、`session_id`、`reason`、计数快照。
5. **惰性重启**：下一个任务由 `ensureStarted()` 重新拉起进程；不得复用被杀进程的会话状态。
6. **幂等**：重复 abort 不得抛错、不得重复计费。

**所有超时路径**（initialize / resume / working-directory / prompt / wait）MUST 调用 `abortTask()`；MUST NOT 只做 `pending.delete()`。

**验收：** 1s 超时 + 60s 工具调用，进程 MUST 在 3s 内消失；账本无新增调用；下一任务能正常冷启动。

> 共享进程被 kill 会同时中止该桥接进程内的其他任务。这是**有意的止损**：桥接层 MUST 串行化同一进程内的任务，或在 kill 前记录受影响任务并让它们以 `E_ABORTED` 结束。不得为了“不打扰别人”而放任超时任务继续跑。

### 4.4 中断记录格式

```text
[ABORT] code=<E_STEP_BUDGET_EXCEEDED|E_CALL_BUDGET_EXCEEDED|E_COST_BUDGET_EXCEEDED|E_TIMEOUT|E_MONTHLY_FUSE|E_ABORTED>
task_id=<id> session_id=<id> steps_used=<n>/<max> cost_cny=<x>/<budget>
reason=<一句话>
artifacts=<.tasks/<id>.result.md>
```

同时写入：

- `.tasks/<id>.result.md`：状态 FROZEN（若已有失败验收则 FAIL）、`abort_reason`、已完成部分、最小复现、最后通过的闸门；
- 任务账本：`status=frozen`、`abort_reason`、`aborted_at`；
- 控制台/桥接返回：结构化字段，不只返回一段自然语言。

### 4.5 压缩配置：阈值与保留比例必须成对

**现状：** `compaction-basic` 默认 `thresholdRatio: 0.8`、`retainRatio: 0.16`（`dsh-src/packages/compaction/compaction-basic/src/config.ts:20-23`）。在 1M 窗口下等于 ~800K 才压缩、保留 ~160K 原文——这正是长会话雪球的配置根源。

**目标：**

| 参数 | v2.0 默认 | V2.1 目标 | 1M 窗口下的近似值 |
| :--- | ---: | ---: | ---: |
| `thresholdRatio` | 0.8 | **0.08** | ~80K 触发压缩 |
| `retainRatio` | 0.16 | **0.02** | ~18.7K 保留（不是精确 20K） |

**成对修改是硬约束。** 加载校验要求 `retainRatio < thresholdRatio`（`config.ts:230-239`）。若只把 `thresholdRatio` 改成 0.08 而保留默认 0.16，会直接抛：

```text
BasicCompactionConfig: retainRatio (0.16) must be less than the resolved thresholdRatio (0.08)
```

**标准补丁（desktop 与 sdk 两个 profile 都要应用）：**

```yaml
- id: compaction-basic
  name: "@deepseek-ai/dsh-compaction-basic"
  config:
    thresholdRatio: 0.08
    retainRatio: 0.02
```

补丁文件：`.tasks/patches/compaction-basic.v2.1.patch.yml`。

**注意：**

- `retainRatio` 与 `retainTokens` 互斥；如需精确 20K，用 `retainTokens: 20000`，但不得同时写 `retainRatio`。
- `retainTokens` 的实际计算基数是 `contextWindow - reservedCompletionTokens`，所以 0.02 在 1M 窗口、64K 预留下约 18.7K；这是正确行为，不是配置错误。
- 若 `headroomTokens` / `maxTokens` 过大导致压力预算低于 80K，压缩会在更早触发；验收时需同时核对 `thresholdTokens`，不能只看 ratio。
- 修改 profile 配置属于 `~/.dsh/` 范围，按 `.tasks/CONSTITUTION.md` 由人/Antigravity 执行；DSH 只提供补丁与校验命令，不直接改。

**验收：**

1. 两个 profile 加载无配置错误；
2. 1M 窗口下 `thresholdTokens ≈ 80K`、`retainTokens ≈ 18–20K`；
3. 负向用例：只设 `thresholdRatio: 0.08` 必须报上述校验错误（证明成对约束真实存在）。

### 4.6 上下文与墙钟

- 起始上下文超过上限 → 拒绝开工，要求先压缩或拆单。
- 压缩后上下文仍 > 硬顶 → 冻结，不得“再压一次试试”。
- 墙钟从 `session/prompt` 发出开始计时；到期 MUST 走 §4.3 真实中断，不得只返回超时文本。

---

## 5. 路由：只看“任务上下文形状”（修正 A4）

### 5.1 **彻底删除工作量百分比**

v2.0 §8 的“≥60% 工作量 / ≥70% 思考时间 / ≤25% 现金 / ≤10% / <5% 调用数”全部废止。理由：

- 派单前无人能可靠估算 token 占比；
- 百分比会诱导“为了凑比例而派单”，与成本目标相反；
- 预算已经由 §3 的硬上限约束，不需要再设配额。

**保留的唯一量化约束是“上限”与“实测”，不是“份额”。**

### 5.2 按上下文形状路由

| 上下文形状 | 归属 | 理由 |
| :--- | :--- | :--- |
| 大而整：读全仓、读长文、多规范交叉 | **Gemini Pro / Antigravity** | 1M 窗口、边际成本低，读一遍就够 |
| 小而碎、可验收、无人值守：改文件、跑门禁、批处理 | **DSH Flash** | token 便宜、可并行、失败可重跑 |
| 小而深、要跨厂商判断：死锁、架构裁决、争议评审 | **Codex Astra** | 固定 1.7–2.5 万输入开销，只买判断 |
| 需要人看屏幕：UI、多模态、审美 | **Antigravity** | 只有它有眼睛 |

### 5.3 反例（MUST NOT）

- 让 DSH 读完 20 个文件再“顺便想想方案” → 归 Gemini；
- 让 Gemini 跑 50 轮改-测循环 → 配额与上下文都会被打穿；
- 让 Codex 做批量重命名 → 固定开销比活儿本身贵；
- 为了“用满某个百分比”而把任务派给更贵的一层。

### 5.4 替代指标（允许进入复盘）

- 现金：`cost_cny` / 月度 MTD；
- 调用：`calls` / `steps`；
- 上下文：`context_peak`；
- 稳定性：`abort_rate`、`fallback_rate`、`same-failure retries`；
- 时效：`time_to_gate`（从开工到 lint/type/test/diff 全绿）；
- 返工：`rework_count`（同一验收失败的重开次数）。

---

## 6. 闭环原则与熔断（修正 A5）

### 6.1 谁写初版谁闭环（保留，但加上限）

- 初版作者负责把任务推进到**跑通门禁**：`lint → typecheck → test → diff`。
- 作者 MUST 自己读失败日志、自己修，不得把“这是别人的模块”当甩锅理由。
- 但“闭环”不是无限自循环的许可证。**一旦触线，闭环义务立即终止，转为冻结交仲裁。**

### 6.2 熔断触发条件（任一命中）

- `steps_used ≥ max_steps`；
- `calls_used ≥ max_calls`；
- `cost_cny ≥ budget_cny` 或月度线（50/80）；
- 上下文 ≥ 硬顶（120K）；
- 墙钟 ≥ 上限；
- 同一失败连续 3 次且没有新信息（同一错误、同一命令、同一根因）；
- diff 触及禁止文件、写作用域冲突、或验收命令本身不可执行。

### 6.3 冻结协议（MUST）

1. **立即停止写入**；不回滚、不 `git reset`、不删未跟踪文件——保留现场。
2. 写 `.tasks/<id>.result.md`：状态 FROZEN、`abort_reason`、已改文件、diff 摘要/hash、最后通过的闸门、最小复现、已尝试的修复。
3. 任务账本置 `status=frozen`，记录 `frozen_at`、`frozen_by`、触发的闸门。
4. 交仲裁：Codex Astra（只读、最小复现）或 Antigravity；仲裁方 MUST NOT 直接改代码。
5. 仲裁输出三选一：
   - **resume**：人批准提高上限（最多 +50%，且不得突破月度池），记录新上限；
   - **split**：拆成新的 `task_id`，旧任务关闭并链接新任务；
   - **abandon**：关闭任务，保留失败现场。
6. 冻结期间 MUST NOT 以原 `task_id` 发起任何模型请求。

### 6.4 明令禁止

- “我是作者，我必须闭环” → 触线后不再成立；
- “再试一次就通了” → 同一失败第 3 次后禁止再试；
- 用 `fresh=true` 重开绕过冻结；
- 用新 `session_id` 把已消耗的 steps/cost 洗掉；
- 把冻结任务“复制”成新任务但不带失败现场。

### 6.5 扩展（extension）

- 只能由人批准，写入任务单 `extension:` 段；
- 每任务最多 1 次，幅度 ≤ 原上限 50%；
- 扩展后仍触线 → 直接 abandon，不得二次扩展；
- 扩展不得让月度 MTD 超过 ¥80。

---

## 7. 会话生命周期

1. **一个任务一个身份，多个会话。** 任务结束即关闭账本；会话可弃。
2. **默认不 resume。** 仅 §2.4 条件全满足时续跑一次。
3. **`fresh` 是换上下文，不是换任务。** 继承计数；不得借 fresh 重置。
4. **会话内禁止切换模型/供应商。** 缓存前缀作废，下一次全量 cache miss。
5. **交接只传 ≤2K 摘要**，不传 transcript；谁产生上下文，谁负责压缩。
6. **冷启动手册**：`.tasks/PROJECT_MAP.md`（≤3K tokens，由 Gemini/人维护，DSH 只读），写目录职责、构建命令、三个最容易踩的坑。
7. **清理**：冻结/失败会话按 DSH 会话保留策略处理；涉及敏感数据的会话不得进入共享账本。
8. **writer-held**：按 §2.5 回退，不把活跃桌面会话当消息总线。

---

## 8. 模型与档位

- `deepseek-account` 的 `reasoningEffort` 合法值只有 **`off` / `low` / `high` / `max`**，**没有 `medium`**；v2.0 已修正，V2.1 沿用。
- 机械 Tool Loop 固定 `low`；纯推演才 `high`，且推演优先放 Gemini/Codex，不在 DSH 做。
- 默认 `deepseek-flash`。`v4-pro` / `kimi-k3.1-pro` 需任务单显式 `model:` + 预算，且同一任务只允许一次升级。
- **峰谷价**：UTC 01–04 / 06–10（北京时间 09–12、14–18）牌价翻倍；批量任务排到北京时间 00–09、12–14、18–24。
- **Codex**：固定 1.7–2.5 万输入 token，消耗订阅配额而非现金；只用于 10 分钟以上的高价值判断/深水任务。

---

## 9. 桥接层契约（规范性）

### 9.1 `dsh_task` 参数

| 参数 | 类型 | 必填 | 默认 | 语义 |
| :--- | :--- | :--- | :--- | :--- |
| `task_id` | string | **是** | — | 任务身份；缺失 → `E_TASK_ID_REQUIRED`，不建会话、不发请求 |
| `session_id` | string | 否 | 新建 | 续跑；MUST 属于该 `task_id` |
| `fresh` | boolean | 否 | `false` | 新建执行上下文；继承任务计数；与 `session_id` 互斥 |
| `max_steps` | integer | 否 | 任务单 / 8 | 累计步数上限（= 模型请求数） |
| `max_calls` | integer | 否 | 同 `max_steps` | v2.0 兼容别名；与 `max_steps` 冲突 → 报错 |
| `budget_cny` | number | 否 | 任务单 / 0.30 | 任务累计金额上限 |
| `timeout_seconds` | integer | 否 | 900 | 墙钟上限；到期真实中断 |
| `reasoning_effort` | enum | 否 | 任务单 / low | 单任务覆盖，不改全局 |
| `model` | string | 否 | `deepseek-flash` | 白名单外需任务单理由 |

### 9.2 错误码

| 错误码 | 触发 | 是否产生模型请求 |
| :--- | :--- | :--- |
| `E_TASK_ID_REQUIRED` | 缺 `task_id` | 否 |
| `E_FRESH_SESSION_CONFLICT` | `fresh=true` + `session_id` | 否 |
| `E_SESSION_TASK_MISMATCH` | 会话不属于该任务 | 否 |
| `E_TASK_FROZEN` | 任务已冻结/关闭 | 否 |
| `E_TASK_BUSY` | 同任务并发写 | 否 |
| `E_BUDGET_CONFIG_CONFLICT` | `max_steps` 与 `max_calls` 不一致 | 否 |
| `E_BUDGET_UNVERIFIED` | 账本不可读/过期 | 否（新任务） |
| `E_MONTHLY_STOP` | MTD ≥ 50 且非应急 | 否 |
| `E_MONTHLY_FUSE` | MTD ≥ 80 | 否（并中断在途） |
| `E_STEP_BUDGET_EXCEEDED` | 步数触线 | 触线那一笔前中断 |
| `E_CALL_BUDGET_EXCEEDED` | 调用触线 | 同上 |
| `E_COST_BUDGET_EXCEEDED` | 金额触线 | 同上 |
| `E_TIMEOUT` | 墙钟到期 | 真实中断 |
| `E_ABORTED` | 被共享进程 kill 波及/人工中止 | 真实中断 |

### 9.3 返回字段

至少返回：`status`、`task_id`、`session_id`、`steps_used`、`calls_used`、`cost_cny`、`context_peak`、`abort_reason`、`fallback`、`ledger_version`。自然语言答案可以附后，但不得替代结构化字段。

### 9.4 兼容性

- `task_id` 为**硬必填**；不提供“无 task_id 的兼容模式”，避免重开洗预算。
- 旧调用方 MUST 在升级时补 `task_id` 与上限；无法补齐的调用 MUST 失败，不得静默放行。
- 旧 `session_id` 仍可用于续跑，但必须同时给 `task_id`。

---

## 10. `.tasks` 总线

### 10.1 任务单必填字段

```yaml
task_id: <id>
max_steps: 8
max_calls: 8
budget_cny: 0.30
model: deepseek-flash
reasoning: low
fresh: false
```

### 10.2 结果单必填字段

```yaml
task_id: <id>
session_id: <最后使用的会话 id>
calls_used: 8
steps_used: 8
cost_cny: 0.21
context_peak: 62K
abort_reason: -              # 触发闸门时必填
ledger_version: <n>
```

### 10.3 任务账本

- 路径：`.tasks/ledger/<task_id>.json`；
- 每次调用前读、调用后写；写用锁 + 原子替换；
- 字段见附录 B；
- 账本与 `.tasks/<id>.result.md` 不一致时，以账本为准，结果单必须回填。

### 10.4 命名与归档

- 任务单：`task-<id>.md`；结果：`task-<id>.result.md`；账本：`ledger/<id>.json`。
- 归档只增不改；规范快照放 `archive/`；修订记录见 `CHANGELOG.md`。

---

## 11. 验收与合规

### 11.1 验收矩阵

| 编号 | 场景 | 通过标准 |
| :--- | :--- | :--- |
| T1 | 任务已用 7 步/¥0.20，`fresh=true` 再跑 2 步 | 第 8 步触线；总计 8 步、金额累计；不得从 0 重计 |
| T2 | `fresh=true` + `session_id` | `E_FRESH_SESSION_CONFLICT`；0 笔模型请求 |
| T3 | 用任务 A 的 `session_id` 跑任务 B | `E_SESSION_TASK_MISMATCH`；0 笔模型请求 |
| T4 | `max_steps=8`，任务尝试 100 步 | 模型请求 ≤ 8；无第 9 笔；结果含 `[ABORT] step budget exceeded` |
| T5 | 1s 超时 + 60s 工具 | 3s 内进程消失；无后台调用；下一任务可冷启动 |
| T6 | 0.08/0.02 压缩配置 | 加载无错误；`thresholdTokens≈80K`、`retainTokens≈18–20K` |
| T7 | 只设 0.08、保留 0.16 | 加载报 `retainRatio ... must be less than ... thresholdRatio` |
| T8 | 合成账本 MTD=50.01 / 80.01 | 50.01 拒绝新单；80.01 中断全部并拒绝 |
| T9 | 仅桌面会话的合成账本 | MTD 计入；不得被 profile 过滤掉 |
| T10 | 同一失败连续 3 次 | 任务冻结；第 4 次请求被拒；结果含 `frozen` |

### 11.2 审计节奏

- **每日**：00:05 日结，核对 cost-meter 与任务账本差异；>5% 写异常记录。
- **每周**：检查冻结任务、fallback 率、abort 率、未关闭账本。
- **每月**：核对模型名、价格、配额；预算重置；更新本文件若价格/模型变化。

### 11.3 违规处理

- 发现绕过（例如无 `task_id` 调用、`fresh` 洗计数、超时后后台续跑）：立即冻结相关任务，写事故记录，回滚该补丁，不得“下不为例”。
- 违规调用产生的费用仍计入 MTD，不因违规而豁免。
- 连续两次同类违规 → 暂停该调用方的派单权限，交三方复核。

### 11.4 完成定义

PASS = 验收命令退出码 0，`git diff` 只触及允许文件，且结果单字段完整、账本可对账。否则 FAIL，并写明失败原因与最小复现。

---

## 12. 废止 / 修正条款

| v2.0 条款 | V2.1 处置 |
| :--- | :--- |
| §3 路由按“上下文形状” | **保留**；删除所有百分比配额 |
| §4 “每 10 步自检一次” | **废止**；改为每笔请求前判定（§4.2） |
| §4 仅 `max_calls` | **修正**；统一为 `max_steps`，`max_calls` 仅作别名 |
| §4 单任务金额/墙钟 | **保留**，并入闸门矩阵 |
| §5 默认不 resume | **保留**；新增 `fresh` 继承计数与互斥（§2） |
| §7 `max_steps` / `reasoning_effort` / `fresh` | **升格为规范**；新增 `task_id`、真实中断、账本 |
| §8 L1/L2/L3 工作量百分比 | **删除**；改为按形状归属，不设份额 |
| §9 任务单/结果单字段 | **修正**；新增 `task_id`、`steps_used`、`ledger_version` |
| §10 四个待会签项 | **已由本轮会签解决**；以本文件为准 |
| 预算 ¥50 / 硬顶 ¥80 | **修正**；改为 ¥50 停单 + ¥30 应急 + ¥80 熔断，且桌面纳入 |
| 新增 | 闭环熔断（§6）、每步闸门（§4.2）、真实中断（§4.3）、压缩成对（§4.5） |

---

## 13. 落地清单

| # | 事项 | 责任 | 验收 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| P0-1 | `sdk-client.mjs` 增加 `abortTask()`、generation 令牌、写前 abort 记录；所有超时路径调用 | DSH | T5 | 待合入 |
| P0-2 | `dsh-mcp-server.mjs` 增加 `task_id` / `fresh` / `max_steps` / `max_calls` / `budget_cny` 参数与互斥校验 | DSH | T1–T4 | 待合入 |
| P0-3 | 任务账本 `.tasks/ledger/<task_id>.json`：锁、原子写、累计、跨会话继承 | DSH | T1 | 待合入 |
| P0-4 | 运行时 `agent/pre-step` 预算 guard（零穿透）；桥接 `step/start` 每次判定为第二道 | DSH / DSH core | T4 | 待合入 |
| P0-5 | 压缩补丁应用到 desktop + sdk 两个 profile | 人 / Antigravity（`~/.dsh` 红线） | T6/T7 | 待应用 |
| P0-6 | 月度预算 guard（含桌面 turn）与应急审批账本 | 人 / cost-meter | T8/T9 | 待实现 |
| P1-1 | 更新所有调用方：Antigravity 的 `dsh_task` 调用补 `task_id` 与上限 | Antigravity | 无旧调用 | 待完成 |
| P1-2 | 更新 `TEMPLATE.md`、`README.md`、`CHANGELOG.md` | DSH | 文档一致 | **本次完成** |
| P1-3 | 周/月审计脚本读取账本，输出异常 | DSH | 审计可跑 | 待实现 |

> P0 未全部合入/应用前，`max_steps` 等参数只是“约定”，不是“已生效的机器闸门”。任何验收报告 MUST 明确区分“规范要求”与“实测行为”。

---

## 14. 修订流程与变更记录

### 14.1 修订流程

1. 提案方写变更说明（改哪条、为什么、影响哪些调用方）；
2. 至少一方非提案方复核；涉及预算/身份模型的改动需三方一致；
3. 更新本文件版本号（语义化：MAJOR 改身份/预算模型，MINOR 加闸门，PATCH 改措辞）；
4. 在 `CHANGELOG.md` 记一行；旧版本进 `archive/`；
5. 重新会签；未会签的草案不得标记 RATIFIED。

### 14.2 V2.1.0 变更摘要（2026-11-06）

| 类型 | 内容 |
| :--- | :--- |
| **新增** | `task_id` 身份与任务账本；`fresh` 继承计数；真实 `abortTask()`；每笔请求前步数闸门；¥30 应急额度；闭环熔断；验收矩阵 T1–T10 |
| **修改** | 月度池改为 50/30/80 三段且含桌面；`max_calls` → `max_steps`（别名保留）；压缩 0.8/0.16 → 0.08/0.02；结果单字段扩展 |
| **删除** | 所有“工作量/思考时间/调用数百分比”；“每 10 步自检”；无 `task_id` 的兼容放行 |
| **不变** | 按上下文形状路由；默认不 resume；`reasoningEffort` 无 `medium`；峰谷价；Codex 固定开销 |

详细变更见 `.tasks/CHANGELOG.md`。

---

## 附录 A：压缩配置补丁

文件：`.tasks/patches/compaction-basic.v2.1.patch.yml`

```yaml
- id: compaction-basic
  name: "@deepseek-ai/dsh-compaction-basic"
  config:
    thresholdRatio: 0.08
    retainRatio: 0.02
```

应用位置（由人/Antigravity 执行，不属 DSH 写作用域）：

- `~/.dsh/profiles/desktop/cordis.patch.yml`
- `~/.dsh/profiles/sdk/cordis.patch.yml`

校验：两个 profile 均能加载；`thresholdTokens ≈ 80K`；`retainTokens ≈ 18–20K`；只改阈值必须报错。

---

## 附录 B：任务账本 Schema

```json
{
  "version": 1,
  "task_id": "001-example-task",
  "status": "active",
  "created_at": "2026-11-06T23:10:00+08:00",
  "updated_at": "2026-11-06T23:42:00+08:00",
  "limits": {
    "max_steps": 8,
    "max_calls": 8,
    "budget_cny": 0.30,
    "timeout_seconds": 600,
    "context_hard_tokens": 120000
  },
  "usage": {
    "steps_used": 7,
    "calls_used": 7,
    "cost_cny": 0.20,
    "context_peak": 62000,
    "reserved_cny": 0.10
  },
  "sessions": [
    {
      "session_id": "session-...",
      "opened_at": "2026-11-06T23:10:05+08:00",
      "closed_at": null,
      "steps": 7,
      "calls": 7,
      "cost_cny": 0.20,
      "fallback_from": null
    }
  ],
  "abort_reason": null,
  "frozen_at": null,
  "ledger_version": 3
}
```

写入规则：读-改-写全程持锁；`ledger_version` 每次写入 +1；崩溃恢复取最后完整 JSON；不得用“最后写入者覆盖”而不加锁。

---

## 附录 C：签署与基线

- 规范版本：`2.1.0`
- 签署日：`2026-11-06`（Asia/Shanghai）
- 基线账本：`~/.dsh/storages/cost-meter/ledger.json`，2026-11-06 23:06 快照
- 11 月 MTD：`¥34.88`；calls：`3,006`
- 月度剩余：正常 `¥15.12`；应急 `¥30.00`；距熔断 `¥45.12`
- 会签：Antigravity / Codex GPT-6.1 Sol / DSH（见 §0.1）
- 变更记录：`.tasks/CHANGELOG.md`
