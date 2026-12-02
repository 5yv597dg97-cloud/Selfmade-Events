import { ask, HISTORY_LIMIT } from './coach.js';

export const HELP = `I coach you on growing your business using Alex Hormozi's frameworks: offers, pricing, leads, sales, retention and scaling.

Ask me anything, e.g. "I run a cleaning company doing £8k a month, how do I get to £30k?"

Commands:
/business <description> - tell me about your business once (what you sell, price, customers, monthly revenue, leads, biggest problem). I'll use it in every answer.
/business - show what I know about your business
/new - start a fresh conversation (keeps your business description)
/help - this message`;

/**
 * Handle one message from the owner and return the reply text.
 * Shared by the Telegram bot and the terminal chat.
 */
export async function handle(store, chatId, text, { client } = {}) {
  const state = store.get(chatId);
  const trimmed = text.trim();
  const [command, ...rest] = trimmed.split(/\s+/);
  const cmd = command.toLowerCase().replace(/@\w+$/, '');

  if (cmd === '/start' || cmd === '/help') return HELP;

  if (cmd === '/new') {
    state.history = [];
    store.save(chatId, state);
    return 'Fresh start. What are we working on?';
  }

  if (cmd === '/business') {
    const description = trimmed.slice(command.length).trim();
    if (!description) {
      return state.profile
        ? `Here's what I know about your business:\n\n${state.profile}\n\nSend /business followed by a new description to replace it.`
        : 'I don\'t know your business yet. Send /business followed by: what you sell, your price, who buys, monthly revenue, how you get customers, and your biggest problem right now.';
    }
    state.profile = description.slice(0, 4000);
    store.save(chatId, state);
    return 'Got it. I\'ll use that in every answer. Now, what\'s the biggest thing holding you back?';
  }

  if (!trimmed) return HELP;

  const history = [...state.history, { role: 'user', content: trimmed }];
  const reply = await ask({ history, profile: state.profile, client });
  state.history = [...history, { role: 'assistant', content: reply }].slice(-HISTORY_LIMIT);
  store.save(chatId, state);
  return reply;
}

// Telegram caps messages at 4096 characters; split on line breaks where possible.
export function chunks(text, size = 4000) {
  const out = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest) out.push(rest);
  return out;
}
