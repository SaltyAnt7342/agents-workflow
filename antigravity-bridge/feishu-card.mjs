/**
 * Feishu interactive card (schema 2.0) renderers for feishu-gateway.
 * Pure functions, zero external dependencies.
 */

const MAX_CARD_BYTES = 24 * 1024;

function fitText(text, maxChars) {
  const value = String(text ?? '').trim();
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 18))}\n\n…(内容过长已截断)`;
}

function buildCard({ title, subtitle, template = 'blue', elements }) {
  const card = {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: 'plain_text', content: fitText(title, 120) },
      ...(subtitle ? { subtitle: { tag: 'plain_text', content: fitText(subtitle, 120) } } : {}),
      template,
    },
    body: { elements },
  };
  const bytes = Buffer.byteLength(JSON.stringify(card), 'utf8');
  if (bytes <= MAX_CARD_BYTES) return card;

  // Fallback compact body if markdown content approaches Feishu's 30KB patch limit.
  const firstMd = elements.find((el) => el.tag === 'markdown');
  const trimmedElements = firstMd
    ? [{ tag: 'markdown', content: fitText(firstMd.content, 6000) }]
    : elements.slice(0, 6);
  return {
    ...card,
    body: { elements: trimmedElements },
  };
}

/**
 * Render a progress or terminal status card.
 */
export function renderStatusCard({ title, subtitle, template = 'blue', bodyMarkdown }) {
  return buildCard({
    title,
    subtitle,
    template,
    elements: [{ tag: 'markdown', content: fitText(bodyMarkdown || '', 12000) }],
  });
}

/**
 * Render a button-based clarification card (0-based integer answer_index).
 */
export function renderClarifyCard({
  cardId,
  title,
  subtitle,
  question,
  options,
  includeCancel = true,
  textFallbackHint = true,
}) {
  const elements = [
    { tag: 'markdown', content: fitText(question, 4000) },
    ...options.map((label, index) => ({
      tag: 'interactive_container',
      width: 'fill',
      has_border: true,
      border_color: index === 0 ? 'blue' : 'grey',
      corner_radius: '8px',
      padding: '8px 12px 8px 12px',
      behaviors: [{ type: 'callback', value: { cardId, choice: index } }],
      elements: [{ tag: 'div', text: { tag: 'plain_text', content: `${index + 1}. ${fitText(label, 180)}` } }],
    })),
  ];

  if (includeCancel) {
    elements.push({
      tag: 'interactive_container',
      width: 'fill',
      has_border: true,
      border_color: 'red',
      corner_radius: '8px',
      padding: '8px 12px 8px 12px',
      behaviors: [{ type: 'callback', value: { cardId, cancel: true } }],
      elements: [{ tag: 'div', text: { tag: 'plain_text', content: '取消本轮任务' } }],
    });
  }

  if (textFallbackHint) {
    elements.push({
      tag: 'markdown',
      content: `> 也可以直接回复数字 \`1\`-\`${options.length}\` 选择，或回复 \`取消\`。`,
    });
  }

  return buildCard({
    title,
    subtitle,
    template: 'blue',
    elements,
  });
}

/**
 * Render final execution summary card.
 */
export function renderFinalCard({
  title,
  subtitle,
  ok = true,
  routeLabel,
  summary,
  durationMs,
  usageLabel,
  error,
}) {
  const lines = [];
  if (routeLabel) lines.push(`**执行路径**：${routeLabel}`);
  if (Number.isFinite(durationMs)) lines.push(`**耗时**：${(durationMs / 1000).toFixed(1)}s`);
  if (usageLabel) lines.push(`**用量**：${usageLabel}`);
  if (error) {
    lines.push('', `**错误**：${fitText(error, 2000)}`);
  }
  if (summary) {
    lines.push('', fitText(summary, 11000));
  }
  return buildCard({
    title,
    subtitle,
    template: ok ? 'green' : 'red',
    elements: [{ tag: 'markdown', content: lines.join('\n') || (ok ? '已完成。' : '执行失败。') }],
  });
}
