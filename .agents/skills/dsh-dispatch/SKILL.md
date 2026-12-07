---
name: dsh-dispatch
description: 用 .tasks/ 文件总线和 dsh_task 在 Antigravity 与 DSH 之间派单协作。适用于多文件重构、批量修改、全仓/长文分析、需要跑测试闭环的编码任务，以及 Antigravity 调用 DSH、DSH 接单执行、卡住时升级模型、跨厂商评审、清理任务队列。触发词：派单、dispatch、dsh_task、.tasks、多 agent、批量重构、外包给 DSH、Antigravity 调 DSH、写任务单。
---

# DSH 派单协作（双平面 + 文件总线）

## 0. 先判断要不要用

- `≤3` 个文件、边界清晰的代码修改，或需要浏览器/UI 多模态验证 → **直接在 Antigravity（`Orchestrator (Neon)` 或 `Gemini 4 Hydrogen High`）就地闭环**，不要走派单。
- 多文件、可并行、要跑测试闭环、超长文档、或需跨厂商 R1/R2 评审 → 走本流程。

## 1. 先确认你是谁

- **Antigravity（驾驶舱 / 签署方）**：拆需求、写任务单、归档 `.tasks/reviews/`、独立签署 `R2`。不在对话里贴大段源码；G1 签署用 `Gemini 4 Hydrogen (High)`，G2 用 `Gemini 4 Neon (Medium)`，G3 高危终审/仲裁用 `Gemini 4 Carbon (High)`（取代即将退场的 `Argon`；需 `xhigh` 时可退回 `Gemini 4 Neon (XHigh)`）。
- **DSH（高吞吐执行引擎，统一 `deepseek-v4.1-flash`）**：读任务单、在允许白名单/worktree 内改代码、跑确定性门禁、写结果文件。不重复规划，不并发调用 `dsh_task`；Codex 写码时负责跑门禁并起草 R1/R2。
- **Codex（攻坚写码 + 主力审查官，`gpt-6.2-sol` / `gpt-6.2-astra`，`reasoning_effort=high/xhigh`）**：主动承担高难模块写码（`workspace-write`）、R1/R2 深度审查与死锁仲裁（`read-only`）。

## 2. 五步流程

1. Antigravity 按 `.tasks/TEMPLATE.md` 写 `.tasks/task-<id>.md`，完成 R0/R1/R2-PLAN 前置评审。
2. 常规/批量任务调 `dsh_task`；复杂业务逻辑、跨模块核心重构或深水算法直接调 `codex_task`（`workspace-write`, `high/xhigh`, 或 `role="coding"`）或 `codex-dispatch.mjs --write` 在 worktree 内完成实现。
3. DSH 先读 `.tasks/CONSTITUTION.md`，改代码（或合入 Codex patch）并跑确定性门禁，把结果写到 `.tasks/task-<id>.result.md`；始终只读 `.tasks/reviews/**`。
4. 评审分权（M4 作者回避，**0 消耗内置 Claude/GPT**）：
   - **路径 A（DSH 写代码）**：Codex（`role="review"` / `gpt-6.2-sol` / `gpt-6.2-astra`，`high/xhigh`）做 R1 评审并起草 R2；Antigravity（G1 `gemini-4-hydrogen-high` / G2 `gemini-4-neon-medium` / G3 `gemini-4-carbon-high`，备选 `gemini-4-neon-high`）独立核验并签 PASS。
   - **路径 B（Codex 写代码）**：DSH（`deepseek-v4.1-flash`，`high`）跑门禁并起草 R2；Antigravity（G1 `gemini-4-hydrogen-high` / G2 `gemini-4-neon-medium` / G3 `gemini-4-carbon-high`，备选 `gemini-4-neon-high`）独立核验并签 PASS。
5. 通过 → 归档；失败 → 带原 `session_id` / `threadId` 续跑一次；仍不收敛 → 按 §5 升级。

## 3. 任务单必须有四件事

目标、验收命令、允许改动的文件白名单、禁止触碰的范围。**不贴大段源码**——DSH/Codex 自己会读。

## 4. 路由（按任务形状，不按等级）

<!-- AUTO_MODEL_ROUTING:START -->
### 自动同步路由快照（由 `sync-models.mjs` 自动维护，勿手改此区块）

- **Antigravity**：拆单/G1=`gemini-4-hydrogen-high` ｜ 就地闭环(≤3文件)=`gemini-pro-orchestrator-neon` ｜ 复杂长程编排=`gemini-pro-orchestrator` ｜ G2=`gemini-4-neon-medium` ｜ G3/终审/仲裁=`gemini-4-carbon-high`
- **DSH**：全线执行/门禁=`deepseek-v4.1-flash`（`deepseek-flash`） ｜ 1M长文档=`kimi-k3.1-pro`
- **Codex**：主力编码/R1-R2=`gpt-6.2-sol`（`high`） ｜ 死锁仲裁=`gpt-6.2-astra`（`xhigh`）
- **动态调用**：`antigravity_task` 支持 `role`（`g1-signer` / `g2-signer` / `g3-signer` / `orchestrator` / `orchestrator-neon`），`codex_task` 支持 `role`（`coding` / `arbiter`）与 `model: "auto"`，退场模型（如 `argon`）会自动路由至最优替代。
<!-- AUTO_MODEL_ROUTING:END -->

| 任务形状 | 谁 |
| --- | --- |
| 就地闭环（`≤3` 文件、边界清晰、UI/浏览器多模态） | Antigravity（`Orchestrator (Neon)` 或 `gemini-4-hydrogen-high`）；超长程复杂闭环用 `Orchestrator (Carbon)`（`gemini-pro-orchestrator`） |
| 需求拆解、仓库探索、写任务单、归档评审证据 | Antigravity（`gemini-4-hydrogen-high`） |
| 全仓扫描、批量单测、常规业务模块、跑确定性门禁 | DSH 全线统一 **`deepseek-v4.1-flash`**（账号池 `deepseek-flash`，工具循环 `reasoning: low`） |
| 1M 长文档综合 | DSH（`kimi-k3.1-pro`）或 Antigravity（`gemini-4-carbon-high` / `gemini-4-hydrogen-high` / 强逻辑对齐用 `gemini-4-neon-medium`） |
| 复杂业务逻辑、跨模块重构、深水算法（主动下场写码） | Codex（`role="coding"` / `gpt-6.2-sol` / `gpt-6.2-astra`，`reasoning_effort=high/xhigh`，`--write` / `workspace-write`） |
| R1 同行评审 & R2 报告起草（Drafter） | 主力 Codex（`role="review"` / `gpt-6.2-sol` / `gpt-6.2-astra`，`high/xhigh`）；Codex 为作者时改由 DSH（`deepseek-v4.1-flash`，`high`） |
| R2 正式签署（Signer，非 Codex、非作者） | G1：`google/gemini-4-hydrogen-high`；G2：`google/gemini-4-neon-medium`；G3：**`google/gemini-4-carbon-high`**（取代 Argon；需 `xhigh` 时可选 `gemini-4-neon-xhigh`；内置 `claude-opus-5-5-high` / `sonnet-5-5-high` 仅限人工点名特批冷备） |
| 卡死仲裁 | `codex_task` 调 `role="arbiter"`（**`gpt-6.2-astra`**，`high/xhigh`，`<3K` 最小复现，`read-only`）或 Antigravity `role="arbiter"`（**`gemini-4-carbon-high`** / `gemini-4-neon-xhigh`） |

## 4.5 Codex（GPT-6.2 Sol / Astra）怎么调

Codex CLI 不在 PATH 上，桥已经封装好：

- **DSH 侧（会改文件的核心编码/夜班）**
  `node antigravity-bridge/codex-dispatch.mjs --write --reasoning=high --cwd=<repo> --timeout=900 "<任务>"`
  高难逻辑加 `--model=gpt-6.2-astra --reasoning=xhigh`；产出在 worktree 落盘后由 DSH 跑确定性门禁并写 `.result.md`。
- **Antigravity 侧（写码 / R1 & R2 审查 / 仲裁）**
  调 MCP 工具 `codex_task`：`model` 选 `gpt-6.2-sol` 或 `gpt-6.2-astra`，`reasoning_effort` 设为 `high` 或 `xhigh`；审查/仲裁用 `sandbox=read-only`（只给最小复现或 diff 路径），直接改代码用 `sandbox=workspace-write`（仅限独立 worktree）。
- **模型分工**：`gpt-6.2-sol` 是主力（复杂重构、深水实现、R1/R2 深度审查）；`gpt-6.2-astra` 主攻高难推理实现、硬骨头审查与死锁仲裁。
- **成本提醒**：每次调用固定加载约 1.7–2.5 万输入 token（用户规则/上下文），不要拿它做琐碎小改。
- **续跑**：失败时用返回的 `threadId`：`--resume=<id>` 或 `codex_task` 的 `resume` 参数。

## 5. 失败升级阶梯（必须逐级）

1. 先跑确定性门禁：`lint → typecheck → test → diff`，不要先换模型。
2. 同一模型带 `session_id` / `threadId` 重试一次。
3. DSH `deepseek-v4.1-flash` 仍不收敛 → 升级 Codex（`gpt-6.2-sol` / `gpt-6.2-astra`，`reasoning_effort=high/xhigh`）接管修复或给出最小复现破局方案。
4. 顶配只做**判断**：给 `<3K` 最小复现，让 `gpt-6.2-astra`（`xhigh`）或 `gemini-4-neon-high`（`xhigh`）出方案，再交回执行端落地。

## 6. 硬规则

- 单次 `dsh_task` 控制在 **10 分钟**内；长任务拆单。
- 并发只在 DSH 内部用 workflow/subagent 做；不要从 Antigravity 连发多个 `dsh_task`。
- 同一文件同一时刻只有一个写者；评审方只读。
- 生成者不自评；评审必须换厂商。
- 机械活 `reasoningEffort` 用 low/medium；只有架构推演才 high。

## 7. 会话被占用（writer-held）

向桌面端正开着的会话注入会得到 `session/writer-held`。桥会自动换新会话，返回文本以 `[bridge] …` 开头并给出新 session id——用那个 id 续跑，或继续用 `.tasks/` 交接。**不要把活跃会话当消息总线。**

## 8. 维护（每周 / 每月）

- 每周：`scripts/dispatch-maintain.sh status` 看队列并自动刷新 `.tasks/MODEL_ROUTING.{json,md}`，`archive` 归档 14 天前的任务，`scripts/backup.sh` 提交备份。
- 自动适应：MCP 桥与 `scripts/dispatch-maintain.sh sync-models` 会读取实时 `GetCascadeModelConfigData` 与 `~/.codex/models_cache.json`，新模型上线或旧模型退场时自动更新路由快照；也可查阅 `.tasks/MODEL_ROUTING.md`。

## 9. 交付前自检

- [ ] 任务单四件事齐全
- [ ] prompt 里没有大段源码
- [ ] 单任务 < 10 分钟
- [ ] 先跑了确定性门禁
- [ ] 写作用域无重叠
- [ ] 评审者与生成者不同厂商
- [ ] 调 Codex 时只给最小上下文/最小复现
