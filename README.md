# Agents Workflow

**三端Agent协同派单、确定性门禁与可审计交接账本**——在不修改宿主源码的前提下，打通**Antigravity**、**DeepSeek Harness（DSH）**与**Codex CLI**的双向任务派发、跨厂商评审分权与安全提交闭环。

## 为什么做这个项目

多Agent协作最容易失控的环节不是“模型不够聪明”，而是**无人对状态、边界与验真负责**：

- 作者模型既写代码又自己签署PASS；
- 执行中途上下文丢了，重试时直接重写或重复执行；
- 评审签完字后工作区又改了一行，最后把“没审过的代码”提交进仓库；
- 厂商模型频繁上新与退场，写死在代码与Prompt里的模型ID反复失效。

`agents-workflow`用**零第三方依赖的Node.js MCP桥接层+本地文件总线（`.tasks/`）+哈希绑定账本**解决上述问题。

## 核心能力

- **三向MCP桥接（零第三方依赖）**：
  - `antigravity-mcp-server.mjs` / `antigravity-dispatch.mjs`：DSH或终端向Antigravity派单（支持`role`语义路由与`model="auto"`）。
  - `dsh-mcp-server.mjs`：Antigravity通过常驻`dsh --profile sdk`进程调用DSH，支持`writer-held`会话占用自动降级、超时强杀进程树与`formal`正式交接模式。
  - `codex-mcp-server.mjs` / `codex-dispatch.mjs`：调用本机Codex CLI，默认`read-only`沙箱并保留持久`threadId`供精准续跑。
- **正式派单状态机与单飞/账本保护（`formal-dispatch.mjs` + `run-ledger.mjs`）**：
  - 支持`formal: true`显式任务单契约：强制绑定`task_id`、工作区`base_commit`、计划与`R2-PLAN`前置签署。
  - 交互暂停（`waiting_input` / `pendingAsk`）与恢复（`decision_id` + `answer_index`）持久化落盘，防止重复执行与会话并发冲突（`session_busy`）。
  - 异常或歧义响应（`blocked` / `result_unknown`）保留现场，并支持对明确格式的`dispatch-ask`做一次机械修复。
  - 跨进程文件锁保护运行账本（`.tasks/runs/<task_id>.json`），避免并发写入覆盖状态。
- **六元组防漂移与门禁提交（`scripts/dispatch-maintain.sh`）**：
  - `diff_hash`绑定`task_id + base_commit + scope_hash + plan_hash + diff_hash + reviewer_id`，只记录Git能保存的文件模式（普通/可执行），杜绝权限位漂移。
  - `dispatch-maintain.sh status`：校验工作区与`HEAD`树是否与已签署`R2-DIFF`一致。
  - `dispatch-maintain.sh why <task_id>`：只读查看单任务执行轮次、问答决策与门禁校验详情。
  - `dispatch-maintain.sh verify-staged <task_id>` / `commit <task_id> -m "<msg>"`：校验暂存树与已签署`R2-DIFF`完全一致后再提交，防止“审的是A、提交的是B”。
- **动态模型路由自更新（`model-router.mjs` + `sync-models.mjs`）**：
  - 自动读取Antigravity `GetCascadeModelConfigData`、`~/.codex/models_cache.json`与DSH配置，识别退场模型并同步更新`.tasks/MODEL_ROUTING.{json,md}`及Skill路由区块。

## 协作闭环

```text
需求拆解与任务单 (.tasks/task-<id>.md) + scope.json
  └─ R0 (白名单校验) → R1 (同行方案评审) → R2-PLAN (执行前签署)
       └─ 独立工作区执行 (DSH / Codex)
            ├─ 需决策 → waiting_input (挂起并持久化 pendingAsk)
            └─ 完成   → 确定性门禁 (lint → typecheck → test → diff)
                          └─ R2-DIFF (非作者/非Codex独立终审签署)
                               └─ dispatch-maintain.sh verify-staged / commit
```

## 目录结构

```text
agents-workflow/
├── antigravity-bridge/          # MCP Servers、CLI派发器、账本、正式派单状态机与单测
│   ├── antigravity-mcp-server.mjs
│   ├── dsh-mcp-server.mjs
│   ├── codex-mcp-server.mjs
│   ├── formal-dispatch.mjs      # 正式派单状态机（waiting_input / resume / commit）
│   ├── run-ledger.mjs           # 跨进程锁账本与Git内容哈希校验
│   ├── model-router.mjs         # 动态模型选型与退场替换
│   ├── sync-models.mjs          # 自动同步模型目录与路由快照
│   └── *.test.mjs               # Node内置test runner全套测试
├── scripts/
│   ├── dispatch-maintain.sh     # 队列巡检、why诊断、暂存区验签与正式提交
│   └── backup.sh                # 白名单安全快照脚本
├── .agents/skills/dsh-dispatch/ # Antigravity / DSH共用的派单协作Skill
└── .tasks/                      # 协议规范、宪法、模板、补丁与Review Schema
    ├── CONSTITUTION.md
    ├── DISPATCH_SPEC_V2_2.md
    ├── TEMPLATE.md
    ├── MODEL_ROUTING.md
    └── reviews/SCHEMA.json
```

## 快速开始

### 1. 运行测试验证核心逻辑

项目仅使用Node.js内置模块（Node >= 20）与Git/Python3标准库，无需安装npm依赖：

```bash
git clone https://github.com/SaltyAnt7342/agents-workflow.git
cd agents-workflow
npm test
```

### 2. 配置MCP接入（单源模式）

推荐把`agents-workflow`作为**单一工具仓库**放在本地（例如`~/Projects/agents-workflow`），把`DSH_CWD`、`CODEX_CWD`指向你实际干活的项目仓库——所有运行态账本（`.tasks/runs/`）与任务单会自动落进目标工作区的`.tasks/`目录，不污染工具仓本身。

详细配置见[antigravity-bridge/README.md](antigravity-bridge/README.md)。

- **Antigravity侧**（`~/.gemini/config/mcp_config.json`）：将`dsh`和`codex`的`args`指向本仓库下的`antigravity-bridge/dsh-mcp-server.mjs`与`antigravity-bridge/codex-mcp-server.mjs`。
- **DSH侧**（`~/.dsh/profiles/desktop/cordis.patch.yml`）：将`antigravity`的`args`指向本仓库下的`antigravity-bridge/antigravity-mcp-server.mjs`。
- **Skill与CLI便捷入口（可选）**：

```bash
ln -s "$(pwd)/.agents/skills/dsh-dispatch" ~/.gemini/config/skills/dsh-dispatch
ln -s "$(pwd)/scripts/dispatch-maintain.sh" ~/.local/bin/dispatch-maintain
```

链接后可在任意业务仓库内直接运行`dispatch-maintain status`、`dispatch-maintain why task-xxx`和`dispatch-maintain commit task-xxx -m "feat: ..."`，`scripts/dispatch-maintain.sh`会自动向上探测当前目录的`.tasks/`。

## License

[MIT](LICENSE)
