// The Considering board (Workshop Stage 4, 2026-12-19). Steve no longer changes a deck himself: every change he wants
// is a swap, a structured hypothesis that Brad accepts or rejects. A swap names what goes out, what comes in (each
// incoming card with its research provenance), why, the improvement it should bring (something a playtest could check)
// and what the deck gives up. The Workshop checks a swap when he proposes it and again when Brad accepts it, against
// the deck as it is then. Brad's words for it: "Every proposed swap should include the outgoing card, incoming card,
// rationale, intended improvement, potential tradeoffs, and research provenance. That gives us something meaningful
// to revisit after playtesting."
import { checkAdmittedInPool, checkProvenance } from './brew-admission.mjs';

export const CONSIDERING_KEPT = 300;
const SWAPS_PER_TURN = 5;
const TEXT_MAX = 600;
const FIELDS = { rationale: 'a rationale (why this change)', improvement: 'an intended improvement (what should get better)', tradeoffs: 'its tradeoffs (what the deck gives up)' };

const text = (value, size = TEXT_MAX) => String(value ?? '').trim().slice(0, size);
const items = list => (Array.isArray(list) ? list : []).slice(0, 10).map(item => ({
  name: text(item?.name, 180),
  count: Number.isInteger(item?.count) && item.count >= 1 && item.count <= 99 ? item.count : 1,
  zone: ['side', 'commander'].includes(item?.zone) ? item.zone : 'main',
  ...(item?.from != null && { from: text(item.from, 20) }),
})).filter(item => item.name);

/** His swap in its stored shape, with the fields it is missing. */
export function normalizeSwap(raw) {
  const swap = { out: items(raw?.out), in: items(raw?.in), rationale: text(raw?.rationale), improvement: text(raw?.improvement), tradeoffs: text(raw?.tradeoffs),
    ...(/^c\d+$/u.test(String(raw?.revises ?? '').trim()) && { revises: String(raw.revises).trim() }) };
  swap.out = swap.out.filter(item => item.zone !== 'commander');
  const missing = Object.keys(FIELDS).filter(field => !swap[field]);
  if (!swap.out.length && !swap.in.length) missing.unshift('cards');
  return { swap, missing };
}

/** The swap as Workshop edits, outgoing first so a card's copies are counted after it leaves. */
export function swapEdits(swap) {
  return [
    ...swap.out.map(item => ({ action: 'remove', name: item.name, count: item.count, ...(item.zone === 'side' && { zone: 'side' }) })),
    ...swap.in.map(item => item.zone === 'commander'
      ? { action: 'commander', name: item.name, from: item.from }
      : { action: 'add', name: item.name, count: item.count, from: item.from, ...(item.zone === 'side' && { zone: 'side' }) }),
  ];
}

/**
 * Whether a swap could go in now: its fields, each incoming card's source (checked when he proposes it, while the
 * memories shown to him are known), then the edits on the draft and the pool on the result. `apply` is editDraft.
 */
export function checkSwap(swap, { catalog, research = [], memories = [], draft, apply, sources = true, board = [] }) {
  const { missing } = normalizeSwap(swap);
  if (swap.revises && !board.some(item => item.id === swap.revises && item.status === 'accepted')) {
    return { ok: false, reasons: [`"revises": "${swap.revises}" must name an accepted swap on the board.`] };
  }
  if (missing.includes('cards')) return { ok: false, reasons: ['A swap needs at least one card out or in.'] };
  if (missing.length) return { ok: false, reasons: [`A swap needs ${missing.map(field => FIELDS[field]).join(', ')}.`] };
  const edits = swapEdits(swap);
  let admitted = [];
  if (sources) {
    const checked = checkProvenance(edits, { catalog, research, memories, draft, swaps: board });
    if (!checked.ok) return { ok: false, reasons: checked.refusals };
    admitted = checked.admitted;
  } else {
    admitted = swap.in.map(item => ({ action: item.zone === 'commander' ? 'commander' : 'add', name: item.name, from: item.from }));
  }
  try {
    const { next, changes } = apply(draft, edits, catalog);
    const pool = checkAdmittedInPool(next, admitted, catalog);
    if (pool.length) return { ok: false, reasons: pool };
    return { ok: true, next, changes, admitted };
  } catch (error) {
    return { ok: false, reasons: [error.message] };
  }
}

/** File checked swaps on the deck's board; ids run c1, c2, … and survive Clear Brew like research. */
export function fileSwap(deck, swap, meta) {
  deck.considering ??= [];
  deck.consideringNext = (deck.consideringNext ?? deck.considering.length) + 1;
  const entry = { id: `c${deck.consideringNext}`, status: 'pending', ...swap, ...meta };
  deck.considering.push(entry);
  if (deck.considering.length > CONSIDERING_KEPT) {
    const drop = deck.considering.findIndex(item => item.status !== 'pending');
    deck.considering.splice(drop < 0 ? 0 : drop, 1);
  }
  return entry;
}

export const swapsFrom = answer => (Array.isArray(answer?.swaps) ? answer.swaps : []).slice(0, SWAPS_PER_TURN);

/** One line per swap, as Steve reads the board: what is waiting, and what Brad decided recently and why. */
export function boardLines(considering = [], shown = 10) {
  const side = item => `${item.count > 1 ? item.count + ' ' : ''}${item.name}${item.zone === 'side' ? ' (SB)' : item.zone === 'commander' ? ' (commander)' : ''}`;
  const line = entry => `${entry.id}${entry.revises ? ` (revises ${entry.revises})` : ''} [${entry.status}${entry.note ? `: "${entry.note}"` : ''}${entry.status === 'void' && entry.reasons?.length ? `: ${entry.reasons[0]}` : ''}] `
    + `out ${entry.out.map(side).join(', ') || 'nothing'}; in ${entry.in.map(side).join(', ') || 'nothing'}; expected: ${entry.improvement}`;
  const pending = considering.filter(entry => entry.status === 'pending');
  const decided = considering.filter(entry => entry.status !== 'pending').slice(-shown);
  return [...pending, ...decided].map(line);
}

/** The Workshop's note on what happened to the swaps he proposed last turn. */
export function swapNote(turn) {
  const filed = turn.swaps?.filter(item => item.status === 'filed') ?? [];
  const refused = turn.swaps?.filter(item => item.status === 'refused') ?? [];
  if (!filed.length && !refused.length) return '';
  return [
    filed.length ? `(Workshop: your swap${filed.length > 1 ? 's were' : ' was'} filed on the Considering board as ${filed.map(item => item.id).join(', ')}; Brad decides. The deck has not changed.)` : '',
    ...refused.map(item => `(Workshop: a swap you proposed was NOT filed: ${item.reasons.join(' ')})`),
  ].filter(Boolean).join('\n');
}
