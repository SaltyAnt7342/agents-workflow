# .tasks 任务队列

这个目录就是 Antigravity 和 DSH 之间的“交接台”。

## 现行规范

**`DISPATCH_SPEC_V2_2.md`（v2.2.0, RATIFIED / LOCKED）是唯一执行依据。**
它承接 `DISPATCH_SPEC_V2_1.md`（v2.1.0，预算/身份/执行闸门继续有效），
并新增执行前评审闸门（B1–B3、M4–M5）；v2.1 与 v2.0 保留为历史基线，v1 已归档。
变更记录见 `CHANGELOG.md`。

## 文件约定

| 文件 | 谁写 | 内容 |
| --- | --- | --- |
| `CONSTITUTION.md` | 人 | 公共规则：构建命令、红线、评审闸门、完成定义 |
| `TEMPLATE.md` | 人 | 任务单和结果单的模板 |
| `task-<id>.md` | Antigravity | 任务单：目标、验收命令、允许/禁止改动、`task_id`、评审段 |
| `task-<id>.result.md` | DSH | 结果：PASS/FAIL/FROZEN、改动文件、评审记录 id、实测计数 |
| `ledger/<task_id>.json` | DSH | 任务账本：累计步数/调用/金额、会话绑定、冻结原因 |
| `DISPATCH_SPEC_V2_2.md` | 人 | **现行** ratified 协同规范（评审闸门版） |
| `DISPATCH_SPEC_V2_1.md` | 人 | v2.1 历史基线（SUPERSEDED；预算/身份/执行条款被 V2.2 引用） |
| `DISPATCH_SPEC_V2.md` | 人 | v2.0 历史基线（SUPERSEDED，不执行） |
| `DISPATCH_SPEC_A_TO_K.md` | 人 | v1 规范（归档参考） |
| `reviews/SCHEMA.json` | 规范修订流程 | 评审记录 Schema、六元组与不变量 |
| `reviews/<task_id>/` | Antigravity / 人 | 评审证据：scope、R0、R1、R2-PLAN、R2-DIFF；**DSH 只读** |
| `patches/` | 人 / DSH | 需要人应用的配置补丁（如压缩比例） |
| `archive/` | 维护脚本 | 冻结的规范快照 + 过期任务 |

## 状态

- `pending`：只有任务单。
- `reviewing`：已提交评审包，等待 R0/R1/R2。
- `approved`：R2-PLAN PASS，允许执行。
- `done`：`.result.md` 为 PASS，且存在与当前六元组匹配的 `R2-DIFF` PASS。
- `failed`：`.result.md` 存在且为 FAIL。
- `blocked`：缺合格签署人、评审超时、scope 漂移待重评。
- `frozen`：账本 `status=frozen`，触线或连续失败；等待仲裁，禁止原 `task_id` 再发请求。
- 归档：`scripts/dispatch-maintain.sh archive` 把 14 天前的任务对移到 `archive/`。

## 规则（V2.2）

1. **一次一个写者**：同一 `task_id` 同时只允许一个执行中的 turn；不同任务可并行，但共享月度池。
2. **身份**：`task_id` 承载预算与计数，`session_id` 只承载执行上下文；无 `task_id` 的调用直接失败。
3. **`fresh` 不清零**：`fresh=true` 新建上下文时继承已消耗步数与金额；与 `session_id` 互斥。
4. **每笔请求前过闸门**：步数、调用、金额、上下文、墙钟任一触线即冻结；禁止“每 10 步自检”。
5. **超时真中断**：到期杀 SDK 进程，不得只删等待 Promise。
6. **预算**：¥50 停单、¥30 应急（人工审批，单任务 ≤¥5）、¥80 绝对熔断；桌面长会话同样计入。
7. **单任务 10 分钟内**；超时拆单，不靠无限重试。
8. **任务单不贴源码**，只给路径和验收标准；任务单必须写 `task_id`、`max_steps`、`budget_cny`、`author_id`、`gate_class`。
9. **结果单必须带 `task_id`、实测字段与评审记录 id**；`session_id` 仅用于受控续跑。
10. **写前必评审**：G1–G3 任务必须按 `R0 → R1 → R2-PLAN → 执行 → R2-DIFF` 走完；缺一段不得开工或宣告完成。
11. **R0 只认机器**：`r0_check` 未实现前走人工等价核对，并标注 `machine_check: false`；不得伪装成机器 PASS。
12. **六元组绑定**：PASS 只对 `task_id/base_commit/scope_hash/plan_hash/diff_hash/reviewer_id` 有效；任一变化重评。
13. **作者回避**：作者不评审自己；R2 由 Codex 起草，PASS 必须由非 Codex、非作者模型签署。
14. **评审证据只读**：DSH 不写 `.tasks/reviews/**`；由 Antigravity/人归档，违规即冻结。
15. **归档只增不改**；改规则走 `DISPATCH_SPEC_V2_2.md` §14，并在 `CHANGELOG.md` 留一行。

## 评审流程（简版）

```text
任务单 + scope.json
  └─ R0  r0_check / 人工等价核对（白名单、哈希、上限、门级）
       └─ R1  非作者同行评审（G2/G3 需不同厂商）
            └─ R2-PLAN  Codex 起草 + 非 Codex 签 PASS
                 └─ 执行（只在 scope 内写）
                      └─ 确定性门禁（lint → typecheck → test → diff）
                           └─ R2-DIFF  Codex 起草 + 非 Codex 签 PASS
                                └─ 提交 / 合并
```

## P0 / P1 边界

> **P0 生效说明：** 本轮完成规范与配套文档定稿、会签及 Git 提交。P1 合入前执行人工门禁。机器自动化阻断自 P1 实现并通过验收后生效。

- **P0（2026-11-07）**：规范、配套文档、`SCHEMA.json`、会签与 Git 提交已完成；评审走人工门禁。
- **P1**：`r0_check`、评审记录校验器、`reviews/` 写保护、桥接写前检查、CI 合并门禁。
- 在 P1 验收通过前，任何“机器已自动阻断”的说法都是虚假陈述；结果单必须区分“规范要求”与“实测行为”。
