/**
 * What the stream tab (/stream.html) shows of a live game (2026-12-30, Brad): the server's table and play updates, turned
 * into one frame. It only reads. A duel or a pod gives the same shape, so the page has one way to draw both.
 */
import { classifyPermanent, isLand, stackTargets } from './permanents.js';
import { counterWords, grown, keywords, landLines, landMana, rulesText, shortName, untold } from './card-tile.js';

/** Faces for the players Brad streams with, for a game that wasn't dealt with faces of its own (table-setup.js). */
const FACES = {
  steve: ['Steve', '🐱', '#ff8fce'], claude: ['Claude', '🦊', '#ff9f7a'], codex: ['Codex', '🦉', '#7be8cf'], gemini: ['Gemini', '🐬', '#8fb6ff'],
  gpt: ['GPT', '🐙', '#a6e88f'], oss: ['OSS', '🦝', '#ffcf8a'], gemma: ['Gemma', '🐰', '#cfaeff'], brad: ['Brad', '🎧', '#ffd37a'], steven: ['Steven', '🐈', '#9fd0ff'],
};
const BOTS = ['#7be8cf', '#8fb6ff', '#ffd37a', '#cfaeff'];
const BASIC = /^(?:Snow-Covered )?(?:Plains|Island|Swamp|Mountain|Forest|Wastes)$/u;

export function identity(xmageName, { steve = false, model = '', i = 0 } = {}) {
  const key = steve ? /^claude/iu.test(model) ? 'claude' : /codex/iu.test(model) ? 'codex' : /^gemini/iu.test(model) ? 'gemini' : 'steve' : xmageName === 'Steven' ? /gpt-oss/iu.test(model) ? 'oss' : /gpt/iu.test(model) ? 'gpt' : /gemma/iu.test(model) ? 'gemma' : 'steven' : String(xmageName).toLowerCase();
  const known = FACES[key];
  if (known) return { name: known[0], face: known[1], c: known[2] };
  const bot = /^(.+?)Mage\d+$/u.exec(xmageName);   // XMage's own players are named for their commander: "LathrilMage1"
  return { name: bot ? bot[1] : String(xmageName), face: bot ? '🤖' : '🎴', c: BOTS[i % BOTS.length] };
}

/** Where the turn is on the strip: Upkeep, Main, Combat, Main 2, End. */
export function phaseIndex(state) {
  const at = `${state?.phase ?? ''}/${state?.step ?? ''}`;
  return /Precombat/u.test(at) ? 1 : /Postcombat/u.test(at) ? 3 : /End Turn|Cleanup|End of Turn|^End/u.test(at) ? 4 : /Combat|Declare|Damage/u.test(at) ? 2 : 0;
}

const counters = c => Object.entries(c.counters ?? {}).filter(([k, n]) => n > 0 && !/^(?:loyalty|\+1\/\+1|p1p1)$/iu.test(k));
const corner = c => c.power != null && c.power !== '' && c.toughness != null ? `${c.power}/${c.toughness}`
  : c.loyalty != null && c.loyalty !== '' ? `♦${c.loyalty}` : counters(c).length ? `♦${counters(c).reduce((t, [, n]) => t + n, 0)}` : '';

/** What a card says, for card-tile.js. A permanent's words are the game's own, so they are what is true now. */
export const words = c => ({ name: c.name, cost: c.mana_cost ?? '', lines: rulesText(c.rules, c.name), types: c.card_types ?? [] });

/**
 * Cards that look and act the same share one tile with a count. `atk` is the index of the player they attack. `fight` says
 * who a creature blocks or is blocked by, and `aims` which spells target a card, both by id. `marks` is what the person
 * playing can click or has picked (table-seat.js), so a picked creature steps out of its pile.
 */
export function tiles(cards, { attacking = new Map(), attached = new Set(), commanders = [], fight = new Map(), aims = new Map(), marks = new Map() } = {}) {
  const out = new Map();
  for (const c of cards ?? []) {
    if (attached.has(String(c.id))) continue;
    const wears = (c.attachments ?? []).map(a => a.name ?? a).filter(Boolean);
    const t = { n: c.name, pt: corner(c), tap: Boolean(c.tapped), cmd: commanders.includes(c.name), ...(attacking.has(String(c.id)) && { atk: attacking.get(String(c.id)) }),
      ...(wears.length && { aura: wears.join(', ') }), ...(c.token && { token: true }) };
    const id = String(c.id), aim = [...new Set((aims.get(id) ?? []).map(a => a.source))].join(', '), said = words(c), mark = marks.get(id), land = isLand(c) && !(c.power != null && c.power !== '');
    const note = [mark?.note, aim && `🎯 ${aim}`, fight.get(id), ...counterWords(c), wears.length && `✨ ${wears.map(shortName).join(', ')}`, c.copy && 'Copy', c.modified && !said.lines.length && 'Lost its abilities', c.face_down && 'Face down',
      c.summoning_sick && c.power != null && !/\bhaste\b/iu.test(said.lines.join(' ')) && '💤 New', c.crewed_size && `Crews into ${c.crewed_size}`].filter(Boolean).join(' · ');
    const kind = JSON.stringify([t.n, t.pt, t.tap, t.atk ?? null, t.aura ?? '', Boolean(t.token), note, said.lines, mark ?? null]);
    const same = out.get(kind);
    if (same) { same.x++; same.ids.push(id); }
    else out.set(kind, { ...t, ...said, note, ...(mark && { mark }), ...(c.modified && !said.lines.length && { bare: true }), ...(c.counters?.lore > 1 && { left: untold(said.lines, c.counters.lore) }), ...(aim && { aim }), ...(c.loyalty != null && { loyal: true }), ...(grown(c) && { up: true }), kw: keywords(said.lines).filter(k => k !== 'Flash'),
      ...(land && { mana: landMana(said.lines), says: landLines(untold(said.lines, c.counters?.lore), c.name) }), x: 1, ids: [id], key: String(c.id ?? c.name) });
  }
  return [...out.values()];
}

/** Lines of the game's history somebody did something in, oldest first, with repeats counted. Draws are never news: a card's name would leak. */
export function deeds(text, names) {
  const out = [];
  for (const raw of String(text ?? '').split('\n')) {
    const line = /^\s*- (.+)$/u.exec(raw)?.[1].trim();
    const who = line && names.find(n => line.startsWith(`${n} `));
    if (!who) continue;
    const did = line.slice(who.length + 1);
    if (/^(?:drew|draws|shuffle|skip|untap|kept|lost \d+ life|loses \d+ life|mulligan|looked|looks|scr|surveil)/iu.test(did)) continue;
    const last = out.at(-1);
    if (last?.line === line) last.x++; else out.push({ who, did, line, x: 1 });
  }
  return out;
}

/**
 * One frame, or null when no game has been dealt. `seen` keeps the players' places for the game, so nobody changes chairs.
 * hands: 'auto' shows every hand unless a person is playing, when it shows only theirs. Reasons follow the same rule: they
 * talk about the hand, and the person playing may be looking at this tab.
 * When Brad plays, the board is what his own seat sees and he sits at the bottom. marks: what he can click, by card id.
 * cast: the names and faces picked when it was dealt, { faces: { steve, guest }, flip }. flip puts the other chair at the bottom.
 */
export function liveFrame(table, play, { hands = 'auto', seen = {}, marks = new Map(), cast = null } = {}) {
  const picked = steve => cast?.faces?.[steve ? 'steve' : 'guest'] ?? {};
  const match = play?.match ?? null, g = table?.game ?? null;
  const fresh = match && match.phase === 'waiting' && !match.games?.length;   // a new match whose chairs are still filling
  if (!g || fresh) {
    return fresh ? { waiting: true, id: match.id, players: (cast?.flip ? ['guest', 'steve'] : ['steve', 'guest']).map(s => ({ ...identity(match.seats[s].name, { steve: s === 'steve', model: s === 'steve' || match.seats.guest.plays !== match.seats.steve.plays ? match.seats[s].plays ?? '' : '' }), ...picked(s === 'steve'), sub: match.seats[s].deck ?? '', ready: match.seats[s].ready })) } : null;
  }
  const mine = play?.game?.id === g.id ? play : null;   // the other chair's view, when it belongs to this game
  const human = g.opponent === 'brad' && (mine?.game?.opponent_name ?? 'Brad') === 'Brad';
  const own = human && mine?.seat?.board?.length > 1 ? mine.seat : null;
  const board = own ? own.board : table.seat_board?.length ? table.seat_board : table.pending?.board?.length ? table.pending.board : mine?.seat?.board ?? [];
  const inMatch = match && (match.current === g.id || match.games?.some(x => x.id === g.id)) ? match : null;
  const steveName = board.find(p => (own ? !p.is_you : p.is_you))?.name ?? 'Steve';
  if (seen.id !== g.id || seen.own !== Boolean(own)) { seen.id = g.id; seen.own = Boolean(own); seen.order = []; }
  for (const p of [...board].sort((a, b) => ((b.name === steveName) - (a.name === steveName)) * (own || cast?.flip ? -1 : 1))) if (!seen.order.includes(p.name)) seen.order.push(p.name);
  if (!seen.order.length) return { waiting: true, id: g.id, players: [{ ...identity('Steve', { steve: true, model: g.model ?? '' }), ...picked(true), sub: g.deck ?? '', ready: true }], note: g.error ?? g.starting ?? '' };
  const names = seen.order, pod = names.length > 2;
  const running = g.status === 'running' || g.status === 'starting';
  const state = own ?? table.seat_state ?? mine?.seat ?? {};
  const all = board.flatMap(p => p.battlefield ?? []);

  // Who attacks whom. A planeswalker is attacked through whoever controls it.
  const attacking = new Map(), beams = new Map();
  for (const group of running ? state.combat ?? [] : []) {
    let to = names.indexOf(group.defending);
    if (to < 0) to = names.indexOf(board.find(p => (p.battlefield ?? []).some(c => c.name === group.defending || (group.defending_id != null && c.id === group.defending_id)))?.name);
    for (const a of group.attackers ?? []) {
      if (to < 0 || !all.some(c => c.id === a.id)) continue;
      attacking.set(String(a.id), to);
      const b = beams.get(to) ?? { to, n: 0, blocked: 0 };
      b.n++; if (group.blocked || group.blockers?.length) b.blocked++;
      beams.set(to, b);
    }
  }
  const fight = new Map();
  for (const g of running ? state.combat ?? [] : []) {
    const by = [...new Set((g.blockers ?? []).map(b => shortName(b.name)))].join(', '), on = [...new Set((g.attackers ?? []).map(a => shortName(a.name)))].join(', ');
    for (const a of g.attackers ?? []) if (by || g.blocked) fight.set(String(a.id), by ? `🛡 Blocked by ${by}` : '🛡 Blocked');
    for (const b of g.blockers ?? []) fight.set(String(b.id), `🛡 Blocks ${on}`);
  }
  const stack = running ? state.stack ?? [] : [], aims = stackTargets(stack, board);
  const hosts = new Set(all.flatMap(c => (c.attachments ?? []).map(a => String(a.id ?? ''))));
  const attached = new Set([...hosts].filter(id => id && all.some(c => String(c.id) === id)));

  const players = names.map((name, i) => {
    const p = board.find(x => x.name === name) ?? { gone: true };
    const steve = name === steveName;
    const commanders = p.commanders ?? [];
    const place = c => isLand(c) && !(c.power != null && c.power !== '') ? 'land' : classifyPermanent(c) === 'creature' ? 'cr' : 'o';
    const sort = kind => tiles((p.battlefield ?? []).filter(c => place(c) === kind), { attacking, attached, commanders, fight, aims: aims.cards, marks });
    const lands = (p.battlefield ?? []).filter(c => place(c) === 'land');
    const open = hands === 'all' || (hands === 'auto' && (!human || !steve));
    const held = steve ? own ? table.seat_board?.find(x => x.name === name)?.hand : p.hand : (mine?.seat?.board ?? []).find(x => x.is_you && x.name === name)?.hand ?? mine?.seat?.prompt?.your_hand ?? table.steven?.hand;
    const size = p.hand_size ?? held?.length ?? 0;
    const marked = c => { const mark = marks.get(String(c.id)); return mark && { mark, ...(mark.why && { why: mark.why }) }; };
    const known = open ? (held ?? []).slice(0, size).map(c => ({ ...words(c), ...marked(c), n: c.name, id: String(c.id ?? ''), ...(c.power != null && c.power !== '' && { pt: `${c.power}/${c.toughness}` }) })) : [];
    // His commander waits with his hand, because that is where he casts it from.
    const waits = own && !steve && Array.isArray(p.command_zone) ? p.command_zone.filter(c => c?.id != null && c.name).map(c => ({ ...words(c), ...marked(c), n: c.name, id: String(c.id), cmd: true, note: '👑 Commander', ...(c.power != null && c.power !== '' && { pt: `${c.power}/${c.toughness}` }) })) : [];
    const listed = list => (list ?? []).map(c => c.name ?? c).filter(Boolean);
    const cmdr = Object.entries(p.commander_damage_from ?? {}).sort((a, b) => b[1] - a[1])[0];
    return { ...identity(name, { steve, model: steve ? inMatch?.seats?.steve?.plays ?? g.model ?? '' : table.steven && table.steven.model !== g.model ? table.steven.model ?? '' : '', i }), ...picked(steve), xmage: name,
      sub: pod ? commanders.join(' + ') : (steve ? g.deck : g.opponent_deck) ?? '',
      life: p.life ?? 0, out: Boolean(p.gone || p.has_lost || p.life <= 0), lib: p.library_size ?? 0, gy: p.graveyard?.length ?? 0, handSize: size,
      ...(own && { seat: steve ? 'him' : 'me', mark: marks.get(steve ? 'him' : 'me') }),
      hand: [...waits, ...known, ...Array(Math.max(0, size - known.length)).fill(null)],
      cr: sort('cr'), o: sort('o'), lands: sort('land').sort((a, b) => a.n.localeCompare(b.n)),
      up: lands.filter(c => !c.tapped).length, all: lands.length, u: [...new Set(lands.map(c => c.name).filter(n => !BASIC.test(n)))].slice(0, 3),
      zone: (p.command_zone ?? []).map(c => c.name).filter(n => commanders.includes(n)), tax: p.commander_tax ?? 0,
      grave: listed(p.graveyard), exile: listed(p.exile), pool: Object.entries(p.mana_pool ?? {}).filter(([, n]) => Number(n) > 0).map(([k, n]) => `{${k[0].toUpperCase() === 'B' && /^blue$/iu.test(k) ? 'U' : k[0].toUpperCase()}}`.repeat(Math.min(6, Number(n)))).join(''),
      aim: [...new Set([...(aims.players.get(name) ?? []), ...(aims.hands.get(name) ?? [])].map(a => a.source))].join(', '), ...(cmdr && { cmdr: { n: cmdr[1], by: cmdr[0] } }) };
  });
  const label = text => players.reduce((t, p) => p.xmage === p.name ? t : t.replace(new RegExp(`(?<![\\p{L}])${p.xmage}(?![\\p{L}\\d])`, 'gu'), p.name), String(text));

  // The last thing that happened, and why when Steve's reasoning did it, in either chair.
  const told = [...(table.speechHistory ?? []).flatMap(h => h.narration ?? []), ...(table.steven?.narration ?? [])];
  const history = mine?.seat?.log || (table.speechHistory ?? []).map(h => `${h.text}${(h.narration ?? []).filter(n => !h.text.includes(n.line)).map(n => `\n - ${n.line}`).join('')}`).join('\n');
  const done = deeds(history, names).at(-1);
  const stopped = g.result?.end_reason === 'stopped';
  const won = stopped ? null : g.result?.winner === 'steve' ? names.indexOf(steveName) : g.result?.winner === 'opponent' && !pod ? names.findIndex(n => n !== steveName) : null;
  const active = names.indexOf(state.active_player ?? state.active);
  let now = done ? { who: names.indexOf(done.who), do: `${label(done.did)}${done.x > 1 ? ` ×${done.x}` : ''}`, why: human && hands !== 'all' ? '' : label(told.findLast(n => n.line === done.line)?.why ?? '') } : { who: Math.max(0, active), do: attacking.size ? 'is attacking' : 'has the turn', why: '' };
  const decided = Boolean(inMatch && Math.max(inMatch.score.steve, inMatch.score.guest) >= inMatch.need);
  const played = inMatch ? inMatch.games.findIndex(x => x.id === g.id) : -1;
  if (!running) now = won != null && won >= 0 ? { who: won, do: decided || !inMatch ? pod ? 'wins the pod' : inMatch?.best_of > 1 ? 'wins the match' : 'wins the game' : 'takes this game', why: '' } : { who: Math.max(0, active), do: 'was the last to move', why: g.error || stopped ? 'The game stopped early.' : 'The game is over.' };

  const target = t => label(String(t?.name ?? t).replace(/\s*\(you\)\s*$/u, '').replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/gu, ''));
  const pile = stack.map((s, i) => ({ key: String(s.id ?? i), n: s.source_card ?? s.name ?? s.description ?? 'Something', ability: Boolean(s.ability_text), who: names.indexOf(s.owner), ids: [String(s.id ?? '')], ...(marks.has(String(s.id)) && { mark: marks.get(String(s.id)) }),
    name: s.source_card ?? s.name ?? '', cost: s.ability_text ? '' : s.mana_cost ?? '', lines: rulesText(s.ability_text ? [s.ability_text] : s.rules, s.source_card ?? s.name),
    // XMage lists an ability's controller as its "target" when the text targets nothing (environment 48).
    to: s.ability_text && !/\btarget/iu.test(s.ability_text) ? [] : [...new Set((s.targets ?? []).map(target))] }));
  const spell = running ? (state.stack ?? []).find(s => !s.ability_text && s.name) : null;
  return { id: g.id, pod, running, players, stack: pile, on: active, ph: phaseIndex(state), turn: state.turn ?? null, now,
    beams: [...beams.values()].map(b => ({ to: b.to, label: `⚔️ ${b.n} attacker${b.n === 1 ? '' : 's'}${b.blocked ? ` · ${b.blocked} blocked` : ''}` })),
    talk: (mine || inMatch ? play?.talk ?? [] : []).map(l => ({ who: l.seat === 'steve' ? names.indexOf(steveName) : names.findIndex(n => n !== steveName), text: l.text, n: l.n })),
    score: inMatch ? { of: inMatch.best_of, n: played >= 0 ? inMatch.games.slice(0, played + 1).filter(x => x.winner).length || 1 : inMatch.number, won: names.map(n => (n === steveName ? inMatch.score.steve : inMatch.score.guest)) } : null,
    win: !running && won != null && won >= 0 ? { who: won, match: decided || !inMatch } : null,
    pop: spell ? { id: String(spell.id ?? spell.name), n: spell.name, cost: spell.mana_cost ?? '', rules: spell.rules ?? [], who: names.indexOf(spell.owner) } : null };
}

/** A past game's observations as the live table would have sent them, so the layout can be tried on real boards. */
export function replayTable(history, i) {
  const o = history.observations[i];
  const n = history.decisions?.findLast(d => d.state_revision != null && d.state_revision <= o.revision)?.n ?? 0;
  const told = (history.events ?? []).filter(e => e.at_decision <= n && /^\s*- /mu.test(e.history)).slice(-6).map(e => ({ text: e.history }));
  return { game: { id: history.id, status: 'running', opponent: history.table?.opponent, deck: history.table?.deck, opponent_deck: history.table?.opponent_deck ?? history.table?.opponent, model: history.table?.model },
    seat_board: o.board, seat_state: { turn: o.turn, phase: o.phase, step: o.step, active_player: o.active_player, stack: o.stack, combat: o.combat }, speechHistory: told };
}

/** Where a decision happened in a recording: the last position seen by then. 0 when it isn't known. */
export function boardAt(history, n) {
  const revision = history.decisions?.find(d => d.n === n)?.state_revision;
  return revision == null ? 0 : Math.max(0, history.observations.findLastIndex(o => o.revision <= revision));
}
