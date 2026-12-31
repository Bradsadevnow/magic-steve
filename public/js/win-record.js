/** The Workshop's records: who wins, and with which deck. Duels and pods are counted apart, since one in four is par in a pod. */
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
const score = (label, r) => (r.won + r.lost ? `${label} ${r.won}–${r.lost}` : null);

export function createWinRecord({ host, onDeck = () => {}, api = async url => (await fetch(url)).json() } = {}) {
  if (!host) return null;
  function line(r, open) {
    const li = el(open ? 'button' : 'div', 'win-row'), bar = el('span', 'win-bar'), fill = el('span'), share = Math.round(r.won / r.played * 100);
    if (open) { li.type = 'button'; li.addEventListener('click', open); }
    fill.style.width = `${share}%`; bar.append(fill); bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', `Won ${share}%`);
    li.append(el('b', '', r.name), bar, el('span', 'win-share', `${share}%`), el('small', '', [score('duels', r.duels), score('pods', r.pods)].filter(Boolean).join(' · ')));
    return li;
  }
  const card = (title, rows) => { const box = el('section', 'card win-card'); box.append(el('h2', '', title), ...rows); return box; };
  async function load() {
    try {
      const data = await api('/api/magic/wins');
      if (!data.ok) throw new Error(data.error);
      if (!data.games) { host.replaceChildren(card('🏆 Records', [el('p', 'subtext', 'No finished games yet.')])); return; }
      const rest = data.decks.slice(8), fold = el('details', 'win-more');
      if (rest.length) fold.append(el('summary', '', `${rest.length} more decks`), ...rest.map(d => line(d, d.id && (() => onDeck(d.id)))));
      host.replaceChildren(card('🏆 Players', data.players.length ? data.players.map(p => line(p)) : [el('p', 'subtext', 'Games at the Table count here.')]), card('🃏 Decks', [...data.decks.slice(0, 8).map(d => line(d, d.id && (() => onDeck(d.id)))), ...(rest.length ? [fold] : [])]),
        card('🕘 Last games', data.recent.slice(0, 8).map(g => { const p = el('p', 'win-recent'); p.append(el('b', '', g.winner ?? g.deck), ` beat ${g.against.join(', ') || (g.size > 2 ? 'the table' : 'the other deck')}`, el('small', '', g.winner ? g.deck : new Date(g.at).toLocaleDateString([], { month: 'short', day: 'numeric' }))); return p; })));
    } catch (e) { host.replaceChildren(card('🏆 Records', [el('p', 'subtext', `Could not count the games: ${e.message}`)])); }
  }
  return { load };
}
