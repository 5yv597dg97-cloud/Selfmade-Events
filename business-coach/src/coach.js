import Anthropic from '@anthropic-ai/sdk';
import { SYSTEM_PROMPT, profileBlock } from './prompt.js';

export const MODEL = process.env.COACH_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.COACH_EFFORT || 'high';
const MAX_CONTINUATIONS = 4;

// Keep the last N messages (user + coach) as context. Only text is replayed,
// never thinking blocks, so trimming old turns is always safe.
export const HISTORY_LIMIT = 40;

const TOOLS = [{ type: 'web_search_20260209', name: 'web_search', max_uses: 5 }];

export function buildSystem(profile) {
  const blocks = [{ type: 'text', text: SYSTEM_PROMPT }];
  if (profile) blocks.push({ type: 'text', text: profileBlock(profile) });
  blocks[blocks.length - 1].cache_control = { type: 'ephemeral' };
  return blocks;
}

export function textOf(content) {
  return content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

/**
 * Ask the coach. `history` is [{ role, content: string }], oldest first,
 * ending with the new user message. Returns the coach's reply as text.
 */
export async function ask({ history, profile, client = new Anthropic() }) {
  const messages = history.slice(-HISTORY_LIMIT).map((m) => ({ role: m.role, content: m.content }));
  if (messages[0]?.role !== 'user') messages.shift();

  let reply = '';
  for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: EFFORT },
      system: buildSystem(profile),
      tools: TOOLS,
      messages,
    });

    if (response.stop_reason === 'refusal') {
      return "I can't help with that one. Ask me about offers, leads, pricing, sales or growing the business.";
    }
    reply += textOf(response.content);
    // Web search can pause a long turn; resend as-is and the server carries on.
    if (response.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: response.content });
  }
  reply = reply.trim();
  return reply || "I didn't get an answer out. Try asking again.";
}
