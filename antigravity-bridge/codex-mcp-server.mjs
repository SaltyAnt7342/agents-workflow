// MCP stdio server: exposes the Codex CLI as the `codex_task` tool for
// Antigravity. Creates persistent sessions and returns IDs for follow-up calls.
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { runCodex, DEFAULT_MODEL, DEFAULT_SANDBOX } from './codex-lib.mjs';
import { startMcpServer } from './mcp-lib.mjs';
import { resolveCodexSelection } from './model-router.mjs';
import { formalProperties, formalTimeoutMs, readPinnedFormalExecution, runFormalTurn } from './formal-dispatch.mjs';
import {
  assertWritableCwd,
  captureGitState,
  recordRunFinish,
  recordRunStart,
  resolveRunsDir,
  resolveTaskId,
} from './run-ledger.mjs';
import { triggerBackgroundModelSync } from './sync-models.mjs';

triggerBackgroundModelSync();

const schema = {
  type: 'object',
  properties: {
    ...formalProperties,
    prompt: {
      type: 'string',
      description: 'Task or question for Codex. For arbitration send only the minimal repro (a few hundred tokens), never the whole repo.',
    },
    cwd: { type: 'string', description: 'Working directory. Defaults to the server process cwd.' },
    model: {
      type: 'string',
      description: `Latest Astra only (currently ${DEFAULT_MODEL}). Older model names are redirected.`,
    },
    role: {
      type: 'string',
      enum: ['auto', 'coding', 'review', 'recheck', 'discussion', 'arbiter', 'hard-logic'],
      description: 'Semantic role for automatic selection of the newest optimal Codex model.',
    },
    escalation_reason: { type:'string', maxLength:160, description:'Short reason for a higher effort, without source text or secrets.' },
    reasoning_effort: {
      type: 'string',
      enum: ['low', 'medium', 'high', 'xhigh'],
      description: 'Omit to use role defaults: discussion/recheck low, review medium, coding/hard-logic high, arbiter xhigh. Raising to high/xhigh requires escalation_reason.',
    },
    sandbox: {
      type: 'string',
      enum: ['read-only', 'workspace-write', 'danger-full-access'],
      description: `Default: ${DEFAULT_SANDBOX} (configured by CODEX_SANDBOX). Use read-only for review, workspace-write for scoped edits, or danger-full-access when the user has authorized full local access.`,
    },
    task_id: { type: 'string', description: 'Optional task ID for run ledger tracking across retries. Auto-generated when omitted.' },
    timeout_seconds: { type: 'number', description: 'Hard timeout. Default: 900.' },
    resume: { type: 'string', description: 'Resume a previous Codex thread id, or "last" for the most recent one.' },
  },
  additionalProperties: false,
};

startMcpServer({
  name: 'codex-bridge',
  tools: [
    {
      name: 'codex_task',
      description:
        `Hand a task to the local Codex CLI (${DEFAULT_MODEL}, role-based effort) and return its final answer. `
        + 'Use for complete complex modules or independent review. Skip mechanical checks. On follow-up send changed areas, findings and regression risks only. '
        + 'Creates a persistent Codex CLI session. Returns JSON with answer, threadId, taskId, and desktopUrl; pass that threadId as resume for follow-ups. '
        + 'With formal=true, pass a task_id and prompt, or the decision_id and answer_index to resume. '
        + `Runs non-interactively with approvals disabled; default sandbox is ${DEFAULT_SANDBOX}. This is a CLI session, not the desktop create_thread API.`,
      inputSchema: schema,
      async handler(args) {
        if (args.formal !== true && (!args.prompt || typeof args.prompt !== 'string')) throw new Error('prompt is required');
        const rawCwd = args.cwd ?? process.env.CODEX_CWD ?? process.cwd();
        const formalCwd = args.formal === true && existsSync(path.resolve(rawCwd)) ? realpathSync(rawCwd) : null;
        const pinned = formalCwd && readPinnedFormalExecution(args, resolveRunsDir(formalCwd));
        const sandbox = pinned?.sandbox ?? args.sandbox ?? DEFAULT_SANDBOX;
        if (args.formal === true && sandbox === 'danger-full-access') throw new Error('formal dispatch requires a restricted sandbox');
        if (sandbox === 'danger-full-access' && process.env.CODEX_ALLOW_DANGER_FULL_ACCESS !== '1') {
          throw new Error('sandbox="danger-full-access" is disabled on this controlled bridge (use "read-only" or "workspace-write", or set CODEX_ALLOW_DANGER_FULL_ACCESS=1 explicitly)');
        }
        const cwd = sandbox === 'read-only'
          ? (() => {
            const resolved = path.resolve(rawCwd);
            if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
              throw new Error(`cwd does not exist or is not a directory: ${resolved}`);
            }
            return formalCwd ?? resolved;
          })()
          : assertWritableCwd(rawCwd);

        const selection = pinned || resolveCodexSelection({
          model: args.model,
          role: args.role,
          reasoningEffort: args.reasoning_effort, sandbox, escalationReason: args.escalation_reason,
        });
        const model = selection.model;
        const runsDir = resolveRunsDir(cwd);
        if (args.formal === true) {
          if (pinned) {
            const current = resolveCodexSelection(pinned);
            if (current.model !== pinned.model || current.reasoningEffort !== pinned.reasoningEffort)
              throw new Error('pinned Codex selection retired; re-plan before resuming');
          }
          const execution = pinned || {
            model, reasoningEffort: selection.reasoningEffort, role: args.role ?? null, sandbox, escalationReason: selection.escalationReason,
            requestedModel: args.model ?? null, requestedReasoningEffort: args.reasoning_effort ?? null,
          };
          const timeoutMs = formalTimeoutMs(args.timeout_seconds);
          return runFormalTurn({
            args, engine: 'codex', mode: 'cli', cwd, runsDir, execution, timeoutMs, requestedSessionId: args.resume,
            async execute({ prompt, resume }) {
              try {
                const result = await runCodex({
                  prompt, cwd, model, sandbox, resume, timeoutMs,
                  reasoningEffort: execution.reasoningEffort, fixedSelection: true,
                  role: execution.role, escalationReason: execution.escalationReason, source:'formal', taskId:args.task_id,
                });
                return { ...result, processExited: true };
              } catch (error) {
                if (error.result && !error.result.threadId
                  && /thread-store conflict:.*already has an active writer/i.test(error.message)) {
                  error.sessionWriteHeld = true;
                  error.processExited = true;
                }
                throw error;
              }
            },
          });
        }
        const taskId = resolveTaskId(args.task_id);
        const gitBefore = captureGitState(cwd);
        const { attemptNumber } = recordRunStart({
          runsDir,
          taskId,
          engine: 'codex',
          mode: 'cli',
          cwd,
          sandbox,
          model,
          requestedSessionId: args.resume ?? null,
          baseCommit: gitBefore.baseCommit,
        });

        try {
          const result = await runCodex({
            prompt: args.prompt,
            cwd,
            model,
            role: selection.role, source:'mcp', taskId, escalationReason: selection.escalationReason,
            reasoningEffort: selection.reasoningEffort,
            sandbox,
            timeoutMs: args.timeout_seconds === undefined ? undefined : args.timeout_seconds * 1000,
            resume: args.resume ?? null,
          });
          const gitAfter = captureGitState(cwd, { baseCommit: gitBefore.baseCommit });
          recordRunFinish({
            runsDir,
            taskId,
            attemptNumber,
            status: 'completed',
            durationMs: result.durationMs,
            threadId: result.threadId,
            exitCode: result.exitCode,
            timedOut: false,
            processExited: true,
            diffHash: gitAfter.diffHash,
            usage: result.usage,
          });
          const { stderrTail, ...response } = result;
          return { taskId, ...response };
        } catch (error) {
          const gitAfter = captureGitState(cwd, { baseCommit: gitBefore.baseCommit });
          const r = error?.result;
          const timedOut = /timed out/i.test(error?.message || '');
          recordRunFinish({
            runsDir,
            taskId,
            attemptNumber,
            status: timedOut ? 'timed_out' : 'failed',
            durationMs: r?.durationMs ?? null,
            threadId: r?.threadId ?? null,
            exitCode: r?.exitCode ?? null,
            timedOut,
            processExited: true,
            diffHash: gitAfter.diffHash,
            usage: r?.usage ?? null,
            error: error?.message || String(error),
          });
          throw error;
        }
      },
    },
  ],
});
