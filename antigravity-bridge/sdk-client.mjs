// Persistent client for the DSH SDK JSON-RPC runtime (`dsh --profile sdk`).
// One long-lived process serves many tasks, removing the per-task cold start
// that `dsh --profile headless` pays.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

function textOfAssistantMessage(event) {
  const content = event?.data?.message?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

function failureOf(events) {
  for (const event of events) {
    if (event?.type === 'turn/end') {
      const kind = event.data?.reason?.kind;
      if (kind && kind !== 'completed') return event.data.reason;
    }
  }
  return null;
}

function answerOf(events) {
  const failure = failureOf(events);
  if (failure) throw new Error(`DSH turn ended with ${JSON.stringify(failure)}`);
  const messages = events.filter((event) => event?.type === 'assistant/message');
  const last = messages.at(-1);
  if (!last) throw new Error('DSH produced no assistant message');
  return textOfAssistantMessage(last);
}

function partialAnswerOf(events) {
  const messages = events.filter((event) => event?.type === 'assistant/message');
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const text = textOfAssistantMessage(messages[i]).trim();
    if (text) return text;
  }
  return '';
}

function usageOf(events) {
  let lastUsage = null;
  for (const event of events) {
    if (event?.type === 'assistant/message' && event?.data?.usage) {
      lastUsage = event.data.usage;
    } else if (event?.type === 'turn/end' && event?.data?.usage) {
      lastUsage = event.data.usage;
    }
  }
  return lastUsage;
}

class SdkTimeoutError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SdkTimeoutError';
    this.timedOut = true;
    Object.assign(this, details);
  }
}

/**
 * True when a session write-open was refused because another runtime already
 * owns that session's write handle.
 *
 * DSH persists sessions under a single-writer contract: one active write
 * handle per id inside the owning backend, plus a kernel lock (`flock` on
 * `session.lock`, a named semaphore on Windows) across processes. A session
 * that is live in the desktop client therefore cannot be resumed for writing
 * by this bridge's own runtime; the only safe reaction is to continue in a
 * fresh session.
 */
export function isSessionWriteHeld(error) {
  const text = String(error?.message ?? error ?? '');
  return /already owned by an active write handle|session\/writer-held|writer-held|write ownership|EBUSY|resource busy/i.test(text);
}

export class DshSdkClient {
  constructor(options = {}) {
    this.bin = options.bin;
    this.rejectServerRequests = options.rejectServerRequests ?? false;
    this.profile = options.profile || 'sdk';
    this.patch = options.patch;
    this.env = options.env || process.env;
    this.cwd = options.cwd || process.cwd();
    this.provider = options.provider || 'deepseek-official';
    this.model = options.model || 'deepseek-flash';
    this.reasoningEffort = options.reasoningEffort;
    this.startTimeoutMs = options.startTimeoutMs || 120_000;
    this.taskTimeoutMs = options.taskTimeoutMs || 15 * 60 * 1000;

    this.child = null;
    this.childClosed = null;
    this.starting = null;
    this.nextId = 1;
    this.pending = new Map();
    this.sessionEvents = new Map();
    this.stderrTail = '';
    this.#runChain = Promise.resolve();
  }

  #runChain;

  #withLock(fn) {
    const run = this.#runChain.then(fn, fn);
    this.#runChain = run.then(() => undefined, () => undefined);
    return run;
  }

  async ensureStarted(timeoutMs = this.startTimeoutMs) {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) return;
    if (!this.starting) {
      this.starting = this.#start(timeoutMs).finally(() => { this.starting = null; });
    }
    await this.starting;
  }

  async #start(initTimeoutMs = this.startTimeoutMs) {
    const args = ['--profile', this.profile];
    if (this.patch) args.push('--patch', this.patch);
    const useProcessGroup = process.platform !== 'win32';
    const instanceToken = randomUUID();
    this.childInstanceToken = instanceToken;
    const child = spawn(this.bin, args, {
      cwd: this.cwd,
      env: { ...this.env, DSH_BRIDGE_INSTANCE: instanceToken },
      detached: useProcessGroup,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.stderrTail = '';
    this.childClosed = new Promise((resolve) => {
      child.once('close', (code) => {
        const error = new Error(`DSH SDK process exited (code ${code})${this.stderrTail ? `: ${this.stderrTail.trim().slice(-500)}` : ''}`);
        for (const [, pending] of this.pending) pending.reject(error);
        this.pending.clear();
        if (this.child === child) this.child = null;
        resolve(true);
      });
    });
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-8192);
    });
    const readline = createInterface({ input: child.stdout });
    readline.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let message;
      try { message = JSON.parse(trimmed); } catch { return; }
      if (message.id !== undefined && message.id !== null) {
        if (this.rejectServerRequests && typeof message.method === 'string') {
          child.stdin.write(JSON.stringify({
            jsonrpc: '2.0', id: message.id,
            error: { code: -32601, message: 'Use a final dispatch-ask receipt for interactive decisions' },
          }) + '\n');
          return;
        }
        const pending = this.pending.get(message.id);
        if (pending) {
          this.pending.delete(message.id);
          pending.settle(message);
        }
        return;
      }
      if (message.method === 'session.event') {
        const { sessionId, event } = message.params ?? {};
        const bucket = this.sessionEvents.get(sessionId);
        if (bucket) bucket.push(event);
      }
    });
    child.on('error', (error) => {
      for (const [, pending] of this.pending) pending.reject(error);
      this.pending.clear();
      if (this.child === child) this.child = null;
    });

    const params = { cwd: this.cwd, provider: this.provider, model: this.model };
    if (this.reasoningEffort) params.reasoningEffort = this.reasoningEffort;
    await this.request('initialize', params, Math.min(this.startTimeoutMs, initTimeoutMs));
  }

  request(method, params, timeoutMs = 60_000) {
    if (!this.child) return Promise.reject(new Error('DSH SDK process is not running'));
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return Promise.reject(new SdkTimeoutError(`DSH SDK ${method} timed out before dispatch`, { method }));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new SdkTimeoutError(`DSH SDK ${method} timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s`, { method }));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        settle: (message) => {
          clearTimeout(timer);
          if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
          else resolve(message.result);
        },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  #collectDescendantPids(rootPid, instanceToken) {
    if (process.platform === 'win32') return { pids: [], reliable: false };
    const discovered = new Set();
    let ppidOk = !rootPid;
    let markerOk = !instanceToken;
    if (rootPid) {
      try {
        const table = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000 });
        const childrenByParent = new Map();
        for (const line of table.split('\n')) {
          const parts = line.trim().split(/\s+/);
          if (parts.length < 2) continue;
          const pid = Number.parseInt(parts[0], 10);
          const ppid = Number.parseInt(parts[1], 10);
          if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
          if (!childrenByParent.has(ppid)) childrenByParent.set(ppid, []);
          childrenByParent.get(ppid).push(pid);
        }
        const queue = [rootPid];
        while (queue.length > 0) {
          const current = queue.shift();
          for (const childPid of childrenByParent.get(current) || []) {
            if (!discovered.has(childPid) && childPid !== rootPid) {
              discovered.add(childPid);
              queue.push(childPid);
            }
          }
        }
        ppidOk = true;
      } catch { /* ignore ps failure */ }
    }
    // Catch orphaned/reparented descendants via inherited DSH_BRIDGE_INSTANCE env marker
    if (instanceToken) {
      try {
        const envTable = execFileSync('ps', ['eww', '-axo', 'pid=,command='], { encoding: 'utf8', timeout: 2000 });
        const marker = `DSH_BRIDGE_INSTANCE=${instanceToken}`;
        for (const line of envTable.split('\n')) {
          if (!line.includes(marker)) continue;
          const match = /^\s*(\d+)\b/.exec(line);
          if (!match) continue;
          const pid = Number.parseInt(match[1], 10);
          if (Number.isFinite(pid) && pid !== process.pid && pid !== rootPid) {
            discovered.add(pid);
          }
        }
        markerOk = true;
      } catch { /* ignore ps eww failure */ }
    }
    return { pids: [...discovered], reliable: ppidOk && markerOk };
  }

  #isPidAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err?.code === 'EPERM';
    }
  }

  #signalChildTree(child, trackedPids, instanceToken, signal) {
    let reliable = true;
    if (process.platform !== 'win32') {
      const scan = this.#collectDescendantPids(child?.pid, instanceToken);
      for (const pid of scan.pids) trackedPids.add(pid);
      reliable = scan.reliable;
      if (child?.pid) {
        try { process.kill(-child.pid, signal); } catch { /* group may be gone */ }
      }
    }
    if (child) {
      try { child.kill(signal); } catch { /* ignore */ }
    }
    for (const pid of trackedPids) {
      if (process.platform !== 'win32') {
        try { process.kill(-pid, signal); } catch { /* ignore if not group leader */ }
      }
      try { process.kill(pid, signal); } catch { /* already exited */ }
    }
    return reliable;
  }

  async #terminateAndWait(graceMs = 1500) {
    const child = this.child;
    const closed = this.childClosed;
    const instanceToken = this.childInstanceToken;
    if (!child) return true;
    const initialScan = this.#collectDescendantPids(child.pid, instanceToken);
    const trackedPids = new Set(initialScan.pids);
    let allScansReliable = initialScan.reliable;

    try { await this.request('shutdown', {}, Math.min(800, graceMs)); } catch { /* best effort */ }
    try { child.stdin.end(); } catch { /* ignore */ }
    const preKillScan = this.#collectDescendantPids(child.pid, instanceToken);
    for (const pid of preKillScan.pids) trackedPids.add(pid);
    allScansReliable = allScansReliable && preKillScan.reliable;

    if (child.exitCode === null && child.signalCode === null) {
      allScansReliable = this.#signalChildTree(child, trackedPids, instanceToken, 'SIGTERM') && allScansReliable;
      const killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          allScansReliable = this.#signalChildTree(child, trackedPids, instanceToken, 'SIGKILL') && allScansReliable;
        }
      }, graceMs);
      killTimer.unref?.();
      try {
        await closed;
      } finally {
        clearTimeout(killTimer);
      }
    } else if (closed) {
      await closed;
    }

    // Sweep any detached or orphaned descendants from separate process groups
    allScansReliable = this.#signalChildTree(child, trackedPids, instanceToken, 'SIGKILL') && allScansReliable;
    const waitDeadline = Date.now() + 1000;
    while (Date.now() < waitDeadline) {
      const scan = this.#collectDescendantPids(child.pid, instanceToken);
      for (const pid of scan.pids) trackedPids.add(pid);
      allScansReliable = allScansReliable && scan.reliable;
      const alive = [...trackedPids].some((pid) => this.#isPidAlive(pid));
      if (!alive) break;
      await new Promise((r) => setTimeout(r, 25));
      allScansReliable = this.#signalChildTree(child.pid ? { pid: child.pid, kill: () => {} } : null, trackedPids, instanceToken, 'SIGKILL') && allScansReliable;
    }

    const stillAlive = (child.exitCode === null && child.signalCode === null)
      || [...trackedPids].some((pid) => this.#isPidAlive(pid));
    if (this.child === child) {
      this.child = null;
      this.childInstanceToken = null;
    }
    return allScansReliable && !stillAlive;
  }

  /**
   * Run one task in a fresh (or resumed) SDK session and return the final
   * assistant text.
   *
   * Enforces one unified deadline across startup and session RPCs. On timeout,
   * the SDK child process is terminated and awaited until exit before
   * rejecting so no background execution continues writing files.
   *
   * @returns {Promise<{answer: string, sessionId: string, fallback: null | {requestedSessionId: string, reason: string}, usage: object|null}>}
   */
  runTask({ prompt, cwd, sessionId, timeoutMs, allowSessionFallback = true } = {}) {
    const effectiveTimeoutMs = timeoutMs ?? this.taskTimeoutMs;
    if (!Number.isFinite(effectiveTimeoutMs) || effectiveTimeoutMs <= 0 || effectiveTimeoutMs > 2_147_483_647) {
      return Promise.reject(new Error('invalid timeoutMs'));
    }

    return this.#withLock(async () => {
      const deadline = Date.now() + effectiveTimeoutMs;
      const remainingMs = (stage) => {
        const left = deadline - Date.now();
        if (left <= 0) {
          throw new SdkTimeoutError(`DSH task timed out during ${stage} (${Math.round(effectiveTimeoutMs / 1000)}s limit)`);
        }
        return left;
      };

      const bucket = [];
      let activeId = sessionId || `session-${randomUUID()}`;
      let fallback = null;
      try {
        await this.ensureStarted(remainingMs('initialize'));
        this.sessionEvents.set(activeId, bucket);
        if (sessionId) {
          try {
            await this.request('session/resume', { sessionId }, remainingMs('session/resume'));
          } catch (error) {
            if (!isSessionWriteHeld(error)) throw error;
            if (!allowSessionFallback) {
              error.sessionWriteHeld = true;
              throw error;
            }
            this.sessionEvents.delete(activeId);
            fallback = { requestedSessionId: sessionId, reason: String(error?.message ?? error) };
            activeId = `session-${randomUUID()}`;
            this.sessionEvents.set(activeId, bucket);
            process.stderr.write(
              `[dsh-bridge] session "${sessionId}" is writer-held; continuing in new session "${activeId}"\n`,
            );
          }
        }
        if (cwd) {
          await this.request('session/working-directory/set', { sessionId: activeId, path: cwd }, remainingMs('session/working-directory/set'));
        }
        await this.request('session/prompt', {
          sessionId: activeId,
          contentBlocks: [{ type: 'text', text: prompt }],
        }, remainingMs('session/prompt'));
        await this.request('session/wait', { sessionId: activeId }, remainingMs('session/wait'));
        return {
          answer: answerOf(bucket),
          sessionId: activeId,
          fallback,
          usage: usageOf(bucket),
        };
      } catch (error) {
        if (error?.timedOut) {
          const partialAnswer = partialAnswerOf(bucket);
          const usage = usageOf(bucket);
          const processExited = await this.#terminateAndWait();
          throw Object.assign(new SdkTimeoutError(error.message, {
            timedOut: true,
            processExited,
            sessionId: activeId,
            fallback,
            partialAnswer,
            usage,
          }));
        }
        if (error && typeof error === 'object') {
          error.sessionId ??= activeId;
          if (fallback && error.fallback === undefined) error.fallback = fallback;
          if (error.usage === undefined) error.usage = usageOf(bucket);
        }
        throw error;
      } finally {
        this.sessionEvents.delete(activeId);
      }
    });
  }

  async close() {
    return this.#terminateAndWait(2000);
  }
}
