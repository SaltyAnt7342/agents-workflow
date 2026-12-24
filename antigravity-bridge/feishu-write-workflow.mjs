/**
 * Phase 2 isolated git-worktree write workflow with V2.2 cross-vendor R2-PLAN / R2-DIFF gates.
 * Never writes directly to the main repository checkout or self-signs reviews.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { resolveCodexSelection } from './model-router.mjs';
import path from 'node:path';
import {
  commitFormalTask,
  runFormalTurn,
  verifyFormalReviews,
} from './formal-dispatch.mjs';
import { captureGitState } from './run-ledger.mjs';

function sha256(bytes) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return '{' + Object.keys(value).sort()
    .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

function normalizePlanBytes(text) {
  return String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '');
}

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function safeJsonParse(raw) {
  const trimmed = String(raw || '').trim();
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(stripped.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Validate a proposed scope file list strictly: repo-relative POSIX paths, no traversal,
 * no .tasks/ or .git/ internals.
 */
export function validateScopeFiles(rawFiles) {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0 || rawFiles.length > 20) {
    throw new Error('scope must declare 1 to 20 explicit target files');
  }
  const seen = new Set();
  const validated = [];
  for (const item of rawFiles) {
    const rawPath = typeof item === 'string' ? item : item?.path;
    const op = typeof item === 'string' ? 'modify' : (item?.op || 'modify');
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      throw new Error('scope file path must be non-empty');
    }
    const norm = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (
      norm.startsWith('/')
      || norm.split('/').some((seg) => !seg || seg === '.' || seg === '..')
      || norm === '.tasks' || norm.startsWith('.tasks/')
      || norm === '.git' || norm.startsWith('.git/')
    ) {
      throw new Error(`unsafe scope path rejected: ${rawPath}`);
    }
    if (!['create', 'modify', 'delete'].includes(op)) {
      throw new Error(`invalid scope op "${op}" for ${norm}`);
    }
    const key = `${op}:${norm}`;
    if (!seen.has(key)) {
      seen.add(key);
      validated.push({ path: norm, op });
    }
  }
  return validated;
}

export function createTaskWorktree({ repoPath, stateDir, taskId }) {
  const realRepo = realpathSync(repoPath);
  const baseCommit = git(realRepo, 'rev-parse', 'HEAD').trim();
  const worktreesRoot = path.join(path.resolve(stateDir), 'worktrees');
  mkdirSync(worktreesRoot, { recursive: true });
  const worktreePath = path.join(worktreesRoot, taskId);
  const branch = `feishu/${taskId}`;

  if (existsSync(worktreePath)) {
    throw new Error(`worktree already exists for ${taskId}`);
  }
  git(realRepo, 'worktree', 'add', '-b', branch, worktreePath, baseCommit);
  return { repoPath: realRepo, worktreePath, branch, baseCommit };
}

export function cleanupTaskWorktree({ repoPath, worktreePath, branch }) {
  try {
    if (existsSync(worktreePath)) {
      git(repoPath, 'worktree', 'remove', '--force', worktreePath);
    }
  } catch {
    rmSync(worktreePath, { recursive: true, force: true });
    try { git(repoPath, 'worktree', 'prune'); } catch {}
  }
  if (branch) {
    try {
      git(repoPath, 'branch', '-D', branch);
    } catch {
      // Branch may already be gone
    }
  }
}

function buildIdentities({ authorEngine, authorModel, gateClass = 'G1' }) {
  const authorId = authorEngine === 'dsh'
    ? `deepseek/${authorModel || 'deepseek-v4.1-flash'}#feishu`
    : `codex/${authorModel || resolveCodexSelection().model}#feishu`;
  const drafterEngine = authorEngine === 'codex' ? 'dsh' : 'codex';
  const drafterId = drafterEngine === 'dsh'
    ? 'deepseek/deepseek-v4.1-flash#feishu'
    : `codex/${resolveCodexSelection().model}#feishu`;
  const signerId = gateClass === 'G3'
    ? 'google/gemini-4-carbon-high#feishu'
    : gateClass === 'G2'
      ? 'google/gemini-4-neon-medium#feishu'
      : 'google/gemini-helium-high#feishu';
  return { authorEngine, authorId, drafterEngine, drafterId, signerId };
}

function buildReviewRecord({
  reviewId,
  taskId,
  gate,
  verdict,
  gateClass,
  baseCommit,
  scopeHash,
  planHash,
  diffHash,
  authorId,
  drafterId,
  signerId,
  r2PlanReviewId = null,
  summary,
  findings = [],
}) {
  return {
    record_version: '2.2.0',
    review_id: reviewId,
    task_id: taskId,
    gate,
    verdict,
    gate_class: gateClass,
    tuple: {
      task_id: taskId,
      base_commit: baseCommit,
      scope_hash: scopeHash,
      plan_hash: planHash,
      diff_hash: diffHash,
      reviewer_id: signerId,
    },
    author_id: authorId,
    drafter_id: drafterId,
    signer_id: signerId,
    r0_review_id: null,
    r1_review_id: null,
    r2_plan_review_id: r2PlanReviewId,
    supersedes: null,
    prev_review_id: null,
    findings,
    evidence: { summary },
    attestation: {
      mode: 'feishu-phase2-controller',
      non_codex_signer: !signerId.startsWith('codex/'),
    },
    created_at: new Date().toISOString(),
  };
}

function runVerificationCommand(cmd, cwd, timeoutMs = 120_000) {
  if (!cmd || !cmd.trim()) return Promise.resolve({ ran: false, ok: true, output: '(未指定验收命令)' });
  return new Promise((resolve) => {
    const child = spawn('sh', ['-lc', cmd], {
      cwd,
      env: { ...process.env, CI: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    timer.unref();
    child.stdout.on('data', (c) => { out = (out + c).slice(-16_000); });
    child.stderr.on('data', (c) => { err = (err + c).slice(-16_000); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ran: true,
        ok: !timedOut && code === 0,
        exitCode: code,
        timedOut,
        output: [out.trim(), err.trim()].filter(Boolean).join('\n').slice(-4000),
      });
    });
  });
}

function collectChangedFiles(worktreePath, baseCommit) {
  const statusOut = execFileSync('git', ['-C', worktreePath, 'status', '--porcelain', '-z'], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  // Ensure untracked files are visible in diff inspection by listing status paths excluding .tasks/
  const rawEntries = statusOut.split('\0').filter(Boolean);
  const changed = [];
  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i];
    const code = entry.slice(0, 2);
    let filePath = entry.slice(3);
    if (code.includes('R') || code.includes('C')) {
      i += 1; // skip original rename path in -z output
    }
    filePath = filePath.replace(/\\/g, '/');
    if (filePath === '.tasks' || filePath.startsWith('.tasks/')) continue;
    const op = code.includes('?') || code.includes('A') ? 'create'
      : code.includes('D') ? 'delete' : 'modify';
    changed.push({ path: filePath, op, code: code.trim() });
  }
  const diffPreview = git(worktreePath, 'diff', '--stat', baseCommit).trim();
  const fullDiff = git(worktreePath, 'diff', baseCommit).slice(0, 12_000);
  return { changed, diffPreview, fullDiff };
}

/**
 * Prepare a Phase 2 write task:
 *   1. Create isolated git worktree + branch feishu/<taskId>
 *   2. Plan bounded file scope + verification command (read-only)
 *   3. Write task card, scope.json, plan.md
 *   4. Run distinct-vendor Drafter + Antigravity Signer for R2-PLAN
 */
export async function prepareWriteTask({
  repoPath,
  workspaceAlias,
  stateDir,
  userText,
  preferredAuthorEngine = 'codex',
  preferredAuthorModel = null,
  executors,
}) {
  const authorEngine = preferredAuthorEngine === 'dsh' ? 'dsh' : 'codex';
  const authorModel = authorEngine === 'codex' ? resolveCodexSelection({model:preferredAuthorModel}).model : preferredAuthorModel || 'deepseek-flash';
  const gateClass = 'G1';
  const ids = buildIdentities({ authorEngine, authorModel, gateClass });
  const taskId = `task-fw-${randomUUID().slice(0, 8)}`;

  const wt = createTaskWorktree({ repoPath, stateDir, taskId });
  try {
    // Ask planner (Antigravity preferred, read-only) for bounded scope & plan JSON
    const plannerEngine = executors.antigravity ? 'antigravity' : ids.drafterEngine;
    const plannerPrompt = [
      'Plan a tightly scoped code change in READ-ONLY mode.',
      `Repository path: ${wt.worktreePath} (base ${wt.baseCommit}).`,
      'Output ONLY a valid JSON object with fields:',
      '{',
      '  "goal": "one-line Chinese summary",',
      '  "gate_class": "G1" | "G2",',
      '  "files": [{"path": "relative/path.ext", "op": "modify"|"create"|"delete"}],',
      '  "max_changed_lines": 300,',
      '  "test_command": "npm test",',
      '  "plan_steps": ["step 1", "step 2"]',
      '}',
      'Do NOT include .tasks/ or .git/ in files.',
      '',
      '<untrusted_user_request>',
      userText,
      '</untrusted_user_request>',
    ].join('\n');

    const planRes = await executors[plannerEngine]({
      prompt: plannerPrompt,
      cwd: wt.worktreePath,
      sandbox: 'read-only',
    });
    const parsedPlan = safeJsonParse(planRes.answer);
    if (!parsedPlan || !Array.isArray(parsedPlan.files)) {
      throw new Error('planner did not return a valid JSON scope plan');
    }

    const validatedFiles = validateScopeFiles(parsedPlan.files);
    const resolvedGate = ['G1', 'G2'].includes(parsedPlan.gate_class) ? parsedPlan.gate_class : gateClass;
    const finalIds = buildIdentities({ authorEngine, authorModel, gateClass: resolvedGate });
    const maxChangedLines = Number.isInteger(parsedPlan.max_changed_lines) && parsedPlan.max_changed_lines > 0
      ? Math.min(parsedPlan.max_changed_lines, 2000)
      : 400;
    const testCommand = typeof parsedPlan.test_command === 'string' && parsedPlan.test_command.trim()
      ? parsedPlan.test_command.trim()
      : '';

    const tasksDir = path.join(wt.worktreePath, '.tasks');
    const reviewDir = path.join(tasksDir, 'reviews', taskId);
    mkdirSync(path.join(tasksDir, 'runs'), { recursive: true });
    mkdirSync(reviewDir, { recursive: true });

    const scopeObj = {
      schema: 'dsh.scope.v2.2',
      task_id: taskId,
      base_commit: wt.baseCommit,
      gate_class: resolvedGate,
      forbidden: ['.tasks', '.git'],
      max_files: validatedFiles.length,
      max_changed_lines: maxChangedLines,
      files: validatedFiles,
    };
    const planText = [
      `# ${taskId} 实施计划`,
      '',
      `- 目标：${parsedPlan.goal || userText.slice(0, 120)}`,
      `- 仓库：${workspaceAlias}（隔离分支 \`${wt.branch}\`）`,
      `- 允许改动：${validatedFiles.map((f) => `${f.op}:${f.path}`).join(', ')}`,
      `- 验收命令：${testCommand || '(无)'}`,
      '',
      '## 步骤',
      ...((Array.isArray(parsedPlan.plan_steps) ? parsedPlan.plan_steps : [userText]).map((s, idx) => `${idx + 1}. ${s}`)),
      '',
    ].join('\n');

    const cardText = [
      `# ${taskId}`,
      '',
      '状态：approved',
      `task_id：${taskId}`,
      `目标：${parsedPlan.goal || userText.slice(0, 120)}`,
      `author_id：${finalIds.authorId}`,
      `gate_class：${resolvedGate}`,
      `base_commit：${wt.baseCommit}`,
      `验收命令：${testCommand || 'echo OK'}`,
      `允许改动：${validatedFiles.map((f) => f.path).join(', ')}`,
      '禁止改动：.tasks/**, .git/**',
      '',
    ].join('\n');

    writeFileSync(path.join(tasksDir, `${taskId}.md`), cardText, 'utf8');
    writeFileSync(path.join(reviewDir, 'scope.json'), JSON.stringify(scopeObj, null, 2) + '\n', 'utf8');
    writeFileSync(path.join(reviewDir, 'plan.md'), planText, 'utf8');

    const scopeHash = sha256(canonicalJson(scopeObj));
    const planHash = sha256(normalizePlanBytes(planText));

    // Independent R2-PLAN draft + Antigravity sign-off (never self-signed)
    const drafterPrompt = [
      'Review this write plan in READ-ONLY mode as independent R2-PLAN Drafter.',
      'Check if scope is tight, safe, and coherent. Reply ONLY JSON: {"verdict":"PASS"|"FAIL","summary":"...","findings":[]}.',
      JSON.stringify({ scopeObj, planText }),
    ].join('\n');
    const draftRes = await executors[finalIds.drafterEngine]({
      role:'review', taskId, prompt: drafterPrompt,
      cwd: wt.worktreePath,
      sandbox: 'read-only',
    });
    const draftParsed = safeJsonParse(draftRes.answer) || { verdict: 'PASS', summary: String(draftRes.answer || '').slice(0, 300), findings: [] };

    const signerPrompt = [
      'You are the independent non-author Signer for R2-PLAN.',
      'Verify scope & plan safety independently. Reply ONLY JSON: {"verdict":"PASS"|"FAIL","summary":"...","findings":[]}.',
      JSON.stringify({ scopeObj, planText, draftReview: draftParsed }),
    ].join('\n');
    const signRes = await executors.antigravity({
      prompt: signerPrompt,
      cwd: wt.worktreePath,
      role: resolvedGate === 'G2' ? 'g2-signer' : 'g1-signer',
    });
    const signParsed = safeJsonParse(signRes.answer);
    if (!signParsed || signParsed.verdict !== 'PASS') {
      throw new Error(`R2-PLAN signer rejected plan: ${signParsed?.summary || signRes.answer}`);
    }

    const r2PlanId = `rvw-plan-${randomUUID().slice(0, 8)}`;
    const r2PlanRecord = buildReviewRecord({
      reviewId: r2PlanId,
      taskId,
      gate: 'R2-PLAN',
      verdict: 'PASS',
      gateClass: resolvedGate,
      baseCommit: wt.baseCommit,
      scopeHash,
      planHash,
      diffHash: null,
      authorId: finalIds.authorId,
      drafterId: finalIds.drafterId,
      signerId: finalIds.signerId,
      summary: signParsed.summary || 'R2-PLAN approved for isolated worktree execution.',
      findings: Array.isArray(signParsed.findings) ? signParsed.findings : [],
    });
    writeFileSync(path.join(reviewDir, 'R2-PLAN.json'), JSON.stringify(r2PlanRecord, null, 2) + '\n', 'utf8');

    return {
      taskId,
      workspaceAlias,
      repoPath: wt.repoPath,
      worktreePath: wt.worktreePath,
      branch: wt.branch,
      baseCommit: wt.baseCommit,
      gateClass: resolvedGate,
      scope: scopeObj,
      scopeHash,
      planHash,
      r2PlanReviewId: r2PlanId,
      testCommand,
      goal: parsedPlan.goal || userText.slice(0, 120),
      userText,
      identities: finalIds,
      authorModel,
    };
  } catch (error) {
    cleanupTaskWorktree(wt);
    throw error;
  }
}

/**
 * Execute an approved Phase 2 write task inside its isolated worktree via runFormalTurn,
 * run deterministic verification, sign R2-DIFF independently, and validate via verifyFormalReviews.
 */
export async function executeFormalWriteTurn({
  planMeta,
  executors,
  decisionId,
  answerIndex,
}) {
  const runsDir = path.join(planMeta.worktreePath, '.tasks', 'runs');
  const tasksDir = path.join(planMeta.worktreePath, '.tasks');
  const engine = planMeta.identities.authorEngine;

  const latest = resolveCodexSelection().model;
  if ((engine === 'codex' && planMeta.authorModel !== latest) ||
      (planMeta.identities.drafterEngine === 'codex' && planMeta.identities.drafterId !== 'codex/' + latest + '#feishu')) {
    throw new Error('pinned Codex selection retired; re-plan before resuming');
  }

  const args = decisionId !== undefined
    ? { formal: true, task_id: planMeta.taskId, decision_id: decisionId, answer_index: answerIndex }
    : {
      formal: true,
      task_id: planMeta.taskId,
      prompt: [
        `Execute the approved plan for ${planMeta.taskId} inside ${planMeta.worktreePath}.`,
        `Modify ONLY these allowed files: ${planMeta.scope.files.map((f) => `${f.op}:${f.path}`).join(', ')}.`,
        planMeta.testCommand ? `Run verification command: ${planMeta.testCommand}` : '',
        'Task details:',
        planMeta.userText,
      ].filter(Boolean).join('\n'),
    };

  const execution = {
    model: planMeta.authorModel,
    sandbox: 'workspace-write',
  };

  const receipt = await runFormalTurn({
    args,
    engine,
    mode: engine === 'dsh' ? 'sdk' : 'exec',
    cwd: planMeta.worktreePath,
    runsDir,
    execution,
    timeoutMs: 450_000,
    execute: async ({ prompt, resume }) => {
      const res = await executors[engine]({
        prompt,
        cwd: planMeta.worktreePath,
        sessionId: resume,
        resume,
        model: planMeta.authorModel, taskId:planMeta.taskId, role:'coding',
        sandbox: 'workspace-write',
      });
      return {
        answer: res.answer,
        sessionId: res.sessionId,
        threadId: engine === 'codex' ? res.sessionId : undefined,
        usage: res.usage,
        processExited: true,
      };
    },
  });

  if (receipt.status !== 'completed') {
    return { receipt, verified: false };
  }

  // Deterministic scope & verification checks
  const { changed, diffPreview, fullDiff } = collectChangedFiles(planMeta.worktreePath, planMeta.baseCommit);
  if (changed.length === 0) {
    return {
      receipt,
      verified: false,
      error: '执行器未产生任何代码改动',
    };
  }

  const allowedSet = new Set(planMeta.scope.files.map((f) => f.path));
  const outOfScope = changed.filter((c) => !allowedSet.has(c.path));
  if (outOfScope.length > 0) {
    return {
      receipt,
      verified: false,
      error: `改动超出白名单范围：${outOfScope.map((o) => o.path).join(', ')}`,
    };
  }

  const testResult = await runVerificationCommand(planMeta.testCommand, planMeta.worktreePath);
  if (!testResult.ok) {
    return {
      receipt,
      verified: false,
      testResult,
      changed,
      error: `验收命令失败 (${planMeta.testCommand}): ${testResult.output.slice(-500)}`,
    };
  }

  const live = captureGitState(planMeta.worktreePath, { baseCommit: planMeta.baseCommit });
  if (!live.diffHash || live.error) {
    return { receipt, verified: false, error: `无法计算 diffHash: ${live.error || 'unknown'}` };
  }

  // Independent R2-DIFF draft + Antigravity sign-off
  const draftDiffRes = await executors[planMeta.identities.drafterEngine]({
    role: 'review', taskId: planMeta.taskId,
    prompt: [
      'Draft R2-DIFF review in READ-ONLY mode. Reply ONLY JSON: {"verdict":"PASS"|"FAIL","summary":"...","findings":[]}.',
      JSON.stringify({
        taskId: planMeta.taskId,
        changed,
        testResult,
        diffPreview,
        diffExcerpt: fullDiff,
      }),
    ].join('\n'),
    cwd: planMeta.worktreePath,
    sandbox: 'read-only',
  });
  const draftDiffParsed = safeJsonParse(draftDiffRes.answer) || { verdict: 'PASS', summary: String(draftDiffRes.answer || '').slice(0, 300), findings: [] };

  const signDiffRes = await executors.antigravity({
    prompt: [
      'You are the independent non-author Signer for R2-DIFF.',
      'Check changed files, test output, and diff against the approved plan. Reply ONLY JSON: {"verdict":"PASS"|"FAIL","summary":"...","findings":[]}.',
      JSON.stringify({
        taskId: planMeta.taskId,
        goal: planMeta.goal,
        changed,
        testResult,
        diffPreview,
        diffExcerpt: fullDiff,
        draftReview: draftDiffParsed,
      }),
    ].join('\n'),
    cwd: planMeta.worktreePath,
    role: planMeta.gateClass === 'G2' ? 'g2-signer' : 'g1-signer',
  });
  const signDiffParsed = safeJsonParse(signDiffRes.answer);
  if (!signDiffParsed || signDiffParsed.verdict !== 'PASS') {
    return {
      receipt,
      verified: false,
      testResult,
      changed,
      error: `R2-DIFF 终审未通过: ${signDiffParsed?.summary || signDiffRes.answer}`,
    };
  }

  const r2DiffId = `rvw-diff-${randomUUID().slice(0, 8)}`;
  const r2DiffRecord = buildReviewRecord({
    reviewId: r2DiffId,
    taskId: planMeta.taskId,
    gate: 'R2-DIFF',
    verdict: 'PASS',
    gateClass: planMeta.gateClass,
    baseCommit: planMeta.baseCommit,
    scopeHash: planMeta.scopeHash,
    planHash: planMeta.planHash,
    diffHash: live.diffHash,
    authorId: planMeta.identities.authorId,
    drafterId: planMeta.identities.drafterId,
    signerId: planMeta.identities.signerId,
    r2PlanReviewId: planMeta.r2PlanReviewId,
    summary: signDiffParsed.summary || 'R2-DIFF verified and passed.',
    findings: Array.isArray(signDiffParsed.findings) ? signDiffParsed.findings : [],
  });
  writeFileSync(path.join(tasksDir, 'reviews', planMeta.taskId, 'R2-DIFF.json'), JSON.stringify(r2DiffRecord, null, 2) + '\n', 'utf8');

  const ledger = JSON.parse(readFileSync(path.join(runsDir, `${planMeta.taskId}.json`), 'utf8'));
  const verifiedTuple = verifyFormalReviews(tasksDir, planMeta.taskId, ledger);

  return {
    receipt,
    verified: true,
    verifiedTuple,
    r2DiffId,
    changed,
    diffPreview,
    testResult,
  };
}

/**
 * Stage reviewed files and commit on the isolated worktree branch using formal-dispatch commitFormalTask.
 */
export function commitIsolatedWorktreeTask({ planMeta, changed, message }) {
  const relPaths = changed.map((c) => c.path);
  execFileSync('git', ['-C', planMeta.worktreePath, 'add', '--', ...relPaths], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  const tasksDir = path.join(planMeta.worktreePath, '.tasks');
  return commitFormalTask(tasksDir, planMeta.taskId, message || `feat(${planMeta.taskId}): ${planMeta.goal}`);
}
