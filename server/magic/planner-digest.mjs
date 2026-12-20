/**
 * What the executor did since the last planning call, for the planner (environment 52, 2026-12-20).
 *
 * In game 2026-12-20_01-33-36 the executor worked out Hearthhull's engine on turn 7 ("Sacrifice Wastes... since
 * Szarel lets us replay it", "Stationing Hearthhull with Szarel advances it toward its powerful Station 8 mode",
 * "Convert the remaining Forest into two cards and an extra land drop"). The planner saw only XMage's event lines and
 * named that engine as the strategy on turn 10. Each entry here keeps two things apart:
 *   - his reasoning: the executor's own "why", a belief, never checked;
 *   - the observed outcome: what the runtime saw change between the board he decided on and the board once the stack
 *     was empty again (zones, counters, life, hand), with before and after values.
 * The planner may form a strategic hypothesis from them; neither is an instruction.
 *
 * Relevance and budget: payments, passes, mulligans and plain target picks are left out; abilities, casts, sacrifices
 * and lands played from the graveyard rank first. At most `maxEntries` entries and `maxChars` characters.
 */

const SKIP_PROMPT = /\b(mulligan|pay |mana|announce the value|choose which mana|order of|triggered abilit)/iu;

const plain = text => String(text || '').replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim();
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
// A priority prompt: the point where what he started has finished (a cost's choices are answered first).
const PRIORITY = /^play (spells|instants)/iu;

const mine = board => (board || []).find(p => p?.is_you) || null;
const theirs = board => (board || []).filter(p => p && !p.is_you);
const counterText = counters => {
  if (!counters) return '';
  const entries = Array.isArray(counters) ? counters.map(c => [c.name, c.count]) : Object.entries(counters);
  return entries.filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ');
};

/** What changed for one player between two boards: life, hand, battlefield, graveyard and counters. */
function playerChanges(before, after, who) {
  if (!before || !after) return [];
  const out = [];
  if (Number.isFinite(before.life) && Number.isFinite(after.life) && before.life !== after.life) out.push(`${who} life ${before.life} → ${after.life}`);
  const handBefore = before.hand_size ?? before.hand?.length;
  const handAfter = after.hand_size ?? after.hand?.length;
  if (Number.isFinite(handBefore) && Number.isFinite(handAfter) && handBefore !== handAfter) out.push(`${who} hand ${handBefore} → ${handAfter}`);
  const bfBefore = new Map((before.battlefield || []).map(c => [c.id, c]));
  const bfAfter = new Map((after.battlefield || []).map(c => [c.id, c]));
  const entered = [...bfAfter.values()].filter(c => !bfBefore.has(c.id)).map(c => c.name);
  const left = [...bfBefore.values()].filter(c => !bfAfter.has(c.id)).map(c => c.name);
  if (entered.length) out.push(`${who} battlefield +${entered.join(', +')}`);
  if (left.length) out.push(`${who} battlefield −${left.join(', −')}`);
  const graveBefore = new Set((before.graveyard || []).map(c => c.id ?? c.name ?? c));
  const graveNew = (after.graveyard || []).filter(c => !graveBefore.has(c.id ?? c.name ?? c)).map(c => c.name ?? c);
  if (graveNew.length) out.push(`${who} graveyard +${graveNew.join(', +')}`);
  for (const [id, now] of bfAfter) {
    const was = bfBefore.get(id);
    if (!was) continue;
    const a = counterText(was.counters);
    const b = counterText(now.counters);
    if (a !== b) out.push(`${now.name} counters ${a || 'none'} → ${b || 'none'}`);
  }
  return out;
}

/** The observed outcome between two boards, as short clauses. */
export function boardChanges(before, after) {
  const out = playerChanges(mine(before), mine(after), 'your');
  for (const opp of theirs(before)) {
    const now = theirs(after).find(p => p.name === opp.name);
    out.push(...playerChanges(opp, now, `${opp.name}'s`));
  }
  return out;
}

/** How much a move is likely to say about the deck's strategy; 0 leaves it out. */
export function relevance({ message = '', action = null, why = '', fromGraveyard = false }) {
  if (SKIP_PROMPT.test(message)) return 0;
  let score = 0;
  if (action === 'activate') score = 3;
  else if (action === 'cast') score = 2;
  else if (action === 'land') score = fromGraveyard ? 2 : 0;
  else if (/\bsacrifice\b/iu.test(message)) score = 2;
  else if (/^select another creature you control/iu.test(message)) score = 1;   // Station, crew, convoke-style taps
  if (score && /\b(with|because|since|so|enable|fuel|toward|threshold|engine|combo|recur|replay)\b/iu.test(why)) score += 1;
  return score;
}

export function createPlannerDigest({ maxEntries = 6, maxChars = 2200 } = {}) {
  let entries = [];

  return {
    /** A move of his was accepted at decision n; `p` is the decision he answered. */
    note({ n, turn, p, choice = null, why = '' }) {
      const me = mine(p.board);
      const fromGraveyard = Boolean(choice && (me?.graveyard || []).some(c => c.id === choice.id));
      const score = relevance({ message: p.message, action: choice?.action ?? null, why, fromGraveyard });
      if (!score) return;
      const ability = plain(choice?.playable_abilities?.[0] ?? '');
      const what = choice
        ? `${choice.action ? `${choice.action} ` : `${plain(p.message)}: `}${choice.name}${ability && choice.action === 'activate' ? ` (${clip(ability, 70)})` : ''}${fromGraveyard ? ' from the graveyard' : ''}`
        : plain(p.message);
      // Other permanents of his that his reasoning names: the raw material of a "discovery" (strategic-opportunity.mjs).
      const said = String(why || '').toLowerCase();
      const mentions = [...new Set((me?.battlefield || []).map(c => c.name).filter(name => name && name !== choice?.name &&
        said.includes(String(name).split(',')[0].toLowerCase())))];
      entries.push({ n, turn, score, what, card: choice?.name ?? null, mentions, why: clip(plain(why), 220), before: structuredClone(p.board ?? null), outcome: null });
    },

    /** A new decision arrived: entries waiting for the stack to empty get their observed outcome. */
    settle({ n, p }) {
      if (Array.isArray(p.stack) && p.stack.length) return [];
      if (!PRIORITY.test(String(p.message || ''))) return [];
      const settled = [];
      for (const e of entries) {
        if (e.outcome || e.n >= n) continue;
        const changes = boardChanges(e.before, p.board);
        e.outcome = { at: n, changes };
        e.before = null;
        settled.push({ n: e.n, card: e.card, mentions: e.mentions, why: e.why, changes });
      }
      return settled;
    },

    /** The digest text for one planning call; what it shows is cleared, unsettled entries wait for the next. */
    take() {
      const settled = entries.filter(e => e.outcome);
      entries = entries.filter(e => !e.outcome);
      if (!settled.length) return '';
      // Moves that settled together (an ability and the choices its cost asked for) are one action.
      const groups = [];
      for (const e of [...settled].sort((a, b) => a.n - b.n)) {
        const key = `${e.outcome.at}|${e.outcome.changes.join(';')}`;
        const last = groups.at(-1);
        if (last && last.key === key) { last.items.push(e); last.score = Math.max(last.score, e.score); } else groups.push({ key, items: [e], score: e.score });
      }
      const render = g => {
        const [first] = g.items;
        const ns = g.items.map(e => `#${e.n}`).join(', ');
        const changes = first.outcome.changes;
        return [
          `Decision ${ns} (round ${first.turn ?? '?'}): ${g.items.map(e => e.what).join('; then ')}`,
          ...g.items.filter(e => e.why).map(e => `  Your reasoning at #${e.n} (a belief, not checked): ${e.why}`),
          `  Observed outcome (runtime, once the stack was empty at #${first.outcome.at}): ${changes.length ? clip(changes.join('; '), 400) : 'no change the runtime could see'}`,
        ].join('\n');
      };
      // Spend the budget on the most telling actions first, then print them in game order.
      const picked = [];
      let used = 0;
      for (const g of [...groups].sort((a, b) => b.score - a.score || b.items[0].n - a.items[0].n)) {
        if (picked.length >= maxEntries) break;
        const text = render(g);
        if (used + text.length > maxChars) continue;
        picked.push({ g, text });
        used += text.length;
      }
      picked.sort((a, b) => a.g.items[0].n - b.g.items[0].n);
      const lines = picked.map(x => x.text);
      const left = groups.length - picked.length;
      if (left > 0) lines.push(`(${left} more of your actions left out for space.)`);
      return lines.join('\n');
    },

    size: () => entries.length,
  };
}
