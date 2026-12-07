// Shared helpers for driving the Antigravity IDE agent from another process.
//
// Antigravity keeps an out-of-process language server running. It exposes
//   - an `agentapi` CLI  (new-conversation / send-message / get-conversation-metadata)
//   - a local HTTP RPC  (exa.language_server_pb.LanguageServerService/*)
// The CLI needs ANTIGRAVITY_LS_ADDRESS + ANTIGRAVITY_CSRF_TOKEN. Both are
// recoverable from the running process, which is what discoverLanguageServer
// does when the environment does not already provide them.
import { execFileSync, spawnSync } from 'node:child_process';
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

export const DEFAULT_ANTIGRAVITY_MODEL = 'gemini-4-hydrogen-high';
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

/**
 * Resolve the address + CSRF token of the running Antigravity language server.
 * Prefers explicit environment variables, then falls back to process discovery.
 */
export async function discoverLanguageServer() {
  const envAddress = normalizeAddress(process.env.ANTIGRAVITY_LS_ADDRESS);
  const envCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (envAddress && envCsrf) return { address: envAddress, csrf: envCsrf };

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

/**
 * Create a new Antigravity conversation, let the agent finish, and return its
 * final answer.
 *
 * @param {string} prompt
 * @param {{model?: string, title?: string, cwd?: string, timeoutMs?: number}} options
 * @returns {Promise<{conversationId: string, answer: string, model: string}>}
 */
export async function dispatchTask(prompt, options = {}) {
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

  const result = spawnSync(AGENTAPI, args, {
    cwd: options.cwd || process.cwd(),
    encoding: 'utf8',
    timeout: Math.min(timeoutMs, 120_000),
    env: {
      ...process.env,
      ANTIGRAVITY_LS_ADDRESS: address,
      ANTIGRAVITY_CSRF_TOKEN: csrf,
    },
  });
  if (result.error) throw result.error;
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
