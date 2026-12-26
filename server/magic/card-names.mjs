// Environment 97 (Brad, 2026-12-26): "choose a card name" (Phyrexian Revoker, Pithing Needle). The bridge lists every
// card in Magic: 31,683 names, 440,000 tokens, five times what Gemma can read. The call failed all nine times in the
// overnight batch and the runtime named the first card, "Ach! Hans, Run!". He now picks from the opponent's decklist
// and the cards they have shown. Each entry keeps the bridge's own index, so the answer goes back unchanged.
import { cardByName, loadCatalog } from './catalog.mjs';

const LONG = 200;
const textOf = name => { try { return String(cardByName(loadCatalog(), name)?.text ?? ''); } catch { return ''; } };
const plain = text => String(text ?? '').replace(/\([^()]*\)/gu, '');
// An activated ability is written "cost: effect", or is a keyword that stands for one.
const ACTIVATED = /^(?:[^"\n]*\{[^}]+\}[^":\n]*|[^":\n]*\b(?:Sacrifice|Discard|Pay|Tap|Exile|Remove|Return|Put)\b[^":\n]*|\[?[+−-]?[\dX]+\]?): |^(?:Equip|Crew|Cycling|[A-Z][a-z]+cycling|Level up|Outlast|Reconfigure|Unearth|Embalm|Eternalize|Ninjutsu|Channel —|Boast —|Fortify|Scavenge|Adapt)\b/mu;
// A double-faced card is chosen by one face's name, so only that face counts.
const faceText = name => {
  const all = textOf(name).split(/\n\s*\/\/\s*\n|\s\/\/\s/u);
  let full = '';
  try { full = String(cardByName(loadCatalog(), name)?.name ?? ''); } catch { /* no catalog: the whole text */ }
  const at = full.split(' // ').findIndex(face => key(face) === key(name));
  return all.length > 1 && at >= 0 ? all[at] ?? '' : all.join('\n');
};
/** true, false, or null when the card's text isn't known. */
export const hasActivated = name => (textOf(name) ? ACTIVATED.test(plain(faceText(name))) : null);

/** What the naming does: the "chosen name" line of the card asking, or null. */
function nameEffect(p) {
  const asking = (p.stack ?? [])[0]?.source_card ?? (p.stack ?? [])[0]?.name;
  if (!asking) return null;
  const effect = plain(textOf(asking)).split('\n').filter(l => /\bchosen name\b/iu.test(l)).join(' ').trim();
  return effect ? { asking, effect, activated: /\bactivated abilities of (?:sources|permanents|artifacts) with the chosen name can't be activated/iu.test(effect) } : null;
}

const ZONES = [['battlefield', 'on the battlefield'], ['graveyard', 'in their graveyard'], ['exile', 'in exile'], ['command_zone', 'in their command zone'], ['commanders', 'their commander']];
const key = name => String(name ?? '').trim().toLowerCase();
const faces = name => [...new Set([key(name), ...String(name ?? '').split(' // ').map(key)])].filter(Boolean);

/** The same prompt with only the names worth choosing, or the prompt untouched when it isn't one of these. */
export function shortlistNames(p, { cards = [] } = {}) {
  if (p?.action_type !== 'GAME_CHOOSE_CHOICE' || !/\bcard name\b/iu.test(String(p.message ?? '')) || (p.choices?.length ?? 0) <= LONG) return p;
  const facts = new Map();     // name → { count, places }
  const note = (name, change) => { for (const face of faces(name)) { const f = facts.get(face) ?? { count: 0, places: [] }; change(f); facts.set(face, f); } };
  for (const c of cards) note(c.name, f => { f.count += Number(c.count ?? c.quantity ?? 1) || 1; });
  const see = seats => { for (const seat of seats) for (const [zone, words] of ZONES) for (const c of (Array.isArray(seat[zone]) ? seat[zone] : [])) note(c.name, f => { if (!f.places.includes(words)) f.places.push(words); }); };
  const board = (p.board ?? []).filter(Boolean);
  see(board.filter(s => !s.is_you));
  // Nothing known about the opponent at all: the cards in view beat a list he can't read.
  if (!facts.size) see(board);
  const effect = nameEffect(p);
  let choices = (p.choices ?? []).filter(c => facts.has(key(c.description ?? c.name))).map(c => {
    const f = facts.get(key(c.description ?? c.name));
    const works = effect?.activated ? hasActivated(c.description ?? c.name) : null;
    const said = [works ? 'has an activated ability' : null, f.count ? `${f.count} in their deck` : null, ...f.places].filter(Boolean).join('; ');
    return { ...c, card_name: c.description ?? c.name, description: `${c.description ?? c.name}${said ? ` (${said})` : ''}`, seen: f.places.includes(ZONES[0][1]), works };
  });
  if (!choices.length) return p;
  // Naming a card without an activated ability does nothing, so those aren't offered while one that works is.
  if (choices.some(c => c.works)) choices = choices.filter(c => c.works !== false);
  choices.sort((a, b) => Number(b.works ?? 0) - Number(a.works ?? 0) || Number(b.seen) - Number(a.seen));
  return { ...p, choices: choices.map(({ seen, works, ...c }) => c), ...(effect && { name_effect: { ...effect, any: choices.some(c => c.works) } }), names_from: p.choices.length };
}

/** A bridge whose every answer has been through shortlistNames, so two reads of one prompt still match. */
export function withShortNames(bridge, options) {
  const wrap = fn => fn && (async (...args) => shortlistNames(await fn(...args), options));
  return { ...bridge, call: wrap(bridge.call), ...(bridge.readChoice && { readChoice: wrap(bridge.readChoice) }) };
}

/** The index of a name he wrote out, whatever punctuation it has. */
export function namedChoice(p, text) {
  if (!p?.names_from || text == null) return null;
  const wanted = key(String(text).replace(/^text\s*=\s*/iu, '').replace(/^["']+|["']+$/gu, '').replace(/\s*\([^()]*\)$/u, ''));
  const c = (p.choices ?? []).find(x => key(x.card_name) === wanted);
  return c ? String(c.index ?? c.id) : null;
}

export const nameLines = p => (p?.names_from
  ? [`These are the cards in your opponent's deck and the ones they have shown (${p.choices.length} of ${p.names_from} names in the game). ${
    p.name_effect ? `${p.name_effect.asking}: "${p.name_effect.effect}"${p.name_effect.activated && p.name_effect.any ? ' Only cards with an activated ability are listed; naming any other does nothing.' : ''} ` : ''}Name the one this hurts most.`] : []);
