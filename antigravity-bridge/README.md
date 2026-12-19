# DSH ↔ Antigravity 双向任务派发桥

在**不修改** DSH 或 Antigravity 源码的前提下，让两边互相派发任务：

| 方向 | 通道 | 本机验证 |
| --- | --- | --- |
| DSH → Antigravity | MCP 工具 `antigravity_task`（或命令行 `antigravity-dispatch.mjs`） | ✅ 返回 `PONG` / `BRIDGE_OK` |
| Antigravity → DSH | MCP 工具 `dsh_task`（SDK 为默认后端，可切换 headless） | ✅ 返回 `MCP_OK` |

## 目录

```
antigravity-bridge/
├── lib.mjs                     # 发现 Antigravity 语言服务器 + 派发/等待/取结果
├── antigravity-dispatch.mjs    # DSH/终端直接调用的一次性 CLI
├── antigravity-mcp-server.mjs  # MCP stdio server：暴露 antigravity_task 给 DSH
├── dsh-mcp-server.mjs          # MCP stdio server：暴露 dsh_task 给 Antigravity
├── codex-lib.mjs               # 驱动 ChatGPT.app 内置 Codex CLI 的封装
├── codex-dispatch.mjs          # DSH/终端一次性调用 Codex 的 CLI
├── codex-mcp-server.mjs        # MCP stdio server：暴露 codex_task 给 Antigravity
├── mcp-lib.mjs                 # 极简 MCP stdio 协议实现（无第三方依赖）
├── mcp-test-client.mjs         # 不依赖宿主应用的冒烟测试客户端
├── headless-account.patch.yml  # 让 headless 复用 DSH 桌面账号（无需 API key）
├── verify.sh                   # 一键跑通两边的冒烟测试
└── README.md
```

## A. DSH → Antigravity

### 方式 1：命令行（最省事，DSH 的 bash 工具可直接调用）

```bash
node antigravity-bridge/antigravity-dispatch.mjs "把 src/auth.ts 的重构做完并跑测试"
node antigravity-bridge/antigravity-dispatch.mjs --model=carbon --json "审查最近的 diff"
node antigravity-bridge/antigravity-dispatch.mjs --role=g3-signer --json "做高危架构终审"
node antigravity-bridge/antigravity-dispatch.mjs --model=orchestrator --json "完成多文件长程重构"
node antigravity-bridge/sync-models.mjs --apply   # 实时拉取三端模型目录并同步路由表
```

前提：Antigravity 应用保持打开。桥会自动从 `pgrep -fl language_server` 找到进程、解析
`--csrf_token`，并用 `lsof` + `/healthz` 探测出正确的 HTTP 端口，无需手工配置。

也可显式指定（Antigravity 重启后端口/令牌会变）：

```bash
export ANTIGRAVITY_LS_ADDRESS=127.0.0.1:59416
export ANTIGRAVITY_CSRF_TOKEN=<language_server 的 --csrf_token>
```

### 方式 2：注册成 DSH 的 MCP 工具

把下面条目追加到 `~/.dsh/profiles/desktop/cordis.patch.yml`，然后重启 DSH。
注意新增行必须包在 `insert:` 里（直接写 `- id: 新id` 会被 loader 当作“找不到的覆盖目标”而跳过）：

```yaml
- insert:
    - id: mcp-antigravity
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: antigravity
        transport: stdio
        command: /usr/local/bin/node
        args: ['/path/to/agents-workflow/antigravity-bridge/antigravity-mcp-server.mjs']
        toolCallTimeoutMs: 1800000
```

本机已经写入（并保留了 `.bak.*` 备份），DSH 会在配置变化后热加载；重启后同样生效。

模型侧看到的工具名是 `mcp__antigravity__antigravity_task`，参数：
`prompt` / `model`（默认 `gemini-helium-high`，支持 `auto` 与简写 `helium`、`helium-xhigh`、`hydrogen`（前代备选）、`hydrogen-xhigh`、`neon`、`neon-medium`、`neon-high`、`neon-xhigh`、`carbon`、`carbon-medium`、`carbon-low`、`orchestrator` / `orchestrator-carbon`（`gemini-pro-orchestrator`）、`orchestrator-neon`（`gemini-pro-orchestrator-neon`）、`flash_lite`、`flash`、`pro` 或任意完整 `model_id`；`argon*` 与 `orchestrator-argon` 已自动映射并迁移至 Carbon；内置 Claude `opus`/`sonnet` 仅作人工特批冷备）/ `role`（语义角色：`g1-signer`、`g2-signer`、`g3-signer`、`orchestrator`、`orchestrator-neon`、`arch-review`、`arbiter` 等）/ `exact` / `title` / `timeout_seconds`。

## B. Antigravity → DSH

编辑 `~/.gemini/config/mcp_config.json`（不存在就新建）：

```json
{
  "mcpServers": {
    "dsh": {
      "command": "/usr/local/bin/node",
      "args": ["/path/to/agents-workflow/antigravity-bridge/dsh-mcp-server.mjs"],
      "env": {
        "DSH_HOME": "$HOME/.dsh",
        "DSH_PATCH": "/path/to/agents-workflow/antigravity-bridge/headless-account.patch.yml",
        "DSH_BACKEND": "sdk",
        "DSH_SDK_PROFILE": "sdk",
        "DSH_PROVIDER": "deepseek-account",
        "DSH_MODEL": "deepseek-flash",
        "DSH_REASONING_EFFORT": "high",
        "DSH_CWD": "/path/to/your-workspace"
      },
      "timeoutSeconds": 1800
    }
  }
}
```

改完配置后不用重启 IDE，跑一下 `node antigravity-bridge/refresh-antigravity-mcp.mjs` 让它热加载
（内部调 `RefreshMcpServers` 并打印各 server 状态与工具列表）；也可以在 IDE 侧栏
`…` → MCP Servers 里手动 reload。加载成功会看到 `dsh: MCP_SERVER_STATUS_READY [dsh_task]`。
首次调用默认走 **Ask** 授权，需要确认一次。

### 凭证：两种方式任选

1. **桌面账号（本机已验证，无需 API key）**：把 `headless-account.patch.yml` 的内容合并进
   `~/.dsh/profiles/sdk/cordis.patch.yml` 一次（若用 headless 后端则合并进
   `~/.dsh/profiles/headless/cordis.patch.yml`），之后桥就不必再传 `DSH_PATCH`。
   它把 provider 切到 `deepseek-account` 并确保 `authorization` / `credentials` /
   `deepseek-account` 三行可用，复用 `~/.dsh/.credentials.yaml` 里的登录态。
2. **API key**：给 MCP server 的 `env` 加 `DEEPSEEK_API_KEY`（或在启动 Antigravity 的 shell
   里 export）。

`dsh_task` 参数：`prompt` / `cwd` / `session_id`（续跑既有会话）/ `timeout_seconds`。

### 常驻 SDK 后端（默认）

`DSH_BACKEND=sdk`（默认）时，MCP server 内部维护**一个常驻的 `dsh --profile sdk` 进程**，
通过 DSH 的 SDK JSON-RPC 协议（`initialize` → `session/prompt` → `session/wait`）驱动任务，
不再每次冷启动。本机实测：首次调用约 1.8s（含进程启动），第二次约 0.7s。
把 `DSH_BACKEND` 改成 `headless` 即可退回“每次一个 `dsh --profile headless` 进程”的旧行为，
适合只跑单次任务或排查 SDK 兼容问题时使用。

### 会话被占用时的自动降级

`dsh_task` 传入一个正在桌面端打开的 `session_id` 会撞上 DSH 的单写锁
（`session/writer-held` / `already owned by an active write handle`）——会话日志是
append-only 的，同一 id 只允许一个活跃写句柄，跨进程还有 `session.lock` 的内核锁。
桥现在不再把硬报错抛给调用方，而是自动改为在**新会话**里执行，并在返回文本开头加一行：

```text
[bridge] requested session "…" is writer-held (…). Ran in a NEW session "…" instead; …
```

需要续跑时使用返回的新 session id；跨端交接仍以 `.tasks/` 文件为准。
`headless` 后端同样会重试一次（不带 `--session-id`）。

## C. Codex（第三种执行器）

Codex CLI 随 ChatGPT.app 分发，**不在 PATH 上**：

```text
/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex
```

认证复用 `~/.codex/auth.json`（ChatGPT 订阅），不需要 API key。桥把它包成两个入口：

- **DSH 侧**：`codex-dispatch.mjs`，默认 `gpt-6.2-sol` + `reasoning=high` + `read-only`；
  `CODEX_SANDBOX` 可覆盖默认权限，`--sandbox=danger-full-access` 可显式使用已授权的完全访问；
  `--write` 切 `workspace-write`，`--reasoning=high|xhigh` 控推理深度，`--json` 输出 thread id 与用量，`--resume=<id|last>` 续跑。
- **Antigravity 侧**：MCP 工具 `codex_task`，已注册在 `~/.gemini/config/mcp_config.json`；
  `model` 默认 `gpt-6.2-sol`（支持 `gpt-6.3-astra`），`reasoning_effort` 默认 `high`。
  本机按用户授权在该 server 的 `env` 中设置了 `CODEX_SANDBOX=danger-full-access`；
  每次调用仍可用 `sandbox=read-only|workspace-write|danger-full-access` 覆盖。

新任务现在保存为持久 Codex CLI 会话，不再添加 `--ephemeral`。MCP 返回 JSON 文本，
其中包括 `answer`、`threadId`、`desktopUrl`、`sandbox`、`exitCode` 和 `durationMs`。
续聊必须把返回的 `threadId` 传到 `resume`，优先用明确 ID，避免 `last` 在并行任务中选错会话。
这是 CLI 会话入口，不是桌面端的 `create_thread` 接口；可用 `desktopUrl` 打开指定会话，
不承诺自动加入桌面侧栏或切换页面。单独更改 `--thread-source` 未解决自动列入侧栏的问题，未保留该改动。

新建调用示例：

```json
{"prompt":"你的任务内容","cwd":"/你的工作目录"}
```

续聊调用示例：

```json
{"prompt":"按刚才的结果继续修改","cwd":"/你的工作目录","resume":"上次返回的 threadId"}
```

修改桥接或配置后运行 `node antigravity-bridge/refresh-antigravity-mcp.mjs` 热加载。
回归测试：`node --test antigravity-bridge/codex-lib.test.mjs`。
桥接只继承实际配置的代理，不再硬编码 `127.0.0.1:1082`；本机该端口无监听，
原 Codex MCP 配置中的三项失效代理已移除。失败时保留上游报错及会话 ID，便于定位和续跑。

```bash
node antigravity-bridge/codex-dispatch.mjs --reasoning=high --json "review src/auth.ts and list real bugs"
node antigravity-bridge/codex-dispatch.mjs --model=gpt-6.3-astra --reasoning=xhigh --read-only "minimal repro: ..."
node antigravity-bridge/codex-dispatch.mjs --write --reasoning=high --cwd=/path/to/repo "implement X and run the tests"
```

注意：每次调用有约 1.7–2.5 万输入 token 的固定开销（用户规则/上下文），只用于 10 分钟以上的深活或仲裁，不要拿它问小事。

## 工作原理

- **Antigravity 侧**：IDE 常驻一个 `language_server`，对外暴露
  `agentapi new-conversation` 与本地 HTTP RPC（`exa.language_server_pb.LanguageServerService/*`，
  `x-codeium-csrf-token` 鉴权）。桥的流程是：
  `new-conversation` → `WaitForConversationFullyIdle` → `GetCascadeTrajectorySteps`，
  从最后一条 `plannerResponse.modifiedResponse/response` 取出最终回答。
- **DSH 侧**：默认用 `dsh --profile sdk` 的 SDK JSON-RPC（一行一个 JSON-RPC 帧）：
  `initialize` 传入 `cwd` 与 provider/model，`session/prompt` 入队任务，`session/wait` 等任务结束，
  再从 `session.event` 通知里的 `assistant/message` 取最终文本。备用后端
  `dsh --profile headless` 则是官方一次性入口：任务从 stdin 读入、最终回答写 stdout。
- **为什么用 MCP 而不是 ACP**：DSH 自带 ACP server（`dsh --profile acp`，可被 Zed/JetBrains 等
  ACP 客户端驱动），但 Antigravity 只作为 ACP **server** 对外（`agy acp`），不作为 ACP client；
  两边共同支持的协议就是 MCP。等本机装上官方 `agy` CLI 后，DSH→Antigravity 可优先用
  `agy -p "任务" --output-format json`（官方 headless 接口），比内部的 agentapi 更稳。

## 注意事项

- `agentapi` 与语言服务器 RPC 属于 Antigravity **内部接口**，未公开承诺兼容；大版本升级可能
  失效。自动发现失败时桥会给出明确错误，可退回 `agy -p`。
- Antigravity 重启后 CSRF token 与端口都会变化，自动发现逻辑已覆盖；跨机器/远程使用则必须
  显式传环境变量。
- 两边权限模型不同：Antigravity 的 MCP 工具默认 Ask；DSH 侧执行任务时使用它自己的
  permission preset。桥等于把“完整本地 agent 能力”交给对方，请在可信环境使用。
- 长任务注意超时：Antigravity MCP 默认连接/调用超时较短，示例里已把 `timeoutSeconds` 调大；
  DSH 侧工具默认 900 秒。
- 常驻 SDK 进程由 MCP server 持有；Antigravity 退出或 MCP server 被回收时会一并关闭。
- 本次验证在 Antigravity 中创建了若干 `DSH bridge …` / `bridge verify` 测试会话，可直接在界面删除。

## 验证

```bash
./antigravity-bridge/verify.sh
```

等价于分别用 `mcp-test-client.mjs` 对两个 server 做 `initialize → tools/list → tools/call`。

## 正式派单试点

先准备 `.tasks/task-<id>.md` 和 `.tasks/reviews/task-<id>/` 中的 `scope.json`、`plan.md` 与 `R2-PLAN` 签署记录。用独立 Git 工作区执行。`dsh_task` 或 `codex_task` 首轮传 `formal: true`、`task_id`、`cwd`、`prompt`。旧调用可以继续用原参数。

回执里的 `waiting_input` 表示运行轮已停止，`pendingAsk` 给出问题、选项和 ID。拿到操作者明确的选择后，再传 `formal: true`、相同 `task_id`、`cwd`、`decision_id` 和从 0 开始的 `answer_index`。恢复参数取自账本。重复答复直接返回当前状态。`session_busy` 表示本次答复尚未交给执行端，原会话可用后可提交相同答复。`blocked` 保留现场，禁止自动恢复。检查并确认旧进程停止后，若需继续，重新审批并登记新任务。

首轮会记录实际模型、推理档位及运行权限。答复可省略模型和权限参数，桥会沿用所记录的值。显式冲突在领取答复前拒绝。旧账本使用已有的执行参数检查。

`scripts/dispatch-maintain.sh why task-<id>` 只读查看一单的执行轮次、问答与签署原因。超时加 60 秒后仍无结果，`status` 和 `why` 显示 `result_unknown`，`check` 报异常。原执行仍可以交回结果，此时不会重新派单。明确标记的 `dispatch-ask` 若只有可确认的格式错误，桥会尝试一次机械修复并保存原回执片段。解析仍有歧义时记录为 `blocked`，方便核查现场。

终审记录沿用前置审批里的作者 ID。执行结束后由签署方独立复核 `R2-DIFF`。暂存已复核的文件，在派单仓库运行 `scripts/dispatch-maintain.sh commit task-<id> -m "提交说明"`。此入口验证签署和暂存树，直接记录已验证的树，适用于试点普通单父提交。它不会调用 Git 的提交钩子；如项目依赖提交钩子，请继续使用项目原有提交入口并在 CI 接门禁。试点尚未接管普通 `git commit`。

## 飞书双向网关（私聊调度、Phase 2隔离写与定时值班）

在无需公网IP的前提下，通过本机`lark-cli`长连接从飞书接收私聊指令、自动分诊协同Antigravity/DSH/Codex，并把结果与用量刷新回飞书交互卡片：

- **自检配置**：`node antigravity-bridge/feishu-gateway.mjs --check`
- **前台启动**：`npm run feishu-gateway`（或 `node antigravity-bridge/feishu-gateway.mjs`）
- **macOS后台常驻（开机自启+掉线自动拉起）**：
  - 安装并启动：`scripts/feishu-service.sh install`
  - 日常管理：`scripts/feishu-service.sh status|logs|restart|stop|uninstall`
- **可选配置**（`$HOME/.agents-workflow/feishu-gateway.json`，不入库）：
  - `ownerOpenIds`：允许下达指令的飞书`open_id`白名单（默认自动读取`lark-cli auth status`的当前用户）
  - `allowedChatIds`：默认`[]`（仅限私聊，群聊默认拒绝）
  - `workspaces`：仓库别名映射，例如`{ "my-app": { "path": "/path/to/repo", "allowWrite": true } }`（常规对话默认只读；写操作必须走`@write`隔离分支与飞书确认卡）
  - `triageEngine`：默认分诊引擎（`antigravity` / `dsh` / `codex`）
  - `schedules`：定时巡检列表（`[{ "id": "daily-brief", "cron": "0 9 * * *", "workspace": "default", "prompt": "..." }]`）
- **默认引擎选型**：Antigravity使用`gemini-helium-high`（`auto` + `decompose`），Codex使用`gpt-6.3-astra`（`high`），DSH使用`deepseek-flash`（`high`）。
- **指令格式**：私聊直接发送问题即可；支持可选前缀：
  - `@repo:<别名>`、`@engine:dsh|codex|antigravity`、`@model:<型号>`（未写`@engine:`时按型号名自动识别引擎）、`@mode:ask|review|code`
  - `@write`（等同`@mode:code`）：创建独立`git worktree`（`feishu/<taskId>`分支），后台完成`R2-PLAN`独立评审后向飞书发**1张**写授权确认卡；执行后跑验收命令并由独立签署方完成`R2-DIFF`验签，再提供隔离分支提交确认（不碰主分支、不自动`push`）。
  - `@later:30m <任务>`：预约延后执行/复查；或`/new`（`@new`）清空上下文新开对话。
- **限流冷却与用量账单**：捕获`429` / `usage_limit_reached`后自动记录`limitedUntil`冷却期拦截重复打爆配额；每张完成卡附带本轮与当日Token/轮次统计。
- **上下文续聊**：同一私聊窗口下同一引擎/工作区/型号默认自动接续上一轮会话（Antigravity通过`agentapi send-message`续接，DSH/Codex通过`sessionId`/`threadId`续接；若旧会话失效则自动新开）。
- **卡片交互与兜底**：若飞书开发者后台已订阅`card.action.trigger`，可直接点击卡片按钮选择；若尚未订阅，网关会自动保持纯文本兜底模式，在私聊直接回复选项数字（如`1`、`2`）或`取消`即可继续。
