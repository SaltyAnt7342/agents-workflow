// Shared helpers for driving the Codex CLI (bundled inside ChatGPT.app).
//
// The CLI is not on PATH; it ships at
//   /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex
// and authenticates through ~/.codex/auth.json (ChatGPT subscription).
import { assertCodexBackgroundBudget, recordCodexUsage } from './codex-usage.mjs';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveCodexSelection } from './model-router.mjs';

const APP_CLI = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';

const initialCodex = resolveCodexSelection({ role: 'coding' });
export const DEFAULT_MODEL = initialCodex.defaults.coding;
export const ARBITER_MODEL = initialCodex.defaults.arbiter;
export const DEFAULT_SANDBOX = process.env.CODEX_SANDBOX || 'read-only';
export const VALID_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh'];

export function codexBinary() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  return existsSync(APP_CLI) ? APP_CLI : 'codex';
}

/**
 * Run one non-interactive Codex turn.
 *
 * @param {object} options
 * @param {string} options.prompt
 * @param {string} [options.cwd]
 * @param {string} [options.model] model slug, 'auto', 'coding', or 'arbiter'
 * @param {'coding'|'review'|'arbiter'|'hard-logic'|'auto'} [options.role] semantic role for auto-selection
 * @param {boolean} [options.autoUpgrade] auto-upgrade older visible slug to newest in lineage
 * @param {boolean} [options.fixedSelection] use an already resolved formal selection verbatim
 * @param {'low'|'medium'|'high'|'xhigh'} [options.reasoningEffort] role default
 * @param {'read-only'|'workspace-write'|'danger-full-access'} [options.sandbox] default read-only
 * @param {number} [options.timeoutMs]
 * @param {string|null} [options.resume] thread id, or 'last'
 * @returns {Promise<{answer: string, threadId: string|null, usage: object|null, model: string, reasoningEffort: string, sandbox: string, exitCode: number, durationMs: number}>}
 */
export function runCodex({
  prompt,
  cwd = process.cwd(),
  model,
  role,
  escalationReason, taskId, source = 'cli',
  fixedSelection = false,
  reasoningEffort,
  sandbox = DEFAULT_SANDBOX,
  timeoutMs = 15 * 60 * 1000,
  resume = null,
} = {}) {
  const selection = resolveCodexSelection({
    model,
    role,
    reasoningEffort,
    sandbox, escalationReason,
  });
  if (fixedSelection && (selection.model !== model || selection.reasoningEffort !== reasoningEffort)) {
    throw new Error('pinned Codex selection no longer allowed; re-plan before resuming');
  }
  const resolvedModel = selection.model;
  const resolvedEffort = selection.reasoningEffort;

  return new Promise((resolve, reject) => {
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt must be a non-empty string');
    if (!['read-only', 'workspace-write', 'danger-full-access'].includes(sandbox)) throw new Error('invalid sandbox');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new Error('invalid timeoutMs');
    if (resume !== null && (typeof resume !== 'string' || !resume.trim() || resume.startsWith('-'))) throw new Error('invalid resume session ID');
    assertCodexBackgroundBudget();
    const workdir = mkdtempSync(path.join(tmpdir(), 'codex-run-'));
    const outFile = path.join(workdir, 'last-message.txt');
    const args = ['exec'];
    args.push(
      '-C', cwd,
      '--skip-git-repo-check',
      '-s', sandbox,
      '-m', resolvedModel,
      '-c', `model_reasoning_effort="${resolvedEffort}"`,
      '-c', 'approval_policy="never"',
      '-o', outFile,
      '--json',
    );
    // Parent-only flags (-C and -s) must precede the resume subcommand.
    // Sessions persist so callers can open them and continue with the returned ID.
    if (resume) args.push('resume', resume === 'last' ? '--last' : resume);
    args.push('-');

    const startedAt = Date.now();
    // Honor explicitly configured networking; never inject an unverified local proxy.
    const env = { ...process.env };
    const child = spawn(codexBinary(), args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let killTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();

    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8192); });
    // An early CLI failure may close stdin; the exit handler reports its actual reason.
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') stderr += `\nstdin: ${error.message}`;
    });
    child.stdin.end(prompt);

    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      rmSync(workdir, { recursive: true, force: true });
      reject(error);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      const answer = existsSync(outFile) ? readFileSync(outFile, 'utf8').trim() : '';
      const events = stdout
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
      const thread = events.find((event) => event?.type === 'thread.started')?.thread_id ?? null;
      const usage = events.find((event) => event?.type === 'turn.completed')?.usage ?? null;
      const failures = events.filter((event) => event?.type === 'error' || event?.type === 'turn.failed');
      rmSync(workdir, { recursive: true, force: true });

      const result = {
        answer: answer || '(codex returned an empty answer)',
        threadId: thread,
        desktopUrl: thread ? `codex://threads/${encodeURIComponent(thread)}` : null,
        usage,
        model: resolvedModel,
        reasoningEffort: resolvedEffort,
        role: selection.role,
        sandbox,
        exitCode: code,
        durationMs: Date.now() - startedAt,
        stderrTail: stderr.trim().slice(-2000),
      };
      const failed = timedOut || code !== 0 || failures.length > 0;
      try {
        recordCodexUsage({
          source, cwd, taskId: taskId || null, threadId: thread || (resume === 'last' ? null : resume),
          resumed: Boolean(resume), model: resolvedModel, role: selection.role, reasoningEffort: resolvedEffort,
          escalationReason: selection.escalationReason, usage, durationMs: result.durationMs,
          status: timedOut ? 'timed_out' : failed ? 'failed' : 'completed',
        });
      } catch (error) {
        result.usageWarning = 'usage log unavailable: ' + error.code;
        console.error(result.usageWarning);
      }
      if (!failed) { resolve(result); return; }
      const reason = timedOut
        ? `timed out after ${Math.round(timeoutMs / 1000)}s`
        : signal ? `killed by ${signal}` : `exit code ${code}`;
      const details = failures.map((event) => event.error?.message ?? event.message ?? JSON.stringify(event)).join('; ');
      const diagnostic = details || stderr.trim();
      reject(Object.assign(
        new Error(`codex failed (${reason})${thread ? ` [threadId=${thread}]` : ''}${diagnostic ? `: ${diagnostic.slice(-1200)}` : ''}`),
        { result },
      ));
    });
  });
}
