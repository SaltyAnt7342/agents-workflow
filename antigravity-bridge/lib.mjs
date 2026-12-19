// Shared helpers for driving the Antigravity IDE agent from another process.
//
// Antigravity keeps an out-of-process language server running. It exposes
//   - an `agentapi` CLI  (new-conversation / send-message / get-conversation-metadata)
//   - a local HTTP RPC  (exa.language_server_pb.LanguageServerService/*)
// The CLI needs ANTIGRAVITY_LS_ADDRESS + ANTIGRAVITY_CSRF_TOKEN. Both are
// recoverable from the running process, which is what discoverLanguageServer
// does when the environment does not already provide them.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  BASELINE_ANTIGRAVITY_ALIASES,
  loadCachedAntigravityCatalog,
  parseAntigravityCatalog,
  resolveAntigravitySelection,
  saveCachedAntigravityCatalog,
} from './model-router.mjs';

const SERVICE = 'exa.language_server_pb.LanguageServerService';
const AGENTAPI = process.env.AGENTAPI_BIN
  || path.join(homedir(), '.gemini', 'antigravity', 'bin', 'agentapi');
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const CATALOG_TTL_MS = 5 * 60 * 1000;

export const DEFAULT_ANTIGRAVITY_MODEL = 'gemini-helium-high';
export const MODEL_ALIASES = BASELINE_ANTIGRAVITY_ALIASES;

let cachedCatalogState = null;

export function resolveAntigravityModel(input, options = {}) {
  const catalog = options.catalog ?? cachedCatalogState?.catalog ?? loadCachedAntigravityCatalog();
  const selection = resolveAntigravitySelection({
    model: input,
    role: options.role,
    exact: options.exact,
    catalog,
  });
  return selection.model;
}

export async function fetchAntigravityModelConfig({ address, csrf, timeoutMs = 2500, force = false } = {}) {
  if (!force && cachedCatalogState && Date.now() - cachedCatalogState.fetchedAt < CATALOG_TTL_MS) {
    return cachedCatalogState.raw;
  }
  const conn = address && csrf ? { address, csrf } : await discoverLanguageServer();
  const raw = await rpc(conn.address, conn.csrf, 'GetCascadeModelConfigData', {}, timeoutMs);
  const catalog = parseAntigravityCatalog(raw);
  cachedCatalogState = { fetchedAt: Date.now(), raw, catalog };
  if (process.env.NODE_ENV !== 'test' && process.env.ANTIGRAVITY_NO_AUTO_SYNC !== '1') {
    saveCachedAntigravityCatalog(raw);
  }
  return raw;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeAddress(value) {
  return value ? value.replace(/^https?:\/\//, '').replace(/\/+$/, '') : value;
}

async function discoverFromDaemonFiles(daemonDir) {
  if (!daemonDir || !existsSync(daemonDir)) return null;
  let files = [];
  try {
    files = readdirSync(daemonDir)
      .filter((name) => /^hub_.*\.json$/.test(name) || name.endsWith('.json'))
      .map((name) => {
        const full = path.join(daemonDir, name);
        let mtimeMs = 0;
        try { mtimeMs = statSync(full).mtimeMs; } catch {}
        return { full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return null;
  }

  for (const { full } of files) {
    try {
      const info = JSON.parse(readFileSync(full, 'utf8'));
      const port = Number(info?.httpPort);
      const csrf = typeof info?.csrfToken === 'string' ? info.csrfToken.trim() : '';
      const pid = Number(info?.pid);
      if (!Number.isInteger(port) || port <= 0 || !csrf) continue;
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
        } catch {
          continue;
        }
      }
      const response = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      const payload = await response.json();
      if (payload?.instanceId) {
        return { address: `127.0.0.1:${port}`, csrf };
      }
    } catch {
      // Try next daemon metadata file
    }
  }
  return null;
}

/**
 * Resolve the address + CSRF token of the running Antigravity language server.
 * Prefers explicit environment variables, then daemon hub metadata (~/.gemini/antigravity/daemon/hub_*.json),
 * then falls back to legacy process-argument discovery.
 */
export async function discoverLanguageServer({ daemonDir } = {}) {
  const envAddress = normalizeAddress(process.env.ANTIGRAVITY_LS_ADDRESS);
  const envCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (envAddress && envCsrf) return { address: envAddress, csrf: envCsrf };

  const resolvedDaemonDir = daemonDir
    || process.env.ANTIGRAVITY_DAEMON_DIR
    || path.join(process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(homedir(), '.gemini', 'antigravity'), 'daemon');
  const fromDaemon = await discoverFromDaemonFiles(resolvedDaemonDir);
  if (fromDaemon) return fromDaemon;

  let listing = '';
  try {
    listing = execFileSync('pgrep', ['-fl', 'language_server'], { encoding: 'utf8' });
  } catch {
    throw new Error(
      'Antigravity language_server is not running. Open the Antigravity IDE, '
      + 'or set ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN explicitly.',
    );
  }
  const line = listing.split('\n').find((candidate) => candidate.includes('--csrf_token'));
  if (!line) {
    throw new Error('language_server is running but no --csrf_token argument was found; set ANTIGRAVITY_CSRF_TOKEN manually.');
  }
  const pid = line.trim().split(/\s+/)[0];
  const csrf = line.match(/--csrf_token\s+([0-9a-fA-F-]{36})/)?.[1];
  if (!csrf) throw new Error('could not parse --csrf_token from language_server arguments.');

  let ports = [];
  try {
    const fds = execFileSync('lsof', ['-a', '-p', pid, '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' });
    ports = fds
      .split('\n')
      .filter((entry) => entry.startsWith('n'))
      .map((entry) => entry.slice(1).split(':').pop())
      .filter((candidate) => /^\d+$/.test(candidate ?? ''));
  } catch {
    // fall through to the error below
  }
  if (ports.length === 0) throw new Error('could not determine the language_server HTTP port (lsof returned nothing).');

  // The server listens on two ports (HTTP + gRPC/TLS). Only the HTTP one
  // answers /healthz, so probe instead of trusting lsof ordering.
  for (const port of ports) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      const payload = await response.json();
      if (payload?.instanceId) return { address: `127.0.0.1:${port}`, csrf };
    } catch {
      // try the next port
    }
  }
  return { address: `127.0.0.1:${ports[0]}`, csrf };
}

async function rpc(address, csrf, method, body = {}, timeoutMs = 30_000) {
  const response = await fetch(`http://${address}/${SERVICE}/${method}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-codeium-csrf-token': csrf,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} failed: HTTP ${response.status} ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : {};
}

function answerFromSteps(steps) {
  const responses = (steps ?? [])
    .filter((step) => step?.plannerResponse && (step.plannerResponse.modifiedResponse || step.plannerResponse.response))
    .filter((step) => step.status === 'CORTEX_STEP_STATUS_DONE');
  const last = responses.at(-1);
  return last ? last.plannerResponse.modifiedResponse || last.plannerResponse.response : null;
}

function execFileAsync(bin, args, options) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, options, (error, stdout, stderr) => {
      if (error) {
        const detail = (stderr || stdout || error.message || '').trim();
        reject(Object.assign(new Error(detail || error.message), { cause: error, stdout, stderr }));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function agentapiEnv(address, csrf) {
  const env = {
    ...process.env,
    ANTIGRAVITY_LS_ADDRESS: address,
    ANTIGRAVITY_CSRF_TOKEN: csrf,
  };
  // Strip caller IDE conversation/project context so sidecar RPC never hits cross-project PermissionDenied.
  delete env.ANTIGRAVITY_PROJECT_ID;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.ANTIGRAVITY_ROOT_CONVERSATION_ID;
  delete env.ANTIGRAVITY_TRAJECTORY_ID;
  delete env.ANTIGRAVITY_SOURCE_METADATA;
  delete env.ANTIGRAVITY_AGENT;
  return env;
}

/**
 * Continue an existing Antigravity conversation by sending a message and
 * polling GetCascadeTrajectorySteps for the newly appended planner response.
 *
 * @param {string} conversationId
 * @param {string} prompt
 * @param {{timeoutMs?: number, model?: string, agentapiBin?: string}} [options]
 * @returns {Promise<{conversationId: string, answer: string, model: string|null}>}
 */
export async function continueTask(conversationId, prompt, options = {}) {
  if (!conversationId || typeof conversationId !== 'string') {
    throw new Error('conversationId is required to continue an Antigravity conversation');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const agentapiBin = options.agentapiBin || AGENTAPI;
  const { address, csrf } = await discoverLanguageServer();

  const beforeData = await rpc(address, csrf, 'GetCascadeTrajectorySteps', { cascadeId: conversationId });
  const beforeSteps = beforeData.steps ?? [];
  const beforeLen = beforeSteps.length;

  const sendResult = await execFileAsync(agentapiBin, ['send-message', conversationId, prompt], {
    encoding: 'utf8',
    timeout: Math.min(timeoutMs, 120_000),
    env: agentapiEnv(address, csrf),
  });
  const sendRaw = (sendResult.stdout ?? '').trim();
  if (sendRaw) {
    let sendPayload;
    try { sendPayload = JSON.parse(sendRaw); } catch {}
    if (sendPayload?.error) throw new Error(`agentapi error: ${sendPayload.error}`);
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let data;
    try {
      data = await rpc(address, csrf, 'GetCascadeTrajectorySteps', { cascadeId: conversationId });
    } catch {
      await sleep(1500);
      continue;
    }
    const list = data.steps ?? [];
    if (list.length > beforeLen) {
      const fresh = list.slice(beforeLen);
      // `agentapi send-message` records CORTEX_STEP_TYPE_SYSTEM_MESSAGE (or USER_INPUT with --as-user).
      const inputIdx = fresh.findIndex(
        (step) => step.type === 'CORTEX_STEP_TYPE_USER_INPUT' || step.type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
      );
      const searchSlice = inputIdx >= 0 ? fresh.slice(inputIdx + 1) : fresh;
      const doneStep = searchSlice.find(
        (step) => step.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'
          && step.status === 'CORTEX_STEP_STATUS_DONE'
          && Boolean(step.plannerResponse?.modifiedResponse || step.plannerResponse?.response),
      );
      if (doneStep) {
        await sleep(800);
        const settledData = await rpc(address, csrf, 'GetCascadeTrajectorySteps', { cascadeId: conversationId });
        const settledSlice = (settledData.steps ?? []).slice(beforeLen);
        const settled = answerFromSteps(settledSlice) || answerFromSteps(settledData.steps);
        if (settled) {
          return {
            conversationId,
            answer: settled,
            model: options.model || null,
          };
        }
      }
    }
    await sleep(1200);
  }
  throw new Error(
    `timed out after ${Math.round(timeoutMs / 1000)}s waiting for reply in conversation ${conversationId}`,
  );
}

/**
 * Create a new Antigravity conversation (or continue an existing one when
 * options.conversationId is provided), let the agent finish, and return its
 * final answer.
 *
 * @param {string} prompt
 * @param {{model?: string, role?: string, exact?: boolean, title?: string, cwd?: string, timeoutMs?: number, conversationId?: string}} options
 * @returns {Promise<{conversationId: string, answer: string, model: string|null}>}
 */
export async function dispatchTask(prompt, options = {}) {
  if (options.conversationId) {
    return continueTask(options.conversationId, prompt, options);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { address, csrf } = await discoverLanguageServer();

  let catalog = cachedCatalogState?.catalog ?? loadCachedAntigravityCatalog();
  try {
    const raw = await fetchAntigravityModelConfig({ address, csrf, timeoutMs: 2500 });
    catalog = parseAntigravityCatalog(raw);
  } catch {
    // Non-fatal: fall back to cached or baseline aliases
  }

  const selection = resolveAntigravitySelection({
    model: options.model,
    role: options.role,
    exact: Boolean(options.exact),
    catalog,
  });
  const model = selection.model;

  const args = ['new-conversation', `--model=${model}`];
  if (options.title) args.push(`--title=${options.title}`);
  args.push(prompt);

  const result = await execFileAsync(AGENTAPI, args, {
    cwd: options.cwd || process.cwd(),
    encoding: 'utf8',
    timeout: Math.min(timeoutMs, 120_000),
    env: agentapiEnv(address, csrf),
  });
  const raw = (result.stdout ?? '').trim();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(`agentapi returned non-JSON output: ${raw || result.stderr} ${result.stderr ?? ''}`.trim());
  }
  if (payload.error) throw new Error(`agentapi error: ${payload.error}`);
  const conversationId = payload?.response?.newConversation?.conversationId;
  if (!conversationId) throw new Error(`agentapi returned no conversationId: ${raw}`);

  // Wait for the cascade to be idle, then read the trajectory. Waiting is
  // best-effort: if the RPC is unavailable the polling loop below still works.
  try {
    await rpc(address, csrf, 'WaitForConversationFullyIdle', { conversationId }, Math.min(timeoutMs, 10 * 60_000));
  } catch {
    // ignore and poll instead
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const data = await rpc(address, csrf, 'GetCascadeTrajectorySteps', { cascadeId: conversationId });
    const answer = answerFromSteps(data.steps);
    if (answer) {
      return {
        conversationId,
        answer,
        model,
        requestedModel: selection.requestedModel,
        role: selection.role,
        migratedFrom: selection.migratedFrom,
        routingReason: selection.reason,
      };
    }
    await sleep(1000);
  }
  throw new Error(
    `timed out after ${Math.round(timeoutMs / 1000)}s waiting for conversation ${conversationId}; `
    + 'it is still open in the Antigravity IDE.',
  );
}
