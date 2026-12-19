/**
 * Proactive scheduling (cron + later re-checks), rate-limit cooldowns (limitedUntil),
 * and usage accounting for feishu-gateway. Zero external npm dependencies.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runLockedOp } from './feishu-gateway-state.mjs';

const MIN_DELAY_MS = 10_000;
const MAX_DELAY_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function localSlotKey(date = new Date()) {
  return `${localDateKey(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function matchCronField(field, value, min, max, isDow = false) {
  const parts = String(field || '').trim().split(',');
  for (const part of parts) {
    if (!part) continue;
    const [rangePart, stepStr] = part.split('/');
    const step = stepStr === undefined ? 1 : Number.parseInt(stepStr, 10);
    if (!Number.isInteger(step) || step <= 0) return false;

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }

    const dash = rangePart.indexOf('-');
    if (dash !== -1) {
      let start = Number.parseInt(rangePart.slice(0, dash), 10);
      let end = Number.parseInt(rangePart.slice(dash + 1), 10);
      if (isDow && start === 7) start = 0;
      if (isDow && end === 7) end = 0;
      if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
      if (value >= start && value <= end && (value - start) % step === 0) return true;
      continue;
    }

    let exact = Number.parseInt(rangePart, 10);
    if (isDow && exact === 7) exact = 0;
    if (Number.isInteger(exact) && value === exact) return true;
  }
  return false;
}

/**
 * Evaluate standard 5-field cron expression (minute hour dom month dow) in local time.
 */
export function matchesCron(expr, date = new Date()) {
  const fields = String(expr || '').trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = fields;
  const minute = date.getMinutes();
  const hour = date.getHours();
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay();

  return matchCronField(minF, minute, 0, 59)
    && matchCronField(hourF, hour, 0, 23)
    && matchCronField(domF, dom, 1, 31)
    && matchCronField(monF, month, 1, 12)
    && matchCronField(dowF, dow, 0, 6, true);
}

/**
 * Parse delay specs like "30m", "2h", "90s", or "600" into bounded milliseconds.
 */
export function parseDelaySpec(raw) {
  const m = /^(\d+)\s*(s|sec|m|min|h|hr|d)?$/i.exec(String(raw || '').trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  const unit = (m[2] || 's').toLowerCase();
  const mult = unit.startsWith('d') ? 86_400_000
    : unit.startsWith('h') ? 3_600_000
      : unit.startsWith('m') ? 60_000
        : 1_000;
  const ms = n * mult;
  if (!Number.isFinite(ms) || ms < MIN_DELAY_MS || ms > MAX_DELAY_MS) return null;
  return ms;
}

/**
 * Extract an optional trailing ~~~dispatch-later JSON block from worker output.
 */
export function parseLaterBlock(answer) {
  const text = String(answer || '').trimEnd();
  if (!text) return { cleanAnswer: text, later: null };
  const lines = text.split(/\r?\n/);
  const backticks = String.fromCharCode(96).repeat(3);
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim();
    if (trimmed === `${backticks}dispatch-later` || trimmed === '~~~dispatch-later') {
      start = i;
      break;
    }
  }
  if (start === -1) return { cleanAnswer: text, later: null };
  const fence = lines[start].trim().slice(0, 3);
  const end = lines.findIndex((line, idx) => idx > start && line.trim() === fence);
  if (end === -1 || end !== lines.length - 1) return { cleanAnswer: text, later: null };
  const body = lines.slice(start + 1, end).join('\n').trim();
  try {
    const parsed = JSON.parse(body);
    const delayMs = Number.isFinite(parsed.delaySeconds)
      ? Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, parsed.delaySeconds * 1000))
      : parseDelaySpec(parsed.delay);
    if (!delayMs || typeof parsed.prompt !== 'string' || !parsed.prompt.trim()) {
      return { cleanAnswer: text, later: null };
    }
    return {
      cleanAnswer: lines.slice(0, start).join('\n').trimEnd(),
      later: {
        delayMs,
        prompt: parsed.prompt.trim(),
        reason: typeof parsed.reason === 'string' ? parsed.reason.trim() : 'scheduled follow-up',
      },
    };
  } catch {
    return { cleanAnswer: text, later: null };
  }
}

/**
 * Detect provider rate-limit / quota exhaustion errors and derive limitedUntil ISO timestamp.
 */
export function detectRateLimit(errorMessage, nowMs = Date.now()) {
  const msg = String(errorMessage || '');
  if (!/(?:usage_limit_reached|rate[_\s-]?limit|quota.*(?:exceeded|exhausted|limit)|too many requests|429)/i.test(msg)) {
    return null;
  }

  let untilMs = nowMs + DEFAULT_COOLDOWN_MS;
  const isoMatch = msg.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1]);
    if (Number.isFinite(parsed) && parsed > nowMs && parsed <= nowMs + MAX_DELAY_MS) {
      untilMs = parsed;
    }
  } else {
    const retryMatch = msg.match(/retry[-_\s]?after[:\s]+(\d+)\s*(s|sec|m|min|h)?/i);
    if (retryMatch) {
      const parsedDelay = parseDelaySpec(`${retryMatch[1]}${retryMatch[2] || 's'}`);
      if (parsedDelay) untilMs = nowMs + parsedDelay;
    }
  }

  return {
    limitedUntil: new Date(untilMs).toISOString(),
    limitedUntilMs: untilMs,
    reason: msg.slice(0, 240),
  };
}

/**
 * Normalize token and cost fields across DSH, Codex, and Antigravity responses.
 */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') {
    return { inputTokens: 0, cachedTokens: 0, outputTokens: 0, totalTokens: 0, costCny: 0, costUsd: 0 };
  }
  const inputTokens = Number(usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? 0) || 0;
  const cachedTokens = Number(usage.cached_input_tokens ?? usage.cachedTokens ?? usage.cache_read_input_tokens ?? 0) || 0;
  const outputTokens = Number(usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens ?? 0) || 0;
  const totalTokens = Number(usage.total_tokens ?? usage.totalTokens ?? (inputTokens + outputTokens)) || 0;
  const costCny = Number(usage.cost_cny ?? usage.costCny ?? 0) || 0;
  const costUsd = Number(usage.cost_usd ?? usage.costUsd ?? 0) || 0;
  return { inputTokens, cachedTokens, outputTokens, totalTokens, costCny, costUsd };
}

export class FeishuOpsTracker {
  constructor(stateDir) {
    this.stateDir = path.resolve(stateDir);
    this.usagePath = path.join(this.stateDir, 'usage.json');
    this.cooldownPath = path.join(this.stateDir, 'cooldowns.json');
    this.schedulerPath = path.join(this.stateDir, 'scheduler.json');
  }

  cooldownKey(engine, model) {
    return `${engine}:${model || 'default'}`;
  }

  recordUsage(usage, now = new Date()) {
    const norm = normalizeUsage(usage);
    const day = localDateKey(now);
    const res = runLockedOp(this.usagePath, 'record_usage', { day, ...norm });
    const days = res.days || {};
    let weekTokens = 0;
    let weekRuns = 0;
    for (let offset = 0; offset < 7; offset += 1) {
      const d = new Date(now.getTime() - offset * 86_400_000);
      const entry = days[localDateKey(d)];
      if (entry) {
        weekTokens += Number(entry.totalTokens || 0);
        weekRuns += Number(entry.runs || 0);
      }
    }
    return {
      round: norm,
      today: res.day,
      week: { runs: weekRuns, totalTokens: weekTokens },
    };
  }

  formatUsageLabel(stats) {
    if (!stats) return '';
    const roundTok = stats.round?.totalTokens || 0;
    const todayTok = stats.today?.totalTokens || 0;
    const todayRuns = stats.today?.runs || 0;
    const parts = [];
    if (roundTok > 0) parts.push(`本轮 ${roundTok.toLocaleString('en-US')} tokens`);
    parts.push(`今日 ${todayRuns} 轮${todayTok > 0 ? ` / ${todayTok.toLocaleString('en-US')} tokens` : ''}`);
    if (stats.round?.costCny > 0) parts.push(`¥${stats.round.costCny.toFixed(4)}`);
    else if (stats.round?.costUsd > 0) parts.push(`$${stats.round.costUsd.toFixed(4)}`);
    return parts.join(' ｜ ');
  }

  setCooldown(engine, model, { limitedUntil, limitedUntilMs, reason }) {
    const key = this.cooldownKey(engine, model);
    return runLockedOp(this.cooldownPath, 'set_cooldown', {
      key,
      entry: { engine, model: model || 'default', limitedUntil, limitedUntilMs, reason },
    });
  }

  clearCooldown(engine, model) {
    const key = this.cooldownKey(engine, model);
    return runLockedOp(this.cooldownPath, 'clear_cooldown', { key });
  }

  getCooldown(engine, model, nowMs = Date.now()) {
    if (!existsSync(this.cooldownPath)) return null;
    try {
      const data = JSON.parse(readFileSync(this.cooldownPath, 'utf8'));
      const entry = data?.entries?.[this.cooldownKey(engine, model)];
      if (!entry) return null;
      if (nowMs >= Number(entry.limitedUntilMs || 0)) {
        this.clearCooldown(engine, model);
        return null;
      }
      return entry;
    } catch {
      return null;
    }
  }

  scheduleLater({ dueAtMs, chatId, ownerOpenId, directive, workspaceAlias, sessionId, engine, reason }) {
    const job = {
      id: `later-${randomUUID().slice(0, 10)}`,
      status: 'pending',
      dueAtMs,
      dueAtIso: new Date(dueAtMs).toISOString(),
      createdAt: new Date().toISOString(),
      chatId,
      ownerOpenId,
      directive,
      workspaceAlias,
      sessionId: sessionId || null,
      engine: engine || null,
      reason: reason || 'scheduled follow-up',
    };
    runLockedOp(this.schedulerPath, 'schedule_enqueue_later', { job });
    return job;
  }

  claimDueJobs(cronJobs = [], now = new Date()) {
    const matchingCron = cronJobs.filter((job) => matchesCron(job.cron, now));
    return runLockedOp(this.schedulerPath, 'schedule_claim_due', {
      nowMs: now.getTime(),
      nowIso: now.toISOString(),
      slotKey: localSlotKey(now),
      cronJobs: matchingCron,
    });
  }
}
