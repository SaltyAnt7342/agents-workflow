// One event per bridge call, including CLI/Feishu. Never record prompts or answers.
// Also enforces background-only daily/weekly call & token budgets (manual Codex CLI/App is unaffected).
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CODEX_BUDGET_CONFIG_PATH = path.join(homedir(), '.agents-workflow', 'codex-budget.json');

export const DEFAULT_CODEX_BUDGET = Object.freeze({
  enabled: true,
  dailyMaxCalls: 25,
  weeklyMaxCalls: 100,
  dailyMaxEffectiveTokens: 1_500_000,
  weeklyMaxEffectiveTokens: 6_000_000,
  dailyMaxTotalTokens: null,
  weeklyMaxTotalTokens: null,
});

export function usageDir() {
  return path.join(process.env.DISPATCH_RUNS_DIR || path.resolve(here, '../.tasks/runs'), 'codex-usage');
}

export function computeEffectiveTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const input = Number(usage.input_tokens) || 0;
  const cached = Number(usage.cached_input_tokens) || 0;
  const output = Number(usage.output_tokens) || 0;
  return Math.max(0, input - cached) + Math.max(0, output);
}

export function computeTotalTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const input = Number(usage.input_tokens) || 0;
  const output = Number(usage.output_tokens) || 0;
  return Math.max(0, input) + Math.max(0, output);
}

function parsePositiveCap(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}

export function loadCodexBudgetPolicy({
  configPath = process.env.CODEX_BUDGET_CONFIG || DEFAULT_CODEX_BUDGET_CONFIG_PATH,
  env = process.env,
} = {}) {
  let fileCfg = {};
  if (configPath && existsSync(configPath)) {
    try {
      fileCfg = JSON.parse(readFileSync(configPath, 'utf8')) || {};
    } catch {
      fileCfg = {};
    }
  }
  const enabledFromFile = typeof fileCfg.enabled === 'boolean' ? fileCfg.enabled : DEFAULT_CODEX_BUDGET.enabled;
  const disabledByEnv = env.CODEX_BG_BUDGET_DISABLED === '1' || env.CODEX_BG_BUDGET_DISABLED === 'true';
  const enabledByEnv = env.CODEX_BG_BUDGET_DISABLED === '0' || env.CODEX_BG_BUDGET_DISABLED === 'false';
  const enabled = disabledByEnv ? false : (enabledByEnv ? true : enabledFromFile);

  return {
    enabled,
    dailyMaxCalls: parsePositiveCap(
      env.CODEX_BG_DAILY_MAX_CALLS ?? fileCfg.dailyMaxCalls,
      DEFAULT_CODEX_BUDGET.dailyMaxCalls,
    ),
    weeklyMaxCalls: parsePositiveCap(
      env.CODEX_BG_WEEKLY_MAX_CALLS ?? fileCfg.weeklyMaxCalls,
      DEFAULT_CODEX_BUDGET.weeklyMaxCalls,
    ),
    dailyMaxEffectiveTokens: parsePositiveCap(
      env.CODEX_BG_DAILY_MAX_EFFECTIVE_TOKENS ?? fileCfg.dailyMaxEffectiveTokens,
      DEFAULT_CODEX_BUDGET.dailyMaxEffectiveTokens,
    ),
    weeklyMaxEffectiveTokens: parsePositiveCap(
      env.CODEX_BG_WEEKLY_MAX_EFFECTIVE_TOKENS ?? fileCfg.weeklyMaxEffectiveTokens,
      DEFAULT_CODEX_BUDGET.weeklyMaxEffectiveTokens,
    ),
    dailyMaxTotalTokens: parsePositiveCap(
      env.CODEX_BG_DAILY_MAX_TOTAL_TOKENS ?? fileCfg.dailyMaxTotalTokens,
      DEFAULT_CODEX_BUDGET.dailyMaxTotalTokens,
    ),
    weeklyMaxTotalTokens: parsePositiveCap(
      env.CODEX_BG_WEEKLY_MAX_TOTAL_TOKENS ?? fileCfg.weeklyMaxTotalTokens,
      DEFAULT_CODEX_BUDGET.weeklyMaxTotalTokens,
    ),
  };
}

export function recordCodexUsage(event, dir = usageDir()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { prompt: _p, answer: _a, stderrTail: _s, ...safeEvent } = event || {};
  const row = { ...safeEvent, finishedAt: safeEvent.finishedAt || new Date().toISOString() };
  writeFileSync(path.join(dir, randomUUID() + '.json'), JSON.stringify(row) + '\n', { mode: 0o600, flag: 'wx' });
  return row;
}

export function usageReport(dir = usageDir(), days = 7, now = Date.now()) {
  if (!existsSync(dir)) return [];
  const rows = readdirSync(dir).filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(readFileSync(path.join(dir, f), 'utf8')))
    .sort((a, b) => String(a.finishedAt || '').localeCompare(String(b.finishedAt || '')));
  const sessions = new Map();
  return rows.map(row => {
    const key = row.threadId || row.taskId;
    const prev = key && sessions.get(key);
    const round = (prev?.round || 0) + 1;
    if (key) sessions.set(key, { round, usage: row.usage || prev?.usage });
    // Some CLI versions report cumulative thread totals. Keep raw values per turn.
    return { ...row, round };
  }).filter(row => Date.parse(row.finishedAt) >= now - days * 86400000);
}

export function evaluateCodexBackgroundBudget({
  dir = usageDir(),
  now = Date.now(),
  policy = loadCodexBudgetPolicy(),
} = {}) {
  const weeklyRows = usageReport(dir, 7, now).filter(r => r.status !== 'budget_rejected');
  const dayCutoff = now - 86400000;
  const dailyRows = weeklyRows.filter(r => Date.parse(r.finishedAt) >= dayCutoff);

  const summarize = (rows) => ({
    calls: rows.length,
    effectiveTokens: rows.reduce((sum, r) => sum + computeEffectiveTokens(r.usage), 0),
    totalTokens: rows.reduce((sum, r) => sum + computeTotalTokens(r.usage), 0),
  });

  const daily = summarize(dailyRows);
  const weekly = summarize(weeklyRows);

  if (!policy?.enabled) {
    return { allowed: true, reason: null, policy, daily, weekly };
  }

  const violations = [];
  if (policy.dailyMaxCalls && daily.calls >= policy.dailyMaxCalls) {
    violations.push(`24h calls ${daily.calls}/${policy.dailyMaxCalls}`);
  }
  if (policy.weeklyMaxCalls && weekly.calls >= policy.weeklyMaxCalls) {
    violations.push(`7d calls ${weekly.calls}/${policy.weeklyMaxCalls}`);
  }
  if (policy.dailyMaxEffectiveTokens && daily.effectiveTokens >= policy.dailyMaxEffectiveTokens) {
    violations.push(`24h effective tokens ${daily.effectiveTokens}/${policy.dailyMaxEffectiveTokens}`);
  }
  if (policy.weeklyMaxEffectiveTokens && weekly.effectiveTokens >= policy.weeklyMaxEffectiveTokens) {
    violations.push(`7d effective tokens ${weekly.effectiveTokens}/${policy.weeklyMaxEffectiveTokens}`);
  }
  if (policy.dailyMaxTotalTokens && daily.totalTokens >= policy.dailyMaxTotalTokens) {
    violations.push(`24h total tokens ${daily.totalTokens}/${policy.dailyMaxTotalTokens}`);
  }
  if (policy.weeklyMaxTotalTokens && weekly.totalTokens >= policy.weeklyMaxTotalTokens) {
    violations.push(`7d total tokens ${weekly.totalTokens}/${policy.weeklyMaxTotalTokens}`);
  }

  return {
    allowed: violations.length === 0,
    reason: violations.length > 0 ? violations.join(', ') : null,
    policy,
    daily,
    weekly,
  };
}

export function assertCodexBackgroundBudget(options = {}) {
  const verdict = evaluateCodexBackgroundBudget(options);
  if (verdict.allowed) return verdict;
  const err = new Error(
    `codex background budget exceeded (${verdict.reason}); automatic background retries are disabled — adjust ~/.agents-workflow/codex-budget.json or run Codex manually [CODEX_BUDGET_EXCEEDED]`,
  );
  err.code = 'CODEX_BUDGET_EXCEEDED';
  err.retryable = false;
  err.budget = verdict;
  throw err;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const days = Number(process.argv[2] || 7);
  if (!Number.isFinite(days) || days <= 0) throw new Error('expected a positive number of days');
  const rows = usageReport(undefined, days);
  console.table(rows.map(r => ({
    project: path.basename(r.cwd || ''), role: r.role, round: r.round, source: r.source, model: r.model,
    effort: r.reasoningEffort, status: r.status, input: r.usage?.input_tokens, cache: r.usage?.cached_input_tokens,
    output: r.usage?.output_tokens, effective: computeEffectiveTokens(r.usage),
    reasoning: r.usage?.reasoning_output_tokens, reason: r.escalationReason,
  })));
  const budget = evaluateCodexBackgroundBudget();
  console.log(`${rows.length}次调用。Token为CLI原始读数，续跑可能累计，不折算订阅额度。`);
  console.log(`后台预算状态(enabled=${budget.policy.enabled}): 24h=${budget.daily.calls}/${budget.policy.dailyMaxCalls ?? '∞'}次 (${budget.daily.effectiveTokens}/${budget.policy.dailyMaxEffectiveTokens ?? '∞'}有效Token) | 7d=${budget.weekly.calls}/${budget.policy.weeklyMaxCalls ?? '∞'}次 (${budget.weekly.effectiveTokens}/${budget.policy.weeklyMaxEffectiveTokens ?? '∞'}有效Token)`);
}
