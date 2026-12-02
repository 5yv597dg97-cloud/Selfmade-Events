#!/usr/bin/env node
// Telegram bot: long-polls for messages, answers allowed chats with the coach.
import { Store } from './store.js';
import { handle, chunks } from './session.js';

const TOKEN = process.env.TELEGRAM_COACH_TOKEN;
const ALLOWED = new Set(
  (process.env.TELEGRAM_COACH_CHAT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
);
if (!TOKEN) {
  console.error('Set TELEGRAM_COACH_TOKEN (from @BotFather).');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Set ANTHROPIC_API_KEY.');
  process.exit(1);
}

const api = async (method, body) => {
  const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`${method}: ${json.description}`);
  return json.result;
};

const store = new Store();
const busy = new Set();

async function onMessage(msg) {
  const chatId = String(msg.chat.id);
  const text = msg.text;
  if (!text) return;

  if (!ALLOWED.has(chatId)) {
    await api('sendMessage', {
      chat_id: chatId,
      text: `This coach is private. Your chat ID is ${chatId}. To use it, add that number to TELEGRAM_COACH_CHAT_IDS where the bot runs.`,
    });
    return;
  }
  if (busy.has(chatId)) {
    await api('sendMessage', { chat_id: chatId, text: 'Still thinking about your last message, one sec.' });
    return;
  }

  busy.add(chatId);
  const typing = setInterval(() => api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {}), 4500);
  api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
  try {
    const reply = await handle(store, chatId, text);
    for (const part of chunks(reply)) await api('sendMessage', { chat_id: chatId, text: part });
  } catch (err) {
    console.error(err);
    await api('sendMessage', { chat_id: chatId, text: 'Something went wrong on my side. Try again in a minute.' }).catch(() => {});
  } finally {
    clearInterval(typing);
    busy.delete(chatId);
  }
}

async function main() {
  await api('setMyCommands', {
    commands: [
      { command: 'business', description: 'Tell me about your business' },
      { command: 'new', description: 'Start a fresh conversation' },
      { command: 'help', description: 'How to use the coach' },
    ],
  }).catch((e) => console.error(e.message));

  let offset = 0;
  console.log('Coach bot running.');
  for (;;) {
    try {
      const updates = await api('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] });
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message) onMessage(u.message); // handled concurrently across chats
      }
    } catch (err) {
      console.error(err.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
