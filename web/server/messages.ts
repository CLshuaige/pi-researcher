import {
  MAX_QUOTE_LENGTH,
  type CapabilitySelection,
  type ChatMessage,
  type MessageQuote,
} from '../shared/types.ts';
import { presentEntry, readSkillCatalog, readToolCatalog, type ToolEntry } from './tool-catalog.ts';

/** Accept catalog keys only. A message cannot register tools or enable unavailable entries. */
export async function parseCapabilities(
  root: string,
  value: unknown,
): Promise<CapabilitySelection | undefined> {
  if (value === undefined) return;
  const invalid = () =>
    Object.assign(new Error('选择的能力无效或不可用，请重新选择'), { status: 400 });
  if (!value || typeof value !== 'object') throw invalid();
  const { selected, removed } = value as Partial<CapabilitySelection>;
  if (!Array.isArray(selected) || !Array.isArray(removed)) throw invalid();
  const keys = [...selected, ...removed];
  if (!keys.length) return;
  if (new Set(keys).size !== keys.length) throw invalid();
  const [{ tools }, { skills }] = await Promise.all([
    readToolCatalog(root),
    readSkillCatalog(root),
  ]);
  const catalog = new Map<string, ToolEntry>([
    ...tools
      .filter((entry) => entry.category !== '研究流程')
      .map((entry) => [`tool:${entry.id}`, entry] as const),
    ...skills.map((entry) => [`skill:${entry.id}`, entry] as const),
  ]);
  for (const key of keys) {
    const entry = catalog.get(key);
    if (
      !entry?.added ||
      entry.scope === 'child' ||
      (selected.includes(key) && !presentEntry(root, entry).available)
    )
      throw invalid();
  }
  return { selected, removed };
}

export function parseQuote(value: unknown, messages: ChatMessage[]): MessageQuote | undefined {
  if (value === undefined || value === null) return undefined;
  const quote = value as Partial<MessageQuote>;
  if (
    typeof value !== 'object' ||
    typeof quote.messageId !== 'string' ||
    typeof quote.text !== 'string' ||
    !quote.text.trim() ||
    quote.text.length > MAX_QUOTE_LENGTH
  ) {
    throw Object.assign(new Error(`引用格式无效，最多引用 ${MAX_QUOTE_LENGTH} 字`), {
      status: 400,
    });
  }
  if (!messages.some((m) => m.id === quote.messageId && m.role === 'assistant')) {
    throw Object.assign(new Error('引用的智能体回答不存在于当前会话'), { status: 400 });
  }
  return { messageId: quote.messageId, text: quote.text };
}

export function parseQuotes(value: unknown, messages: ChatMessage[]): MessageQuote[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 10)
    throw Object.assign(new Error('引用格式无效'), { status: 400 });
  return value.map((v) => parseQuote(v, messages)).filter(Boolean) as MessageQuote[];
}

/** Keep UI text and quote metadata separate; compose them only at the Pi boundary. */
export function buildMessagePrompt(
  message: Pick<ChatMessage, 'text' | 'quote' | 'quotes' | 'attachments'>,
): string {
  const { text, quote, quotes, attachments = [] } = message;
  const allQuotes = quotes || (quote ? [quote] : []);
  const prompt = allQuotes.length
    ? '[引用上下文：用户选中的历史助手回答片段，仅作为本次讨论材料]\n' +
      JSON.stringify(allQuotes) +
      '\n\n[用户本次请求]\n' +
      text
    : text;
  return (
    prompt +
    (attachments.length
      ? '\n\n[用户附件]\n' +
        attachments.map((a) => `- ${a.path} (${a.name})`).join('\n') +
        '\n请按需通过工具读取附件。'
      : '')
  );
}
