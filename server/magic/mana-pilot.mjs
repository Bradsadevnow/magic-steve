// Pilot diagnostics (Workshop Stage 5, 2026-12-19): what Steve's current harness can do with a deck's mana sources.
// Brad: "These are limits of Steve's current harness, not flaws in the deck." This is an engineering diagnostic for
// Brad only. It never enters the Brew prompt, deck knowledge extraction, legality, the card pool or swap admission, and
// mana.mjs (Deck and Odds) does not import it, so a harness change can't move those numbers.
import { cardByName } from './catalog.mjs';
import { ABILITY_ORDER_VERIFIED, manaAbilities } from './mana-payment.mjs';
import { ENV_VERSION } from './decide.mjs';
import { readSource } from './mana.mjs';

export const PILOT_NOTE = 'These are limits of Steve\'s current harness, not flaws in the deck.';
export const PILOT_STATUS = {
  supported: 'Strict supported',
  unsupported: 'Strict unsupported',
  conditional: 'Conditional',
  none: 'Not applicable',
  unknown: 'Unknown',
};

const front = value => String(value ?? '').split(' // ')[0];

/**
 * The catalog's text as XMage would likely show it at runtime: reminder parentheses removed, and "Add {B} or {G}"
 * split into one ability per color (a recorded Blood Crypt reads "{T}: Add {B}." and "{T}: Add {R}."). This is an
 * inference from catalog text, not an observation, and the result says so.
 */
export function runtimeRules(card) {
  return front(card?.text).split('\n').map(line => line.trim().replace(/^\((.*)\)$/u, '$1')).filter(Boolean).flatMap(line => {
    const split = /^(\{T\}):\s*Add ((?:\{[WUBRGC]\}(?:,\s*|\s+or\s+|,\s*or\s+)?)+)\.?$/u.exec(line);
    if (!split || !/\bor\b/u.test(split[2])) return [line];
    return [...split[2].matchAll(/\{([WUBRGC])\}/gu)].map(m => `${split[1]}: Add {${m[1]}}.`);
  });
}

const CONDITIONAL = /under a condition|depends on the board|varies/u;

/** One card's status for strict payment, with the reason and whether it was observed or inferred. */
export function pilotStatus(card, { orderVerified = ABILITY_ORDER_VERIFIED, observed = null, identity = '' } = {}) {
  if (!card) return { status: 'unknown', reason: 'not in the card catalog', evidence: 'none' };
  const rules = observed ?? runtimeRules(card);
  const evidence = observed ? 'observed in XMage' : 'inferred from catalog text';
  const abilities = manaAbilities({ rules });
  if (!abilities.length) {
    const source = readSource(card, { identity });
    if (source.fetch.size || source.fetchBasic) return { status: 'none', reason: 'searches for a land instead of making mana; how Steve handles that is not measured here', evidence };
    if (source.direct.size || source.conditional.size) return { status: 'unknown', reason: 'makes mana in a form strict payment does not read (not a "{T}: Add" line)', evidence };
    return { status: 'none', reason: 'no mana ability', evidence };
  }
  const usable = abilities.filter(a => a.supported);
  const conditional = abilities.find(a => !a.supported && CONDITIONAL.test(a.reason));
  if (abilities.length > 1 && !orderVerified) {
    return { status: 'unsupported', reason: `${abilities.length} mana abilities; strict payment can't pick one until XMage's ability order is verified`, evidence, abilities: abilities.length };
  }
  if (usable.length) return { status: 'supported', reason: `taps for ${usable.map(a => a.produces.map(c => `{${c}}`).join('')).join(' or ')}`, evidence, abilities: abilities.length };
  if (conditional) return { status: 'conditional', reason: conditional.reason, evidence, abilities: abilities.length };
  return { status: 'unsupported', reason: abilities[0].reason, evidence, abilities: abilities.length };
}

/** Pilot diagnostics for a draft: every mana-relevant main-deck card with its status. */
export function pilotDiagnostics(draft, catalog, { env = ENV_VERSION, orderVerified = ABILITY_ORDER_VERIFIED, observed = {} } = {}) {
  const identity = cardByName(catalog, draft.commander)?.identity ?? '';
  const rows = [];
  for (const entry of draft.cards ?? []) {
    const card = cardByName(catalog, entry.name);
    const source = card ? readSource(card, { identity }) : null;
    const relevant = !card || source.kind === 'land' || source.direct.size || source.conditional.size || source.fetch.size || source.fetchBasic || source.unread;
    if (!relevant || source?.kind === 'ritual') continue;
    rows.push({ name: entry.name, count: entry.count, kind: source?.kind ?? 'unknown', ...pilotStatus(card, { orderVerified, observed: observed[entry.name] ?? null, identity }) });
  }
  const totals = Object.fromEntries(Object.keys(PILOT_STATUS).map(key => [key, rows.filter(r => r.status === key).reduce((n, r) => n + r.count, 0)]));
  return { environment: env, ability_order_verified: orderVerified, note: PILOT_NOTE, labels: PILOT_STATUS, totals, sources: rows };
}
