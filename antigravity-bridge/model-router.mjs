// Dynamic cross-engine model discovery, deprecation replacement, and role routing.
// Supports Antigravity (GetCascadeModelConfigData), Codex (~/.codex/models_cache.json),
// and DSH (~/.dsh/profiles + env). Designed to adapt automatically when vendors
// add new models or retire older ones (e.g., Argon -> Carbon).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CODEX_MODELS_CACHE = path.join(homedir(), '.codex', 'models_cache.json');
export const DEFAULT_DSH_PATCH_PATH = path.join(homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
export const DEFAULT_MODEL_CATALOG_CACHE = path.resolve(BRIDGE_DIR, '..', '.tasks', '.model-catalog.cache.json');

export const BUILTIN_ANTIGRAVITY_TIERS = new Set(['flash_lite', 'flash', 'pro']);

export const BASELINE_ANTIGRAVITY_ALIASES = {
  helium: 'gemini-helium-high',
  'helium-low': 'gemini-helium-low',
  'helium-medium': 'gemini-helium-medium',
  'helium-high': 'gemini-helium-high',
  'helium-xhigh': 'gemini-helium-xhigh',
  hydrogen: 'gemini-4-hydrogen-high',
  'hydrogen-low': 'gemini-4-hydrogen-low',
  'hydrogen-medium': 'gemini-4-hydrogen-medium',
  'hydrogen-high': 'gemini-4-hydrogen-high',
  'hydrogen-xhigh': 'gemini-4-hydrogen-xhigh',
  neon: 'gemini-4-neon-high',
  'neon-low': 'gemini-4-neon-low',
  'neon-medium': 'gemini-4-neon-medium',
  'neon-high': 'gemini-4-neon-high',
  'neon-xhigh': 'gemini-4-neon-xhigh',
  carbon: 'gemini-4-carbon-high',
  'carbon-low': 'gemini-4-carbon-low',
  'carbon-medium': 'gemini-4-carbon-medium',
  'carbon-high': 'gemini-4-carbon-high',
  orchestrator: 'gemini-pro-orchestrator',
  'orchestrator-carbon': 'gemini-pro-orchestrator',
  'orchestrator-neon': 'gemini-pro-orchestrator-neon',
  // Legacy Argon aliases automatically route to Carbon replacements.
  argon: 'gemini-4-carbon-high',
  'argon-low': 'gemini-4-carbon-low',
  'argon-medium': 'gemini-4-carbon-medium',
  'argon-high': 'gemini-4-carbon-high',
  'orchestrator-argon': 'gemini-pro-orchestrator',
  // Cold backup (separate quota pool, explicit request only).
  opus: 'claude-opus-5-5-high',
  sonnet: 'claude-sonnet-5-5-high',
};

export const RETIRED_ANTIGRAVITY_REPLACEMENTS = {
  'gemini-4-argon-low': 'gemini-4-carbon-low',
  'gemini-4-argon-medium': 'gemini-4-carbon-medium',
  'gemini-4-argon-high': 'gemini-4-carbon-high',
  'gemini-pro-orchestrator-argon': 'gemini-pro-orchestrator',
  'gemini-pro-orchestrator-g1-pro': 'gemini-pro-orchestrator',
  'gemini-3.8-flash-low': 'gemini-4-hydrogen-low',
  'gemini-3.8-flash-medium': 'gemini-4-hydrogen-medium',
  'gemini-3.8-flash-high': 'gemini-4-hydrogen-high',
};

const EFFORT_RANK = { xhigh: 4, high: 3, medium: 2, low: 1 };

function parseGeneration(text) {
  const m = /(?:gemini[-_\s]*)(\d+(?:\.\d+)?)/i.exec(text || '');
  return m ? Number.parseFloat(m[1]) : 0;
}

function parseEffort(modelId, label) {
  const m = /-(xhigh|high|medium|low)$/i.exec(modelId || '');
  if (m) return m[1].toLowerCase();
  const lm = /\((Extra High|High|Medium|Low)\)/i.exec(label || '');
  if (lm) {
    const raw = lm[1].toLowerCase();
    return raw === 'extra high' ? 'xhigh' : raw;
  }
  return 'high';
}

function classifyCapabilities(modelId, label, tagDescription) {
  const id = String(modelId || '').toLowerCase();
  const lbl = String(label || '').toLowerCase();
  const desc = String(tagDescription || '').toLowerCase();
  const isColdBackup = id.startsWith('claude-') || id.startsWith('gpt-oss-');
  const isOrchestrator = id.includes('orchestrator') || lbl.includes('orchestrator');

  let series = 'other';
  if (id.includes('carbon') || lbl.includes('(carbon)') || id === 'gemini-pro-orchestrator') {
    series = 'carbon';
  } else if (id.includes('neon') || lbl.includes('(neon)')) {
    series = 'neon';
  } else if (id.includes('helium') || lbl.includes('helium')) {
    series = 'helium';
  } else if (id.includes('hydrogen') || lbl.includes('hydrogen')) {
    series = 'hydrogen';
  } else if (id.includes('argon') || lbl.includes('(argon)')) {
    series = 'argon';
  } else if (id.includes('3.8-flash')) {
    series = 'flash-legacy';
  } else if (!isColdBackup) {
    const gm = /^gemini-(?:[\d.]+-)?([a-z0-9]+)-(?:low|medium|high|xhigh)$/.exec(id);
    if (gm) series = gm[1];
    else if (isOrchestrator) {
      const om = /\(([^)]+)\)/.exec(lbl);
      if (om) series = om[1].trim().toLowerCase();
    }
  }

  let capability = 'general';
  if (isColdBackup) {
    capability = 'cold-backup';
  } else if (desc.includes('hardest') || desc.includes('long-horizon') || series === 'carbon') {
    capability = 'long-horizon';
  } else if (desc.includes('deep reasoning') || desc.includes('complex problems') || series === 'neon') {
    capability = 'deep-reasoning';
  } else if (desc.includes('speed') || desc.includes('efficiency') || series === 'helium' || series === 'hydrogen') {
    capability = 'fast-execution';
  } else if (series === 'argon') {
    capability = 'long-horizon';
  }

  return { isColdBackup, isOrchestrator, series, capability };
}

export function isPrecursorAntigravityEntry(entry) {
  const tagDesc = String(entry?.tagDescription || '');
  return /\b(?:precursor|predecessor)\s+to\s+\S+/i.test(tagDesc);
}

export function isDeprecatedAntigravityEntry(entry) {
  const tagTitle = String(entry?.tagTitle || '');
  const tagDesc = String(entry?.tagDescription || '');
  const id = String(entry?.modelId || '').toLowerCase();
  if (/leaving|deprecated|retir/i.test(tagTitle)) return true;
  if (/leaving on|will be removed|use .+ for better quality/i.test(tagDesc)) return true;
  if (id in RETIRED_ANTIGRAVITY_REPLACEMENTS) return true;
  return false;
}

/**
 * Parse raw GetCascadeModelConfigData response into normalized model entries
 * and dynamically discovered shorthand aliases.
 */
export function parseAntigravityCatalog(raw) {
  const configs = Array.isArray(raw?.clientModelConfigs) ? raw.clientModelConfigs : [];
  const sortLabels = raw?.clientModelSorts?.[0]?.groups?.[0]?.modelLabels || [];
  const rankMap = new Map(sortLabels.map((label, idx) => [label, idx]));

  const models = configs
    .filter((item) => item && item.modelId)
    .map((item) => {
      const modelId = String(item.modelId);
      const label = String(item.label || modelId);
      const tagTitle = item.tagTitle ? String(item.tagTitle) : null;
      const tagDescription = item.tagDescription ? String(item.tagDescription) : null;
      const deprecated = isDeprecatedAntigravityEntry(item);
      const isPrecursor = isPrecursorAntigravityEntry(item);
      const { isColdBackup, isOrchestrator, series, capability } = classifyCapabilities(modelId, label, tagDescription);
      const parsedGen = parseGeneration(label) || parseGeneration(modelId);
      const generation = parsedGen
        || (series === 'helium' ? 4.5 : (series === 'carbon' || series === 'neon' || series === 'hydrogen' ? 4 : 0));
      const effort = parseEffort(modelId, label);
      const remainingFraction = typeof item?.quotaInfo?.remainingFraction === 'number'
        ? item.quotaInfo.remainingFraction
        : 1;
      const resetTime = item?.quotaInfo?.resetTime || null;
      const recommendedRank = rankMap.has(label) ? rankMap.get(label) : 999;

      return {
        modelId,
        label,
        placeholder: item?.modelOrAlias?.model || null,
        tagTitle,
        tagDescription,
        deprecated,
        isPrecursor,
        isColdBackup,
        isOrchestrator,
        series,
        capability,
        generation,
        effort,
        remainingFraction,
        resetTime,
        recommendedRank,
      };
    });

  // Build dynamic shorthand aliases for any active non-cold-backup models (and future releases).
  const dynamicAliases = { ...BASELINE_ANTIGRAVITY_ALIASES };
  const activeModels = models.filter((m) => !m.deprecated && !m.isColdBackup);

  const bySeries = new Map();
  for (const m of activeModels) {
    if (m.isOrchestrator) {
      if (m.series && m.series !== 'other') {
        dynamicAliases[`orchestrator-${m.series}`] = m.modelId;
      }
      continue;
    }
    if (m.series && m.series !== 'other') {
      dynamicAliases[`${m.series}-${m.effort}`] = m.modelId;
      const prev = bySeries.get(m.series);
      // Prefer 'high' as the bare series default when available, otherwise highest effort.
      if (!prev || (m.effort === 'high' && prev.effort !== 'high') || (prev.effort !== 'high' && (EFFORT_RANK[m.effort] || 0) > (EFFORT_RANK[prev.effort] || 0))) {
        bySeries.set(m.series, m);
      }
    }
  }
  for (const [series, entry] of bySeries.entries()) {
    dynamicAliases[series] = entry.modelId;
  }

  return {
    source: 'GetCascadeModelConfigData',
    models,
    activeModels,
    deprecatedModels: models.filter((m) => m.deprecated),
    aliases: dynamicAliases,
  };
}

function rankAntigravityCandidates(candidates, preferredEfforts = ['high', 'xhigh', 'medium', 'low']) {
  const effortIndex = (effort) => {
    const idx = preferredEfforts.indexOf(effort);
    return idx === -1 ? 99 : idx;
  };
  return [...candidates].sort((a, b) => {
    const qa = a.remainingFraction > 0 ? 1 : 0;
    const qb = b.remainingFraction > 0 ? 1 : 0;
    if (qa !== qb) return qb - qa;
    const pa = a.isPrecursor ? 1 : 0;
    const pb = b.isPrecursor ? 1 : 0;
    if (pa !== pb) return pa - pb;
    if (a.generation !== b.generation) return b.generation - a.generation;
    const ea = effortIndex(a.effort);
    const eb = effortIndex(b.effort);
    if (ea !== eb) return ea - eb;
    return a.recommendedRank - b.recommendedRank;
  });
}

function selectAntigravityByRole(role, catalog) {
  const normalizedRole = String(role || 'auto').trim().toLowerCase();
  const active = (catalog?.activeModels || []).filter((m) => !m.isColdBackup && !m.deprecated);

  if (active.length === 0) {
    const staticFallback = {
      'g1-signer': 'gemini-helium-high',
      decompose: 'gemini-helium-high',
      explore: 'gemini-helium-high',
      fast: 'gemini-helium-high',
      auto: 'gemini-helium-high',
      default: 'gemini-helium-high',
      'g2-signer': 'gemini-4-neon-medium',
      'deep-reasoning': 'gemini-4-neon-medium',
      'g3-signer': 'gemini-4-carbon-high',
      'arch-review': 'gemini-4-carbon-high',
      arbiter: 'gemini-4-carbon-high',
      'long-horizon': 'gemini-4-carbon-high',
      orchestrator: 'gemini-pro-orchestrator',
      'orchestrator-carbon': 'gemini-pro-orchestrator',
      'local-hard': 'gemini-pro-orchestrator',
      'orchestrator-neon': 'gemini-pro-orchestrator-neon',
      'local-closure': 'gemini-pro-orchestrator-neon',
    };
    const modelId = staticFallback[normalizedRole] || 'gemini-helium-high';
    return { model: modelId, reason: `offline baseline fallback for role "${normalizedRole}"` };
  }

  const nonOrch = active.filter((m) => !m.isOrchestrator);
  const orch = active.filter((m) => m.isOrchestrator);

  const pickFrom = (pool, preferredEfforts, fallbackPool = nonOrch) => {
    const ranked = rankAntigravityCandidates(pool.length > 0 ? pool : fallbackPool, preferredEfforts);
    return ranked[0] || active[0];
  };

  if (['g1-signer', 'decompose', 'explore', 'fast', 'auto', 'default'].includes(normalizedRole)) {
    const fastPool = nonOrch.filter((m) => m.capability === 'fast-execution');
    const chosen = pickFrom(fastPool, ['high', 'medium', 'xhigh', 'low']);
    return { model: chosen.modelId, reason: `role "${normalizedRole}" -> fastest healthy execution model (${chosen.label})` };
  }

  if (['g2-signer', 'deep-reasoning'].includes(normalizedRole)) {
    const deepPool = nonOrch.filter((m) => m.capability === 'deep-reasoning');
    const chosen = pickFrom(
      deepPool.length > 0 ? deepPool : nonOrch.filter((m) => m.capability === 'long-horizon'),
      ['medium', 'high', 'xhigh', 'low'],
    );
    return { model: chosen.modelId, reason: `role "${normalizedRole}" -> deep reasoning signer (${chosen.label})` };
  }

  if (['g3-signer', 'arch-review', 'arbiter', 'long-horizon'].includes(normalizedRole)) {
    const longPool = nonOrch.filter((m) => m.capability === 'long-horizon');
    const deepPool = nonOrch.filter((m) => m.capability === 'deep-reasoning');
    const chosen = pickFrom(longPool.length > 0 ? longPool : deepPool, ['high', 'xhigh', 'medium', 'low']);
    return { model: chosen.modelId, reason: `role "${normalizedRole}" -> top long-horizon / high-risk arbiter (${chosen.label})` };
  }

  if (['orchestrator', 'orchestrator-carbon', 'orchestrator-hard', 'local-hard'].includes(normalizedRole)) {
    const carbonOrch = orch.filter((m) => m.capability === 'long-horizon' || m.series === 'carbon');
    const chosen = pickFrom(carbonOrch.length > 0 ? carbonOrch : orch, ['high', 'medium', 'low'], active);
    return { model: chosen.modelId, reason: `role "${normalizedRole}" -> long-horizon orchestrator (${chosen.label})` };
  }

  if (['orchestrator-neon', 'local-closure'].includes(normalizedRole)) {
    const neonOrch = orch.filter((m) => m.capability === 'deep-reasoning' || m.series === 'neon');
    const chosen = pickFrom(neonOrch.length > 0 ? neonOrch : orch, ['high', 'medium', 'low'], active);
    return { model: chosen.modelId, reason: `role "${normalizedRole}" -> fast local-closure orchestrator (${chosen.label})` };
  }

  const chosen = pickFrom(nonOrch, ['high', 'xhigh', 'medium', 'low']);
  return { model: chosen.modelId, reason: `unknown role "${normalizedRole}" -> default active model (${chosen.label})` };
}

/**
 * Resolve an Antigravity model ID or semantic role against live/cached catalog.
 */
export function resolveAntigravitySelection({
  model,
  role,
  exact = false,
  catalog = null,
  envModel = process.env.ANTIGRAVITY_MODEL,
} = {}) {
  const aliases = catalog?.aliases || BASELINE_ANTIGRAVITY_ALIASES;
  const rawInput = (model ?? envModel ?? '').trim();

  if ((!rawInput || rawInput.toLowerCase() === 'auto') && role) {
    const picked = selectAntigravityByRole(role, catalog);
    return {
      model: picked.model,
      requestedModel: rawInput || null,
      role: String(role),
      migratedFrom: null,
      reason: picked.reason,
    };
  }

  if (!rawInput || rawInput.toLowerCase() === 'auto') {
    const picked = selectAntigravityByRole('auto', catalog);
    return {
      model: picked.model,
      requestedModel: rawInput || null,
      role: 'auto',
      migratedFrom: null,
      reason: picked.reason,
    };
  }

  const lower = rawInput.toLowerCase();
  const aliased = aliases[lower] || rawInput;
  const migratedByAlias = aliased !== rawInput && lower.includes('argon') ? rawInput : null;

  if (BUILTIN_ANTIGRAVITY_TIERS.has(aliased.toLowerCase())) {
    return {
      model: aliased.toLowerCase(),
      requestedModel: rawInput,
      role: role || null,
      migratedFrom: null,
      reason: 'built-in tier shorthand',
    };
  }

  const byId = new Map((catalog?.models || []).map((m) => [m.modelId.toLowerCase(), m]));
  const matched = byId.get(aliased.toLowerCase());

  // If live catalog exists and requested/aliased model is deprecated or missing,
  // auto-migrate off retiring models (like Argon / 3.8 Flash) unless exact=true.
  const isKnownRetired = aliased.toLowerCase() in RETIRED_ANTIGRAVITY_REPLACEMENTS;
  const missingInLiveCatalog = catalog && catalog.models.length > 0 && !matched;
  if (!exact && (matched?.deprecated || isKnownRetired || missingInLiveCatalog)) {
    const mapped = RETIRED_ANTIGRAVITY_REPLACEMENTS[aliased.toLowerCase()];
    if (mapped) {
      const mappedLive = byId.get(mapped.toLowerCase());
      if (!catalog || catalog.models.length === 0 || (mappedLive && !mappedLive.deprecated)) {
        return {
          model: mapped,
          requestedModel: rawInput,
          role: role || null,
          migratedFrom: aliased,
          reason: matched?.tagDescription
            ? `auto-replaced retiring model (${matched.tagDescription})`
            : `auto-replaced deprecated/unavailable model "${aliased}" -> "${mapped}"`,
        };
      }
    }
    if (role) {
      const picked = selectAntigravityByRole(role, catalog);
      return {
        model: picked.model,
        requestedModel: rawInput,
        role: String(role),
        migratedFrom: aliased,
        reason: `auto-replaced unavailable model "${aliased}": ${picked.reason}`,
      };
    }
    const inferredRole = aliased.includes('orchestrator')
      ? 'orchestrator-carbon'
      : aliased.includes('argon') || aliased.includes('carbon')
        ? 'g3-signer'
        : aliased.includes('neon')
          ? 'g2-signer'
          : 'auto';
    const picked = selectAntigravityByRole(inferredRole, catalog);
    return {
      model: picked.model,
      requestedModel: rawInput,
      role: inferredRole,
      migratedFrom: aliased,
      reason: `auto-replaced unavailable model "${aliased}" -> "${picked.model}"`,
    };
  }

  return {
    model: aliased,
    requestedModel: rawInput,
    role: role || null,
    migratedFrom: migratedByAlias,
    reason: migratedByAlias ? `legacy alias "${migratedByAlias}" migrated to Carbon` : 'direct match',
  };
}

/**
 * Parse Codex ~/.codex/models_cache.json into visible sorted entries.
 */
export function parseCodexCatalog(rawCache) {
  const models = Array.isArray(rawCache?.models) ? rawCache.models : [];
  const bySlug = new Map(models.filter((m) => m?.slug).map((m) => [m.slug, m]));

  const resolveUpgrade = (slug) => {
    let cur = bySlug.get(slug);
    const seen = new Set([slug]);
    while (cur?.upgrade && bySlug.has(cur.upgrade) && !seen.has(cur.upgrade)) {
      seen.add(cur.upgrade);
      cur = bySlug.get(cur.upgrade);
    }
    return cur?.slug || slug;
  };

  const visible = models
    .filter((m) => m && m.slug && m.visibility === 'list')
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
    .map((m) => ({
      slug: m.slug,
      displayName: m.display_name || m.slug,
      priority: m.priority ?? 999,
      defaultReasoningLevel: m.default_reasoning_level || 'high',
      supportedReasoningLevels: (m.supported_reasoning_levels || []).map((x) => x.effort || x),
      upgrade: m.upgrade ? resolveUpgrade(m.slug) : null,
      lineage: /-astra$/i.test(m.slug)
        ? 'astra'
        : /-sol$/i.test(m.slug)
          ? 'sol'
          : /-terra$/i.test(m.slug)
            ? 'terra'
            : /-luna$/i.test(m.slug)
              ? 'luna'
              : 'other',
    }));

  return {
    source: 'models_cache.json',
    fetchedAt: rawCache?.fetched_at || null,
    models: visible,
  };
}

export function readCodexCatalog(cachePath = DEFAULT_CODEX_MODELS_CACHE) {
  if (!cachePath || !existsSync(cachePath)) {
    return { source: 'fallback', fetchedAt: null, models: [] };
  }
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    return parseCodexCatalog(raw);
  } catch {
    return { source: 'fallback', fetchedAt: null, models: [] };
  }
}

export function resolveCodexSelection({
  model,
  role,
  reasoningEffort,
  autoUpgrade = false,
  catalog = null,
} = {}) {
  const cat = catalog || readCodexCatalog();
  const visible = cat.models || [];
  const topSol = visible.find((m) => m.lineage === 'sol') || visible[0];
  const topAstra = visible.find((m) => m.lineage === 'astra') || visible[0];

  const defaultCoding = topSol?.slug || 'gpt-6.2-sol';
  const defaultArbiter = topAstra?.slug || 'gpt-6.3-astra';

  const rawModel = typeof model === 'string' ? model.trim() : '';
  const normalizedRole = String(role || '').trim().toLowerCase();
  const lowerModel = rawModel.toLowerCase();

  let chosenSlug = defaultCoding;
  let reason = 'default coding/review model';
  let upgradedFrom = null;

  if (!rawModel || lowerModel === 'auto' || lowerModel === 'default' || lowerModel === 'coding' || lowerModel === 'sol') {
    if (normalizedRole === 'arbiter' || normalizedRole === 'hard-logic' || normalizedRole === 'astra') {
      chosenSlug = defaultArbiter;
      reason = `role "${normalizedRole}" -> highest-priority Astra arbiter`;
    } else {
      chosenSlug = defaultCoding;
      reason = normalizedRole ? `role "${normalizedRole}" -> highest-priority Sol coding/review` : 'auto-selected highest-priority Sol model';
    }
  } else if (lowerModel === 'arbiter' || lowerModel === 'astra') {
    chosenSlug = defaultArbiter;
    reason = `alias "${rawModel}" -> highest-priority Astra arbiter`;
  } else {
    const found = visible.find((m) => m.slug.toLowerCase() === lowerModel);
    if (found) {
      if (autoUpgrade && found.upgrade && found.upgrade !== found.slug) {
        chosenSlug = found.upgrade;
        upgradedFrom = found.slug;
        reason = `auto-upgraded "${found.slug}" -> "${found.upgrade}" via models_cache`;
      } else if (autoUpgrade && found.lineage === 'sol' && topSol && topSol.priority < found.priority) {
        chosenSlug = topSol.slug;
        upgradedFrom = found.slug;
        reason = `auto-upgraded "${found.slug}" -> newer "${topSol.slug}"`;
      } else if (autoUpgrade && found.lineage === 'astra' && topAstra && topAstra.priority < found.priority) {
        chosenSlug = topAstra.slug;
        upgradedFrom = found.slug;
        reason = `auto-upgraded "${found.slug}" -> newer "${topAstra.slug}"`;
      } else {
        chosenSlug = found.slug;
        reason = 'explicit visible Codex model';
      }
    } else {
      chosenSlug = rawModel;
      reason = 'explicit Codex model (unlisted in local cache)';
    }
  }

  const chosenEntry = visible.find((m) => m.slug === chosenSlug);
  const requestedEffort = reasoningEffort || (normalizedRole === 'arbiter' ? 'xhigh' : 'high');
  let finalEffort = requestedEffort;
  if (chosenEntry?.supportedReasoningLevels?.length > 0 && !chosenEntry.supportedReasoningLevels.includes(requestedEffort)) {
    finalEffort = chosenEntry.supportedReasoningLevels.includes('high')
      ? 'high'
      : chosenEntry.defaultReasoningLevel || chosenEntry.supportedReasoningLevels[0];
  }

  return {
    model: chosenSlug,
    reasoningEffort: finalEffort,
    upgradedFrom,
    reason,
    defaults: { coding: defaultCoding, arbiter: defaultArbiter },
  };
}

/**
 * Read DSH model & provider configuration from cordis.patch.yml + env.
 */
export function readDshModelInfo(patchPath = DEFAULT_DSH_PATCH_PATH) {
  let configuredModel = process.env.DSH_MODEL || 'deepseek-flash';
  let configuredProvider = process.env.DSH_PROVIDER || 'deepseek-account';
  let subagentCodexModel = null;
  const vurioModels = [];

  if (patchPath && existsSync(patchPath)) {
    try {
      const text = readFileSync(patchPath, 'utf8');
      const mAgent = /id:\s*agent-default-model[\s\S]*?provider:\s*([^\s#]+)[\s\S]*?model:\s*([^\s#]+)/.exec(text);
      if (mAgent) {
        if (!process.env.DSH_PROVIDER) configuredProvider = mAgent[1].trim();
        if (!process.env.DSH_MODEL) configuredModel = mAgent[2].trim();
      }
      const mCodex = /id:\s*subagent-codex[\s\S]*?model:\s*([^\s#]+)/.exec(text);
      if (mCodex) subagentCodexModel = mCodex[1].trim();
      for (const match of text.matchAll(/-\s*id:\s*([^\s#]+)/g)) {
        vurioModels.push(match[1].trim());
      }
    } catch {
      // ignore parse errors on user patch
    }
  }

  return {
    provider: configuredProvider,
    model: configuredModel,
    canonicalName: configuredModel === 'deepseek-flash' ? 'deepseek-v4.1-flash' : configuredModel,
    longContextModel: vurioModels.includes('kimi-k3.1-pro') ? 'kimi-k3.1-pro' : 'kimi-k3.1-pro',
    subagentCodexModel,
    vurioModels,
  };
}

export function loadCachedAntigravityCatalog(cachePath = DEFAULT_MODEL_CATALOG_CACHE) {
  if (!cachePath || !existsSync(cachePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (!raw?.antigravityRaw) return null;
    return parseAntigravityCatalog(raw.antigravityRaw);
  } catch {
    return null;
  }
}

export function saveCachedAntigravityCatalog(antigravityRaw, cachePath = DEFAULT_MODEL_CATALOG_CACHE) {
  if (!antigravityRaw || !cachePath) return;
  try {
    mkdirSync(path.dirname(cachePath), { recursive: true });
    writeFileSync(
      cachePath,
      JSON.stringify({ updatedAt: new Date().toISOString(), antigravityRaw }, null, 2) + '\n',
      'utf8',
    );
  } catch {
    // non-fatal cache write failure
  }
}
