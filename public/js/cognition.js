/**
 * Cognition: whose plans to look at (2026-12-31, Brad: "this won't show anybody but the gpt api/craig/craig2 … really
 * anything that uses steves machinery"). A player's chip, one of their games, and the Planner showing it. Players who
 * choose their moves directly keep no plan, so they aren't here. The Bench's own games sit under one chip.
 */
const BENCH = 'Bench';
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
const button = (cls, text, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };
const model = name => String(name ?? '').split('/').pop().replace(/-GGUF$/iu, '');
const day = at => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const ended = g => g.live ? '● live now' : g.won === true ? '🏆 won' : g.won === false ? g.place && g.against?.length > 1 ? `finished ${['1st', '2nd', '3rd', '4th'][g.place - 1] ?? `${g.place}th`}` : '🥀 lost' : 'no result';

/** One row per game a player planned in, newest first, grouped by who played it. */
export function byPlayer({ seats = [], games = [] } = {}) {
  const players = new Map();
  for (const g of seats) (players.get(g.player) ?? players.set(g.player, []).get(g.player)).push({ ...g, label: [day(g.started_at), `vs ${g.against.join(', ')}`, ended(g)].filter(Boolean).join(' · ') });
  if (games.length) players.set(BENCH, games.map(g => ({ id: g.id, player: BENCH, deck: g.deck, won: g.winner ? g.winner === 'steve' : null, live: false, hidden: false,
    label: [day(`${g.id.slice(0, 10)}T${g.id.slice(11, 19).replaceAll('-', ':')}Z`), g.deck, g.winner === 'steve' ? '🏆 won' : g.winner === 'opponent' ? '🥀 lost' : 'no result'].filter(Boolean).join(' · ') })));
  return players;
}

export function createCognition({ host, api = async url => (await fetch(url)).json() } = {}) {
  if (!host) return null;
  let players = new Map(), who = null, game = null, shown = false, src = '', moment = null;
  const peeked = new Set();
  const chips = el('div', 'cog-players'), pick = el('select', 'cog-select'), full = el('a', 'btn sm quiet', '↗ Own tab'), frame = el('iframe', 'cog-frame'), cover = el('div', 'card cog-cover'), empty = el('p', 'card cog-empty', 'No plans yet. They show up here once GPT, Craig or CraigTwo plays a game at the Table.');
  chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Player');
  pick.setAttribute('aria-label', 'Game');
  frame.title = 'Planner'; full.target = 'steve-planner';
  const bar = el('div', 'cog-bar');
  bar.append(chips, pick, button('btn sm quiet', '↻', () => void load()), full);
  bar.children[2].title = 'Look for new games'; bar.children[2].setAttribute('aria-label', 'Look for new games');
  host.replaceChildren(bar, empty, cover, frame);

  function draw() {
    chips.replaceChildren(...[...players].map(([name, list]) => {
      const chip = button(`cog-player${name === who ? ' active' : ''}${list.some(g => g.live) ? ' is-live' : ''}`, name, () => { who = name; game = players.get(name)[0]?.id ?? null; draw(); });
      chip.setAttribute('aria-pressed', String(name === who));
      if (name !== BENCH) chip.title = model(list[0]?.model);
      chip.append(el('span', 'cog-count', String(list.length)));
      return chip;
    }));
    const list = players.get(who) ?? [], g = list.find(x => x.id === game) ?? null, covered = Boolean(g?.hidden && !peeked.has(g.id));
    pick.replaceChildren(...list.map(x => { const o = el('option', null, x.label); o.value = x.id; o.selected = x.id === game; return o; }));
    empty.hidden = players.size > 0; bar.hidden = !players.size; cover.hidden = !covered; frame.hidden = !g || covered; full.hidden = frame.hidden;
    if (covered) cover.replaceChildren(el('p', 'table-lock-face', '🙈'), el('h3', null, 'You’re in this game'), el('p', 'subtext', `This would show ${who}’s hand and plans. It opens when the game ends.`), button('btn sm quiet', 'Show it anyway', () => { peeked.add(g.id); draw(); }));
    const want = g && !covered ? `/planner.html?${new URLSearchParams({ game: g.id, player: who, ...(moment && { decision: moment }), ...(g.live && { live: '1' }), ...(peeked.has(g.id) && { peek: '1' }) })}` : '';
    full.href = want || '#';
    // Away from the page the frame is empty, so nothing keeps asking the server.
    const next = shown && want ? `${want}&embed=1` : 'about:blank';
    if (next !== src) { src = next; frame.src = next; }
  }
  async function load() {
    try {
      const data = await api('/api/magic/recent');
      if (!data?.ok) return;
      players = byPlayer(data);
      const live = [...players].find(([, list]) => list.some(g => g.live));
      if (!players.has(who)) { who = live?.[0] ?? [...players.keys()][0] ?? null; game = null; }
      if (!players.get(who)?.some(g => g.id === game)) game = players.get(who)?.[0]?.id ?? null;
      draw();
    } catch { /* the next look finds it */ }
  }
  /** Opens one game at one decision, from a bug report. */
  async function open(id, n) {
    await load();
    const at = [...players].find(([, list]) => list.some(g => g.id === id));
    if (at) who = at[0]; else { players.set(BENCH, [{ id, label: id, player: BENCH }, ...players.get(BENCH) ?? []]); who = BENCH; }
    game = id; moment = n; draw(); moment = null;
  }
  draw();
  return { load, open, setVisible(on) { if (on === shown) return; shown = on; if (on) void load(); else draw(); } };
}
