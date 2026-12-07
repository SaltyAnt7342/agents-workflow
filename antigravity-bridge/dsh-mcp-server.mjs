// MCP stdio server: exposes DeepSeek Harness as a tool for Antigravity's agents.
//
// Backend selection (env DSH_BACKEND):
//   sdk      (default) one persistent `dsh --profile sdk` JSON-RPC process; no
//            per-task cold start.
//   headless spawn `dsh --profile headless` per call (legacy fallback).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { startMcpServer } from './mcp-lib.mjs';
import { formalProperties, formalTimeoutMs, readPinnedFormalExecution, runFormalTurn } from './formal-dispatch.mjs';
import {
  assertWritableCwd,
  captureGitState,
  recordRunFinish,
  recordRunStart,
  resolveRunsDir,
  resolveTaskId,
} from './run-ledger.mjs';
import { DshSdkClient, isSessionWriteHeld } from './sdk-client.mjs';
import { triggerBackgroundModelSync } from './sync-models.mjs';

triggerBackgroundModelSync();

const APP_DSH = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const DSH_BIN = process.env.DSH_BIN || (existsSync(APP_DSH) ? APP_DSH : 'dsh');
// Optional loader-patch overlay (for example headless-account.patch.yml, which
// lets `dsh --profile sdk/headless` reuse the desktop account login instead of
// an API key).
const DSH_PATCH = process.env.DSH_PATCH;
const BACKEND = (process.env.DSH_BACKEND || 'sdk').toLowerCase();
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

const sdkOptions = {
  bin: DSH_BIN,
  profile: process.env.DSH_SDK_PROFILE || 'sdk',
  patch: DSH_PATCH,
  cwd: process.env.DSH_CWD || process.cwd(),
  provider: process.env.DSH_PROVIDER || 'deepseek-official',
  model: process.env.DSH_MODEL || 'deepseek-flash',
  reasoningEffort: process.env.DSH_REASONING_EFFORT,
  taskTimeoutMs: DEFAULT_TIMEOUT_MS,
};
const sdk = new DshSdkClient(sdkOptions);

async function runIsolatedSdkTurn({ prompt, resume, cwd, timeoutMs, execution }) {
  const client = new DshSdkClient({
    ...sdkOptions, cwd, rejectServerRequests: true, model: execution.model,
    profile: execution.profile, provider: execution.provider, reasoningEffort: execution.reasoningEffort,
  });
  let result;
  let failure;
  try {
    result = await client.runTask({ prompt, cwd, sessionId: resume, timeoutMs, allowSessionFallback: false });
  } catch (error) {
    failure = error;
  }
  let closed;
  try {
    closed = await client.close();
  } catch (error) {
    const closeError = 'could not confirm formal SDK shutdown: ' + error.message;
    throw Object.assign(new Error(failure ? failure.message + '; ' + closeError : closeError, { cause: error }), {
      timedOut: failure?.timedOut ?? false,
      processExited: false,
    });
  }
  const processExited = failure?.processExited ?? closed;
  if (failure) throw Object.assign(failure, { processExited });
  return { ...result, processExited };
}

function runHeadless(prompt, { cwd, sessionId, timeoutMs }) {
  return new Promise((resolve) => {
    const args = ['--profile', 'headless'];
    if (DSH_PATCH) args.push('--patch', DSH_PATCH);
    if (sessionId) args.push('--session-id', sessionId);
    args.push('-'); // read the task from stdin: no quoting / flag-injection issues
    const child = spawn(DSH_BIN, args, {
      cwd: cwd || process.cwd(),
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let killTimer;
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.end(prompt);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();

    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ code: -1, stdout, stderr: `${stderr}\n${error.message}`.trim(), signal: null, timedOut, processExited: true });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ code, stdout, stderr, signal, timedOut, processExited: true });
    });
  });
}

function fallbackNote(fallback, sessionId, taskId) {
  const nextStep = sessionId
    ? `Ran in a NEW session "${sessionId}" instead; pass that id as session_id (and task_id="${taskId}") to continue.`
    : `Ran in a fresh one-shot run instead; pass task_id="${taskId}" to keep the same ledger.`;
  return `[bridge] task_id="${taskId}" requested session "${fallback.requestedSessionId}" is writer-held (live in another DSH runtime, so this process cannot open it for writing). ${nextStep}`;
}

async function runTask(args) {
  const timeoutMs = args.timeout_seconds !== undefined ? args.timeout_seconds * 1000 : DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new Error('timeout_seconds must be a positive finite number');
  }
  const resolvedCwd = assertWritableCwd(args.cwd || process.env.DSH_CWD || process.cwd());
  const runsDir = resolveRunsDir(resolvedCwd);
  if (args.formal === true) {
    if (BACKEND !== 'sdk') throw new Error('formal DSH dispatch requires the SDK backend');
    const pinned = readPinnedFormalExecution(args, runsDir);
    if (pinned && (pinned.provider !== sdkOptions.provider || pinned.profile !== sdkOptions.profile)) {
      throw new Error('pinned DSH provider or SDK profile differs from the configured runtime');
    }
    const execution = pinned || {
      model: sdk.model, sandbox: null, role: null, reasoningEffort: sdk.reasoningEffort ?? null,
      provider: sdkOptions.provider, profile: sdkOptions.profile,
    };
    const formalDeadline = formalTimeoutMs(args.timeout_seconds);
    return runFormalTurn({
      args, engine: 'dsh', mode: BACKEND, cwd: resolvedCwd, runsDir, execution,
      requestedSessionId: args.session_id, timeoutMs: formalDeadline,
      execute: ({ prompt, resume }) => runIsolatedSdkTurn({
        prompt, resume, cwd: resolvedCwd, timeoutMs: formalDeadline, execution,
      }),
    });
  }
  const taskId = resolveTaskId(args.task_id);
  const gitBefore = captureGitState(resolvedCwd);
  const startedAt = Date.now();
  const { attemptNumber } = recordRunStart({
    runsDir,
    taskId,
    engine: 'dsh',
    mode: BACKEND,
    cwd: resolvedCwd,
    model: sdk.model,
    requestedSessionId: args.session_id || null,
    baseCommit: gitBefore.baseCommit,
  });

  if (BACKEND === 'headless') {
    let result = await runHeadless(args.prompt, { cwd: resolvedCwd, sessionId: args.session_id, timeoutMs });
    let note = '';
    let fallbackFrom = null;
    if (result.code !== 0 && args.session_id && isSessionWriteHeld(`${result.stderr}\n${result.stdout}`)) {
      fallbackFrom = args.session_id;
      result = await runHeadless(args.prompt, { cwd: resolvedCwd, sessionId: undefined, timeoutMs });
      note = `${fallbackNote({ requestedSessionId: args.session_id }, null, taskId)}\n\n`;
    }
    const answer = result.stdout.trim();
    const gitAfter = captureGitState(resolvedCwd, { baseCommit: gitBefore.baseCommit });
    const durationMs = Date.now() - startedAt;
    if (result.code !== 0 || result.timedOut) {
      const reason = result.timedOut
        ? `timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s`
        : result.signal ? `killed by ${result.signal}` : `exit code ${result.code}`;
      recordRunFinish({
        runsDir,
        taskId,
        attemptNumber,
        status: result.timedOut ? 'timed_out' : 'failed',
        durationMs,
        fallbackFromSessionId: fallbackFrom,
        exitCode: result.code,
        timedOut: result.timedOut,
        processExited: result.processExited,
        diffHash: gitAfter.diffHash,
        error: reason,
      });
      throw new Error(
        `DSH run failed (${reason}) [task_id=${taskId}; processExited=${result.processExited}].\n`
        + `${answer ? `--- stdout ---\n${answer}\n` : ''}`
        + `${result.stderr.trim() ? `--- stderr ---\n${result.stderr.trim()}` : ''}`.trim(),
      );
    }
    recordRunFinish({
      runsDir,
      taskId,
      attemptNumber,
      status: 'completed',
      durationMs,
      fallbackFromSessionId: fallbackFrom,
      exitCode: result.code,
      timedOut: false,
      processExited: result.processExited,
      diffHash: gitAfter.diffHash,
    });
    return note + (answer || '(DSH returned an empty answer)');
  }

  try {
    const outcome = await sdk.runTask({
      prompt: args.prompt,
      cwd: resolvedCwd,
      sessionId: args.session_id,
      timeoutMs,
    });
    const gitAfter = captureGitState(resolvedCwd, { baseCommit: gitBefore.baseCommit });
    recordRunFinish({
      runsDir,
      taskId,
      attemptNumber,
      status: 'completed',
      durationMs: Date.now() - startedAt,
      sessionId: outcome.sessionId,
      fallbackFromSessionId: outcome.fallback?.requestedSessionId || null,
      fallbackReason: outcome.fallback?.reason || null,
      exitCode: 0,
      timedOut: false,
      processExited: false,
      diffHash: gitAfter.diffHash,
      usage: outcome.usage || null,
    });
    const body = outcome.answer || '(DSH returned an empty answer)';
    return outcome.fallback ? `${fallbackNote(outcome.fallback, outcome.sessionId, taskId)}\n\n${body}` : body;
  } catch (error) {
    const gitAfter = captureGitState(resolvedCwd, { baseCommit: gitBefore.baseCommit });
    const timedOut = Boolean(error?.timedOut);
    recordRunFinish({
      runsDir,
      taskId,
      attemptNumber,
      status: timedOut ? 'timed_out' : 'failed',
      durationMs: Date.now() - startedAt,
      sessionId: error?.sessionId ?? (error?.fallback ? null : args.session_id || null),
      fallbackFromSessionId: error?.fallback?.requestedSessionId || null,
      fallbackReason: error?.fallback?.reason || null,
      exitCode: null,
      timedOut,
      processExited: error?.processExited ?? null,
      diffHash: gitAfter.diffHash,
      usage: error?.usage || null,
      error: error?.message || String(error),
    });
    if (timedOut) {
      const partial = error?.partialAnswer ? `\n--- partial ---\n${error.partialAnswer}` : '';
      throw new Error(
        `${error.message} [task_id=${taskId}; session_id=${error.sessionId || 'none'}; processExited=${Boolean(error.processExited)}]${partial}`,
      );
    }
    throw error;
  }
}

const taskSchema = {
  type: 'object',
  properties: {
    ...formalProperties,
    prompt: { type: 'string', description: 'The task for DeepSeek Harness. It runs one session turn and returns the final answer.' },
    cwd: { type: 'string', description: 'Working directory for the DSH session. Defaults to the bridge process cwd.' },
    session_id: { type: 'string', description: 'Resume an existing DSH SDK session id instead of starting a new one. If that session is writer-held (already live in another DSH runtime), the task runs in a new session instead and the answer starts with a [bridge] note.' },
    task_id: { type: 'string', description: 'Optional task ID for run ledger tracking across retries and session fallbacks. Auto-generated when omitted.' },
    timeout_seconds: { type: 'number', description: 'Hard timeout. Default: 900.' },
  },
  additionalProperties: false,
};

startMcpServer({
  name: 'dsh-bridge',
  tools: [
    {
      name: 'dsh_task',
      description:
        'Hand a task to DeepSeek Harness and return its final answer. Uses a persistent `dsh --profile sdk` runtime '
        + '(no per-task cold start); set DSH_BACKEND=headless to spawn a one-shot headless run per call instead. '
        + 'DSH credentials must be available to this process (the account patch or DEEPSEEK_API_KEY). '
        + 'A session_id that is live in another DSH runtime is never a hard failure: the task continues in a new '
        + 'session and the answer is prefixed with a [bridge] note naming that new id in ordinary calls. '
        + 'With formal=true, pass a task_id and prompt, or the decision_id and answer_index to resume. Formal calls preserve session identity.',
      inputSchema: taskSchema,
      async handler(args) {
        if (args.formal !== true && (!args.prompt || typeof args.prompt !== 'string')) throw new Error('prompt is required');
        return runTask(args);
      },
    },
  ],
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { sdk.close().finally(() => process.exit(0)); });
}
process.stdin.on('end', () => { sdk.close().finally(() => process.exit(0)); });
