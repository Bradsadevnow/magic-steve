// The Stats tab (2026-12-13, D-021): Steve's record, counted fresh by GET /api/magic/stats. Hero tiles up top
// (record, first try, recovery, your average score), then his decks with their cover art, your scores as a glowing
// line, the splits by rung, run and colour, and his recent games.

const ART = name => `/api/magic/art?name=${encodeURIComponent(name)}`;
const COLOR_NAME = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colourless', '?': 'Unknown' };
const RUN_NAME = { coaching: 'Coaching', autonomous: 'Autonomous', benchmark: 'Benchmark' };
const SCORE_WORD = ['Blunder', 'Weak', 'Okay', 'Good', 'Great'];

const show = v => (v == null ? '—' : `${v}%`);

export class MagicStats {
  constructor(document, { fetchJson = url => fetch(url).then(r => r.json()) } = {}) {
    this.document = document;
    this.fetchJson = fetchJson;
    const get = id => document.getElementById(id);
    this.hero = get('stats-hero');
    this.decks = get('stats-decks');
    this.chart = get('stats-score-chart');
    this.scoreNote = get('stats-score-note');
    this.splits = get('stats-splits');
    this.recent = get('stats-recent');
    this.status = get('stats-status');
  }

  el(tag, className, text) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  pips(colors) {
    const box = this.el('span', 'deck-tile-pips');
    for (const c of String(colors || '?').split('')) box.append(this.el('span', `mana-pip pip-${c}`, c));
    return box;
  }

  /** A bar split into wins and losses, so a 1–0 deck and a 9–8 deck look different. */
  winBar(row) {
    const bar = this.el('div', 'stats-winbar');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `${row.wins} won, ${row.losses} lost`);
    const total = Math.max(1, row.wins + row.losses);
    const won = this.el('span', 'stats-winbar-won');
    won.style.width = `${(row.wins / total) * 100}%`;
    const lost = this.el('span', 'stats-winbar-lost');
    lost.style.width = `${(row.losses / total) * 100}%`;
    bar.append(won, lost);
    return bar;
  }

  async load() {
    if (!this.hero) return null;
    this.status.textContent = 'Counting his games…';
    let data;
    try { data = await this.fetchJson('/api/magic/stats'); } catch (error) { data = { ok: false, error: error.message }; }
    if (!data?.ok) { this.status.textContent = data?.error || 'Stats are unavailable.'; return null; }
    this.render(data);
    return data;
  }

  render(data) {
    const o = data.overall;
    this.status.textContent = o.games
      ? `${o.games} finished game${o.games === 1 ? '' : 's'}${data.unfinished ? ` · ${data.unfinished} unfinished not counted` : ''} · counted fresh from his game records.`
      : 'No finished games yet. Deal one at the Table and his record starts here ✨';
    this.drawHero(o);
    this.drawDecks(data.by_deck);
    this.drawScores(data.scores_over_time);
    this.drawSplits(data);
    this.drawRecent(data.recent);
  }

  drawHero(o) {
    const tile = (glyph, label, value, sub, tone) => {
      const t = this.el('div', `stats-tile stats-tile--${tone}`);
      t.append(this.el('span', 'stats-tile-glyph', glyph), this.el('span', 'stats-tile-value', value),
        this.el('span', 'stats-tile-label', label), this.el('span', 'stats-tile-sub', sub));
      return t;
    };
    const stars = o.score_avg == null ? '—' : `${o.score_avg.toFixed(1)}`;
    this.hero.replaceChildren(
      tile('🏆', 'Record', `${o.wins}–${o.losses}`, o.win_rate == null ? 'no results yet' : `${o.win_rate}% won`, 'gold'),
      tile('🎯', 'First try', show(o.first_try_pct), `of ${o.asked} decisions legal first time`, 'pink'),
      tile('🩹', 'Recovery', show(o.recovery_pct), o.failed ? `${o.failed} the runtime had to make` : 'retries that saved a miss', 'teal'),
      tile('⭐', 'Your score', stars, o.scored ? `average of ${o.scored} scored moves, out of 4` : 'no moves scored yet', 'violet'),
    );
  }

  drawDecks(rows) {
    this.decks.replaceChildren();
    if (!rows.length) { this.decks.append(this.el('li', 'subtext', 'His decks show here once he has played one.')); return; }
    for (const row of rows) {
      const li = this.el('li', 'stats-deck');
      if (row.cover) {
        const img = this.el('img', 'stats-deck-art');
        img.setAttribute('src', ART(row.cover));
        img.setAttribute('alt', '');
        img.setAttribute('loading', 'lazy');
        img.addEventListener?.('error', () => img.remove(), { once: true });
        li.append(img);
      }
      const info = this.el('div', 'stats-deck-info');
      const head = this.el('div', 'stats-deck-head');
      head.append(this.pips(row.colors), this.el('span', 'stats-deck-name', row.key));
      info.append(head, this.winBar(row),
        this.el('span', 'stats-deck-sub', `${row.wins}–${row.losses} · first try ${show(row.first_try_pct)} · recovery ${show(row.recovery_pct)}${row.score_avg != null ? ` · ⭐ ${row.score_avg.toFixed(1)}` : ''}`));
      li.append(info);
      this.decks.append(li);
    }
  }

  /** Your average score per game, as a glowing line with a dot per game (0 blunder … 4 great). */
  drawScores(points) {
    this.chart.replaceChildren();
    if (!points.length) {
      this.scoreNote.textContent = 'Score his moves in the Table’s Decision panel in Steve’s dock and your line grows here.';
      return;
    }
    const W = 320, H = 120, P = 14;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = this.document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'stats-score-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Your average score over ${points.length} game${points.length === 1 ? '' : 's'}`);
    const x = i => (points.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (points.length - 1));
    const y = v => H - P - (v / 4) * (H - 2 * P);
    for (let v = 0; v <= 4; v += 1) {
      const line = this.document.createElementNS(ns, 'line');
      for (const [k, val] of Object.entries({ x1: P, x2: W - P, y1: y(v), y2: y(v), class: 'stats-score-grid' })) line.setAttribute(k, val);
      svg.append(line);
    }
    if (points.length > 1) {
      const path = this.document.createElementNS(ns, 'polyline');
      path.setAttribute('points', points.map((p, i) => `${x(i)},${y(p.avg)}`).join(' '));
      path.setAttribute('class', 'stats-score-line');
      svg.append(path);
    }
    points.forEach((p, i) => {
      const dot = this.document.createElementNS(ns, 'circle');
      for (const [k, val] of Object.entries({ cx: x(i), cy: y(p.avg), r: 5, class: 'stats-score-dot' })) dot.setAttribute(k, val);
      const title = this.document.createElementNS(ns, 'title');
      title.textContent = `${p.deck} · ${p.avg.toFixed(1)} (${SCORE_WORD[Math.round(p.avg)] ?? ''}) over ${p.n} move${p.n === 1 ? '' : 's'}`;
      dot.append(title);
      svg.append(dot);
    });
    this.chart.append(svg);
    const last = points.at(-1);
    this.scoreNote.textContent = `Latest: ${last.avg.toFixed(1)} on ${last.deck} (${SCORE_WORD[Math.round(last.avg)] ?? ''}). 0 is a blunder, 4 is great.`;
  }

  drawSplits(data) {
    this.splits.replaceChildren();
    const group = (title, rows, name) => {
      if (!rows.length) return;
      const box = this.el('div', 'stats-split');
      box.append(this.el('h3', 'field-label', title));
      const list = this.el('ul', 'stats-split-list');
      for (const row of rows) {
        const li = this.el('li', 'stats-split-row');
        const label = this.el('span', 'stats-split-name');
        if (title === 'Colour') label.append(this.pips(row.key), this.el('span', null, ` ${COLOR_NAME[row.key] ?? row.key}`));
        else label.textContent = name(row.key);
        li.append(label, this.winBar(row), this.el('span', 'stats-split-num', `${row.wins}–${row.losses} · ${show(row.first_try_pct)} first try`));
        list.append(li);
      }
      box.append(list);
      this.splits.append(box);
    };
    group('Rung', data.by_rung, k => k.charAt(0).toUpperCase() + k.slice(1));
    group('Run', data.by_run, k => RUN_NAME[k] ?? k);
    group('Colour', data.by_color, k => k);
    if (!this.splits.children.length) this.splits.append(this.el('p', 'subtext', 'Nothing to split yet.'));
  }

  drawRecent(games) {
    this.recent.replaceChildren();
    if (!games.length) { this.recent.append(this.el('li', 'subtext', 'No finished games yet.')); return; }
    for (const g of games) {
      const li = this.el('li', `stats-game stats-game--${g.winner === 'steve' ? 'won' : g.winner === 'opponent' ? 'lost' : 'none'}`);
      const when = new Date(g.at);
      li.append(
        this.el('span', 'stats-game-result', g.winner === 'steve' ? 'WON' : g.winner === 'opponent' ? 'LOST' : '—'),
        this.el('span', 'stats-game-match', `${g.deck} vs ${g.opponent_deck}`),
        this.el('span', 'stats-game-meta', `${Number.isNaN(when.getTime()) ? g.at : when.toLocaleDateString()} · ${RUN_NAME[g.run] ?? g.run} · ${g.turns ?? '?'} turns · ${g.first_try}/${g.asked} first try${g.score_avg != null ? ` · ⭐ ${g.score_avg.toFixed(1)}` : ''}`),
      );
      this.recent.append(li);
    }
  }
}
