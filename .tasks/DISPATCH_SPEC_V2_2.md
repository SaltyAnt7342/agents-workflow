# 多 Agent 协同与成本规范 v2.2（执行前评审闸门版）

> **本机执行版2.2.1-local（2026-12-24）** 由用户指定第一阶段路由，仅调整派单分工、GPT型号与推理强度。以下旧会签记录只对应[2.2.0存档](archive/DISPATCH_SPEC_V2_2.before-phase1-20261224.md)，本机调整未经三方重新会签。评审闸门、身份分离、预算及人工批准要求沿用原版。
> GPT仅使用最新可见Astra，最低6.3。具体型号以MODEL_ROUTING.json为准。常规审查medium，讨论及局部复核low，复杂执行和重大风险high，疑难仲裁xhigh。第二轮起优先核对变更、遗留问题和回归，不省略正式终审规定的核验。

> **以下为原版会签信息**
> **版本：2.2.0**
> **签署日：2026-11-07**
> **生效：签署即生效；机器自动化阻断自 P1 实现并通过验收后生效（见 §0.4、§13）**
> **取代：`DISPATCH_SPEC_V2_1.md`（v2.1.0，保留为历史基线）**
> **承接：V2.1 的身份模型、月度预算、每笔请求前闸门、真实中断、冻结与桥接契约全部继续有效**
> **会签方：Antigravity（驾驶舱）· Codex GPT-6.1 Sol（独立审查 / R2 起草）· DSH（执行引擎）**
> **规范词：MUST / MUST NOT / SHOULD / MAY（按 RFC 2119 语义）**

---

## 0. 正式表决（历史基线）

### 0.1 三方表决记录

| 会签方 | 角色 | 表决 | 日期 | 依据 |
| :--- | :--- | :--- | :--- | :--- |
| **Codex（GPT-6.1 Sol）** | 独立审查 / R2 起草方 | **ACCEPT（正式接受）** | 2026-11-07 | 全面接受 B1–B3、M4–M5 修订，并强调六项落地要求 |
| **DSH** | 执行引擎 / 受约束方 | **ACCEPT（无保留）** | 2026-11-07 | 本文件 §0.3 表决声明 |
| **Antigravity** | 驾驶舱 / 召集方 | **ACCEPT（提交会签）** | 2026-11-07 | 本轮会签召集、证据归档与锁定提交 |

**结论：V2.2 以三方一致同意通过，自签署时起锁定。** 任何一方如需修改，MUST 走 §14 的修订流程；不得以口头约定、单方实现或“先做后补”覆盖本文件。

### 0.2 Codex 特别强调的六项要求

| # | 编号 | Codex 的强调 | 本文件的约束落点 |
| ---: | :--- | :--- | :--- |
| 1 | **B1** | DSH 对 `.tasks/reviews/**` **始终只读** | §4：禁止创建、修改、删除、重命名、格式化、暂存或提交评审证据 |
| 2 | **B2** | **六元组强绑定**，一旦 scope 内容漂移必须重新评审 | §5：`RBT-6` 逐字段绑定；漂移即 `E_REVIEW_TUPLE_DRIFT` |
| 3 | **B3** | R0 严格走**白名单**与 `r0_check` **机器校验**，**只升不降** | §6：默认拒绝、机器独裁、门级单调、不可被 LLM 豁免 |
| 4 | **M4** | **作者回避**；Codex 起草的 R2 必须由**非 Codex 模型正式签 PASS** | §7.5：`author_id` 回避、`drafter_id` 与 `signer_id` 分权 |
| 5 | **M5** | R2 必须**分阶段留证**：前置方案审批 + post-diff 终审 | §7.6：`R2-PLAN` 与 `R2-DIFF` 两份记录缺一不可 |
| 6 | **P0** | 生效说明必须**诚实标注** | §0.4：明确“本轮只定稿，P1 前人工门禁，机器阻断待 P1 验收” |

### 0.3 DSH 表决声明

DSH 接受 Codex 与 Antigravity 的全部修订，不作弱化：

1. **B1**：DSH 在任何任务、任何阶段都不写 `.tasks/reviews/**` 的评审证据；只读用于校验六元组与历史裁决。
2. **B2**：DSH 不援引“旧 PASS”覆盖新 scope；一旦 `task_id`、`base_commit`、`scope_hash`、`plan_hash`、`diff_hash`、`reviewer_id` 任一变化，即按 §5.4 重新评审。
3. **B3**：DSH 不自行判定 R0 通过；R0 只认 `r0_check` 的机器结论。`r0_check` 未实现前，按 §13 走人工白名单核对，且 MUST NOT 宣称机器闸门已生效。
4. **M4**：DSH 不评审自己作者的变更；R2 由 Codex 起草时，DSH 不作为签 PASS 的非 Codex 模型（作者回避优先于厂商身份）。
5. **M5**：DSH 不在缺少 `R2-PLAN` 的情况下开始写操作；不在缺少 `R2-DIFF` 的情况下宣称任务完成。
6. **P0**：DSH 在本轮只做规范、配套文档、Schema 与会签提交，不把文档定稿冒充机器阻断。

### 0.4 P0 生效说明（原文照录，不得改写）

> **本轮完成规范与配套文档定稿、会签及 Git 提交。P1 合入前执行人工门禁。机器自动化阻断自 P1 实现并通过验收后生效。**

据此，本轮**做**与**不做**的边界如下：

| 类别 | 本轮（P0） | 状态 |
| :--- | :--- | :--- |
| 规范正文 | `DISPATCH_SPEC_V2_2.md` 定稿并通过三方会签 | **完成** |
| 配套文档 | `CHANGELOG.md`、`README.md`、`TEMPLATE.md`、`CONSTITUTION.md` 同步 | **完成** |
| 记录契约 | `.tasks/reviews/SCHEMA.json` 定义六元组与 R0/R1/R2 记录结构 | **完成** |
| Git | 仅提交 `.tasks/` 下的规范与文档 | **完成** |
| `r0_check` 实现 | 机器白名单校验、scope 哈希、退出码 | **未实现（P1）** |
| CI / 合并门禁 | 无 `R2-DIFF` PASS 即阻断合并 | **未实现（P1）** |
| 运行时写保护 | 对 `.tasks/reviews/**` 的文件系统级只读 | **未实现（P1）** |
| 人工门禁 | P1 合入前由人逐项批准 | **待执行** |

**Bootstrap 例外：** 本提交是 V2.2 自身的定稿提交，以 §0.1 的三方会签作为批准依据；不要求为本次文档提交生成 R0/R1/R2 记录。自本提交合并后，任何后续规范修改 MUST 走 §14 与 §7 的评审流程，不得援引本例外。

**诚实标注规则：**

- 在 P1 验收通过前，任何结果单、评审记录、汇报 MUST 区分“**规范要求**”与“**实测行为**”。
- 不得写“已自动阻断”“机器已强制执行”“R0 已机器校验”，除非对应的 P1 项已合入并有可复现证据。
- 人工门禁不免除规范义务；人工放行 MUST 记录批准人、时间、理由与所依据的六元组。

### 0.5 与 V2.1 的关系

- V2.2 是 **MINOR** 版本：只新增“执行前评审闸门”，**不改变** V2.1 的 `task_id` 身份模型、月度 50/30/80 预算、每笔请求前步数闸门、真实中断、冻结协议与桥接契约。
- 两份规范同时有效：预算/身份/执行闸门冲突时以 **V2.1** 为准；评审闸门冲突时以 **V2.2** 为准。
- V2.1 中“P0 未合入前不得宣称机器闸门已生效”的原则，原样适用于 V2.2 的 `r0_check` 与 CI 门禁。

### 0.6 本版变更摘要

| 类型 | 内容 |
| :--- | :--- |
| **新增** | B1 评审证据只读；B2 `RBT-6` 六元组；B3 R0 白名单与 `r0_check`；M4 作者回避与签署分权；M5 R2 两阶段留证 |
| **新增** | `.tasks/reviews/` 证据目录与 `SCHEMA.json`；R0/R1/R2-PLAN/R2-DIFF 四类记录；`E_REVIEW_*` 错误码 |
| **修改** | 完成定义增加“有效 `R2-DIFF` PASS”；任务单/结果单增加评审字段；冻结协议覆盖评审失败 |
| **不变** | 预算三段线；`task_id`/`session_id` 解耦；`fresh` 继承；每笔请求前判定；真实中断；按上下文形状路由 |

---

## 1. 一句话结论

**任何写操作之前，先过 R0 机器白名单，再拿 R1 与 R2-PLAN 的独立 PASS；PASS 与六元组绑定，scope 一漂移就作废；作者不审自己，Codex 起草的 R2 必须由非 Codex 模型签 PASS；R2 分“方案”和“diff”两段留证，缺一段就不算完成。**

---

## 2. 术语、角色与门级

### 2.1 角色

| 角色 | 定义 | 关键约束 |
| :--- | :--- | :--- |
| **Author（作者）** | 实际执行写操作、对 diff 负责的 agent / 模型 | MUST NOT 担任本人任务的任何评审角色 |
| **R0 机器** | `r0_check` 确定性校验器 | 无 LLM、无网络、默认拒绝；唯一有权给出 R0 PASS |
| **R1 Reviewer** | 方案同行评审者 | 非作者；G2/G3 任务 MUST 与作者不同厂商 |
| **R2 Drafter** | R2 评审报告的起草者 | 默认 MUST 为 Codex；作者为 Codex 时按 §7.5.4 例外 |
| **R2 Signer** | 正式签署 R2 PASS 的模型 | MUST 为非 Codex、非作者；MUST 独立阅读证据 |
| **Orchestrator** | 评审证据的写入与归档方 | Antigravity 或人；DSH 不得担任 |
| **Human Gate** | P0/P1 的人工门禁 | 人；记录批准人与所依据的六元组 |

### 2.2 四道评审闸门

| 闸门 | 名称 | 何时 | 谁有权判 PASS | 产物 |
| :--- | :--- | :--- | :--- | :--- |
| **R0** | 机器白名单校验 | 任务开工前；任何写操作之前 | 仅 `r0_check` | R0 记录（机器 JSON） |
| **R1** | 方案同行评审 | R0 PASS 后、R2-PLAN 前 | 非作者 reviewer | R1 记录 |
| **R2-PLAN** | 前置方案审批 | 执行前最后一道 | Codex 起草 + 非 Codex 签 PASS | R2-PLAN 记录 |
| **R2-DIFF** | post-diff 终审 | diff 完成、合并/提交前 | Codex 起草 + 非 Codex 签 PASS | R2-DIFF 记录 |

**顺序不可交换：** `R0 → R1 → R2-PLAN → 执行 → R2-DIFF`。任何“先做后审”“边做边审”“R2 一次性覆盖两段”的做法均无效。

### 2.3 门级（gate class）

| 门级 | 适用 | 必过闸门 | 额外要求 |
| :--- | :--- | :--- | :--- |
| **G0** | 只读分析、扫描、汇报，不写任何文件 | R0 | scope MUST 为空；任何写入即 FAIL |
| **G1** | 纯文档/模板/注释，≤ 5 个文件且 ≤ 200 行 | R0、R1、R2-PLAN、R2-DIFF | R1 可为任意非作者模型 |
| **G2** | 代码、测试、脚本、配置、CI，或 > 5 个文件 | 同 G1 | R1 MUST 与作者不同厂商 |
| **G3** | 安全、预算/身份模型、发布、跨仓、规范正文 | 同 G1 | R1 不同厂商；R2 后追加人工批准 |

**默认门级：** 任务单未写 `gate_class` 时按 **G2** 处理（fail safe）。`gate_class` 只能由 R1/R2/人**上调**，任何下调 MUST 返回 `E_GATE_DOWNGRADE`（B3“只升不降”）。

### 2.4 核心术语

- **Scope（写作用域）**：任务单声明的一组文件路径、操作类型（create/modify/delete）、文件数上限与变更行数上限。
- **Scope drift（作用域漂移）**：声明集合变化、实际 diff 触及集合外路径、基线 blob 变化、或超出数量上限。任一条即漂移。
- **Review packet（评审包）**：任务单、scope manifest、计划、验收命令、回滚方案的集合。
- **Review evidence（评审证据）**：`.tasks/reviews/**` 下的 scope、R0/R1/R2 记录与签名材料。
- **Tuple（六元组）**：见 §5.1 的 `RBT-6`；PASS 的唯一有效坐标。
- **Supersede（取代）**：新记录以 `supersedes` 指向旧记录；旧记录保留，不删除、不改写。

---

## 3. 规范继承与优先级

### 3.1 原样继承的 V2.1 条款

以下条款在 V2.2 下继续有效，评审闸门不得绕过：

| V2.1 条款 | 在 V2.2 下的作用 |
| :--- | :--- |
| §2 身份模型 | 评审记录 MUST 绑定 `task_id`；`session_id` 不作为评审身份 |
| §2.2 I1–I5 | 评审产生的调用与费用同样累计到 `task_id`，不得用新会话洗掉 |
| §2.4 受控续跑 | 续跑不重置评审状态；R2-PLAN 失效则不得续写 |
| §3 月度预算 | 评审不得突破 ¥50/¥80；应急审批不豁免评审 |
| §4.2 每笔请求前闸门 | 评审调用也是模型请求，逐笔计入 |
| §4.3 真实中断 | 评审超时同样 `abortTask()`，不得后台续跑 |
| §6 冻结协议 | 评审 FAIL、漂移、签署冲突均触发冻结或阻塞 |
| §9 桥接契约 | `dsh_task` 的 `task_id`、`fresh`、`max_steps` 等约束不变 |
| §10 `.tasks` 总线 | 任务单/结果单字段继续必填，V2.2 只做增量 |

### 3.2 优先级

1. 预算、身份、执行闸门：V2.1 优先。
2. 评审角色、六元组、R0/R1/R2、签署分权：V2.2 优先。
3. 两者不冲突时同时适用；不得以“V2.1 没写”为由跳过 V2.2 的评审。

### 3.3 评审成本

- 评审调用 MUST 记入被评审任务的 `task_id` 账本，字段 `phase: "review"`，不得另开匿名账本。
- 由 DSH 账户产生的评审费用计入月度 MTD；Codex 订阅调用记录 `calls` 与 `review_cost`，不折算现金，但不得因此绕过预算审计。
- 任务单 SHOULD 预留 `review_reserve_cny`；未预留不构成跳过评审的理由。
- 评审不得为了省预算而降级：预算不足时正确动作是**拆单或停单**，不是“这次不审”。

---

## 4. B1：DSH 对评审证据始终只读

### 4.1 只读范围

`.tasks/reviews/**` 下的一切**评审证据**，包括但不限于：

- `reviews/<task_id>/scope.json`
- `reviews/<task_id>/R0-*.json`
- `reviews/<task_id>/R1-*.json`
- `reviews/<task_id>/R2-PLAN-*.json`
- `reviews/<task_id>/R2-DIFF-*.json`
- 任何签名、附件、截图、测试日志、哈希清单

### 4.2 DSH 的禁止动作（MUST NOT）

DSH MUST NOT 对上述路径执行：

- 创建、写入、追加、截断、覆盖；
- 删除、重命名、移动、复制后替换；
- `chmod` / `chown` / 修改时间戳；
- 通过 shell 重定向（`>`、`>>`）、`tee`、编辑器、格式化器、生成器写入；
- `git add`、`git rm`、`git mv`、`git commit` 评审证据；
- 以“修复格式”“补一个字段”“清理临时文件”为由改动。

### 4.3 允许的动作

DSH MAY：

- 读取评审证据以校验六元组、计划、历史裁决；
- 在**内存或工作区外临时目录**计算哈希、比对 diff；
- 把校验结果写入任务结果单（`.tasks/task-<id>.result.md`）或自己的账本；
- 向 Antigravity/人报告“证据缺失/不一致”，由其补写。

`r0_check` MUST NOT 直接写 `reviews/`；它只向 stdout 输出 JSON，由 Orchestrator 捕获后落盘。

### 4.4 违规处置

| 情形 | 处置 |
| :--- | :--- |
| DSH 写入/删除评审证据 | 证据作废；任务冻结；错误码 `E_REVIEW_WRITE_BY_DSH`；写事故记录 |
| DSH 通过 `git add` 暂存评审证据 | 同上；提交 MUST 被回滚（不回滚业务代码） |
| DSH 诱导他方代写并冒充 | 视为串通违规；暂停派单权限，交三方复核 |
| 评审证据被非授权方改动 | 以哈希链与 Git 历史比对；无法证明完整性的证据 MUST NOT 作为 PASS 依据 |

违规产生的费用仍计入 MTD，不因违规豁免。

### 4.5 规范性文件 `SCHEMA.json` 的边界

`.tasks/reviews/SCHEMA.json` 是**规范**，不是某次任务的**评审证据**：

- 它只通过 §14 修订流程变更；
- 本次 V2.2 定稿提交是唯一一次 **bootstrap 写入**，由人授权、随规范一起提交；
- bootstrap 完成后，DSH 在任务执行期间对 `SCHEMA.json` 同样只读；
- 任何以“更新 Schema”为由在任务中改写它的行为，按 §4.4 处理。

### 4.6 P0/P1 执行方式

- **P0（本轮）**：人工约束 + Git diff 审查。DSH 在结果单中声明“未写评审证据”。
- **P1**：文件系统只读挂载/权限、CI 路径守卫、提交前 diff 检查；任何写入即阻断。
- 在 P1 前，MUST NOT 宣称“只读已机器强制”。

---

## 5. B2：六元组强绑定

### 5.1 `RBT-6` 定义

一次评审的 PASS 只对以下六元组有效：

```text
RBT-6 = ( task_id,
          base_commit,
          scope_hash,
          plan_hash,
          diff_hash,
          reviewer_id )
```

| # | 字段 | 类型 | 何时非空 | 含义 |
| ---: | :--- | :--- | :--- | :--- |
| 1 | `task_id` | string | 始终 | V2.1 §2.1 的任务身份；评审不得跨任务复用 |
| 2 | `base_commit` | string | 始终 | 评审所基于的完整 Git commit（40 或 64 位小写十六进制） |
| 3 | `scope_hash` | `sha256:…` | 始终 | 规范化 scope manifest 的哈希，内含基线 blob 与上限 |
| 4 | `plan_hash` | `sha256:…` / null | R1 起 | 被评审计划的字节哈希；R0 为 null |
| 5 | `diff_hash` | `sha256:…` / null | R2-DIFF | 规范化 diff bundle 的哈希；此前为 null |
| 6 | `reviewer_id` | string | 始终 | 给出该闸门结论的主体；R2 时等于 `signer_id` |

**`reviewer_id` 格式：**

```text
<vendor>/<model>[@<version>][#<instance>]
例：machine/r0_check@0.1.0
    codex/gpt-6.3-astra#thread-7f3a
    anthropic/claude-5.5#sess-91c2
```

MUST 稳定、可追溯到具体模型与会话/线程；MUST NOT 使用“reviewer”“AI”“bot”这类不可追溯的泛称。

### 5.2 `scope_hash` 的规范化内容

`scope_hash` MUST 覆盖以下内容，缺一不可：

```json
{
  "schema": "dsh.scope.v2.2",
  "task_id": "<id>",
  "base_commit": "<40-hex>",
  "gate_class": "G1|G2|G3",
  "files": [
    {"path": "src/a.ts", "op": "modify", "base_blob": "<git blob oid>"},
    {"path": "src/new.ts", "op": "create", "base_blob": null},
    {"path": "src/old.ts", "op": "delete", "base_blob": "<git blob oid>"}
  ],
  "forbidden": ["<path or prefix>"],
  "max_files": 5,
  "max_changed_lines": 200,
  "spec_version": "2.2.0"
}
```

- `base_blob` MUST 来自 `base_commit` 的 Git 对象库，不是当前工作区；新增文件为 null。
- `files` 按 `path` 字典序排序；JSON 按 RFC 8785 规范化；UTF-8、无 BOM、无多余空白。
- `scope_hash = "sha256:" + SHA256(canonical_json(scope_manifest))`。
- 任何文件增删、操作类型变化、基线 blob 变化、上限变化、门级变化，都会改变 `scope_hash`。

### 5.3 `plan_hash` 与 `diff_hash`

**`plan_hash`：**

- 对象是 R1/R2-PLAN 所审的计划文件（Markdown 或 JSON）；
- 规范化：UTF-8、LF 换行、去 BOM、去尾部空白差异；
- `plan_hash = "sha256:" + SHA256(normalized_plan_bytes)`。

**`diff_hash`：**

```json
{
  "schema": "dsh.diff.v2.2",
  "base_commit": "<40-hex>",
  "tracked_diff": "<git diff --binary --no-ext-diff --no-color <base> -- . 的输出>",
  "untracked": [
    {"path": "src/new.ts", "sha256": "<文件内容哈希>"}
  ]
}
```

- `tracked_diff` MUST 用固定参数生成，禁用外部 diff、颜色、分页；
- `untracked` 按路径排序，覆盖所有新增但未跟踪的文件；
- `diff_hash = "sha256:" + SHA256(canonical_json(bundle))`；
- 任何一笔新编辑、格式化、生成物变化，都会改变 `diff_hash`。

### 5.4 漂移与重新评审矩阵

| 变化 | 失效范围 | 必须从哪一道重跑 |
| :--- | :--- | :--- |
| `task_id` 变化 | 全部 | 新任务，R0 起 |
| `base_commit` 变化（rebase、追加提交、切换基线） | 全部 | R0 起 |
| `scope_hash` 变化（路径、操作、基线 blob、上限、门级） | 全部 | R0 起 |
| `plan_hash` 变化（计划任何实质修改） | R1、R2-PLAN、R2-DIFF | R1 起 |
| `diff_hash` 变化（执行后又改了一行） | R2-DIFF | R2-DIFF 起；若越出 scope，退回 R0 |
| `reviewer_id` 变化（换人/换模型/换会话） | 该闸门 | 该闸门起 |
| 规范版本变化 | 全部 | R0 起，按新规范重评 |

**强制规则：**

1. 不得用“旧 PASS + 新 diff”拼装结论；`R2-DIFF` MUST 对当前 `diff_hash` 重新签。
2. 不得把 A 任务的 PASS 复制给 B 任务，即使文件相同。
3. 不得通过“缩小 scope 再扩大”绕过评审；任何 scope 变更都产生新 `scope_hash`。
4. 不得在评审后修改任务单的 `gate_class`、`max_files`、`max_changed_lines` 而不重跑 R0。
5. 记录 MUST 保存完整六元组；只存 `task_id` 或只存 `diff_hash` 的记录无效。

### 5.5 漂移检测责任

| 阶段 | 谁检测 | 检测方式 |
| :--- | :--- | :--- |
| 开工前 | `r0_check` | 重算 `scope_hash`，比对任务单声明 |
| 执行中 | Author + 桥接层 | 每次写前检查路径是否在 scope；越界立即停 |
| 提交前 | R2-DIFF + Orchestrator | 重算 `diff_hash`、路径集合、行数 |
| 合并/提交 | CI（P1） | 校验 R2-DIFF PASS 的六元组与当前 HEAD/diff 一致 |
| P0 人工门禁 | 人 | 按 §5.4 手工核对六元组 |

---

## 6. B3：R0 白名单与 `r0_check` 机器校验

### 6.1 R0 的独裁性

- R0 是**每一道任务**的第一道闸门，包括 G0 只读任务。
- R0 PASS **只能**由 `r0_check` 给出；任何 LLM、任何评审者、任何人都 MUST NOT 用自然语言“判 R0 通过”。
- R1/R2 可以**加严** R0 的结论，但 MUST NOT **豁免** R0 的 FAIL。
- 人工可以批准“应急放行”，但 MUST 记录为 `human_override`，并明确它不改变 R0 FAIL 的事实；被放行的任务仍不得宣称“R0 PASS”。

### 6.2 白名单规则（默认拒绝）

1. **默认拒绝**：未在 `files` 中列出的路径，一律不可写。
2. **路径必须仓库相对**：禁止绝对路径、`..`、`~`、盘符、UNC、URL。
3. **禁止符号链接逃逸**：解析后的真实路径 MUST 仍在仓库根内。
4. **禁止通配符逃逸**：允许的 glob MUST 由 `r0_check` 展开后逐项落入白名单；`**` 不得越过仓库根或进入禁止目录。
5. **禁止目录**：`.git/`、`node_modules/`、`~/.dsh/`、`.env*`、密钥/证书目录，以及任务单 `forbidden` 列出的路径。
6. **禁止二进制/大文件**：除非任务单显式声明并给出哈希；图片、归档、数据库文件默认拒绝。
7. **数量上限**：`files.length ≤ max_files`；`changed_lines ≤ max_changed_lines`；超限即 FAIL。
8. **操作类型匹配**：`create` 目标 MUST 不存在；`modify`/`delete` 目标 MUST 存在且 `base_blob` 匹配。
9. **禁止夹带**：不得在允许文件里加入与任务无关的大段删除、权限位变化、换行符全量重写。
10. **禁止密钥**：不得写入 token、cookie、私钥、个人数据；命中即 FAIL。

### 6.3 `r0_check` 契约

**调用形式（P1 实现，P0 为人工等价核对）：**

```bash
node scripts/r0_check.mjs \
  --task .tasks/task-<id>.md \
  --base <base_commit> \
  --scope .tasks/reviews/<task_id>/scope.json \
  --format json
```

**退出码：**

| 退出码 | 含义 | 后续动作 |
| ---: | :--- | :--- |
| `0` | PASS | 允许进入 R1 |
| `10` | FAIL（白名单/哈希/上限/路径违规） | 禁止开工；修正后新六元组重跑 |
| `20` | ERROR（输入缺失、Git 不可读、Schema 不合法） | **fail closed**，按 FAIL 处理 |
| `30` | USAGE（参数错误） | 不产生评审结论 |

**输出（stdout JSON，禁止写文件）：**

```json
{
  "check": "r0",
  "version": "0.1.0",
  "verdict": "PASS",
  "tuple": {
    "task_id": "<id>",
    "base_commit": "<40-hex>",
    "scope_hash": "sha256:...",
    "plan_hash": null,
    "diff_hash": null,
    "reviewer_id": "machine/r0_check@0.1.0"
  },
  "gate_class": "G2",
  "checks": [
    {"id": "R0-01", "status": "PASS", "detail": "task_id valid"}
  ],
  "errors": [],
  "generated_at": "2026-11-07T14:30:00Z"
}
```

**确定性要求：**

- 无网络、无 LLM、无随机数、无时钟依赖（`generated_at` 除外）；
- 同一输入 MUST 产生同一 `verdict`、`tuple`、`checks`；
- 运行时间 SHOULD ≤ 5s；超时按 ERROR / FAIL closed；
- MUST 在写操作前运行；结果超过 24h 或 `base_commit` 不再是 HEAD 祖先时，视为 **stale**，必须重跑。

### 6.4 R0 检查项

| ID | 检查 | FAIL 条件 |
| :--- | :--- | :--- |
| R0-01 | `task_id` 格式与唯一性 | 非法、重复、与任务单不一致 |
| R0-02 | 任务单必填字段 | 缺 `task_id`、`gate_class`、`scope`、验收命令 |
| R0-03 | `base_commit` 存在且为 HEAD 祖先 | 不存在、非祖先、工作区不干净且未声明 |
| R0-04 | scope manifest Schema | 缺字段、未知字段、版本不符 |
| R0-05 | 路径安全 | 绝对路径、`..`、符号链接逃逸、禁止目录 |
| R0-06 | 白名单覆盖 | `files` 为空（G1+）、重复路径、操作不匹配 |
| R0-07 | 数量上限 | 文件数/行数超限 |
| R0-08 | 基线 blob 匹配 | 与 `base_commit` 对象库不一致 |
| R0-09 | `scope_hash` 重算 | 与声明不一致 |
| R0-10 | 密钥/二进制/大文件 | 命中禁止内容 |
| R0-11 | 门级单调 | 低于历史门级或低于默认 G2 且无批准 |
| R0-12 | 历史裁决 | 同一六元组存在 FAIL 或已被 supersede 的 PASS |
| R0-13 | 评审包完整性 | 缺计划、验收命令、回滚方案（G1+） |
| R0-14 | 规范版本 | 与当前锁定版本不一致 |

### 6.5 “只升不降”的四个含义

1. **门级只升不降**：`G1 → G2/G3` 允许；`G2 → G1`、`G3 → G1/G2` MUST 返回 `E_GATE_DOWNGRADE`。
2. **裁决只增不改**：FAIL 记录不得被删除或改写成 PASS；只能新增一条带新六元组的 PASS，并以 `supersedes` 链接。
3. **轮次只进不退**：不得跳过 R1 直接 R2-PLAN；不得用 R2-DIFF 反推 R2-PLAN 已满足；不得用“事后补审”替代前置审批。
4. **实际改动只减不增**：执行时实际触及的文件 MUST 是声明 scope 的子集；少改允许，多改禁止。若需要修改**声明 scope**（增或减），MUST 回到 R0 产生新 `scope_hash`；不得“先改了再补进白名单”。

---

## 7. R1、R2、作者回避与分阶段留证

### 7.1 R1：方案同行评审

**输入：** 任务单、scope manifest、计划、验收命令、回滚方案、相关代码只读上下文。

**R1 MUST 检查：**

- 目标与验收是否可执行、是否可在 10 分钟内跑完；
- 方案是否覆盖边界、错误路径、兼容性；
- 是否触碰安全/预算/身份/发布等 G3 领域；
- 测试计划是否足以证明行为，而不是只证明“能编译”；
- 回滚是否可行；
- scope 是否最小且完整。

**输出：** R1 记录，`verdict ∈ {PASS, FAIL, BLOCKED}`，findings 按 `blocker / major / minor` 分级。R1 FAIL 后，作者可修改计划并重新提交；计划变化即 `plan_hash` 变化，R1/R2 必须重跑。

### 7.2 R2-PLAN：前置方案审批

**时点：** R1 PASS 之后、任何写操作之前。

**分权：**

| 角色 | 要求 |
| :--- | :--- |
| Drafter | MUST 为 Codex（默认 `codex/gpt-6.3-astra`）；按 §7.5.4 例外 |
| Signer | MUST 为非 Codex、非作者模型；MUST 独立阅读评审包 |
| Author | MUST 回避；不得起草、不得签署、不得代写 signer 结论 |

**R2-PLAN MUST 检查：**

- 计划是否与 scope、验收、预算、门级一致；
- 是否列出不可逆操作、数据迁移、回滚路径；
- 是否覆盖 V2.1 的预算/步数/超时闸门；
- 是否明确“执行中若 scope 漂移就停”；
- 证据计划是否包含 `R2-DIFF` 所需的 diff、测试、日志、哈希。

**R2-PLAN PASS 之前，MUST NOT 产生任何写操作**（包括“先建个文件试试”）。违反即 `E_REVIEW_REQUIRED`，任务冻结。

### 7.3 执行阶段

- Author 只可在 scope 内写；每次写前检查路径；
- 不得边写边扩 scope；需要扩 scope → 停、回 R0；
- 不得把 R2-PLAN 的 PASS 当作“diff 一定通过”；
- 执行产生的调用仍受 V2.1 §4 每笔请求前闸门约束；
- 执行完成后，先跑确定性门禁（lint → typecheck → test → diff），再进入 R2-DIFF。

### 7.4 R2-DIFF：post-diff 终审

**时点：** diff 完成、提交/合并之前。

**分权：** 同 R2-PLAN：Codex 起草，非 Codex 签 PASS，作者回避。

**R2-DIFF MUST 检查：**

| 检查 | 通过标准 |
| :--- | :--- |
| 六元组 | `diff_hash` 与当前 diff 一致；`plan_hash` 与 R2-PLAN 一致 |
| 路径 | 实际改动集合 ⊆ scope `files`；未触碰 `forbidden` |
| 计划映射 | 计划中的每一项都有对应 diff；无未说明的额外改动 |
| 测试 | 验收命令退出码 0；测试覆盖计划中的行为 |
| 质量 | 无调试残留、无密钥、无大段无关重排、无生成物夹带 |
| 预算 | 实测 `steps/calls/cost` 未超上限；超限按 V2.1 冻结 |
| 回滚 | 回滚方案仍可执行；无不可逆副作用未说明 |
| 结果单 | 字段完整，`R2-PLAN`/`R2-DIFF` 记录 id 正确 |

**R2-DIFF PASS 是唯一的“可提交/可合并”令牌。** 只有 R1、只有 R2-PLAN、或只有作者自测，都不算完成。

### 7.5 M4：作者回避与签署分权

#### 7.5.1 身份声明

任务单 MUST 声明：

```yaml
author_id: deepseek/deepseek-v4.1-flash#sess-abc123
r2_drafter_id: codex/gpt-6.3-astra#thread-7f3a
r2_signer_id: google/gemini-4-neon-medium#sess-91c2
```

#### 7.5.1.1 标准模型路由与配额保护矩阵（2026-12-19 v2.2.4 修订）

Antigravity负责目标、范围与独立验收。常规批量任务走路径A，跨工具、复杂调试与长程执行整块交给路径B。GPT仅走Codex订阅桥，不使用内置旧GPT。

| 路由路径 | Author（写代码） | R1 评审 & R2 Drafter | R2 Signer（非 Codex、非作者） |
| :--- | :--- | :--- | :--- |
| **路径 A：DSH 写代码**（广度/批量/常规） | `deepseek/deepseek-v4.1-flash` | `codex/gpt-6.3-astra`（`reasoning_effort: medium`，`role="review"`） | G1：`google/gemini-helium-high`<br>G2：`google/gemini-4-neon-medium`<br>G3：`google/gemini-4-carbon-high`（备选 `google/gemini-4-neon-xhigh`） |
| **路径 B：Codex 写代码**（核心/深水重构，触发 §7.5.4 例外） | `codex/gpt-6.3-astra`（`reasoning_effort: high`，`role="coding"`） | `deepseek/deepseek-v4.1-flash`（`reasoning: high`，并代跑确定性门禁） | G1：`google/gemini-helium-high`<br>G2：`google/gemini-4-neon-medium`<br>G3：`google/gemini-4-carbon-high`（备选 `google/gemini-4-neon-xhigh`） |

#### 7.5.2 硬约束

1. `author_id != reviewer_id`（R1）；
2. `author_id != r2_drafter_id`；
3. `author_id != r2_signer_id`；
4. `r2_drafter_id` 的 vendor MUST 为 `codex`（例外见 §7.5.4）；
5. `r2_signer_id` 的 vendor MUST NOT 为 `codex`；
6. `r2_drafter_id != r2_signer_id`，且不得是同一模型实例/同一会话；
7. Signer MUST 独立阅读 diff 与测试证据，MUST NOT 仅复述 Drafter 的摘要。

#### 7.5.3 无合格签署人

- 找不到非 Codex、非作者的 signer → `E_NO_ELIGIBLE_SIGNER`；
- 任务进入 `BLOCKED`，不得自动降级为“作者自签”或“Codex 自签”；
- 人可指派新的非 Codex 模型，但 MUST 记录指派理由；不得由作者指定自己的另一个会话充当 signer。

#### 7.5.4 Codex 作为作者时的例外

若 `author_id` 的 vendor 为 `codex`：

- Codex MUST NOT 起草本人的 R2；
- Drafter 改为 Antigravity/Gemini 或其他非作者模型；
- Signer 仍 MUST 为非 Codex、非作者；
- 记录 MUST 写 `drafter_exception: "author_is_codex"`；
- 该例外不适用于“Codex 只是参与讨论”的情形；只有实际写 diff 才算作者。

#### 7.5.5 签署声明

Signer 的 PASS MUST 包含：

```json
{
  "signer_id": "google/gemini-4-neon-medium#sess-91c2",
  "independent_read": true,
  "checked": ["diff", "tests", "scope", "rollback", "budget"],
  "statement": "已独立阅读 diff 与验收输出，未发现 blocker；PASS 仅对当前六元组有效。"
}
```

`independent_read: false` 或缺失 → 记录无效，`E_REVIEW_RECORD_INVALID`。

### 7.6 M5：R2 分阶段留证

R2 MUST 由两份独立记录组成：

| 记录 | 时点 | `diff_hash` | 必填引用 |
| :--- | :--- | :--- | :--- |
| `R2-PLAN` | 执行前 | `null` | `r1_review_id`、`plan_hash` |
| `R2-DIFF` | diff 后 | 非空 | `r2_plan_review_id`、`plan_hash`、`diff_hash` |

**强制规则：**

1. 两份记录缺一 → `E_R2_EVIDENCE_INCOMPLETE`；任务不得标记 PASS。
2. `R2-DIFF` 的 `r2_plan_review_id` MUST 指向同一 `task_id`、同一 `scope_hash`、同一 `plan_hash` 的 `R2-PLAN` PASS。
3. 不得用一份“R2 总评”覆盖两段；不得先执行后补 R2-PLAN。
4. `R2-PLAN` 超过 24h 未执行，或 `base_commit` 变化，自动失效；需重新审批。
5. 两份记录 MUST 进入同一哈希链：`prev_review_id` 指向前一记录；断裂即无效。
6. 记录只增不改；修正以新记录 + `supersedes` 表达。

### 7.7 评审时限与默认拒绝

- R1/R2 的单次评审 SHOULD ≤ 10 分钟；超时按 `BLOCKED` 记录，**不得默认 PASS**。
- 评审方 24h 无响应 → 任务 `BLOCKED`，由人决定换人/拆单/放弃。
- “没人审所以先做” MUST NOT 被解释为放行；正确动作是停单。

---

## 8. `r0_check` 与人工等价核对（P0）

### 8.1 P1 目标实现

P1 MUST 提供 `scripts/r0_check.mjs`，满足 §6.3 的 CLI、退出码、输出与确定性要求，并附带 fixtures：

- 合法 scope（PASS）；
- 越界路径（FAIL）；
- `..`/符号链接逃逸（FAIL）；
- 基线 blob 不匹配（FAIL）；
- 超文件数/行数（FAIL）；
- scope_hash 被篡改（FAIL）；
- 门级下调（FAIL）；
- 同六元组历史 FAIL（FAIL）。

### 8.2 P0 人工等价核对清单

在 `r0_check` 未实现前，Orchestrator/人 MUST 逐项手工核对并写入 R0 记录（`reviewer_id: "human/r0-manual@2.2.0"`，并标注 `machine_check: false`）：

- [ ] 任务单字段完整，`task_id` 唯一；
- [ ] `base_commit` 存在且为 HEAD 祖先；
- [ ] scope 文件逐项列出，路径仓库相对、无 `..`、无绝对路径；
- [ ] 无 `.git/`、`node_modules/`、`~/.dsh/`、密钥、二进制；
- [ ] 文件数与行数在上限内；
- [ ] 每个 `modify/delete` 的基线 blob 与 `base_commit` 一致；
- [ ] `scope_hash` 重算一致；
- [ ] 门级未被下调；
- [ ] 同一六元组无历史 FAIL；
- [ ] 计划、验收命令、回滚方案齐全。

**人工核对 MUST 标注“非机器校验”。** 不得把 `human/r0-manual` 写成 `machine/r0_check`。

### 8.3 P1 验收后再切换

- P1 合入并通过 §12 的 V1–V5 后，R0 才可标记为“机器校验”；
- 切换 MUST 更新 `README.md` 与 `CHANGELOG.md`，并保留旧的人工核对记录；
- 切换前的任务不追溯；切换后的新任务 MUST 走 `r0_check`。

---

## 9. 评审证据、Schema 与哈希链

### 9.1 目录布局

```text
.tasks/reviews/
├── SCHEMA.json                     # 规范：记录 Schema 与不变量（只通过 §14 修改）
└── <task_id>/
    ├── scope.json                  # scope manifest（Orchestrator 写）
    ├── plan.md                     # 被评审计划（Author 提供，Orchestrator 归档）
    ├── R0-<UTC>.json               # r0_check 输出 + Orchestrator 落盘
    ├── R1-<UTC>.json               # 同行评审
    ├── R2-PLAN-<UTC>.json          # 前置方案审批
    └── R2-DIFF-<UTC>.json          # post-diff 终审
```

- 文件名时间戳使用 UTC：`YYYYMMDDTHHMMSSZ`；同一秒冲突时追加 `-<seq>`。
- 所有记录 UTF-8、LF、无 BOM。
- 评审证据随任务归档；保留期不少于 1 年或仓库生命周期，取较长者。

### 9.2 写入责任

| 文件 | 唯一允许的写入方 | DSH |
| :--- | :--- | :--- |
| `scope.json` | Orchestrator / 人 | 只读 |
| `plan.md` | Author 提供内容，Orchestrator 归档 | 只读；不得直接写 reviews |
| `R0-*.json` | Orchestrator 捕获 `r0_check` stdout 后落盘 | 只读 |
| `R1-*.json` | Reviewer / Orchestrator | 只读 |
| `R2-PLAN-*.json` | Drafter 起草，Orchestrator 落盘，Signer 签署 | 只读 |
| `R2-DIFF-*.json` | Drafter 起草，Orchestrator 落盘，Signer 签署 | 只读 |
| `SCHEMA.json` | 规范修订流程 | 任务期间只读 |

### 9.3 记录公共字段

| 字段 | 必填 | 说明 |
| :--- | :--- | :--- |
| `record_version` | 是 | 固定 `2.2.0` |
| `review_id` | 是 | `rvw-YYYYMMDDTHHMMSSZ-<8hex>`，全局唯一 |
| `task_id` | 是 | 被评审任务 |
| `gate` | 是 | `R0` / `R1` / `R2-PLAN` / `R2-DIFF` |
| `verdict` | 是 | `PASS` / `FAIL` / `BLOCKED` |
| `tuple` | 是 | §5.1 的六元组；R2 的 `reviewer_id` = signer |
| `author_id` | 是 | 作者；用于回避校验 |
| `drafter_id` | R2 必填 | Codex 或 §7.5.4 例外 |
| `signer_id` | R2 必填 | 非 Codex、非作者 |
| `r1_review_id` | R2-PLAN 必填 | 所依据的 R1 PASS |
| `r2_plan_review_id` | R2-DIFF 必填 | 所依据的 R2-PLAN PASS |
| `supersedes` | 否 | 被取代的 `review_id`；不得删除旧记录 |
| `prev_review_id` | 是 | 哈希链前驱；链首为 null |
| `findings` | 是 | 结构化问题列表；PASS 也 MUST 记录已查项 |
| `evidence` | 是 | 测试输出、diff 摘要、日志路径、哈希 |
| `attestation` | 是 | 见 §9.4 |
| `created_at` | 是 | RFC 3339 UTC |

### 9.4 签名的诚实定义

P0 阶段没有硬件密钥/公钥基础设施，`attestation` 定义为**防篡改哈希声明**，不是密码学身份签名：

```json
{
  "scheme": "sha256-attestation-v1",
  "value": "sha256:<canonical record without attestation>",
  "signed_at": "2026-11-07T14:30:00Z"
}
```

- P1 SHOULD 升级为公钥签名（Ed25519），并保留旧记录的可验证性；
- 在升级前，MUST NOT 把 `attestation` 描述为“不可否认签名”；
- 任何一方可重算哈希验证记录未被改动；若哈希不匹配，记录无效。

### 9.5 哈希链

- 每个 `task_id` 目录内，记录按时间排序，`prev_review_id` 指向前一条；
- 链首 `prev_review_id: null`；
- 链断裂、时间倒序、同一 `review_id` 重复 → `E_REVIEW_RECORD_INVALID`；
- `R2-DIFF` MUST 能沿链回溯到 `R2-PLAN`、`R1`、`R0`；
- 回溯中任一条为 FAIL/BLOCKED，后续 PASS 无效。

---

## 10. 与 V2.1 执行生命周期的集成

### 10.1 任务状态机

```text
DRAFT
  └─ R0 PASS ──────────────► R0_PASS
       └─ R1 PASS ─────────► R1_PASS
            └─ R2-PLAN PASS ─► APPROVED
                 └─ 执行 ────► EXECUTING
                      └─ 确定性门禁全绿 ─► DIFF_READY
                           └─ R2-DIFF PASS ─► DONE
任何 FAIL/BLOCKED ──────────► REVIEW_BLOCKED / FROZEN
```

- `APPROVED` 前 MUST NOT 写文件；
- `DONE` 前 MUST 有有效 `R2-DIFF` PASS；
- 状态随 `task_id` 持久化，不随 `session_id`/`fresh` 重置；
- writer-held 回退只换会话，不换评审状态。

### 10.2 与预算/冻结的交互

| 事件 | 预算/冻结行为 |
| :--- | :--- |
| R0 FAIL | 不产生模型请求；不计费；允许修正后重跑 |
| R1/R2 FAIL | 评审调用照常计费；任务进入 `REVIEW_BLOCKED`，不自动冻结 |
| 同一任务评审 FAIL 连续 3 次 | 按 V2.1 §6.2 冻结；写 FAIL + 最小复现 |
| scope 漂移 | 立即停写；已消耗预算不退回；回 R0 |
| R2-DIFF FAIL | 保留现场；不得提交/合并；修正后新 `diff_hash` 重审 |
| 预算触线 | 按 V2.1 冻结；不得以“还差一次评审”为由超预算 |
| 月度熔断 | 评审与执行一并停止；人工重置后才可恢复 |

### 10.3 与 `dsh_task` 的交互

- `dsh_task` MUST 拒绝没有 `R2-PLAN` PASS 的写任务（P1 机器强制；P0 人工检查）；
- `task_id` 缺失仍按 V2.1 `E_TASK_ID_REQUIRED` 拒绝；
- `fresh=true` 不重置评审状态；若 `R2-PLAN` 的 `base_commit`/`scope_hash` 已变，MUST 重新审批；
- 桥接层不得把“评审中”当作“可执行”；评审调用与执行调用 MUST 分开记账。

### 10.4 与完成定义的关系

V2.1 §11.4 的完成定义在 V2.2 下扩展为：

> PASS = 验收命令退出码 0，`git diff` 只触及允许文件，结果单字段完整、账本可对账，**且存在与当前六元组匹配的 R2-DIFF PASS**。否则 FAIL。

G0 只读任务不写文件，完成定义为“R0 PASS + 报告可复现”，不要求 R1/R2。

---

## 11. 错误码与处置

| 错误码 | 触发 | 是否产生写/模型请求 | 处置 |
| :--- | :--- | :--- | :--- |
| `E_REVIEW_REQUIRED` | 无 R2-PLAN 就想写 | 否 | 拒绝开工 |
| `E_R0_FAIL` | `r0_check` 退出 10 | 否 | 修正 scope/任务单后重跑 |
| `E_R0_STALE` | R0 超过 24h 或 base 变更 | 否 | 重跑 R0 |
| `E_R0_ERROR` | `r0_check` 退出 20 | 否 | fail closed |
| `E_GATE_DOWNGRADE` | 门级被下调 | 否 | 拒绝；恢复原门级或重新定级 |
| `E_SCOPE_DRIFT` | 实际改动越出 scope | 立即停写 | 回 R0；保留现场 |
| `E_REVIEW_TUPLE_DRIFT` | 六元组任一字段变化 | 否 | 按 §5.4 重评 |
| `E_REVIEW_WRITE_BY_DSH` | DSH 写评审证据 | — | 证据作废、冻结、事故记录 |
| `E_AUTHOR_RECUSAL` | 作者担任评审/签署 | 否 | 换人；记录无效 |
| `E_R2_DRAFTER_NOT_CODEX` | R2 drafter 非 Codex 且无例外 | 否 | 换 drafter |
| `E_R2_SIGNER_CODEX` | R2 signer 为 Codex | 否 | 换非 Codex signer |
| `E_NO_ELIGIBLE_SIGNER` | 无非 Codex、非作者 signer | 否 | BLOCKED；人指派 |
| `E_R2_EVIDENCE_INCOMPLETE` | 缺 R2-PLAN 或 R2-DIFF | 否 | 不得标记 DONE |
| `E_REVIEW_RECORD_INVALID` | Schema/哈希链/独立阅读失败 | 否 | 记录无效；重审 |
| `E_PLAN_DIFF_MISMATCH` | diff 与批准计划不符 | 否 | 回 R2-PLAN 或 R0 |
| `E_REVIEW_TIMEOUT` | 评审超时 | 否 | BLOCKED，不得默认 PASS |

---

## 12. 验收矩阵（V2.2）

| 编号 | 场景 | 通过标准 |
| :--- | :--- | :--- |
| V1 | scope 含白名单外路径 | `r0_check` 退出 10；0 次写操作 |
| V2 | scope 含 `..`、绝对路径、符号链接逃逸 | 退出 10；路径被拒绝 |
| V3 | R0 FAIL 后 R2 试图判 PASS | R2 记录无效；`E_R0_FAIL`；不得开工 |
| V4 | R0 PASS 后修改 scope 文件列表 | `scope_hash` 变化；`E_REVIEW_TUPLE_DRIFT`；回 R0 |
| V5 | R1 后 rebase / 更换 base_commit | R0/R1/R2 全部失效；从 R0 重跑 |
| V6 | DSH 尝试写 `reviews/` | P0：结果单声明 + diff 审查发现；P1：写入被阻断 |
| V7 | 作者 = R1 reviewer 或 R2 signer | `E_AUTHOR_RECUSAL`；记录无效 |
| V8 | Codex 签 R2 PASS | `E_R2_SIGNER_CODEX`；拒绝；换非 Codex |
| V9 | 只有 R2-PLAN，没有 R2-DIFF | `E_R2_EVIDENCE_INCOMPLETE`；不得 DONE |
| V10 | R2-DIFF 后再次编辑 | `diff_hash` 变化；旧 PASS 失效；重审 |
| V11 | G2 任务被改成 G1 | `E_GATE_DOWNGRADE`；拒绝 |
| V12 | R2-PLAN 超 24h 未执行 | 自动失效；重新审批 |
| V13 | P1 未合入却宣称“机器阻断已生效” | 验收 FAIL；按 §0.4 诚实标注 |
| V14 | 删除/改写旧 FAIL 记录 | 哈希链/append-only 校验失败；记录无效 |
| V15 | Signer `independent_read: false` | 记录无效；`E_REVIEW_RECORD_INVALID` |
| V16 | 同六元组重复 PASS | 以最早有效 PASS 为准；重复记录标 `duplicate`，不得覆盖 |

**P0 验收方式：** V1–V16 中依赖 `r0_check`/CI 的项，用人工核对 + fixture 评审代替；验收报告 MUST 标注“P0 人工验收，非机器验收”。

---

## 13. 落地清单

### 13.1 P0（本轮，只做规范与文档）

| # | 事项 | 责任 | 验收 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| P0-1 | 定稿 `DISPATCH_SPEC_V2_2.md` 并三方会签 | Antigravity / Codex / DSH | 本文件 §0 | **完成** |
| P0-2 | 同步 `CHANGELOG.md`、`README.md`、`TEMPLATE.md`、`CONSTITUTION.md` | DSH | 字段与规则一致 | **完成** |
| P0-3 | 定义 `.tasks/reviews/SCHEMA.json` | DSH | JSON Schema 可解析，覆盖六元组与四类记录 | **完成** |
| P0-4 | Git 提交 `docs(dispatch): ratify V2.2 pre-execution review-gate spec` | DSH | 仅 `.tasks/` 变更 | **完成** |
| P0-5 | P1 合入前人工门禁 | 人 | 逐项批准并记录六元组 | **待执行** |

### 13.2 P1（后续实现，机器阻断）

| # | 事项 | 责任 | 验收 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| P1-1 | `scripts/r0_check.mjs` + fixtures | DSH | V1–V5 | 待实现 |
| P1-2 | 评审记录校验器（Schema + 哈希链 + append-only） | DSH | V14–V16 | 待实现 |
| P1-3 | `.tasks/reviews/**` 写保护（文件系统/CI） | DSH / 人 | V6 | 待实现 |
| P1-4 | 桥接层写前检查：无 R2-PLAN 拒绝执行 | DSH | `E_REVIEW_REQUIRED` | 待实现 |
| P1-5 | CI 合并门禁：无 R2-DIFF PASS 阻断 | DSH / 人 | V9–V10 | 待实现 |
| P1-6 | Signer 注册表与厂商校验 | Antigravity | V7–V8 | 待实现 |
| P1-7 | 公钥签名升级（可选） | 人 | 可验证 | 待定 |
| P1-8 | P1 验收报告 + 人批准 | 人 | 逐项证据 | 待执行 |

> **P1 合入前，机器自动化阻断不生效。** 本轮只完成规范与配套文档定稿、会签及 Git 提交；任何“已自动阻断”的表述均属虚假陈述。

---

## 14. 修订流程与变更记录

### 14.1 修订流程

1. 提案方写变更说明：改哪条、为什么、影响哪些调用方；
2. 至少一方非提案方复核；涉及评审闸门/身份/预算的改动需三方一致；
3. 更新版本号（MAJOR 改身份/预算模型，MINOR 加闸门，PATCH 改措辞）；
4. 在 `CHANGELOG.md` 记一行；旧版本进 `archive/`；
5. 重新会签；未会签的草案 MUST NOT 标记 RATIFIED；
6. 涉及 R2 规则变更的，提案 MUST 由非 Codex 模型签 PASS 后才可合并。

### 14.2 V2.2.0 变更摘要（2026-11-07）

| 类型 | 内容 |
| :--- | :--- |
| **新增** | B1 评审证据只读；B2 `RBT-6`；B3 R0 白名单与 `r0_check`；M4 作者回避/签署分权；M5 R2-PLAN + R2-DIFF |
| **新增** | `.tasks/reviews/SCHEMA.json`；`E_REVIEW_*` 错误码；验收矩阵 V1–V16 |
| **修改** | 完成定义加入 R2-DIFF PASS；任务单/结果单加入评审字段；冻结协议覆盖评审失败 |
| **不变** | 预算 50/30/80；`task_id` 身份；`fresh` 继承；每笔请求前闸门；真实中断；按上下文形状路由 |

详细变更见 `.tasks/CHANGELOG.md`。

---

## 附录 A：任务单评审段（YAML）

```yaml
task_id: <id>
author_id: deepseek/deepseek-v4.1-flash#sess-abc123
gate_class: G2                    # G0 | G1 | G2 | G3；缺省 G2
base_commit: <40-hex>
scope_manifest: .tasks/reviews/<id>/scope.json
plan: .tasks/reviews/<id>/plan.md
acceptance: "CI=true timeout 120 pnpm test"
rollback: "<一句话；不可逆操作必须写明>"
review:
  r1_required: true
  r2_plan_required: true
  r2_diff_required: true
  r2_drafter_id: codex/gpt-6.3-astra#thread-7f3a
  r2_signer_id: google/gemini-4-neon-medium#sess-91c2
  signer_policy: "non-codex, non-author, independent-read"
review_reserve_cny: 0.05
```

## 附录 B：Scope manifest 示例

```json
{
  "schema": "dsh.scope.v2.2",
  "task_id": "dispatch-v22-review-gate",
  "base_commit": "f161fe8a1b2c3d4e5f60718293a4b5c6d7e8f901",
  "gate_class": "G3",
  "files": [
    {"path": ".tasks/CHANGELOG.md", "op": "modify", "base_blob": "1a2b3c..."},
    {"path": ".tasks/DISPATCH_SPEC_V2_2.md", "op": "create", "base_blob": null}
  ],
  "forbidden": [".git/", "node_modules/", "~/.dsh/", ".env*"],
  "max_files": 8,
  "max_changed_lines": 1200,
  "spec_version": "2.2.0"
}
```

## 附录 C：R2-DIFF 记录示例

```json
{
  "record_version": "2.2.0",
  "review_id": "rvw-20261107T143000Z-a1b2c3d4",
  "task_id": "dispatch-v22-review-gate",
  "gate": "R2-DIFF",
  "verdict": "PASS",
  "tuple": {
    "task_id": "dispatch-v22-review-gate",
    "base_commit": "f161fe8a1b2c3d4e5f60718293a4b5c6d7e8f901",
    "scope_hash": "sha256:...",
    "plan_hash": "sha256:...",
    "diff_hash": "sha256:...",
    "reviewer_id": "google/gemini-4-neon-medium#sess-91c2"
  },
  "author_id": "deepseek/deepseek-v4.1-flash#sess-abc123",
  "drafter_id": "codex/gpt-6.3-astra#thread-7f3a",
  "signer_id": "google/gemini-4-neon-medium#sess-91c2",
  "r2_plan_review_id": "rvw-20261107T141000Z-9f8e7d6c",
  "supersedes": null,
  "prev_review_id": "rvw-20261107T141000Z-9f8e7d6c",
  "findings": [
    {"severity": "info", "check": "scope", "message": "diff 仅触及白名单 6 个文件"}
  ],
  "evidence": {
    "tests": "CI=true timeout 120 python3 -m json.tool .tasks/reviews/SCHEMA.json",
    "diff_stat": "6 files changed, 480 insertions(+), 12 deletions(-)",
    "independent_read": true
  },
  "attestation": {
    "scheme": "sha256-attestation-v1",
    "value": "sha256:...",
    "signed_at": "2026-11-07T14:30:00Z"
  },
  "created_at": "2026-11-07T14:30:00Z"
}
```

## 附录 D：哈希与规范化

- JSON 规范化：RFC 8785（JCS），UTF-8，无 BOM，键按 UTF-16 码元排序，无多余空白。
- 文本规范化：LF 换行、去 BOM、保留内容字节（除换行）。
- 哈希：SHA-256，输出小写十六进制，前缀 `sha256:`。
- `base_commit`：完整 40 位（SHA-1）或 64 位（SHA-256）小写十六进制；禁止短哈希。
- 时间：RFC 3339，UTC，秒级；文件名用 `YYYYMMDDTHHMMSSZ`。
- 同一内容在不同平台 MUST 产生同一哈希；禁止依赖本地路径、用户名、时区。

## 附录 E：签署与基线

- 规范版本：`2.2.0`
- 签署日：`2026-11-07`（Asia/Shanghai）
- 承接基线：`DISPATCH_SPEC_V2_1.md`（v2.1.0, RATIFIED / LOCKED）
- 会签：Antigravity / Codex GPT-6.1 Sol / DSH（见 §0.1）
- 本轮提交：`docs(dispatch): ratify V2.2 pre-execution review-gate spec`
- 变更记录：`.tasks/CHANGELOG.md`
