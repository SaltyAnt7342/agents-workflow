// A tiny dependency-free MCP stdio server runtime (newline-delimited JSON-RPC).
import { createInterface } from 'node:readline';

export function startMcpServer({ name, version = '0.1.0', tools }) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(message) {
    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;
    if (method === 'initialize') {
      reply(id, {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name, version },
      });
      return;
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
    if (method === 'ping') { reply(id, {}); return; }
    if (method === 'tools/list') {
      reply(id, {
        tools: tools.map(({ name: toolName, description, inputSchema }) => ({
          name: toolName,
          description,
          inputSchema,
        })),
      });
      return;
    }
    if (method === 'tools/call') {
      const tool = byName.get(params?.name);
      if (!tool) { fail(id, -32602, `unknown tool: ${params?.name}`); return; }
      try {
        const text = await tool.handler(params?.arguments ?? {});
        reply(id, {
          content: [{ type: 'text', text: typeof text === 'string' ? text : JSON.stringify(text, null, 2) }],
          isError: false,
        });
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        reply(id, { content: [{ type: 'text', text: messageText }], isError: true });
      }
      return;
    }
    if (!isNotification) fail(id, -32601, `method not found: ${method}`);
  }

  const readline = createInterface({ input: process.stdin, crlfDelay: Infinity });
  readline.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch (error) {
      fail(null, -32700, `parse error: ${error.message}`);
      return;
    }
    handle(message).catch((error) => {
      process.stderr.write(`[mcp:${name}] ${error?.stack ?? error}\n`);
    });
  });
}
