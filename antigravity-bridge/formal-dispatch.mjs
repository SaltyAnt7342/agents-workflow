import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { captureGitState, captureIndexState, recordRunStart, recordRunFinish, resolveTaskId } from './run-ledger.mjs';

export const formalProperties = {
  formal: { type: 'boolean', description: 'Use an approved task card and return a structured dispatch receipt.' },
  decision_id: { type: 'string', description: 'Pending ask ID returned by a formal turn.' },
  answer_index: { type: 'integer', minimum: 0, description: 'Operator-selected option index, starting at zero.' },
};

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function formalTaskId(raw) {
  requireCondition(typeof raw === 'string' && /^task-[a-zA-Z0-9._-]+$/.test(raw),
    'formal dispatch requires an explicit task_id starting with task-');
  return resolveTaskId(raw);
}

const FORMAL_TIMEOUT_MAX_MS = 600_000;
const SHUTDOWN_GRACE_MS = 60_000;
const RECEIPT_EVIDENCE_LIMIT = 16_384;

export function formalTimeoutMs(timeoutSeconds) {
  if (timeoutSeconds === undefined) return FORMAL_TIMEOUT_MAX_MS;
  requireCondition(Number.isFinite(timeoutSeconds) && timeoutSeconds > 0, 'timeout_seconds must be positive and finite');
  return Math.min(timeoutSeconds, FORMAL_TIMEOUT_MAX_MS / 1000) * 1000;
}

export function formalResultUnknown(ledger, now = Date.now()) {
  return Boolean(ledger?.formal && Array.isArray(ledger.attempts) && ledger.attempts.some((attempt) => {
    if (attempt?.status !== 'running' || attempt.finishedAt) return false;
    const deadline = attempt.deadlineAt ? Date.parse(attempt.deadlineAt)
      : Date.parse(attempt.startedAt) + FORMAL_TIMEOUT_MAX_MS + SHUTDOWN_GRACE_MS;
    return now > deadline;
  }));
}

export function readPinnedFormalExecution(args, runsDir) {
  if (args.decision_id === undefined) return null;
  const taskId = formalTaskId(args.task_id);
  const file = path.join(runsDir, taskId + '.json');
  if (!existsSync(file)) return null;
  const pinned = JSON.parse(readFileSync(file, 'utf8')).formal?.execution;
  if (!pinned) return null;
  const requests = [
    ['model', [pinned.model, pinned.requestedModel, 'auto']],
    ['role', [pinned.role]],
    ['reasoning_effort', [pinned.reasoningEffort, pinned.requestedReasoningEffort]],
    ['sandbox', [pinned.sandbox]],
  ];
  for (const [key, allowed] of requests) {
    requireCondition(args[key] === undefined || allowed.includes(args[key]), 'formal task execution settings changed: ' + key);
  }
  return pinned;
}

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function hash(bytes) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return '{' + Object.keys(value).sort()
    .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

function latestPass(dir, gate, taskId, base) {
  const names = readdirSync(dir).filter((name) => {
    const suffix = name.slice(gate.length);
    return name.startsWith(gate) && /^(?:-\d{8}T\d{6}Z(?:-\d+)?)?\.json$/.test(suffix);
  });
  names.sort((a, b) => {
    if (a === gate + '.json') return -1;
    if (b === gate + '.json') return 1;
    return a.localeCompare(b, 'en', { numeric: true });
  });
  requireCondition(names.length, 'missing ' + gate + ' review');
  const review = JSON.parse(readFileSync(path.join(dir, names.at(-1)), 'utf8'));
  requireCondition(review.gate === gate && review.verdict === 'PASS' && typeof review.review_id === 'string'
    && review.review_id && review.task_id === taskId && review.tuple?.task_id === taskId
    && review.tuple.base_commit === base, gate + ' is not a PASS for this task and base');
  requireCondition(typeof review.signer_id === 'string' && review.signer_id.includes('/')
    && !review.signer_id.startsWith('codex/') && review.signer_id === review.tuple.reviewer_id
    && review.author_id && review.author_id !== review.signer_id
    && review.drafter_id && review.drafter_id !== review.signer_id && review.drafter_id !== review.author_id,
  gate + ' reviewer identities are missing or conflict');
  return review;
}

export function verifyFormalPlan(tasksDir, taskId, base, cardDir = tasksDir) {
  const card = readFileSync(path.join(cardDir, taskId + '.md'), 'utf8');
  const fields = [...card.matchAll(/^task_id[：:]\s*([^\s#]+)/gm)].map((match) => match[1]);
  requireCondition(fields.length === 1 && fields[0] === taskId, 'task card ID does not match task_id');
  const dir = path.join(tasksDir, 'reviews', taskId);
  const plan = latestPass(dir, 'R2-PLAN', taskId, base);
  const scope = JSON.parse(readFileSync(path.join(dir, 'scope.json'), 'utf8'));
  const planBytes = readFileSync(path.join(dir, 'plan.md'), 'utf8')
    .replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '');
  const seal = { reviewId: plan.review_id, scopeHash: hash(canonicalJson(scope)), planHash: hash(planBytes) };
  requireCondition(scope.schema === 'dsh.scope.v2.2' && scope.task_id === taskId && scope.base_commit === base
    && scope.gate_class === plan.gate_class && ['G1', 'G2', 'G3'].includes(scope.gate_class)
    && Array.isArray(scope.files)
    && plan.tuple.diff_hash === null && plan.tuple.scope_hash === seal.scopeHash && plan.tuple.plan_hash === seal.planHash,
  'R2-PLAN scope or plan changed');
  return { plan, scope, seal };
}

const askInstruction = '\n\nIf a human decision is needed, stop work and end the final reply with this exact format:\n'
  + '~~~dispatch-ask\n{"question":"Your question","options":["First option","Second option"]}\n~~~\n'
  + 'Do not call the SDK interactive question tool. A receipt asks for a decision and does not grant approval.';

export function parseAsk(answer) {
  const backticks = String.fromCharCode(96).repeat(3);
  const lines = answer.trimEnd().split(/\r?\n/);
  const isTag = (line) => line.trimEnd() === backticks + 'dispatch-ask' || line.trimEnd() === '~~~dispatch-ask';
  const candidates = [];
  for (const [start, line] of lines.entries()) {
    const explicit = isTag(line);
    if (!explicit && line.trimEnd() !== backticks + 'json' && line.trimEnd() !== '~~~json') continue;
    const fence = line.slice(0, 3);
    const end = lines.findIndex((candidate, index) => index > start && candidate.trimEnd() === fence);
    const body = lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
    if (explicit || (/"question"\s*:/.test(body) && /"options"\s*:/.test(body))) candidates.push({ explicit, end, body });
  }
  requireCondition(candidates.length <= 1, 'multiple formal ask blocks');
  if (!candidates.length) return { ask: null };
  const { explicit, end, body } = candidates[0];
  requireCondition(end === -1 || end === lines.length - 1, 'dispatch-ask block is not final');
  requireCondition(explicit || end !== -1, 'unterminated JSON ask block');
  const repairs = [];
  if (end === -1) repairs.push('closed_fence');
  let json = body;
  let ask;
  try {
    ask = JSON.parse(json);
  } catch {
    requireCondition(explicit, 'invalid JSON ask block');
    // Match strings first so commas inside wording never change.
    json = body.replace(/"(?:\\[\s\S]|[^"\\])*"|,(\s*[}\]])/g, (match, close) => close ?? match);
    requireCondition(json !== body, 'invalid dispatch-ask JSON');
    repairs.push('trailing_comma');
    try { ask = JSON.parse(json); } catch { throw new Error('invalid dispatch-ask JSON after format repair'); }
  }
  // A generic JSON fence with extra fields may be ordinary business output.
  if (!explicit && (!ask || Object.keys(ask).length !== 2 || !Object.hasOwn(ask, 'question')
    || !Object.hasOwn(ask, 'options'))) return { ask: null };
  const fields = [...json.matchAll(/"(?:\\[\s\S]|[^"\\])*"/g)]
    .filter((match) => /^\s*:/.test(json.slice(match.index + match[0].length)))
    .map((match) => JSON.parse(match[0])).sort();
  requireCondition(fields.length === 2 && fields[0] === 'options' && fields[1] === 'question'
    && typeof ask?.question === 'string' && ask.question.trim().length > 0 && ask.question.length <= 1000
    && Array.isArray(ask.options) && ask.options.length >= 2 && ask.options.length <= 8
    && ask.options.every((option) => typeof option === 'string' && option.trim().length > 0 && option.length <= 200),
  'dispatch-ask requires one question and two to eight short options, with no duplicate or extra fields');
  return { ask: { id: randomUUID(), question: ask.question, options: ask.options }, repairs };
}

function receiptEvidence(answer, outcome) {
  return { ...outcome, original: answer.slice(0, RECEIPT_EVIDENCE_LIMIT), truncated: answer.length > RECEIPT_EVIDENCE_LIMIT };
}

export async function runFormalTurn({ args, engine, mode, cwd, runsDir, execution, timeoutMs, requestedSessionId, execute }) {
  const taskId = formalTaskId(args.task_id);
  const deciding = args.decision_id !== undefined || args.answer_index !== undefined;
  if (deciding) {
    requireCondition(typeof args.decision_id === 'string' && Number.isInteger(args.answer_index)
      && args.answer_index >= 0 && !args.prompt, 'formal answer requires decision_id and answer_index without a prompt');
  } else {
    requireCondition(typeof args.prompt === 'string' && args.prompt.trim() && !requestedSessionId,
      'first formal turn requires a prompt and starts a new session');
  }
  const before = captureGitState(cwd);
  requireCondition(before.headCommit && before.diffHash && !before.error, 'cannot capture formal worktree');
  const tasksDir = path.dirname(runsDir);
  const { plan, seal } = verifyFormalPlan(tasksDir, taskId, before.headCommit);
  const authorVendor = engine === 'dsh' ? 'deepseek' : engine;
  requireCondition(plan.author_id.startsWith(authorVendor + '/'), 'formal run engine differs from the approved author');
  const started = recordRunStart({
    taskId, runsDir, engine, mode, cwd, model: execution.model, sandbox: execution.sandbox, requestedSessionId,
    baseCommit: before.headCommit,
    formal: {
      seal, beforeHash: before.diffHash, decisionId: args.decision_id, answerIndex: args.answer_index,
      execution, deadlineMs: timeoutMs + SHUTDOWN_GRACE_MS,
    },
  });
  const receipt = (ledger, extra = {}) => ({
    taskId, attemptNumber: ledger.latestAttemptNumber, status: ledger.status,
    sessionId: ledger.lastSessionId || null, threadId: ledger.lastThreadId || null,
    baseCommit: ledger.baseCommit, diffHash: ledger.diffHash, pendingAsk: ledger.formal.ask, ...extra,
  });
  if (started.duplicate) return receipt(started.ledger, { duplicate: true });
  const { attemptNumber, answerOption, resume } = started;
  const prompt = deciding
    ? 'Operator answered the pending dispatch question. Decision ID and selected option (JSON): '
      + JSON.stringify({ id: args.decision_id, option: answerOption })
      + '\nContinue the approved plan from this session.'
    : args.prompt;
  const startedAt = Date.now();
  let result;
  let ask;
  let evidence;
  let failure;
  let after;
  try {
    result = await execute({ prompt: prompt + askInstruction, resume });
    requireCondition(result.processExited === true, 'formal runtime exit was not verified');
    requireCondition(typeof result.answer === 'string' && result.answer.trim(), 'formal turn returned no answer');
    const session = result.sessionId || result.threadId;
    requireCondition(session && (!resume || resume === session), 'formal session identity changed');
    after = captureGitState(cwd, { baseCommit: before.headCommit });
    requireCondition(after.headCommit === before.headCommit && after.diffHash && !after.error,
      'formal worktree base changed or cannot be read');
    const currentSeal = verifyFormalPlan(tasksDir, taskId, before.headCommit).seal;
    requireCondition(Object.keys(seal).every((key) => currentSeal[key] === seal[key]), 'formal plan approval changed during execution');
    try {
      const parsed = parseAsk(result.answer);
      ask = parsed.ask;
      if (parsed.repairs?.length) evidence = receiptEvidence(result.answer, { state: 'repaired', repairs: parsed.repairs });
    } catch (error) {
      evidence = receiptEvidence(result.answer, { state: 'blocked', error: error.message });
      throw error;
    }
  } catch (error) {
    failure = error;
    after = captureGitState(cwd, { baseCommit: before.headCommit });
  }
  const writerHeld = Boolean(failure?.sessionWriteHeld && failure.processExited === true && deciding
    && after.headCommit === before.headCommit && after.diffHash === before.diffHash);
  const status = writerHeld || ask ? 'waiting_input' : failure ? 'blocked' : 'completed';
  const ledger = recordRunFinish({
    taskId, runsDir, attemptNumber, status, durationMs: Date.now() - startedAt,
    sessionId: result?.sessionId, threadId: result?.threadId, exitCode: failure ? null : 0,
    timedOut: failure?.timedOut, processExited: result?.processExited ?? failure?.processExited ?? null,
    diffHash: after.diffHash, usage: result?.usage, error: failure?.message,
    formal: { ask: ask || null, releaseAnswer: writerHeld, decisionId: args.decision_id, receipt: evidence },
  });
  return receipt(ledger, failure
    ? { error: failure.message, ...(writerHeld && { reason: 'session_busy' }) }
    : { answer: result.answer, ...(evidence && { receiptRepairs: evidence.repairs }) });
}

export function verifyFormalReviews(tasksDir, taskId, ledger, cardDir = tasksDir) {
  requireCondition(ledger.taskId === taskId && ledger.formal && ledger.status === 'completed' && ledger.exitCode === 0
    && ledger.attempts.at(-1)?.processExited === true, 'task has no completed formal run');
  const base = ledger.baseCommit;
  const { plan, scope, seal } = verifyFormalPlan(tasksDir, taskId, base, cardDir);
  requireCondition(Object.keys(seal).every((key) => seal[key] === ledger.formal.seal[key]), 'run used another plan approval');
  const diff = latestPass(path.join(tasksDir, 'reviews', taskId), 'R2-DIFF', taskId, base);
  requireCondition(diff.r2_plan_review_id === plan.review_id && diff.tuple.scope_hash === seal.scopeHash
    && diff.tuple.plan_hash === seal.planHash && diff.author_id === plan.author_id && diff.gate_class === plan.gate_class
    && diff.tuple.diff_hash && diff.tuple.diff_hash === ledger.diffHash, 'R2-DIFF does not match the approved plan and run');
  return { scope, diffHash: diff.tuple.diff_hash };
}

export function commitFormalTask(tasksDir, rawTaskId, message) {
  const taskId = formalTaskId(rawTaskId);
  requireCondition(message.trim(), 'commit message is required');
  const ledger = JSON.parse(readFileSync(path.join(tasksDir, 'runs', taskId + '.json'), 'utf8'));
  const { scope, diffHash } = verifyFormalReviews(tasksDir, taskId, ledger);
  const cwd = realpathSync(ledger.cwd);
  const base = ledger.baseCommit;
  const operationFiles = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'];
  for (const file of operationFiles) {
    requireCondition(!existsSync(path.resolve(cwd, git(cwd, 'rev-parse', '--git-path', file).trim())),
      'dispatch commit requires a worktree without a Git operation in progress');
  }
  const branch = git(cwd, 'symbolic-ref', 'HEAD').trim();
  requireCondition(git(cwd, 'rev-parse', 'HEAD').trim() === base, 'HEAD drifted from the signed base');
  const staged = captureIndexState(cwd, base);
  requireCondition(!staged.error && staged.diffHash === diffHash, 'staged tree differs from the signed R2-DIFF');
  const paths = git(cwd, 'diff', '--name-status', '--no-renames', '-z', base, staged.tree, '--').split('\0');
  const operations = { A: 'create', M: 'modify', D: 'delete' };
  requireCondition(paths.length > 1, 'no staged changes');
  for (let index = 0; index < paths.length - 1; index += 2) {
    const [kind, name] = paths.slice(index, index + 2);
    requireCondition(operations[kind] && !/^\.tasks(?:\/|$)/.test(name)
      && !scope.forbidden?.some((prefix) => name === prefix || name.startsWith(prefix + '/'))
      && scope.files.some((entry) => entry.path === name && entry.op === operations[kind]),
    'staged path is outside the approved scope: ' + name);
  }
  requireCondition((paths.length - 1) / 2 <= scope.max_files, 'staged tree exceeds the approved file limit');
  const lines = git(cwd, 'diff', '--numstat', '--no-renames', '-z', base, staged.tree, '--').split('\0').filter(Boolean);
  const changes = lines.map((line) => line.match(/^(\d+)\t(\d+)\t/));
  requireCondition(changes.every(Boolean) && changes.reduce((sum, match) => sum + Number(match[1]) + Number(match[2]), 0)
    <= scope.max_changed_lines, 'staged tree exceeds the approved changed-line limit or contains binary changes');
  // Commit the immutable tree just checked. A concurrent index edit cannot become part of this commit.
  let sign = false;
  try {
    sign = git(cwd, 'config', '--type=bool', '--get', 'commit.gpgsign').trim() === 'true';
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  const commit = git(cwd, 'commit-tree', staged.tree, '-p', base, ...(sign ? ['-S'] : []), '-m', message).trim();
  git(cwd, 'update-ref', '-m', 'dispatch commit ' + taskId, branch, commit, base);
  return commit;
}
