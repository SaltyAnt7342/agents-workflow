import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKSPACE_ROOT = path.resolve(BRIDGE_DIR, '..');
const TASK_ID_RE = /^[a-zA-Z0-9._-]{1,120}$/;

const LEDGER_LOCK_PY = `
import fcntl, json, os, sys
from datetime import datetime, timedelta, timezone

req = json.load(sys.stdin)
file_path = req["filePath"]
op = req["op"]
payload = req["payload"]
lock_path = file_path + ".lock"
os.makedirs(os.path.dirname(file_path), exist_ok=True)
clock = datetime.now(timezone.utc)
def timestamp(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")
now = timestamp(clock)

with open(lock_path, "a+") as lf:
    fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
    existing = None
    if os.path.exists(file_path):
        try:
            with open(file_path, "r", encoding="utf-8") as rf:
                existing = json.load(rf)
        except Exception:
            existing = None

    def reject(message):
        print(json.dumps({"error": message}))
        sys.exit(0)

    if op == "start":
        formal = payload.get("formal")
        formal_state = (existing or {}).get("formal")
        if formal_state is not None and formal is None:
            reject("task requires formal dispatch")
        resume = None
        answer_option = None
        if formal is not None:
            if existing is None and os.path.exists(file_path):
                reject("formal task ledger is corrupt")
            decision_id = formal.get("decisionId")
            answer_index = formal.get("answerIndex")
            if existing is None:
                if decision_id is not None:
                    reject("formal task has no pending decision")
                formal_state = {"seal": formal["seal"], "ask": None, "answers": {}, "events": []}
                if formal.get("execution") is not None:
                    formal_state["execution"] = formal["execution"]
            else:
                if (not formal_state or existing.get("taskId") != payload["taskId"]
                    or any(existing.get(key) != payload[key] for key in ("engine", "cwd", "baseCommit"))
                    or formal_state["seal"] != formal["seal"]):
                    reject("formal task run context changed")
                last_attempt = existing["attempts"][-1]
                if any(last_attempt.get(key) != payload[key] for key in ("mode", "model", "sandbox")):
                    reject("formal task execution settings changed")
                if formal_state.get("execution") is not None and formal_state["execution"] != formal.get("execution"):
                    reject("formal task pinned execution settings changed")
                ask = formal_state["ask"]
                resume = existing.get("lastSessionId") or existing.get("lastThreadId")
                if payload["requestedSessionId"] and payload["requestedSessionId"] != resume:
                    reject("formal session does not match task ledger")
                if decision_id is not None and decision_id in formal_state["answers"]:
                    if formal_state["answers"][decision_id] != answer_index:
                        reject("formal decision already has another answer")
                    print(json.dumps({"duplicate": True, "ledger": existing}))
                    sys.exit(0)
                if (existing.get("status") != "waiting_input" or not ask or not resume or ask["id"] != decision_id
                    or existing.get("diffHash") != formal["beforeHash"]
                    or not isinstance(answer_index, int) or not 0 <= answer_index < len(ask["options"])):
                    reject("formal decision is not pending or worktree drifted")
                answer_option = ask["options"][answer_index]
                formal_state["answers"][decision_id] = answer_index
                formal_state["events"].append({"type": "answer_claimed", "id": decision_id, "index": answer_index, "at": now})
        attempts = list(existing.get("attempts") or []) if isinstance(existing, dict) else []
        attempt_num = len(attempts) + 1
        attempts.append({
            "attempt": attempt_num,
            "engine": payload["engine"],
            "mode": payload["mode"],
            "cwd": payload["cwd"],
            "sandbox": payload.get("sandbox"),
            "model": payload.get("model"),
            "requestedSessionId": resume or payload.get("requestedSessionId"),
            "status": "running",
            "startedAt": now,
            "finishedAt": None,
            "durationMs": None,
            "sessionId": None,
            "threadId": None,
            "fallbackFromSessionId": None,
            "fallbackReason": None,
            "exitCode": None,
            "timedOut": False,
            "processExited": None,
            "baseCommit": payload.get("baseCommit"),
            "diffHash": None,
            "usage": None,
            "error": None,
        })
        if formal is not None and formal.get("deadlineMs") is not None:
            attempts[-1]["deadlineAt"] = timestamp(clock + timedelta(milliseconds=formal["deadlineMs"]))
        ledger = {
            "schemaVersion": 1,
            "taskId": payload["taskId"],
            "createdAt": (existing or {}).get("createdAt") or now,
            "updatedAt": now,
            "engine": payload["engine"],
            "cwd": payload["cwd"],
            "baseCommit": (existing or {}).get("baseCommit") or payload.get("baseCommit"),
            "diffHash": None,
            "status": "running",
            "exitCode": None,
            "latestAttemptNumber": attempt_num,
            "lastSessionId": (existing or {}).get("lastSessionId"),
            "lastThreadId": (existing or {}).get("lastThreadId"),
            "sessions": list((existing or {}).get("sessions") or []),
            "attempts": attempts,
            "review": (existing or {}).get("review"),
        }
        if formal_state is not None:
            ledger["formal"] = formal_state
        tmp_path = f"{file_path}.{os.getpid()}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as wf:
            json.dump(ledger, wf, ensure_ascii=False, indent=2)
            wf.write("\\n")
        os.replace(tmp_path, file_path)
        print(json.dumps({"filePath": file_path, "attemptNumber": attempt_num, "ledger": ledger,
                          "resume": resume, "answerOption": answer_option}))
    elif op == "finish":
        if not isinstance(existing, dict):
            print("null")
            sys.exit(0)
        attempts = list(existing.get("attempts") or [])
        attempt_num = payload["attemptNumber"]
        target = next((a for a in attempts if a.get("attempt") == attempt_num), None)
        if existing.get("formal") is not None:
            if payload.get("formal") is None or target is None or target.get("status") != "running":
                reject("formal receipt is not for an active attempt")
        elif target is None and attempts:
            target = attempts[-1]
        if target is not None:
            target["status"] = payload["status"]
            target["finishedAt"] = now
            target["durationMs"] = payload.get("durationMs")
            target["sessionId"] = payload.get("sessionId")
            target["threadId"] = payload.get("threadId")
            target["fallbackFromSessionId"] = payload.get("fallbackFromSessionId")
            target["fallbackReason"] = payload.get("fallbackReason")
            target["exitCode"] = payload.get("exitCode")
            target["timedOut"] = bool(payload.get("timedOut"))
            target["processExited"] = payload.get("processExited")
            target["diffHash"] = payload.get("diffHash")
            target["usage"] = payload.get("usage")
            target["error"] = payload.get("error")
            if payload.get("formal", {}) and payload["formal"].get("receipt") is not None:
                target["receipt"] = payload["formal"]["receipt"]

        sessions = list(existing.get("sessions") or [])
        for s in (payload.get("fallbackFromSessionId"), payload.get("sessionId"), payload.get("threadId")):
            if s and s not in sessions:
                sessions.append(s)

        latest_num = existing.get("latestAttemptNumber")
        if latest_num is None:
            latest_num = len(attempts)
        is_latest = attempt_num >= latest_num

        updated = dict(existing)
        updated["updatedAt"] = now
        if is_latest:
            updated["status"] = payload["status"]
            updated["exitCode"] = payload.get("exitCode")
            updated["diffHash"] = payload.get("diffHash")
            updated["lastSessionId"] = payload.get("sessionId") or existing.get("lastSessionId")
            updated["lastThreadId"] = payload.get("threadId") or existing.get("lastThreadId")
            formal = payload.get("formal")
            if formal is not None:
                state = updated["formal"]
                if formal["releaseAnswer"]:
                    state["answers"].pop(formal["decisionId"])
                    state["events"].append({"type": "answer_released", "id": formal["decisionId"], "at": now})
                elif formal["ask"] is not None:
                    state["ask"] = formal["ask"]
                    state["events"].append({"type": "ask", "id": state["ask"]["id"], "at": now})
                elif payload["status"] == "completed":
                    state["ask"] = None
        updated["sessions"] = sessions
        updated["attempts"] = attempts

        tmp_path = f"{file_path}.{os.getpid()}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as wf:
            json.dump(updated, wf, ensure_ascii=False, indent=2)
            wf.write("\\n")
        os.replace(tmp_path, file_path)
        print(json.dumps(updated))
`;

export function resolveTaskId(rawTaskId) {
  if (rawTaskId === undefined || rawTaskId === null || rawTaskId === '') {
    return `auto-${randomUUID()}`;
  }
  if (typeof rawTaskId !== 'string') {
    throw new Error('task_id must be a string');
  }
  const trimmed = rawTaskId.trim();
  if (!TASK_ID_RE.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new Error(`invalid task_id "${rawTaskId}": must match ${TASK_ID_RE}`);
  }
  return trimmed;
}

export function resolveRunsDir(cwd) {
  if (process.env.DISPATCH_RUNS_DIR?.trim()) {
    return path.resolve(process.env.DISPATCH_RUNS_DIR.trim());
  }
  let dir = path.resolve(cwd || process.cwd());
  while (true) {
    if (existsSync(path.join(dir, '.tasks'))) {
      return path.join(dir, '.tasks', 'runs');
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.join(DEFAULT_WORKSPACE_ROOT, '.tasks', 'runs');
}

function safeRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function isInsideOrEqual(target, forbidden) {
  const rel = path.relative(safeRealpath(forbidden), safeRealpath(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function assertWritableCwd(cwd, allowedRoot = process.env.BRIDGE_ALLOWED_ROOT) {
  const target = path.resolve(cwd || process.cwd());
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`writable cwd does not exist or is not a directory: ${target}`);
  }
  const realTarget = safeRealpath(target);
  try {
    accessSync(realTarget, constants.W_OK | constants.X_OK);
  } catch (err) {
    throw new Error(`cwd is not writable (${err.code || 'EACCES'}): ${realTarget}`);
  }

  const home = homedir();
  const forbiddenDirs = [
    path.join(home, '.dsh'),
    path.join(home, '.gemini'),
    path.join(home, '.ssh'),
    path.join(home, '.codex'),
    path.join(home, '.aws'),
    path.join(home, 'Library'),
  ];
  for (const forbidden of forbiddenDirs) {
    if (isInsideOrEqual(realTarget, forbidden)) {
      throw new Error(`refusing writable cwd inside protected directory: ${realTarget}`);
    }
  }
  const segments = realTarget.split(path.sep);
  if (segments.includes('.git') || segments.includes('node_modules')) {
    throw new Error(`refusing writable cwd inside internal directory: ${realTarget}`);
  }
  if (allowedRoot?.trim()) {
    const realRoot = safeRealpath(allowedRoot.trim());
    if (!isInsideOrEqual(realTarget, realRoot)) {
      throw new Error(`writable cwd "${realTarget}" resolves outside allowed worktree "${realRoot}"`);
    }
  }
  return realTarget;
}

function runGit(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 4000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256FileStream(filePath) {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    let bytesRead;
    while ((bytesRead = readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function isDispatchMetadataPath(relPath) {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  return norm === '.tasks/runs'
    || norm.startsWith('.tasks/runs/')
    || norm === '.tasks/reviews'
    || norm.startsWith('.tasks/reviews/')
    || norm === '.tasks/archive'
    || norm.startsWith('.tasks/archive/')
    || /^\.tasks\/task-[^/]+\.md$/.test(norm);
}

// Hash one changed path from the working tree (never from the index or HEAD), so
// the digest is identical before and after the change is committed.
function describeWorktreePath(repoRoot, relPath, state) {
  if (state === 'deleted') return { path: relPath, state: 'deleted' };
  const fullPath = path.join(repoRoot, relPath);
  let st;
  try {
    st = lstatSync(fullPath);
  } catch {
    return { path: relPath, state: 'deleted' };
  }
  if (st.isSymbolicLink()) {
    let target = 'unreadable';
    try {
      target = readlinkSync(fullPath);
    } catch {
      // keep the unreadable marker
    }
    return { path: relPath, state: 'symlink', target };
  }
  if (!st.isFile()) {
    return { path: relPath, state: 'other', mode: (st.mode & 0o111) ? '755' : '644' };
  }
  // Git only records the executable bit; a 0600 worktree file becomes 0644 in a
  // commit. Normalize to the two modes git can actually store, otherwise the
  // reviewed hash can never match the committed tree.
  return { path: relPath, state: 'file', mode: (st.mode & 0o111) ? '755' : '644', sha256: sha256FileStream(fullPath) };
}

function listChangedPaths(repoRoot, baseCommit) {
  const changed = new Map();
  const add = (relPath, state) => {
    if (!relPath || isDispatchMetadataPath(relPath)) return;
    changed.set(relPath, state);
  };

  if (baseCommit) {
    const diffOut = runGit(repoRoot, ['diff', '--name-status', '-z', baseCommit, '--', '.']);
    const parts = diffOut.split('\0');
    for (let i = 0; i < parts.length;) {
      const status = parts[i++];
      if (!status) continue;
      if (status.startsWith('R') || status.startsWith('C')) {
        const from = parts[i++];
        const to = parts[i++];
        add(from, 'deleted');
        add(to, 'file');
      } else {
        const relPath = parts[i++];
        add(relPath, status.startsWith('D') ? 'deleted' : 'file');
      }
    }
  }
  // Untracked files are not part of a base diff; they are the one delta only the
  // status listing knows about. Once committed they move into the base diff with
  // the same path and content, so the digest stays stable.
  const statusOut = runGit(repoRoot, ['status', '--porcelain=v1', '-z', '-uall']);
  for (const entry of statusOut.split('\0')) {
    if (entry.startsWith('?? ')) add(entry.slice(3), 'file');
  }
  return [...changed.entries()];
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function listCommitTree(repoRoot, commit) {
  const out = runGit(repoRoot, ['ls-tree', '-r', '-z', commit]);
  const tree = new Map();
  for (const entry of out.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, oid] = entry.slice(0, tab).split(' ');
    if (type !== 'blob') continue;
    tree.set(entry.slice(tab + 1), { mode, oid });
  }
  return tree;
}

/**
 * Hash the delta between a fixed base commit and an existing commit (default HEAD).
 * The bundle shape matches captureGitState, so a reviewed worktree hash can be
 * compared with the tree a commit would actually record.
 * @param {string} cwd
 * @param {string} baseCommit
 * @param {string} [commitRef]
 */
function hashTreeDelta(repoRoot, base, treeish) {
  const tree = listCommitTree(repoRoot, treeish);
  const diffOut = runGit(repoRoot, ['diff', '--name-status', '-z', base, treeish]);
  const changed = new Map();
  const parts = diffOut.split('\0');
  for (let i = 0; i < parts.length;) {
    const status = parts[i++];
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      changed.set(parts[i++], 'deleted');
      changed.set(parts[i++], 'file');
    } else {
      const relPath = parts[i++];
      changed.set(relPath, status.startsWith('D') ? 'deleted' : 'file');
    }
  }
  const files = [];
  for (const [relPath, state] of changed) {
    if (isDispatchMetadataPath(relPath)) continue;
    if (state === 'deleted' || !tree.has(relPath)) {
      files.push({ path: relPath, state: 'deleted' });
      continue;
    }
    const { mode, oid } = tree.get(relPath);
    const content = execFileSync('git', ['-C', repoRoot, 'cat-file', 'blob', oid], {
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (mode === '120000') {
      files.push({ path: relPath, state: 'symlink', target: content.toString('utf8') });
    } else {
      files.push({
        path: relPath,
        state: 'file',
        mode: mode.slice(-3),
        sha256: sha256Buffer(content),
      });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const bundle = { schema: 'dsh.diff.v2.3', base_commit: base, files };
  return createHash('sha256').update(canonicalJson(bundle), 'utf8').digest('hex');
}

export function captureCommitState(cwd, baseCommit, commitRef = 'HEAD') {
  let repoRoot = null;
  try {
    repoRoot = runGit(cwd, ['rev-parse', '--show-toplevel']).trim();
    const base = runGit(repoRoot, ['rev-parse', '--verify', `${baseCommit}^{commit}`]).trim();
    const commit = runGit(repoRoot, ['rev-parse', '--verify', `${commitRef}^{commit}`]).trim();
    return {
      repoRoot,
      baseCommit: base,
      commit,
      diffHash: `sha256:${hashTreeDelta(repoRoot, base, commit)}`,
      error: null,
    };
  } catch (err) {
    return { repoRoot, baseCommit: null, commit: null, diffHash: null, error: err?.message || String(err) };
  }
}

/**
 * Hash what the next commit would record: the staged index tree against the base.
 * Used as a pre-commit gate so a staged tree cannot diverge from the reviewed worktree.
 */
export function captureIndexState(cwd, baseCommit) {
  let repoRoot = null;
  try {
    repoRoot = runGit(cwd, ['rev-parse', '--show-toplevel']).trim();
    const base = runGit(repoRoot, ['rev-parse', '--verify', `${baseCommit}^{commit}`]).trim();
    const tree = runGit(repoRoot, ['write-tree']).trim();
    return {
      repoRoot,
      baseCommit: base,
      tree,
      diffHash: `sha256:${hashTreeDelta(repoRoot, base, tree)}`,
      error: null,
    };
  } catch (err) {
    return { repoRoot, baseCommit: null, tree: null, diffHash: null, error: err?.message || String(err) };
  }
}

/**
 * Hash the working-tree delta against a fixed anchor.
 * @param {string} cwd
 * @param {{baseCommit?: string|null}} [options] anchor commit; defaults to HEAD
 */
export function captureGitState(cwd, options = {}) {
  let repoRoot = null;
  let baseCommit = null;
  let headCommit = null;
  const requestedBase = options && typeof options.baseCommit === 'string' ? options.baseCommit.trim() : null;
  try {
    const inside = runGit(cwd, ['rev-parse', '--is-inside-work-tree']).trim();
    if (inside !== 'true') return { isGitRepo: false, repoRoot: null, baseCommit: null, diffHash: null, error: null };
  } catch (probeErr) {
    const msg = String(probeErr?.stderr || probeErr?.message || '');
    if (/not a git repository/i.test(msg)) {
      return { isGitRepo: false, repoRoot: null, baseCommit: null, diffHash: null, error: null };
    }
    return { isGitRepo: false, repoRoot: null, baseCommit: null, diffHash: null, error: msg || 'git probe failed' };
  }

  try {
    repoRoot = runGit(cwd, ['rev-parse', '--show-toplevel']).trim();
    try {
      headCommit = runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']).trim();
    } catch (headErr) {
      const msg = String(headErr?.stderr || headErr?.message || '');
      if (!/Needed a single revision|unknown revision|ambiguous argument 'HEAD'/i.test(msg)) {
        throw headErr;
      }
    }
    baseCommit = requestedBase || headCommit;
    if (requestedBase) {
      // The caller's anchor must still exist; a rewritten history is an error, not a silent reset.
      runGit(repoRoot, ['rev-parse', '--verify', `${requestedBase}^{commit}`]);
    }

    const files = listChangedPaths(repoRoot, baseCommit)
      .map(([relPath, state]) => describeWorktreePath(repoRoot, relPath, state))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const bundle = {
      schema: 'dsh.diff.v2.3',
      base_commit: baseCommit || 'UNBORN',
      files,
    };
    const digest = createHash('sha256').update(canonicalJson(bundle), 'utf8').digest('hex');

    return {
      isGitRepo: true,
      repoRoot,
      baseCommit,
      headCommit,
      diffHash: `sha256:${digest}`,
      error: null,
    };
  } catch (err) {
    return {
      isGitRepo: true,
      repoRoot,
      baseCommit,
      headCommit,
      diffHash: null,
      error: err?.message || String(err),
    };
  }
}

function mutateLedgerWithFlock(filePath, op, payload) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const stdout = execFileSync('python3', ['-c', LEDGER_LOCK_PY], {
    input: JSON.stringify({ filePath, op, payload }),
    encoding: 'utf8',
    timeout: 8000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const result = JSON.parse(stdout.trim());
  if (result?.error) throw new Error(result.error);
  return result;
}

export function recordRunStart(params) {
  const filePath = path.join(params.runsDir, `${params.taskId}.json`);
  const res = mutateLedgerWithFlock(filePath, 'start', {
    taskId: params.taskId,
    engine: params.engine,
    mode: params.mode,
    cwd: params.cwd,
    sandbox: params.sandbox ?? null,
    model: params.model ?? null,
    requestedSessionId: params.requestedSessionId ?? null,
    baseCommit: params.baseCommit ?? null,
    formal: params.formal ?? null,
  });
  if (params.formal) return res;
  return { filePath: res.filePath, attemptNumber: res.attemptNumber };
}

export function recordRunFinish(params) {
  const filePath = path.join(params.runsDir, `${params.taskId}.json`);
  return mutateLedgerWithFlock(filePath, 'finish', {
    attemptNumber: params.attemptNumber,
    status: params.status,
    durationMs: params.durationMs ?? null,
    sessionId: params.sessionId ?? null,
    threadId: params.threadId ?? null,
    fallbackFromSessionId: params.fallbackFromSessionId ?? null,
    fallbackReason: params.fallbackReason ?? null,
    exitCode: params.exitCode ?? null,
    timedOut: Boolean(params.timedOut),
    processExited: params.processExited ?? null,
    diffHash: params.diffHash ?? null,
    usage: params.usage ?? null,
    error: params.error ?? null,
    formal: params.formal ?? null,
  });
}
