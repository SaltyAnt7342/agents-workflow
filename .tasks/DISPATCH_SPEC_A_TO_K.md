# Antigravity × DSH × Codex 终版协同与派单规范 (Contract A ~ K)

> **同步来源**：Antigravity (`da21920a-b3ac-4eeb-a954-c076c92630fa`)  
> **目标会话**：DSH (`session-2e3a03ac-bc66-4730-b426-d7e2148af073`)  
> **状态**：Gemini 3.8 Flash 初稿 + DSH 桥接纠偏 (A~G) + Gemini 4 Argon 终审补丁 (H~K) 已全部锁定。

---

## 一、 核心架构：双平面 + 文件系统总线

1. **两种货币原则**：
   - **订阅配额（Antigravity Pro / Codex Plus）**：边际现金成本为 `¥0`，瓶颈在 3~5 小时滑动窗口与周配额上限（冷却时间成本高）。只买“人类在环交互”、“跨厂商盲区互审”与“小于 3K Token 的最小复现决策”。
   - **账号池 / API（DSH -> DeepSeek / Kimi / GLM）**：吞吐与并发池，承担所有文件读写、测试循环、全仓扇出与重度代码生成。
2. **双平面 + Codex 三角解耦**：
   - **交互平面（人在环 / 签署方）**：Antigravity（`Gemini 4 Hydrogen` 负责需求拆解、探索与 G1 签署；`Orchestrator (Neon)` 负责 `≤3` 文件快速闭环；`Orchestrator (Carbon)` 负责复杂长程闭环；`Gemini 4 Neon` 负责 G2 签署与 `xhigh` 深推理；`Gemini 4 Carbon` 正式取代即将退场的 `Argon`，负责 G3 高危签署、架构终审与死锁仲裁；内置 Claude/GPT 周配额极少，仅作人工点名特批冷备）。
   - **高吞吐执行平面（无头 / 门禁）**：DSH 全线统一 `deepseek-v4.1-flash`（账号池 `deepseek-flash`，移除 `V4-Pro`）负责全仓扇出、批量/常规模块实现与确定性门禁；`Kimi K3.1 Pro` 负责 1M 超长文档综合。
   - **攻坚与深审平面（Codex）**：`codex_task` / `codex-dispatch.mjs`（`GPT-6.2 Sol` / `GPT-6.2 Astra`，`reasoning_effort=high/xhigh`，支持 `role="coding"|"arbiter"` 与 `model="auto"` 动态选优）主动承担复杂核心模块编码（`workspace-write`）、R1/R2 深度审查与死锁仲裁（`read-only`）。
   - **总线**：统一走本地文件系统 `.tasks/`，严禁跨工具在对话框内大段复制粘贴代码；实时模型路由快照由 `sync-models.mjs` 自动维护在 `.tasks/MODEL_ROUTING.{json,md}`。

---

## 二、 模型能力分档与路由表

| 任务形状 | 派发目标 | 模型档位 | 核心约束 |
| :--- | :--- | :--- | :--- |
| `≤3` 文件、边界清晰、UI/浏览器多模态 | Antigravity 就地闭环 | `Orchestrator (Neon)` / `Gemini 4 Hydrogen (High)`；复杂长程用 `Orchestrator (Carbon)` | 直接就地完成，免去流水线固定开销 |
| 需求拆解、仓库探索、编写任务单 | Antigravity | `Gemini 4 Hydrogen (High)`（`role="decompose"`） | 只产出 `.tasks/<id>.md`，不在对话中大段写业务代码 |
| 广而浅、彼此独立（全仓扫描/单测骨架/日志） | DSH 内部 workflow 扇出 | `deepseek-v4.1-flash` (`reasoning: low`) | 在 DSH 内部并发扇出，严禁从 Antigravity 连发多个 `dsh_task` |
| 核心业务模块、常规多文件闭环 | DSH 闭环执行 | `deepseek-v4.1-flash` | 原地 worktree 改代码 + 跑本地确定性门禁 + 写 `.result.md` |
| 1M 级长文档 / 多规范交叉提炼 | DSH / Antigravity | `Kimi K3.1 Pro` / `Gemini 4 Carbon (High)` / `Gemini 4 Hydrogen (High)`（强逻辑对齐用 `Gemini 4 Neon (Medium)`） | 提炼为精简接口契约落盘 |
| 窄而深、复杂算法、核心模块攻坚 / 夜班任务 | Codex (`codex_task` / `codex-dispatch.mjs --write`) | `role="coding"`（当前 `GPT-6.2 Sol` / `GPT-6.2 Astra`，`high`/`xhigh`） | 在独立 worktree 产出 diff，再交由 DSH 跑确定性门禁 |
| R1 评审 & R2 起草（Drafter） | Codex / DSH | 主力 `GPT-6.2 Sol` / `GPT-6.2 Astra` (`high`/`xhigh`)；Codex 为作者时改由 DSH `deepseek-v4.1-flash` (`high`) | 生成者不自评；只读 `git diff` + 测试证据 |
| R2 正式签署（Signer，非 Codex、非作者） | Antigravity | G1：`Gemini 4 Hydrogen (High)`；G2：`Gemini 4 Neon (Medium)`；G3：`Gemini 4 Carbon (High)`（备选 `Gemini 4 Neon (XHigh)`） | 零消耗内置 Claude/GPT（仅保留 `Opus 5.5` / `Sonnet 5.5` 作人工特批冷备） |
| 连续报错死锁 / 高危架构决策 | Codex / Antigravity | `GPT-6.2 Astra` (`high`/`xhigh`) / `Gemini 4 Carbon (High)`（`xhigh` 备选 `Gemini 4 Neon (XHigh)`） | 强制前置跑过 lint/typecheck；只喂 `<3K` 最小复现做判断 |

---

## 三、 完整派单与执行契约（A ~ K）

### 基础桥接契约（DSH 制定 A ~ G）
* **A. 纯净派单**：Antigravity 只写 `.tasks/<id>.md`（包含：目标、验收命令、允许改动的文件白名单、禁止触碰范围），不贴大段源码。
* **B. 原位闭环**：`dsh_task` 读取 `.tasks/<id>.md`，执行修改并运行确定性验收命令（`lint` / `typecheck` / `test`），将 diff 摘要与错误日志写入 `.tasks/<id>.result.md`，MCP 桥最终只返回 `PASS/FAIL + 一句话摘要`。
* **C. 落盘归属**：代码写入归 DSH，Antigravity 不重复改写，只供人类配合 `git diff` 审阅（例外：UI/浏览器调试/多模态截图归 Antigravity）。
* **D. 超时与续跑**：单次 `dsh_task` 粒度严格压在 **10 分钟内**，显式传 `timeout_seconds`；失败时携带原 `session_id` 增量续跑，不盲目重开新会话。
* **E. 批量内敛**：批量任务一律在 DSH 内部用 workflow/subagent 扇出，绝不从 Antigravity 并发调用阻塞式 `dsh_task`。
* **F. Codex 夜班化**：不把 Codex 当纯被动冷备，而是从 DSH 用 `codex exec` 无头跑夜班/重活，产出 diff 落盘，次日人审。
* **G. 配额刀刃化**：Antigravity 的 5 小时/周配额只买判断与交互；跑单测、读日志、改文件的机械循环全部交由 DSH；`Gemini 4 Neon` 不做琐碎修补。

### 防崩工程补丁（Gemini 4 Argon 补充 H ~ K）
* **H. Git Worktree 物理隔离槽（防脏写与 `.git/index.lock` 踩踏）**：
  - 凡涉及修改代码或运行构建的 DSH / `codex exec` 任务，**严禁直接裸写主工作树（Main Worktree）**。
  - 接单第一步执行 `git worktree add -b task/<id> .worktrees/<id> HEAD`（若无需分支也可使用独立 worktree），在 `.worktrees/<id>` 内独立改代码、跑编译与单测。
  - 验收 `PASS` 后产出 `.tasks/<id>.patch` 或由主工作区执行 `git merge --ff-only task/<id>`，彻底杜绝编译缓存（`dist/target`）覆盖、Git 索引锁冲突以及失败回滚误删用户在 IDE 中未保存的 UI 改动。
* **I. 水位线增量落盘 + 非交互硬超时（防超时黑盒与僵尸进程锁死）**：
  - **阶段水位线**：DSH 不得等到全部跑完才创建 `.tasks/<id>.result.md`，必须在每个阶段先 `append` 状态行（`[STAGE 1: WORKTREE & DIFF APPLIED]` $\rightarrow$ `[STAGE 2: RUNNING DETERMINISTIC GATES]` $\rightarrow$ `[STAGE 3: PASS/FAIL]`），确保即使触发超时切断也有据可查。
  - **测试命令硬包裹**：所有验收命令强制包裹为 `CI=true timeout 120s <cmd>`，防止 `jest`/`vitest` 等进入交互式 Watch 模式挂死底层常驻进程。
* **J. 思考档位（`reasoningEffort`）动静分离（防登录态频控与高延迟）**：
  - 当前 `DSH_PROVIDER=deepseek-account` 环境下，在执行“读文件 $\rightarrow$ 改代码 $\rightarrow$ 跑单测”的机械 Tool Loop 时，将 `reasoningEffort` 降为 `low` 或 `medium`，避免每次工具调用前输出数千字 CoT 导致单轮耗时飙升及触发账号风控；仅在不调工具的纯架构方案推演时开启 `high`。
* **K. 双层契约锁（静态 `.tasks/CONSTITUTION.md` + 动态 `.tasks/<id>.md` + 会话单写锁规避）**：
  - 全局共用一份不超 50 行的只读 `.tasks/CONSTITUTION.md`（写死构建命令、目录红线、代码风格），各子任务 `.tasks/<id>.md` 只写增量目标。
  - **实测补充（Active Write Handle 锁）**：当目标 DSH 会话（如 `session-2e3a03ac-...`）已在终端/TUI 处于活跃打开状态时，其写入句柄被独占（报错 `already owned by an active write handle`）。因此跨端同步与派单**一律通过本地文件（`.tasks/`）交接**，或由 `dsh_task` 不带已占用的 `session_id` 发起独立无头 worker 读取 `.tasks/`。

---

## 四、 Codex 接入补丁（L）

* **L1. 入口**：Codex CLI 随 ChatGPT.app 分发，路径为 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`，**不在 PATH 上**；由 `antigravity-bridge/codex-lib.mjs` 统一封装。
* **L2. 双通道**：
  - DSH 侧用 `codex-dispatch.mjs` 调 `gpt-6.2-sol` / `gpt-6.2-astra`（默认 `--reasoning=high`，支持 `xhigh`），`--write` 时落盘产出 diff；
  - Antigravity 侧用 MCP 工具 `codex_task`，`reasoning_effort` 默认 `high`（支持 `xhigh`），默认 `read-only` 做 R1/R2 深度审查与仲裁，复杂编码可切 `workspace-write`。
* **L3. 模型路由**：`gpt-6.2-sol` 与 `gpt-6.2-astra`（`high`/`xhigh`）共同承担核心模块编码与 R1/R2 深度审查；`gpt-6.2-astra` 额外负责死锁仲裁，仲裁输入限制在最小复现（<3K），只出方案不搬砖。
* **L4. 成本**：单次调用约有 1.7–2.5 万输入 token 的固定开销（用户规则与上下文），只用于 10 分钟以上的高价值任务。
* **L5. 续跑**：Codex 返回 `threadId`，用 `--resume=<id>`（DSH）或 `resume` 参数（Antigravity）继续，不重开新线程。
