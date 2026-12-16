// The Stats tab (2026-12-13, D-021): Steve's record, counted fresh by GET /api/magic/stats. Hero tiles up top
// (record, first try, recovery, your average score), then his decks with their cover art, your scores as a glowing
// line, the splits by rung, run and colour, and his recent games.

const ART = name => `/api/magic/art?name=${encodeURIComponent(name)}`;
const COLOR_NAME = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colourless', '?': 'Unknown' };
const RUN_NAME = { coaching: 'Coaching', autonomous: 'Autonomous', benchmark: 'Benchmark' };
const SCORE_WORD = ['Blunder', 'Weak', 'Okay', 'Good', 'Great'];

const show = v => (v == null ? '—' : `${v}%`);

export class MagicStats {
  constructor(document, { fetchJson = (url, options) => fetch(url, options).then(r => r.json()), onInspect } = {}) {
    this.document = document;
    this.fetchJson = fetchJson;
    this.onInspect = onInspect;
    const get = id => document.getElementById(id);
    this.hero = get('stats-hero');
    this.decks = get('stats-decks');
    this.chart = get('stats-score-chart');
    this.scoreNote = get('stats-score-note');
    this.splits = get('stats-splits');
    this.recent = get('stats-recent');
    this.status = get('stats-status');
    this.deckFilter = get('stats-deck-filter');
    this.experiments = get('stats-experiments');
    this.resources = get('stats-resources');
    this.runs = get('stats-runs');
    this.replayGame = get('stats-replay-game');
    this.replayDecision = get('stats-replay-decision');
    this.replayInspect = get('stats-replay-inspect');
    this.replayLaunch = get('stats-replay-launch');
    this.replayStatus = get('stats-replay-status');
    this.replayGame?.addEventListener('change', () => void this.loadReplayDecisions());
    this.replayDecision?.addEventListener('change', () => this.syncReplayButtons());
    this.replayInspect?.addEventListener('click', () => this.onInspect?.(this.replayGame.value, Number(this.replayDecision.value)));
    this.replayLaunch?.addEventListener('click', async () => {
      this.replayLaunch.disabled = true;
      try {
        await this.launchReplay({ game: this.replayGame.value, decision: Number(this.replayDecision.value), repeats: 3 });
      } catch (error) {
        this.replayStatus.textContent = error.message;
        this.syncReplayButtons();
      }
    });
    this.deckFilter?.addEventListener('change', () => void this.load());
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
    const deck = this.deckFilter?.value ?? '';
    const request = this.request = {};
    let data;
    try { data = await this.fetchJson(`/api/magic/stats?deck=${encodeURIComponent(deck)}`); } catch (error) { data = { ok: false, error: error.message }; }
    if (request !== this.request) return null;
    if (!data?.ok) { this.status.textContent = data?.error || 'Stats are unavailable.'; return null; }
    if (this.deckFilter) {
      this.deckFilter.replaceChildren(this.el('option', null, 'All decks'), ...(data.decks ?? []).map(name => this.el('option', null, name)));
      this.deckFilter.firstChild.value = '';
      this.deckFilter.value = deck;
    }
    this.render(data);
    if (this.experiments) void this.loadExperiments();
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
    if (data.diagnostics) this.drawDiagnostics(data.diagnostics);
  }

  diagnosticsTable(headers, rows) {
    const table = this.el('table', 'trace-table');
    const head = this.el('thead');
    const header = this.el('tr');
    header.append(...headers.map(text => this.el('th', null, text)));
    head.append(header);
    const body = this.el('tbody');
    for (const values of rows) {
      const row = this.el('tr');
      row.append(...values.map(value => this.el('td', null, value ?? '—')));
      body.append(row);
    }
    table.append(head, body);
    const scroll = this.el('div', 'trace-scroll');
    scroll.append(table);
    return scroll;
  }

  drawDiagnostics({ resources, runs }) {
    const ms = value => Number.isFinite(value) ? `${value} ms` : null;
    this.resources?.replaceChildren(this.diagnosticsTable(
      ['Stage', 'Timing samples', 'Median', 'p95', 'Peak', 'Measured input', 'Measured output', 'Token samples', 'Estimated samples'],
      resources.map(r => [r.stage, `${r.samples}/${r.rows}`, ms(r.p50), ms(r.p95), ms(r.peak),
        r.token_samples ? r.measured_input : null, r.token_samples ? r.measured_output : null, r.token_samples, r.estimated_samples])));
    this.runs?.replaceChildren(this.diagnosticsTable(
      ['Deck', 'Model', 'Environment', 'Memory revision', 'Games', 'Won', 'Lost', 'Other', 'Interrupted or open'],
      runs.map(r => [r.deck, r.model, r.environment, r.memory, r.games.length, r.won, r.lost, r.other, r.interrupted])));
  }

  action(text, click) {
    const button = this.el('button', 'btn quiet sm', text);
    button.type = 'button';
    button.addEventListener('click', click);
    return button;
  }

  replayOption(value, text) {
    const option = this.el('option', null, text);
    option.value = value;
    return option;
  }

  drawReplayGames(games) {
    if (!this.replayGame) return;
    const game = this.replayGame.value;
    const deck = this.deckFilter?.value;
    const choices = games.filter(row => !deck || row.deck === deck);
    const label = row => {
      const result = row.winner === 'steve' ? 'Win' : row.winner === 'opponent' ? 'Loss' : row.end ?? 'Open or interrupted';
      return `${row.deck ?? row.id} · ${result} · ${row.started_at ? new Date(row.started_at).toLocaleString() : row.id}`;
    };
    this.replayGame.replaceChildren(this.replayOption('', 'Choose a game'), ...choices.map(row => this.replayOption(row.id, label(row))));
    this.replayGame.value = choices.some(row => row.id === game) ? game : '';
    if (!this.replayGame.value) void this.loadReplayDecisions();
    else this.syncReplayButtons();
  }

  syncReplayButtons() {
    const choice = this.replayChoices?.find(row => String(row.n) === this.replayDecision.value);
    this.replayInspect.disabled = !choice;
    this.replayLaunch.disabled = !choice?.replayable || Boolean(this.replayWorker?.running);
    this.replayStatus.textContent = choice && !choice.replayable ? 'This stop is available for inspection. Exact replay requires captured model messages and seat state.' : '';
  }

  async loadReplayDecisions() {
    const game = this.replayGame.value;
    const request = this.replayRequest = {};
    this.replayChoices = [];
    this.replayDecision.replaceChildren(this.replayOption('', 'Choose a decision'));
    this.replayDecision.disabled = true;
    this.syncReplayButtons();
    if (!game) return;
    try {
      const data = await this.fetchJson(`/api/magic/experiments?game=${encodeURIComponent(game)}`);
      if (request !== this.replayRequest) return;
      if (!data?.ok) throw new Error(data?.error ?? 'The game record is unavailable.');
      this.replayChoices = data.decisions;
      const options = data.decisions.map(row => this.replayOption(String(row.n), `#${row.n} · ${row.message ?? row.outcome ?? 'Decision'}`));
      this.replayDecision.append(...options);
      this.replayDecision.disabled = !options.length;
      this.replayDecision.value = String(data.decisions.find(row => row.replayable)?.n ?? '');
      this.syncReplayButtons();
    } catch (error) {
      if (request === this.replayRequest) this.replayStatus.textContent = error.message;
    }
  }

  async launchReplay(body) {
    const result = await this.fetchJson('/api/magic/experiments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    if (!result?.ok) throw new Error(result?.error ?? 'Replay could not start.');
    await this.loadExperiments();
  }

  async loadExperiments() {
    clearTimeout(this.experimentPoll);
    try {
      const data = await this.fetchJson('/api/magic/experiments');
      if (!data?.ok) throw new Error(data?.error ?? 'Experiments are unavailable.');
      const { opening, worker } = data;
      this.replayWorker = worker;
      this.drawReplayGames(data.games ?? []);
      const status = this.el('p', 'subtext', worker?.error ?? (worker?.running ? 'Running the opening-hand comparison…' : ''));
      status.setAttribute('role', 'status');
      const inspect = this.action('Inspect the one-land keep', () => this.onInspect?.(opening.game, opening.decision, opening.memory));
      const launch = this.action('Replay on GPT · 3 repeats per arm', async () => {
        launch.disabled = true;
        try {
          await this.launchReplay({ repeats: 3 });
        } catch (error) {
          status.textContent = error.message;
          launch.disabled = false;
        }
      });
      launch.disabled = Boolean(worker?.running);
      const actions = this.el('div', 'row');
      actions.append(inspect, launch);
      this.experiments.replaceChildren(actions, status);
      const deck = this.deckFilter?.value;
      for (const run of data.experiments.filter(run => !deck || run.deck === deck)) {
        const entry = this.el('details', 'trace-run');
        entry.append(this.el('summary', null, `${run.deck ?? run.game} · ${run.model} · ${run.trials} trials · ${new Date(run.at).toLocaleString()}`));
        entry.addEventListener('toggle', async () => {
          if (!entry.open || entry.children.length > 1) return;
          const body = this.el('div');
          entry.append(body);
          try {
            const result = await this.fetchJson(`/api/magic/experiments?id=${encodeURIComponent(run.id)}`);
            if (!result?.ok) throw new Error('The replay result is unavailable.');
            this.drawExperiment(body, result.trials);
          } catch (error) { body.append(this.el('p', 'mi-error', error.message)); }
        });
        this.experiments.append(entry);
      }
      if (worker?.running) this.experimentPoll = setTimeout(() => void this.loadExperiments(), 2500);
    } catch (error) { this.experiments.replaceChildren(this.el('p', 'mi-error', error.message)); }
  }

  drawExperiment(body, trials) {
    const names = { baseline: 'Control', cap: 'Recall cap only', recall: 'Separate recall lanes only', planning: 'Planning trigger only',
      feasibility: 'Mana feasibility only', all: 'All interventions' };
    const summary = new Map();
    for (const t of trials) {
      if (!t.opening || t.n !== 3) continue;
      const row = summary.get(t.intervention) ?? [names[t.intervention] ?? t.intervention, 0, 0, 0];
      const answer = t.move?.args?.choice;
      row[t.result === 'legal' && answer === 'no' ? 1 : t.result === 'legal' && answer === 'yes' ? 2 : 3]++;
      summary.set(t.intervention, row);
    }
    if (summary.size) {
      const recorded = trials.find(t => t.n === 3)?.recorded_choice?.args?.choice;
      if (['no', 'yes'].includes(recorded)) body.append(this.el('p', 'subtext', `Recorded decision #3 · ${recorded === 'no' ? 'Keep' : 'Mulligan'}`));
      body.append(this.diagnosticsTable(['Decision #3', 'Keep', 'Mulligan', 'Other or failed'], [...summary.values()]));
    }
    for (const t of trials) {
      const detail = this.el('details', 'trace-trial');
      const result = t.error ?? t.move?.args?.choice ?? t.result ?? 'Unavailable';
      detail.append(this.el('summary', null, `#${t.n ?? '?'} · ${names[t.intervention] ?? t.replay_mode ?? 'Replay'} · repeat ${t.repeat ?? '?'} · ${result}`));
      if (t.game && t.n) detail.append(this.action('Open recorded decision', () => this.onInspect?.(t.game, t.n)));
      if (t.replay_mode) detail.append(this.el('p', 'subtext', `${t.replay_mode === 'pipeline' ? 'Pipeline replay' : 'Decision replay'} · system reference ${t.prompt_diff?.system_reference ?? 'unavailable'} · observation ${t.evidence?.observation ?? 'unavailable'}`));
      if (t.config_diff?.length) detail.append(this.diagnosticsTable(['Setting', 'Recorded', 'Trial'], t.config_diff.map(d => [d.key, String(d.before), String(d.after)])));
      if (t.planning_trace?.length) detail.append(this.diagnosticsTable(['Decision', 'Observations', 'Hand', 'Planner', 'Reason'],
        t.planning_trace.map(d => [d.decision, d.observations?.map(o => o.id + (o.gap ? ' (gap)' : '')).join(', '), d.hand_size, d.status, d.reason])));
      const diffs = [...(t.prompt_diff?.user ?? [])];
      if (t.prompt_diff?.system) diffs.unshift({ section: 'System message', ...t.prompt_diff.system });
      for (const diff of diffs) {
        const split = this.el('details');
        split.append(this.el('summary', null, diff.section || 'Prompt introduction'));
        const pair = this.el('div', 'trace-pair');
        for (const [label, text] of [['Recorded', diff.before], ['Trial', diff.after]]) {
          const pane = this.el('div');
          pane.append(this.el('strong', null, label), this.el('pre', 'mind-pre', text || '—'));
          pair.append(pane);
        }
        split.append(pair);
        detail.append(split);
      }
      if (t.messages) {
        const messages = this.el('details');
        messages.append(this.el('summary', null, 'Messages sent'), ...t.messages.map(m => this.el('pre', 'mind-pre', `${m.role.toUpperCase()}\n${m.content}`)));
        detail.append(messages);
      }
      body.append(detail);
    }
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
