import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { findTrixies, trixieStats, trixieOutcome, trixieReturn } from '../src/trixie.js';

const events = JSON.parse(readFileSync(new URL('../fixtures/sample-odds.json', import.meta.url)));
const NOW = Date.parse('2026-10-14T12:00:00Z');
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

test('chances and returns for three 80% legs at fair odds', () => {
  const s = trixieStats([0.8, 0.8, 0.8].map((p) => ({ fairProb: p, odds: 1 / p })));
  close(s.pAll, 0.512);
  close(s.pTwo, 0.384);
  close(s.pNothing, 0.104);
  close(s.ev, 0, 1e-12); // fair legs make a fair trixie
  close(s.returnAll, 3 * 1.5625 + 1.953125);
});

test('value legs make a value trixie', () => {
  const s = trixieStats([{ fairProb: 0.8, odds: 1.3 }, { fairProb: 0.8, odds: 1.3 }, { fairProb: 0.8, odds: 1.3 }]);
  // Each leg +4%: each double +8.16%, the treble +12.49%.
  close(s.ev, (3 * 1.04 ** 2 + 1.04 ** 3) / 4 - 1);
});

test('finds the Paddy Power trixie in the sample', () => {
  const [t, ...rest] = findTrixies(events, loadConfig({}, {}), NOW);
  assert.equal(rest.length, 0);
  assert.equal(t.book, 'paddypower');
  assert.deepEqual(t.legs.map((l) => l.outcome), ['Jannik Sinner', 'Liverpool', 'Islam Makhachev']);
  assert.ok(t.legs.every((l) => l.fairProb >= 0.75 && l.odds * l.fairProb >= 1));
  assert.ok(t.ev >= 0.02);
  assert.equal(t.stake, 2);
  assert.ok(t.pAll + t.pTwo > 0.85, 'pays something most of the time');
  assert.deepEqual(findTrixies(events, loadConfig({}, { 'trixie-min-edge': 0.2 }), NOW), []);
});

test('settling a trixie', () => {
  const legs = (r) => r.map((result, i) => ({ odds: [1.2, 1.3, 1.5][i], result }));
  const stake = 2; // £0.50 a line
  assert.equal(trixieOutcome({ stake, legs: legs(['won', null, null]) }), null);
  assert.deepEqual(trixieOutcome({ stake, legs: legs(['lost', 'lost', null]) }), { status: 'lost', pnl: -2 });
  const all = trixieOutcome({ stake, legs: legs(['won', 'won', 'won']) });
  close(all.pnl, Math.round((0.5 * trixieReturn([1.2, 1.3, 1.5]) - 2) * 100) / 100);
  assert.equal(all.status, 'won');
  assert.deepEqual(trixieOutcome({ stake, legs: legs(['won', 'won', 'lost']) }), { status: 'part', pnl: -1.22 });
  assert.equal(trixieOutcome({ stake, legs: legs(['won', 'lost', 'void']) }).status, 'part'); // the 1.2 double pays as a single
});

import { findBankerTrixie, bankerSportOf, findDailyBankers } from '../src/trixie.js';

test('banker trixie: the three biggest football favourites at the best-priced bookmaker', () => {
  const friday = Date.parse('2026-10-16T08:00:00Z');
  const cfg = loadConfig({}, { 'max-stale-minutes': 1e6 });
  const b = findBankerTrixie(events, cfg, friday);
  assert.equal(b.book, 'paddypower');
  assert.deepEqual(b.legs.map((l) => l.outcome), ['Liverpool', 'Manchester City', 'Arsenal']);
  assert.ok(b.legs.every((l) => l.sport.startsWith('soccer_')), 'football only');
  assert.equal(b.stake, 2);
  assert.ok(b.pAll > 0.4 && b.pAll + b.pTwo > 0.8); // Arsenal are only 68% here; real weekends usually have stronger favourites
  // Only matches within 72 hours count.
  assert.equal(findBankerTrixie(events, { ...cfg, bankerWindowHours: 24 }, friday), null);
});

// A made-up NBA slate: three big favourites, one middling one, priced at two bookmakers.
function nbaSlate() {
  const F = '2026-11-30T09:00:00Z';
  const game = (id, fav, dog, pin, pp, wh, hours) => ({
    id, sport_key: 'basketball_nba', sport_title: 'NBA', commence_time: new Date(Date.parse(F) + hours * 3600e3).toISOString(),
    home_team: fav, away_team: dog, bookmakers: [
      { key: 'pinnacle', title: 'Pinnacle', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pin[0] }, { name: dog, price: pin[1] }] }] },
      { key: 'paddypower', title: 'Paddy Power', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pp[0] }, { name: dog, price: pp[1] }] }] },
      { key: 'williamhill', title: 'William Hill', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: wh[0] }, { name: dog, price: wh[1] }] }] },
    ],
  });
  return [
    game('g1', 'Boston Celtics', 'Washington Wizards', [1.12, 7.5], [1.11, 6.5], [1.12, 6.8], 10),
    game('g2', 'Oklahoma City Thunder', 'Utah Jazz', [1.15, 6.4], [1.13, 5.8], [1.15, 6.0], 20),
    game('g3', 'Cleveland Cavaliers', 'Charlotte Hornets', [1.22, 4.8], [1.20, 4.4], [1.22, 4.5], 30),
    game('g4', 'Denver Nuggets', 'Phoenix Suns', [1.65, 2.35], [1.62, 2.25], [1.63, 2.3], 40),
  ];
}
const NOW_NBA = Date.parse('2026-11-30T09:05:00Z');

test('a banker for another sport: its 3 biggest favourites, best bookmaker, others listed', () => {
  const cfg = loadConfig({}, { books: 'paddypower,williamhill' });
  const b = findBankerTrixie(nbaSlate(), cfg, NOW_NBA, 'nba');
  assert.equal(b.bankerSport, 'nba');
  assert.equal(b.tested, false);
  assert.deepEqual(b.legs.map((l) => l.outcome), ['Boston Celtics', 'Oklahoma City Thunder', 'Cleveland Cavaliers']);
  assert.equal(b.book, 'williamhill', 'William Hill prices these three better');
  assert.deepEqual(b.others.map((o) => [o.book, o.odds]), [['paddypower', [1.11, 1.13, 1.2]]]);
  assert.ok(b.others[0].ev < b.ev);
  assert.equal(findBankerTrixie(nbaSlate(), cfg, NOW_NBA, 'football'), null, 'no football in this slate');
});

test('untested sports need 70%+ legs, and poorly priced bankers are skipped', () => {
  const slate = nbaSlate().filter((g) => g.id !== 'g1'); // leaves only two 70%+ favourites
  assert.equal(findBankerTrixie(slate, loadConfig({}, { books: 'paddypower' }), NOW_NBA, 'nba'), null);
  const why = {};
  assert.equal(findBankerTrixie(nbaSlate(), loadConfig({}, { books: 'paddypower', 'banker-min-value': 0.05 }), NOW_NBA, 'nba', why), null);
  assert.match(why.reason, /below the 5% floor/);
  const few = {};
  findBankerTrixie(slate, loadConfig({}, { books: 'paddypower' }), NOW_NBA, 'nba', few);
  assert.match(few.reason, /only 2 favourites 70%\+ likely/);
  assert.equal(bankerSportOf('tennis_atp_paris_masters'), 'tennis');
  assert.equal(bankerSportOf('rugbyunion_six_nations'), 'rugby');
  assert.equal(bankerSportOf('cricket_test_match'), null);
});

test('daily bankers: up to the limit, 70%+ legs, no match twice, likeliest first', () => {
  // Six strong NBA favourites tonight make two bankers; a weaker game and a game tomorrow night are left out.
  const F = '2026-11-30T09:00:00Z';
  const game = (id, fav, pin, pp, hours) => ({
    id, sport_key: 'basketball_nba', sport_title: 'NBA', commence_time: new Date(Date.parse(F) + hours * 3600e3).toISOString(),
    home_team: fav, away_team: `${fav} opponents`, bookmakers: [
      { key: 'pinnacle', title: 'Pinnacle', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pin[0] }, { name: `${fav} opponents`, price: pin[1] }] }] },
      { key: 'paddypower', title: 'Paddy Power', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pp[0] }, { name: `${fav} opponents`, price: pp[1] }] }] },
    ],
  });
  const slate = [
    game('a', 'A', [1.10, 8.5], [1.09, 7.5], 5), game('b', 'B', [1.12, 7.5], [1.11, 6.5], 6), game('c', 'C', [1.15, 6.4], [1.14, 5.8], 7),
    game('d', 'D', [1.25, 4.3], [1.24, 4.0], 8), game('e', 'E', [1.28, 4.0], [1.27, 3.7], 9), game('f', 'F', [1.33, 3.5], [1.31, 3.3], 10),
    game('g', 'G', [1.90, 2.0], [1.85, 1.95], 11), game('late', 'Late', [1.05, 15], [1.04, 12], 30),
  ];
  const cfg = loadConfig({}, { books: 'paddypower' });
  const daily = findDailyBankers(slate, cfg, NOW_NBA);
  assert.equal(daily.length, 2);
  assert.deepEqual(daily.map((d) => d.legs.map((l) => l.eventId)), [['a', 'b', 'c'], ['d', 'e', 'f']]);
  assert.ok(daily.every((d) => d.daily && d.legs.every((l) => l.fairProb >= 0.7)));
  assert.ok(daily[0].pAll > daily[1].pAll, 'likeliest first');
  assert.equal(findDailyBankers(slate, cfg, NOW_NBA, { limit: 1 }).length, 1);
  assert.deepEqual(findDailyBankers(slate, cfg, NOW_NBA, { exclude: new Set(['a']) }).map((d) => d.legs.map((l) => l.eventId)), [['b', 'c', 'd']],
    'excluded matches are skipped');
});

test('daily bankers can mix sports when no single sport has 3 strong favourites', () => {
  const F = '2026-11-30T09:00:00Z';
  const game = (id, sport, fav, pin, pp, hours) => ({
    id, sport_key: sport, sport_title: sport, commence_time: new Date(Date.parse(F) + hours * 3600e3).toISOString(),
    home_team: fav, away_team: `${fav} opponents`, bookmakers: [
      { key: 'pinnacle', title: 'Pinnacle', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pin[0] }, { name: `${fav} opponents`, price: pin[1] }] }] },
      { key: 'paddypower', title: 'Paddy Power', last_update: F, markets: [{ key: 'h2h', last_update: F, outcomes: [{ name: fav, price: pp[0] }, { name: `${fav} opponents`, price: pp[1] }] }] },
    ],
  });
  const slate = [
    game('n1', 'basketball_nba', 'Celtics', [1.12, 7.5], [1.11, 6.5], 10),
    game('n2', 'basketball_nba', 'Thunder', [1.18, 5.5], [1.17, 5.0], 11),
    game('h1', 'icehockey_nhl', 'Panthers', [1.30, 3.9], [1.29, 3.6], 9),
    game('n3', 'basketball_nba', 'Nuggets', [1.80, 2.1], [1.75, 2.05], 12),
  ];
  const why = {};
  const [d, ...rest] = findDailyBankers(slate, loadConfig({}, { books: 'paddypower' }), NOW_NBA, { explain: why });
  assert.equal(rest.length, 0);
  assert.equal(d.bankerSport, 'mixed');
  assert.deepEqual(d.legs.map((l) => l.eventId), ['h1', 'n1', 'n2']);
  assert.match(why.reason, /1 possible/);
  const few = {};
  findDailyBankers(slate.slice(0, 2), loadConfig({}, { books: 'paddypower' }), NOW_NBA, { explain: few });
  assert.match(few.reason, /only 2 favourites 70%\+ likely across all sports/);
});
