import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { captureGitState } from './run-ledger.mjs';
import { formalTimeoutMs, runFormalTurn } from './formal-dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const taskId = 'task-formal-demo';
const baseFile = 'sample.txt';
const run = promisify(execFile);
const sha = (data) => 'sha256:' + createHash('sha256').update(data).digest('hex');

function fixture(t, author = 'deepseek') {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dispatch-formal-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Dispatch test');
  git('config', 'user.email', 'dispatch@example.test');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(cwd, baseFile), 'baseline\n');
  git('add', baseFile);
  git('commit', '-qm', 'baseline');
  const base = git('rev-parse', 'HEAD');
  const tasksDir = path.join(cwd, '.tasks');
  const runsDir = path.join(tasksDir, 'runs');
  const reviews = path.join(tasksDir, 'reviews', taskId);
  mkdirSync(reviews, { recursive: true });
  const reviewFile = (gate) => path.join(reviews, gate + '.json');
  const ledgerFile = path.join(runsDir, taskId + '.json');
  const planFile = path.join(reviews, 'plan.md');
  const scopeFile = path.join(reviews, 'scope.json');
  const planBytes = 'Change the sample line.\n';
  const scope = {
    base_commit: base, files: [{ base_blob: git('rev-parse', 'HEAD:' + baseFile), op: 'modify', path: baseFile }],
    forbidden: ['.tasks'], gate_class: 'G1', max_changed_lines: 8, max_files: 1, schema: 'dsh.scope.v2.2',
    spec_version: '2.2.0', task_id: taskId,
  };
  const signer = 'google/test-signer#test';
  const plan = {
    review_id: 'rvw-test-plan', task_id: taskId, gate: 'R2-PLAN', gate_class: 'G1', verdict: 'PASS',
    author_id: author + '/test-author#test', drafter_id: (author === 'deepseek' ? 'codex' : 'deepseek') + '/test-drafter#test', signer_id: signer,
    tuple: { task_id: taskId, base_commit: base, plan_hash: sha(planBytes), scope_hash: sha(JSON.stringify(scope)),
      diff_hash: null, reviewer_id: signer },
  };
  writeFileSync(path.join(tasksDir, taskId + '.md'), 'task_id: ' + taskId + '\n');
  writeFileSync(planFile, planBytes);
  writeFileSync(scopeFile, JSON.stringify(scope, null, 2));
  writeFileSync(reviewFile('R2-PLAN'), JSON.stringify(plan));
  const signDiff = (diffHash = captureGitState(cwd).diffHash, overrides = {}) => {
    writeFileSync(reviewFile('R2-DIFF'), JSON.stringify({
      ...plan, review_id: 'rvw-test-diff', gate: 'R2-DIFF', r2_plan_review_id: plan.review_id,
      tuple: { ...plan.tuple, diff_hash: diffHash }, ...overrides,
    }));
    return diffHash;
  };
  const maintain = (...args) => spawnSync('bash', [path.join(here, '../scripts/dispatch-maintain.sh'), ...args], {
    encoding: 'utf8', env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir }, timeout: 15000,
  });
  const commit = () => maintain('commit', taskId, '-m', 'reviewed sample');
  const seedFinished = (diffHash) => {
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(ledgerFile, JSON.stringify({
      taskId, cwd, baseCommit: base, status: 'completed', exitCode: 0, diffHash,
      attempts: [{ processExited: true }],
      formal: { seal: { reviewId: plan.review_id, scopeHash: plan.tuple.scope_hash, planHash: plan.tuple.plan_hash } },
    }));
  };
  return { cwd, git, base, runsDir, ledgerFile, planFile, reviewFile, signDiff, commit, maintain, seedFinished };
}

function mockDsh(dir) {
  const mock = path.join(dir, '.tasks', 'mock-dsh.mjs');
  writeFileSync(mock, [
    '#!' + process.execPath,
    "import { createInterface } from 'node:readline';",
    "import { appendFileSync } from 'node:fs';",
    "const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');",
    "const log = process.env.FORMAL_TEST_LOG;",
    'let session, prompt, waitId;',
    'function end() {',
    "  const fence = String.fromCharCode(96).repeat(3);",
    "  const ask = 'Need a decision.\\n' + fence + 'json\\n{\"question\":\"Which version?\",\"options\":[\"A\",\"B\"]}\\n' + fence;",
    "  const answer = prompt.includes('Operator answered') ? 'resolved' : ask;",
    "  out({ method: 'session.event', params: { sessionId: session, event: { type: 'assistant/message',",
    "    data: { message: { content: [{ type: 'text', text: answer }] } } } } });",
    "  out({ id: waitId, result: {} });",
    '}',
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    '  const { id, method, params, error } = JSON.parse(line);',
    "  if (method === 'initialize' && (params.model !== 'fixture-deepseek' || params.reasoningEffort !== 'low')) process.exit(9);",
    "  if (id === 'server-question') {",
    "    if (error?.code !== -32601) process.exit(8);",
    "    appendFileSync(log, 'native question rejected\\n');",
    '    end();',
    '    return;',
    '  }',
    "  if (method === 'session/resume' && process.env.FORMAL_TEST_BUSY) {",
    "    out({ id, error: { message: 'session/writer-held' } });",
    '    return;',
    '  }',
    "  if (method === 'session/prompt') {",
    '    session = params.sessionId; prompt = params.contentBlocks[0].text;',
    "    appendFileSync(log, 'prompt ' + session + '\\n');",
    '  }',
    "  if (method === 'session/wait') {",
    '    waitId = id;',
    "    if (prompt.includes('Operator answered')) setTimeout(end, 90);",
    "    else out({ id: 'server-question', method: 'user-questions/request' });",
    '    return;',
    '  }',
    '  out({ id, result: {} });',
    "  if (method === 'shutdown') process.exit(0);",
    '});',
  ].join('\n'), { mode: 0o700 });
  return mock;
}

test('formal DSH MCP exits, rejects native questions, preserves busy sessions and consumes a decision once', async (t) => {
  const f = fixture(t);
  const log = path.join(f.cwd, '.tasks', 'turns.log');
  const env = { ...process.env, DSH_BIN: mockDsh(f.cwd), DSH_BACKEND: 'sdk', DSH_CWD: f.cwd,
    DSH_MODEL: 'fixture-deepseek', DSH_REASONING_EFFORT: 'low',
    DISPATCH_RUNS_DIR: f.runsDir, BRIDGE_ALLOWED_ROOT: f.cwd, FORMAL_TEST_LOG: log, ANTIGRAVITY_NO_AUTO_SYNC: '1' };
  const call = async (args, extraEnv) => {
    const { stdout } = await run(process.execPath, [path.join(here, 'mcp-test-client.mjs'),
      path.join(here, 'dsh-mcp-server.mjs'), 'call', 'dsh_task',
      JSON.stringify({ formal: true, cwd: f.cwd, timeout_seconds: 10, ...args })], {
      encoding: 'utf8', env: { ...env, ...extraEnv }, timeout: 25000,
    });
    const response = JSON.parse(stdout.split('tools/call -> ')[1]);
    return response.isError ? { error: response.content[0].text } : JSON.parse(response.content[0].text);
  };
  assert.match((await call({ prompt: 'test' })).error, /explicit task_id/);
  const initial = await call({ task_id: taskId, prompt: 'request a decision' });
  assert.equal(initial.status, 'waiting_input', JSON.stringify(initial));
  assert.equal(initial.taskId, taskId);
  assert.match(f.maintain('status').stdout, new RegExp('waiting_input, decision ' + initial.pendingAsk.id));
  assert.equal(JSON.parse(readFileSync(f.ledgerFile)).attempts[0].processExited, true);
  const response = { task_id: taskId, decision_id: initial.pendingAsk.id, answer_index: 1 };
  const conflict = await call(response, { FORMAL_TEST_BUSY: 'yes' });
  assert.equal(conflict.reason, 'session_busy', JSON.stringify(conflict));
  assert.equal(conflict.sessionId, initial.sessionId);
  assert.match((await call({ ...response, session_id: 'different-session' })).error, /does not match/);
  writeFileSync(path.join(f.cwd, baseFile), 'unexpected edit\n');
  assert.match((await call(response)).error, /worktree drifted/);
  writeFileSync(path.join(f.cwd, baseFile), 'baseline\n');
  const updatedEnvironment = { DSH_MODEL: 'new-default', DSH_REASONING_EFFORT: 'high' };
  const receipts = await Promise.all([call(response, updatedEnvironment), call(response, updatedEnvironment)]);
  assert.equal(receipts.filter((item) => item.duplicate).length, 1, JSON.stringify(receipts));
  const completed = receipts.find((item) => !item.duplicate);
  assert.equal(completed.status, 'completed', JSON.stringify(completed));
  assert.equal(completed.answer, 'resolved');
  assert.equal(completed.sessionId, initial.sessionId);
  assert.equal((await call(response)).duplicate, true);
  assert.match((await call({ ...response, answer_index: 0 })).error, /another answer/);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
    'prompt ' + initial.sessionId, 'native question rejected', 'prompt ' + initial.sessionId,
  ]);
});

test('formal Codex MCP preserves thread identity when the CLI refuses an active writer', async (t) => {
  const f = fixture(t, 'codex');
  const mock = path.join(f.cwd, '.tasks', 'mock-codex.mjs');
  writeFileSync(mock, [
    '#!' + process.execPath,
    "import { writeFileSync } from 'node:fs';",
    'const args = process.argv.slice(2);',
    "const resume = args.indexOf('resume');",
    "if (args[args.indexOf('-m') + 1] !== 'fixture-pinned-codex' || !args.includes('model_reasoning_effort=\"low\"')",
    "  || args[args.indexOf('-s') + 1] !== 'workspace-write') process.exit(9);",
    "if (resume >= 0 && args[resume + 1] !== 'fixed-thread') process.exit(8);",
    'if (resume >= 0 && process.env.FORMAL_TEST_BUSY) {',
    "  console.log(JSON.stringify({ type: 'error', message: 'thread-store conflict: thread already has an active writer' }));",
    '  process.exit(1);',
    '}',
    "writeFileSync(args[args.indexOf('-o') + 1], resume >= 0 ? 'done' :",
    "  '~~~dispatch-ask\\n{\"question\":\"Pick one\",\"options\":[\"A\",\"B\"]}\\n~~~');",
    "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixed-thread' }));",
  ].join('\n'), { mode: 0o700 });
  const env = { ...process.env, CODEX_BIN: mock, CODEX_SANDBOX: 'read-only', BRIDGE_ALLOWED_ROOT: f.cwd,
    DISPATCH_RUNS_DIR: f.runsDir, ANTIGRAVITY_NO_AUTO_SYNC: '1' };
  const call = async (args, extraEnv) => {
    const { stdout } = await run(process.execPath, [path.join(here, 'mcp-test-client.mjs'),
      path.join(here, 'codex-mcp-server.mjs'), 'call', 'codex_task',
      JSON.stringify({ formal: true, task_id: taskId, cwd: f.cwd, ...args })], {
      encoding: 'utf8', env: { ...env, ...extraEnv }, timeout: 25000,
    });
    const response = JSON.parse(stdout.split('tools/call -> ')[1]);
    return response.isError ? { error: response.content[0].text } : JSON.parse(response.content[0].text);
  };
  const first = await call({
    prompt: 'Ask before continuing.', model: 'fixture-pinned-codex', role: 'review',
    reasoning_effort: 'low', sandbox: 'workspace-write',
  });
  assert.equal(first.status, 'waiting_input', JSON.stringify(first));
  const decision = { decision_id: first.pendingAsk.id, answer_index: 0 };
  const conflict = await call(decision, { FORMAL_TEST_BUSY: 'yes' });
  assert.equal(conflict.reason, 'session_busy', JSON.stringify(conflict));
  assert.equal(conflict.threadId, first.threadId);
  assert.match((await call({ ...decision, model: 'different-model' })).error, /execution settings changed/);
  assert.match((await call({ ...decision, reasoning_effort: 'high' })).error, /execution settings changed/);
  assert.match((await call({ ...decision, sandbox: 'read-only' })).error, /execution settings changed/);
  assert.equal(JSON.parse(readFileSync(f.ledgerFile)).attempts.length, 2, 'rejected settings did not consume another attempt');
  const resolved = await call(decision);
  assert.equal(resolved.status, 'completed', JSON.stringify(resolved));
  assert.equal(resolved.threadId, first.threadId);
});

function formalFixtureTurn(f, args, execute) {
  return runFormalTurn({
    args: { task_id: taskId, ...args }, engine: 'dsh', mode: 'sdk', cwd: f.cwd, runsDir: f.runsDir,
    execution: { model: 'test-model', sandbox: null, reasoningEffort: 'low', provider: 'test-provider' },
    timeoutMs: formalTimeoutMs(5), execute,
  });
}

test('one deterministic receipt repair preserves text and never executes the task twice', async (t) => {
  const f = fixture(t);
  const original = 'Work saved.\n~~~dispatch-ask\n{"question":"Keep punctuation, }?","options":["A, ]","B",],}';
  let calls = 0;
  const result = await formalFixtureTurn(f, { prompt: 'make an edit and ask' }, () => {
    calls += 1;
    writeFileSync(path.join(f.cwd, baseFile), 'one edit\n');
    return { answer: original, sessionId: 'test-session', processExited: true };
  });
  assert.equal(result.status, 'waiting_input');
  assert.deepEqual(result.pendingAsk.options, ['A, ]', 'B']);
  assert.deepEqual(result.receiptRepairs, ['closed_fence', 'trailing_comma']);
  assert.equal(calls, 1);
  const ledger = JSON.parse(readFileSync(f.ledgerFile));
  assert.equal(ledger.attempts[0].receipt.original, original);
  assert.equal(ledger.attempts[0].diffHash, captureGitState(f.cwd).diffHash);
  assert.match(f.maintain('why', taskId).stdout, /receipt repaired/);
});

test('ambiguous/truncated asks retain the original evidence and cannot become completed', async (t) => {
  const asks = [
    '~~~dispatch-ask\n{"question":"Choice","options":["A","B"],"question":"Different"}\n~~~',
    '~~~dispatch-ask\n{"question":"Choice","options":["A","B"]}\n~~~\n~~~dispatch-ask\n{}',
    '~~~json\n{"question":"Choice","options":["A","B"]\n~~~',
    '~~~json\n{"question":"First","options":["A","B"]}\n~~~\n~~~json\n{"question":"Second","options":["C","D"]}\n~~~',
  ];
  for (const answer of asks) {
    const f = fixture(t);
    const result = await formalFixtureTurn(f, { prompt: 'make an edit and ask' }, () =>
      ({ answer, sessionId: 'test-session', processExited: true }));
    assert.equal(result.status, 'blocked', answer);
    const ledger = JSON.parse(readFileSync(f.ledgerFile));
    assert.equal(ledger.attempts[0].receipt.original, answer);
    assert.equal(ledger.attempts.length, 1);
  }
});

test('overdue claimed answer is diagnosed read-only, deduplicated, and accepts its original late result', async (t) => {
  const f = fixture(t);
  const ask = await formalFixtureTurn(f, { prompt: 'ask' }, () => ({
    answer: '~~~dispatch-ask\n{"question":"Choice","options":["A","B"]}\n~~~',
    sessionId: 'test-session', processExited: true,
  }));
  const decision = { decision_id: ask.pendingAsk.id, answer_index: 0 };
  let complete;
  const inFlight = formalFixtureTurn(f, decision, () => new Promise((resolve) => { complete = resolve; }));
  const overdue = JSON.parse(readFileSync(f.ledgerFile));
  assert.equal(Date.parse(overdue.attempts[1].deadlineAt) - Date.parse(overdue.attempts[1].startedAt), 65_000);
  overdue.attempts[1].deadlineAt = '2000-01-01T00:00:00.000Z';
  const bytes = JSON.stringify(overdue);
  writeFileSync(f.ledgerFile, bytes);
  // The query should not create an archive directory or scan other task cards.
  const why = f.maintain('why', taskId);
  assert.equal(why.status, 0, why.stderr);
  assert.match(why.stdout, /result_unknown/);
  assert.match(why.stdout, /answer_claimed/);
  assert.match(why.stdout, /R2-PLAN: verified/);
  assert.equal(existsSync(path.join(f.cwd, '.tasks', 'archive')), false);
  assert.match(f.maintain('status').stdout, /result_unknown/);
  assert.equal(f.maintain('check').status, 1);
  assert.equal(readFileSync(f.ledgerFile, 'utf8'), bytes);
  assert.equal((await formalFixtureTurn(f, decision, () => assert.fail('must not execute again'))).duplicate, true);
  const late = { answer: 'done', sessionId: 'test-session', processExited: true };
  complete(late);
  assert.equal((await inFlight).status, 'completed');
  assert.doesNotMatch(f.maintain('why', taskId).stdout, /result_unknown/);
  assert.equal(JSON.parse(readFileSync(f.ledgerFile)).attempts.length, 2);
});

test('formal commit rejects missing or stale plan, stale index and unreviewed staged paths', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.cwd, baseFile), 'reviewed\n');
  f.git('add', baseFile);
  f.seedFinished(f.signDiff());
  const plan = readFileSync(f.reviewFile('R2-PLAN'));
  rmSync(f.reviewFile('R2-PLAN'));
  assert.match(f.commit().stderr, /missing R2-PLAN/);
  assert.match(f.maintain('status').stdout, /diff_ready: missing R2-PLAN/);
  writeFileSync(f.reviewFile('R2-PLAN'), plan);
  const planBytes = readFileSync(f.planFile);
  writeFileSync(f.planFile, 'modified plan\n');
  assert.match(f.commit().stderr, /scope or plan changed/);
  writeFileSync(f.planFile, planBytes);
  const signedDiff = captureGitState(f.cwd).diffHash;
  f.signDiff(signedDiff, { r2_plan_review_id: 'another-plan' });
  assert.match(f.commit().stderr, /does not match/);
  f.signDiff(signedDiff);
  writeFileSync(path.join(f.cwd, baseFile), 'unsigned\n');
  f.git('add', baseFile);
  assert.match(f.commit().stderr, /staged tree differs/);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  writeFileSync(path.join(f.cwd, baseFile), 'reviewed\n');
  f.git('add', baseFile);
  const accidentallyStaged = '.tasks/reviews/unreviewed.txt';
  writeFileSync(path.join(f.cwd, accidentallyStaged), 'task metadata\n');
  f.git('add', accidentallyStaged);
  f.seedFinished(f.signDiff());
  assert.match(f.commit().stderr, /outside the approved scope/);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});

test('formal commit publishes the signed staged tree and leaves unrelated working edits alone', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.cwd, baseFile), 'reviewed\n');
  f.git('add', baseFile);
  f.seedFinished(f.signDiff());
  const mergeHead = path.join(f.cwd, '.git', 'MERGE_HEAD');
  writeFileSync(mergeHead, f.base + '\n');
  assert.match(f.commit().stderr, /Git operation in progress/);
  rmSync(mergeHead);
  writeFileSync(path.join(f.cwd, baseFile), 'later unstaged edit\n');
  writeFileSync(path.join(f.cwd, 'unrelated.txt'), 'untracked\n');
  const committed = f.commit();
  assert.equal(committed.status, 0, committed.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^'), f.base);
  assert.equal(f.git('show', 'HEAD:' + baseFile), 'reviewed');
  assert.equal(readFileSync(path.join(f.cwd, baseFile), 'utf8'), 'later unstaged edit\n');
  assert.match(f.commit().stderr, /HEAD drifted/);
});
