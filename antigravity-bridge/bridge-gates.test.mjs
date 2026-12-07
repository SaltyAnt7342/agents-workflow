import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  chmodSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DshSdkClient } from './sdk-client.mjs';
import { assertWritableCwd, captureCommitState, captureGitState, recordRunFinish, recordRunStart } from './run-ledger.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAINTAIN_SH = path.resolve(BRIDGE_DIR, '..', 'scripts', 'dispatch-maintain.sh');
const BACKUP_SH = path.resolve(BRIDGE_DIR, '..', 'scripts', 'backup.sh');
const workDir = mkdtempSync(path.join(tmpdir(), 'bridge-gates-test-'));

after(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function createMockDshSdk(dir) {
  const script = path.join(dir, 'mock-dsh');
  const workerScript = path.join(dir, 'worker.cjs');
  const writeLog = path.join(dir, 'writes.log');
  writeFileSync(
    workerScript,
    `const fs = require('node:fs');
process.on('SIGTERM', () => {});
fs.appendFileSync(${JSON.stringify(writeLog)}, 'worker-started\\n');
setInterval(() => fs.appendFileSync(${JSON.stringify(writeLog)}, 'worker-tick\\n'), 30);
`,
  );
  writeFileSync(
    script,
    `#!${process.execPath}
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin });
let worker = null;

// Ignore SIGTERM in non-cooperative test mode
process.on('SIGTERM', () => {});

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const { id, method, params } = msg;
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }
  if (method === 'session/resume') {
    if (params.sessionId === 'session-held') {
      send({ jsonrpc: '2.0', id, error: { message: 'session/writer-held: active write handle' } });
      return;
    }
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }
  if (method === 'session/working-directory/set') {
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }
  if (method === 'session/prompt') {
    const text = params.contentBlocks?.[0]?.text || '';
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    if (text.includes('HANG_AND_SPAWN_WORKER')) {
      // Spawn a descendant worker in its OWN process group that ignores SIGTERM
      worker = spawn(process.execPath, [${JSON.stringify(workerScript)}], { stdio: 'ignore', detached: true });
    } else if (text.includes('FAIL_AFTER_RESUME')) {
      worker = 'fail-turn';
    } else {
      worker = 'normal';
    }
    return;
  }
  if (method === 'session/wait') {
    if (worker && typeof worker !== 'string') {
      return; // Never resolve until killed
    }
    if (worker === 'fail-turn') {
      send({
        jsonrpc: '2.0',
        method: 'session.event',
        params: {
          sessionId: params.sessionId,
          event: { type: 'turn/end', data: { reason: { kind: 'error', message: 'boom-after-fallback' } } },
        },
      });
      send({ jsonrpc: '2.0', id, result: { ok: true } });
      return;
    }
    send({
      jsonrpc: '2.0',
      method: 'session.event',
      params: {
        sessionId: params.sessionId,
        event: {
          type: 'assistant/message',
          data: {
            message: { content: [{ type: 'text', text: 'OK:' + params.sessionId }] },
            usage: { totalTokens: 42 },
          },
        },
      },
    });
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }
  if (method === 'shutdown') {
    // Non-cooperative when worker is active: ignore shutdown completely
    if (worker && typeof worker !== 'string') return;
    send({ jsonrpc: '2.0', id, result: {} });
    process.exit(0);
  }
});
`,
    { mode: 0o700 },
  );
  return { script, writeLog };
}

test('DSH SDK timeout kills non-cooperative process + descendant workers with zero post-timeout writes', async () => {
  const dir = mkdtempSync(path.join(workDir, 'timeout-'));
  const { script, writeLog } = createMockDshSdk(dir);
  const client = new DshSdkClient({ bin: script, cwd: dir, taskTimeoutMs: 600 });
  await client.ensureStarted();

  await assert.rejects(
    client.runTask({ prompt: 'HANG_AND_SPAWN_WORKER', cwd: dir, timeoutMs: 900 }),
    (err) => {
      assert.equal(err.timedOut, true);
      assert.equal(err.processExited, true);
      return true;
    },
  );

  const countAtTimeout = existsSync(writeLog) ? readFileSync(writeLog, 'utf8').trim().split('\n').length : 0;
  assert.ok(countAtTimeout >= 1, 'expected descendant worker to write before timeout');
  await new Promise((r) => setTimeout(r, 300));
  const countLater = readFileSync(writeLog, 'utf8').trim().split('\n').length;
  assert.equal(countLater, countAtTimeout, 'no descendant writes may occur after timeout rejects');
});

test('dsh_task timeout + writer-held fallback failure preserves replacement session and fallback details', () => {
  const dir = mkdtempSync(path.join(workDir, 'ledger-'));
  const runsDir = path.join(dir, 'runs');
  const { script } = createMockDshSdk(dir);

  const env = {
    ...process.env,
    DSH_BIN: script,
    DSH_BACKEND: 'sdk',
    DSH_CWD: dir,
    DISPATCH_RUNS_DIR: runsDir,
  };

  // 1. Timeout run with explicit task_id
  const timedOutCall = spawnSync(
    process.execPath,
    [
      path.join(BRIDGE_DIR, 'mcp-test-client.mjs'),
      path.join(BRIDGE_DIR, 'dsh-mcp-server.mjs'),
      'call',
      'dsh_task',
      JSON.stringify({ prompt: 'HANG_AND_SPAWN_WORKER', cwd: dir, task_id: 'task-retry-01', timeout_seconds: 0.4 }),
    ],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(timedOutCall.status, 0, timedOutCall.stderr);
  const res1 = JSON.parse(timedOutCall.stdout.split('tools/call -> ')[1]);
  assert.equal(res1.isError, true);
  assert.match(res1.content[0].text, /task_id=task-retry-01/);

  // 2. Fallback from writer-held session, then fail in replacement session
  const failAfterFallback = spawnSync(
    process.execPath,
    [
      path.join(BRIDGE_DIR, 'mcp-test-client.mjs'),
      path.join(BRIDGE_DIR, 'dsh-mcp-server.mjs'),
      'call',
      'dsh_task',
      JSON.stringify({ prompt: 'FAIL_AFTER_RESUME', cwd: dir, session_id: 'session-held', task_id: 'task-retry-01' }),
    ],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(failAfterFallback.status, 0, failAfterFallback.stderr);
  const resFail = JSON.parse(failAfterFallback.stdout.split('tools/call -> ')[1]);
  assert.equal(resFail.isError, true);

  // 3. Succeed on third attempt with same task_id
  const retryCall = spawnSync(
    process.execPath,
    [
      path.join(BRIDGE_DIR, 'mcp-test-client.mjs'),
      path.join(BRIDGE_DIR, 'dsh-mcp-server.mjs'),
      'call',
      'dsh_task',
      JSON.stringify({ prompt: 'NORMAL_OK', cwd: dir, session_id: 'session-held', task_id: 'task-retry-01' }),
    ],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(retryCall.status, 0, retryCall.stderr);
  const res2 = JSON.parse(retryCall.stdout.split('tools/call -> ')[1]);
  assert.equal(res2.isError, false);

  const ledger = JSON.parse(readFileSync(path.join(runsDir, 'task-retry-01.json'), 'utf8'));
  assert.equal(ledger.taskId, 'task-retry-01');
  assert.equal(ledger.status, 'completed');
  assert.equal(ledger.exitCode, 0);
  assert.equal(ledger.attempts.length, 3);
  assert.equal(ledger.attempts[1].status, 'failed');
  assert.equal(ledger.attempts[1].fallbackFromSessionId, 'session-held');
  assert.notEqual(ledger.attempts[1].sessionId, 'session-held');
  assert.ok(ledger.attempts[1].sessionId?.startsWith('session-'));
  assert.equal(ledger.attempts[2].status, 'completed');
  assert.ok(ledger.sessions.includes('session-held'));
});

test('overlapping ledger finish does not overwrite newer running attempt', () => {
  const runsDir = mkdtempSync(path.join(workDir, 'overlap-'));
  const a1 = recordRunStart({ runsDir, taskId: 'task-overlap', engine: 'dsh', mode: 'sdk', cwd: workDir });
  const a2 = recordRunStart({ runsDir, taskId: 'task-overlap', engine: 'dsh', mode: 'sdk', cwd: workDir });
  const afterStaleFinish = recordRunFinish({
    runsDir,
    taskId: 'task-overlap',
    attemptNumber: a1.attemptNumber,
    status: 'completed',
    exitCode: 0,
  });
  assert.equal(afterStaleFinish.status, 'running');
  assert.equal(afterStaleFinish.exitCode, null);

  const afterLatestFinish = recordRunFinish({
    runsDir,
    taskId: 'task-overlap',
    attemptNumber: a2.attemptNumber,
    status: 'completed',
    exitCode: 0,
  });
  assert.equal(afterLatestFinish.status, 'completed');
  assert.equal(afterLatestFinish.exitCode, 0);
});

test('assertWritableCwd rejects unwritable directories, sensitive home dirs, and symlink escapes outside allowed worktree', () => {
  assert.throws(() => assertWritableCwd('/System'), /not writable|EACCES|EROFS/);
  for (const sensitive of ['.ssh', '.codex', 'Library']) {
    const p = path.join(homedir(), sensitive);
    if (existsSync(p)) {
      assert.throws(() => assertWritableCwd(p), /protected directory/);
    }
  }
  const allowed = mkdtempSync(path.join(workDir, 'allowed-'));
  const outside = mkdtempSync(path.join(workDir, 'outside-'));
  const linkPath = path.join(allowed, 'escape-link');
  symlinkSync(outside, linkPath);
  assert.throws(() => assertWritableCwd(linkPath, allowed), /resolves outside allowed worktree/);
  assert.ok(assertWritableCwd(allowed, allowed));
});

test('codex_task defaults to read-only when CODEX_SANDBOX is unset and rejects danger-full-access by default', () => {
  const dir = mkdtempSync(path.join(workDir, 'codex-default-'));
  const runsDir = path.join(dir, 'runs');
  const fakeCodex = path.join(dir, 'fake-codex');
  writeFileSync(
    fakeCodex,
    `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
readFileSync(0, 'utf8');
console.log(JSON.stringify({ type: 'thread.started', thread_id: '00000000-0000-0000-0000-000000000001' }));
writeFileSync(args[args.indexOf('-o') + 1], 'ok');
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10 } }));
`,
    { mode: 0o700 },
  );
  const env = { ...process.env, CODEX_BIN: fakeCodex, CODEX_CWD: dir, DISPATCH_RUNS_DIR: runsDir };
  delete env.CODEX_SANDBOX;

  const res = spawnSync(
    process.execPath,
    [
      path.join(BRIDGE_DIR, 'mcp-test-client.mjs'),
      path.join(BRIDGE_DIR, 'codex-mcp-server.mjs'),
      'call',
      'codex_task',
      JSON.stringify({ prompt: 'review check', cwd: dir, task_id: 'task-codex-ro' }),
    ],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout.split('tools/call -> ')[1]);
  assert.equal(payload.isError, false);
  const body = JSON.parse(payload.content[0].text);
  assert.equal(body.sandbox, 'read-only');
  assert.equal(body.taskId, 'task-codex-ro');

  const blockedDanger = spawnSync(
    process.execPath,
    [
      path.join(BRIDGE_DIR, 'mcp-test-client.mjs'),
      path.join(BRIDGE_DIR, 'codex-mcp-server.mjs'),
      'call',
      'codex_task',
      JSON.stringify({ prompt: 'should fail', cwd: dir, sandbox: 'danger-full-access' }),
    ],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(blockedDanger.status, 0, blockedDanger.stderr);
  const dangerPayload = JSON.parse(blockedDanger.stdout.split('tools/call -> ')[1]);
  assert.equal(dangerPayload.isError, true);
  assert.match(dangerPayload.content[0].text, /danger-full-access.*disabled/);
});

test('concurrent multi-process ledger writes preserve all attempts and reset stale diffHash on retry', async () => {
  const runsDir = mkdtempSync(path.join(workDir, 'concurrent-ledger-'));
  const ledgerModuleUrl = new URL('./run-ledger.mjs', import.meta.url).href;
  const workerCode = `
    import { recordRunStart } from ${JSON.stringify(ledgerModuleUrl)};
    recordRunStart({ runsDir: ${JSON.stringify(runsDir)}, taskId: 'task-conc', engine: 'dsh', mode: 'sdk', cwd: ${JSON.stringify(workDir)} });
  `;
  const runChild = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', workerCode], { stdio: 'inherit' });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`child exit ${code}`))));
  });
  await Promise.all([runChild(), runChild(), runChild()]);

  const afterStarts = JSON.parse(readFileSync(path.join(runsDir, 'task-conc.json'), 'utf8'));
  assert.equal(afterStarts.attempts.length, 3);
  assert.deepEqual(afterStarts.attempts.map((a) => a.attempt), [1, 2, 3]);

  recordRunFinish({ runsDir, taskId: 'task-conc', attemptNumber: 2, status: 'completed', exitCode: 0, diffHash: 'sha256:aaa' });
  recordRunFinish({ runsDir, taskId: 'task-conc', attemptNumber: 3, status: 'completed', exitCode: 0, diffHash: null });
  const afterRetryNull = JSON.parse(readFileSync(path.join(runsDir, 'task-conc.json'), 'utf8'));
  assert.equal(afterRetryNull.diffHash, null, 'retry with null diffHash must not inherit prior attempt hash');
});

test('captureGitState emits a sha256:-prefixed diffHash and detects edits inside untracked directories', () => {
  const repo = mkdtempSync(path.join(workDir, 'git-hash-'));
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
  execFileSync('git', ['-C', repo, 'add', 'a.txt']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);
  mkdirSync(path.join(repo, 'outputs', 'nested'), { recursive: true });
  writeFileSync(path.join(repo, 'outputs', 'nested', 'b.txt'), 'v1\n');
  const s1 = captureGitState(repo);
  assert.equal(s1.isGitRepo, true);
  assert.match(s1.diffHash, /^sha256:[0-9a-f]{64}$/);

  writeFileSync(path.join(repo, 'outputs', 'nested', 'b.txt'), 'v2\n');
  const s2 = captureGitState(repo);
  assert.notEqual(s2.diffHash, s1.diffHash, 'editing a file inside an untracked directory must change diffHash');

  // Verify >2 MiB untracked files use content digest (same size + same mtime -> different hash when content changes)
  const bigPath = path.join(repo, 'outputs', 'big.bin');
  const bufA = Buffer.alloc(3 * 1024 * 1024, 0x41);
  writeFileSync(bigPath, bufA);
  const fixedTime = new Date(1700000000000);
  utimesSync(bigPath, fixedTime, fixedTime);
  const b1 = captureGitState(repo);
  bufA[1024] = 0x42;
  writeFileSync(bigPath, bufA);
  utimesSync(bigPath, fixedTime, fixedTime);
  const b2 = captureGitState(repo);
  assert.notEqual(b2.diffHash, b1.diffHash, 'editing a >2 MiB untracked file with identical size and mtime must change diffHash');

  // Verify creating/updating .tasks/runs/** and .tasks/reviews/** does NOT change diffHash
  const beforeMeta = captureGitState(repo);
  const repoRuns = path.join(repo, '.tasks', 'runs');
  const repoReviews = path.join(repo, '.tasks', 'reviews', 'task-meta');
  mkdirSync(repoRuns, { recursive: true });
  mkdirSync(repoReviews, { recursive: true });
  const m1 = recordRunStart({ runsDir: repoRuns, taskId: 'task-meta', engine: 'dsh', mode: 'sdk', cwd: repo, baseCommit: beforeMeta.baseCommit });
  const afterStartMeta = captureGitState(repo);
  assert.equal(afterStartMeta.diffHash, beforeMeta.diffHash, 'creating run ledger inside .tasks/runs must not drift diffHash');
  recordRunFinish({ runsDir: repoRuns, taskId: 'task-meta', attemptNumber: m1.attemptNumber, status: 'completed', exitCode: 0, diffHash: afterStartMeta.diffHash });
  writeFileSync(path.join(repoReviews, 'R2-DIFF-20261120T130000Z.json'), JSON.stringify({ gate: 'R2-DIFF', verdict: 'PASS' }));
  const afterFinishMeta = captureGitState(repo);
  assert.equal(afterFinishMeta.diffHash, beforeMeta.diffHash, 'writing run ledger and R2-DIFF must not drift diffHash');
});

test('dispatch-maintain.sh detects post-sign working-tree edit and task_id mismatch', () => {
  const repo = mkdtempSync(path.join(workDir, 'live-drift-'));
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  writeFileSync(path.join(repo, 'src', 'app.js'), 'export const x = 1;\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);

  const tasksDir = path.join(repo, '.tasks');
  const runsDir = path.join(tasksDir, 'runs');
  mkdirSync(path.join(tasksDir, 'reviews', 'task-live-01'), { recursive: true });
  mkdirSync(runsDir, { recursive: true });

  // Edit code, record run, sign R2-DIFF with matching live diffHash
  writeFileSync(path.join(repo, 'src', 'app.js'), 'export const x = 2;\n');
  const st = captureGitState(repo);
  writeFileSync(path.join(tasksDir, 'task-live-01.md'), '# task-live-01\n\ntask_id：task-live-01\n');
  const run = recordRunStart({ runsDir, taskId: 'task-live-01', engine: 'dsh', mode: 'sdk', cwd: repo, baseCommit: st.baseCommit });
  recordRunFinish({ runsDir, taskId: 'task-live-01', attemptNumber: run.attemptNumber, status: 'completed', exitCode: 0, diffHash: st.diffHash });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-live-01', 'R2-DIFF-20261120T130000Z.json'),
    JSON.stringify({
      gate: 'R2-DIFF',
      verdict: 'PASS',
      tuple: { task_id: 'task-live-01', base_commit: st.baseCommit, diff_hash: st.diffHash, reviewer_id: 'antigravity' },
    }),
  );

  // Also add a task with mismatched task_id in markdown body
  writeFileSync(path.join(tasksDir, 'task-bad-id.md'), '# task-bad-id\n\ntask_id：bad-id\n');

  const statusBeforeEdit = execFileSync(MAINTAIN_SH, ['status'], {
    env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir },
    encoding: 'utf8',
  });
  assert.match(statusBeforeEdit, /tasks: 2 total \| 1 pending \| 0 diff_ready \| 1 pass \| 0 fail/);
  assert.match(statusBeforeEdit, /task_id mismatch: body="bad-id" != file="task-bad-id"/);

  // Now tamper 1 line in src/app.js AFTER R2-DIFF sign-off -> must immediately drop from pass to diff_ready!
  writeFileSync(path.join(repo, 'src', 'app.js'), 'export const x = 3;\n');
  const statusAfterEdit = execFileSync(MAINTAIN_SH, ['status'], {
    env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir },
    encoding: 'utf8',
  });
  assert.match(statusAfterEdit, /tasks: 2 total \| 1 pending \| 1 diff_ready \| 0 pass \| 0 fail/);
  assert.match(statusAfterEdit, /live working-tree diff_hash drifted from R2-DIFF/);
});

test('dispatch-maintain.sh verifies real bridge run ledgers, sorts timestamped R2-DIFF after legacy R2-DIFF.json, and never archives open tasks', () => {
  const tasksDir = mkdtempSync(path.join(workDir, 'tasks-queue-'));
  const runsDir = path.join(tasksDir, 'runs');
  mkdirSync(runsDir, { recursive: true });
  mkdirSync(path.join(tasksDir, 'reviews', 'task-real-done'), { recursive: true });
  mkdirSync(path.join(tasksDir, 'reviews', 'task-tampered'), { recursive: true });
  mkdirSync(path.join(tasksDir, 'reviews', 'task-stale-legacy'), { recursive: true });
  mkdirSync(path.join(tasksDir, 'archive'), { recursive: true });

  // 1. Fake text-only PASS without machine run or R2-DIFF
  writeFileSync(path.join(tasksDir, 'task-fake-pass.md'), '# fake\n');
  writeFileSync(path.join(tasksDir, 'task-fake-pass.result.md'), '状态：PASS\n');

  // 2. Real bridge run without R2-DIFF -> stays diff_ready
  writeFileSync(path.join(tasksDir, 'task-no-r2.md'), '# no r2\n');
  const rNoR2 = recordRunStart({ runsDir, taskId: 'task-no-r2', engine: 'dsh', mode: 'sdk', cwd: workDir });
  recordRunFinish({ runsDir, taskId: 'task-no-r2', attemptNumber: rNoR2.attemptNumber, status: 'completed', exitCode: 0, diffHash: 'sha256:no-r2' });

  // 3. Tampered diff (nested tuple diff_hash mismatch)
  writeFileSync(path.join(tasksDir, 'task-tampered.md'), '# tampered\n');
  const rTampered = recordRunStart({ runsDir, taskId: 'task-tampered', engine: 'dsh', mode: 'sdk', cwd: workDir });
  recordRunFinish({ runsDir, taskId: 'task-tampered', attemptNumber: rTampered.attemptNumber, status: 'completed', exitCode: 0, diffHash: 'sha256:new-hash' });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-tampered', 'R2-DIFF-20261120T120000Z.json'),
    JSON.stringify({
      gate: 'R2-DIFF',
      verdict: 'PASS',
      tuple: { task_id: 'task-tampered', reviewer_id: 'antigravity', diff_hash: 'sha256:old-hash' },
    }),
  );

  // 4. Legacy R2-DIFF.json PASS overridden by newer timestamped R2-DIFF FAIL -> must be FAIL, not PASS
  const staleLegacyPath = path.join(tasksDir, 'task-stale-legacy.md');
  writeFileSync(staleLegacyPath, '# stale legacy\n');
  const rStale = recordRunStart({ runsDir, taskId: 'task-stale-legacy', engine: 'dsh', mode: 'sdk', cwd: workDir });
  recordRunFinish({ runsDir, taskId: 'task-stale-legacy', attemptNumber: rStale.attemptNumber, status: 'completed', exitCode: 0, diffHash: 'sha256:stale' });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-stale-legacy', 'R2-DIFF.json'),
    JSON.stringify({ gate: 'R2-DIFF', verdict: 'PASS', tuple: { task_id: 'task-stale-legacy', reviewer_id: 'antigravity', diff_hash: 'sha256:stale' } }),
  );
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-stale-legacy', 'R2-DIFF-20261120T120000Z.json'),
    JSON.stringify({ gate: 'R2-DIFF', verdict: 'FAIL', tuple: { task_id: 'task-stale-legacy', reviewer_id: 'antigravity', diff_hash: 'sha256:stale' } }),
  );

  // 5. Real verified DONE task via bridge ledger + V2.2 timestamped R2-DIFF record (after rebase on attempt 2)
  const doneTaskPath = path.join(tasksDir, 'task-real-done.md');
  writeFileSync(doneTaskPath, '# real done\n');
  writeFileSync(path.join(tasksDir, 'task-real-done.result.md'), '状态：PASS\n');
  // Live verification is fail-closed, so the signed task must point at a real git worktree
  const realRepo = mkdtempSync(path.join(workDir, 'real-done-repo-'));
  execFileSync('git', ['-C', realRepo, 'init', '-q']);
  execFileSync('git', ['-C', realRepo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', realRepo, 'config', 'user.name', 'Test']);
  writeFileSync(path.join(realRepo, 'done.txt'), 'done\n');
  execFileSync('git', ['-C', realRepo, 'add', '.']);
  execFileSync('git', ['-C', realRepo, 'commit', '-q', '-m', 'init']);
  const doneBase = execFileSync('git', ['-C', realRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const doneDiff = captureGitState(realRepo, { baseCommit: doneBase }).diffHash;
  const rDone1 = recordRunStart({ runsDir, taskId: 'task-real-done', engine: 'codex', mode: 'cli', cwd: realRepo, baseCommit: doneBase });
  recordRunFinish({ runsDir, taskId: 'task-real-done', attemptNumber: rDone1.attemptNumber, status: 'failed', exitCode: 1, diffHash: doneDiff });
  const rDone2 = recordRunStart({ runsDir, taskId: 'task-real-done', engine: 'codex', mode: 'cli', cwd: realRepo, baseCommit: doneBase });
  recordRunFinish({ runsDir, taskId: 'task-real-done', attemptNumber: rDone2.attemptNumber, status: 'completed', exitCode: 0, diffHash: doneDiff });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-real-done', 'R2-DIFF-20261120T120000Z.json'),
    JSON.stringify({
      record_version: '2.2.0',
      gate: 'R2-DIFF',
      verdict: 'PASS',
      author_id: 'codex',
      tuple: {
        task_id: 'task-real-done',
        base_commit: doneBase,
        diff_hash: doneDiff,
        reviewer_id: 'antigravity',
      },
    }),
  );
  const oldDate = new Date(Date.now() - 20 * 86_400_000);
  utimesSync(doneTaskPath, oldDate, oldDate);
  utimesSync(staleLegacyPath, oldDate, oldDate);

  // 6. Task with attempts [running, completed] -> still active, must stay pending and not be archived
  const stillRunningPath = path.join(tasksDir, 'task-still-running.md');
  writeFileSync(stillRunningPath, '# still running\n');
  mkdirSync(path.join(tasksDir, 'reviews', 'task-still-running'), { recursive: true });
  const rRun1 = recordRunStart({ runsDir, taskId: 'task-still-running', engine: 'dsh', mode: 'sdk', cwd: workDir, baseCommit: 'b1' });
  const rRun2 = recordRunStart({ runsDir, taskId: 'task-still-running', engine: 'dsh', mode: 'sdk', cwd: workDir, baseCommit: 'b1' });
  recordRunFinish({ runsDir, taskId: 'task-still-running', attemptNumber: rRun2.attemptNumber, status: 'completed', exitCode: 0, diffHash: 'sha256:run-hash' });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-still-running', 'R2-DIFF-20261120T120000Z.json'),
    JSON.stringify({ gate: 'R2-DIFF', verdict: 'PASS', tuple: { task_id: 'task-still-running', base_commit: 'b1', diff_hash: 'sha256:run-hash', reviewer_id: 'antigravity' } }),
  );
  utimesSync(stillRunningPath, oldDate, oldDate);

  // 7. Old pending task with no result -> MUST NOT be archived
  const oldOpenPath = path.join(tasksDir, 'task-old-open.md');
  writeFileSync(oldOpenPath, '# open\n');
  utimesSync(oldOpenPath, oldDate, oldDate);

  const statusOut = execFileSync(MAINTAIN_SH, ['status'], {
    env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir },
    encoding: 'utf8',
  });
  assert.match(statusOut, /tasks: 7 total \| 2 pending \| 3 diff_ready \| 1 pass \| 1 fail \| 0 archived/);
  assert.match(statusOut, /IGNORED text "状态：PASS"/);

  const archiveOut = execFileSync(MAINTAIN_SH, ['archive', '14'], {
    env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir },
    encoding: 'utf8',
  });
  assert.match(archiveOut, /archived 1 closed task\(s\)/);
  assert.match(archiveOut, /skipped 3 open task\(s\)/);
  assert.equal(existsSync(oldOpenPath), true);
  assert.equal(existsSync(stillRunningPath), true, 'task with a running attempt must not be archived');
  assert.equal(existsSync(staleLegacyPath), true, 'legacy R2-DIFF PASS overridden by newer FAIL must not be archived');
  assert.equal(existsSync(path.join(tasksDir, 'archive', 'task-real-done.md')), true);
});

test('backup.sh refuses out-of-whitelist staged paths and modified tracked-ignored paths inside whitelist', () => {
  const repo = mkdtempSync(path.join(workDir, 'backup-repo-'));
  mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  writeFileSync(path.join(repo, 'scripts', 'backup.sh'), readFileSync(BACKUP_SH));
  writeFileSync(path.join(repo, 'scripts', 'ignored.tmp'), 'v1\n');
  writeFileSync(path.join(repo, 'README.md'), '# ok\n');
  writeFileSync(path.join(repo, 'secret.txt'), 'secret\n');
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', repo, 'add', 'scripts/ignored.tmp', 'README.md']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);

  // Case A: out-of-whitelist file staged
  execFileSync('git', ['-C', repo, 'add', 'secret.txt']);
  const resA = spawnSync('bash', [path.join(repo, 'scripts', 'backup.sh'), '--dry-run'], {
    cwd: repo,
    encoding: 'utf8',
  });
  assert.notEqual(resA.status, 0);
  assert.match(resA.stderr, /out-of-whitelist.*secret\.txt/s);

  // Case B: tracked file inside whitelist later added to .gitignore and modified unstaged
  execFileSync('git', ['-C', repo, 'reset', '-q', 'HEAD', 'secret.txt']);
  writeFileSync(path.join(repo, '.gitignore'), 'scripts/ignored.tmp\n');
  writeFileSync(path.join(repo, 'scripts', 'ignored.tmp'), 'v2-modified\n');
  const resB = spawnSync('bash', [path.join(repo, 'scripts', 'backup.sh'), '--dry-run'], {
    cwd: repo,
    encoding: 'utf8',
  });
  assert.notEqual(resB.status, 0);
  assert.match(resB.stderr, /now git-ignored.*scripts\/ignored\.tmp/s);
});

test('dispatch-maintain.sh keeps PASS across the reviewed commit and rejects a later commit', () => {
  const repo = mkdtempSync(path.join(workDir, 'commit-drift-'));
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 1;\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);
  const base = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  const tasksDir = path.join(repo, '.tasks');
  const runsDir = path.join(tasksDir, 'runs');
  mkdirSync(path.join(tasksDir, 'reviews', 'task-commit-01'), { recursive: true });
  mkdirSync(runsDir, { recursive: true });

  // The reviewed change is still uncommitted when sign-off happens.
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 2;\n');
  const st = captureGitState(repo, { baseCommit: base });
  writeFileSync(path.join(tasksDir, 'task-commit-01.md'), '# task-commit-01\n\ntask_id：task-commit-01\n');
  const run = recordRunStart({ runsDir, taskId: 'task-commit-01', engine: 'dsh', mode: 'sdk', cwd: repo, baseCommit: base });
  recordRunFinish({ runsDir, taskId: 'task-commit-01', attemptNumber: run.attemptNumber, status: 'completed', exitCode: 0, diffHash: st.diffHash });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-commit-01', 'R2-DIFF-20261120T140000Z.json'),
    JSON.stringify({
      gate: 'R2-DIFF',
      verdict: 'PASS',
      tuple: { task_id: 'task-commit-01', base_commit: base, diff_hash: st.diffHash, reviewer_id: 'antigravity' },
    }),
  );

  const readStatus = () => execFileSync(MAINTAIN_SH, ['status'], {
    env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir },
    encoding: 'utf8',
  });
  assert.match(readStatus(), /1 pass/);

  // Committing the very change that was reviewed must not invalidate it.
  execFileSync('git', ['-C', repo, 'add', 'app.js']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'commit reviewed change']);
  assert.match(readStatus(), /1 pass/);

  // Any further commit after sign-off must drop the task back to diff_ready.
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 3;\n');
  execFileSync('git', ['-C', repo, 'add', 'app.js']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'post-review edit']);
  const drifted = readStatus();
  assert.match(drifted, /1 diff_ready/);
  assert.match(drifted, /committed tree differs from R2-DIFF/);
});

test('dispatch-maintain.sh refuses PASS when the body task_id disagrees with the file name', () => {
  const repo = mkdtempSync(path.join(workDir, 'id-mismatch-'));
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  writeFileSync(path.join(repo, 'app.js'), 'export const x = 1;\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);
  const base = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  const tasksDir = path.join(repo, '.tasks');
  const runsDir = path.join(tasksDir, 'runs');
  mkdirSync(path.join(tasksDir, 'reviews', 'task-commit-02'), { recursive: true });
  mkdirSync(runsDir, { recursive: true });

  const st = captureGitState(repo, { baseCommit: base });
  // Body id omits the task- prefix while the filename keeps it.
  writeFileSync(path.join(tasksDir, 'task-commit-02.md'), '# task-commit-02\n\ntask_id：commit-02\n');
  const run = recordRunStart({ runsDir, taskId: 'task-commit-02', engine: 'dsh', mode: 'sdk', cwd: repo, baseCommit: base });
  recordRunFinish({ runsDir, taskId: 'task-commit-02', attemptNumber: run.attemptNumber, status: 'completed', exitCode: 0, diffHash: st.diffHash });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-commit-02', 'R2-DIFF-20261120T140000Z.json'),
    JSON.stringify({
      gate: 'R2-DIFF',
      verdict: 'PASS',
      tuple: { task_id: 'task-commit-02', base_commit: base, diff_hash: st.diffHash, reviewer_id: 'antigravity' },
    }),
  );

  const out = execFileSync(MAINTAIN_SH, ['status'], {
    env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir },
    encoding: 'utf8',
  });
  assert.match(out, /0 pass/);
  assert.match(out, /task_id mismatch: body="commit-02" != file="task-commit-02"/);
});

test('verify-staged rejects a staged tree that differs from the signed worktree', () => {
  const repo = mkdtempSync(path.join(workDir, 'staged-gate-'));
  writeFileSync(path.join(repo, '.gitignore'), 'scripts/\nantigravity-bridge/\n.tasks/\n');
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 1;\n');
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);
  const base = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  const tasksDir = path.join(repo, '.tasks');
  const runsDir = path.join(tasksDir, 'runs');
  mkdirSync(path.join(tasksDir, 'reviews', 'task-staged-01'), { recursive: true });
  mkdirSync(runsDir, { recursive: true });

  // Reviewed worktree content: B. Stage a different content A, then restore B.
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 2;\n');
  const st = captureGitState(repo, { baseCommit: base });
  writeFileSync(path.join(tasksDir, 'task-staged-01.md'), '# task-staged-01\n\ntask_id：task-staged-01\n');
  const run = recordRunStart({ runsDir, taskId: 'task-staged-01', engine: 'dsh', mode: 'sdk', cwd: repo, baseCommit: base });
  recordRunFinish({ runsDir, taskId: 'task-staged-01', attemptNumber: run.attemptNumber, status: 'completed', exitCode: 0, diffHash: st.diffHash });
  writeFileSync(
    path.join(tasksDir, 'reviews', 'task-staged-01', 'R2-DIFF.json'),
    JSON.stringify({ gate: 'R2-DIFF', verdict: 'PASS', tuple: { task_id: 'task-staged-01', base_commit: base, diff_hash: st.diffHash, reviewer_id: 'antigravity' } }),
  );

  writeFileSync(path.join(repo, 'app.js'), 'export const v = 3;\n');
  execFileSync('git', ['-C', repo, 'add', 'app.js']);
  // Restore the reviewed worktree content; only the index now diverges.
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 2;\n');
  const staged = spawnSync('bash', [MAINTAIN_SH, 'verify-staged', 'task-staged-01'], {
    cwd: repo,
    env: { ...process.env, DISPATCH_TASKS_DIR: tasksDir },
    encoding: 'utf8',
  });
  assert.notEqual(staged.status, 0);
  assert.match(staged.stderr, /staged tree differs from the signed R2-DIFF/);
});

test('a 0600 worktree file keeps the same hash after git records it as 0644', () => {
  const repo = mkdtempSync(path.join(workDir, 'mode-normalize-'));
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 1;\n');
  writeFileSync(path.join(repo, '.gitignore'), 'scripts/\nantigravity-bridge/\n.tasks/\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);
  const base = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  chmodSync(path.join(repo, 'app.js'), 0o600);
  writeFileSync(path.join(repo, 'app.js'), 'export const v = 2;\n');
  chmodSync(path.join(repo, 'app.js'), 0o600);
  const worktree = captureGitState(repo, { baseCommit: base });

  execFileSync('git', ['-C', repo, 'add', 'app.js']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'change']);
  const commit = captureCommitState(repo, base, 'HEAD');

  assert.equal(commit.diffHash, worktree.diffHash);
});
