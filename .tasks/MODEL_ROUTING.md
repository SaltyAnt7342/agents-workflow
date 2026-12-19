# 动态模型路由表（自动生成）

> 由 `antigravity-bridge/sync-models.mjs` 根据本机实时模型目录（Antigravity `GetCascadeModelConfigData`、`~/.codex/models_cache.json`、DSH 配置）自动生成与更新。
> 调用桥接时优先传语义 `role`（或 `model="auto"`），新模型上线或旧模型退场时会自动切换至最优候选。

## 当前最优角色路由

| 协作角色 | 执行方 | 当前选用模型 | 说明 |
| :--- | :--- | :--- | :--- |
| 拆单 / 探索 / G1 签署 | Antigravity | `gemini-helium-high` | 极速高性价比执行档 |
| 就地闭环（≤3 文件） | Antigravity | `gemini-pro-orchestrator-neon` | Neon 主脑 + Helium 分流 |
| 复杂长程就地编排 | Antigravity | `gemini-pro-orchestrator` | Carbon 主脑 + Helium 分流 |
| G2 签署 / 深推理 | Antigravity | `gemini-4-neon-medium` | Deep reasoning 平衡档 |
| G3 高危终审 / 架构仲裁 | Antigravity | `gemini-4-carbon-high` | Long-horizon 顶配（替代 Argon） |
| 高吞吐编码 / 门禁 / 扇出 | DSH | `deepseek-v4.1-flash`（`deepseek-flash`） | `deepseek-account` 账号池 |
| 1M 长文档综合 | DSH | `kimi-k3.1-pro` | 超长上下文提炼 |
| 核心攻坚 / R1 & R2 起草 | Codex | `gpt-6.2-sol`（`high`） | 优先级最高的可见 Sol 模型 |
| 死锁仲裁 / 极难逻辑 | Codex | `gpt-6.3-astra`（`xhigh`） | 优先级最高的可见 Astra 模型 |

## 已探测前代模型（自动让位于继任型号）

| 前代模型 | 状态提示 | 默认路由选用 |
| :--- | :--- | :--- |
| `gemini-4-hydrogen-high` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
| `gemini-4-hydrogen-xhigh` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
| `gemini-4-hydrogen-medium` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
| `gemini-4-hydrogen-low` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
