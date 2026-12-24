# task-<id>

状态：pending
task_id：task-<id>                 # 必填；须与文件名 task-<id>.md 的 stem 一致，用于账本与评审路径匹配
创建：<YYYY-MM-DD HH:MM>
目标：<一句话说清要什么>
执行者：DSH | Codex(Astra)
author_id：<vendor/model#instance> # 如 deepseek/deepseek-v4.1-flash#<sess> 或 codex/gpt-6.3-astra#<thread>；必须回避自审
gate_class：G2                     # G0 | G1 | G2 | G3；缺省 G2，只升不降
base_commit：<40-hex>              # 评审基线；rebase/追加提交需重评
scope_manifest：.tasks/reviews/<id>/scope.json
plan：.tasks/reviews/<id>/plan.md  # R1/R2-PLAN 所审计划
验收命令：`CI=true timeout 120 <cmd>`
允许改动：<路径或文件白名单>
禁止改动：<路径>
依赖：<无 / task-x>
max_steps：8                       # 模型请求上限，跨会话累计
max_calls：8                       # 兼容别名；与 max_steps 不一致会报错
budget_cny：0.30                   # 任务累计金额上限
review_reserve_cny：0.05           # 评审预留；不足不构成跳审理由
timeout_seconds：600               # 墙钟；到期真实中断
fresh：false                       # true 时新建上下文，但继承已用步数/金额
model：deepseek-v4.1-flash          # 账号池默认 deepseek-flash；Codex 写码填 最新Astra（当前gpt-6.3-astra）
reasoning：low                     # DSH工具循环low。Codex按role选档
role：review                       # Codex按需填写 discussion/recheck=low、review=medium、coding/hard-logic=high、arbiter=xhigh
escalation_reason：                # 常规角色升至high/xhigh时必填，勿含敏感内容
审查材料：<目标、路径与diff、测试证据、上轮问题、本轮风险和可续跑的线程>
review：
  r1_required：true
  r2_plan_required：true
  r2_diff_required：true
  r2_drafter_id：codex/gpt-6.3-astra#<thread> # Codex 为作者时改为 deepseek/deepseek-v4.1-flash#<sess>
  r2_signer_id：google/gemini-4-neon-medium#<sess> # G1: gemini-helium-high; G2: gemini-4-neon-medium; G3: gemini-4-carbon-high（备选 neon-xhigh，非 Codex、非作者）
  signer_policy：non-codex, non-author, independent-read
备注：<可选上下文；不要贴大段源码，DSH 会自己读文件>

---

<!-- 结果写到同目录的 task-<id>.result.md，格式如下 -->

# task-<id>.result

状态：PASS | FAIL | FROZEN | BLOCKED
task_id：<id>
session_id：<最后使用的会话 id；续跑用>
codex_thread：<Codex thread id，续跑用；没用到就写 ->
steps_used：<n>/<max_steps>
calls_used：<n>/<max_calls>
cost_cny：<实际金额>/<budget_cny>
context_peak：<如 62K>
abort_reason：-                    # 触线/冻结时必填，如 [ABORT] step budget exceeded (8/8)
ledger_version：<n>
r0_review_id：<rvw-... / ->
r0_machine_check：true | false
r1_review_id：<rvw-... / ->
r2_plan_review_id：<rvw-... / ->
r2_diff_review_id：<rvw-... / ->
review_tuple：
  base_commit：<40-hex>
  scope_hash：<sha256:...>
  plan_hash：<sha256:...>
  diff_hash：<sha256:...>
  reviewer_id：<R2 signer>
review_status：<PASS / FAIL / BLOCKED / 缺失>
评审证据：DSH 未写入 .tasks/reviews/**   # 必须如实声明
改动文件：<列表>
验收摘要：<命令 + 结果>
失败原因：<FAIL 时必填，附最小复现>
现场：<冻结时必填：diff 摘要/hash、最后通过的闸门、已尝试修复>
下一步：<建议 / 仲裁结论>
