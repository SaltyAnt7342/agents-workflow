import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { continueTask, discoverLanguageServer } from './lib.mjs';
import { renderFinalCard } from './feishu-card.mjs';
import {
  FeishuGateway,
  extractMessageText,
  inferEngineFromModel,
  isAuthorizedMessage,
  parseDirective,
  parseTextReplyForOpenCard,
} from './feishu-gateway.mjs';
import { FeishuStateStore, loadGatewayConfig } from './feishu-gateway-state.mjs';

const workDir = mkdtempSync(path.join(tmpdir(), 'feishu-gateway-test-'));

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
      const messageId = `om_mock_${seq}`;
      sent.push({ chatId, userId, idempotencyKey, card, messageId });
      return { messageId };
    },
    async patchCard({ messageId, card }) {
      patched.push({ messageId, card });
      return { ok: true };
    },
  };
}

function baseConfig(name, extra = {}) {
  const dir = mkdtempSync(path.join(workDir, `${name}-`));
  return {
    configPath: path.join(dir, 'feishu-gateway.json'),
    ownerOpenIds: ['ou_owner_1'],
    allowedChatIds: [],
    workspaces: {
      alpha: { alias: 'alpha', path: path.join(dir, 'repo-alpha'), access: 'read-only' },
    },
    defaultWorkspace: 'alpha',
    stateDir: path.join(dir, 'state'),
    triageEngine: 'dsh',
    maxReadConcurrency: 2,
    cardTtlMs: 60_000,
    ...extra,
  };
}

test('loadGatewayConfig enforces DM-only fail-closed defaults and clamps access to read-only', () => {
  const dir = mkdtempSync(path.join(workDir, 'cfg-'));
  const cfgFile = path.join(dir, 'feishu-gateway.json');
  writeFileSync(cfgFile, JSON.stringify({
    ownerOpenIds: ['ou_owner_1'],
    workspaces: {
      proj: { path: dir, access: 'workspace-write', defaultAccess: 'danger-full-access' },
    },
  }));
  const cfg = loadGatewayConfig({ configPath: cfgFile });
  assert.deepEqual(cfg.allowedChatIds, []);
  assert.equal(cfg.workspaces.proj.access, 'read-only');
  assert.equal(cfg.defaultWorkspace, 'proj');
});

test('isAuthorizedMessage rejects group chats when allowedChatIds is empty, non-owners, and bot senders', () => {
  const cfg = baseConfig('auth');
  assert.equal(isAuthorizedMessage({ chat_type: 'group', chat_id: 'oc_g1', sender_id: 'ou_owner_1', sender_type: 'user' }, cfg).ok, false);
  assert.equal(isAuthorizedMessage({ chat_type: 'p2p', chat_id: 'oc_dm', sender_id: 'ou_stranger', sender_type: 'user' }, cfg).ok, false);
  assert.equal(isAuthorizedMessage({ chat_type: 'p2p', chat_id: 'oc_dm', sender_id: 'ou_owner_1', sender_type: 'app' }, cfg).ok, false);
  assert.equal(isAuthorizedMessage({ chat_type: 'p2p', chat_id: 'oc_dm', sender_id: 'ou_owner_1', sender_type: 'user' }, cfg).ok, true);
});

test('extractMessageText & parseDirective strip mention placeholders and parse @repo/@engine/@mode cleanly', () => {
  const text = extractMessageText({ content: '@_user_1 @repo:alpha @engine:codex check build' });
  assert.equal(text, '@repo:alpha @engine:codex check build');
  const d = parseDirective(text);
  assert.equal(d.repoAlias, 'alpha');
  assert.equal(d.engine, 'codex');
  assert.equal(d.text, 'check build');
  assert.deepEqual(parseTextReplyForOpenCard('选 2', 3), { cancel: false, choice: 1 });
  assert.deepEqual(parseTextReplyForOpenCard('取消', 3), { cancel: true });
  assert.equal(parseTextReplyForOpenCard('99', 3), null);
});

test('FeishuGateway deduplicates replayed message_id and rejects unknown @repo aliases', async () => {
  const cfg = baseConfig('dedup');
  const store = new FeishuStateStore(cfg.stateDir);
  const transport = createMockTransport();
  let calls = 0;
  const gateway = new FeishuGateway({
    config: cfg,
    store,
    transport,
    executors: {
      async dsh() {
        calls += 1;
        return { answer: '只读分析完成。', sessionId: 'sess-1', engine: 'dsh' };
      },
      async codex() { throw new Error('unexpected'); },
      async antigravity() { throw new Error('unexpected'); },
    },
    log: () => {},
  });

  const event = {
    message_id: 'om_dup_1',
    chat_id: 'oc_dm_1',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '检查项目结构',
  };
  const first = await gateway.handleIncomingMessage(event);
  assert.equal(first.ok, true);
  const second = await gateway.handleIncomingMessage(event);
  assert.equal(second.duplicate, true);
  assert.equal(calls, 1);
  assert.equal(transport.sent.length, 1);
  assert.equal(transport.patched.length, 1);
  assert.match(transport.patched[0].card.header.title.content, /处理完成/);

  const badRepo = await gateway.handleIncomingMessage({
    ...event,
    message_id: 'om_bad_repo',
    content: '@repo:nonexistent 查看日志',
  });
  assert.equal(badRepo.ok, false);
  assert.match(transport.patched.at(-1).card.body.elements[0].content, /未知仓库别名/);
});

test('ambiguous workspace prompts selection card, enforces card CAS against double-clicks & unauthorized actors, and resumes cleanly', async () => {
  const cfg = baseConfig('multi-ws', {
    workspaces: {
      alpha: { alias: 'alpha', path: '/tmp/alpha', access: 'read-only' },
      beta: { alias: 'beta', path: '/tmp/beta', access: 'read-only' },
    },
    defaultWorkspace: null,
  });
  const store = new FeishuStateStore(cfg.stateDir);
  const transport = createMockTransport();
  const seen = [];
  const gateway = new FeishuGateway({
    config: cfg,
    store,
    transport,
    executors: {
      async dsh({ cwd }) {
        seen.push({ engine: 'dsh', cwd });
        return {
          answer: '需要确认分支\n~~~dispatch-ask\n{"question":"看哪个模块？","options":["网关","账本"]}\n~~~',
          sessionId: 'dsh-sess-99',
          engine: 'dsh',
        };
      },
      async codex() { throw new Error('unexpected'); },
      async antigravity() { throw new Error('unexpected'); },
    },
    log: () => {},
  });

  const step1 = await gateway.handleIncomingMessage({
    message_id: 'om_multi_1',
    chat_id: 'oc_dm_1',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '帮我看一下现状',
  });
  assert.equal(step1.status, 'waiting_input');
  const wsCardId = step1.cardId;

  // Unauthorized operator rejected
  const unauth = await gateway.handleCardTriggerEvent({
    operator_id: 'ou_evil',
    action_value: JSON.stringify({ cardId: wsCardId, choice: 1 }),
  });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.reason, 'unauthorized_operator');

  // Double-click race: only one succeeds, second sees already_claimed
  const [clickA, clickB] = await Promise.all([
    gateway.handleCardTriggerEvent({
      operator_id: 'ou_owner_1',
      action_value: JSON.stringify({ cardId: wsCardId, choice: 1 }),
    }),
    gateway.handleCardTriggerEvent({
      operator_id: 'ou_owner_1',
      action_value: JSON.stringify({ cardId: wsCardId, choice: 0 }),
    }),
  ]);
  const successes = [clickA, clickB].filter((r) => r.ok);
  const rejects = [clickA, clickB].filter((r) => !r.ok);
  assert.equal(successes.length, 1);
  assert.equal(rejects.length, 1);
  assert.equal(rejects[0].reason, 'already_claimed');
  assert.deepEqual(seen, [{ engine: 'dsh', cwd: '/tmp/beta' }]);

  // Worker emitted dispatch-ask -> now an open clarify card exists -> use text-reply fallback "2"
  gateway.executors.dsh = async ({ cwd, sessionId, prompt }) => {
    seen.push({ engine: 'dsh-resumed', cwd, sessionId, prompt });
    return { answer: '已完成账本只读分析。', sessionId, engine: 'dsh' };
  };
  const step3 = await gateway.handleIncomingMessage({
    message_id: 'om_text_reply_1',
    chat_id: 'oc_dm_1',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '2',
  });
  assert.equal(step3.ok, true);
  assert.equal(step3.selectedOption, '账本');
  assert.equal(seen[1].sessionId, 'dsh-sess-99');
  assert.match(seen[1].prompt, /账本/);
  assert.match(transport.patched.at(-1).card.header.title.content, /处理完成/);
});

test('triage delegates to codex read-only and reconcileOnStartup marks interrupted runs cleanly', async () => {
  const cfg = baseConfig('triage');
  const store = new FeishuStateStore(cfg.stateDir);
  const transport = createMockTransport();
  const gateway = new FeishuGateway({
    config: cfg,
    store,
    transport,
    executors: {
      async dsh() {
        return {
          answer: JSON.stringify({ delegate: 'codex', reason: '需要深度代码审校', prompt: '审查状态机并发风险' }),
          sessionId: 'dsh-triage-1',
          engine: 'dsh',
        };
      },
      async codex({ prompt }) {
        assert.match(prompt, /审查状态机并发风险/);
        return { answer: '未发现竞态，3处边界已确认。', sessionId: 'thread-codex-1', engine: 'codex' };
      },
      async antigravity() { throw new Error('unexpected'); },
    },
    log: () => {},
  });

  await gateway.handleIncomingMessage({
    message_id: 'om_triage_1',
    chat_id: 'oc_dm_1',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '深度审查并发安全性',
  });
  assert.match(transport.patched.at(-1).card.body.elements[0].content, /dsh分诊 → codex/);
  assert.match(transport.patched.at(-1).card.body.elements[0].content, /未发现竞态/);

  // Simulate crash mid-flight
  store.claimMessage({
    messageId: 'om_crashed_1',
    chatId: 'oc_dm_1',
    chatType: 'p2p',
    senderId: 'ou_owner_1',
    text: '进行中崩溃',
  });
  store.updateMessage('om_crashed_1', { status: 'running', replyMessageId: 'om_mock_99' });

  const interrupted = await gateway.reconcileOnStartup();
  assert.equal(interrupted.length, 1);
  assert.equal(store.readMessage('om_crashed_1').status, 'interrupted');
  assert.equal(transport.patched.at(-1).messageId, 'om_mock_99');
  assert.match(transport.patched.at(-1).card.header.title.content, /上一轮未完成/);
});

test('card TTL expiration rejects stale clicks and oversized final card stays under 24KB', () => {
  const cfg = baseConfig('ttl');
  const store = new FeishuStateStore(cfg.stateDir);
  store.createCard({
    cardId: 'card_expired_1',
    kind: 'clarify',
    ownerOpenId: 'ou_owner_1',
    allowedOwners: ['ou_owner_1'],
    chatId: 'oc_dm_1',
    messageId: 'om_1',
    options: ['A', 'B'],
    expiresAtMs: 1000,
    context: {},
  });
  const res = store.claimCardAction({
    cardId: 'card_expired_1',
    operatorId: 'ou_owner_1',
    choice: 0,
    nowMs: 2000,
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'card_expired');

  const big = renderFinalCard({
    title: '长输出测试',
    summary: 'x'.repeat(40_000),
  });
  assert.ok(Buffer.byteLength(JSON.stringify(big), 'utf8') <= 24 * 1024);
});

test('feishu-service.sh print-plist emits valid launchd config with PATH and KeepAlive', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const serviceSh = path.resolve(here, '..', 'scripts', 'feishu-service.sh');
  const plist = execFileSync('bash', [serviceSh, 'print-plist'], { encoding: 'utf8' });
  assert.match(plist, /<key>Label<\/key>\s*<string>com\.agents-workflow\.feishu-gateway<\/string>/);
  assert.match(plist, /feishu-gateway\.mjs/);
  assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(plist, /\.local\/bin/);
});

test('parseDirective parses @model and @new and infers engine from model name', () => {
  assert.equal(inferEngineFromModel('gpt-6.3-astra'), 'codex');
  assert.equal(inferEngineFromModel('gemini-4-carbon-high'), 'antigravity');
  assert.equal(inferEngineFromModel('deepseek-flash'), 'dsh');

  const d1 = parseDirective('@model:gemini-4-carbon-high @new 深度分析一下');
  assert.equal(d1.engine, 'antigravity');
  assert.equal(d1.model, 'gemini-4-carbon-high');
  assert.equal(d1.fresh, true);
  assert.equal(d1.text, '深度分析一下');

  const d2 = parseDirective('@model:gpt-6.2-sol 帮我审一下');
  assert.equal(d2.engine, 'codex');
  assert.equal(d2.model, 'gpt-6.2-sol');
  assert.equal(d2.fresh, false);
});

test('FeishuGateway continues DM context for Antigravity, handles stale-session fallback, and resets on /new', async () => {
  const cfg = baseConfig('antigravity-cont', { triageEngine: 'antigravity' });
  const store = new FeishuStateStore(cfg.stateDir);
  const transport = createMockTransport();
  const seen = [];
  let failStaleOnce = false;

  const gateway = new FeishuGateway({
    config: cfg,
    store,
    transport,
    executors: {
      async dsh() { throw new Error('unexpected'); },
      async codex() { throw new Error('unexpected'); },
      async antigravity({ prompt, sessionId, model }) {
        seen.push({ prompt, sessionId: sessionId || null, model: model || null });
        if (failStaleOnce && sessionId === 'conv-ag-1') {
          failStaleOnce = false;
          throw new Error('conversation expired');
        }
        return {
          answer: sessionId ? '接续上一轮继续分析完毕。' : '第一轮分析完毕。',
          sessionId: sessionId || `conv-ag-${seen.length}`,
          engine: 'antigravity',
        };
      },
    },
    log: () => {},
  });

  // Turn 1: fresh Antigravity conversation
  await gateway.handleIncomingMessage({
    message_id: 'om_ag_1',
    chat_id: 'oc_dm_ag',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '国外卖什么小商品容易火？',
  });
  assert.equal(seen[0].sessionId, null);
  assert.match(transport.patched.at(-1).card.body.elements[0].content, /antigravity \(只读闭环 @alpha\)/);

  // Turn 2: automatically continues conv-ag-1
  await gateway.handleIncomingMessage({
    message_id: 'om_ag_2',
    chat_id: 'oc_dm_ag',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '那欧洲市场呢？',
  });
  assert.equal(seen[1].sessionId, 'conv-ag-1');
  assert.match(transport.patched.at(-1).card.body.elements[0].content, /antigravity \(续聊 @alpha\)/);

  // Turn 3: stale session error falls back automatically to a fresh session
  failStaleOnce = true;
  await gateway.handleIncomingMessage({
    message_id: 'om_ag_3',
    chat_id: 'oc_dm_ag',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '再看看东南亚',
  });
  assert.equal(seen[2].sessionId, 'conv-ag-1');
  assert.equal(seen[3].sessionId, null);
  assert.match(transport.patched.at(-1).card.body.elements[0].content, /新开会话/);

  // Turn 4: standalone /new clears active sessions
  const reset = await gateway.handleIncomingMessage({
    message_id: 'om_ag_4',
    chat_id: 'oc_dm_ag',
    chat_type: 'p2p',
    sender_id: 'ou_owner_1',
    sender_type: 'user',
    content: '/new',
  });
  assert.equal(reset.clearedSessions, true);
  assert.equal(store.getActiveSession('oc_dm_ag', 'antigravity:alpha:default'), null);
});

test('discoverLanguageServer reads Antigravity hub_*.json daemon files when CLI --csrf_token is absent', async () => {
  const dir = mkdtempSync(path.join(workDir, 'daemon-'));
  const server = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ instanceId: 'inst-test-1', status: 'ok' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const prevAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  delete process.env.ANTIGRAVITY_LS_ADDRESS;
  delete process.env.ANTIGRAVITY_CSRF_TOKEN;

  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `hub_${port}.json`), JSON.stringify({
      httpPort: port,
      csrfToken: 'csrf-from-hub-file',
      pid: process.pid,
    }));
    const found = await discoverLanguageServer({ daemonDir: dir });
    assert.deepEqual(found, {
      address: `127.0.0.1:${port}`,
      csrf: 'csrf-from-hub-file',
    });
  } finally {
    if (prevAddr !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prevAddr;
    if (prevCsrf !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('continueTask resolves when agentapi send-message injects CORTEX_STEP_TYPE_SYSTEM_MESSAGE', async () => {
  const dir = mkdtempSync(path.join(workDir, 'cont-rpc-'));
  const fakeAgentapi = path.join(dir, 'agentapi');
  const steps = [
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '第一轮回复' } },
  ];
  writeFileSync(fakeAgentapi, '#!/bin/sh\necho "{}"\n', { mode: 0o755 });

  let calls = 0;
  const server = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ instanceId: 'inst-cont', status: 'ok' }));
      return;
    }
    if (req.url?.endsWith('/GetCascadeTrajectorySteps')) {
      calls += 1;
      if (calls === 2) {
        steps.push(
          { type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE' },
          { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '第一轮回复' } },
        );
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ steps }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const prevAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  process.env.ANTIGRAVITY_LS_ADDRESS = `127.0.0.1:${port}`;
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-csrf';

  try {
    const out = await continueTask('conv-test-1', 'hi', { agentapiBin: fakeAgentapi, timeoutMs: 10_000 });
    assert.equal(out.conversationId, 'conv-test-1');
    assert.equal(out.answer, '第一轮回复');
  } finally {
    if (prevAddr !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prevAddr;
    else delete process.env.ANTIGRAVITY_LS_ADDRESS;
    if (prevCsrf !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    else delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    await new Promise((resolve) => server.close(resolve));
  }
});
