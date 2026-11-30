import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { openStore } from '../src/store.js';
import { runOnce, linkChat } from '../src/run.js';

const FIXTURE = new URL('../fixtures/sample-odds.json', import.meta.url).pathname;
const CHAT = '42';

function fakeBot() {
  const bot = {
    chatId: CHAT,
    sent: [],
    queue: [],
    removed: [],
    async send(text, opts = {}) { bot.sent.push({ text, ...opts }); return { message_id: bot.sent.length }; },
    async updates() { const u = bot.queue; bot.queue = []; return u; },
    async removeButtons(id) { bot.removed.push(id); },
    async answer() {},
  };
  return bot;
}

let nextUpdate = 1;
const tap = (data, chat = CHAT) => ({ update_id: nextUpdate++, callback_query: { id: 'cq', data, message: { message_id: 7, chat: { id: Number(chat) } } } });
const say = (text, chat = CHAT) => ({ update_id: nextUpdate++, message: { message_id: 8, text, chat: { id: Number(chat) } } });

test('a full week: picks, taps, commands, settling and the stop-loss', async () => {
  const cfg = loadConfig({}, {});
  const store = openStore(':memory:');
  const bot = fakeBot();
  const at = (iso) => new Date(iso);

  // Run 1: three picks go out with buttons, sized from £100.
  let r = await runOnce({ cfg, store, bot, now: at('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  assert.equal(r.sent, 3);
  const picks = bot.sent.filter((m) => m.buttons && !/double/.test(m.text));
  assert.equal(picks.length, 3);
  assert.match(picks[2].text, /⚽ <b>Liverpool to win/);
  assert.match(picks[0].text, /Jannik Sinner to win<\/b> @ <b>1\.18/);
  assert.match(picks[0].text, /Stake <b>£2\.00/);
  assert.match(picks[0].text, /Still worth it at <b>1\.16<\/b> or better/);
  const [sinner, makhachev] = picks.slice(0, 2).map((m) => m.buttons[0][0].callback_data.split(':')[1]);
  assert.match(bot.sent.at(-1).text, /Bankroll <b>£100\.00/);

  // Run 2: tap Placed on one, log the other at a different price; a stranger is ignored.
  bot.sent = [];
  bot.queue = [tap(`place:${sinner}`), say(`/placed ${makhachev} 1.29 1.5`), say('/report', '999'), tap(`place:${sinner}`, '999')];
  r = await runOnce({ cfg, store, bot, now: at('2026-10-14T12:05:00Z'), fixture: FIXTURE });
  assert.equal(r.sent, 0, 'picks are only sent once');
  const bets = store.open();
  assert.deepEqual(bets.map((b) => [b.outcome, b.odds, b.stake]), [['Jannik Sinner', 1.18, 2], ['Islam Makhachev', 1.29, 1.5]]);
  assert.equal(store.pick(sinner).status, 'placed');
  assert.ok(bot.sent.some((m) => /Logged bet 1/.test(m.text)));
  assert.ok(bets.every((b) => b.close_prob != null), 'latest sharp price recorded for CLV');
  assert.equal(store.getMeta('telegram_offset'), String(nextUpdate));

  // Run 3: Sinner's match finished; Makhachev's has no score yet.
  const dir = mkdtempSync(join(tmpdir(), 'edge-'));
  const scores = join(dir, 'scores.json');
  writeFileSync(scores, JSON.stringify([{ id: 'evt_sinner', completed: true, scores: [{ name: 'Jannik Sinner', score: '2' }, { name: 'Hugo Gaston', score: '1' }] }]));
  bot.sent = [];
  r = await runOnce({ cfg, store, bot, now: at('2026-10-15T18:00:00Z'), fixture: FIXTURE, scoresFile: scores });
  assert.equal(r.settled, 1);
  assert.ok(bot.sent.some((m) => /✅ Bet 1 won/.test(m.text)));
  assert.equal(r.bankroll, 100.36);

  // A big loss takes the bankroll under £70: betting pauses until /resume.
  bot.queue = [say(`/placed ${sinner} 1.18 40`), say('/result 2 lost'), say('/result 3 lost')];
  bot.sent = [];
  r = await runOnce({ cfg, store, bot, now: at('2026-10-14T12:10:00Z'), fixture: FIXTURE });
  assert.ok(bot.sent.some((m) => /already logged/.test(m.text)), 'a placed pick can\'t be logged twice');
  bot.queue = [say('/result 2 lost')];
  bot.sent = [];
  r = await runOnce({ cfg, store, bot, now: at('2026-10-14T12:10:00Z'), fixture: FIXTURE });
  assert.ok(bot.sent.some((m) => /already settled/.test(m.text)));

  store.settle(1, { status: 'lost', pnl: -32 }); // pretend a heavy loss
  bot.sent = [];
  r = await runOnce({ cfg, store, bot, now: at('2026-10-14T12:10:00Z'), fixture: FIXTURE });
  assert.equal(r.paused, true, JSON.stringify({ r, bets: store.all().map((b) => [b.id, b.status, b.pnl]) }));
  assert.equal(r.sent, 0);
  assert.match(bot.sent.at(-1).text, /Paused/);

  bot.queue = [say('/resume')];
  bot.sent = [];
  r = await runOnce({ cfg, store, bot, now: at('2026-10-14T12:10:00Z'), fixture: FIXTURE });
  assert.equal(r.paused, false);
  assert.ok(bot.sent.some((m) => /New stop-loss: £46\.55/.test(m.text)));
  store.close();
});

test('unknown commands get the help text', async () => {
  const store = openStore(':memory:');
  const bot = fakeBot();
  bot.queue = [say('hello')];
  await runOnce({ cfg: loadConfig({}, {}), store, bot, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  assert.match(bot.sent[0].text, /Commands/);
  store.close();
});

test('no more than 5 picks a day; the rest wait', async () => {
  const cfg = loadConfig({}, { 'max-picks-per-day': 2 });
  const store = openStore(':memory:');
  const bot = fakeBot();
  let r = await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  assert.equal(r.sent, 2);
  assert.match(bot.sent.at(-1).text, /1 more pick held back by your 2-a-day limit/);
  r = await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:05:00Z'), fixture: FIXTURE });
  assert.equal(r.sent, 0, 'still the same UK day');
  // Just after midnight UK time (23:05 UTC in BST) it's a new day.
  r = await runOnce({ cfg: { ...cfg, maxStaleMinutes: 1e6 }, store, bot, now: new Date('2026-10-14T23:05:00Z'), fixture: FIXTURE });
  assert.equal(r.sent, 1);
  assert.equal(loadConfig({}, {}).maxPicksPerDay, 5);
  store.close();
});

test('warns once about a bookmaker that never appears in the data', async () => {
  const cfg = loadConfig({}, { books: 'paddypower,betfred' });
  const store = openStore(':memory:');
  const bot = fakeBot();
  await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  assert.match(bot.sent.at(-1).text, /No prices found from: betfred/);
  await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:05:00Z'), fixture: FIXTURE });
  assert.doesNotMatch(bot.sent.at(-1).text, /betfred/);
  store.close();
});

test('links the first private chat when no chat ID is set', async () => {
  const store = openStore(':memory:');
  const api = { updates: async () => [{ update_id: 1, message: { text: 'hi', chat: { id: 1234, type: 'private' } } }] };
  assert.deepEqual(await linkChat(store, api), { chatId: '1234', isNew: true });
  const other = { updates: async () => [{ update_id: 2, message: { text: 'hi', chat: { id: 999, type: 'private' } } }] };
  assert.deepEqual(await linkChat(store, other), { chatId: '1234', isNew: false }, 'a stranger can\'t take over later');
  await assert.rejects(linkChat(openStore(':memory:'), { updates: async () => [] }), /send it any message/);
  store.close();
});

test('fun doubles: found, sent, placed, settled, and kept out of the win rate', async () => {
  const cfg = loadConfig({}, {});
  const store = openStore(':memory:');
  const bot = fakeBot();
  let r = await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  assert.equal(r.doublesSent, 2, 'one value double, then one scoreline double');
  const msg = bot.sent.find((m) => /Fun double/.test(m.text));
  assert.match(bot.sent.find((m) => /Scoreline double/.test(m.text)).text, /Manchester City 1-0 Wolverhampton Wanderers.*only at 10\.68 or better/s);
  assert.match(msg.text, /@ <b>66\.3<\/b> \(65\/1\) with Paddy Power/);
  assert.match(msg.text, /Arthur Fils to win @ 5\.1/);
  assert.match(msg.text, /Wolverhampton Wanderers to win @ 13/);
  assert.match(msg.text, /Stake <b>£0\.20<\/b> to win £13\.06/);
  const id = msg.buttons[0][0].callback_data.split(':')[1];

  // Placed by button; not sent again on the next run.
  bot.queue = [tap(`place:${id}`)];
  bot.sent = [];
  r = await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:05:00Z'), fixture: FIXTURE });
  assert.equal(r.doublesSent, 0);
  assert.ok(bot.sent.some((m) => /Logged double D1 @ 66\.3, £0\.20/.test(m.text)));

  // Fils wins Thursday; the double stays open until Wolves play.
  const dir = mkdtempSync(join(tmpdir(), 'edge-'));
  const scores = join(dir, 'scores.json');
  const fils = { id: 'evt_alc_fil', completed: true, scores: [{ name: 'Carlos Alcaraz', score: '1' }, { name: 'Arthur Fils', score: '2' }] };
  writeFileSync(scores, JSON.stringify([fils]));
  r = await runOnce({ cfg, store, bot, now: new Date('2026-10-15T22:00:00Z'), fixture: FIXTURE, scoresFile: scores });
  assert.equal(store.getDouble(1).legs[0].result, 'won');
  assert.equal(store.getDouble(1).status, 'open');

  // Wolves win at the Etihad: the double lands.
  writeFileSync(scores, JSON.stringify([fils, { id: 'evt_mci_wol', completed: true, scores: [{ name: 'Manchester City', score: '0' }, { name: 'Wolverhampton Wanderers', score: '1' }] }]));
  bot.sent = [];
  r = await runOnce({ cfg, store, bot, now: new Date('2026-10-17T20:00:00Z'), fixture: FIXTURE, scoresFile: scores });
  assert.ok(bot.sent.some((m) => /🎉 Double D1 won.*£13\.06/.test(m.text)));
  assert.equal(store.bankroll(100), 113.06);
  assert.match(bot.sent.at(-1).text, /Fun doubles: 1 placed, 1 won, 0 lost · £13\.06/);
  assert.doesNotMatch(bot.sent.at(-1).text, /Won \d+ of/, 'no singles win rate yet');
  store.close();
});

test('at most 5 doubles a week, and /result settles one by hand', async () => {
  const cfg = loadConfig({}, { 'doubles-per-week': 0 });
  const store = openStore(':memory:');
  const bot = fakeBot();
  const r = await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  assert.equal(r.doublesSent, 0);
  store.close();

  const s2 = openStore(':memory:');
  const b2 = fakeBot();
  await runOnce({ cfg: loadConfig({}, {}), store: s2, bot: b2, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  const id = b2.sent.find((m) => /Fun double/.test(m.text)).buttons[0][0].callback_data.split(':')[1];
  b2.queue = [tap(`place:${id}`), say('/result D1 lost'), say('/bets')];
  b2.sent = [];
  await runOnce({ cfg: loadConfig({}, {}), store: s2, bot: b2, now: new Date('2026-10-14T12:05:00Z'), fixture: FIXTURE });
  assert.ok(b2.sent.some((m) => /Double D1: lost -£0\.20/.test(m.text)));
  assert.equal(s2.bankroll(100), 99.8);
  s2.close();
});

test('a scoreline double settles on the exact score', async () => {
  const cfg = loadConfig({}, { 'max-picks-per-day': 0 });
  const store = openStore(':memory:');
  const bot = fakeBot();
  await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  const id = bot.sent.find((m) => /Scoreline double/.test(m.text)).buttons[0][0].callback_data.split(':')[1];
  bot.queue = [say(`/placed ${id} 120`)];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:05:00Z'), fixture: FIXTURE });
  const [d] = store.openDoubles();
  assert.equal(d.odds, 120);

  const dir = mkdtempSync(join(tmpdir(), 'edge-'));
  const scores = join(dir, 'scores.json');
  writeFileSync(scores, JSON.stringify([
    { id: 'evt_mci_wol', completed: true, scores: [{ name: 'Manchester City', score: '1' }, { name: 'Wolverhampton Wanderers', score: '0' }] },
    { id: 'evt_ars_eve', completed: true, scores: [{ name: 'Arsenal', score: '2' }, { name: 'Everton', score: '0' }] },
  ]));
  bot.sent = [];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-18T20:00:00Z'), fixture: FIXTURE, scoresFile: scores });
  assert.equal(store.getDouble(d.id).status, 'lost', 'Arsenal won 2-0, not 1-0');
  assert.deepEqual(store.getDouble(d.id).legs.map((l) => l.result), ['won', 'lost']);
  store.close();
});

test('trixies: sent with the chances, placed, settled leg by leg', async () => {
  const cfg = loadConfig({}, {});
  const store = openStore(':memory:');
  const bot = fakeBot();
  const r = await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:00:00Z'), fixture: FIXTURE });
  assert.equal(r.trixiesSent, 1);
  const msg = bot.sent.find((m) => /Trixie/.test(m.text));
  assert.match(msg.text, /Jannik Sinner to win<\/b> @ 1\.18/);
  assert.match(msg.text, /Stake <b>£0\.50 × 4 = £2\.00<\/b>/);
  assert.match(msg.text, /Returns something 9\d% of the time/);
  const id = msg.buttons[0][0].callback_data.split(':')[1];

  bot.queue = [tap(`place:${id}`)];
  bot.sent = [];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:05:00Z'), fixture: FIXTURE });
  assert.ok(bot.sent.some((m) => /Logged trixie D1: £0\.50 × 4 = £2\.00/.test(m.text)));

  // Sinner and Liverpool win, Makhachev loses: the Sinner/Liverpool double pays.
  bot.queue = [say('/leg D1 1 won'), say('/leg D1 2 won'), say('/leg D1 3 lost'), say('/report')];
  bot.sent = [];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-14T12:10:00Z'), fixture: FIXTURE });
  const d = store.getDouble(1);
  assert.equal(d.status, 'part');
  assert.equal(d.pnl, Math.round((0.5 * 1.18 * 1.27 - 2) * 100) / 100);
  assert.ok(bot.sent.some((m) => /Trixies: 1 placed, 1 paid out/.test(m.text)));
  store.close();
});

test('the banker trixie goes out once a week, from Friday', async () => {
  const cfg = loadConfig({}, { 'max-stale-minutes': 1e6 });
  const store = openStore(':memory:');
  const bot = fakeBot();
  await runOnce({ cfg, store, bot, now: new Date('2026-10-15T08:00:00Z'), fixture: FIXTURE }); // Thursday
  assert.ok(!bot.sent.some((m) => /banker trixie/i.test(m.text)));
  await runOnce({ cfg, store, bot, now: new Date('2026-10-16T08:00:00Z'), fixture: FIXTURE }); // Friday
  const msg = bot.sent.find((m) => /banker trixie/i.test(m.text));
  assert.match(msg.text, /with Paddy Power/);
  assert.match(msg.text, /Liverpool to win/);
  assert.match(msg.text, /96% of the time/);
  bot.sent = [];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-16T16:00:00Z'), fixture: FIXTURE }); // Friday evening
  assert.ok(!bot.sent.some((m) => /banker trixie/i.test(m.text)), 'only once a week');
  const id = msg.buttons[0][0].callback_data.split(':')[1];
  bot.queue = [tap(`place:${id}`)];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-16T16:05:00Z'), fixture: FIXTURE });
  assert.ok(bot.sent.some((m) => /Logged banker trixie D\d+/.test(m.text)));
  store.close();
});

test('daily bankers across sports alongside the Friday football one, capped per day, with a scorecard', async () => {
  const events = JSON.parse(readFileSync(FIXTURE));
  // Add an NBA slate that runs alongside the sample football.
  const F = '2026-10-14T11:58:00Z';
  const game = (id, fav, dog, pin, pp, hour) => ({
    id, sport_key: 'basketball_nba', sport_title: 'NBA', commence_time: `2026-10-16T${hour}:00:00Z`, home_team: fav, away_team: dog,
    bookmakers: [
      { key: 'pinnacle', title: 'Pinnacle', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pin[0] }, { name: dog, price: pin[1] }] }] },
      { key: 'paddypower', title: 'Paddy Power', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pp[0] }, { name: dog, price: pp[1] }] }] },
    ],
  });
  // Three games tonight, all within the next 24 hours.
  events.push(game('n1', 'Boston Celtics', 'Washington Wizards', [1.12, 7.5], [1.11, 6.5], 18),
    game('n2', 'Oklahoma City Thunder', 'Utah Jazz', [1.15, 6.4], [1.14, 5.8], 20),
    game('n3', 'Cleveland Cavaliers', 'Charlotte Hornets', [1.22, 4.8], [1.21, 4.4], 22));
  const dir = mkdtempSync(join(tmpdir(), 'edge-'));
  const file = join(dir, 'odds.json');
  writeFileSync(file, JSON.stringify(events));

  const cfg = loadConfig({}, { books: 'paddypower', 'max-stale-minutes': 1e6 });
  const store = openStore(':memory:');
  const bot = fakeBot();
  await runOnce({ cfg, store, bot, now: new Date('2026-10-16T08:00:00Z'), fixture: file }); // Friday
  const bankers = bot.sent.filter((m) => /banker trixie/i.test(m.text));
  assert.deepEqual(bankers.map((m) => m.text.match(/<b>(\w+) banker trixie/)[1]), ['Football', 'NBA']);
  assert.match(bankers[1].text, /<b>NBA banker trixie<\/b>.*3 strong favourites in the next 24 hours/);
  assert.match(bankers[1].text, /Daily bankers haven't been tested/);

  // Place the NBA banker; Boston and OKC win, Cleveland loses.
  const id = bankers[1].buttons[0][0].callback_data.split(':')[1];
  bot.queue = [tap(`place:${id}`)];
  bot.sent = [];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-16T08:05:00Z'), fixture: file });
  assert.ok(!bot.sent.some((m) => /<b>\w+ banker trixie/.test(m.text)), 'no match is used twice');
  const d = store.openDoubles().find((x) => x.pick_id === id);
  bot.queue = [say(`/leg D${d.id} 1 won`), say(`/leg D${d.id} 2 won`), say(`/leg D${d.id} 3 lost`), say('/report')];
  bot.sent = [];
  await runOnce({ cfg, store, bot, now: new Date('2026-10-16T08:10:00Z'), fixture: file });
  assert.ok(bot.sent.some((m) => /🏦 NBA bankers: 1 placed, 1 of 1 settled paid out/.test(m.text)));

  // The daily limit counts all sports together.
  const capped = openStore(':memory:');
  const b2 = fakeBot();
  await runOnce({ cfg: { ...cfg, bankersPerDay: 1 }, store: capped, bot: b2, now: new Date('2026-10-16T08:00:00Z'), fixture: file });
  assert.equal(b2.sent.filter((m) => /banker trixie/i.test(m.text)).length, 1);
  store.close(); capped.close();
});
