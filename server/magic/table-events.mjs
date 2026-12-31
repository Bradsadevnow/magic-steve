/**
 * Who may see what at a shared table (2026-12-30, Brad): every event is public, private to one seat, or for the operator.
 * An event nobody labelled goes to the operator only, so forgetting a label can hide something but never leak it.
 *
 * There are no secret deals: nothing here is shared between chosen seats. Commander politics happen at the table.
 */
export const AUDIENCES = ['public', 'private', 'operator'];
const KEEP = 4000;

/** `viewer` is a player's name, 'operator', or null for anybody watching. */
export const mayShow = (event, viewer = null) => event.audience === 'public' || viewer === 'operator'
  || (event.audience === 'private' && viewer !== null && event.to === viewer);

export function createTableEvents({ names, now = () => new Date().toISOString(), write = () => {} }) {
  const list = [];
  let n = 0;
  return {
    emit(type, data = {}, { audience = 'operator', to = null } = {}) {
      if (!AUDIENCES.includes(audience)) throw new Error(`An event is public, private or for the operator, not ${audience}.`);
      if (audience === 'private' && !names.includes(to)) throw new Error('A private event says whose it is.');
      const event = { n: ++n, at: now(), type, audience, ...(audience === 'private' && { to }), ...data };
      list.push(event);
      if (list.length > KEEP) list.shift();
      try { write(event); } catch { /* the record is best effort */ }
      return event;
    },
    since: (viewer, after = 0) => list.filter(e => e.n > after && mayShow(e, viewer)),
  };
}

const HIDDEN = [[/^(\S+) drew .+$/u, '$1 drew a card']];

/**
 * One public log out of several private ones. A seat's own log names the cards it drew, so what a player did is always
 * taken from somebody else's log. The first other seat still listening tells it; when that seat leaves, the next one takes
 * over at the same place, because everybody but the player reads the same lines about them.
 */
export function createPublicLog({ names, publish }) {
  const heard = new Map(names.map(n => [n, new Map()]));   // observer -> subject -> lines
  const moment = new Map();
  const told = new Map();
  const quiet = new Set();
  const actor = line => names.find(n => line === n || line.startsWith(`${n} `) || line.startsWith(`${n}'s `)) ?? '';
  const flush = () => {
    for (const subject of ['', ...names]) {
      const observer = names.find(n => n !== subject && heard.has(n) && !quiet.has(n) && heard.get(n).size)
        ?? names.find(n => n !== subject && (heard.get(n)?.get(subject)?.length ?? 0) > (told.get(subject) ?? 0));
      const from = observer ? heard.get(observer).get(subject) ?? [] : [];
      for (let i = told.get(subject) ?? 0; i < from.length; i++) publish(from[i]);
      told.set(subject, Math.max(told.get(subject) ?? 0, from.length));
    }
  };
  return {
    names,
    /** New lines from one seat's own history. */
    hear(observer, text) {
      for (const raw of String(text ?? '').split('\n')) {
        const turn = /^Turn (\d+)(?: \(([^)]+)\))?:/u.exec(raw.trim());
        if (turn) { moment.set(observer, { turn: Number(turn[1]), active: turn[2] ?? null }); continue; }
        const line = /^\s*- (.+)$/u.exec(raw)?.[1]?.trim();
        if (!line) continue;
        const subject = actor(line);
        if (subject === observer) continue;
        const safe = HIDDEN.reduce((t, [a, b]) => t.replace(a, b), line), rows = heard.get(observer);
        if (!rows) continue;
        if (!rows.has(subject)) rows.set(subject, []);
        rows.get(subject).push({ text: safe, ...(moment.get(observer) ?? { turn: null, active: null }) });
      }
      flush();
    },
    /** This seat's loop starts again and reads its history from the beginning. */
    restart(observer) { heard.set(observer, new Map()); },
    /** This seat has stopped listening. What it already heard still counts. */
    left(observer) { quiet.add(observer); flush(); },
  };
}

const PUBLIC_CARD = ['id', 'name', 'power', 'toughness', 'base_power', 'base_toughness', 'mana_cost', 'card_types', 'rules', 'tapped', 'summoning_sick', 'counters',
  'attachments', 'attached_to', 'damage', 'loyalty', 'is_land', 'is_token', 'token', 'face_down', 'colors', 'controller', 'owner', 'phased_in', 'attacking', 'blocking', 'copy'];
const card = c => c && typeof c === 'object' ? Object.fromEntries(PUBLIC_CARD.filter(k => c[k] !== undefined).map(k => [k, c[k]])) : c;
/** A card seen face down has no name for anyone but its owner. */
const shown = c => c?.face_down === true ? { id: c.id, name: 'Face-down card', face_down: true, ...(c.tapped !== undefined && { tapped: c.tapped }), ...(c.power != null && { power: c.power, toughness: c.toughness }), ...(c.counters && { counters: c.counters }) } : card(c);
const PUBLIC_SEAT = ['name', 'life', 'library_size', 'hand_size', 'is_active', 'has_left', 'has_lost', 'counters', 'poison', 'commander_tax', 'commanders', 'commander_damage_from', 'mana_pool'];
const ZONES = ['battlefield', 'graveyard', 'exile', 'command_zone'];
const publicSeat = p => ({ ...Object.fromEntries(PUBLIC_SEAT.filter(k => p[k] !== undefined).map(k => [k, p[k]])),
  ...Object.fromEntries(ZONES.filter(z => Array.isArray(p[z])).map(z => [z, p[z].map(shown)])) });

/**
 * The board anybody may see. Each player is drawn from the newest view that isn't their own, so a hand or a face-down card
 * can't come along by accident. `views` is a list of { name, at, board, out }. A player nobody else watches is drawn from
 * their own view with the hidden parts left out. Somebody who is out stopped watching when they left, so their last look
 * is only used when there is no other.
 */
export function publicBoard(views, names) {
  const fresh = [...views].filter(v => v.board?.length).sort((a, b) => b.at - a.at);
  return names.flatMap(name => {
    const sees = v => v.board.some(p => p.name === name), live = fresh.filter(v => !v.out);
    const from = live.find(v => v.name !== name && sees(v)) ?? live.find(sees) ?? fresh.find(v => v.name !== name && sees(v)) ?? fresh.find(sees);
    const p = from?.board.find(x => x.name === name);
    return p ? [publicSeat(p)] : [];
  });
}

/** The stack as the table sees it. */
export const publicStack = stack => (stack ?? []).map(s => s.face_down === true ? { id: s.id, owner: s.owner, name: 'Face-down spell', face_down: true } : s);
