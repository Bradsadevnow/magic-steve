// The Stats page's 🧠 Track records (M-14, Brad 2026-12-15): per deck, facts from the game records about each memory
// (games it came up in, times it was in his prompt, times he named it), Brad's ratings, the record check, and the score
// recall ranks it by. Crowding (in his prompt at more than half his decisions) lights up 🔥. GET /api/magic/track-records.
// The "did he follow it?" column and its 🔎 Check were retired the same day (Brad: "that's theater").

const SOURCE = { play: '🎮 play', brew: '🧪 brew', coaching: '🎓 coaching', record: '📜 record', reflection: '💭 reflection' };
const CHECK = { grounded: '✓ record backs it', contradicted: '✗ record contradicts it' };
const COLUMNS = [
  ['id', 'Memory'], ['recalled_games', 'Games'], ['injected', 'In prompt'], ['cited', 'Named'],
  ['ratings', 'Your rating'], ['score', 'Track record'],
];

export class TrackRecords {
  constructor(document, { fetchJson = (url, init) => fetch(url, init).then(r => r.json()) } = {}) {
    this.document = document;
    this.fetchJson = fetchJson;
    const get = id => document.getElementById(id);
    this.root = get('track-records');
    this.deckSelect = get('track-deck');
    this.gamesEl = get('track-games');
    this.table = get('track-table');
    this.principlesEl = get('track-principles');
    this.status = get('track-status');
    this.filter = 'all';
    this.sort = { key: 'injected', dir: -1 };
    this.deck = null;
    this.data = null;
    this.deckSelect?.addEventListener('change', () => { this.deck = this.deckSelect.value; void this.load(); });
    for (const b of this.root?.querySelectorAll?.('[data-track-filter]') || []) {
      b.addEventListener('click', () => {
        this.filter = b.dataset.trackFilter;
        for (const o of this.root.querySelectorAll('[data-track-filter]')) {
          o.classList.toggle('is-on', o === b);
          o.setAttribute('aria-pressed', String(o === b));
        }
        this.drawTable();
      });
    }
  }

  el(tag, className, text) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  async load() {
    if (!this.root) return null;
    this.status.textContent = 'Reading his track records…';
    let data;
    try {
      data = await this.fetchJson(`/api/magic/track-records${this.deck ? `?deck=${encodeURIComponent(this.deck)}` : ''}`);
    } catch (error) { data = { ok: false, error: error.message }; }
    if (!data?.ok) { this.status.textContent = data?.error || 'Track records are unavailable.'; return null; }
    this.render(data);
    return data;
  }

  render(data) {
    this.data = data;
    this.deck = data.records?.deck_id ?? null;
    this.deckSelect.replaceChildren(...(data.decks || []).map(d => {
      const o = this.el('option', null, `${d.name} · ${d.games} game${d.games === 1 ? '' : 's'}`);
      o.value = d.deck_id;
      o.selected = d.deck_id === this.deck;
      return o;
    }));
    if (!data.records) {
      this.status.textContent = 'No Commander games yet. Deal one at the Table ✨';
      this.gamesEl.replaceChildren(); this.table.replaceChildren(); this.principlesEl.replaceChildren();
      return;
    }
    this.drawGames();
    this.drawTable();
    this.drawPrinciples();
  }

  drawGames() {
    const games = this.data.records.games;
    this.gamesEl.replaceChildren(...games.map(g => {
      const won = g.winner === 'steve';
      const lost = g.winner === 'opponent';
      const li = this.el('li', `track-game ${won ? 'is-won' : lost ? 'is-lost' : 'is-none'}${g.run_mode === 'benchmark' ? ' is-bench' : ''}`);
      const when = g.id.slice(5, 16).replace('_', ' ').replace(/-(\d\d)$/u, ':$1');
      li.append(
        this.el('span', 'track-game-face', won ? '🏆' : lost ? '🥀' : '🃏'),
        this.el('span', 'track-game-when', `${when} UTC`),
        this.el('span', 'track-game-meta', `${g.run_mode ?? '?'}${g.revision != null ? ` · r${g.revision}` : g.memory_mode === 'empty' ? ' · empty' : ''} · ${g.asked} asked`),
      );
      li.append(this.el('span', 'track-game-checked is-muted', g.recalls ? `${g.recalls} recalls · ${g.cited} named` : g.memory_mode === 'empty' ? 'no memory' : 'no recalls'));
      li.title = g.id;
      return li;
    }));
  }

  rows() {
    const { memories, games } = this.data.records;
    const rows = memories.filter(m => {
      if (this.filter === 'crowding') return m.crowded_games > 0;
      if (this.filter === 'untested') return !m.ratings.length && m.check === 'unchecked';
      if (this.filter === 'tested') return m.ratings.length || m.check !== 'unchecked';
      return true;
    });
    const value = (m, key) => (key === 'ratings' ? (m.ratings.length ? m.ratings.reduce((a, r) => a + r.score, 0) / m.ratings.length : -1)
      : m[key]);
    const { key, dir } = this.sort;
    rows.sort((a, b) => (value(a, key) > value(b, key) ? dir : value(a, key) < value(b, key) ? -dir : a.id - b.id));
    this.status.textContent = `${memories.length} memories · ${games.length} games · showing ${rows.length}`;
    return rows;
  }

  drawTable() {
    if (!this.data?.records) return;
    const head = this.el('tr');
    for (const [key, label] of COLUMNS) {
      const th = this.el('th', null);
      const b = this.el('button', `track-sort${this.sort.key === key ? ' is-on' : ''}`, `${label}${this.sort.key === key ? (this.sort.dir < 0 ? ' ▾' : ' ▴') : ''}`);
      b.type = 'button';
      b.addEventListener('click', () => {
        this.sort = { key, dir: this.sort.key === key ? -this.sort.dir : -1 };
        this.drawTable();
      });
      th.append(b);
      head.append(th);
    }
    const body = this.el('tbody');
    const share = this.data.records.crowding_share;
    for (const m of this.rows()) {
      const tr = this.el('tr', `track-row${m.crowded_games ? ' is-crowding' : ''}`);
      const memo = this.el('td', 'track-memory');
      const tags = this.el('span', 'track-tags');
      tags.append(this.el('span', 'track-pill', `#${m.id}`), this.el('span', 'track-pill is-source', SOURCE[m.source] ?? m.source));
      if (m.crowded_games) tags.append(this.el('span', 'track-pill is-fire', `🔥 ${Math.round(m.top_share * 100)}% of decisions`));
      if (CHECK[m.check]) tags.append(this.el('span', `track-pill is-${m.check}`, CHECK[m.check]));
      memo.append(tags, this.el('span', 'track-fact', m.fact));
      memo.title = m.crowded_games ? `In his prompt at more than ${Math.round(share * 100)}% of his decisions in ${m.crowded_games} game(s).` : '';
      const rated = this.el('td', 'track-num', m.ratings.length ? m.ratings.map(r => `${r.score}/4`).join(' ') : '—');
      rated.title = m.ratings.map(r => `${r.label} (game ${r.game} #${r.n})`).join('\n');
      const score = this.el('td', 'track-score');
      const bar = this.el('span', 'track-bar');
      const fill = this.el('span', `track-bar-fill${m.score > 0.55 ? ' is-up' : m.score < 0.45 ? ' is-down' : ''}`);
      fill.style.width = `${Math.round(m.score * 100)}%`;
      bar.append(fill);
      score.append(bar, this.el('span', 'track-score-num', m.score.toFixed(2)));
      tr.append(memo, this.el('td', 'track-num', String(m.recalled_games)), this.el('td', 'track-num', String(m.injected)),
        this.el('td', 'track-num', String(m.cited)), rated, score);
      body.append(tr);
    }
    const thead = this.el('thead');
    thead.append(head);
    this.table.replaceChildren(thead, body);
  }

  drawPrinciples() {
    const list = this.data.records.principles;
    if (!list.length) { this.principlesEl.replaceChildren(this.el('li', 'subtext', 'No principles were shown in these games yet.')); return; }
    this.principlesEl.replaceChildren(...list.map(p => {
      const li = this.el('li', 'track-principle');
      li.append(this.el('span', 'track-pill is-knowledge', p.standing ?? 'gone'), this.el('span', 'track-fact', p.title),
        this.el('span', 'track-principle-num', `${p.shown} decisions · ${p.games} game${p.games === 1 ? '' : 's'}`));
      return li;
    }));
  }
}
