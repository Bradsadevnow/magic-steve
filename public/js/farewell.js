/**
 * What became of a card that left the battlefield (2027-01-01, Brad: "i need to clearly be able to see what happened to my perms").
 * XMage's log says a creature was destroyed and nothing about what did it, and an exile, a blink or a card shuffled away leaves
 * no line at all. So this compares one look at the public board with the next: what is missing, where it is now, and what had
 * just left the stack. When nothing says what did it, it says so or says what came right before. No page here, so it can be tested.
 */
const plain = t => String(t ?? '').replace(/<[^>]+>/gu, '').replace(/\s*\[[^\]]*\]/gu, '').trim();
const wordsOf = s => plain([s.ability_text, ...(s.rules ?? [])].filter(Boolean).join(' '));
const REMOVES = /\b(?:destroy|exile|sacrifice|return|shuffle|damage|put .* into|gets? -|loses all|choose .* to keep|phases? out|gain control|fight)/iu;
const BLINK = /\bexile\b[\s\S]*\breturn (?:it|that card|them|those cards|the exiled card|each card)/iu, LATER = /return[^.]*at the beginning|at the beginning[^.]*return/iu;
const SWAPS = /\bshuffles? (?:it|that|them|target|each)[\s\S]*\blibrary\b/iu;
const DID = /^(.+?) (cast|activated) (.+?)(?:'s ability)?$/u, DIED = /^(.+?) was destroyed \((.+)\)$/u, GAVE = /^(.+?) sacrificed (.+)$/u;
const MEMORY = 2600;

/** A line about a card being destroyed, as [card, owner], or null. */
export const diedIn = text => { const m = DIED.exec(plain(text)); return m && [m[1], m[2]]; };
const nameOf = s => s.source_card ?? s.name ?? 'Something';
const zonesOf = (board, id) => { for (const p of board) for (const z of ['battlefield', 'graveyard', 'exile', 'command_zone', 'hand']) if ((Array.isArray(p[z]) ? p[z] : []).some(c => String(c?.id) === id)) return { zone: z, who: p.name }; return null; };
const copies = (p, z, name) => (Array.isArray(p?.[z]) ? p[z] : []).filter(c => (c?.name ?? c) === name).length;

/**
 * see({ id, board, stack, events, phase, turn }, now) answers with what left or came back since the last call:
 *   { ids, n, art, who, how: died | lost (to the graveyard, and nothing says it was destroyed) | exiled | bounced | taken | sacrificed | gone | tucked | command | blinked | back, became?, by: { n, who, sure } | 'combat' | null, turn, at }
 * `board` is raw, with every zone. The first look at a game, and a player who left it, say nothing.
 */
export function createFarewell() {
  let had = null, game = null, before = null, pile = [], lately = [], line = 0, away = new Map();
  const out = (raw, now = Date.now()) => {
    const { id, board = [], stack = [], events = [], phase = '', turn = null } = raw, on = new Map();
    for (const p of board) for (const c of p.battlefield ?? []) if (c?.id != null) on.set(String(c.id), { n: c.name, who: p.name, token: Boolean(c.token ?? c.is_token), down: Boolean(c.face_down) });
    const keep = () => { had = on; before = board; pile = stack; line = Math.max(line, events.at(-1)?.n ?? 0); };
    if (!had || game !== id || !board.length) { if (board.length || game !== id) { game = id; lately = []; away = new Map(); line = 0; had = null; if (board.length) keep(); } return []; }
    const logged = events.filter(e => e.n > line && e.type === 'log'), lines = logged.map(e => plain(e.text)), stopped = lines.some(l => /\bwas countered\b/u.test(l));
    const done = pile.filter(s => !stack.some(x => String(x.id) === String(s.id)));
    lately = [...done.map(s => ({ s, now })), ...lately].filter(x => now - x.now < MEMORY && !stopped);
    const gone = [...had].filter(([k, c]) => !on.has(k) || (on.get(k).who !== c.who && on.get(k).n === c.n)), fresh = [...on].filter(([k]) => !had.has(k)), list = [];
    if (!gone.length && !fresh.length && !done.length) { keep(); return []; }
    const aimed = (x, k) => (x.s.targets ?? []).some(t => String(t?.id) === k), by = x => ({ n: nameOf(x.s), who: x.s.owner ?? null, sure: true });
    const played = events.filter(e => e.type === 'log' && e.turn === (turn ?? e.turn)).slice(-14).map(e => DID.exec(plain(e.text))).filter(m => m && board.some(p => p.name === m[1])).at(-1);
    for (const [k, was] of gone) {
      const p = board.find(x => x.name === was.who), old = before.find(x => x.name === was.who);
      if (!p || p.has_left || p.has_lost) continue;
      const at = zonesOf(board, k), more = z => copies(p, z, was.n) > copies(old, z, was.n), gave = lines.some(l => { const m = GAVE.exec(l); return m?.[1] === was.who && m[2] === was.n; }), died = lines.some(l => { const m = DIED.exec(l); return m?.[1] === was.n; });
      const zone = at?.zone ?? ['graveyard', 'exile', 'command_zone'].find(more) ?? (was.token ? 'none' : (p.hand_size ?? 0) > (old?.hand_size ?? 0) ? 'hand' : gave || died ? 'graveyard' : 'library');
      const hit = lately.find(x => aimed(x, k)) ?? lately.find(x => REMOVES.test(wordsOf(x.s)));
      const how = gave ? 'sacrificed' : { graveyard: died || (hit && /\bdestroy/iu.test(wordsOf(hit.s))) ? 'died' : 'lost', exile: 'exiled', command_zone: 'command', hand: 'bounced', battlefield: 'taken', none: died ? 'died' : 'gone', library: 'tucked' }[zone];
      const cause = hit ? by(hit) : gave ? null : /combat|damage/iu.test(phase) ? 'combat' : played ? { n: played[3], who: played[1], sure: false } : null;
      const swap = how === 'tucked' && hit && SWAPS.test(wordsOf(hit.s)) ? fresh.find(([, c]) => c.who === was.who)?.[1].n : null;
      if (how === 'exiled') away.set(was.n, was.who);
      list.push({ ids: [k], n: was.n, who: was.who, how, zone, ...(how === 'taken' && { to: at.who }), ...(swap && { became: swap }), by: cause, turn, at: now });
    }
    // Out and back at once: the card never looks missing, so only the spell that did it tells.
    if (!stopped) for (const s of done) if (BLINK.test(wordsOf(s)) && !LATER.test(wordsOf(s))) for (const t of s.targets ?? []) { const c = on.get(String(t?.id)); if (c && had.has(String(t.id))) list.push({ ids: [String(t.id)], n: c.n, who: c.who, how: 'blinked', by: { n: nameOf(s), who: s.owner ?? null, sure: true }, turn, at: now }); }
    for (const [k, c] of fresh) if (away.has(c.n)) { away.delete(c.n); list.push({ ids: [k], n: c.n, who: c.who, how: 'back', by: null, turn, at: now }); }
    keep();
    return list;
  };
  return { see: out };
}

/** How it reads: [sign, what happened, where it is now]. */
export const FATES = {
  lost: ['💥', 'died', '🪦 graveyard'],
  died: ['💥', 'destroyed', '🪦 graveyard'], exiled: ['🌀', 'exiled', '🌀 exile'], bounced: ['↩️', 'sent back', '✋ hand'], sacrificed: ['🩸', 'sacrificed', '🪦 graveyard'], command: ['👑', 'taken out', '👑 command zone'],
  tucked: ['📚', 'put away', '📚 library'], gone: ['💨', 'gone', ''], taken: ['🫳', 'taken', ''], blinked: ['✨', 'blinked out', '🔄 and came right back'], back: ['🔄', 'returned', '✨ on the battlefield'],
};
/** The box's title for one cause: [words before the card's name, the card, words after]. `you` is the person reading. */
export function blame(by, you) {
  if (by === 'combat') return ['⚔️ Lost in combat', '', ''];
  if (!by) return ['What just happened', '', ''];
  const whose = by.who === you ? 'Your' : by.who ? `${by.who}’s` : '';
  return by.sure ? [whose, by.n, ''] : [`Right after ${whose ? whose.replace(/^Your$/u, 'your') : ''}`, by.n, ''];
}
