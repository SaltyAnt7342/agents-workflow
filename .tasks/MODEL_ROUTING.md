# 动态模型路由表（自动生成）

> 由 `antigravity-bridge/sync-models.mjs` 根据本机实时模型目录（Antigravity `GetCascadeModelConfigData`、`~/.codex/models_cache.json`、DSH 配置）自动生成与更新。
> 调用桥接时优先传语义 `role`（或 `model="auto"`），GPT仅选最新可见Astra，最低6.3，不回退。

## 当前最优角色路由

| 协作角色 | 执行方 | 当前选用模型 | 说明 |
| :--- | :--- | :--- | :--- |
| 拆单 / 探索 / G1 签署 | Antigravity | `gemini-helium-high` | 极速高性价比执行档 |
| 边界清晰的简单任务 | Antigravity | `gemini-pro-orchestrator-neon` | Neon 主脑 + Helium 分流 |
| 复杂任务定向与验收 | Antigravity | `gemini-pro-orchestrator` | Carbon 主脑 + Helium 分流 |
| G2 签署 / 深推理 | Antigravity | `gemini-4-neon-medium` | Deep reasoning 平衡档 |
| G3 高危终审 / 架构仲裁 | Antigravity | `gemini-4-carbon-high` | Long-horizon 顶配（替代 Argon） |
| 高吞吐编码 / 门禁 / 扇出 | DSH | `deepseek-v4.1-flash`（`deepseek-flash`） | `deepseek-account` 账号池 |
| 1M 长文档综合 | DSH | `kimi-k3.1-pro` | 超长上下文提炼 |
| 复杂执行 | Codex | `gpt-6.3-astra`（`high`） | 仅最新Astra |
| 常规审查 / 局部复核 | Codex | gpt-6.3-astra | medium / low |
| 死锁仲裁 | Codex | `gpt-6.3-astra`（`xhigh`） | 仅限疑难仲裁 |

## 已探测前代模型（自动让位于继任型号）

| 前代模型 | 状态提示 | 默认路由选用 |
| :--- | :--- | :--- |
| `gemini-4-hydrogen-high` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
| `gemini-4-hydrogen-xhigh` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
| `gemini-4-hydrogen-medium` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
| `gemini-4-hydrogen-low` | The precursor to Helium for speed and efficiency | `gemini-helium-high` |
