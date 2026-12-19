// MCP stdio server: exposes the Antigravity IDE agent to any MCP client (DSH,
// Claude Desktop, etc.) as the `antigravity_task` tool.
import { dispatchTask, DEFAULT_ANTIGRAVITY_MODEL } from './lib.mjs';
import { startMcpServer } from './mcp-lib.mjs';
import { triggerBackgroundModelSync } from './sync-models.mjs';

triggerBackgroundModelSync();

const schema = {
  type: 'object',
  properties: {
    prompt: { type: 'string', description: 'Task for the Antigravity agent (same text you would type in its Agent Manager).' },
    model: {
      type: 'string',
      description:
        `Antigravity model ID, "auto", or alias. Default: ${DEFAULT_ANTIGRAVITY_MODEL} (or resolved via role). `
        + 'Aliases: helium (gemini-helium-high), helium-xhigh, '
        + 'hydrogen (gemini-4-hydrogen-high, precursor), hydrogen-xhigh, '
        + 'neon (gemini-4-neon-high), neon-medium, neon-xhigh, '
        + 'carbon (gemini-4-carbon-high), carbon-medium, carbon-low, '
        + 'orchestrator / orchestrator-carbon (gemini-pro-orchestrator), orchestrator-neon (gemini-pro-orchestrator-neon), '
        + 'flash_lite, flash, pro. Retiring models (e.g. argon) auto-migrate to Carbon; newly released models are discovered dynamically. '
        + 'Built-in Claude (opus, sonnet) is reserved only for rare manual approval.',
    },
    role: {
      type: 'string',
      enum: ['auto', 'decompose', 'explore', 'g1-signer', 'g2-signer', 'g3-signer', 'arch-review', 'arbiter', 'long-horizon', 'orchestrator', 'orchestrator-carbon', 'orchestrator-neon', 'local-closure', 'local-hard'],
      description: 'Semantic role for automatic optimal model selection (recommended over hardcoding model IDs).',
    },
    exact: { type: 'boolean', description: 'If true, skip automatic migration of retiring/unlisted models.' },
    title: { type: 'string', description: 'Optional conversation title.' },
    timeout_seconds: { type: 'number', description: 'How long to wait for the final answer. Default: 900.' },
  },
  required: ['prompt'],
  additionalProperties: false,
};

startMcpServer({
  name: 'antigravity-bridge',
  tools: [
    {
      name: 'antigravity_task',
      description:
        'Dispatch a task to the running Antigravity IDE agent, wait for it to finish, and return its final answer. '
        + 'Supports semantic `role` routing and automatic adaptation to newly released or retiring models (Carbon replaces Argon). '
        + 'Requires the Antigravity IDE to be open (the bridge auto-discovers its local language server, '
        + 'or reads ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN).',
      inputSchema: schema,
      async handler(args) {
        if (!args.prompt || typeof args.prompt !== 'string') throw new Error('prompt is required');
        const timeoutMs = args.timeout_seconds ? args.timeout_seconds * 1000 : undefined;
        const result = await dispatchTask(args.prompt, {
          model: args.model,
          role: args.role,
          exact: args.exact,
          title: args.title,
          timeoutMs,
        });
        return JSON.stringify({
          conversationId: result.conversationId,
          model: result.model,
          ...(result.role ? { role: result.role } : {}),
          ...(result.migratedFrom ? { requestedModel: result.requestedModel, migratedFrom: result.migratedFrom, routingReason: result.routingReason } : {}),
          answer: result.answer,
        }, null, 2);
      },
    },
  ],
});
