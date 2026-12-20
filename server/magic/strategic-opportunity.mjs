/**
 * Strategic opportunities: board changes that can change how Steve wins (environment 52, 2026-12-20).
 *
 * In game 2026-12-20_01-33-36 every planning call from round 7 on was a scheduled review at the start of the Mage's
 * turn, with Steve tapped out; none came on the turns where Hearthhull's engine came together. A review is now also
 * called, once per turn, when one of these happens:
 *   - commander:   a commander (his or the opponent's) enters or leaves the battlefield;
 *   - threshold:   a permanent of his crosses a printed threshold (STATION N+, LEVEL N+, "N or more ... cards in your
 *                  graveyard");
 *   - interaction: a permanent of his enters that feeds, or is fed by, one already there (a sacrifice outlet and a
 *                  "whenever you sacrifice", land recursion and landfall);
 *   - discovery:   his own move's reasoning named another permanent of his, and the move changed the board (from the
 *                  planner digest), when the current strategy doesn't already name those cards.
 * Ordinary novelty (a mana rock's first activation) is none of these. Each opportunity is reported once (by key) and
 * they are coalesced: several in one turn make one review. A review may keep the strategy as it is.
 */

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
const num = w => (/^\d+$/u.test(w) ? Number(w) : WORDS[String(w).toLowerCase()] ?? null);
const plain = t => String(t || '').replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim();
const isCommanderCard = c => (c?.rules || []).some(r => /^Commander\b/u.test(String(r)));
const rulesText = c => (c?.rules || []).map(plain).join(' / ');
const counterOf = (c, name) => {
  const counters = c?.counters;
  if (!counters) return 0;
  if (Array.isArray(counters)) return counters.find(x => String(x.name).toLowerCase() === name)?.count ?? 0;
  return counters[name] ?? 0;
};

/** Printed thresholds on a card: [{ label, need, measure(card, player) }]. */
export function thresholds(card) {
  const out = [];
  for (const line of card?.rules || []) {
    const text = plain(line);
    const station = /^(STATION|LEVEL)\s*(\d+)\+\s*:?\s*(.*)$/iu.exec(text);
    if (station) {
      const counter = station[1].toLowerCase() === 'station' ? 'charge' : 'level';
      out.push({ label: `${station[1].toUpperCase()} ${station[2]}+`, need: Number(station[2]), unlocks: station[3].replace(/:\s*/gu, ', ').slice(0, 160),
        measure: c => counterOf(c, counter), unit: `${counter} counters` });
    }
    for (const m of text.matchAll(/\b(\w+) or more (land )?cards? (?:are )?in your graveyard/giu)) {
      const need = num(m[1]);
      if (!need) continue;
      const lands = Boolean(m[2]);
      out.push({ label: `${need}+ ${lands ? 'land ' : ''}cards in your graveyard`, need, unlocks: text.slice(0, 160), graveyard: true,
        measure: (c, player, isLand) => (player?.graveyard || []).filter(g => !lands || isLand(g)).length, unit: lands ? 'land cards in graveyard' : 'cards in graveyard' });
    }
  }
  return out;
}

// What a permanent does (producer) and what it waits for (consumer), for "interaction" opportunities.
const LINKS = [
  { id: 'sacrifice', produce: /\bsacrifice (?:a|an|another|one or more)\b/iu, consume: /\bwhenever you sacrifice\b/iu, say: 'sacrifices' },
  { id: 'land_enters', produce: /play lands? from your graveyard|play an additional land|additional land this turn|put (?:a|up to \w+) land cards? .*onto the battlefield/iu,
    consume: /\blandfall\b|whenever a land (?:you control )?enters/iu, say: 'extra land entries' },
  { id: 'lands_to_graveyard', produce: /\bsacrifice a land\b|discard (?:a|one or more) land|\bmill\b/iu,
    consume: /lands? from your graveyard|land cards? (?:are )?in your graveyard|land cards? from (?:a|your) graveyard/iu, say: 'lands put into the graveyard' },
  { id: 'counters', produce: /put (?:a|an|\w+) \+1\/\+1 counters?/iu, consume: /whenever .* \+1\/\+1 counters? (?:is|are) put/iu, say: '+1/+1 counters' },
];

const URGENT = new Set(['commander', 'threshold']);
const isToken = name => /\btoken\b/iu.test(String(name || ''));

export function createOpportunityWatch({ isLand = () => false } = {}) {
  const seen = new Set();
  let pending = [];
  let last = null;
  let reviewedTurn = 0;
  let landNames = new Set();

  const add = item => {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    pending.push(item);
  };

  function observe(board) {
    if (!Array.isArray(board)) return;
    if (!last) { last = structuredClone(board); return; }
    for (const now of board) {
      const was = last.find(p => p.name === now.name);
      if (!was) continue;
      const who = now.is_you ? 'your' : `${now.name}'s`;
      const before = new Map((was.battlefield || []).map(c => [c.id, c]));
      const after = new Map((now.battlefield || []).map(c => [c.id, c]));
      for (const [id, c] of after) if (!before.has(id) && isCommanderCard(c)) {
        add({ kind: 'commander', key: `commander:enter:${id}:${now.name}`, text: `${who} commander ${c.name} entered the battlefield: ${rulesText(c).slice(0, 220)}` });
      }
      for (const [id, c] of before) if (!after.has(id) && isCommanderCard(c)) {
        add({ kind: 'commander', key: `commander:leave:${id}:${now.name}:${seen.size}`, text: `${who} commander ${c.name} left the battlefield.` });
      }
      if (!now.is_you) continue;
      // Thresholds on his permanents, counted before and after.
      for (const [id, c] of after) {
        const prev = before.get(id);
        for (const t of thresholds(c)) {
          // A graveyard count is the deck's, not the card's: a card (or token copy) entering past it is not news.
          if (t.graveyard && !prev) continue;
          const then = prev ? t.measure(prev, was, isLand) : 0;
          const nowCount = t.measure(c, now, isLand);
          if (then < t.need && nowCount >= t.need) {
            add({ kind: 'threshold', key: t.graveyard ? `threshold:${c.name}:${t.label}` : `threshold:${id}:${t.label}`, text: `${c.name} reached ${t.label} (${t.unit} ${then} → ${nowCount})${t.unlocks ? `: ${t.unlocks}` : ''}` });
          }
        }
      }
      for (const c of [...after.values(), ...(now.graveyard || [])]) if (typeof c === 'object' && isLand(c)) landNames.add(c.name);
      // A new permanent that feeds, or is fed by, one already there: one line per card that entered.
      const others = [...after.values()].filter(c => before.has(c.id) && !isLand(c) && !isToken(c.name));
      for (const [id, c] of after) {
        if (before.has(id) || isLand(c) || isToken(c.name)) continue;
        const text = rulesText(c);
        const links = [];
        const keys = [];
        for (const link of LINKS) for (const other of others) {
          if (other.name === c.name) continue;
          const otherText = rulesText(other);
          const feeds = link.produce.test(text) && link.consume.test(otherText);
          const fed = link.consume.test(text) && link.produce.test(otherText);
          if (!feeds && !fed) continue;
          const key = `interaction:${link.id}:${[c.name, other.name].sort().join('|')}`;
          if (seen.has(key)) continue;
          keys.push(key);
          links.push(feeds ? `its ${link.say} feed ${other.name}` : `${other.name}'s ${link.say} feed it`);
        }
        if (!links.length) continue;
        keys.forEach(k => seen.add(k));
        add({ kind: 'interaction', key: `interaction-card:${id}`, text: `${c.name} entered: ${links.slice(0, 3).join('; ')}.` });
      }
    }
    last = structuredClone(board);
  }

  /** A move of his whose reasoning named other permanents of his and that changed the board (planner-digest.mjs). */
  function discovery({ n, card, mentions, why, changes }, strategyText = '') {
    // Lands and tokens are what engines spend, not engine pieces.
    const names = [card, ...mentions].filter(name => name && !isToken(name) && !landNames.has(name) && !/^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/u.test(name));
    if (names.length < 2) return;
    const known = String(strategyText || '').toLowerCase();
    if (names.every(name => known.includes(String(name).split(',')[0].toLowerCase()))) return;
    add({ kind: 'discovery', key: `discovery:${[...names].sort().join('|')}`,
      text: `Your move at #${n} used ${names.join(' with ')} (your reasoning: "${plain(why).slice(0, 160)}"); observed: ${changes.slice(0, 4).join('; ')}` });
  }

  return {
    observe,
    discovery,
    pending: () => [...pending],
    /** What may call a review now: commander and threshold events always; the rest once per turn. */
    due: turn => (pending.some(o => URGENT.has(o.kind)) || turn > reviewedTurn ? [...pending] : []),
    /** A planning call completed: what it was shown is done; an opportunity review spends this turn's. */
    reviewed: (turn, { opportunity = false } = {}) => { pending = []; if (opportunity) reviewedTurn = turn; },
  };
}

/** The planning prompt's account of why a strategic review was called. */
export function opportunityText(items) {
  if (!items?.length) return '';
  return [
    'Something changed that may change how you can win. Judge whether your strategy still fits; a review can conclude that it does (send keep with a reason).',
    ...items.map(o => `- [${o.kind}] ${o.text}`),
  ].join('\n');
}
