import { sparkleOrigin } from './sparkle.js';

const endpoint = '/api/memory/exchanges';
const actionLabel = { new: 'New memory', support: 'More evidence', correction: 'Possible correction', conditions: 'When it comes up' };
const DECK_KINDS = { design: '📐 Design', synergy: '🔗 Synergy', mulligan: '🖐 Mulligan', game_plan: '🗺 Game plan', tactics: '⚔ Tactics', threats: '🎯 Threats' };
const dateTime = timestamp => new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || 'Conversation memory is unavailable.');
  return data;
}

function stateLabel(exchange) {
  if (exchange.status === 'pending') return `${exchange.pendingCount} to review`;
  if (exchange.status === 'complete') return 'Done';
  return exchange.status === 'processing' ? 'Extracting…' : 'Not extracted';
}

/** Today 1:09 PM, Yesterday 9:40 PM, or Dec 4 · 7:16 PM. */
function when(timestamp) {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(timestamp).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${time}`;
}

/** A conversation is named by the card it started from; free chat falls back to the first thing you said. */
function title(exchange) {
  return exchange.name || exchange.topics?.[0] || (exchange.opener ? `“${exchange.opener.slice(0, 70)}${exchange.opener.length > 70 ? '…' : ''}”` : `Conversation #${exchange.id}`);
}

const plural = (count, word) => `${count} ${count === 1 ? word : word.endsWith('y') ? `${word.slice(0, -1)}ies` : `${word}s`}`;
const isDone = exchange => exchange.status === 'complete';
const TRANSCRIPT_PREVIEW = 6;

function element(document, tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function appendMemoryEvidence(document, parent, evidence, activityLabel) {
  if (!evidence.length) return;
  const group = element(document, 'div', undefined, 'memory-evidence');
  group.append(element(document, 'h4', 'Supporting quotes'));
  for (const item of evidence) {
    const figure = element(document, 'figure');
    const caption = element(document, 'figcaption', `Message #${item.turn_id} · ${activityLabel(item.activity_id)} · `, 'subtext');
    const time = element(document, 'time', dateTime(item.turn_at));
    time.dateTime = item.turn_at;
    time.title = item.turn_at;
    caption.append(time);
    figure.append(element(document, 'blockquote', item.quote), caption);
    group.append(figure);
  }
  parent.append(group);
}

export class MemoryConversations {
  constructor(document, { activityLabel, onDecision }) {
    this.document = document;
    this.activityLabel = activityLabel;
    this.onDecision = onDecision;
    const get = id => document.getElementById(`memory-exchange-${id}`);
    this.todoList = get('todo');
    this.todoLabel = get('todo-label');
    this.doneGroup = get('done-group');
    this.doneLabel = get('done-label');
    this.doneList = get('done');
    this.count = get('count');
    this.detailBox = get('detail');
    this.title = get('title');
    this.state = get('state');
    this.extract = get('extract');
    this.remove = get('delete');
    this.again = get('again');
    this.status = get('status');
    this.summary = get('summary');
    this.turns = get('turns');
    this.more = get('more');
    this.proposals = get('proposals');
    this.proposalsBox = get('proposals-box');
    this.panel = document.getElementById('memory-conversations');
    this.exchanges = [];
    this.selected = null;
    this.detail = null;
    this.version = 0;
    this.showAll = false;
    this.scope = { deckId: null, branch: 'main' };
    this.extract.addEventListener('click', () => this.extractSelected());
    this.remove.addEventListener('click', () => this.deleteSelected());
    this.again?.addEventListener('click', () => this.extractSelected({ again: true }));
    this.more.addEventListener('click', () => {
      this.showAll = !this.showAll;
      this.renderTranscript();
    });
  }

  setScope(scope = {}) {
    this.scope = { deckId: scope?.deckId || null, branch: scope?.branch || 'main' };
    this.selected = null;
    this.detail = null;
    this.exchanges = [];
  }

  scopedUrl(suffix = '') {
    const base = `${endpoint}${suffix}`;
    if (!this.scope?.deckId) return base;
    const qs = new URLSearchParams({ deckId: this.scope.deckId, branch: this.scope.branch || 'main' });
    return `${base}?${qs}`;
  }

  scopeBody(extra = {}) {
    return this.scope?.deckId
      ? { ...extra, deckId: this.scope.deckId, branch: this.scope.branch || 'main' }
      : extra;
  }

  setVisible(visible) {
    this.visible = visible;
    if (visible && !this.busy) this.load();
    else clearTimeout(this.pollTimer);
  }

  async load(preferred = this.selected) {
    try {
      const result = await request(this.scopedUrl(''));
      if (!this.visible || this.busy) return;
      this.exchanges = result.exchanges;
      this.available = result.available;
      // Open the one asked for, else the newest that still needs work, else the newest.
      const pick = this.exchanges.find(exchange => exchange.id === preferred)
        ?? this.exchanges.find(exchange => !isDone(exchange)) ?? this.exchanges[0];
      this.selected = pick?.id ?? null;
      this.renderList();
      if (pick) await this.loadDetail(pick.id);
      else this.render();
    } catch (error) {
      this.status.textContent = error.message;
    }
  }

  /** Opens the newest conversation with suggestions waiting, if any. Returns whether there was one. */
  openNextReview() {
    const next = this.exchanges.find(exchange => exchange.status === 'pending');
    this.panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (next && !this.busy) this.load(next.id);
    return Boolean(next);
  }

  open(id) {
    this.panel.scrollIntoView({ block: 'nearest' });
    if (!this.busy) this.load(id);
  }

  select(id) {
    if (this.busy || id === this.selected) return;
    this.selected = id;
    this.showAll = false;
    this.renderList();
    this.loadDetail(id);
  }

  renderList() {
    const todo = this.exchanges.filter(exchange => !isDone(exchange));
    const done = this.exchanges.filter(isDone);
    const toReview = todo.reduce((sum, exchange) => sum + (exchange.status === 'pending' ? exchange.pendingCount : 0), 0);
    const toExtract = todo.filter(exchange => exchange.status !== 'pending').length;
    this.count.textContent = toReview ? `${plural(toReview, 'suggestion')} to review` : toExtract ? `${toExtract} to extract` : `${this.exchanges.length} saved`;
    this.count.hidden = !this.exchanges.length;
    this.todoLabel.textContent = !todo.length ? 'All caught up'
      : toExtract && toReview ? `To do · ${todo.length}` : toReview ? `To review · ${todo.length}` : `To extract · ${todo.length}`;
    this.todoLabel.hidden = !this.exchanges.length;
    this.doneLabel.textContent = `Done · ${done.length}`;
    this.doneGroup.hidden = !done.length;
    // Keep Done folded unless the open conversation lives there.
    if (done.some(exchange => exchange.id === this.selected)) this.doneGroup.open = true;
    this.todoList.innerHTML = '';
    this.doneList.innerHTML = '';
    for (const exchange of todo) this.todoList.append(this.listItem(exchange));
    for (const exchange of done) this.doneList.append(this.listItem(exchange));
  }

  listItem(exchange) {
    const item = element(this.document, 'li');
    const button = element(this.document, 'button', undefined, 'convo-item');
    button.type = 'button';
    button.dataset.state = exchange.status;
    // Games the Magic table filed: a card-table look, gold when Steve won.
    if (exchange.activities?.includes('magic_match')) {
      button.classList.add('convo-item--magic');
      // Steve may rename the postgame, so the result comes from the match card, not the title.
      button.dataset.result = /steve won$/iu.test(exchange.topics?.[0] || '') ? 'won' : 'lost';
    }
    button.setAttribute('aria-current', String(exchange.id === this.selected));
    button.addEventListener('click', () => this.select(exchange.id));
    const extraCards = Math.max(0, (exchange.topics?.length || 0) - 1);
    const meta = isDone(exchange)
      ? [when(exchange.createdAt), exchange.approvedCount ? plural(exchange.approvedCount, 'memory') : 'No memories kept']
      : [when(exchange.createdAt), plural(exchange.turnCount, 'message'), ...(exchange.status === 'pending' ? [stateLabel(exchange)] : [])];
    if (extraCards) meta.push(`+${plural(extraCards, 'card')}`);
    button.append(element(this.document, 'span', title(exchange), 'convo-item-title'));
    if (!isDone(exchange) && exchange.opener && exchange.topics?.length) {
      button.append(element(this.document, 'span', `“${exchange.opener}”`, 'convo-item-opener'));
    }
    button.append(element(this.document, 'span', meta.join(' · '), 'convo-item-meta'));
    item.append(button);
    return item;
  }

  async loadDetail(id, { quiet = false } = {}) {
    clearTimeout(this.pollTimer);
    const version = ++this.version;
    if (!quiet) {
      this.detail = null;
      this.status.textContent = 'Loading conversation…';
      this.renderContent();
    }
    this.updateButtons();
    try {
      const { exchange } = await request(this.scopedUrl(`/${id}`));
      if (version === this.version) this.setDetail(exchange);
    } catch (error) {
      if (version === this.version) {
        this.render();
        this.status.textContent = error.message;
      }
    }
  }

  setDetail(exchange) {
    const { turns, proposals, extractionDiagnostics, ...summary } = exchange;
    this.detail = exchange;
    this.selected = exchange.id;
    this.exchanges = this.exchanges.map(item => item.id === exchange.id ? summary : item);
    this.renderList();
    this.render();
  }

  render() {
    this.status.textContent = !this.exchanges.length ? 'Use Save for training in Chat to bring a conversation here.'
      : this.detail?.status === 'unprocessed' && !this.available ? 'Configure Steve’s GPT connection to extract memories.' : '';
    this.renderContent();
    this.updateButtons();
    clearTimeout(this.pollTimer);
    if (this.visible && this.detail?.status === 'processing' && !this.busy) {
      this.pollTimer = setTimeout(() => this.loadDetail(this.detail.id, { quiet: true }), 2000);
    }
  }

  updateButtons() {
    this.extract.disabled = Boolean(this.busy || !this.available || this.detail?.status !== 'unprocessed');
    this.extract.hidden = Boolean(!this.detail || !['unprocessed', 'processing'].includes(this.detail.status));
    this.remove.disabled = Boolean(this.busy || !this.detail || this.detail.status === 'processing');
    this.remove.hidden = !this.detail;
    if (this.again) {
      // A finished extraction can run again (2026-12-15), so a prompt change reaches a conversation already read.
      this.again.hidden = Boolean(!this.detail || !['pending', 'complete'].includes(this.detail.status));
      this.again.disabled = Boolean(this.busy || !this.available || this.again.hidden);
    }
  }

  renderContent() {
    const detail = this.detail;
    this.detailBox.hidden = !this.exchanges.length;
    this.title.textContent = detail ? title(detail) : '';
    this.state.hidden = !detail;
    this.state.textContent = detail ? stateLabel(detail) : '';
    this.state.dataset.state = detail?.status || '';
    this.summary.textContent = detail
      ? [when(detail.createdAt), plural(detail.turnCount, 'message'), detail.activities.map(this.activityLabel).join(' → ')].join(' · ') : '';
    this.proposals.innerHTML = '';
    this.proposalsBox.hidden = !detail?.proposals?.length && !detail?.extractionDiagnostics;
    if (detail) {
      this.renderProposals(detail.proposals);
      // What the deck's mulligan beliefs leave out (2026-12-23): a word check on the kept and suggested beliefs.
      for (const note of detail.mulliganCoverage ?? []) {
        this.proposals.prepend(element(this.document, 'p', `🖐 ${note.replace(/^Mulligan coverage: /u, 'Mulligan beliefs: ')}`, 'convo-coverage'));
      }
      if (detail.extractionDiagnostics) this.renderExtractionDiagnostics(detail.extractionDiagnostics);
    }
    this.renderTranscript();
  }

  renderTranscript() {
    const turns = this.detail?.turns || [];
    this.turns.innerHTML = '';
    const shown = this.showAll ? turns : turns.slice(0, TRANSCRIPT_PREVIEW);
    for (const turn of shown) this.turns.append(this.turnRow(turn));
    this.more.hidden = turns.length <= TRANSCRIPT_PREVIEW;
    this.more.textContent = this.showAll ? 'Show less' : `Show all ${turns.length} messages`;
  }

  turnRow(turn) {
    // XMage's record: the Table speaks as the "user" in a game's postgame session (older saves used role "table").
    if (turn.role === 'table' || (turn.role === 'user' && turn.activityId === 'magic_match')) return this.tableRow(turn);
    if (turn.role !== 'user' && turn.role !== 'assistant') {
      // Stage directions and activity changes become a small divider instead of a wall of instructions.
      const label = turn.context ? `Card · ${turn.context}` : turn.text.split(/[.\n]/u)[0];
      const divider = element(this.document, 'p', label, 'convo-divider');
      divider.title = turn.text;
      return divider;
    }
    const bubble = element(this.document, 'div', undefined, `convo-bubble convo-bubble--${turn.role === 'user' ? 'you' : 'steve'}`);
    const label = turn.role === 'user' ? 'You' : { in_game: 'Steve · at the table', recap: '✨ Steve · postgame recap' }[turn.kind] || 'Steve';
    const who = element(this.document, 'span', label, 'convo-bubble-who');
    who.title = `Message #${turn.id} · ${this.activityLabel(turn.activityId)}`;
    if (turn.kind) bubble.dataset.kind = turn.kind;
    bubble.append(who, element(this.document, 'p', turn.text, 'convo-bubble-text'));
    return bubble;
  }

  /** XMage's record of one game turn: evidence, folded to its first line until opened. */
  tableRow(turn) {
    const [head, ...rest] = turn.text.split('\n');
    if (turn.kind === 'result') {
      // The result, then the Table's postgame question that Steve answers through the whole turn pipeline.
      const wrap = element(this.document, 'div', undefined, 'convo-table-close');
      wrap.append(element(this.document, 'p', `🃏 ${head}`, 'convo-table-result'));
      const ask = rest.join(' ').trim();
      if (ask) wrap.append(element(this.document, 'p', ask, 'convo-table-ask'));
      return wrap;
    }
    const card = element(this.document, 'details', undefined, 'convo-table');
    const summary = element(this.document, 'summary', undefined, 'convo-table-head');
    summary.append(element(this.document, 'span', '🃏 Table', 'convo-table-who'), element(this.document, 'span', head.replace(/:$/u, ''), 'convo-table-turn'));
    summary.title = `Message #${turn.id} · XMage's record, not Steve's words`;
    card.append(summary, element(this.document, 'pre', rest.join('\n'), 'convo-table-text'));
    return card;
  }

  /** Suggestions waiting for you come first; ones already decided fold away below them. */
  renderProposals(proposals) {
    const waiting = proposals.filter(proposal => proposal.status === 'pending');
    const reviewed = proposals.filter(proposal => proposal.status !== 'pending');
    if (waiting.length) {
      this.proposals.append(element(this.document, 'p', `Waiting for you · ${waiting.length}`, 'convo-group-label convo-group-label--waiting'));
      for (const proposal of waiting) this.proposals.append(this.renderProposal(proposal));
    }
    if (!reviewed.length) return;
    const folded = element(this.document, 'details', undefined, 'convo-reviewed');
    folded.open = !waiting.length;
    folded.append(element(this.document, 'summary', `Already reviewed · ${reviewed.length}`, 'convo-group-label'));
    for (const proposal of reviewed) folded.append(this.renderProposal(proposal));
    this.proposals.append(folded);
  }

  renderExtractionDiagnostics({ model, notes, candidates, error }) {
    const panel = element(this.document, 'details', undefined, 'convo-reviewed convo-extraction-diagnostics');
    const rejected = candidates.filter(candidate => candidate.status === 'rejected').length;
    panel.open = !this.detail.proposals.length;
    panel.append(element(this.document, 'summary',
      `Extraction details · ${plural(candidates.length, 'candidate')} · ${rejected} rejected`, 'convo-group-label'));
    if (model) panel.append(element(this.document, 'p', model, 'subtext'));
    if (error) panel.append(element(this.document, 'p', error, 'subtext'));
    else if (!candidates.length) panel.append(element(this.document, 'p', 'Steve proposed no lessons on this run.', 'subtext'));
    for (const note of notes) panel.append(element(this.document, 'p', note, 'subtext'));
    const labels = { staged: 'Sent to review', merged: 'Combined with a matching suggestion', rejected: 'Rejected', uncommitted: 'Run failed before saving' };
    for (const candidate of candidates) {
      const row = element(this.document, 'article', undefined, 'memory-item memory-exchange-proposal');
      const refs = candidate.decisions.map(n => `#${n}`).join(', ');
      row.append(element(this.document, 'p', [labels[candidate.status], refs].filter(Boolean).join(' · '), 'memory-meta-tag'),
        element(this.document, 'h3', candidate.fact || 'Candidate with no lesson text'));
      for (const reason of candidate.reasons) row.append(element(this.document, 'p', reason, 'subtext'));
      panel.append(row);
    }
    this.proposals.append(panel);
  }

  renderProposal(proposal) {
    const pending = proposal.status === 'pending';
    const row = element(this.document, 'article', undefined, 'memory-item memory-exchange-proposal');
    row.dataset.status = proposal.status;
    // Deck strategy from Brew (2026-12-14) says its kind, and stays untested until a game follows it.
    const deckKind = DECK_KINDS[proposal.category];
    const meta = [deckKind ? `${deckKind} · 🧪 untested in play` : proposal.category === 'instruction' && proposal.cardNames ? 'Coaching' : '',
      !deckKind && proposal.provenance === 'steve_self' ? 'About Steve' : '', actionLabel[proposal.action],
      pending ? '' : proposal.status === 'approved' ? 'Approved' : 'Dismissed'].filter(Boolean);
    if (proposal.provenance === 'steve_self') row.dataset.about = 'steve';
    row.append(element(this.document, 'p', meta.join(' · '), 'memory-meta-tag'),
      element(this.document, 'h3', proposal.fact), element(this.document, 'p', proposal.rationale, 'subtext'));
    if (proposal.action === 'correction') row.append(element(this.document, 'p', `Current memory · ${proposal.target}`, 'subtext'));
    if (proposal.cardNames?.length) row.append(element(this.document, 'p', `🃏 ${proposal.cardNames.join(' · ')}`, 'memory-card-names'));
    // When it may come up in a game (2026-12-22): checked before recall ranks anything, so worth reading before approving.
    if (proposal.action === 'conditions') {
      // A change of conditions shows both sides: support and corrections never change them (2026-12-22).
      row.append(element(this.document, 'p', `🎯 Now: ${proposal.targetAppliesText ? `comes up ${proposal.targetAppliesText}` : 'no conditions, may come up anywhere'}`, 'memory-applies is-before'),
        element(this.document, 'p', `✨ Proposed: ${proposal.appliesText ? `comes up ${proposal.appliesText}` : 'no conditions'}`, 'memory-applies'));
    } else if (proposal.action === 'support' || proposal.action === 'correction') {
      row.append(element(this.document, 'p', `🎯 Keeps its conditions${proposal.targetAppliesText ? `: comes up ${proposal.targetAppliesText}` : ' (none)'}`, 'memory-applies' + (proposal.targetAppliesText ? '' : ' is-open')));
    } else if (deckKind || proposal.appliesText) row.append(element(this.document, 'p', proposal.appliesText ? `🎯 Comes up ${proposal.appliesText}` : '🎯 No conditions: may come up in any situation', 'memory-applies' + (proposal.appliesText ? '' : ' is-open')));
    // Hypotheses (Workshop 11): the playtest this belief tests, or why extraction left it unlinked.
    if (proposal.grounding?.hypothesis) row.append(element(this.document, 'p', `🔬 Tests hypothesis ${proposal.grounding.hypothesis.id} (revision ${proposal.grounding.hypothesis.revision})`, 'memory-hypothesis-tag'));
    else if (proposal.grounding?.hypothesisNote) row.append(element(this.document, 'p', `🔬 ${proposal.grounding.hypothesisNote}`, 'memory-hypothesis-tag is-unlinked'));
    appendMemoryEvidence(this.document, row, proposal.evidence, this.activityLabel);
    const grounding = proposal.grounding;
    if (grounding?.game && grounding.checks?.length) {
      const links = element(this.document, 'div', undefined, 'row');
      for (const n of new Set(grounding.checks.map(check => check.decision))) {
        if (!Number.isSafeInteger(n) || n < 1) continue;
        const link = element(this.document, 'a', `Inspect decision #${n}`, 'btn sm quiet');
        link.href = '/planner.html?' + new URLSearchParams({ game: grounding.game, decision: n });
        link.target = 'steve-planner';
        link.rel = 'noopener';
        links.append(link);
      }
      row.append(links);
    }
    if (pending) {
      const actions = element(this.document, 'div', undefined, 'row');
      for (const [decision, label] of [['approved', 'Approve'], ['rejected', 'Dismiss']]) {
        const button = element(this.document, 'button', label, `btn sm ${decision === 'approved' ? 'primary' : 'quiet'}`);
        button.type = 'button';
        button.disabled = Boolean(this.busy);
        if (decision === 'approved') button.dataset.sparkleClick = 'custom';
        button.addEventListener('click', () => {
          const origin = decision === 'approved' ? sparkleOrigin(button) : null;
          this.decide(proposal.id, decision, origin);
        });
        actions.append(button);
      }
      row.append(actions);
    }
    return row;
  }

  async extractSelected({ again = false } = {}) {
    if (this.busy || !this.available) return;
    if (again ? !['pending', 'complete'].includes(this.detail?.status) : this.detail?.status !== 'unprocessed') return;
    const id = this.detail.id;
    if (again) {
      const waiting = (this.detail.proposals || []).filter(p => p.status === 'pending').length;
      const ok = this.document.defaultView?.confirm(`Extract “${title(this.detail)}” again? ${waiting ? `The ${waiting} suggestion${waiting === 1 ? '' : 's'} waiting for review ${waiting === 1 ? 'is' : 'are'} replaced by the new run. ` : ''}Approved memories stay. If the run fails, press Extract memories to try again.`);
      if (!ok) return;
    }
    this.busy = true;
    this.state.textContent = 'Extracting…';
    this.state.dataset.state = 'processing';
    this.status.textContent = '';
    this.updateButtons();
    try {
      const { exchange, consolidation } = await request(this.scopedUrl(`/${id}/extract`), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...this.scopeBody(), ...(again && { again: true }) }),
      });
      this.busy = false;
      this.setDetail(exchange);
      if (again) this.status.textContent = `Extracted again: ${(exchange.proposals || []).filter(p => p.status === 'pending').length} suggestion(s) to review.`;
      if (consolidation?.runId) this.status.textContent = `Extracted! Unified consolidation run #${consolidation.runId} started.`;
      else if (consolidation?.busy) this.status.textContent = 'Extracted! Consolidation is already running.';
    } catch (error) {
      this.busy = false;
      await this.loadDetail(id, { quiet: true });
      this.status.textContent = error.message;
    }
  }

  async deleteSelected() {
    if (this.busy || !this.detail || this.detail.status === 'processing') return;
    const { id, turnCount } = this.detail;
    const confirmed = this.document.defaultView?.confirm(
      `Delete “${title(this.detail)}” (${turnCount} messages)? Its dream and any pending or dismissed suggestions from it are removed too. This can't be undone.`);
    if (!confirmed) return;
    this.busy = true;
    this.status.textContent = '';
    this.updateButtons();
    try {
      await request(this.scopedUrl(`/${id}`), {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.scopeBody()),
      });
      this.busy = false;
      this.detail = null;
      this.selected = null;
      await this.load(null);
      this.status.textContent = 'Conversation deleted.';
    } catch (error) {
      this.busy = false;
      this.render();
      this.status.textContent = error.message;
    }
  }

  async decide(id, decision, origin) {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = '';
    this.updateButtons();
    this.renderContent();
    try {
      const result = await request('/api/proposals/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.scopeBody({ id, decision })),
      });
      this.onDecision(result.brain, result, origin);
      this.busy = false;
      await this.loadDetail(this.detail.id, { quiet: true });
    } catch (error) {
      this.busy = false;
      this.render();
      this.status.textContent = error.message;
    }
  }
}
