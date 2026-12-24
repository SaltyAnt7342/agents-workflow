# 项目宪法（所有派单任务共用，只读）

> 由人维护。任务单只写增量，公共规则看这里。
> 现行规范：`.tasks/DISPATCH_SPEC_V2_2.md`（2.2.1-local，沿用2.2.0闸门）；预算/身份/执行闸门继续按 V2.1。

## 构建与验收

| 用途 | 命令（按项目替换） |
| --- | --- |
| 安装 | `pnpm install` / `npm ci` / `pip install -r requirements.txt` |
| 类型检查 | `pnpm tsc --noEmit` / `mypy .` |
| Lint | `pnpm lint` / `ruff check .` |
| 单测 | `pnpm test` / `pytest -q` |
| 单次验收 | 任务单里的 `验收命令`，必须 10 分钟内跑完 |

验收命令统一包裹：`CI=true timeout 120 <cmd>`，防止进入交互式 watch 模式。

## 目录红线

- 不碰：`~/.dsh/`、`~/.gemini/`、`.git/` 内部、`node_modules/`
- DSH 不写：`.tasks/reviews/**`（评审证据）；只读用于校验，写入由 Antigravity/人负责
- 不提交：密钥、token、cookie、个人数据
- 不执行：`git push --force`、`git reset --hard` 覆盖他人提交、删除未跟踪文件

## 写作用域

- 同一文件同一时刻只能有一个写者；评审方只读。
- 需要并行时，先按目录/文件切分再派单。
- 写作用域必须是显式白名单；默认拒绝，未列出的路径不可写。
- 执行中需要修改声明 scope（增或减）→ 立即停写，回到 R0 重新评审；不得先改后补。

## 评审闸门（V2.2）

### 顺序

```text
R0（机器白名单） → R1（同行方案评审） → R2-PLAN（执行前审批）
  → 执行 → 确定性门禁 → R2-DIFF（post-diff 终审） → 提交/合并
```

缺任一闸门不得开工或宣告完成；不得先做后审、边做边审、用一份 R2 覆盖两段。

### R0

- 只认 `r0_check` 机器校验；任何 LLM/评审者/人不得用自然语言判 R0 通过。
- `r0_check` 未实现前，走人工等价核对，并标注 `machine_check: false`；不得伪装成机器 PASS。
- 白名单默认拒绝；路径必须仓库相对、无 `..`、无符号链接逃逸、无禁止目录、无密钥。
- 门级只升不降；`G2 → G1` 之类下调必须拒绝。

### 六元组

PASS 只对以下六元组有效：

```text
(task_id, base_commit, scope_hash, plan_hash, diff_hash, reviewer_id)
```

任一变化即 `E_REVIEW_TUPLE_DRIFT`：`base_commit`/`scope_hash` 变 → 回 R0；`plan_hash` 变 → 回 R1；`diff_hash` 变 → 重跑 R2-DIFF。不得复制旧 PASS，不得跨任务复用。

### 作者回避与签署

- `author_id` 不担任 R1 reviewer、R2 drafter、R2 signer。
- R2 默认由 Codex 起草；PASS 必须由**非 Codex、非作者**模型独立签署。
- Signer 必须阅读 diff、测试、scope、回滚与预算证据，不得只复述 Drafter 摘要。
- 无合格签署人 → `BLOCKED` / `E_NO_ELIGIBLE_SIGNER`；不得自签、不得默认放行。
- Codex 作为作者时，Codex 不得起草 R2；按 V2.2 §7.5.4 例外记录。

### 评审证据

- `.tasks/reviews/**` 是评审证据，DSH **始终只读**：不创建、不修改、不删除、不重命名、不暂存、不提交。
- `scope.json`、R0/R1/R2 记录由 Antigravity/人写入；`r0_check` 只输出 stdout，不直接落盘。
- `reviews/SCHEMA.json` 是规范文件，不是证据；只通过 V2.2 §14 修订流程变更。
- 记录只增不改；FAIL 不得删除或改写；修正以新记录 + `supersedes` 表达。

## Codex

- 仲裁/评审：`read-only`，只给最小复现，绝不给整仓。
- 改代码：`workspace-write`，在专用 worktree 里做；产出 patch 由 DSH 合并并跑测试。
- 不允许 `danger-full-access`；不把密钥、个人数据送进 prompt。
- 仅用最新Astra，最低6.3。讨论与局部复核low，常规审查medium，复杂执行或重大风险high，疑难仲裁xhigh。复审先查变化和回归，正式终审覆盖全部规定项。

## P0 / P1

> **P0 生效说明：** 本轮完成规范与配套文档定稿、会签及 Git 提交。P1 合入前执行人工门禁。机器自动化阻断自 P1 实现并通过验收后生效。

- **P0（2026-11-07）**：规范、配套文档、`SCHEMA.json`、会签与 Git 提交。
- **P1 合入前**：人工门禁；人工放行须记录批准人、时间、理由与六元组。
- **P1 验收后**：`r0_check`、写保护、桥接写前检查、CI 合并门禁才生效。
- 在 P1 验收前，不得宣称“机器已自动阻断”；结果单必须区分“规范要求”与“实测行为”。

## 完成定义

PASS = 验收命令退出码 0，`git diff` 只触及允许文件，结果单字段完整、账本可对账，**且存在与当前六元组匹配的 `R2-DIFF` PASS**。否则 FAIL，并写明失败原因与最小复现。

- G0 只读任务：不写文件，完成定义为 R0 PASS + 报告可复现。
- G1–G3 写任务：缺 R2-PLAN 不得开工；缺 R2-DIFF 不得 DONE。
- 评审 FAIL/BLOCKED 不得标记 PASS；不得用“人工口头同意”替代记录。
