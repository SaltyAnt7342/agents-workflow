/**
 * Cross-process locked state store and strict fail-closed config for feishu-gateway.
 * Uses Python's fcntl.flock for atomic JSON read-modify-write without external npm deps.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const DEFAULT_GATEWAY_HOME = path.join(homedir(), '.agents-workflow');
export const DEFAULT_CONFIG_PATH = path.join(DEFAULT_GATEWAY_HOME, 'feishu-gateway.json');
export const DEFAULT_STATE_DIR = path.join(DEFAULT_GATEWAY_HOME, 'feishu-state');

const LOCKED_JSON_PY = `
import fcntl, json, os, sys
from pathlib import Path

req = json.load(sys.stdin)
file_path = req["filePath"]
op = req["op"]
payload = req.get("payload")
lock_path = file_path + ".lock"
os.makedirs(os.path.dirname(file_path), exist_ok=True)

with open(lock_path, "a+", encoding="utf-8") as lf:
    fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
    data = None
    if os.path.exists(file_path):
        with open(file_path, "r", encoding="utf-8") as rf:
            raw = rf.read().strip()
            if raw:
                data = json.loads(raw)

    result = {}
    if op == "claim_message":
        if data is not None:
            result = {"claimed": False, "record": data}
        else:
            data = payload
            tmp = f"{file_path}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as wf:
                json.dump(data, wf, ensure_ascii=False, indent=2)
                wf.write("\\n")
            os.replace(tmp, file_path)
            result = {"claimed": True, "record": data}
    elif op == "patch_message":
        if data is None:
            result = {"ok": False, "reason": "not_found"}
        else:
            data.update(payload)
            tmp = f"{file_path}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as wf:
                json.dump(data, wf, ensure_ascii=False, indent=2)
                wf.write("\\n")
            os.replace(tmp, file_path)
            result = {"ok": True, "record": data}
    elif op == "create_card":
        if data is not None:
            result = {"created": False, "card": data}
        else:
            data = payload
            tmp = f"{file_path}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as wf:
                json.dump(data, wf, ensure_ascii=False, indent=2)
                wf.write("\\n")
            os.replace(tmp, file_path)
            result = {"created": True, "card": data}
    elif op == "claim_card":
        if data is None:
            result = {"ok": False, "reason": "card_not_found"}
        elif data.get("state") != "open":
            result = {"ok": False, "reason": "already_claimed", "card": data}
        elif payload["nowMs"] > data.get("expiresAtMs", 0):
            data["state"] = "expired"
            data["version"] = int(data.get("version", 1)) + 1
            tmp = f"{file_path}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as wf:
                json.dump(data, wf, ensure_ascii=False, indent=2)
                wf.write("\\n")
            os.replace(tmp, file_path)
            result = {"ok": False, "reason": "card_expired", "card": data}
        elif payload["operatorId"] not in data.get("allowedOwners", []):
            result = {"ok": False, "reason": "unauthorized_operator", "card": data}
        elif payload.get("cancel"):
            data["state"] = "closed"
            data["version"] = int(data.get("version", 1)) + 1
            data["claimedBy"] = payload["operatorId"]
            data["claimedAt"] = payload["nowIso"]
            data["cancelled"] = True
            tmp = f"{file_path}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as wf:
                json.dump(data, wf, ensure_ascii=False, indent=2)
                wf.write("\\n")
            os.replace(tmp, file_path)
            result = {"ok": True, "cancelled": True, "card": data}
        else:
            choice = payload.get("choice")
            options = data.get("options") or []
            if not isinstance(choice, int) or choice < 0 or choice >= len(options):
                result = {"ok": False, "reason": "invalid_choice", "card": data}
            else:
                data["state"] = "claimed"
                data["version"] = int(data.get("version", 1)) + 1
                data["choice"] = choice
                data["selectedOption"] = options[choice]
                data["claimedBy"] = payload["operatorId"]
                data["claimedAt"] = payload["nowIso"]
                tmp = f"{file_path}.tmp.{os.getpid()}"
                with open(tmp, "w", encoding="utf-8") as wf:
                    json.dump(data, wf, ensure_ascii=False, indent=2)
                    wf.write("\\n")
                os.replace(tmp, file_path)
                result = {"ok": True, "cancelled": False, "card": data}
    elif op == "settle_card":
        if data is None:
            result = {"ok": False, "reason": "card_not_found"}
        else:
            data.update(payload)
            data["version"] = int(data.get("version", 1)) + 1
            tmp = f"{file_path}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as wf:
                json.dump(data, wf, ensure_ascii=False, indent=2)
                wf.write("\\n")
            os.replace(tmp, file_path)
            result = {"ok": True, "card": data}
    elif op == "save_session":
        if data is None or not isinstance(data, dict):
            data = {"sessions": {}}
        sessions = data.setdefault("sessions", {})
        sessions[payload["key"]] = payload["entry"]
        tmp = f"{file_path}.tmp.{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as wf:
            json.dump(data, wf, ensure_ascii=False, indent=2)
            wf.write("\\n")
        os.replace(tmp, file_path)
        result = {"ok": True, "entry": payload["entry"]}
    elif op == "delete_session":
        if data is not None and isinstance(data, dict):
            sessions = data.get("sessions", {})
            key = payload.get("key")
            if key is None:
                data["sessions"] = {}
            else:
                sessions.pop(key, None)
            tmp = f"{file_path}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as wf:
                json.dump(data, wf, ensure_ascii=False, indent=2)
                wf.write("\\n")
            os.replace(tmp, file_path)
        result = {"ok": True}
    else:
        raise ValueError(f"unsupported op: {op}")

    sys.stdout.write(json.dumps(result, ensure_ascii=False))
`;

function runLockedOp(filePath, op, payload) {
  const out = execFileSync('python3', ['-c', LOCKED_JSON_PY], {
    input: JSON.stringify({ filePath, op, payload }),
    encoding: 'utf8',
    timeout: 15000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return JSON.parse(out);
}

function safeId(raw, prefix) {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned.length > 140) {
    throw new Error(`invalid ${prefix} identifier`);
  }
  return cleaned;
}

/**
 * Query lark-cli auth status for current user open_id (best effort).
 */
export function discoverOwnerOpenId(larkBin = 'lark-cli') {
  try {
    const out = execFileSync(larkBin, ['auth', 'status'], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parsed = JSON.parse(out);
    const openId = parsed?.identities?.user?.openId;
    return typeof openId === 'string' && openId.startsWith('ou_') ? openId : null;
  } catch {
    return null;
  }
}

/**
 * Load and validate feishu-gateway configuration.
 * Enforces fail-closed defaults:
 *   - non-empty ownerOpenIds required
 *   - allowedChatIds defaults to [] (DM-only; group chats rejected)
 *   - Phase 1 clamps all workspace access to "read-only"
 */
export function loadGatewayConfig({
  configPath = process.env.FEISHU_GATEWAY_CONFIG || DEFAULT_CONFIG_PATH,
  larkBin = 'lark-cli',
  fallbackWorkspaceRoot,
} = {}) {
  let raw = {};
  if (configPath && existsSync(configPath)) {
    raw = JSON.parse(readFileSync(configPath, 'utf8'));
  }

  let ownerOpenIds = Array.isArray(raw.ownerOpenIds)
    ? raw.ownerOpenIds.filter((v) => typeof v === 'string' && v.startsWith('ou_'))
    : [];
  if (ownerOpenIds.length === 0) {
    const discovered = discoverOwnerOpenId(larkBin);
    if (discovered) ownerOpenIds = [discovered];
  }
  if (ownerOpenIds.length === 0) {
    throw new Error('feishu-gateway requires non-empty ownerOpenIds (or an authenticated lark-cli user)');
  }

  const allowedChatIds = Array.isArray(raw.allowedChatIds)
    ? raw.allowedChatIds.filter((v) => typeof v === 'string' && v.startsWith('oc_'))
    : [];

  const workspaces = {};
  if (raw.workspaces && typeof raw.workspaces === 'object') {
    for (const [alias, entry] of Object.entries(raw.workspaces)) {
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(alias)) continue;
      const targetPath = typeof entry === 'string' ? entry : entry?.path;
      if (typeof targetPath === 'string' && targetPath.trim()) {
        workspaces[alias] = {
          alias,
          path: path.resolve(targetPath.trim()),
          // Phase 1 strictly enforces read-only sandboxing regardless of config flags.
          access: 'read-only',
        };
      }
    }
  }

  if (Object.keys(workspaces).length === 0 && fallbackWorkspaceRoot) {
    workspaces.default = {
      alias: 'default',
      path: path.resolve(fallbackWorkspaceRoot),
      access: 'read-only',
    };
  }

  const defaultWorkspace = typeof raw.defaultWorkspace === 'string' && workspaces[raw.defaultWorkspace]
    ? raw.defaultWorkspace
    : Object.keys(workspaces).length === 1
      ? Object.keys(workspaces)[0]
      : null;

  return {
    configPath,
    ownerOpenIds: [...new Set(ownerOpenIds)],
    allowedChatIds: [...new Set(allowedChatIds)],
    workspaces,
    defaultWorkspace,
    stateDir: raw.stateDir ? path.resolve(raw.stateDir) : DEFAULT_STATE_DIR,
    triageEngine: ['dsh', 'codex', 'antigravity'].includes(raw.triageEngine) ? raw.triageEngine : 'dsh',
    maxReadConcurrency: Number.isInteger(raw.maxReadConcurrency) && raw.maxReadConcurrency > 0
      ? Math.min(raw.maxReadConcurrency, 4)
      : 2,
    cardTtlMs: Number.isFinite(raw.cardTtlMs) && raw.cardTtlMs > 0
      ? raw.cardTtlMs
      : 24 * 60 * 60 * 1000,
  };
}

export class FeishuStateStore {
  constructor(stateDir = DEFAULT_STATE_DIR) {
    this.stateDir = path.resolve(stateDir);
    this.messagesDir = path.join(this.stateDir, 'messages');
    this.cardsDir = path.join(this.stateDir, 'cards');
    this.sessionsDir = path.join(this.stateDir, 'sessions');
    mkdirSync(this.messagesDir, { recursive: true });
    mkdirSync(this.cardsDir, { recursive: true });
    mkdirSync(this.sessionsDir, { recursive: true });
  }

  sessionFile(chatId) {
    return path.join(this.sessionsDir, `${safeId(chatId, 'chat')}.json`);
  }

  getActiveSession(chatId, key) {
    const filePath = this.sessionFile(chatId);
    if (!existsSync(filePath)) return null;
    try {
      const data = JSON.parse(readFileSync(filePath, 'utf8'));
      return data?.sessions?.[key] || null;
    } catch {
      return null;
    }
  }

  saveActiveSession(chatId, key, entry) {
    const filePath = this.sessionFile(chatId);
    return runLockedOp(filePath, 'save_session', {
      key,
      entry: {
        ...entry,
        updatedAt: new Date().toISOString(),
      },
    });
  }

  clearActiveSession(chatId, key = null) {
    const filePath = this.sessionFile(chatId);
    return runLockedOp(filePath, 'delete_session', { key });
  }

  messageFile(messageId) {
    return path.join(this.messagesDir, `${safeId(messageId, 'message')}.json`);
  }

  cardFile(cardId) {
    return path.join(this.cardsDir, `${safeId(cardId, 'card')}.json`);
  }

  claimMessage(record) {
    const filePath = this.messageFile(record.messageId);
    return runLockedOp(filePath, 'claim_message', {
      status: 'claimed',
      createdAt: new Date().toISOString(),
      ...record,
    });
  }

  updateMessage(messageId, patch) {
    const filePath = this.messageFile(messageId);
    return runLockedOp(filePath, 'patch_message', {
      updatedAt: new Date().toISOString(),
      ...patch,
    });
  }

  readMessage(messageId) {
    const filePath = this.messageFile(messageId);
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  }

  createCard(card) {
    const filePath = this.cardFile(card.cardId);
    const now = Date.now();
    return runLockedOp(filePath, 'create_card', {
      version: 1,
      state: 'open',
      createdAt: new Date(now).toISOString(),
      expiresAtMs: card.expiresAtMs ?? now + 24 * 60 * 60 * 1000,
      ...card,
    });
  }

  claimCardAction({ cardId, operatorId, choice, cancel = false, nowMs = Date.now() }) {
    const filePath = this.cardFile(cardId);
    return runLockedOp(filePath, 'claim_card', {
      operatorId,
      choice,
      cancel,
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
    });
  }

  settleCard(cardId, patch) {
    const filePath = this.cardFile(cardId);
    return runLockedOp(filePath, 'settle_card', {
      updatedAt: new Date().toISOString(),
      ...patch,
    });
  }

  readCard(cardId) {
    const filePath = this.cardFile(cardId);
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  }

  /**
   * Find the newest open clarification card in the given chat for text-reply fallback.
   */
  findLatestOpenCard(chatId, operatorId, nowMs = Date.now()) {
    if (!existsSync(this.cardsDir)) return null;
    const files = readdirSync(this.cardsDir).filter((name) => name.endsWith('.json') && !name.endsWith('.lock'));
    let latest = null;
    for (const file of files) {
      try {
        const card = JSON.parse(readFileSync(path.join(this.cardsDir, file), 'utf8'));
        if (card.state !== 'open') continue;
        if (card.chatId !== chatId) continue;
        if (!Array.isArray(card.allowedOwners) || !card.allowedOwners.includes(operatorId)) continue;
        if (nowMs > (card.expiresAtMs || 0)) continue;
        if (!latest || String(card.createdAt) > String(latest.createdAt)) {
          latest = card;
        }
      } catch {
        // Ignore corrupt/temp files
      }
    }
    return latest;
  }

  /**
   * Reconcile interrupted messages after an unexpected restart/crash.
   * Transitions in-flight records ('claimed'|'queued'|'running') to 'interrupted'
   * and closes orphaned open cards only if requested; open clarify cards remain valid
   * so the user can still click them after restart.
   */
  reconcileInterrupted() {
    if (!existsSync(this.messagesDir)) return [];
    const interrupted = [];
    const files = readdirSync(this.messagesDir).filter((name) => name.endsWith('.json') && !name.endsWith('.lock'));
    for (const file of files) {
      try {
        const msg = JSON.parse(readFileSync(path.join(this.messagesDir, file), 'utf8'));
        if (msg.status === 'claimed' || msg.status === 'queued' || msg.status === 'running') {
          const updated = this.updateMessage(msg.messageId, {
            status: 'interrupted',
            interruptedAt: new Date().toISOString(),
            error: 'gateway restarted before task completion',
          });
          if (updated.ok) interrupted.push(updated.record);
        }
      } catch {
        // Ignore unreadable records
      }
    }
    return interrupted;
  }
}
