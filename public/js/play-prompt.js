// What the game is asking Brad, in the Table's words. No drawing here, so it can be tested on its own.

/** Which way the page asks this prompt. */
export function promptKind(p) {
  if (!p) return 'wait';
  if (p.action_type === 'GAME_SELECT') return p.why === 'attack' || p.why === 'block' ? p.why : p.why === 'main' ? 'main' : 'respond';
  if (p.pile1 || p.pile2) return 'pile';
  if (p.response_type === 'multi_amount') return 'split';
  if (p.response_type === 'amount') return 'amount';
  if (/^GAME_PLAY_X?MANA$/u.test(p.action_type)) return 'mana';
  // XMage asks this as a target, and with no words on the board nobody knew to click a name (Brad, 2026-12-30).
  if (p.action_type === 'GAME_TARGET') return /starting player/iu.test(p.message) && (p.choices ?? []).length > 1 && p.choices.every(c => c.target_type === 'player') ? 'start' : 'target';
  if (p.action_type === 'GAME_ASK' && /^Mulligan/iu.test(p.message)) return 'mulligan';
  if (p.response_type === 'boolean') return 'ask';
  return 'pick';
}

/** The game's text without its markup: no tags, no internal icon codes. */
export const plain = text => String(text ?? '').replace(/<br\s*\/?>/giu, '\n').replace(/<[^>]+>/gu, '').replace(/\bICON_GOOD/gu, '✅ ').replace(/\bICON_BAD/gu, '❌ ').replace(/\bICON_(?:RESTRICT|REQUIRE|DUNGEON_ROOM_CURRENT|DUNGEON_ROOM_NEXT)/gu, '').replace(/[ \t]+/gu, ' ').trim();

/** A card's rules as the table has them now, naming the card and dropping the engine's blank separators. */
export const rulesOf = c => (c.rules ?? []).map(r => plain(r).replaceAll('{this}', c.name)).filter(r => r && r !== ':');

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The line in the middle and the big button for a prompt. `go`: { label, reply, space } where space says the Space key
 * may press it (never for anything that gives something up). `alt` is the smaller button above it.
 */
export function controlsFor(p, { yourTurn, phase, attackers = [], blocks = [], canAttack = 0, paying = null, tapping = false, pool = '', them = 'Steve' } = {}) {
  const kind = promptKind(p);
  const no = { choice: 'no' };
  if (paying) return { hint: `Click the lands that pay for ${paying.name}.`, go: { label: paying.lands ? `Cast with ${plural(paying.lands, 'land')}` : pool ? 'Cast with what’s floating' : 'Pick lands', local: 'pay', off: !paying.lands && !pool }, alt: { label: 'Never mind', local: 'unpay' } };
  // Moving on empties the pool, so with mana floating nothing that moves on is a slip of the Space key away (2027-01-01).
  if (pool && ['main', 'respond'].includes(kind)) { const c = controlsFor(p, { yourTurn, phase, them }); return { ...c, hint: tapping ? 'Keep tapping, or cast something with it.' : 'You have mana floating. Spend it, or it’s gone when you move on.', go: { ...c.go, space: false } }; }
  if (tapping && ['main', 'respond'].includes(kind)) return { ...controlsFor(p, { yourTurn, phase, them }), hint: 'Click anything glowing to make mana with it. Then cast.' };
  if (kind === 'main') return yourTurn && phase === 'Main'
    ? { hint: 'Your main phase. Anything glowing can be played.', go: { label: 'Go to combat', reply: no, space: true }, alt: { label: 'End turn', reply: { ...no, end_turn: true } } }
    : { hint: 'Second main phase. Anything else?', go: { label: 'End turn', reply: { ...no, end_turn: true }, space: true } };
  if (kind === 'attack') return { hint: 'Who attacks? Click your creatures.', go: { label: attackers.length ? `Attack with ${attackers.length}` : 'No attack', reply: attackers.length ? { attackers: attackers.join(',') } : no, space: true },
    alt: attackers.length < canAttack ? { label: 'All of them', local: 'all' } : null };
  if (kind === 'block') return { hint: (p.incoming ?? []).length === 1 ? `${p.incoming[0].name} is coming at you. Click a creature to block with it.` : 'Block? Click your creature, then the attacker.',
    go: { label: blocks.length ? 'Block!' : 'No blocks', reply: blocks.length ? { blockers: blocks.map(b => b.join(':')).join(',') } : no, space: true } };
  if (kind === 'respond') {
    const hint = { respond: 'Respond, or let it happen?', combat: 'Combat. Anything before damage?', end: `${them}’s end step. Last chance to do something.`, stop: `${phase ?? 'This step'}. Do anything?` }[p.why] ?? 'You could act here.';
    return { hint, go: { label: p.why === 'respond' ? 'Let it happen' : 'Continue', reply: no, space: true } };
  }
  if (kind === 'target') {
    const free = p.required !== true || p.can_cancel === true;
    const done = /up to|selected|any number/iu.test(p.message);
    return { hint: plain(p.message) || 'Pick a target.', go: free ? { label: done ? 'Done' : 'Cancel', reply: no, space: /selected:? [1-9]/iu.test(p.message) } : { label: 'Pick one', off: true } };
  }
  if (kind === 'mana') return { hint: `${plain(p.message)}. Click a land to pay.`, go: { label: 'Take it back', reply: no } };
  return { hint: plain(p?.message) || (kind === 'wait' ? '' : 'Your choice.'), go: { label: kind === 'wait' ? '…' : 'Answer above', off: true } };
}

/** Everything clickable for a prompt: card id -> the choice's own key. Players go under "me" and "him", or "p:Name" at a table of four. */
export function clickTargets(p, { many = false } = {}) {
  const out = new Map();
  for (const c of p?.choices ?? []) {
    const key = String(c.id ?? c.index);
    if (c.target_type === 'player') out.set(c.is_you ? 'me' : many ? `p:${c.name}` : 'him', { key, choices: [c] });
    else if (c.id != null && c.id !== 'all') { const had = out.get(key); had ? had.choices.push(c) : out.set(key, { key, choices: [c] }); }
  }
  return out;
}

/** The choices that aren't lying on the table or in his hand (a library search, a graveyard card): the panel shows them. */
export function offTable(p, visible) {
  return (p?.choices ?? []).filter(c => c.target_type !== 'player' && c.choice_type !== 'special' && (c.id == null || !visible.has(String(c.id))));
}

/** XMage offers a companion by its deck rule alone, because the card waits outside the game. */
const COMPANIONS = [[/even mana values/u, 'Gyruda, Doom of Depths'], [/same mana symbol/u, 'Jegantha, the Wellspring'], [/Cat, Elemental/u, 'Kaheera, the Orphanguard'], [/mana value 3 or greater/u, 'Keruga, the Macrosage'], [/mana value 2 or less/u, 'Lurrus of the Dream-Den'],
  [/different name/u, 'Lutri, the Spellchaser'], [/odd mana values/u, 'Obosh, the Preypiercer'], [/shares a card type/u, 'Umori, the Collector'], [/twenty cards more/u, 'Yorion, Sky Nomad'], [/activated ability/u, 'Zirda, the Dawnwaker']];
/** The same choice with the companion's own name on it, or untouched. */
export function named(c) {
  if (!/^Not on the board shown: Companion\b/u.test(c.name ?? '')) return c;
  return { ...c, name: COMPANIONS.find(([rule]) => rule.test(c.name))?.[1] ?? 'Your companion', companion: true };
}

/** A land's mana abilities in the order the game lists them. */
export const manaLines = c => (c.rules ?? []).map(plain).filter(r => /^[^:]*:\s*Add\b/iu.test(r));

/** Mana made and not spent yet, as symbols. The bridge writes the colors out in words. */
export const poolOf = p => Object.entries(p?.mana_pool ?? {}).filter(([, n]) => Number(n) > 0).map(([k, n]) => `{${/^blue$/iu.test(k) ? 'U' : k[0].toUpperCase()}}`.repeat(Math.min(12, Number(n)))).join('');

/** Clicking a land that pays: picked, then its next color, then off. Taps are { id, at, label }; label only when there's a choice. */
export function nextTap(taps, c) {
  const id = String(c.id), lines = manaLines(c), had = taps.find(t => t.id === id), at = had ? had.at + 1 : 0;
  if (had && at >= Math.max(lines.length, 1)) return taps.filter(t => t !== had);
  const label = lines.length > 1 ? [...lines[at].split(/\bAdd\b/iu)[1].matchAll(/\{[^}]+\}/gu)].join('') || '★' : '';
  const next = { id, at, label };
  return had ? taps.map(t => (t === had ? next : t)) : [...taps, next];
}
/** The bridge's form: "p1:1,p2", where the number picks the ability on a land that has several. */
export const landPlan = taps => taps.map(t => (t.label ? `${t.id}:${t.at}` : t.id)).join(',');
