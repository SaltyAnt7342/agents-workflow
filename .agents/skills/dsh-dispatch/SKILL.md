---
name: dsh-dispatch
description: 用 .tasks/ 文件总线和 dsh_task 在 Antigravity 与 DSH 之间派单协作。适用于多文件重构、批量修改、全仓/长文分析、需要跑测试闭环的编码任务，以及 Antigravity 调用 DSH、DSH 接单执行、卡住时升级模型、跨厂商评审、清理任务队列。触发词：派单、dispatch、dsh_task、.tasks、多 agent、批量重构、外包给 DSH、Antigravity 调 DSH、写任务单。
---

# 三方协作（第一阶段）

## 选择执行方

- Antigravity是主工作台。Gemini与用户定目标、范围、验收标准，负责创意、视觉判断、交接与最终核验。简单、边界清晰的任务就地完成。需要浏览器或文件少，不代表执行简单。
- 数量、格式、文件完整性等机械核验先用脚本。DSH负责批量修改、全仓扫描、材料提取、数据一致性、测试与证据整理。日常讨论、创作和简单自检按需选一方处理，不自动追加GPT审查。用户点名GPT或存在关键论证、工程风险时再调用。正式写任务的必需评审照常执行。
- 多轮调试、跨工具状态、异常恢复及复杂工程由Codex整块接手。Antigravity因执行困难连续两次未完成且能清晰交接时，也按此处理。交接前确认原写者已停止，给出当前文件、已完成项、失败证据、约束与验收标准。Codex负责内部拆解、执行、测试和修复，返回变更、证据、未验证项。Antigravity不逐步重派或重复执行。

## 正式派单

1. 读项目的`.tasks/CONSTITUTION.md`和`.tasks/DISPATCH_SPEC_V2_2.md`。Antigravity按`.tasks/TEMPLATE.md`建任务单，明确目标、验收命令、文件白名单、禁区和回滚。G0只读按原规范。G1–G3写任务依次执行R0、R1、R2-PLAN、实施、确定性验证、R2-DIFF，R2两段分别留证，G3追加人工批准。
2. 路径A由DSH写，Codex独立做R1、起草两阶段R2。路径B由Codex写，DSH独立做R1、执行门禁并起草两阶段R2，不再追加GPT自审。两条路径均由非作者Gemini独立查阅原始证据并签署。作者回避、跨厂商审查、单文件单写者、审查只读。DSH只写允许的工作区和结果单，不写`.tasks/reviews/**`，由Antigravity归档。
3. 仅在批准的独立worktree内写入。遵守预算、步数、超时与冻结规则。单次DSH任务最多10分钟，批量并发由DSH内部处理。先跑适用的lint、类型检查、测试及diff。变更基线或范围回R0，计划变化回R1，diff变化重做R2-DIFF。不得复用失效PASS。
4. 失败先查退出状态和日志。超时不等于已停止，确认后才能重试。网络、限流、权限、文件及工具问题先修环境，不升级推理。可恢复的故障同任务用原session_id或threadId续跑一次，仍失败再按实际原因交接。遇到writer-held先核查活动会话，不向占用中的会话重复派单。

## Codex调用与复审

- GPT只走最新Astra（最低6.3），不回退旧模型。Antigravity用`codex_task`，DSH审查从协作仓库运行`node antigravity-bridge/codex-dispatch.mjs --role=review --read-only --cwd=<项目> "审查目标"`。优先使用桥接以便分档和统计。模型传auto，显式指定role，通常省略推理参数。
- 讨论discussion、局部复核recheck用low；常规review用medium；复杂执行coding和重大架构、安全、关键论证hard-logic用high；疑难仲裁arbiter才用xhigh。常规角色升至high/xhigh时通过`escalation_reason`或CLI的`--reason`记录简短原因。不得因复审次数增加自动升级。
- 只读调用显式传`sandbox=read-only`。编码传`role=coding`和`sandbox=workspace-write`。不要传密钥、整仓源码或整段历史。首轮给目标、验收标准、相关路径和diff、测试证据、待判断问题。证据不足再扩大范围。输出只列问题、依据、严重度、修复建议及必要裁决。
- 第二轮用原线程和`role=review`核对上轮问题、改动与关联风险。第三轮起局部复核用`role=recheck`，必要时medium。架构变化或重大回归再扩大范围。正式终审仍核验完整diff、测试、范围、预算与回滚。
- 运行`node antigravity-bridge/codex-usage.mjs 7`查看近7天桥接记录。按线程区分轮次，Token原始读数不等于订阅额度。后台桥接调用受`~/.agents-workflow/codex-budget.json`日/周次数与有效Token硬上限保护（不影响手动打开的Codex），触发`CODEX_BUDGET_EXCEEDED`时立即停止自动重试并汇报用户。路由快照由`sync-models.mjs`更新，跨端一致性用`node antigravity-bridge/check-runtime-consistency.mjs`校验，队列维护用`scripts/dispatch-maintain.sh status`。

<!-- AUTO_MODEL_ROUTING:START -->
### 自动同步路由快照（由 `sync-models.mjs` 自动维护，勿手改此区块）

- **Antigravity**：拆单/G1=`gemini-helium-high` ｜ 简单任务=`gemini-pro-orchestrator-neon` ｜ 复杂任务定向=`gemini-pro-orchestrator` ｜ G2=`gemini-4-neon-medium` ｜ G3/终审/仲裁=`gemini-4-carbon-high`
- **DSH**：全线执行/门禁=`deepseek-v4.1-flash`（`deepseek-flash`） ｜ 1M长文档=`kimi-k3.1-pro`
- **Codex**：复杂执行=`gpt-6.3-astra`（`high`） ｜ 常规审查=medium ｜ 局部复核与讨论=low ｜ 死锁仲裁=`gpt-6.3-astra`（`xhigh`）
- **动态调用**：`antigravity_task` 支持 `role`（`g1-signer` / `g2-signer` / `g3-signer` / `orchestrator` / `orchestrator-neon`），`codex_task` 支持 `role`（coding / review / recheck / discussion / hard-logic / arbiter）与 `model: "auto"`，退场模型（如 `argon`）会自动路由至最优替代。
<!-- AUTO_MODEL_ROUTING:END -->
