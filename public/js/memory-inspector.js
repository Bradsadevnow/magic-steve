// The memory inspector (Brad, 2026-12-15): for every prompt in one game, which memories recall ranked, which reached
// the prompt, which Steve said he relied on, and how a judge read his move against each. Four observations, kept
// apart: none of them alone shows that a memory caused a move; controlled replays do that.
const ORD = n => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
const num = v => (Number.isFinite(v) ? Number(v.toFixed(2)) : '—');
const FACTORS = [['semantic', 'Meaning'], ['card', 'Cards'], ['decision', 'Decision'], ['objective', 'Objective'],
  ['confidence', 'Confidence'], ['provenance', 'Source'], ['trackRecord', 'Track']];

/** What he did at one decision or planning call, in words. */
function moveText(row, planning) {
  if (!row) return 'not recorded';
  if (planning) return (row.applied ?? []).map(x => `${x.op} ${x.id}${x.text ? `: ${x.text}` : ''}`).join(' · ') || 'kept his plans as they were';
  if (row.decided_by === 'runtime') return 'the table moved on after two failed answers';
  if (row.decided_by === 'brad') return 'Brad played this one';
  if (row.decided_by == null && row.outcome === 'auto_passed') return 'passed automatically';
  const ok = row.attempts?.find(a => a.result === 'ok');
  if (!ok?.move || ok.move.verb === 'mtg_pass') return 'passed';
  const args = ok.move.args ?? {};
  const key = args.choice;
  if (['yes', 'no'].includes(String(key).toLowerCase())) return `answered ${String(key).toLowerCase()}`;
  if (key != null) {
    const line = String(row.prompt || '').split('\n').find(l => l.includes(`-> "${key}"`));
    if (line) return line.trim().replace(/\s*->\s*"[^"]*"$/u, '');
  }
  return Object.entries(args).map(([k, v]) => `${k} ${v}`).join(', ');
}

/** One frame per recall in the game, in play order, each listing the ranked memories with all four observations. */
export function memoryUseFrames({ recalls = [], decisions = [], plans = [], memory_use: judgedRows = [] } = {}) {
  const judged = new Map(judgedRows.map(r => [`${r.n}:${r.memory_id}`, r]));
  const frames = recalls.map(r => {
    const planning = r.kind === 'planning';
    const row = (planning ? plans : decisions).find(x => x.n === r.n);
    const cited = new Set((row?.lessons_cited ?? []).map(Number));
    const shownFacts = new Map((r.memories ?? []).map(m => [m.id, m]));
    const memories = (r.selected ?? []).map(d => ({
      id: d.id, fact: d.fact ?? shownFacts.get(d.id)?.fact ?? '', category: d.category ?? shownFacts.get(d.id)?.category ?? null,
      source: shownFacts.get(d.id)?.source ?? null, rank: d.rank ?? d.rawRank ?? null, score: d.score ?? null,
      injected: d.injected === true, reason: d.injected ? null : d.reason ?? 'not shown', factors: d.situatedFactors ?? null,
      referenced: cited.has(Number(d.id)), judged: planning ? null : judged.get(`${r.n}:${d.id}`) ?? null,
    })).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
    const ok = row?.attempts?.find(a => a.result === 'ok' || a.parsed);
    return {
      key: `${planning ? 'planning' : 'decision'}:${r.n}`, planning, n: r.n, turn: r.turn ?? row?.turn ?? null,
      at: r.at_decision ?? (planning ? row?.at_decision : r.n) ?? r.n, message: r.message ?? row?.message ?? (planning ? 'Turn planning' : ''),
      move: moveText(row, planning), why: ok?.parsed?.why ?? null, cited: [...cited], unknown: row?.lessons_cited_unknown ?? [],
      memories, filtered: r.filtered_out ?? [], candidates: r.candidates ?? null, error: r.error ?? null,
    };
  });
  return frames.sort((a, b) => a.at - b.at || Number(b.planning) - Number(a.planning) || a.n - b.n);
}

/** Per memory across the game: how often each observation happened. */
export function memoryTally(frames) {
  const tally = new Map();
  for (const f of frames) {
    for (const m of f.memories) {
      const t = tally.get(m.id) ?? { id: m.id, fact: m.fact, category: m.category, retrieved: 0, injected: 0, referenced: 0,
        yes: 0, no: 0, not_relevant: 0, bestRank: null };
      t.retrieved += 1;
      if (m.injected) t.injected += 1;
      if (m.referenced) t.referenced += 1;
      if (m.judged?.followed) t[m.judged.followed] += 1;
      if (m.rank != null) t.bestRank = t.bestRank == null ? m.rank : Math.min(t.bestRank, m.rank);
      tally.set(m.id, t);
    }
  }
  return [...tally.values()].sort((a, b) => b.injected - a.injected || b.retrieved - a.retrieved || a.id - b.id);
}

export class MemoryInspector {
  constructor(document, root, request) {
    this.document = document;
    this.root = root;
    this.request = request;
    this.games = [];
    this.data = null;
    this.open = new Set();
    this.busy = false;
  }

  el(tag, className, text) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  async show() {
    try {
      const { games } = await this.request('/api/magic/recent');
      this.games = games ?? [];
      const keep = this.games.some(g => g.id === this.gameId);
      if (!keep) this.gameId = this.games.find(g => g.recalls)?.id ?? this.games[0]?.id ?? null;
      await this.load();
    } catch (error) {
      this.render(error.message);
    }
  }

  async load() {
    this.data = null;
    if (this.gameId) {
      try { this.data = await this.request(`/api/magic/history?id=${encodeURIComponent(this.gameId)}`); } catch (error) { return this.render(error.message); }
    }
    this.render();
  }

  async judge() {
    if (this.busy || !this.gameId) return;
    this.busy = true;
    this.render('Reading each move against the memories shown for it…');
    try {
      const res = await this.request('/api/magic/memory-use', { id: this.gameId });
      this.busy = false;
      await this.show();
      this.status(`Read ${res.pairs} memory–move pairs: ${res.followed} consistent, ${res.contrary} contrary.`);
    } catch (error) {
      this.busy = false;
      this.render(error.message);
    }
  }

  status(text) { if (this.statusLine) this.statusLine.textContent = text; }

  gameLabel(g) {
    const result = g.winner ? (g.winner === 'steve' ? 'won' : 'lost') : 'unfinished';
    return [g.id.replace(/_knowledge$/u, '').replace('_', ' '), g.memory === 'empty' ? 'FAFO · empty memory' : g.memory ? `seeded ${g.memory}` : null,
      `${result}${g.turns ? ` T${g.turns}` : ''}`, g.judged ? 'read' : null].filter(Boolean).join(' · ');
  }

  header(message) {
    const head = this.el('header', 'mi-head');
    const title = this.el('div', 'mi-title');
    title.append(this.el('h3', null, '🔮 Memory inspector'),
      this.el('p', 'subtext', 'Retrieved → Injected → Referenced → Consistent. None of these alone shows a memory caused a move.'));
    const picker = this.el('select', 'mi-picker');
    picker.setAttribute('aria-label', 'Game');
    for (const g of this.games) {
      const option = this.el('option', null, this.gameLabel(g));
      option.value = g.id;
      picker.append(option);
    }
    picker.value = this.gameId ?? '';
    picker.addEventListener('change', () => { this.gameId = picker.value; this.open.clear(); this.load(); });
    const judged = this.games.find(g => g.id === this.gameId)?.judged;
    const read = this.el('button', 'btn sm glitter-btn', judged ? '↻ Read memory use again' : '✦ Read memory use (GPT)');
    read.type = 'button';
    read.title = 'A GPT judge reads each move against each memory shown for it. Interpretation, saved with this game only.';
    read.disabled = this.busy || !this.data?.recalls?.length;
    read.addEventListener('click', () => this.judge());
    const controls = this.el('div', 'mi-controls');
    controls.append(picker, read);
    head.append(title, controls);
    this.statusLine = this.el('p', 'subtext mi-status', message ?? '');
    head.append(this.statusLine);
    return head;
  }

  legend() {
    const legend = this.el('div', 'mi-legend');
    for (const [cls, text] of [['is-injected', 'injected'], ['is-cut', 'ranked, cut'], ['is-referenced', '✦ he cited it'],
      ['is-yes', '✓ consistent'], ['is-no', '✗ contrary'], ['is-na', '· not relevant']]) legend.append(this.el('span', `mi-chip ${cls}`, text));
    return legend;
  }

  tallyCard(frames) {
    const rows = memoryTally(frames);
    const card = this.el('section', 'mi-tally');
    const decisions = frames.filter(f => !f.planning).length;
    const cited = frames.reduce((a, f) => a + f.cited.length, 0);
    card.append(this.el('h4', null, `${rows.length} memories in play · ${frames.length} prompts with recall (${decisions} decisions) · ${cited} citations`));
    const table = this.el('table', 'mi-table');
    const head = this.el('tr');
    for (const h of ['Memory', 'Ranked', 'Injected', 'Cited', 'Consistent', 'Contrary', 'Best rank']) head.append(this.el('th', null, h));
    table.append(head);
    const max = Math.max(1, ...rows.map(r => r.retrieved));
    for (const r of rows) {
      const tr = this.el('tr');
      const name = this.el('td', 'mi-fact');
      name.append(this.el('span', 'mi-id', `#${r.id}`), this.el('span', null, ` ${r.fact.replace(/^Steve believes /u, '')}`));
      name.title = r.fact;
      const bar = this.el('td', 'mi-bar-cell');
      const track = this.el('span', 'mi-bar');
      track.append(Object.assign(this.el('span', 'mi-bar-ranked'), { style: `width:${(100 * r.retrieved) / max}%` }));
      track.append(Object.assign(this.el('span', 'mi-bar-injected'), { style: `width:${(100 * r.injected) / max}%` }));
      bar.append(track, this.el('span', 'mi-count', String(r.retrieved)));
      tr.append(name, bar, this.el('td', null, String(r.injected)), this.el('td', r.referenced ? 'mi-hot' : null, String(r.referenced)),
        this.el('td', r.yes ? 'mi-yes' : null, String(r.yes)), this.el('td', r.no ? 'mi-no' : null, String(r.no)),
        this.el('td', null, r.bestRank == null ? '—' : ORD(r.bestRank)));
      table.append(tr);
    }
    card.append(table);
    return card;
  }

  chip(frame, m) {
    const classes = ['mi-chip', m.injected ? 'is-injected' : 'is-cut'];
    if (m.referenced) classes.push('is-referenced');
    if (m.judged?.followed === 'yes') classes.push('is-yes');
    if (m.judged?.followed === 'no') classes.push('is-no');
    if (m.judged?.followed === 'not_relevant') classes.push('is-na');
    const mark = m.judged?.followed === 'yes' ? ' ✓' : m.judged?.followed === 'no' ? ' ✗' : m.judged?.followed === 'not_relevant' ? ' ·' : '';
    const chip = this.el('button', classes.join(' '), `${m.referenced ? '✦ ' : ''}#${m.id} · ${m.rank ? ORD(m.rank) : '?'} · ${num(m.score)}${mark}`);
    chip.type = 'button';
    chip.title = m.fact;
    const key = `${frame.key}:${m.id}`;
    chip.setAttribute('aria-expanded', String(this.open.has(key)));
    chip.addEventListener('click', () => { this.open.has(key) ? this.open.delete(key) : this.open.add(key); this.render(); });
    return chip;
  }

  detail(m) {
    const box = this.el('div', 'mi-detail');
    box.append(this.el('p', 'mi-detail-fact', m.fact));
    const meta = [m.category?.replace(/_/gu, ' '), m.source, m.injected ? `injected at ${ORD(m.rank)}` : `ranked ${ORD(m.rank)}, ${m.reason}`]
      .filter(Boolean).join(' · ');
    box.append(this.el('p', 'subtext', meta));
    if (m.factors) {
      const bars = this.el('div', 'mi-factors');
      for (const [k, label] of FACTORS) {
        const f = m.factors[k];
        if (!f) continue;
        const row = this.el('div', 'mi-factor');
        const track = this.el('span', 'mi-factor-track');
        track.append(Object.assign(this.el('span', 'mi-factor-fill'), { style: `width:${Math.round(100 * Math.min(1, f.raw ?? 0))}%` }));
        row.append(this.el('span', 'mi-factor-label', label), track, this.el('span', 'mi-factor-num', `${num(f.raw)} ×${num(f.weight)}`));
        bars.append(row);
      }
      box.append(bars);
    }
    if (m.judged) box.append(this.el('p', `mi-judge mi-judge-${m.judged.followed}`, `Judge: ${m.judged.followed?.replace('_', ' ')}. ${m.judged.reasoning || ''}`));
    return box;
  }

  frameCard(f) {
    const card = this.el('article', `mi-frame${f.planning ? ' mi-planning' : ''}`);
    const head = this.el('div', 'mi-frame-head');
    head.append(this.el('span', 'mi-step', f.planning ? `Planning · T${f.turn ?? '?'}` : `#${f.n} · T${f.turn ?? '?'}`),
      this.el('span', 'mi-message', f.message || ''));
    card.append(head);
    const move = this.el('p', 'mi-move');
    move.append(this.el('strong', null, f.planning ? 'Plans: ' : 'Move: '), this.el('span', null, f.move));
    card.append(move);
    if (f.why) card.append(this.el('p', 'mi-why', `“${f.why}”`));
    if (f.error) card.append(this.el('p', 'mi-error', `Recall failed: ${f.error}`));
    const chips = this.el('div', 'mi-chips');
    for (const m of f.memories) chips.append(this.chip(f, m));
    if (!f.memories.length) chips.append(this.el('span', 'subtext', 'No memory matched this moment.'));
    card.append(chips);
    if (f.unknown.length) card.append(this.el('p', 'mi-error', `Cited ids not in this prompt: ${f.unknown.map(id => `#${id}`).join(', ')}`));
    for (const m of f.memories) if (this.open.has(`${f.key}:${m.id}`)) card.append(this.detail(m));
    if (f.filtered.length) {
      const more = this.el('details', 'mi-filtered');
      more.append(this.el('summary', null, `${f.filtered.length} filtered out before ranking`));
      for (const x of f.filtered) more.append(this.el('p', 'subtext', `#${x.id} ${x.key ?? ''} · ${x.reason ?? 'filtered'}${x.category ? ` · ${x.category}` : ''}`));
      card.append(more);
    }
    return card;
  }

  render(message) {
    const parts = [this.header(message)];
    const data = this.data;
    if (!data) {
      if (!this.games.length) parts.push(this.el('p', 'subtext', 'No recorded games yet.'));
    } else if (!data.recalls?.length) {
      parts.push(this.el('p', 'subtext mi-empty', 'Nothing was recalled in this game: it played without memories (empty deck memory, or a rung below Memory).'));
    } else {
      const frames = memoryUseFrames(data);
      parts.push(this.legend(), this.tallyCard(frames));
      const timeline = this.el('section', 'mi-timeline');
      let turn;
      for (const f of frames) {
        if (f.turn !== turn) { turn = f.turn; timeline.append(this.el('h4', 'mi-turn', `Turn ${turn ?? '?'}`)); }
        timeline.append(this.frameCard(f));
      }
      parts.push(timeline);
    }
    this.root.replaceChildren(...parts);
  }
}
