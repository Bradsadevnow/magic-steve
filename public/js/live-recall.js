const valueText = value => Array.isArray(value) ? value.join(', ') : String(value ?? '');
const number = value => Number.isFinite(value) ? Number(value.toFixed(3)) : '—';

export function recallFrames(memories = [], knowledge = [], decisions = [], plans = []) {
  const frames = new Map();
  for (const [channel, rows] of [['memory', memories], ['knowledge', knowledge]]) {
    for (const row of rows) {
      const planning = row.kind === 'planning';
      const key = `${planning ? 'planning' : 'decision'}:${row.n}`;
      const info = (planning ? plans : decisions).find(item => item.n === row.n);
      const frame = frames.get(key) ?? { key, n: row.n, planning, turn: row.turn ?? info?.turn,
        at: row.at_decision ?? (planning ? info?.at_decision : row.n), message: row.message ?? info?.message,
        timestamp: row.at || '', rules: row.rules ?? info?.rules, context: row.context ?? info?.context };
      frame[channel] = row;
      frames.set(key, frame);
    }
  }
  return [...frames.values()].sort((a, b) => {
    if (a.at == null || b.at == null) return b.timestamp.localeCompare(a.timestamp);
    return b.at - a.at || Number(a.planning) - Number(b.planning) || b.n - a.n;
  });
}

export class LiveRecall {
  constructor(document, list, picker) {
    this.document = document;
    this.list = list;
    this.picker = picker;
    this.frames = [];
    this.picker.addEventListener('change', () => this.show());
  }

  node(tag, text, className) {
    const node = this.document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  label(frame) {
    const step = frame.planning ? `Planning #${frame.n}${frame.at ? ` before decision #${frame.at}` : ''}` : `Decision #${frame.n}`;
    return step + (frame.turn ? ` · Round ${frame.turn}` : '');
  }

  update(game, memories, knowledge, decisions, plans) {
    const sameGame = this.game === game;
    this.game = game;
    const selected = sameGame ? this.picker.value : '';
    const frames = recallFrames(memories, knowledge, decisions, plans);
    const retained = selected && this.frames.find(frame => frame.key === selected);
    if (retained && !frames.some(frame => frame.key === selected)) frames.push(retained);
    this.frames = frames;
    const optionKey = JSON.stringify([game, frames.map(frame => [frame.key, this.label(frame)])]);
    if (optionKey !== this.optionKey) {
      this.optionKey = optionKey;
      const option = (key, label) => Object.assign(this.node('option', label), { value: key });
      this.picker.replaceChildren(option('', 'Follow latest'),
        ...frames.map(frame => option(frame.key, this.label(frame))));
      this.picker.value = selected;
    }
    this.picker.disabled = !frames.length;
    this.show();
  }

  details(title, ...children) {
    const details = this.node('details', null, 'recall-details');
    details.append(this.node('summary', title), ...children);
    return details;
  }

  fields(values) {
    const list = this.node('dl', null, 'recall-fields');
    for (const [label, value] of values) {
      if (value == null || value === '' || (Array.isArray(value) && !value.length)) continue;
      list.append(this.node('dt', label), this.node('dd', valueText(value)));
    }
    return list;
  }

  sourceRows(item) {
    const rows = [];
    for (const source of item.origins?.quotes ?? []) {
      rows.push(this.node('p', [source.activity?.replace(/_/g, ' '), `Turn #${source.turn}`].filter(Boolean).join(' · '), 'subtext'));
      if (source.text) rows.push(this.node('blockquote', source.text));
    }
    for (const source of item.origins?.decisions ?? []) {
      rows.push(this.node('p', `${source.game} · Decision #${source.n}`, 'subtext'));
    }
    for (const source of item.origins?.turns ?? []) {
      rows.push(this.node('p', `Conversation turn #${source.number} · Trace ${source.id}`, 'subtext'));
    }
    for (const evidence of item.evidence_refs ?? []) {
      if (!evidence) continue;
      const ref = typeof evidence === 'string' ? evidence : evidence.ref;
      rows.push(this.node('p', [ref, evidence.authority?.replace(/_/g, ' '), evidence.stance].filter(Boolean).join(' · '), 'subtext'));
      if (evidence.summary) rows.push(this.node('blockquote', evidence.summary));
    }
    return rows;
  }

  memoryMatch(detail) {
    const b = detail.breakdown;
    const container = this.node('div', null, 'recall-match-breakdown');
    if (detail.situatedFactors) {
      const chips = this.node('div', null, 'recall-factor-chips');
      const labels = [
        ['semantic', 'Semantic'], ['card', 'Card'], ['decision', 'Decision'],
        ['objective', 'Objective'], ['confidence', 'Confidence'],
        ['provenance', 'Provenance'], ['trackRecord', 'Track record'],
      ];
      for (const [key, label] of labels) {
        const f = detail.situatedFactors[key];
        if (!f) continue;
        chips.append(this.node('span', `${label} ${number(f.raw)} → +${number(f.weighted)}`, 'recall-factor-chip'));
      }
      container.append(chips);
    }
    container.append(this.fields([
      ['Recall type', detail.lane],
      ['Final score', number(detail.score)], ['Injection rank', detail.rank], ['Relevance rank', detail.rawRank],
      ['Matched terms', detail.matchedWords], ['Similarity', detail.similarity == null ? 'Unavailable' : number(detail.similarity)],
      ['Keyword points', b?.wordPoints], ['Meaning points', b?.meaningPoints],
      ['Weighted terms', b?.words?.map(word => `${word.word} (${(word.parts ?? []).join(' + ')}: ${word.points})`)],
      ['Relevance', b?.relevance ?? detail.relevance],
      ...(!detail.situatedFactors ? [
        ['Emotion multiplier', b?.emotion], ['Salience multiplier', b?.salience], ['Repetition multiplier', b?.repetition],
      ] : []),
    ]));
    return container;
  }

  renderChannel(row, channel) {
    const isMemory = channel === 'memory';
    const items = isMemory ? row.memories ?? [] : row.nodes ?? [];
    const section = this.node('section', null, `recall-channel recall-${channel}`);
    const title = isMemory ? 'Recalled lessons' : 'Shared Magic knowledge';
    section.append(this.node('h4', `${title} · ${items.length} in prompt`));
    if (row.error) section.append(this.node('p', row.error, 'subtext'));
    else if (!items.length) section.append(this.node('p', 'No entries reached this prompt.', 'subtext'));
    const diagnostics = isMemory ? row.selected : row.details;
    for (const item of items) {
      const entry = this.node('article', null, 'recall-hit');
      const source = item.scope ? 'Deck memory' : 'General memory';
      const type = isMemory ? [source, item.source?.replace(/_/g, ' '), item.category?.replace(/_/g, ' ')] : [item.standing];
      if (item.revision != null) type.push(`r${item.revision}`);
      if (isMemory && item.status) type.push(item.status.replace(/_/g, ' '));
      entry.append(this.node('p', [...new Set(type.filter(Boolean))].join(' · '), 'recall-origin'));
      if (!isMemory) entry.append(this.node('strong', item.title));
      entry.append(this.node('p', isMemory ? item.fact : item.principle, 'table-recall-line'));
      const info = diagnostics?.find(detail => detail.id === item.id);
      if (info) {
        const rank = isMemory ? this.memoryMatch(info) : this.fields([
          ['Rank', info.rank], ['Score', number(info.score)], ['Matched buckets', info.matchedBuckets],
          ['Matched topics', info.matchedTopics], ['Matched terms', info.matchedTerms],
          ['Standing weight', info.weight], ['Fallback', info.fallback ? 'General fundamentals' : null],
        ]);
        entry.append(this.details('Why this was recalled', rank));
      }
      const origins = this.sourceRows(item);
      entry.append(this.details('Evidence and sources', ...(origins.length ? origins : [this.node('p', 'No source references were recorded.', 'subtext')])));
      section.append(entry);
    }
    const query = isMemory ? [['Query', row.query], ['Algorithm', row.algorithm], ['Search', row.strategy], ['Candidates', row.candidates],
      ['Lookup time', row.ms == null ? null : `${row.ms} ms`], ['State revision', row.state_revision],
      ['Memory branch', row.branch], ['Pinned revision', row.pinned_revision],
      ['Procedure slots', row.lane_limits?.procedure], ['Entity slots', row.lane_limits?.entity]]
      : [['Situation', row.query?.situation], ['Topics', row.query?.topics], ['Buckets', row.query?.buckets],
        ['Cards', row.query?.cards], ['Candidates', row.candidates], ['Matched', row.matches]];
    const groups = [this.fields(query)];
    if (isMemory) {
      const filtered = [...new Map([
        ...(row.displaced ?? []), ...(row.skipped ?? []),
        ...(row.selected ?? []).filter(detail => detail.injected === false),
      ].map(detail => [detail.id, detail])).values()];
      const ineligible = row.filtered_out ?? [];
      if (filtered.length || ineligible.length) {
        groups.push(this.fields([
          ...ineligible.map(item => [
            `Memory #${item.id}`, `ineligible (${item.reason ?? 'filtered'}${item.category ? ` · ${item.category}` : ''})${item.missing?.length ? `: ${item.missing.join(', ')}` : ''}`,
          ]),
          ...filtered.map(item => [
            `Memory #${item.id}`, `${item.reason ?? 'filtered'} · score ${number(item.score)}${item.matchedWords?.length ? ` · ${item.matchedWords.join(', ')}` : ''}`,
          ]),
        ]));
      }
    }
    section.append(this.details('Search and filtering', ...groups));
    if (row.injected_text) section.append(this.details('Exact prompt text', this.node('pre', row.injected_text, 'recall-prompt')));
    return section;
  }

  show() {
    const frame = this.frames.find(item => item.key === this.picker.value) ?? this.frames[0];
    const key = JSON.stringify([this.game, frame]);
    if (this.renderKey === key) return;
    this.renderKey = key;
    if (!frame) {
      this.list.replaceChildren(this.node('li', 'Recall appears after Steve prepares a planning or decision prompt.', 'subtext'));
      return;
    }
    const panel = this.node('li', null, 'table-recall-item recall-frame');
    panel.append(this.node('p', this.label(frame), 'table-recall-head'));
    if (frame.context) panel.append(this.node('p', frame.context, 'subtext'));
    if (frame.message) panel.append(this.node('p', frame.message, 'recall-decision'));
    for (const channel of ['memory', 'knowledge']) if (frame[channel]) panel.append(this.renderChannel(frame[channel], channel));
    if (frame.rules?.length) panel.append(this.details('Official rules in this prompt', this.node('p', frame.rules.join(', '))));
    this.list.replaceChildren(panel);
  }
}

const DEFAULT_RECALL_WEIGHTS = {
  semantic: 0.20,
  card: 0.25,
  decision: 0.15,
  objective: 0.15,
  confidence: 0.10,
  provenance: 0.10,
  trackRecord: 0.05,
};

/** Situated knowledge recall's factors (M-17): all 1 by default, like the server's. */
export const DEFAULT_KNOWLEDGE_WEIGHTS = { semantic: 1, decision: 1, objective: 1, conditions: 1, archetype: 1, standing: 1, evidence: 1 };
const DEFAULT_CONTEXT_CAPS = { decisionMemories: 20, planningMemories: 20, knowledgeNodes: 20 };

export class RecallTuning {
  constructor(document, request) {
    this.document = document;
    this.request = request;
    this.algorithmEl = document.getElementById('table-recall-algorithm');
    this.promptModeEl = document.getElementById('table-prompt-mode');
    this.retrievalModeEl = document.getElementById('table-retrieval-mode');
    this.knowledgeRoutingEl = document.getElementById('table-knowledge-routing');
    this.weightsEl = document.getElementById('table-recall-weights');
    this.knowledgeEl = document.getElementById('table-knowledge-weights');
    this.capInputs = [...(document.getElementById('table-context-caps')?.querySelectorAll('[data-context-cap]') ?? [])];
    this.resetBtn = document.getElementById('table-recall-reset');
    this.statusEl = document.getElementById('table-recall-status');
    this.meaningEl = document.getElementById('table-meaning-status');
    this.saveTimer = null;
    this.algorithmEl?.addEventListener('change', () => {
      this.syncMode();
      void this.save();
    });
    this.promptModeEl?.addEventListener('change', () => {
      void this.save();
    });
    this.retrievalModeEl?.addEventListener('change', () => {
      void this.save();
    });
    this.knowledgeRoutingEl?.addEventListener('change', () => {
      void this.save();
    });
    for (const input of this.capInputs) input.addEventListener('change', () => {
      if (input.reportValidity()) void this.save();
    });
    for (const input of this.weightsEl?.querySelectorAll('[data-weight-input]') ?? []) {
      input.addEventListener('input', () => {
        const key = input.dataset.weightInput;
        const out = this.weightsEl.querySelector(`[data-weight-out="${key}"]`);
        if (out) out.textContent = Number(input.value).toFixed(2);
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => void this.save(), 180);
      });
    }
    for (const input of this.knowledgeEl?.querySelectorAll('[data-kweight-input]') ?? []) {
      input.addEventListener('input', () => {
        const out = this.knowledgeEl.querySelector(`[data-kweight-out="${input.dataset.kweightInput}"]`);
        if (out) out.textContent = Number(input.value).toFixed(2);
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => void this.save(), 180);
      });
    }
    this.resetBtn?.addEventListener('click', () => {
      this.apply({
        algorithm: 'situated', promptMode: 'modular', retrievalMode: 'hybrid',
        knowledgeRouting: 'both',
        weights: DEFAULT_RECALL_WEIGHTS, knowledgeWeights: DEFAULT_KNOWLEDGE_WEIGHTS, context: DEFAULT_CONTEXT_CAPS,
      });
      void this.save();
    });
    void this.load();
  }

  syncMode() {
    if (!this.weightsEl) return;
    this.weightsEl.hidden = this.algorithmEl?.value === 'semantic';
  }

  apply(config) {
    for (const input of this.capInputs) {
      const value = config?.context?.[input.dataset.contextCap];
      if (Number.isInteger(value)) input.value = String(value);
    }
    if (this.algorithmEl && config?.algorithm) this.algorithmEl.value = config.algorithm;
    if (this.promptModeEl && config?.promptMode) this.promptModeEl.value = config.promptMode;
    if (this.retrievalModeEl && config?.retrievalMode) this.retrievalModeEl.value = config.retrievalMode;
    if (this.knowledgeRoutingEl && config?.knowledgeRouting) this.knowledgeRoutingEl.value = config.knowledgeRouting;
    const weights = { ...DEFAULT_RECALL_WEIGHTS, ...(config?.weights || {}) };
    for (const [key, value] of Object.entries(weights)) {
      const input = this.weightsEl?.querySelector(`[data-weight-input="${key}"]`);
      const out = this.weightsEl?.querySelector(`[data-weight-out="${key}"]`);
      const num = Number(value);
      if (input && Number.isFinite(num)) input.value = String(num);
      if (out && Number.isFinite(num)) out.textContent = num.toFixed(2);
    }
    for (const [key, value] of Object.entries({ ...DEFAULT_KNOWLEDGE_WEIGHTS, ...(config?.knowledgeWeights || {}) })) {
      const input = this.knowledgeEl?.querySelector(`[data-kweight-input="${key}"]`);
      const out = this.knowledgeEl?.querySelector(`[data-kweight-out="${key}"]`);
      const num = Number(value);
      if (input && Number.isFinite(num)) input.value = String(num);
      if (out && Number.isFinite(num)) out.textContent = num.toFixed(2);
    }
    this.syncMode();
  }

  read() {
    const weights = {};
    for (const input of this.weightsEl?.querySelectorAll('[data-weight-input]') ?? []) {
      weights[input.dataset.weightInput] = Number(input.value);
    }
    return {
      algorithm: this.algorithmEl?.value || 'situated',
      promptMode: this.promptModeEl?.value || 'modular',
      retrievalMode: this.retrievalModeEl?.value || 'hybrid',
      knowledgeRouting: this.knowledgeRoutingEl?.value || 'both',
      weights,
      ...(this.capInputs.length && { context: Object.fromEntries(this.capInputs
        .filter(input => input.validity.valid).map(input => [input.dataset.contextCap, Number(input.value)])) }),
      ...(this.knowledgeEl && { knowledgeWeights: Object.fromEntries([...this.knowledgeEl.querySelectorAll('[data-kweight-input]')].map((i) => [i.dataset.kweightInput, Number(i.value)])) }),
    };
  }

  async load() {
    try {
      const res = await this.request('/api/magic/recall-config');
      if (res?.config) this.apply(res.config);
    } catch { /* server may not be ready during static tests */ }
    void this.loadMeaning();
  }

  /** Meaning search on or off, and how much of the library is indexed; rechecked while indexing runs (2026-12-22). */
  async loadMeaning() {
    if (!this.meaningEl) return;
    let status = null;
    try { status = (await this.request('/api/magic/meaning-status'))?.status; } catch { /* shown as unknown */ }
    const el = this.meaningEl;
    el.className = 'meaning-status meaning-status--' + (!status ? 'unknown' : status.ready ? 'on' : status.indexing ? 'indexing' : 'off');
    el.textContent = !status ? 'Meaning search: status unknown'
      : status.ready ? `🧠 Meaning search on · ${status.indexed}/${status.active} memories indexed`
        : status.indexing ? `⟳ Indexing for meaning search · ${status.indexed}/${status.active}`
          : `⚠ Meaning search off — recall matches words only. ${status.reason ?? ''}`;
    clearTimeout(this.meaningTimer);
    if (status && !status.ready && status.model) this.meaningTimer = setTimeout(() => void this.loadMeaning(), 4000);
  }

  async save() {
    if (this.statusEl) this.statusEl.textContent = 'Saving…';
    try {
      const res = await this.request('/api/magic/recall-config', this.read());
      if (res?.ok === false) throw new Error(res.error || 'Could not save');
      if (res?.config) this.apply(res.config);
      if (this.statusEl) this.statusEl.textContent = 'Saved for next match';
    } catch (error) {
      if (this.statusEl) this.statusEl.textContent = error.message;
    }
  }
}
