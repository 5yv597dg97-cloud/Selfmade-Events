import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { handle, chunks } from '../src/session.js';
import { buildSystem, HISTORY_LIMIT } from '../src/coach.js';

function fakeClient(replies) {
  const calls = [];
  return {
    calls,
    beta: {
      messages: {
        create: async (params) => {
          calls.push(structuredClone(params));
          return replies.shift();
        },
      },
    },
  };
}
const reply = (text, stop_reason = 'end_turn') => ({
  stop_reason,
  content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }],
});
const tmpStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'coach-')));

test('answers, remembers the conversation and replays only text', async () => {
  const store = tmpStore();
  const client = fakeClient([reply('Raise your price.'), reply('By 30%.')]);
  assert.equal(await handle(store, 1, 'How do I make more?', { client }), 'Raise your price.');
  assert.equal(await handle(store, 1, 'By how much?', { client }), 'By 30%.');
  const second = client.calls[1];
  assert.equal(second.model, 'claude-opus-5-5');
  assert.equal(second.fallbacks, 'default');
  assert.deepEqual(second.messages, [
    { role: 'user', content: 'How do I make more?' },
    { role: 'assistant', content: 'Raise your price.' },
    { role: 'user', content: 'By how much?' },
  ]);
});

test('business profile goes into the system prompt and survives /new', async () => {
  const store = tmpStore();
  const client = fakeClient([reply('ok')]);
  await handle(store, 2, '/business Gym, £50/month, 120 members', { client });
  await handle(store, 2, 'hi', { client });
  await handle(store, 2, '/new', { client });
  assert.deepEqual(store.get(2).history, []);
  assert.match(store.get(2).profile, /120 members/);
  assert.match(client.calls[0].system.at(-1).text, /120 members/);
  assert.deepEqual(client.calls[0].system.at(-1).cache_control, { type: 'ephemeral' });
  assert.match(await handle(store, 2, '/business', { client }), /120 members/);
});

test('continues a paused web-search turn and joins the text', async () => {
  const store = tmpStore();
  const client = fakeClient([reply('Part one. ', 'pause_turn'), reply('Part two.')]);
  assert.equal(await handle(store, 3, 'What do competitors charge?', { client }), 'Part one. Part two.');
  assert.equal(client.calls[1].messages.at(-1).role, 'assistant');
});

test('refusals get a friendly reply', async () => {
  const client = fakeClient([{ stop_reason: 'refusal', content: [] }]);
  assert.match(await handle(tmpStore(), 4, 'x', { client }), /can't help/);
});

test('history is capped and always starts with the owner', async () => {
  const store = tmpStore();
  const history = Array.from({ length: HISTORY_LIMIT + 7 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
  store.save(5, { profile: '', history });
  const client = fakeClient([reply('ok')]);
  await handle(store, 5, 'next', { client });
  assert.equal(client.calls[0].messages[0].role, 'user');
  assert.ok(client.calls[0].messages.length <= HISTORY_LIMIT);
  assert.equal(store.get(5).history.length, HISTORY_LIMIT);
});

test('long replies are split for Telegram', () => {
  const text = 'line\n'.repeat(2000);
  const parts = chunks(text);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4000));
  assert.equal(parts.join('').replace(/\n/g, ''), text.replace(/\n/g, ''));
  assert.deepEqual(buildSystem('').length, 1);
});
