// Trixies: three selections from different matches, staked as four bets (the
// three doubles and the treble). Any two winners return something. Legs come
// from the same pool as the singles (likely outcomes priced at least fair), so
// if every leg is good value, every line of the trixie is too.
import { createHash } from 'node:crypto';
import { scan } from './scanner.js';

const PAIRS = [[0, 1], [0, 2], [1, 2]];

/** Return per unit staked on each line, given each leg's settled odds (won: its price, void: 1, lost: 0). */
export const trixieReturn = (o) => PAIRS.reduce((a, [i, j]) => a + o[i] * o[j], 0) + o[0] * o[1] * o[2];

/** Chances and returns of a trixie from each leg's fair chance and price. */
export function trixieStats(legs) {
  let ev = 0; let pAll = 0; let pTwo = 0;
  for (let mask = 0; mask < 8; mask++) {
    const won = [0, 1, 2].map((i) => Boolean(mask & (1 << i)));
    const prob = legs.reduce((a, l, i) => a * (won[i] ? l.fairProb : 1 - l.fairProb), 1);
    ev += prob * trixieReturn(legs.map((l, i) => (won[i] ? l.odds : 0)));
    const wins = won.filter(Boolean).length;
    if (wins === 3) pAll += prob; else if (wins === 2) pTwo += prob;
  }
  const o = legs.map((l) => l.odds);
  return {
    pAll, pTwo, pNothing: 1 - pAll - pTwo,
    returnAll: trixieReturn(o), // in units, out of 4 staked
    returnTwo: PAIRS.map(([i, j]) => o[i] * o[j]), // whichever two win
    ev: ev / 4 - 1,
  };
}

export function findTrixies(events, cfg, now = Date.now()) {
  const found = [];
  for (const book of cfg.books) {
    const legs = scan(events, {
      ...cfg, books: [book], minProb: cfg.trixieLegMinProb, minEdge: cfg.trixieLegMinEdge,
      minOdds: 1.05, maxOdds: cfg.trixieLegMaxOdds, onePerEvent: true,
    }, now).filter((l) => !l.suspicious).sort((a, b) => b.ev - a.ev).slice(0, 8);
    for (let a = 0; a < legs.length; a++) for (let b = a + 1; b < legs.length; b++) for (let c = b + 1; c < legs.length; c++) {
      const trio = [legs[a], legs[b], legs[c]].sort((x, y) => x.commenceTime.localeCompare(y.commenceTime));
      const stats = trixieStats(trio);
      if (stats.ev < cfg.trixieMinEdge) continue;
      found.push({
        kind: 'trixie',
        id: `t${createHash('sha1').update(trio.map((l) => l.id).join('|')).digest('hex').slice(0, 7)}`,
        book, bookTitle: trio[0].bookTitle,
        legs: trio.map((l) => ({
          id: l.id, eventId: l.eventId, sport: l.sport, league: l.league, commenceTime: l.commenceTime,
          home: l.home, away: l.away, market: l.market, outcome: l.outcome, odds: l.odds, fairProb: l.fairProb, minPrice: l.minPrice,
        })),
        ...stats,
        odds: stats.returnAll / 4 + 0, // average return per unit if all win, for the record
        fairProb: stats.pAll,
        unit: cfg.trixieUnitStake,
        stake: Math.round(cfg.trixieUnitStake * 4 * 100) / 100,
        commenceTime: trio[0].commenceTime,
      });
    }
  }
  found.sort((x, y) => y.ev - x.ev);
  const used = new Set();
  return found.filter((t) => {
    if (t.legs.some((l) => used.has(l.eventId))) return false;
    t.legs.forEach((l) => used.add(l.eventId));
    return true;
  });
}

/** Settles a trixie from its legs' results; null while it could still go either way. */
export function trixieOutcome({ legs, stake }) {
  const lost = legs.filter((l) => l.result === 'lost').length;
  if (lost >= 2) return { status: 'lost', pnl: -stake };
  if (!legs.every((l) => l.result)) return null;
  const unit = stake / 4;
  const ret = trixieReturn(legs.map((l) => (l.result === 'won' ? l.odds : l.result === 'void' ? 1 : 0)));
  const pnl = Math.round((unit * ret - stake) * 100) / 100;
  return { status: pnl > 0 ? 'won' : ret === 0 ? 'lost' : 'part', pnl };
}

/** The sports that get their own weekly banker, in order of priority. Football is the one that was backtested. */
export const BANKER_SPORTS = {
  football: { prefix: 'soccer_', name: 'Football', tested: true },
  tennis: { prefix: 'tennis_', name: 'Tennis' },
  nba: { prefix: 'basketball_nba', name: 'NBA' },
  nfl: { prefix: 'americanfootball_nfl', name: 'NFL' },
  nhl: { prefix: 'icehockey_nhl', name: 'NHL' },
  mma: { prefix: 'mma_', name: 'MMA' },
  rugby: { prefix: 'rugby', name: 'Rugby' },
  mixed: { prefix: null, name: 'Multi-sport' }, // daily bankers whose legs span sports
};

export const bankerSportOf = (sportKey = '') =>
  Object.keys(BANKER_SPORTS).find((k) => BANKER_SPORTS[k].prefix && sportKey.startsWith(BANKER_SPORTS[k].prefix)) ?? null;

/** The banker sport for a set of legs: theirs if they share one, otherwise "mixed". */
export const bankerSportOfLegs = (legs) => {
  const sports = new Set(legs.map((l) => bankerSportOf(l.sport)));
  return sports.size === 1 ? [...sports][0] ?? 'football' : 'mixed';
};

/**
 * A weekly "banker trixie" for one sport: its three biggest favourites starting
 * within the window, at whichever of your bookmakers prices them best. Not a
 * value bet: for football, a backtest over 103 weeks found it paid something
 * back 96% of weeks and roughly broke even. Other sports are untested, so their
 * legs must each be at least `bankerLegMinProb` likely.
 */
export function findBankerTrixie(events, cfg, now = Date.now(), sport = 'football', explain = null) {
  const { prefix, tested } = BANKER_SPORTS[sport];
  const why = (reason) => { if (explain) explain.reason = reason; return null; };
  const minProb = tested ? 0 : cfg.bankerLegMinProb;
  const soon = events.filter((e) => e.sport_key?.startsWith(prefix)
    && Date.parse(e.commence_time) - now <= cfg.bankerWindowHours * 3600e3);
  if (!soon.length) return why('no matches in the next few days');
  let best = null;
  let mostLegs = 0;
  for (const book of cfg.books) {
    const prices = scan(soon, {
      ...cfg, books: [book], minProb: 0, minEdge: -1, minOdds: 1.01, maxOdds: 1000, onePerEvent: false,
    }, now).filter((l) => !l.suspicious && l.outcome !== 'Draw');
    // Each match's favourite, then the three strongest.
    const fav = new Map();
    for (const l of prices) if (!fav.has(l.eventId) || l.fairProb > fav.get(l.eventId).fairProb) fav.set(l.eventId, l);
    const trio = [...fav.values()].filter((l) => l.fairProb >= minProb).sort((a, b) => b.fairProb - a.fairProb).slice(0, 3);
    mostLegs = Math.max(mostLegs, trio.length);
    if (trio.length < 3) continue;
    const stats = trixieStats(trio);
    if (!best || stats.ev > best.ev) best = { book, trio, ...stats, prices };
  }
  if (!best) {
    return why(mostLegs
      ? `only ${mostLegs} favourite${mostLegs === 1 ? '' : 's'} ${minProb ? `${Math.round(minProb * 100)}%+ likely ` : ''}priced at your bookmakers (${soon.length} matches)`
      : `${soon.length} matches, but none priced at your bookmakers with a sharp price to compare`);
  }
  // Untested sports only: skip one priced too far below fair. Football keeps its backtested rules.
  if (!tested && best.ev < cfg.bankerMinValue) return why(`value ${(best.ev * 100).toFixed(1)}% is below the ${(cfg.bankerMinValue * 100).toFixed(0)}% floor`);
  return bankerPick(best, soon, cfg, now, { sport, tested: Boolean(tested) });
}

/** Builds a banker pick from a chosen trio, listing every other bookmaker's price on the same legs. */
function bankerPick(best, soon, cfg, now, { sport, tested, daily = false }) {
  const others = cfg.books.filter((b) => b !== best.book).map((book) => {
    const p = scan(soon, { ...cfg, books: [book], minProb: 0, minEdge: -1, minOdds: 1.01, maxOdds: 1000, onePerEvent: false }, now);
    const legs = best.trio.map((l) => p.find((x) => x.eventId === l.eventId && x.outcome === l.outcome));
    return legs.every(Boolean) ? { book, title: legs[0].bookTitle, odds: legs.map((x) => x.odds), ev: trixieStats(legs).ev } : null;
  }).filter(Boolean);
  const trio = [...best.trio].sort((x, y) => x.commenceTime.localeCompare(y.commenceTime));
  return {
    kind: 'trixie', banker: true, bankerSport: sport, tested, daily, others,
    id: `b${createHash('sha1').update(trio.map((l) => l.id).join('|')).digest('hex').slice(0, 7)}`,
    book: best.book, bookTitle: trio[0].bookTitle,
    legs: trio.map((l) => ({
      id: l.id, eventId: l.eventId, sport: l.sport, league: l.league, commenceTime: l.commenceTime,
      home: l.home, away: l.away, market: l.market, outcome: l.outcome, odds: l.odds, fairProb: l.fairProb,
    })),
    pAll: best.pAll, pTwo: best.pTwo, pNothing: best.pNothing, returnAll: best.returnAll, returnTwo: best.returnTwo, ev: best.ev,
    odds: best.returnAll / 4, fairProb: best.pAll,
    unit: cfg.bankerUnitStake, stake: Math.round(cfg.bankerUnitStake * 4 * 100) / 100,
    commenceTime: trio[0].commenceTime,
  };
}

/**
 * Daily bankers: up to `limit` trixies from matches in the next 24 hours, from
 * every banker sport pooled together (so 2 NBA favourites and 1 NHL favourite
 * can make one). Every leg is at least `bankerLegMinProb` likely and the
 * trixie no worse than `bankerMinValue`. No match appears twice; matches in
 * `exclude` are skipped. Likeliest to land first.
 */
export function findDailyBankers(events, cfg, now = Date.now(), { limit = cfg.bankersPerDay, exclude = new Set(), explain = null } = {}) {
  const sports = cfg.bankerSports.filter((s) => BANKER_SPORTS[s]?.prefix);
  const soon = events.filter((e) => sports.some((s) => e.sport_key?.startsWith(BANKER_SPORTS[s].prefix)) && !exclude.has(e.id)
    && Date.parse(e.commence_time) - now <= cfg.dailyBankerWindowHours * 3600e3);
  const candidates = [];
  let mostLegs = 0;
  let bestValue = -Infinity;
  for (const book of cfg.books) {
    const prices = scan(soon, {
      ...cfg, books: [book], minProb: 0, minEdge: -1, minOdds: 1.01, maxOdds: 1000, onePerEvent: false,
    }, now).filter((l) => !l.suspicious && l.outcome !== 'Draw');
    const fav = new Map();
    for (const l of prices) if (!fav.has(l.eventId) || l.fairProb > fav.get(l.eventId).fairProb) fav.set(l.eventId, l);
    const legs = [...fav.values()].filter((l) => l.fairProb >= cfg.bankerLegMinProb).sort((a, b) => b.fairProb - a.fairProb);
    mostLegs = Math.max(mostLegs, legs.length);
    for (let i = 0; i + 3 <= legs.length; i += 3) {
      const trio = legs.slice(i, i + 3);
      const stats = trixieStats(trio);
      bestValue = Math.max(bestValue, stats.ev);
      if (stats.ev >= cfg.bankerMinValue) candidates.push({ book, trio, ...stats });
    }
  }
  if (explain) {
    explain.reason = candidates.length
      ? `${candidates.length} possible, best value ${(bestValue * 100).toFixed(1)}%`
      : mostLegs < 3
        ? `only ${mostLegs} favourite${mostLegs === 1 ? '' : 's'} ${Math.round(cfg.bankerLegMinProb * 100)}%+ likely across all sports in the next ${cfg.dailyBankerWindowHours} hours`
        : `best value ${(bestValue * 100).toFixed(1)}% is below the ${(cfg.bankerMinValue * 100).toFixed(0)}% floor`;
  }
  // The best-priced version of each trio first, then never reuse a match.
  candidates.sort((a, b) => b.ev - a.ev);
  const used = new Set();
  const chosen = candidates.filter((best) => {
    if (best.trio.some((l) => used.has(l.eventId))) return false;
    best.trio.forEach((l) => used.add(l.eventId));
    return true;
  });
  chosen.sort((a, b) => b.pAll - a.pAll);
  return chosen.slice(0, limit).map((best) => bankerPick(best, soon, cfg, now, { sport: bankerSportOfLegs(best.trio), tested: false, daily: true }));
}
