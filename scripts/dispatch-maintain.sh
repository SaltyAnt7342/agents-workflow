#!/usr/bin/env bash
# .tasks queue housekeeping (machine-verified state machine).
#
#   scripts/dispatch-maintain.sh status          # queue summary (+ auto-sync model routing)
#   scripts/dispatch-maintain.sh archive [days]  # move ONLY closed/done task pairs older than N days (default 14)
#   scripts/dispatch-maintain.sh check           # sanity checks, non-zero exit on problems
#   scripts/dispatch-maintain.sh sync-models     # refresh live Antigravity/Codex/DSH routing table
#   scripts/dispatch-maintain.sh verify-staged <task_id>  # pre-commit: staged tree must equal the signed diff
#   scripts/dispatch-maintain.sh why <task_id>  # read-only timeline and gate evidence for one task
#   scripts/dispatch-maintain.sh commit <task_id> -m <message>  # commit a formally reviewed staged tree
set -euo pipefail

SCRIPT_PATH="$0"
while [ -L "$SCRIPT_PATH" ]; do
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
  LINK_TARGET="$(readlink "$SCRIPT_PATH")"
  case "$LINK_TARGET" in
    /*) SCRIPT_PATH="$LINK_TARGET" ;;
    *) SCRIPT_PATH="$SCRIPT_DIR/$LINK_TARGET" ;;
  esac
done
ROOT="$(cd "$(dirname "$SCRIPT_PATH")/.." && pwd)"
resolve_tasks_dir() {
  if [ -n "${DISPATCH_TASKS_DIR:-}" ]; then
    printf '%s\n' "$DISPATCH_TASKS_DIR"
    return
  fi
  local dir="$PWD"
  while true; do
    if [ -d "$dir/.tasks" ]; then
      printf '%s\n' "$dir/.tasks"
      return
    fi
    local parent
    parent="$(dirname "$dir")"
    if [ "$parent" = "$dir" ]; then
      break
    fi
    dir="$parent"
  done
  printf '%s\n' "$ROOT/.tasks"
}
TASKS="$(resolve_tasks_dir)"
ARCHIVE="$TASKS/archive"
ACTION="${1:-status}"
DAYS="${2:-14}"
TASK_ARG="${2:-}"

case "$ACTION" in
  status|archive|check|sync-models|verify-staged|why) ;;
  commit)
    if [ "$#" -ne 4 ] || [ "$3" != "-m" ]; then
      echo "usage: $0 commit <task_id> -m <message>" >&2
      exit 2
    fi
    node --input-type=module - "$ROOT" "$TASKS" "$TASK_ARG" "$4" <<'NODE'
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, tasks, taskId, message] = process.argv.slice(2);
const { commitFormalTask } = await import(pathToFileURL(path.join(root, 'antigravity-bridge', 'formal-dispatch.mjs')));
try {
  console.log('dispatch commit: ' + commitFormalTask(tasks, taskId, message));
} catch (error) {
  console.error('dispatch commit: ' + error.message);
  process.exitCode = 1;
}
NODE
    exit
    ;;
  *) echo "usage: $0 status|archive [days]|check|sync-models|verify-staged <task_id>|why <task_id>|commit <task_id> -m <message>" >&2; exit 2 ;;
esac

if [ "$ACTION" = "sync-models" ]; then
  node "$ROOT/antigravity-bridge/sync-models.mjs" --apply
  exit 0
fi

if [ -z "${DISPATCH_TASKS_DIR:-}" ] && [ "$TASKS" = "$ROOT/.tasks" ] && [ "${ANTIGRAVITY_NO_AUTO_SYNC:-0}" != "1" ] && { [ "$ACTION" = "status" ] || [ "$ACTION" = "check" ]; }; then
  node "$ROOT/antigravity-bridge/sync-models.mjs" --apply --quiet >/dev/null 2>&1 || true
fi

if [ "$ACTION" = "why" ]; then
  if [ "$#" -ne 2 ]; then
    echo "usage: $0 why <task_id>" >&2
    exit 2
  fi
  export GIT_OPTIONAL_LOCKS=0
else
  mkdir -p "$ARCHIVE"
fi

node --input-type=module - "$ROOT" "$TASKS" "$ARCHIVE" "$DAYS" "$ACTION" "$TASK_ARG" <<'NODE'
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [rootDir, tasksDir, archiveDir, rawDays, action, taskArg] = process.argv.slice(2);
const { captureGitState, captureCommitState, captureIndexState } = await import(pathToFileURL(path.join(rootDir, 'antigravity-bridge', 'run-ledger.mjs')).href);
const { formalResultUnknown, verifyFormalPlan, verifyFormalReviews } = await import(pathToFileURL(path.join(rootDir, 'antigravity-bridge', 'formal-dispatch.mjs')).href);
const days = action === 'archive' ? Number.parseInt(rawDays, 10) : 14;
if (action === 'archive' && (!Number.isFinite(days) || days < 0)) {
  console.error(`invalid days: ${rawDays}`);
  process.exit(2);
}

function readJson(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return { __corrupt: true };
  }
}

function readText(filePath) {
  if (!existsSync(filePath)) return '';
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function parseR2SortKey(name) {
  if (name === 'R2-DIFF.json') return { isTimestamped: 0, ts: '', seq: 0, name };
  const m = /^R2-DIFF-(\d{8}T\d{6}Z)(?:-(\d+))?\.json$/.exec(name);
  if (!m) return { isTimestamped: 0, ts: '', seq: 0, name };
  return { isTimestamped: 1, ts: m[1], seq: Number.parseInt(m[2] || '0', 10), name };
}

function findR2Diff(taskId, ledger) {
  const reviewDir = path.join(tasksDir, 'reviews', taskId);
  if (existsSync(reviewDir)) {
    const candidates = readdirSync(reviewDir)
      .filter((name) => /^R2-DIFF(?:-\d{8}T\d{6}Z(?:-\d+)?)?\.json$/.test(name))
      .sort((a, b) => {
        const ka = parseR2SortKey(a);
        const kb = parseR2SortKey(b);
        if (ka.isTimestamped !== kb.isTimestamped) return ka.isTimestamped - kb.isTimestamped;
        if (ka.ts !== kb.ts) return ka.ts < kb.ts ? -1 : 1;
        return ka.seq - kb.seq;
      });
    if (candidates.length > 0) {
      const latestFile = path.join(reviewDir, candidates[candidates.length - 1]);
      return { source: latestFile, record: readJson(latestFile) };
    }
  }
  if (ledger?.review && typeof ledger.review === 'object') {
    return { source: 'ledger.review', record: ledger.review };
  }
  return null;
}


function verifyLiveState(workCwd, runBase, revDiff) {
  if (!existsSync(workCwd)) {
    return { ok: false, reason: `ledger cwd no longer exists (${workCwd}); live diff cannot be verified` };
  }
  const liveState = captureGitState(workCwd, { baseCommit: runBase || undefined });
  if (liveState.error) {
    return { ok: false, reason: `live git diff verification failed (${liveState.error})` };
  }
  if (!liveState.isGitRepo) {
    return { ok: false, reason: 'ledger cwd is not a git work tree; live diff cannot be verified' };
  }
  const head = liveState.headCommit || null;
  if (!head) {
    return { ok: false, reason: 'live git HEAD missing; live diff cannot be verified' };
  }
  if (!runBase || head === runBase) {
    if (!liveState.diffHash || liveState.diffHash !== revDiff) {
      return { ok: false, reason: 'live working-tree diff_hash drifted from R2-DIFF' };
    }
    return { ok: true, mode: 'worktree' };
  }
  // HEAD has moved: the delta must be exactly what the commit recorded. A dirty
  // worktree means the reviewed content was not what got committed.
  const dirty = execFileSync('git', ['-C', workCwd, 'status', '--porcelain', '-uno'], {
    encoding: 'utf8',
    timeout: 8000,
  }).trim();
  if (dirty) {
    return { ok: false, reason: 'worktree has uncommitted changes after HEAD moved; commit or re-review the reviewed diff' };
  }
  const commitState = captureCommitState(workCwd, runBase, 'HEAD');
  if (commitState.error) {
    return { ok: false, reason: `committed tree verification failed (${commitState.error})` };
  }
  if (!commitState.diffHash || commitState.diffHash !== revDiff) {
    return { ok: false, reason: 'committed tree differs from R2-DIFF (staged content diverged from the reviewed worktree)' };
  }
  return { ok: true, mode: 'commit' };
}

function isMatchingR2DiffPass(taskId, ledger, reviewWrapper) {
  if (!ledger || ledger.__corrupt) return { ok: false, reason: 'missing or corrupt run ledger' };
  const hasRunningAttempt = Array.isArray(ledger.attempts) && ledger.attempts.some((a) => a?.status === 'running');
  if (hasRunningAttempt) {
    return { ok: false, reason: 'task still has a running attempt' };
  }
  const lastAttempt = Array.isArray(ledger.attempts) && ledger.attempts.length > 0
    ? ledger.attempts[ledger.attempts.length - 1]
    : null;
  const exitCode = ledger.exitCode ?? lastAttempt?.exitCode ?? null;
  if (ledger.status !== 'completed' || exitCode !== 0) {
    return { ok: false, reason: `run not completed cleanly (status=${ledger.status}, exitCode=${exitCode})` };
  }
  if (!reviewWrapper) return { ok: false, reason: 'missing R2-DIFF review record' };
  const r = reviewWrapper.record;
  if (!r || r.__corrupt) return { ok: false, reason: 'corrupt R2-DIFF review record' };
  if (r.gate && r.gate !== 'R2-DIFF') return { ok: false, reason: `unexpected gate ${r.gate}` };
  const verdict = String(r.verdict || r.status || '').toUpperCase();
  if (verdict !== 'PASS') return { ok: false, reason: `R2-DIFF verdict is ${verdict || 'missing'}` };

  const tuple = r.tuple && typeof r.tuple === 'object' ? r.tuple : {};
  const revTaskId = String(tuple.task_id || r.task_id || r.taskId || '').trim();
  if (revTaskId && revTaskId !== taskId) return { ok: false, reason: `R2-DIFF task_id mismatch (${revTaskId})` };

  const reviewerId = String(tuple.reviewer_id || r.reviewer_id || r.reviewerId || r.signer_id || '').trim();
  if (!reviewerId) return { ok: false, reason: 'R2-DIFF missing reviewer_id' };
  const authorId = String(r.author_id || r.authorId || ledger.authorId || '').trim();
  if (authorId && reviewerId === authorId) return { ok: false, reason: 'R2-DIFF violates author recusal' };

  const runDiff = String(ledger.diffHash || ledger.diff_hash || lastAttempt?.diffHash || '').trim();
  const revDiff = String(tuple.diff_hash || r.diff_hash || r.diffHash || '').trim();
  if (!runDiff || !revDiff || runDiff !== revDiff) {
    return { ok: false, reason: 'R2-DIFF diff_hash missing or mismatched with run ledger' };
  }
  const runBase = String(lastAttempt?.baseCommit || ledger.baseCommit || ledger.base_commit || '').trim();
  const revBase = String(tuple.base_commit || r.base_commit || r.baseCommit || '').trim();
  if (runBase && revBase && runBase !== revBase) {
    return { ok: false, reason: 'R2-DIFF base_commit mismatched with run ledger' };
  }
  const workCwd = String(lastAttempt?.cwd || ledger.cwd || '').trim();
  if (!workCwd) {
    return { ok: false, reason: 'run ledger has no cwd; live diff cannot be verified' };
  }
  const live = verifyLiveState(workCwd, runBase, revDiff);
  if (!live.ok) return { ok: false, reason: live.reason };
  return { ok: true, reason: 'verified', workCwd, runBase, revDiff };
}

function extractBodyTaskId(markdownText) {
  const m = /^task_id[：:]\s*([^\s#]+)/m.exec(markdownText);
  if (!m) return null;
  const val = m[1].trim();
  if (!val || val.includes('<')) return null;
  return val;
}

function classifyTask(taskFile, cardDir = tasksDir) {
  const taskId = path.basename(taskFile, '.md');
  const fullTaskPath = path.join(cardDir, taskFile);
  const resultPath = path.join(cardDir, `${taskId}.result.md`);
  const ledgerPath = path.join(tasksDir, 'runs', `${taskId}.json`);

  const taskText = readText(fullTaskPath);
  const bodyTaskId = extractBodyTaskId(taskText);
  const taskIdMismatch = bodyTaskId && bodyTaskId !== taskId ? bodyTaskId : null;
  const hasResultFile = existsSync(resultPath);
  const resultText = hasResultFile ? readText(resultPath) : '';
  const claimsTextPass = /^状态：PASS\b/m.test(resultText);
  const ledger = readJson(ledgerPath);
  const review = findR2Diff(taskId, ledger);

  const hasRunningAttempt = Boolean(
    ledger && !ledger.__corrupt && Array.isArray(ledger.attempts) && ledger.attempts.some((a) => a?.status === 'running'),
  );
  const resultUnknown = formalResultUnknown(ledger);
  let rawR2Check = isMatchingR2DiffPass(taskId, ledger, review);
  if (rawR2Check.ok && ledger?.formal) {
    try {
      verifyFormalReviews(tasksDir, taskId, ledger, cardDir);
    } catch (error) {
      rawR2Check = { ok: false, reason: error.message };
    }
  }
  // A body task_id that disagrees with the filename must not be able to reach PASS:
  // the ledger and review paths are derived from the filename, so the two identifiers
  // have to be the same string for the evidence chain to mean anything.
  const r2Check = taskIdMismatch
    ? { ok: false, reason: `task_id mismatch: body="${taskIdMismatch}" != file="${taskId}"` }
    : rawR2Check;
  const lastAttempt = Array.isArray(ledger?.attempts) && ledger.attempts.length > 0
    ? ledger.attempts[ledger.attempts.length - 1]
    : null;
  const exitCode = ledger?.exitCode ?? lastAttempt?.exitCode ?? null;
  const reviewVerdict = String(review?.record?.verdict || review?.record?.status || '').toUpperCase();
  const ledgerClosed = !hasRunningAttempt && ledger && !ledger.__corrupt && (ledger.status === 'closed' || ledger.status === 'cancelled');

  let state = 'pending';
  let note = 'no machine run yet';
  if (ledger?.__corrupt) {
    state = 'fail';
    note = 'corrupt run ledger';
  } else if (hasRunningAttempt) {
    state = 'pending';
    note = resultUnknown ? 'result_unknown: deadline passed without a receipt' : 'running attempt still active';
  } else if (ledger?.formal && ledger.status === 'waiting_input') {
    note = 'waiting_input, decision ' + (ledger.formal.ask?.id || 'missing');
  } else if (ledger?.formal && ledger.status === 'blocked') {
    state = 'fail';
    note = 'formal execution blocked, inspect run ledger';
  } else if (r2Check.ok) {
    state = 'pass';
    note = 'verified by machine run + matching R2-DIFF';
  } else if (ledgerClosed) {
    state = 'closed';
    note = `explicitly ${ledger.status}`;
  } else if (reviewVerdict === 'FAIL' || ledger?.status === 'failed' || ledger?.status === 'timed_out') {
    state = 'fail';
    note = reviewVerdict === 'FAIL' ? 'R2-DIFF FAIL' : `run ${ledger?.status}`;
  } else if ((ledger?.status === 'completed' && exitCode === 0) || hasResultFile) {
    state = 'diff_ready';
    note = r2Check.reason;
  }

  return {
    taskId,
    taskIdMismatch,
    fullTaskPath,
    resultPath,
    hasResultFile,
    claimsTextPass,
    state,
    resultUnknown,
    note,
    closed: state === 'pass' || state === 'closed',
    ledgerSnapshot: ledger && !ledger.__corrupt ? {
      updatedAt: ledger.updatedAt ?? null,
      attemptCount: Array.isArray(ledger.attempts) ? ledger.attempts.length : 0,
      status: ledger.status ?? null,
      diffHash: ledger.diffHash ?? null,
    } : null,
    liveCheck: r2Check.ok && r2Check.workCwd ? {
      workCwd: r2Check.workCwd,
      runBase: r2Check.runBase,
      revDiff: r2Check.revDiff,
    } : null,
    mtimeMs: statSync(fullTaskPath).mtimeMs,
  };
}

if (action === 'why') {
  if (!/^task-[A-Za-z0-9._-]{1,115}$/.test(taskArg)) {
    console.error('why requires a valid task_id starting with task-');
    process.exit(2);
  }
  const name = taskArg + '.md';
  const cardDir = existsSync(path.join(tasksDir, name)) ? tasksDir : archiveDir;
  if (!existsSync(path.join(cardDir, name))) {
    console.error('why: task card not found for ' + taskArg);
    process.exit(1);
  }
  const item = classifyTask(name, cardDir);
  const ledger = readJson(path.join(tasksDir, 'runs', taskArg + '.json'));
  console.log(`${taskArg} (${cardDir === archiveDir ? 'archived' : 'active'}): ${item.note}`);
  if (item.taskIdMismatch) console.log('task card ID mismatch: ' + item.taskIdMismatch);
  const base = ledger?.baseCommit || /^base_commit[：:]\s*([a-fA-F0-9]{40,64})/m.exec(readText(item.fullTaskPath))?.[1];
  if (base) {
    try {
      const { plan } = verifyFormalPlan(tasksDir, taskArg, base, cardDir);
      console.log('R2-PLAN: verified ' + plan.review_id);
    } catch (error) {
      console.log('R2-PLAN: ' + error.message);
    }
  }
  const diff = findR2Diff(taskArg, ledger);
  if (diff) console.log(`R2-DIFF: ${diff.record?.review_id || 'unknown ID'} (${diff.record?.verdict || 'unknown verdict'})`);
  if (ledger?.formal) {
    console.log('execution: ' + (ledger.formal.execution ? JSON.stringify({
      ...ledger.formal.execution, engine: ledger.engine, cwd: ledger.cwd,
    }) : 'legacy ledger; only per-attempt model and sandbox recorded'));
    if (ledger.formal.ask) console.log('decision pending: ' + ledger.formal.ask.id);
  }
  const lastError = Array.isArray(ledger?.attempts) && ledger.attempts.at(-1)?.error;
  if (typeof lastError === 'string' && lastError) {
    console.log('last attempt error: ' + lastError.replace(/\s+/g, ' ').slice(0, 300));
  }
  const timeline = (Array.isArray(ledger?.attempts) ? ledger.attempts : []).flatMap((attempt) => [
    { at: attempt.startedAt, text: `attempt ${attempt.attempt} started (${attempt.engine}, ${attempt.model || 'unspecified model'})` },
    ...(attempt.finishedAt ? [{ at: attempt.finishedAt, text: `attempt ${attempt.attempt} ${attempt.status}${
      attempt.receipt ? ' (receipt ' + attempt.receipt.state + ')' : ''}` }] : []),
  ]);
  for (const event of Array.isArray(ledger?.formal?.events) ? ledger.formal.events : []) {
    timeline.push({ at: event.at, text: `${event.type} ${event.id}` });
  }
  timeline.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const entry of timeline) console.log(`${entry.at || 'unknown time'} ${entry.text}`);
  process.exit(0);
}

const taskFiles = existsSync(tasksDir)
  ? readdirSync(tasksDir).filter((name) => /^task-.*\.md$/.test(name) && !name.endsWith('.result.md')).sort()
  : [];
const archivedFiles = existsSync(archiveDir)
  ? readdirSync(archiveDir).filter((name) => /^task-.*\.md$/.test(name) && !name.endsWith('.result.md')).sort()
  : [];

const classified = taskFiles.map((taskFile) => classifyTask(taskFile));

if (action === 'status') {
  const counts = {
    total: classified.length,
    pending: classified.filter((t) => t.state === 'pending').length,
    diff_ready: classified.filter((t) => t.state === 'diff_ready').length,
    pass: classified.filter((t) => t.state === 'pass').length,
    fail: classified.filter((t) => t.state === 'fail').length,
    closed: classified.filter((t) => t.state === 'closed').length,
    archived: archivedFiles.length,
  };
  console.log(
    `tasks: ${counts.total} total | ${counts.pending} pending | ${counts.diff_ready} diff_ready | ${counts.pass} pass | ${counts.fail} fail | ${counts.archived} archived`,
  );
  const unclosed = classified.filter((t) => !t.closed);
  if (unclosed.length > 0) {
    console.log('open:');
    for (const item of unclosed) {
      const warnPass = item.claimsTextPass ? ' [IGNORED text "状态：PASS"]' : '';
      const warnId = item.taskIdMismatch ? ` [task_id mismatch: body="${item.taskIdMismatch}" != file="${item.taskId}"]` : '';
      console.log(`  - ${item.taskId} (${item.state}: ${item.note})${warnPass}${warnId}`);
    }
  }
  process.exit(0);
}

const ARCHIVE_LOCK_PY = `
import fcntl, json, os, subprocess, sys

req = json.load(sys.stdin)
ledger_path = req["ledgerPath"]
lock_path = ledger_path + ".lock"
os.makedirs(os.path.dirname(ledger_path), exist_ok=True)
with open(lock_path, "a+") as lf:
    fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
    expected = req.get("expectedLedger")
    if os.path.exists(ledger_path):
        try:
            with open(ledger_path, "r", encoding="utf-8") as rf:
                ledger = json.load(rf)
        except Exception:
            print("corrupt")
            sys.exit(0)
        attempts = ledger.get("attempts") or []
        if ledger.get("status") == "running" or any(isinstance(a, dict) and a.get("status") == "running" for a in attempts):
            print("running")
            sys.exit(0)
        if not isinstance(expected, dict):
            print("changed")
            sys.exit(0)
        if (
            ledger.get("updatedAt") != expected.get("updatedAt")
            or len(attempts) != expected.get("attemptCount")
            or ledger.get("status") != expected.get("status")
            or ledger.get("diffHash") != expected.get("diffHash")
        ):
            print("changed")
            sys.exit(0)
    elif expected is not None:
        print("changed")
        sys.exit(0)
    live = req.get("liveCheck")
    if isinstance(live, dict) and live.get("workCwd") and os.path.exists(live["workCwd"]):
        probe = subprocess.run(
            ["node", "--input-type=module", "-e", req["liveProbeCode"], live["workCwd"], live.get("runBase") or ""],
            capture_output=True,
            text=True,
            timeout=6,
        )
        if probe.returncode != 0:
            print("changed")
            sys.exit(0)
        live_state = json.loads(probe.stdout.strip())
        if live_state.get("error") or not live_state.get("isGitRepo") or not live_state.get("head"):
            print("changed")
            sys.exit(0)
        run_base = live.get("runBase") or ""
        if not run_base or live_state.get("head") == run_base:
            if live_state.get("worktree") != live.get("revDiff"):
                print("changed")
                sys.exit(0)
        else:
            if not live_state.get("clean"):
                print("changed")
                sys.exit(0)
            if live_state.get("commitError") or live_state.get("commitHash") != live.get("revDiff"):
                print("changed")
                sys.exit(0)
    os.replace(req["taskSrc"], req["taskDst"])
    if req.get("resultSrc") and os.path.exists(req["resultSrc"]):
        os.replace(req["resultSrc"], req["resultDst"])
    print("archived")
`;

if (action === 'archive') {
  const cutoffMs = Date.now() - days * 86_400_000;
  mkdirSync(archiveDir, { recursive: true });
  let moved = 0;
  let skippedOpen = 0;
  const ledgerModuleUrl = pathToFileURL(path.join(rootDir, 'antigravity-bridge', 'run-ledger.mjs')).href;
  const liveProbeCode = `import { execFileSync } from 'node:child_process';
import { captureGitState, captureCommitState } from ${JSON.stringify(ledgerModuleUrl)};
const cwd = process.argv[1];
const base = process.argv[2] || undefined;
const s = captureGitState(cwd, { baseCommit: base });
let clean = null, commitHash = null, commitError = null;
if (s.isGitRepo && s.headCommit && base && s.headCommit !== base) {
  clean = execFileSync('git', ['-C', cwd, 'status', '--porcelain', '-uno'], { encoding: 'utf8' }).trim() === '';
  if (clean) {
    const c = captureCommitState(cwd, base, 'HEAD');
    commitHash = c.diffHash;
    commitError = c.error;
  }
}
console.log(JSON.stringify({ error: s.error, isGitRepo: s.isGitRepo, head: s.headCommit, worktree: s.diffHash, clean, commitHash, commitError }));`;
  for (const item of classified) {
    if (item.mtimeMs > cutoffMs) continue;
    if (!item.closed) {
      skippedOpen += 1;
      continue;
    }
    const ledgerPath = path.join(tasksDir, 'runs', `${item.taskId}.json`);
    const outcome = execFileSync('python3', ['-c', ARCHIVE_LOCK_PY], {
      input: JSON.stringify({
        ledgerPath,
        expectedLedger: item.ledgerSnapshot,
        liveCheck: item.liveCheck,
        liveProbeCode,
        taskSrc: item.fullTaskPath,
        taskDst: path.join(archiveDir, `${item.taskId}.md`),
        resultSrc: item.hasResultFile ? item.resultPath : null,
        resultDst: path.join(archiveDir, `${item.taskId}.result.md`),
      }),
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    if (outcome === 'archived') {
      moved += 1;
    } else {
      skippedOpen += 1;
    }
  }
  console.log(`archived ${moved} closed task(s) older than ${days}d into .tasks/archive/ (skipped ${skippedOpen} open task(s))`);
  process.exit(0);
}


if (action === 'verify-staged') {
  if (!taskArg) {
    console.error('usage: dispatch-maintain.sh verify-staged <task_id>');
    process.exit(2);
  }
  const taskId = taskArg;
  const ledgerPath = path.join(tasksDir, 'runs', `${taskId}.json`);
  const ledger = readJson(ledgerPath);
  if (!ledger || ledger.__corrupt) {
    console.error(`verify-staged: missing or corrupt run ledger for ${taskId}`);
    process.exit(1);
  }
  const review = findR2Diff(taskId, ledger);
  const check = isMatchingR2DiffPass(taskId, ledger, review);
  if (!check.ok) {
    console.error(`verify-staged: ${check.reason}`);
    process.exit(1);
  }
  const base = String(ledger.attempts?.[ledger.attempts.length - 1]?.baseCommit || ledger.baseCommit || '').trim();
  const workCwd = String(ledger.attempts?.[ledger.attempts.length - 1]?.cwd || ledger.cwd || '').trim();
  if (!base || !workCwd) {
    console.error('verify-staged: ledger is missing baseCommit or cwd');
    process.exit(1);
  }
  const indexState = captureIndexState(workCwd, base);
  if (indexState.error) {
    console.error(`verify-staged: ${indexState.error}`);
    process.exit(1);
  }
  if (indexState.diffHash !== check.revDiff) {
    console.error('verify-staged: staged tree differs from the signed R2-DIFF; stage exactly the reviewed content');
    process.exit(1);
  }
  console.log(`verify-staged: ok (${taskId}, ${indexState.diffHash})`);
  process.exit(0);
}

if (action === 'check') {
  let problems = 0;
  const oneDayAgoMs = Date.now() - 86_400_000;
  for (const item of classified) {
    if (item.resultUnknown) {
      console.log(`warn: ${item.taskId} ${item.note}`);
      problems += 1;
    } else if (item.state === 'pending' && item.mtimeMs < oneDayAgoMs) {
      console.log(`warn: ${item.taskId} has no machine run after 1 day`);
      problems += 1;
    }
    if (item.claimsTextPass && item.state !== 'pass') {
      console.log(`warn: ${item.taskId}.result.md claims "状态：PASS" without valid machine run + matching R2-DIFF (${item.note})`);
      problems += 1;
    }
    if (item.taskIdMismatch) {
      console.log(`warn: ${item.taskId}.md task_id "${item.taskIdMismatch}" does not match filename "${item.taskId}"`);
      problems += 1;
    }
    if (item.state === 'fail') {
      console.log(`warn: ${item.taskId} is in fail state (${item.note})`);
      problems += 1;
    }
  }
  const resultFiles = readdirSync(tasksDir).filter((name) => /^task-.*\.result\.md$/.test(name));
  for (const rf of resultFiles) {
    const taskId = rf.replace(/\.result\.md$/, '');
    if (!existsSync(path.join(tasksDir, `${taskId}.md`)) && !existsSync(path.join(archiveDir, `${taskId}.md`))) {
      console.log(`warn: ${rf} has no task file`);
      problems += 1;
    }
  }
  if (problems === 0) {
    console.log('check: ok');
  } else {
    console.log(`check: ${problems} problem(s)`);
    process.exit(1);
  }
}
NODE
