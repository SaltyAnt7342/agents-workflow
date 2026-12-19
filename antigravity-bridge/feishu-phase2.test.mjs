import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { FeishuGateway, parseDirective } from './feishu-gateway.mjs';
import { FeishuStateStore } from './feishu-gateway-state.mjs';
import {
  FeishuOpsTracker,
  detectRateLimit,
  matchesCron,
  parseDelaySpec,
  parseLaterBlock,
} from './feishu-scheduler.mjs';
import { validateScopeFiles } from './feishu-write-workflow.mjs';

const workDir = mkdtempSync(path.join(tmpdir(), 'feishu-phase2-test-'));

after(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function createMockTransport() {
  let seq = 0;
  const sent = [];
  const patched = [];
  return {
    sent,
    patched,
    async sendCard({ chatId, userId, idempotencyKey, card }) {
      seq += 1;
      const messageId = `om_p2_${seq}`;
      sent.push({ chatId, userId, idempotencyKey, card, messageId });
      return { messageId };
    },
    async patchCard({ messageId, card }) {
      patched.push({ messageId, card });
      return { ok: true };
    },
  };
}

function initTempGitRepo(name) {
  const repo = mkdtempSync(path.join(workDir, `${name}-repo-`));
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Tester']);
  writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n');
  writeFileSync(path.join(repo, 'app.test.mjs'), "import assert from 'node:assert/strict';\nimport { value } from './app.js';\nassert.equal(value >= 1, true);\n");
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);
  return repo;
}

test('validateScopeFiles rejects traversal, .tasks, .git, and absolute paths', () => {
  assert.throws(() => validateScopeFiles(['../secret.js']), /unsafe scope path/);
  assert.throws(() => validateScopeFiles(['.tasks/task-1.md']), /unsafe scope path/);
  assert.throws(() => validateScopeFiles(['.git/HEAD']), /unsafe scope path/);
  assert.throws(() => validateScopeFiles(['/etc/passwd']), /unsafe scope path/);
  assert.deepEqual(validateScopeFiles([{ path: './src/a.js', op: 'modify' }]), [{ path: 'src/a.js', op: 'modify' }]);
});

test('Phase 2 isolated worktree write lifecycle: R2-PLAN -> approval -> formal_ask -> R2-DIFF -> commit on isolated branch', async () => {
  const repo = initTempGitRepo('full');
  const mainHeadBefore = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const stateDir = path.join(workDir, 'state-full');
  const store = new FeishuStateStore(stateDir);
  const transport = createMockTransport();

  let codexTurns = 0;
  const gateway = new FeishuGateway({
    config: {
      ownerOpenIds: ['ou_owner_1'],
      allowedChatIds: [],
      workspaces: {
        demo: { alias: 'demo', path: repo, access: 'read-only', allowWrite: true, allowCommit: false },
      },
      defaultWorkspace: 'demo',
      schedules: [],
      stateDir,
      triageEngine: 'antigravity',
      maxReadConcurrency: 2,
      cardTtlMs: 60_000,
    },
    store,
    transport,
    executors: {
      async antigravity({ prompt }) {
        if (prompt.includes('Plan a tightly scoped')) {
          return {
            answer: JSON.stringify({
              goal: '将 value 改为 42',
              gate_class: 'G1',
              files: [{ path: 'app.js', op: 'modify' }],
              max_changed_lines: 50,
              test_command: 'node app.test.mjs',
              plan_steps: ['更新 app.js 常量为 42', '运行 node app.test.mjs'],
            }),
            sessionId: 'ag-plan-1',
            engine: 'antigravity',
          };
        }
        return {
          answer: JSON.stringify({ verdict: 'PASS', summary: '独立核验通过', findings: [] }),
          sessionId: 'ag-sign-1',
          engine: 'antigravity',
        };
      },
      async dsh() {
        return {
          answer: JSON.stringify({ verdict: 'PASS', summary: 'Drafter 核验通过', findings: [] }),
          sessionId: 'dsh-draft-1',
          engine: 'dsh',
        };
      },
      async codex({ cwd, resume }) {
        codexTurns += 1;
        if (!resume) {
          return {
            answer: '需要确认常量值\n~~~dispatch-ask\n{"question":"确认把 value 改为 42 吗？","options":["确认改为 42","改为 2"]}\n~~~',
            sessionId: 'codex-thread-wt-1',
            engine: 'codex',
          };
        }
        writeFileSync(path.join(cwd, 'app.js'), 'export const value = 42;\n');
        return {
          answer: '已更新 app.js 为 42 并验证通过。',
          sessionId: resume,
          usage: { input_tokens: 500, output_tokens: 120 },
          engine: 'codex',
        };
      },
    },
    log: () => {},
  });

  // 1. User sends @write message -> gateway prepares worktree + R2-PLAN + sends 1 approval card
  await gateway.handleIncomingMessage({
    message_id: 'om_p2_msg_1',
    chat_id: 'oc_dm_p2',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '@write 把 app.js 的 value 改成 42',
  });

  const msgRec = store.readMessage('om_p2_msg_1');
  assert.equal(msgRec.status, 'waiting_input');
  const approveCard = store.readCard(msgRec.cardId);
  assert.equal(approveCard.kind, 'write_approval');
  const { planMeta } = approveCard.context;
  assert.equal(existsSync(planMeta.worktreePath), true);
  // Main checkout MUST remain completely untouched
  assert.equal(readFileSync(path.join(repo, 'app.js'), 'utf8'), 'export const value = 1;\n');

  // 2. Operator clicks approve -> Codex pauses on formal_ask
  await gateway.handleCardTriggerEvent({
    operator_id: 'ou_owner_1',
    action_value: JSON.stringify({ cardId: approveCard.cardId, choice: 0 }),
  });
  const afterApprove = store.readMessage('om_p2_msg_1');
  assert.equal(afterApprove.status, 'waiting_input');
  const askCard = store.readCard(afterApprove.cardId);
  assert.equal(askCard.kind, 'formal_ask');

  // 3. Operator picks option 0 -> Codex edits worktree, test passes, R2-DIFF passes -> commit_approval card issued
  await gateway.handleCardTriggerEvent({
    operator_id: 'ou_owner_1',
    action_value: JSON.stringify({ cardId: askCard.cardId, choice: 0 }),
  });
  assert.equal(codexTurns, 2);
  const afterDiff = store.readMessage('om_p2_msg_1');
  assert.equal(afterDiff.status, 'completed');
  assert.match(afterDiff.r2DiffReviewId, /^rvw-diff-/);
  assert.equal(readFileSync(path.join(planMeta.worktreePath, 'app.js'), 'utf8'), 'export const value = 42;\n');
  assert.equal(readFileSync(path.join(repo, 'app.js'), 'utf8'), 'export const value = 1;\n');

  // 4. Operator clicks commit on commit_approval card -> commits ONLY to isolated branch feishu/<taskId>
  const commitCard = store.readCard(afterDiff.commitCardId);
  assert.equal(commitCard.kind, 'commit_approval');
  const commitRes = await gateway.handleCardTriggerEvent({
    operator_id: 'ou_owner_1',
    action_value: JSON.stringify({ cardId: commitCard.cardId, choice: 0 }),
  });
  assert.equal(commitRes.ok, true);
  assert.match(commitRes.commitSha, /^[0-9a-f]{40}$/);

  const mainHeadAfter = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const branchHead = execFileSync('git', ['-C', repo, 'rev-parse', planMeta.branch], { encoding: 'utf8' }).trim();
  assert.equal(mainHeadAfter, mainHeadBefore);
  assert.equal(branchHead, commitRes.commitSha);
});

test('Phase 2 cancel on write_approval removes isolated worktree and branch', async () => {
  const repo = initTempGitRepo('cancel');
  const stateDir = path.join(workDir, 'state-cancel');
  const store = new FeishuStateStore(stateDir);
  const transport = createMockTransport();

  const gateway = new FeishuGateway({
    config: {
      ownerOpenIds: ['ou_owner_1'],
      allowedChatIds: [],
      workspaces: { demo: { alias: 'demo', path: repo, access: 'read-only', allowWrite: true } },
      defaultWorkspace: 'demo',
      schedules: [],
      stateDir,
      triageEngine: 'antigravity',
      maxReadConcurrency: 2,
      cardTtlMs: 60_000,
    },
    store,
    transport,
    executors: {
      async antigravity({ prompt }) {
        if (prompt.includes('Plan a tightly scoped')) {
          return {
            answer: JSON.stringify({ goal: '测试取消', files: [{ path: 'app.js', op: 'modify' }], test_command: 'node app.test.mjs' }),
            sessionId: 'ag-p',
            engine: 'antigravity',
          };
        }
        return { answer: JSON.stringify({ verdict: 'PASS', summary: 'ok' }), sessionId: 'ag-s', engine: 'antigravity' };
      },
      async dsh() { return { answer: JSON.stringify({ verdict: 'PASS', summary: 'ok' }), sessionId: 'd-1', engine: 'dsh' }; },
      async codex() { throw new Error('should not execute'); },
    },
    log: () => {},
  });

  await gateway.handleIncomingMessage({
    message_id: 'om_p2_cancel',
    chat_id: 'oc_dm_c',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '@write 取消测试',
  });
  const rec = store.readMessage('om_p2_cancel');
  const card = store.readCard(rec.cardId);
  const wtPath = card.context.planMeta.worktreePath;
  assert.equal(existsSync(wtPath), true);

  const cancelled = await gateway.handleCardTriggerEvent({
    operator_id: 'ou_owner_1',
    action_value: JSON.stringify({ cardId: card.cardId, cancel: true }),
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(existsSync(wtPath), false);
});

test('cron matcher, @later scheduling, dispatch-later block, rate-limit cooldown, and usage display', async () => {
  assert.equal(matchesCron('0 9 * * 1-5', new Date(2026, 11, 21, 9, 0)), true); // Mon Dec 21 2026 09:00
  assert.equal(matchesCron('0 9 * * 1-5', new Date(2026, 11, 19, 9, 0)), false); // Sat
  assert.equal(matchesCron('*/15 * * * *', new Date(2026, 11, 19, 10, 30)), true);
  assert.equal(parseDelaySpec('30m'), 30 * 60_000);

  const laterParsed = parseLaterBlock('先观察一下。\n~~~dispatch-later\n{"delaySeconds":120,"reason":"等CI跑完","prompt":"检查CI状态"}\n~~~');
  assert.equal(laterParsed.cleanAnswer, '先观察一下。');
  assert.equal(laterParsed.later.delayMs, 120_000);

  const d = parseDirective('@later:10m @engine:dsh 检查构建');
  assert.equal(d.laterDelayMs, 10 * 60_000);
  assert.equal(d.engine, 'dsh');
  assert.equal(d.text, '检查构建');

  const rl = detectRateLimit('API error: usage_limit_reached, resets at 2030-01-01T00:00:00Z', Date.parse('2029-12-31T23:30:00Z'));
  assert.equal(rl.limitedUntil, '2030-01-01T00:00:00.000Z');

  const stateDir = path.join(workDir, 'state-ops');
  const store = new FeishuStateStore(stateDir);
  const ops = new FeishuOpsTracker(stateDir);
  const transport = createMockTransport();

  let dshCalls = 0;
  let codexCalls = 0;
  const gateway = new FeishuGateway({
    config: {
      ownerOpenIds: ['ou_owner_1'],
      allowedChatIds: [],
      workspaces: { demo: { alias: 'demo', path: workDir, access: 'read-only' } },
      defaultWorkspace: 'demo',
      schedules: [
        { id: 'morning-brief', cron: '0 9 * * *', workspace: 'demo', engine: 'dsh', prompt: '生成早报' },
      ],
      stateDir,
      triageEngine: 'dsh',
      maxReadConcurrency: 2,
      cardTtlMs: 60_000,
    },
    store,
    ops,
    transport,
    executors: {
      async dsh({ prompt }) {
        dshCalls += 1;
        if (prompt.includes('触发复查')) {
          return {
            answer: '已开始跟踪\n~~~dispatch-later\n{"delaySeconds":60,"reason":"1分钟后复查","prompt":"复查结果"}\n~~~',
            sessionId: 'dsh-l-1',
            usage: { input_tokens: 1000, output_tokens: 200 },
            engine: 'dsh',
          };
        }
        return {
          answer: '巡检一切正常。',
          sessionId: 'dsh-cron-1',
          usage: { input_tokens: 400, output_tokens: 100 },
          engine: 'dsh',
        };
      },
      async codex() {
        codexCalls += 1;
        throw new Error('429 rate limit exceeded, retry-after: 300s');
      },
      async antigravity() { throw new Error('unused'); },
    },
    log: () => {},
  });

  // 1. Usage display & ~~~dispatch-later scheduling
  await gateway.handleIncomingMessage({
    message_id: 'om_ops_1',
    chat_id: 'oc_ops',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '触发复查',
  });
  const card1Text = transport.patched.at(-1).card.body.elements[0].content;
  assert.match(card1Text, /1,200 tokens/);
  assert.match(card1Text, /已预约延后复查/);

  // 2. Cron slot fires once at 09:00 and deduplicates same minute
  const nineAm = new Date(2026, 11, 19, 9, 0, 5);
  const runA = await gateway.runDueScheduledJobs(nineAm);
  const runB = await gateway.runDueScheduledJobs(new Date(2026, 11, 19, 9, 0, 35));
  assert.equal(runA.some((r) => r.type === 'cron' && r.id === 'morning-brief'), true);
  assert.equal(runB.some((r) => r.type === 'cron'), false);

  // 3. Due later job wakes up 65s later
  const dueLaterRun = await gateway.runDueScheduledJobs(new Date(Date.now() + 65_000));
  assert.equal(dueLaterRun.some((r) => r.type === 'later'), true);
  assert.equal(dshCalls, 3);

  // 4. Codex rate limit triggers limitedUntil cooldown and blocks immediate retry
  await gateway.handleIncomingMessage({
    message_id: 'om_rl_1',
    chat_id: 'oc_ops',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '@engine:codex 测试限流',
  });
  await gateway.handleIncomingMessage({
    message_id: 'om_rl_2',
    chat_id: 'oc_ops',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '@engine:codex 再次重试',
  });
  assert.equal(codexCalls, 1);
  assert.match(transport.patched.at(-1).card.header.title.content, /限流冷却中/);
});
