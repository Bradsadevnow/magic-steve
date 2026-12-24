import { WorkshopAnalytics, manaSymbol } from './workshop-analytics.js';
import { renderChatMarkdown } from './chat-markdown.js';
import { cardMatcher } from './card-mentions.js';

export class Workshop {
  constructor(document, { onDeal, onMemoryScope, getBranch, onTrained } = {}) {
    this.document = document;
    this.onDeal = onDeal;
    this.onMemoryScope = onMemoryScope;
    this.getBranch = getBranch;
    this.onTrained = onTrained;
    this.subview = 'deck';
    this.format = 'commander';
    this.deck = null;
    this.decks = [];
    this.stockDecks = { commander: [], modern: [] };
    // The deck list's filters match Run setup's drawer (2026-12-23): several colors at once (a deck must play every
    // one picked), ✦ for two or more colors, ◇ for colorless, and an archetype.
    this.deckColorFilter = new Set();
    this.busy = false;
    this.version = null;
    this.savedAnalysis = null;
    this.selection = '';
    try { this.selection = localStorage.getItem('steve.workshop.deck') ?? ''; } catch { /* storage unavailable */ }
    if (!this.get('panel')) return;
    this.analytics = new WorkshopAnalytics(this.get('analytics'), (name, card) => this.showCard(name, card));
    const on = (id, event, fn) => this.get(id).addEventListener(event, fn);
    const submit = (id, fn) => on(id, 'submit', event => { event.preventDefault(); void fn(); });
    this.get('format-tabs')?.querySelectorAll('[data-format]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.format = btn.dataset.format === 'modern' ? 'modern' : 'commander';
        this.get('format-tabs')?.querySelectorAll('[data-format]').forEach(b => {
          const active = b.dataset.format === this.format;
          b.classList.toggle('is-active', active);
          b.classList.toggle('quiet', !active);
          b.setAttribute('aria-selected', String(active));
        });
        void this.loadStockFormat(this.format);
        this.renderDeckTiles();
      });
    });
    submit('new', () => this.run(async () => {
      const data = await this.request('', { name: this.get('new-name').value, format: this.format });
      this.select(data.deck);
      this.get('new-name').value = '';
      await this.refreshList();
    }));
    on('import', 'toggle', () => {
      if (this.get('import').open) void this.run(() => this.loadImports(), `Looking for ${this.format === 'modern' ? 'Modern' : 'Commander'} decks.`);
    });
    on('import-deck', 'change', () => void this.run(() => this.loadImportCommanders()));
    on('import-leader', 'change', () => this.setAvailable());
    submit('import-form', () => this.run(async () => {
      const reference = this.get('import-deck').value;
      const commander = this.get('import-leader').value;
      if (!reference || (this.format !== 'modern' && !commander)) return;
      const { deck } = await this.request('/import', { reference, commander, format: this.format });
      this.select(deck);
      this.get('import').open = false;
      this.say('Imported ' + deck.draft.name + ' as a new draft.');
      await this.refreshList();
    }, 'Importing the deck.'));
    on('back', 'click', () => void this.open(''));
    on('reload', 'click', () => void this.refresh());
    this.get('deck-search')?.addEventListener('input', () => this.renderDeckTiles());
    this.get('deck-arch')?.addEventListener('change', () => this.renderDeckTiles());
    const pips = this.get('deck-pips');
    if (pips) {
      const pipOpts = [
        { value: '', label: 'All', title: 'All color identities' },
        { value: 'W', label: 'W', title: 'White' },
        { value: 'U', label: 'U', title: 'Blue' },
        { value: 'B', label: 'B', title: 'Black' },
        { value: 'R', label: 'R', title: 'Red' },
        { value: 'G', label: 'G', title: 'Green' },
        { value: 'multi', label: '✦', title: 'Multicolor' },
        { value: 'C', label: '◇', title: 'Colorless (decks whose spells cost {C}, splashes included)' },
      ];
      const syncPips = () => {
        for (const b of pips.children) b.classList.toggle('active', b.dataset.color ? this.deckColorFilter.has(b.dataset.color) : !this.deckColorFilter.size);
      };
      for (const opt of pipOpts) {
        const btn = this.node('button', opt.label, `deck-pip-btn${opt.value ? ` pip-${opt.value}` : ' pip-all'}`);
        btn.type = 'button';
        btn.dataset.color = opt.value;
        btn.title = opt.title;
        btn.addEventListener('click', () => {
          if (!opt.value) this.deckColorFilter.clear();
          else if (this.deckColorFilter.has(opt.value)) this.deckColorFilter.delete(opt.value);
          else this.deckColorFilter.add(opt.value);
          syncPips();
          this.renderDeckTiles();
        });
        pips.append(btn);
      }
      syncPips();
    }
    const setup = () => void this.run(async () => {
      const data = await this.request('/setup', {});
      await this.refreshList();
      if (this.deck) this.select((await this.request('/' + this.deck.id)).deck);
      this.say(data.errors.length ? data.errors.join(' ') : 'Card catalog and rules are ready.');
    }, 'Building the local cards and rules.');
    on('setup', 'click', setup);
    on('editor-setup', 'click', setup);
    submit('rename', () => this.edit({ name: this.get('name').value }));
    on('sort', 'change', () => this.renderDecklist());
    on('view-mode', 'change', () => this.renderDecklist());
    on('filter', 'input', () => this.renderDecklist());
    // Drags (Stage 3): from Brew or the pool adds; between the main deck and the sideboard is one atomic move.
    this.dropTarget('deck-board', drag => ['brew', 'pool', 'side'].includes(drag.source),
      drag => [drag.source === 'side' ? { action: 'move', name: drag.name, to: 'main' } : { action: 'add', name: drag.name }]);
    this.dropTarget('cut-zone', drag => ['deck', 'side'].includes(drag.source),
      drag => [{ action: 'remove', name: drag.name, ...(drag.source === 'side' && { zone: 'side' }) }]);
    this.dropTarget('side-zone', drag => this.deck?.draft?.format === 'modern' && ['deck', 'brew', 'pool'].includes(drag.source),
      drag => [drag.source === 'deck' ? { action: 'move', name: drag.name, to: 'side' } : { action: 'add', name: drag.name, zone: 'side' }]);
    this.dropTarget('command-zone', drag => drag.commander && drag.name !== this.deck.draft.commander, drag => {
      const edits = [];
      const previous = this.deck.draft.commander;
      if (drag.source === 'deck') edits.push({ action: 'remove', name: drag.name });
      if (drag.source === 'deck' && previous && !this.deck.draft.cards.some(card => card.name === previous)) {
        edits.push({ action: 'add', name: previous });
      }
      edits.push({ action: 'commander', name: drag.name });
      return edits;
    });
    submit('chat-form', () => this.send());
    on('chat-train', 'click', () => void this.trainFromBrew());
    on('chat-interview', 'click', () => void this.interview());
    on('chat-clear', 'click', () => void this.clearBrew());
    on('undo', 'click', () => void this.edit({ undo: true }));
    on('save', 'click', () => void this.run(async () => {
      const oldVersion = this.deck.versions.at(-1)?.version;
      await this.apply('save');
      const savedVersion = this.deck.versions.at(-1)?.version;
      this.say(savedVersion === oldVersion ? 'This version is already saved.' : 'Saved version ' + savedVersion + '.');
      await this.refreshList();
    }, 'Saving the list and its brewing notes…'));
    on('versions', 'change', () => void this.run(async () => {
      const requested = Number(this.get('versions').value) || null;
      try {
        this.savedAnalysis = requested ? (await this.request('/' + this.deck.id + '/analysis?version=' + requested)).analysis : null;
        this.version = requested;
        this.render();
      } finally {
        this.get('versions').value = this.version ?? '';
      }
    }));
    on('restore', 'click', () => void this.run(async () => {
      await this.apply('edit', { version: this.version });
      this.version = null;
      this.savedAnalysis = null;
      this.render();
    }));
    on('deal', 'click', () => void this.run(async () => {
      const data = await this.request('/' + this.deck.id + '/deal', {
        version: this.version ?? this.deck.versions.at(-1)?.version, opponent: this.get('opponent').value, run: this.get('run').value, rules: this.get('rules').checked,
      });
      this.onDeal?.(data.table);
    }, 'Opening the Commander table…'));
    for (const btn of this.document.querySelectorAll('[data-workshop-subview]')) {
      btn.addEventListener('click', () => this.setSubview(btn.dataset.workshopSubview));
    }
    this.setupPool();
    this.considering = { tab: 'pending', seen: new Set(), deckId: null };
    for (const tab of this.document.querySelectorAll('[data-considering-tab]')) {
      tab.addEventListener('click', () => {
        this.considering.tab = ['decided', 'experiments', 'playtests'].includes(tab.dataset.consideringTab) ? tab.dataset.consideringTab : 'pending';
        for (const btn of this.document.querySelectorAll('[data-considering-tab]')) {
          const active = btn.dataset.consideringTab === this.considering.tab;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-pressed', String(active));
        }
        this.renderConsidering();
      });
    }
  }

  // ── Considering board (Workshop Stage 4, 2026-12-19) ──────────────────────────────────────────────────────────
  // Steve's swaps wait here for Brad. The panel opens by itself when a swap arrives that Brad hasn't seen.
  renderConsidering() {
    const panel = this.get('considering');
    if (!panel) return;
    const deck = this.deck;
    const board = deck?.considering ?? [];
    const pending = board.filter(entry => entry.status === 'pending');
    const count = this.get('considering-count');
    count.hidden = !pending.length;
    count.textContent = String(pending.length);
    if (this.considering.deckId !== deck?.id) { this.considering.deckId = deck?.id; this.considering.seen = new Set(pending.map(entry => entry.id)); if (pending.length) panel.open = true; }
    else if (pending.some(entry => !this.considering.seen.has(entry.id))) { panel.open = true; this.considering.tab = 'pending'; for (const entry of pending) this.considering.seen.add(entry.id); }
    for (const btn of this.document.querySelectorAll('[data-considering-tab]')) {
      const active = btn.dataset.consideringTab === this.considering.tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    const list = this.get('considering-list');
    const tests = deck?.playtests?.list ?? [];
    const waiting = tests.filter(t => t.status === 'proposed').length;
    const testTab = this.document.querySelector('[data-considering-tab="playtests"]');
    if (testTab) testTab.textContent = '🔬 Playtests' + (waiting ? ' · ' + waiting + ' new' : '');
    if (this.considering.tab === 'playtests') {
      const order = { proposed: 0, tracking: 1, paused: 2, dismissed: 3 };
      const cards = [...tests].sort((a, b) => order[a.status] - order[b.status] || b.id.localeCompare(a.id, undefined, { numeric: true })).map(t => this.playtestCard(t));
      list.replaceChildren(this.everyGameCard(deck?.playtests?.every), ...(cards.length ? cards
        : [this.node('p', 'No playtest questions yet. Ask Steve in Brew what to test (or to turn a pilot’s guide’s open questions into playtests), and they land here for you to track.', 'table-status')]));
      return;
    }
    if (this.considering.tab === 'experiments') {
      const found = deck?.experiments?.list ?? [];
      const cards = [...found].reverse().map(x => this.experimentCard(x, board.find(entry => entry.id === x.id)));
      const loose = deck?.experiments?.unversioned ?? 0;
      if (loose) cards.push(this.node('p', `${loose} game${loose === 1 ? '' : 's'} played the stock list or a draft no saved version matches, so ${loose === 1 ? 'it isn’t' : 'they aren’t'} credited to any swap.`, 'table-status'));
      list.replaceChildren(...(cards.length ? cards : [this.node('p', 'No experiments yet. Every swap you accept becomes one: save a version, play games with it, and the evidence collects here.', 'table-status')]));
      return;
    }
    const shown = this.considering.tab === 'pending' ? pending : board.filter(entry => entry.status !== 'pending').reverse();
    if (!shown.length) {
      list.replaceChildren(this.node('p', this.considering.tab === 'pending'
        ? 'Nothing waiting. Ask Steve in Brew what he’d change, and his swaps land here for you to accept or reject.'
        : 'No decisions yet.', 'table-status'));
      return;
    }
    list.replaceChildren(...shown.map(entry => this.swapCard(entry)));
  }

  swapCard(entry) {
    const STATUS = { pending: '⏳ Pending', accepted: '✓ Accepted', rejected: '✗ Rejected', void: '⚠ No longer applies' };
    const faces = this.deck?.boardCards ?? {};
    const card = this.node('article', '', `workshop-swap is-${entry.status}`);
    card.id = 'workshop-swap-' + entry.id;
    const head = this.node('header', '', 'workshop-swap-head');
    head.append(this.node('strong', entry.id, 'workshop-research-id'), this.node('span', STATUS[entry.status] ?? entry.status, 'workshop-swap-status'));
    const when = [entry.by === 'steve' ? 'Steve' : entry.by === 'brad' ? 'You' : entry.by, String(entry.at ?? '').slice(0, 10), entry.version != null && `saved in v${entry.version}`].filter(Boolean).join(' · ');
    head.append(this.node('small', when, 'workshop-research-when'));
    card.append(head);
    if (entry.revises) card.append(this.button(`↺ revises ${entry.revises}`, () => this.openSource(entry.revises), 'workshop-swap-from workshop-swap-revises'));
    const where = item => item.zone === 'side' ? ' (SB)' : item.zone === 'commander' ? ' 👑' : '';
    const flow = this.node('div', '', 'workshop-swap-flow');
    const side = (items, className, empty) => {
      const box = this.node('div', '', 'workshop-swap-side ' + className);
      if (!items.length) box.append(this.node('small', empty, 'table-status'));
      for (const item of items) {
        const row = this.node('span', '', 'workshop-swap-card');
        row.append(this.cardChip(item.name, `${item.count > 1 ? item.count + '× ' : ''}${item.name}${where(item)}`, faces[item.name] ?? {}));
        if (item.from) {
          const from = this.button(item.from, () => this.openSource(item.from), 'workshop-swap-from');
          from.title = /^r\d+$/u.test(item.from) ? `Open ${item.from} in Steve’s research` : item.from === 'deck' ? 'Already in the deck'
            : /^c\d+$/u.test(item.from) ? `Brings back what ${item.from} took out` : `Memory ${item.from}`;
          row.append(from);
        }
        box.append(row);
      }
      return box;
    };
    flow.append(side(entry.out, 'is-out', 'nothing out'), this.node('span', '⇢', 'workshop-swap-arrow'), side(entry.in, 'is-in', 'nothing in'));
    card.append(flow);
    const facts = this.node('dl', '', 'workshop-swap-facts');
    for (const [label, value] of [['Why', entry.rationale], ['Expected improvement', entry.improvement], ['Tradeoffs', entry.tradeoffs]]) {
      facts.append(this.node('dt', label), this.node('dd', value || '—'));
    }
    card.append(facts);
    if (entry.note) card.append(this.node('p', `Your note: ${entry.note}`, 'workshop-swap-note'));
    if (entry.status === 'void') card.append(this.node('p', '⚠ ' + (entry.reasons ?? []).join(' '), 'workshop-swap-reason'));
    if (entry.status === 'accepted' && entry.changes?.length) card.append(this.node('p', entry.changes.join(' · '), 'workshop-swap-changes'));
    if (entry.status === 'pending' && !this.version) {
      const actions = this.node('div', '', 'workshop-swap-actions');
      const note = this.node('input', '', 'workshop-filter-input workshop-swap-input');
      note.placeholder = 'Note for Steve (optional)';
      note.maxLength = 300;
      note.setAttribute('aria-label', `Note on ${entry.id} for Steve`);
      const decide = decision => void this.run(async () => {
        await this.apply('consider', { swap: entry.id, decision, note: note.value });
        const after = this.deck.considering.find(item => item.id === entry.id);
        this.say(after?.status === 'void' ? `${entry.id} no longer applies: ${after.reasons.join(' ')}` : `${entry.id} ${after?.status}.`);
      });
      actions.append(note, this.button('✓ Accept', () => decide('accept'), 'btn sm workshop-swap-accept'), this.button('✗ Reject', () => decide('reject'), 'btn sm quiet workshop-swap-reject'));
      card.append(actions);
    }
    return card;
  }

  /** One accepted swap as an experiment (Stage 6): evidence from the records, Steve's reads, then your verdict. */
  experimentCard(x, entry) {
    const STATUS = { unsaved: '💾 Not saved yet', waiting: '⏳ Waiting for games', unexposed: '🌫️ Not tested yet', testing: '🧪 Testing' };
    const pct = p => Math.round(p * 100) + '%';
    const card = this.node('article', '', `workshop-experiment is-${x.status}`);
    card.id = 'workshop-experiment-' + x.id;
    const head = this.node('header', '', 'workshop-swap-head');
    head.append(this.node('strong', x.id, 'workshop-research-id'), this.node('span', STATUS[x.status] ?? x.status, 'workshop-experiment-status'),
      this.node('small', x.versions.length ? 'tested on v' + x.versions.join(', v') : '', 'workshop-research-when'));
    card.append(head);
    const swapLine = [entry?.out?.map(i => '−' + i.count + ' ' + i.name).join(', '), entry?.in?.map(i => '+' + i.count + ' ' + i.name).join(', ')].filter(Boolean).join(' · ');
    card.append(this.node('p', swapLine, 'workshop-swap-changes'));
    const claim = this.node('p', '', 'workshop-experiment-claim');
    claim.append(this.node('b', 'Expected: '), this.node('span', x.improvement || '—'));
    card.append(claim);
    if (x.said) card.append(this.node('p', x.said, 'workshop-experiment-said'));
    // Evidence: the record, beside the version before it.
    if (x.record.games || x.baseline?.games) {
      const rec = this.node('div', '', 'workshop-experiment-record');
      const row = (label, r) => {
        const box = this.node('div', '', 'workshop-experiment-rec');
        box.append(this.node('small', label), this.node('strong', r.games ? r.wins + '–' + r.losses : '—'));
        if (r.range) {
          const bar = this.node('span', '', 'workshop-experiment-range');
          bar.style.setProperty('--lo', String(r.range[0]));
          bar.style.setProperty('--hi', String(r.range[1]));
          bar.title = 'Plausible win rate: ' + pct(r.range[0]) + '–' + pct(r.range[1]);
          box.append(bar, this.node('small', pct(r.range[0]) + '–' + pct(r.range[1]) + (r.note ? ' · ' + r.note : '')));
        }
        return box;
      };
      rec.append(row('With this swap', x.record));
      if (x.baseline) rec.append(row('v' + x.baselineVersion + ' before it', x.baseline));
      card.append(rec);
    }
    // Evidence: the exposure ladder for each incoming card.
    const LADDER = [['included', 'Included'], ['seen', 'Seen'], ['opportunity', 'Opportunity'], ['used', 'Used'], ['resolved', 'Resolved'], ['effect', 'Observed effect']];
    for (const c of x.incoming) {
      if (!c.included) continue;
      const ladder = this.node('div', '', 'workshop-ladder');
      ladder.append(this.node('span', c.name, 'workshop-ladder-name'));
      for (const [key, name] of LADDER) {
        // Opportunity (Workshop 10) is an estimate: games it was affordable, of the games with events to read.
        const opp = key === 'opportunity' ? c.opportunity : null;
        const value = opp ? opp.affordable : c[key];
        const of = opp ? opp.games : c.included;
        const measured = opp ? value != null : key !== 'opportunity' && Object.hasOwn(c, key);
        const step = this.node('span', '', 'workshop-ladder-step' + (measured ? '' : ' is-unmeasured') + (opp ? ' is-estimate' : ''));
        step.style.setProperty('--p', measured ? String(value / Math.max(1, of)) : '0');
        step.append(this.node('b', measured ? (opp ? '≈' : '') + value + '/' + of : '—'), this.node('small', opp ? 'Affordable' : name));
        step.title = !measured ? `${name}: not measured yet`
          : opp ? `Affordable in ${value} of ${of} games (an estimate: lands and permanents whose text says "Add"). It waited ${opp.waited} affordable turn${opp.waited === 1 ? '' : 's'} in hand.`
            : `${name}: ${c[key]} of ${c.included} games`;
        ladder.append(step);
      }
      card.append(ladder);
      if (c.heldNote) card.append(this.node('p', 'ℹ️ ' + c.heldNote, 'workshop-experiment-said'));
      if (c.read < c.included) card.append(this.node('p', `${c.included - c.read} game${c.included - c.read === 1 ? ' has' : 's have'} no observations to read.`, 'table-status'));
    }
    for (const c of x.outgoing.filter(item => item.included)) {
      card.append(this.node('p', `Before: ${c.name} seen in ${c.seen}/${c.included}, used in ${c.used}/${c.included} games on v${x.baselineVersion}.`, 'workshop-experiment-said'));
    }
    if (x.games.length) {
      const games = this.node('details', '', 'workshop-experiment-games');
      games.append(this.node('summary', '🎮 Games (' + x.games.length + ')'));
      const ul = this.node('ul');
      for (const g of x.games) {
        const li = this.node('li');
        li.append(this.node('span', (g.winner === 'steve' ? '🏆 ' : g.winner ? '💥 ' : '· ') + 'v' + g.version + ' vs ' + g.opponent, ''),
          this.node('small', ' ' + g.how, 'table-status'));
        if (g.recap) li.append(this.node('p', 'Steve’s postgame read: ' + g.recap, 'workshop-experiment-belief'));
        ul.append(li);
      }
      games.append(ul);
      card.append(games);
    }
    // Interpretation: Steve's reads, labeled as his beliefs.
    for (const a of x.assessments.slice(-2)) {
      const read = this.node('p', '', 'workshop-experiment-belief is-' + a.read.replace(/\s+/gu, '-'));
      read.append(this.node('b', '🐾 Steve reads it as ' + a.read + ': '), this.node('span', a.why || ''), this.node('small', ' · his belief, ' + String(a.at).slice(0, 10)));
      card.append(read);
    }
    // Verdict: yours.
    if (x.evaluation) {
      const v = this.node('p', '', 'workshop-experiment-verdict is-' + x.evaluation.key);
      v.append(this.node('b', 'Your verdict: ' + x.evaluation.verdict), this.node('span', (x.evaluation.note ? ' · “' + x.evaluation.note + '”' : '') + ' · ' + String(x.evaluation.at).slice(0, 10)));
      card.append(v);
    }
    for (const r of x.revisedBy) card.append(this.button(`↺ ${r.id} revises this (${r.status})`, () => this.openSource(r.id), 'workshop-swap-from workshop-swap-revises'));
    if (!this.version) {
      const actions = this.node('div', '', 'workshop-swap-actions');
      const note = this.node('input', '', 'workshop-filter-input workshop-swap-input');
      note.placeholder = 'Note (optional)';
      note.maxLength = 300;
      note.setAttribute('aria-label', `Verdict note on ${x.id}`);
      const judge = verdict => void this.run(async () => {
        await this.apply('evaluate', { swap: x.id, verdict, note: note.value });
        const filed = verdict === 'revert' ? this.deck.considering.filter(item => item.revises === x.id).at(-1) : null;
        this.say(filed ? `${x.id}: revert filed as ${filed.id} on the board. Accept it to change the deck.` : `${x.id}: verdict saved.`);
      });
      const pendingRevert = x.revisedBy.some(r => r.status === 'pending');
      const revert = this.button('✗ Revert', () => judge('revert'), 'btn sm quiet workshop-swap-reject');
      revert.disabled = pendingRevert;
      if (pendingRevert) revert.title = 'A revert is already waiting on the board';
      actions.append(note, this.button('✓ Keep', () => judge('keep'), 'btn sm workshop-swap-accept'), this.button('⏳ Keep testing', () => judge('testing'), 'btn sm quiet'), revert);
      card.append(actions);
    }
    return card;
  }

  // ── Playtests (Workshop 10, 2026-12-20) ──────────────────────────────────────────────────────────────────────
  // Every value wears its evidence: a recorded event, a snapshot, an estimate, or something the record can't tell.
  static QUALITY = {
    observed: ['👁', 'recorded event', 'is-observed'], last_seen: ['📸', 'last recorded snapshot', 'is-snapshot'],
    estimated: ['≈', 'estimate', 'is-estimate'], unresolved: ['❓', 'the record can’t tell', 'is-unresolved'], link: ['📖', 'decisions to read', 'is-link'],
  };
  static FIELDS = {
    drawn: 'Drawn', cast: 'Cast on his turn', casts: 'Casts', left: 'Left the battlefield', how_left: 'How it left', activations: 'Activations',
    turns_in_hand: 'Turns in hand', affordable: 'Affordable', waited: 'Affordable turns it waited', instead: 'Cast instead while it waited',
    hand_before: 'Hand size before casting', mana: 'Mana available', drawn_after: 'Cards drawn after, that turn', my_board: 'His permanents',
    their_board: 'Their permanents', from_hand: 'Cast from hand', from_command: 'Cast from command zone', not_seen: 'Cast from an unseen zone',
    uses: 'Casts and activations', mine_change: 'His permanents ±', their_change: 'Their permanents ±', decisions: 'Decisions',
    lands: 'Lands', no_land_drop: 'Turns without a land drop (first 6)', six_mana_turn: 'First turn with 6 mana', life: 'Life',
    first_cast: 'First cast on his turn', taken: 'Mulligans', turns: 'His turns', won: 'Won', cards: 'Stuck in hand',
  };

  qualityBadge(q) {
    const [icon, label, cls] = Workshop.QUALITY[q] ?? ['·', q, ''];
    const badge = this.node('span', icon, 'playtest-quality ' + cls);
    badge.title = label;
    badge.setAttribute('aria-label', label);
    return badge;
  }

  /** One summarized field as a row: its name, its value drawn for its kind, and its evidence badge. */
  probeRow(field, s) {
    const row = this.node('div', '', 'playtest-row ' + (Workshop.QUALITY[s.q]?.[2] ?? ''));
    row.append(this.node('span', Workshop.FIELDS[field] ?? field.replace(/_/gu, ' '), 'playtest-field'));
    const value = this.node('div', '', 'playtest-value');
    if (s.kind === 'count') {
      const meter = this.node('span', '', 'playtest-meter');
      meter.style.setProperty('--p', String(s.of ? s.yes / s.of : 0));
      value.append(this.node('b', s.yes + ' / ' + s.of), this.node('small', ' games'), meter);
    } else if (s.kind === 'number') {
      value.append(s.n ? this.node('b', String(s.median)) : this.node('b', '—'),
        this.node('small', s.n ? (s.min !== s.max ? ` median · ${s.min}–${s.max}` : ' median') + ` · ${s.n} of ${s.games} games` : ` none in ${s.games} games`));
    } else if (s.kind === 'curve') {
      const bars = this.node('span', '', 'playtest-curve');
      const top = Math.max(1, ...s.curve.filter(Number.isFinite));
      s.curve.forEach((v, i) => {
        const bar = this.node('span', '', 'playtest-bar');
        bar.style.setProperty('--h', String(Number.isFinite(v) ? v / top : 0));
        bar.title = `His turn ${i + 1}: ${v ?? '—'}`;
        bar.append(this.node('i', v ?? '–'), this.node('small', String(i + 1)));
        bars.append(bar);
      });
      value.append(bars, this.node('small', ` median of ${s.n} games, by his turn`));
    } else if (s.kind === 'names') {
      if (!s.top.length) value.append(this.node('small', 'none'));
      for (const [name, n] of s.top) value.append(this.node('span', `${name} ×${n}`, 'playtest-name'));
    } else if (s.kind === 'links') {
      const more = this.node('details', '', 'playtest-links');
      more.append(this.node('summary', `${s.links.length} decision${s.links.length === 1 ? '' : 's'} to read`));
      const ul = this.node('ul');
      for (const link of s.links.slice(0, 30)) ul.append(this.node('li', `${link.game.slice(0, 16)} · #${link.n} ${link.message}`));
      more.append(ul);
      value.append(more);
    }
    row.append(value, this.qualityBadge(s.q));
    return row;
  }

  probeBlock(p) {
    const box = this.node('section', '', 'playtest-probe');
    const title = this.node('h5', '', 'playtest-probe-title');
    if (p.card) title.append(this.node('span', '🃏 ' + p.card, 'playtest-card'), this.node('span', ' · '));
    title.append(this.node('span', p.label));
    box.append(title);
    const fields = Object.entries(p.summary ?? {});
    if (!fields.length) box.append(this.node('small', 'No games to read yet.', 'table-status'));
    for (const [field, s] of fields) box.append(this.probeRow(field, s));
    return box;
  }

  everyGameCard(every) {
    const card = this.node('article', '', 'playtest is-every');
    const head = this.node('header', '', 'workshop-swap-head');
    head.append(this.node('strong', '📊 Every game', 'playtest-every-title'),
      this.node('span', every?.games ? `${every.games} game${every.games === 1 ? '' : 's'}${every.enough ? '' : ' · too few to tell'}` : 'no games yet', 'playtest-status'));
    card.append(head);
    if (!every?.games) { card.append(this.node('p', 'Play this deck and every game adds its mana curve, commander timing, mulligans and stuck cards here.', 'table-status')); return card; }
    const grid = this.node('div', '', 'playtest-every-grid');
    for (const p of every.probes) if (Object.keys(p.summary).length) grid.append(this.probeBlock(p));
    card.append(grid, this.legend());
    return card;
  }

  legend() {
    const legend = this.node('p', '', 'playtest-legend');
    for (const q of ['observed', 'last_seen', 'estimated', 'unresolved']) legend.append(this.qualityBadge(q), this.node('small', Workshop.QUALITY[q][1]));
    return legend;
  }

  playtestCard(t) {
    const STATUS = { proposed: '💡 Proposed', tracking: '🔬 Tracking', paused: '⏸ Paused', dismissed: '🗑 Dismissed' };
    const card = this.node('article', '', 'playtest is-' + t.status);
    card.id = 'workshop-playtest-' + t.id;
    const head = this.node('header', '', 'workshop-swap-head');
    const on = t.asked.on?.version === 'draft' || t.asked.on?.version == null ? 'the draft' : 'v' + t.asked.on.version;
    head.append(this.node('strong', t.id, 'workshop-research-id'), this.node('span', STATUS[t.status] ?? t.status, 'playtest-status'),
      this.node('small', `${t.asked.by === 'steve' ? 'Steve' : 'You'} · asked on ${on} · ${String(t.asked.at).slice(0, 10)}`, 'workshop-research-when'));
    card.append(head, this.node('p', t.question, 'playtest-question'));
    if (t.cards.length) {
      const chips = this.node('div', '', 'playtest-cards');
      for (const name of t.cards) chips.append(this.node('span', name, 'playtest-name'));
      card.append(chips);
    }
    const criteria = this.node('div', '', 'playtest-criteria');
    const crit = (label, text, cls) => { const box = this.node('div', '', 'playtest-criterion ' + cls); box.append(this.node('b', label), this.node('span', text)); return box; };
    criteria.append(crit('✅ Supports it if', t.supports_if, 'is-supports'), crit('⚠️ Weakens it if', t.weakens_if, 'is-weakens'));
    card.append(criteria);
    if (t.revised) {
      const orig = this.node('details', '', 'playtest-original');
      orig.append(this.node('summary', `↺ Revised ${t.revised.times === 1 ? 'once' : t.revised.times + ' times'}, last after ${t.revised.after_games} game${t.revised.after_games === 1 ? '' : 's'} · original criteria`));
      orig.append(this.node('p', '“' + t.revised.original.question + '”'), this.node('p', 'Supported if: ' + t.revised.original.supports_if), this.node('p', 'Weakened if: ' + t.revised.original.weakens_if));
      card.append(orig);
    }
    if (t.paused) card.append(this.node('p', '⏸ ' + t.paused, 'workshop-swap-reason'));
    const scope = [`${t.games} game${t.games === 1 ? '' : 's'} counted`, t.before && `${t.before} played before it was asked`,
      t.without && `${t.without} without its cards`, t.unknown && `${t.unknown} with an unknown list`].filter(Boolean).join(' · ');
    const scopeLine = this.node('p', scope, 'playtest-scope');
    if (!t.enough) scopeLine.append(this.node('span', 'too few to tell', 'playtest-few'));
    card.append(scopeLine);
    if (t.games) for (const p of t.probes) card.append(this.probeBlock(p));
    for (const a of t.reads.slice(-2)) {
      const read = this.node('p', '', 'workshop-experiment-belief is-' + (a.read === 'weakened' ? 'not-supported' : a.read));
      read.append(this.node('b', '🐾 Steve reads it as ' + a.read + ': '), this.node('span', a.why || ''), this.node('small', ' · his belief, ' + String(a.at).slice(0, 10)));
      card.append(read);
    }
    if (t.note) card.append(this.node('p', 'Your note: ' + t.note, 'workshop-swap-note'));
    if (t.status !== 'proposed' && t.status !== 'dismissed') card.append(this.hypothesisBeliefs(t), this.hypothesisVerdict(t));
    const actions = this.node('div', '', 'workshop-swap-actions');
    const decide = decision => void this.run(async () => {
      await this.apply('playtest', { playtest: t.id, decision });
      this.say(`${t.id} ${decision === 'track' ? 'is being tracked' : decision === 'dismiss' ? 'dismissed' : 'reopened'}.`);
    });
    if (t.status === 'proposed') actions.append(this.button('🔬 Track', () => decide('track'), 'btn sm workshop-swap-accept'), this.button('🗑 Dismiss', () => decide('dismiss'), 'btn sm quiet workshop-swap-reject'));
    else if (t.status === 'dismissed') actions.append(this.button('↺ Reopen', () => decide('reopen'), 'btn sm quiet'));
    else actions.append(this.button('🗑 Dismiss', () => decide('dismiss'), 'btn sm quiet workshop-swap-reject'));
    card.append(actions);
    return card;
  }

  // Hypotheses (Workshop 11): the Deck Memory beliefs a playtest tests, linked by its id, and your verdict on them.
  hypothesisBeliefs(t) {
    const box = this.node('section', '', 'hypothesis-beliefs');
    box.append(this.node('h5', '🧠 Beliefs it tests', 'playtest-probe-title'));
    if (!this.deck?.playtests?.memory) { box.append(this.node('small', 'Deck Memory isn’t available here.', 'table-status')); return box; }
    const STATUS = { supported_in_play: '✓ supported in play', refuted_in_play: '✗ refuted in play', untested_hypothesis: '🧪 untested in play' };
    if (!t.beliefs.length) box.append(this.node('small', 'No belief linked yet. Extraction links the beliefs that state this claim; link others here.', 'table-status'));
    for (const b of t.beliefs) {
      const row = this.node('div', '', 'hypothesis-belief is-' + (b.evidenceStatus ?? 'untested_hypothesis'));
      row.append(this.node('span', b.fact, 'hypothesis-belief-fact'), this.node('span', STATUS[b.evidenceStatus] ?? b.evidenceStatus ?? '', 'hypothesis-belief-status'),
        this.button('Unlink', () => void this.run(async () => { await this.apply('belief', { playtest: t.id, fact: b.id, unlink: true }); this.say(`Unlinked from ${t.id}.`); }), 'btn sm quiet'));
      row.title = b.hypothesis?.by === 'brad' ? 'You linked this' : 'Linked by extraction';
      box.append(row);
    }
    if (t.candidates.length) {
      const pick = this.node('select', '', 'workshop-filter-input hypothesis-pick');
      pick.setAttribute('aria-label', `Link a belief to ${t.id}`);
      pick.append(new Option('Link a belief…', ''));
      for (const c of t.candidates) pick.append(new Option((c.note ? '⚠ ' : '') + c.fact.slice(0, 110), String(c.id)));
      const link = this.button('🔗 Link', () => void this.run(async () => {
        if (!pick.value) return;
        await this.apply('belief', { playtest: t.id, fact: Number(pick.value) });
        this.say(`Linked to ${t.id}.`);
      }), 'btn sm');
      const row = this.node('div', '', 'hypothesis-link-row');
      row.append(pick, link);
      box.append(row);
    }
    return box;
  }

  hypothesisVerdict(t) {
    const box = this.node('section', '', 'hypothesis-verdict');
    const v = t.verdict;
    if (v) {
      const opp = Object.entries(v.conditions.opponents ?? {}).map(([name, n]) => `${name}${n > 1 ? ' ×' + n : ''}`).join(', ');
      const p = this.node('p', '', 'workshop-experiment-verdict is-' + (v.verdict === 'supported' ? 'keep' : v.verdict === 'refuted' ? 'revert' : 'testing'));
      p.append(this.node('b', 'Your verdict: ' + v.label), this.node('span', ` · revision ${v.revision} · ${v.conditions.games} game${v.conditions.games === 1 ? '' : 's'}${opp ? ' vs ' + opp : ''} · ${String(v.at).slice(0, 10)}${v.note ? ' · “' + v.note + '”' : ''}`));
      p.title = 'Holds under the conditions tested: these games, this revision of the question.\n' + (v.evidence ?? []).join('\n');
      box.append(p);
      if (v.stale) box.append(this.node('p', '↻ More games or a revision since this verdict. It still stands for what it judged.', 'workshop-experiment-said'));
      if (t.verdicts.length > 1) {
        const old = this.node('details', '', 'playtest-original');
        old.append(this.node('summary', `📜 Earlier verdicts (${t.verdicts.length - 1})`));
        for (const e of t.verdicts.slice(0, -1).reverse()) old.append(this.node('p', `${e.label} · revision ${e.revision} · ${e.conditions.games} games · ${String(e.at).slice(0, 10)}${e.note ? ' · “' + e.note + '”' : ''}`));
        box.append(old);
      }
    }
    const actions = this.node('div', '', 'workshop-swap-actions');
    const note = this.node('input', '', 'workshop-filter-input workshop-swap-input');
    note.placeholder = 'Note (optional)';
    note.maxLength = 300;
    note.setAttribute('aria-label', `Verdict note on ${t.id}`);
    const judge = verdict => void this.run(async () => {
      await this.apply('judge', { playtest: t.id, verdict, note: note.value });
      this.say(`${t.id}: verdict saved${t.beliefs.length ? `, and ${t.beliefs.length} linked belief${t.beliefs.length === 1 ? '' : 's'} updated in Deck Memory` : ''}.`);
    });
    const judgeBtn = (label, verdict, cls) => { const b = this.button(label, () => judge(verdict), cls); b.disabled = !t.games; if (!t.games) b.title = 'No games counted yet'; return b; };
    actions.append(note, judgeBtn('✓ Supported', 'supported', 'btn sm workshop-swap-accept'), judgeBtn('⏳ Keep testing', 'testing', 'btn sm quiet'), judgeBtn('✗ Refuted', 'refuted', 'btn sm quiet workshop-swap-reject'));
    box.append(actions);
    return box;
  }

  // ── Deck dashboard (Workshop 12, 2026-12-20) ─────────────────────────────────────────────────────────────────
  // What the list says, what the games show, and where the hypotheses stand, in one view. Every number keeps its
  // evidence badge, and expected versus actual says what each side measures.
  renderDashboard() {
    const box = this.get('dashboard-subview');
    if (!box || this.subview !== 'dashboard' || !this.deck) return;
    const deck = this.deck;
    const dash = deck.dashboard ?? {};
    const k = dash.kpis ?? {};
    const pct = p => (p == null ? '—' : Math.round(p * 100) + '%');
    const hero = this.node('header', '', 'dash-hero');
    const art = deck.analysis?.commanderArt;
    if (art) hero.style.setProperty('--art', `url("${art}")`);
    hero.append(this.node('span', '✦ Deck dashboard', 'dash-kicker'), this.node('h3', deck.draft.name, 'dash-title'),
      this.node('p', `${dash.games?.length ?? 0} game${dash.games?.length === 1 ? '' : 's'} read${dash.unread ? ` · ${dash.unread} without records` : ''} · every number wears its evidence`, 'dash-sub'));
    const tiles = this.node('div', '', 'dash-kpis');
    const tile = (icon, label, value, sub, q, extra) => {
      const t = this.node('article', '', 'dash-kpi');
      const head = this.node('div', '', 'dash-kpi-head');
      head.append(this.node('span', icon, 'dash-kpi-icon'), this.node('small', label));
      if (q) head.append(this.qualityBadge(q));
      t.append(head, this.node('strong', value, 'dash-kpi-value' + (q === 'estimated' ? ' is-estimate' : '')), this.node('small', sub, 'dash-kpi-sub'));
      if (extra) t.append(extra);
      tiles.append(t);
    };
    const g = k.games ?? {};
    let range = null;
    if (g.range) {
      range = this.node('span', '', 'workshop-experiment-range dash-range');
      range.style.setProperty('--lo', String(g.range[0]));
      range.style.setProperty('--hi', String(g.range[1]));
      range.title = 'Plausible win rate: ' + pct(g.range[0]) + '–' + pct(g.range[1]);
    }
    tile('🏆', 'Record', g.value ? `${g.wins}–${g.losses}` : '—', g.value ? `win rate ${pct(g.range?.[0])}–${pct(g.range?.[1])}${g.enough ? '' : ' · too few to tell'}` : 'no finished games', 'observed', range);
    tile('💎', 'Six mana by', k.sixMana?.n ? 'turn ' + k.sixMana.value : '—', k.sixMana?.n ? `median · ${k.sixMana.n} of ${k.sixMana.of} games` : 'never reached', 'estimated');
    tile('👑', 'Commander cast', k.commander?.n ? 'turn ' + k.commander.value : '—', k.commander ? `median · cast in ${k.commander.n} of ${k.commander.of}` : 'no commander', 'observed');
    tile('🔄', 'Mulligans', k.mulligans?.value ?? '—', k.mulligans?.of ? `average per game · ${k.mulligans.games} of ${k.mulligans.of} games took one` : 'no games', 'observed');
    tile('⏳', 'Game length', k.length ? k.length.value + ' turns' : '—', k.length ? `median · ${k.length.min}–${k.length.max}` : 'no games', 'observed');
    const h = k.hypotheses ?? {};
    tile('🔬', 'Hypotheses', String((h.proposed ?? 0) + (h.tracking ?? 0) + (h.paused ?? 0)), `${h.supported ?? 0} ✓ supported · ${h.refuted ?? 0} ✗ refuted · ${h.proposed ?? 0} new`, null);
    const grid = this.node('div', '', 'dash-grid');
    grid.append(this.landChart(dash.lands), this.hypothesisBoard(deck.playtests?.list ?? []));
    const every = this.everyGameCard(deck.playtests?.every);
    every.classList.add('dash-wide');
    grid.append(every, this.dashExperiments(deck.experiments, k.experiments ?? {}), this.dashGames(dash.games ?? []));
    const breakdown = this.get('analytics')?.closest('.workshop-insights');
    const slot = this.node('section', '', 'dash-card dash-wide dash-breakdown');
    if (breakdown) { breakdown.open = true; slot.append(breakdown); }
    grid.append(slot);
    box.replaceChildren(hero, tiles, grid);
  }

  /** Expected versus actual land access: two lines on one chart, each saying what it measures. */
  landChart(lands) {
    const card = this.node('section', '', 'dash-card dash-lands');
    card.append(this.node('h4', '🌋 Land access · expected vs actual', 'dash-card-title'));
    const rows = lands?.rows?.filter(r => r.games) ?? [];
    if (!rows.length) { card.append(this.node('p', 'Play a game to see land access beside the odds.', 'table-status')); return card; }
    const pct = p => (p == null ? '—' : Math.round(p * 100) + '%');
    const NS = 'http://www.w3.org/2000/svg';
    const W = 320; const H = 160; const L = 34; const B = 24; const T = 10; const R = 10;
    const x = t => L + ((t - 1) / (lands.rows.length - 1)) * (W - L - R);
    const y = p => T + (1 - p) * (H - T - B);
    const svg = this.document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'dash-chart');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Land access by his turn: expected odds and actual share of games');
    const el = (tag, attrs, text) => { const n = this.document.createElementNS(NS, tag); for (const [a, v] of Object.entries(attrs)) n.setAttribute(a, v); if (text != null) n.textContent = text; svg.append(n); return n; };
    for (const p of [0, 0.5, 1]) { el('line', { x1: L, x2: W - R, y1: y(p), y2: y(p), class: 'dash-gridline' }); el('text', { x: L - 6, y: y(p) + 3, class: 'dash-axis', 'text-anchor': 'end' }, Math.round(p * 100) + '%'); }
    for (const r of lands.rows) el('text', { x: x(r.turn), y: H - 8, class: 'dash-axis', 'text-anchor': 'middle' }, 'T' + r.turn);
    const path = (key, cls) => {
      const pts = rows.filter(r => r[key] != null);
      if (pts.length > 1) el('polyline', { points: pts.map(r => `${x(r.turn)},${y(r[key])}`).join(' '), class: cls });
      for (const r of pts) {
        const dot = el('circle', { cx: x(r.turn), cy: y(r[key]), r: key === 'actual' ? 4 : 3, class: cls + '-dot' });
        const tip = this.document.createElementNS(NS, 'title');
        tip.textContent = key === 'actual' ? `His turn ${r.turn}: ${r.hit} of ${r.games} games (${pct(r.actual)})` : `His turn ${r.turn}: ${pct(r.expected)} expected`;
        dot.append(tip);
      }
    };
    path('expected', 'dash-line-expected');
    path('actual', 'dash-line-actual');
    card.append(svg);
    const legend = this.node('div', '', 'dash-legend');
    const key = (cls, label, means, q) => { const row = this.node('p', '', 'dash-legend-row'); row.append(this.node('i', '', cls), this.node('b', label + ' '), this.node('span', means, 'dash-means')); if (q) row.append(this.qualityBadge(q)); legend.append(row); };
    key('dash-swatch-expected', 'Expected', lands.expectedMeans, 'estimated');
    key('dash-swatch-actual', 'Actual', lands.actualMeans, 'last_seen');
    legend.append(this.node('p', 'ℹ️ ' + lands.differs, 'dash-note'));
    const seats = Object.entries(lands.seats).filter(([, n]) => n).map(([s, n]) => `${n} ${s === 'first' ? 'going first' : s === 'second' ? 'with a turn-1 draw' : 'seat unknown'}`).join(' · ');
    legend.append(this.node('p', 'Seats: ' + seats, 'dash-note'));
    const table = this.node('table', '', 'dash-table');
    const head = this.node('tr');
    for (const h of ['Turn', 'Expected', 'Actual', 'On curve']) head.append(this.node('th', h));
    table.append(head);
    for (const r of lands.rows) {
      const tr = this.node('tr');
      tr.append(this.node('td', 'T' + r.turn), this.node('td', pct(r.expected)), this.node('td', r.games ? `${r.hit}/${r.games}` : '—'), this.node('td', r.games ? `${r.onCurve}/${r.games}` : '—'));
      table.append(tr);
    }
    card.append(legend, table);
    return card;
  }

  /** Hypotheses by state; a card opens its playtest on the Considering board. */
  hypothesisBoard(tests) {
    const card = this.node('section', '', 'dash-card dash-board');
    card.append(this.node('h4', '🔬 Hypotheses', 'dash-card-title'));
    const cols = [['💡 Proposed', t => t.status === 'proposed'], ['🔬 Tracking', t => ['tracking', 'paused'].includes(t.status) && (!t.verdict || t.verdict.verdict === 'testing')],
      ['✓ Supported', t => t.status !== 'dismissed' && t.verdict?.verdict === 'supported'], ['✗ Refuted', t => t.status !== 'dismissed' && t.verdict?.verdict === 'refuted']];
    const board = this.node('div', '', 'dash-columns');
    for (const [label, test] of cols) {
      const col = this.node('div', '', 'dash-column');
      const items = tests.filter(test);
      col.append(this.node('h5', `${label} · ${items.length}`));
      for (const t of items) {
        const mini = this.button('', () => this.openPlaytest(t.id), 'dash-mini');
        mini.append(this.node('b', t.id + ' '), this.node('span', t.question), this.node('small', ` · ${t.games} game${t.games === 1 ? '' : 's'}${t.beliefs?.length ? ` · 🧠 ${t.beliefs.length}` : ''}`));
        col.append(mini);
      }
      if (!items.length) col.append(this.node('small', '—', 'table-status'));
      board.append(col);
    }
    card.append(board);
    if (!tests.length) card.append(this.node('p', 'No hypotheses yet. The starter interview’s pilot’s guide files them, or ask Steve in Brew what to test.', 'table-status'));
    return card;
  }

  openPlaytest(id) {
    this.setSubview('deck');
    this.considering.tab = 'playtests';
    this.get('considering').open = true;
    this.renderConsidering();
    const target = this.document.getElementById('workshop-playtest-' + id);
    if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); target.classList.add('is-flash'); setTimeout(() => target.classList.remove('is-flash'), 1600); }
  }

  dashExperiments(found, counts) {
    const card = this.node('section', '', 'dash-card');
    card.append(this.node('h4', '🧪 Swap experiments', 'dash-card-title'));
    const list = found?.list ?? [];
    if (!list.length) { card.append(this.node('p', 'No accepted swaps yet. Each one you accept becomes an experiment.', 'table-status')); return card; }
    const NAMES = { unsaved: '💾 not saved', waiting: '⏳ waiting', unexposed: '🌫️ not tested', testing: '🧪 testing' };
    card.append(this.node('p', Object.entries(counts).map(([s, n]) => `${NAMES[s] ?? s} ${n}`).join(' · '), 'dash-note'));
    for (const x of list.slice(-5).reverse()) {
      const row = this.node('p', '', 'dash-exp');
      row.append(this.node('b', x.id + ' '), this.node('span', x.improvement || ''), this.node('small', x.record.games ? ` · ${x.record.wins}–${x.record.losses}` : ''));
      card.append(row);
    }
    return card;
  }

  dashGames(games) {
    const card = this.node('section', '', 'dash-card');
    card.append(this.node('h4', '🎮 Games', 'dash-card-title'));
    if (!games.length) { card.append(this.node('p', 'No games with records yet.', 'table-status')); return card; }
    const table = this.node('table', '', 'dash-table');
    const head = this.node('tr');
    for (const h of ['', 'When', 'Opponent', 'Turns', 'Mull.', 'Seat']) head.append(this.node('th', h));
    table.append(head);
    for (const g of games) {
      const tr = this.node('tr', '', g.winner === 'steve' ? 'is-win' : g.winner ? 'is-loss' : '');
      tr.append(this.node('td', g.winner === 'steve' ? '🏆' : g.winner ? '💥' : '·'), this.node('td', g.id.slice(5, 16).replace('_', ' ')),
        this.node('td', g.opponent ?? '—'), this.node('td', String(g.turns)), this.node('td', String(g.mulligans)), this.node('td', g.seat === 'first' ? '1st' : g.seat === 'second' ? 'draw' : '?'));
      table.append(tr);
    }
    card.append(table);
    return card;
  }

  /** A source chip opens what it points at: a research id in Steve's research tab, or a swap on the board. */
  openSource(from) {
    if (/^c\d+$/u.test(from)) {
      const entry = this.deck?.considering?.find(item => item.id === from);
      if (!entry) return;
      this.considering.tab = entry.status === 'pending' ? 'pending' : entry.status === 'accepted' ? 'experiments' : 'decided';
      this.get('considering').open = true;
      this.renderConsidering();
      const target = this.document.getElementById((this.considering.tab === 'experiments' ? 'workshop-experiment-' : 'workshop-swap-') + from);
      if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); target.classList.add('is-flash'); setTimeout(() => target.classList.remove('is-flash'), 1600); }
      return;
    }
    if (!/^r\d+$/u.test(from) || !this.pool) return;
    this.get('pool').open = true;
    this.setPoolTab('research');
    const find = async () => {
      for (let tries = 0; tries < 20; tries++) {
        const target = this.get('pool-research').querySelector(`[data-research="${from}"]`);
        if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); target.classList.add('is-flash'); setTimeout(() => target.classList.remove('is-flash'), 1600); return; }
        if (this.pool.research && this.pool.research.entries.length > this.pool.researchShown) { this.pool.researchShown = this.pool.research.entries.length; this.renderResearch(); }
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    };
    void find();
  }

  // ── Card pool browser (Workshop Stage 3, 2026-12-19) ──────────────────────────────────────────────────────────
  // Its search and filters live here, not in the page, so Brew, the decklist and other decks never reset them.
  setupPool() {
    if (!this.get('pool')) return;
    this.pool = { q: '', pick: '', multi: false, type: '', mvMin: '', mvMax: '', rarity: '', commanders: false, all: false, tab: 'pool',
      cards: [], total: 0, seq: 0, deckId: null, generation: null, research: null, researchShown: 12 };
    const pips = this.get('pool-colors');
    for (const [value, label, title] of [['W', 'W', 'White'], ['U', 'U', 'Blue'], ['B', 'B', 'Black'], ['R', 'R', 'Red'], ['G', 'G', 'Green'], ['C', '◇', 'Colorless']]) {
      const pip = this.button(label, () => {
        const picked = new Set(this.pool.pick);
        if (picked.has(value)) picked.delete(value); else picked.add(value);
        this.pool.pick = [...'WUBRGC'].filter(color => picked.has(color)).join('');
        pip.classList.toggle('active', picked.has(value));
        pip.setAttribute('aria-pressed', String(picked.has(value)));
        void this.loadPool(true);
      }, `deck-pip-btn pip-${value}`);
      pip.title = title;
      pip.setAttribute('aria-pressed', 'false');
      pips.append(pip);
    }
    // ✦ keeps cards of two or more colors; with color chips on, multicolored cards that share one of them.
    const multi = this.button('✦', () => {
      this.pool.multi = !this.pool.multi;
      multi.classList.toggle('active', this.pool.multi);
      multi.setAttribute('aria-pressed', String(this.pool.multi));
      void this.loadPool(true);
    }, 'deck-pip-btn pip-multi');
    multi.title = 'Multicolored';
    multi.setAttribute('aria-pressed', 'false');
    pips.append(multi);
    const rarity = this.get('pool-rarity');
    for (const [value, label] of [['common', 'C'], ['uncommon', 'U'], ['rare', 'R'], ['mythic', 'M']]) {
      const chip = this.button(label, () => {
        const picked = new Set(this.pool.rarity.split(',').filter(Boolean));
        if (picked.has(value)) picked.delete(value); else picked.add(value);
        this.pool.rarity = [...picked].join(',');
        chip.classList.toggle('active', picked.has(value));
        chip.setAttribute('aria-pressed', String(picked.has(value)));
        void this.loadPool(true);
      }, `workshop-rarity-chip rarity-${value}`);
      chip.title = value[0].toUpperCase() + value.slice(1);
      chip.setAttribute('aria-pressed', 'false');
      rarity.append(chip);
    }
    for (const id of ['pool-mvmin', 'pool-mvmax']) {
      const select = this.get(id);
      select.append(this.option('', 'any'));
      for (let mv = 0; mv <= 8; mv++) select.append(this.option(String(mv), mv === 8 ? '8+' : String(mv)));
    }
    let typing = 0;
    this.get('pool-query').addEventListener('input', () => {
      clearTimeout(typing);
      typing = setTimeout(() => { this.pool.q = this.get('pool-query').value.trim(); void this.loadPool(true); }, 250);
    });
    this.get('pool-form').addEventListener('submit', event => event.preventDefault());
    const field = (id, key, read) => this.get(id).addEventListener('change', () => { this.pool[key] = read(this.get(id)); void this.loadPool(true); });
    field('pool-type', 'type', el => el.value);
    field('pool-mvmin', 'mvMin', el => el.value);
    field('pool-mvmax', 'mvMax', el => el.value === '8' ? '' : el.value);
    field('pool-commanders', 'commanders', el => el.checked);
    field('pool-all', 'all', el => el.checked);
    this.get('pool-more').addEventListener('click', () => void this.loadPool(false));
    for (const tab of this.document.querySelectorAll('[data-pool-tab]')) tab.addEventListener('click', () => this.setPoolTab(tab.dataset.poolTab));
    try { this.get('pool').open = localStorage.getItem('steve.workshop.pool') === 'open'; } catch { /* storage unavailable */ }
    this.get('pool').addEventListener('toggle', () => {
      try { localStorage.setItem('steve.workshop.pool', this.get('pool').open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
      this.syncPool(true);
    });
  }

  setPoolTab(tab) {
    this.pool.tab = tab === 'research' ? 'research' : 'pool';
    for (const btn of this.document.querySelectorAll('[data-pool-tab]')) {
      const active = btn.dataset.poolTab === this.pool.tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    this.get('pool-browse').hidden = this.pool.tab !== 'pool';
    this.get('pool-research').hidden = this.pool.tab !== 'research';
    this.syncPool(true);
  }

  /** After the deck changes: a new deck reloads the pool with the same filters; a new draft generation re-checks the cards shown. */
  syncPool(force = false) {
    const pool = this.pool;
    if (!pool) return;
    const deck = this.deck;
    const modern = deck?.draft?.format === 'modern';
    this.get('pool-commanders-label').hidden = modern;
    this.get('side-zone').hidden = !modern;
    if (!deck || !this.get('pool').open) return;
    const newDeck = pool.deckId !== deck.id;
    const changed = newDeck || pool.generation !== deck.generation;
    if (newDeck) { pool.cards = []; pool.research = null; pool.researchShown = 12; }
    pool.deckId = deck.id;
    pool.generation = deck.generation;
    if (pool.tab === 'pool' && (newDeck || force && !pool.cards.length)) void this.loadPool(true);
    else if (pool.tab === 'pool' && changed) void this.reloadPool();
    else if (pool.tab === 'pool') this.renderPool();
    if (pool.tab === 'research' && (changed || force || !pool.research)) void this.loadResearch();
  }

  poolParams(offset, limit) {
    const p = this.pool;
    return new URLSearchParams({ q: p.q, pick: p.pick, type: p.type, mvMin: p.mvMin, mvMax: p.mvMax, rarity: p.rarity, offset: String(offset), limit: String(limit),
      ...(p.multi && { multi: '1' }), ...(p.commanders && this.deck?.draft?.format !== 'modern' && { commanders: '1' }), ...(p.all && { all: '1' }) });
  }

  async loadPool(reset = true) {
    const p = this.pool;
    if (!this.deck || !this.get('pool').open) return;
    const seq = ++p.seq;
    const offset = reset ? 0 : p.cards.length;
    if (reset) this.say('Searching the pool…', 'pool-count');
    try {
      const { pool } = await this.request(`/${this.deck.id}/pool?${this.poolParams(offset, 40)}`);
      if (seq !== p.seq) return;
      p.cards = reset ? pool.cards : [...p.cards, ...pool.cards];
      p.total = pool.total;
      this.renderPool();
    } catch (error) {
      if (seq === p.seq) this.say(error.message, 'pool-count');
    }
  }

  /** The same pages again after an edit, so counts and states are current without losing your place. */
  async reloadPool() {
    const p = this.pool;
    const seq = ++p.seq;
    const wanted = Math.max(40, p.cards.length);
    const cards = [];
    try {
      let total = 0;
      while (cards.length < wanted) {
        const { pool } = await this.request(`/${this.deck.id}/pool?${this.poolParams(cards.length, Math.min(60, wanted - cards.length))}`);
        if (seq !== p.seq) return;
        cards.push(...pool.cards);
        total = pool.total;
        if (!pool.cards.length || cards.length >= total) break;
      }
      p.cards = cards;
      p.total = total;
      this.renderPool();
    } catch (error) {
      if (seq === p.seq) this.say(error.message, 'pool-count');
    }
  }

  renderPool() {
    const p = this.pool;
    const grid = this.get('pool-grid');
    grid.replaceChildren(...p.cards.map(card => this.poolTile(card)));
    const shown = p.cards.length;
    this.say(p.total ? `${p.total.toLocaleString()} card${p.total === 1 ? '' : 's'}${p.all ? ' (all cards, dimmed when this deck can’t hold them)' : ' this deck can hold'} · showing ${shown.toLocaleString()}`
      : 'No cards match. Try fewer filters, or Show all cards to see why.', 'pool-count');
    this.get('pool-more').hidden = shown >= p.total;
  }

  /** One card in the pool or in Steve's research: its face, copies in each zone, and the edits its state allows. */
  poolTile(card, { from = '' } = {}) {
    const modern = this.deck?.draft?.format === 'modern';
    const editable = Boolean(this.deck) && !this.version;
    const tile = this.node('li', '', `workshop-pool-card is-${card.state}`);
    const face = this.button('', () => this.showCard(card.name, card), 'workshop-pool-face');
    face.setAttribute('aria-label', `${card.name}${card.state === 'ineligible' ? ', not allowed: ' + card.reason : ''}`);
    if (card.art) {
      const img = this.node('img');
      img.src = card.art; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.draggable = false;
      face.append(img);
    } else face.append(this.node('span', '✦', 'workshop-pool-noart'));
    if (card.cost) face.append(this.manaPips(card.cost));
    const meta = this.node('span', '', 'workshop-pool-meta');
    meta.append(this.node('strong', card.name, 'workshop-pool-name'));
    if (card.type) meta.append(this.node('small', card.type, 'workshop-pool-type'));
    face.append(meta);
    const badges = this.node('span', '', 'workshop-pool-badges');
    if (card.state === 'commander') badges.append(this.node('span', '👑', 'workshop-pool-badge'));
    if (card.main) badges.append(this.node('span', '×' + card.main, 'workshop-pool-badge'));
    if (card.side) badges.append(this.node('span', 'SB ×' + card.side, 'workshop-pool-badge is-side'));
    if (badges.childElementCount) face.append(badges);
    face.addEventListener('mouseenter', event => this.previewCard(card, event));
    face.addEventListener('mousemove', event => this.previewCard(card, event));
    face.addEventListener('mouseleave', () => this.previewCard(null));
    tile.append(face);
    if (from) tile.append(this.node('small', from, 'workshop-pool-from'));
    if (card.state === 'ineligible') {
      tile.append(this.node('small', '✗ ' + (card.reason ?? 'not allowed in this deck'), 'workshop-pool-reason'));
      return tile;
    }
    if (card.state === 'full') tile.append(this.node('small', `At its limit (${card.limit})`, 'workshop-pool-note'));
    if (!editable || card.state === 'commander') return tile;
    if (card.state === 'addable') this.makeDraggable(face, { name: card.name, source: 'pool', commander: card.canCommand });
    const actions = this.node('div', '', 'workshop-pool-actions');
    const act = (text, title, edits, disabled = false) => {
      const btn = this.button(text, () => void this.edit({ edits }), 'workshop-pool-act');
      btn.title = title;
      btn.setAttribute('aria-label', `${title}: ${card.name}`);
      btn.disabled = disabled;
      actions.append(btn);
    };
    // Every button keeps its place (greyed out when it doesn't apply), so clicking ＋ four times adds four.
    const full = card.state === 'full';
    const sideCount = (this.deck.draft.sideboard ?? []).reduce((n, entry) => n + entry.count, 0);
    const sideFull = sideCount >= 15;
    act('＋', full ? `At its copy limit of ${card.limit}` : 'Add a copy to the main deck', [{ action: 'add', name: card.name }], full);
    act('−', 'Remove a copy from the main deck', [{ action: 'remove', name: card.name }], !card.main);
    if (modern) {
      act('⇢SB', sideFull ? 'The sideboard is full (15)' : 'Move a copy to the sideboard', [{ action: 'move', name: card.name, to: 'side' }], !card.main || sideFull);
      act('＋SB', full ? `At its copy limit of ${card.limit}` : sideFull ? 'The sideboard is full (15)' : 'Add a copy to the sideboard',
        [{ action: 'add', name: card.name, zone: 'side' }], full || sideFull);
      act('−SB', 'Remove a copy from the sideboard', [{ action: 'remove', name: card.name, zone: 'side' }], !card.side);
      act('⇠Main', 'Move a copy to the main deck', [{ action: 'move', name: card.name, to: 'main' }], !card.side);
    } else {
      const previous = this.deck.draft.commander;
      act('👑', card.canCommand ? 'Make it the commander' : 'It can’t be a commander', [
        ...(card.main ? [{ action: 'remove', name: card.name }] : []),
        ...(previous && !this.deck.draft.cards.some(entry => entry.name === previous) ? [{ action: 'add', name: previous }] : []),
        { action: 'commander', name: card.name }], !card.canCommand);
    }
    tile.append(actions);
    return tile;
  }

  async loadResearch() {
    const p = this.pool;
    const seq = ++p.seq;
    const box = this.get('pool-research');
    if (!p.research) box.replaceChildren(this.node('p', 'Opening Steve’s research…', 'table-status'));
    try {
      const { research } = await this.request(`/${this.deck.id}/research`);
      if (seq !== p.seq) return;
      p.research = research;
      this.renderResearch();
    } catch (error) {
      if (seq === p.seq) box.replaceChildren(this.node('p', error.message, 'table-status'));
    }
  }

  /** Each search Steve ran, as he ran it, with what each card would be for this deck now. */
  renderResearch() {
    const p = this.pool;
    const box = this.get('pool-research');
    const entries = p.research?.entries ?? [];
    if (!entries.length) {
      box.replaceChildren(this.node('p', 'Steve hasn’t searched for this deck yet. Ask him for cards in Brew and every search he runs lands here.', 'table-status'));
      return;
    }
    const list = this.node('div', '', 'workshop-research-list');
    for (const entry of entries.slice(0, p.researchShown)) {
      const article = this.node('article', '', 'workshop-research-entry');
      article.dataset.research = entry.id;
      const head = this.node('header', '', 'workshop-research-head');
      head.append(this.node('strong', entry.id, 'workshop-research-id'));
      head.append(this.node('span', entry.query?.query ? `“${entry.query.query}”` : 'anything', 'workshop-research-query'));
      const filters = [entry.query?.colors && `colors ${entry.query.colors}`, entry.query?.type, entry.query?.mv != null && `MV ≤ ${entry.query.mv}`,
        entry.query?.commander && 'commanders', entry.pool?.format, entry.pool?.identity && `identity ${entry.pool.identity}`].filter(Boolean);
      for (const item of filters) head.append(this.node('span', item, 'workshop-research-filter'));
      const fit = entry.cards.filter(card => card.now?.state !== 'ineligible').length;
      head.append(this.node('small', `${entry.cards.length} of ${entry.total ?? entry.cards.length} found · ${fit} still fit this deck`, 'workshop-research-fit'));
      const when = [String(entry.at ?? '').slice(0, 10), entry.catalog_revision && `catalog ${String(entry.catalog_revision).slice(0, 10)}`,
        entry.workshop && `Workshop v${entry.workshop}`].filter(Boolean).join(' · ');
      head.append(this.node('small', when, 'workshop-research-when'));
      article.append(head);
      const grid = this.node('ul', '', 'workshop-pool-grid is-compact');
      for (const card of entry.cards) grid.append(this.poolTile({ ...card.now, name: card.name }));
      article.append(grid);
      list.append(article);
    }
    const parts = [list];
    if (entries.length > p.researchShown) {
      parts.push(this.button(`Older searches (${entries.length - p.researchShown})`, () => { p.researchShown += 12; this.renderResearch(); }, 'btn sm quiet workshop-pool-more'));
    }
    box.replaceChildren(...parts);
  }

  setSubview(subview = 'deck') {
    this.subview = ['memory', 'dashboard'].includes(subview) && this.deck ? subview : 'deck';
    const deckBox = this.get('deck-subview');
    const memBox = this.get('memory-subview');
    const dashBox = this.get('dashboard-subview');
    if (deckBox) deckBox.hidden = this.subview !== 'deck';
    if (memBox) memBox.hidden = this.subview !== 'memory';
    if (dashBox) dashBox.hidden = this.subview !== 'dashboard';
    // The deck breakdown moves into the dashboard while it is open, and back (one element, its charts kept).
    const breakdown = this.get('analytics')?.closest('.workshop-insights');
    if (breakdown) {
      this.breakdownHome ??= { parent: breakdown.parentNode, next: breakdown.nextSibling };
      if (this.subview === 'dashboard') this.renderDashboard();
      else if (breakdown.parentNode !== this.breakdownHome.parent) this.breakdownHome.parent.insertBefore(breakdown, this.breakdownHome.next);
    }
    for (const btn of this.document.querySelectorAll('[data-workshop-subview]')) {
      const active = btn.dataset.workshopSubview === this.subview;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    this.onMemoryScope?.(this.subview === 'memory' && this.deck
      ? { deckId: 'workshop:' + this.deck.id, branch: 'main', revision: null, deckName: this.deck.draft.name, workshopId: this.deck.id }
      : null);
  }

  get(id) { return this.document.getElementById('workshop-' + id); }

  node(tag, text = '', className = '') {
    const node = this.document.createElement(tag);
    node.textContent = text;
    node.className = className;
    return node;
  }

  option(value, text) {
    const item = this.node('option', text);
    item.value = value;
    return item;
  }

  button(text, fn, className = 'btn sm quiet') {
    const button = this.node('button', text, className);
    button.type = 'button';
    button.addEventListener('click', fn);
    return button;
  }

  async request(route, body, base = '/api/workshop') {
    const response = await fetch(base + route, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error ?? 'Workshop request failed.');
    return data;
  }

  say(message, section = 'status') { this.get(section).textContent = message; }

  async run(fn, progress = '', section = 'status') {
    if (this.busy) return;
    this.busy = true;
    this.say(progress, section);
    this.setAvailable();
    try {
      await fn();
      if (this.get(section).textContent === progress) this.say('', section);
    } catch (error) {
      this.say(error.message, section);
    } finally {
      this.busy = false;
      this.setAvailable();
    }
  }

  async loadImports() {
    const { sources } = await this.request('/import?format=' + encodeURIComponent(this.format));
    const emptyLabel = this.format === 'modern'
      ? (sources.length ? 'Choose a Modern deck' : 'No Modern lists found')
      : (sources.length ? 'Choose a Commander deck' : 'No Commander lists found');
    this.get('import-deck').replaceChildren(this.option('', emptyLabel),
      ...sources.map(source => this.option(source.path, source.name + ' (' + source.category + ')')));
    await this.loadImportCommanders();
  }

  async loadImportCommanders() {
    const reference = this.get('import-deck').value;
    const picker = this.get('import-leader');
    picker.replaceChildren();
    this.get('import-leader-label').hidden = true;
    if (!reference || this.format === 'modern') {
      this.setAvailable();
      return;
    }
    const { commanders, marked } = await this.request('/import?' + new URLSearchParams({ deck: reference }));
    picker.replaceChildren(...commanders.map(name => this.option(name, name)));
    if (!marked) {
      picker.prepend(this.option('', 'Choose a commander'));
      picker.value = '';
    }
    this.get('import-leader-label').hidden = false;
    this.setAvailable();
  }

  async loadStockFormat() {
    this.stockDecks.modern = [];
  }

  async openStockDeck(ref) {
    await this.run(async () => {
      const res = await fetch('/api/commander/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref, format: this.format }),
      });
      const data = await res.json();
      if (!data?.ok) throw new Error(data?.error || 'Could not open stock deck.');
      await this.open(data.id);
      await this.refreshList();
    }, 'Opening deck in Workshop…');
  }

  renderDeckTiles() {
    const q = (this.get('deck-search')?.value || '').trim().toLowerCase();
    const picked = this.deckColorFilter;
    const matchColor = deck => {
      const c = deck.colors || 'C';
      // ◇ finds every deck whose spells cost colorless {C}, splashes included (Eldrazi Aggro reads ◇RG).
      return [...picked].every(col => col === 'multi' ? c.replace('C', '').length > 1 : c.includes(col));
    };
    const combined = (this.format === 'modern'
      ? [...this.decks, ...this.stockDecks.modern]
      : this.decks).filter(deck => (deck.format || 'commander') === this.format);
    const archSelect = this.get('deck-arch');
    if (archSelect) {
      const kinds = [...new Set(combined.map(deck => deck.archetype).filter(Boolean))].sort();
      const keep = kinds.includes(archSelect.value) ? archSelect.value : '';
      if (archSelect.options.length !== kinds.length + 1 || kinds.some((k, i) => archSelect.options[i + 1]?.value !== k)) {
        archSelect.replaceChildren(new Option('Any archetype', ''), ...kinds.map(kind => new Option(kind[0].toUpperCase() + kind.slice(1), kind)));
      }
      archSelect.value = keep;
      archSelect.hidden = !kinds.length;
    }
    const arch = archSelect?.value || '';
    const filtered = combined.filter(deck =>
      matchColor(deck) && (!arch || deck.archetype === arch) &&
      (!q || `${deck.name} ${deck.commander || ''} ${deck.subtitle || ''} ${deck.colors || ''} ${deck.archetype || ''} ${(deck.themes || []).join(' ')}`.toLowerCase().includes(q)));
    const count = this.get('deck-count');
    if (count) count.textContent = filtered.length === combined.length ? `${combined.length} decks` : `${filtered.length} of ${combined.length} decks`;
    const tiles = this.get('deck-tiles');
    if (!filtered.length) {
      tiles.replaceChildren(this.node('p', 'No Workshop decks match those filters.', 'subtext'));
      return;
    }
    tiles.replaceChildren(...filtered.map(deck => {
      const tile = this.button('', () => void (deck.id ? this.open(deck.id) : this.openStockDeck(deck.ref)), 'workshop-deck-tile deck-box-hero');
      this.setArt(tile, deck.art);
      const info = this.node('span', '', 'workshop-tile-info');
      const pips = this.node('span', '', 'deck-box-pips');
      for (const color of deck.colors ?? '') pips.append(manaSymbol(this.document, color));
      const sub = deck.format === 'modern'
        ? `${deck.seeded ? `Meta 2026${deck.strategy ? ` · ${deck.strategy}` : ''} · `
          : deck.xmage ? `XMage${deck.archetype ? ` · ${deck.archetype[0].toUpperCase()}${deck.archetype.slice(1)}` : ''} · `
          : (deck.source === 'stock' ? 'Historical · ' : '')}${deck.subtitle || 'Modern · 60-card'}`
        : (deck.commander || 'Choose a commander');
      info.append(this.node('strong', deck.name), this.node('span', sub), pips);
      tile.append(info);
      return tile;
    }));
  }

  async refreshList() {
    const { decks, references } = await this.request('');
    this.decks = decks;
    this.get('setup').hidden = Boolean(references?.cards && references?.rules);
    this.get('editor-setup').hidden = this.get('setup').hidden;
    if (this.format === 'modern') void this.loadStockFormat('modern');
    this.renderDeckTiles();
    this.renderVersion();
  }

  async refresh() {
    return this.run(async () => {
      await this.refreshList();
      if (this.get('import').open) await this.loadImports();
      const id = this.decks.some(deck => deck.id === this.selection) ? this.selection : '';
      this.select(id ? (await this.request('/' + id)).deck : null);
    });
  }

  async open(id, version) {
    return this.run(async () => {
      this.select(id ? (await this.request('/' + id)).deck : null);
      if (this.deck?.draft?.format) this.format = this.deck.draft.format === 'modern' ? 'modern' : 'commander';
      if (!id || !version) return;
      this.savedAnalysis = (await this.request('/' + id + '/analysis?version=' + version)).analysis;
      this.version = version;
      this.render();
    });
  }

  select(deck) {
    if (deck?.id !== this.deck?.id) {
      this.say('', 'chat-status');
      this.get('chat-input').value = '';
      this.version = null;
      this.savedAnalysis = null;
    }
    this.deck = deck;
    this.selection = deck?.id ?? '';
    try { localStorage.setItem('steve.workshop.deck', this.selection); } catch { /* storage unavailable */ }
    if (!deck && this.subview !== 'deck') this.setSubview('deck');
    else if (deck && this.subview === 'memory') this.setSubview('memory');
    this.render();
    this.syncPool();
  }

  async apply(action, body = {}) {
    const data = await this.request('/' + this.deck.id + '/' + action, { generation: this.deck.generation, ...body });
    this.select(data.deck);
  }

  async edit(body) {
    if (!this.deck || this.version) return;
    return this.run(async () => {
      await this.apply('edit', body);
      if (body.name) await this.refreshList();
    });
  }

  async send() {
    const input = this.get('chat-input');
    const message = input.value.trim();
    if (!message || !this.deck) return;
    await this.run(async () => {
      await this.apply('chat', { message, version: this.version, branch: this.getBranch?.() || 'main' });
      input.value = '';
    }, 'Steve is brewing…', 'chat-status');
    input.focus();
  }

  /**
   * The starter interview: each scripted question goes to Steve as an ordinary Brew message, one at a time.
   * Pressing the button again stops after the current answer; a stopped or failed interview resumes where it left off.
   */
  async interview() {
    if (this.interviewing) {
      this.stopInterview = true;
      this.say('Stopping after Steve finishes this answer…', 'chat-status');
      this.setAvailable();
      return;
    }
    if (!this.deck || this.version || this.busy) return;
    const deckId = this.deck.id;
    if (this.interviewPlan?.deckId !== deckId) {
      try {
        const { steps } = await this.request('/' + deckId + '/interview', {});
        this.interviewPlan = { deckId, steps, next: 0 };
      } catch (error) { this.say(error.message, 'chat-status'); return; }
    }
    const plan = this.interviewPlan;
    this.busy = true;
    this.interviewing = true;
    this.stopInterview = false;
    this.setAvailable();
    try {
      while (plan.next < plan.steps.length && !this.stopInterview && this.deck?.id === deckId) {
        const step = plan.steps[plan.next];
        this.showInterviewProgress(plan);
        this.say('Question ' + (plan.next + 1) + ' of ' + plan.steps.length + ' · ' + step.title + ' · Steve is thinking…', 'chat-status');
        await this.apply('chat', { message: step.message, branch: this.getBranch?.() || 'main', interview: true });
        plan.next += 1;
      }
      if (plan.next >= plan.steps.length) {
        this.interviewPlan = null;
        this.say('Interview done ✨ Read his pilot\'s guide, then Extract to Deck Memory to review what he should keep.', 'chat-status');
      } else {
        this.say('Interview paused at question ' + (plan.next + 1) + ' of ' + plan.steps.length + '. Press Resume to carry on.', 'chat-status');
      }
    } catch (error) {
      this.say('Question ' + (plan.next + 1) + ' failed: ' + error.message + ' Press Resume to try it again.', 'chat-status');
    } finally {
      this.busy = false;
      this.interviewing = false;
      this.stopInterview = false;
      this.showInterviewProgress(this.interviewPlan);
      this.setAvailable();
    }
  }

  showInterviewProgress(plan) {
    const bar = this.get('interview-progress');
    if (!bar) return;
    const live = Boolean(plan && this.deck?.id === plan.deckId);
    bar.hidden = !live;
    if (live) bar.firstElementChild.style.width = Math.round(100 * plan.next / plan.steps.length) + '%';
    bar.classList.toggle('is-running', Boolean(this.interviewing));
  }

  async clearBrew() {
    if (!this.deck || this.busy) return;
    const turns = this.deck.turns.length;
    const branch = this.getBranch?.() || 'main';
    const unextracted = Math.max(0, turns - Number(this.deck.brewArchived?.[branch] ?? 0));
    const warning = 'Clear all ' + turns + ' Brew turns on ' + this.deck.draft.name + '?'
      + (unextracted ? '\n\n' + unextracted + ' of them are not extracted to Deck Memory yet and will be lost.' : '\n\nEverything is already extracted, so Deck Memory keeps it.');
    if (!this.document.defaultView?.confirm(warning)) return;
    await this.run(async () => {
      await this.apply('clear');
      this.interviewPlan = null;
      this.showInterviewProgress(null);
      this.say('Fresh start. Try the 🎓 Starter interview.', 'chat-status');
    }, 'Clearing the conversation…', 'chat-status');
  }

  async trainFromBrew() {
    if (!this.deck) return;
    const branch = this.getBranch?.() || 'main';
    await this.run(async () => {
      const data = await this.request('/' + this.deck.id + '/train', { branch });
      this.select((await this.request('/' + this.deck.id)).deck);
      this.onTrained?.(data);
      this.say(data.upToDate
        ? 'All Brew turns on ' + branch + ' are already extracted.'
        : 'Extracted Brew conversation — review proposals in Deck Memory.', 'chat-status');
    }, 'Extracting Brew insights…', 'chat-status');
  }

  card(card) {
    const item = this.node('article', '', 'workshop-result');
    if (!this.version) this.makeDraggable(item, { name: card.name, source: 'brew', commander: card.commander });
    if (card.art) {
      const img = this.node('img');
      img.draggable = false;
      img.src = card.art;
      img.alt = '';
      img.loading = 'lazy';
      item.append(img);
    }
    const body = this.node('div');
    const details = this.node('details');
    details.append(this.node('summary', card.name), this.node('p', (card.cost + ' ' + card.type).trim()), this.node('p', card.text));
    const controls = this.node('div', '', 'workshop-inline');
    const count = this.node('input');
    count.type = 'number'; count.min = 1; count.max = 99; count.value = 1;
    count.setAttribute('aria-label', 'Copies of ' + card.name);
    controls.append(count, this.button('Add', () => void this.edit({ edits: [{ action: 'add', name: card.name, count: count.valueAsNumber }] })));
    if (card.commander) controls.append(this.button('Lead', () => void this.edit({ edits: [{ action: 'commander', name: card.name }] })));
    body.append(details);
    if (!this.version) body.append(controls);
    item.append(body);
    return item;
  }

  setAvailable() {
    const usable = Boolean(this.deck) && !this.busy;
    const editable = usable && !this.version;
    for (const id of ['back', 'versions', 'new-name', 'reload', 'setup', 'editor-setup', 'import-deck', 'import-leader']) this.get(id).disabled = this.busy;
    this.get('import-submit').disabled = this.busy || !this.get('import-deck').value || (this.format !== 'modern' && !this.get('import-leader').value);
    for (const id of ['chat-input', 'chat-send', 'name']) this.get(id).disabled = !usable;
    this.get('undo').disabled = !editable || !this.deck?.canUndo;
    this.get('save').disabled = !editable || Boolean(this.deck?.checks.issues.length);
    this.get('restore').hidden = !this.version;
    for (const id of ['checks', 'undo', 'save', 'drop-tools']) this.get(id).hidden = Boolean(this.version);
    this.get('restore').disabled = !usable || !this.version;
    const dealVersion = this.version ?? this.deck?.versions.at(-1)?.version;
    this.get('deal').disabled = !usable || !dealVersion;
    this.get('deal').textContent = dealVersion ? 'Deal v' + dealVersion : 'Deal saved version';
    const interviewBtn = this.get('chat-interview');
    if (interviewBtn) {
      const plan = this.interviewPlan?.deckId === this.deck?.id ? this.interviewPlan : null;
      interviewBtn.disabled = this.interviewing ? Boolean(this.stopInterview) : !usable || Boolean(this.version);
      interviewBtn.textContent = this.interviewing
        ? (this.stopInterview ? '⏳ Stopping…' : '⏹ Stop interview')
        : plan ? '🎓 Resume interview (' + (plan.next + 1) + '/' + plan.steps.length + ')' : '🎓 Starter interview';
      interviewBtn.classList.toggle('is-running', Boolean(this.interviewing));
      this.get('chat-clear').disabled = !usable || !this.deck?.turns?.length;
    }
    const trainBtn = this.get('chat-train');
    if (trainBtn) {
      const branch = this.getBranch?.() || 'main';
      const totalTurns = this.deck?.turns?.length ?? 0;
      const archived = Number(this.deck?.brewArchived?.[branch] ?? 0);
      const pending = Math.max(0, totalTurns - archived);
      trainBtn.disabled = !usable || pending === 0;
      // No count on the button: "(9 new)" read like nine new memories, but it counted Brew turns (Brad, 2026-12-14).
      trainBtn.textContent = pending > 0 || !this.deck || totalTurns === 0 ? '🧠 Extract to Deck Memory' : '🧠 Deck Memory synced';
      trainBtn.title = pending > 0 ? pending + ' Brew turn' + (pending === 1 ? '' : 's') + ' not extracted yet' : '';
    }
  }

  renderVersion() {
    const latest = this.deck?.versions.at(-1);
    const selected = this.deck?.versions.find(item => item.version === this.version);
    const versions = this.get('versions');
    versions.replaceChildren(this.option('', 'Draft'), ...(this.deck?.versions ?? []).slice().reverse().map(item =>
      this.option(item.version, 'Saved v' + item.version + ' · ' + item.draft.name)));
    versions.value = this.version ?? '';
    const opponent = this.get('opponent');
    const prior = opponent.value;
    opponent.replaceChildren(this.option('', 'Mirror this version'), ...this.decks.filter(deck => deck.version && deck.id !== this.deck?.id)
      .map(deck => this.option('workshop:' + deck.id + ':' + deck.version, deck.name + ' · v' + deck.version)));
    if ([...opponent.options].some(item => item.value === prior)) opponent.value = prior;
    this.get('playbook').textContent = (selected ?? latest)?.playbook || 'Brewing notes appear here after the first save.';
    this.setAvailable();
  }

  setArt(node, url) {
    const art = typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'));
    node.style.setProperty('--workshop-art', art ? 'url(' + JSON.stringify(url) + ')' : 'none');
  }

  makeDraggable(element, card) {
    element.draggable = true;
    element.addEventListener('dragstart', event => {
      if (!this.deck || this.version || this.busy || !event.dataTransfer) {
        event.preventDefault();
        return;
      }
      this.drag = card;
      event.dataTransfer.effectAllowed = 'copyMove';
      event.dataTransfer.setData('text/plain', card.name);
      this.get('deck-board').dataset.dragging = card.source;
    });
    element.addEventListener('dragend', () => this.clearDrag());
  }

  clearDrag() {
    this.drag = null;
    delete this.get('deck-board').dataset.dragging;
    for (const id of ['deck-board', 'cut-zone', 'command-zone', 'side-zone']) this.get(id)?.classList.remove('workshop-drop-active');
  }

  dropTarget(id, accepts, edits) {
    const target = this.get(id);
    const valid = () => this.drag && this.deck && !this.version && !this.busy && accepts(this.drag);
    target.addEventListener('dragover', event => {
      if (id !== 'deck-board') {
        event.stopPropagation();
        this.get('deck-board').classList.remove('workshop-drop-active');
      }
      if (!valid()) return;
      event.preventDefault();
      target.classList.add('workshop-drop-active');
      if (event.dataTransfer) event.dataTransfer.dropEffect = id === 'deck-board' ? 'copy' : 'move';
    });
    target.addEventListener('dragleave', event => {
      if (!target.contains(event.relatedTarget)) target.classList.remove('workshop-drop-active');
    });
    target.addEventListener('drop', event => {
      if (id !== 'deck-board') event.stopPropagation();
      if (!valid()) return;
      event.preventDefault();
      const changes = edits(this.drag);
      this.clearDrag();
      void this.edit({ edits: changes });
    });
  }

  /** A card Steve named, as a glowing chip: hover for its art and text, click for the full card. */
  cardChip(name, text, card) {
    const chip = this.node('button', text, 'card-chip');
    chip.type = 'button';
    chip.title = name;
    const pip = String(card.cost ?? '').match(/[WUBRG]/u)?.[0];
    chip.dataset.color = pip ?? (/\bLand\b/u.test(card.type ?? '') ? 'land' : 'colorless');
    chip.addEventListener('click', () => this.showCard(name, card));
    if (card.art || card.text || card.type) {
      chip.addEventListener('mouseenter', event => this.previewCard({ name, ...card }, event));
      chip.addEventListener('mousemove', event => this.previewCard({ name, ...card }, event));
      chip.addEventListener('mouseleave', () => this.previewCard(null));
    }
    return chip;
  }

  /** The floating card beside the pointer (art, cost and type, rules text), so a hover reads it all; null hides it. */
  previewCard(card, event) {
    let preview = this.hoverPreview;
    if (!preview) {
      preview = this.hoverPreview = this.node('div', '', 'card-hover-preview');
      preview.hidden = true;
      const art = this.node('img', '', 'card-hover-art');
      art.alt = '';
      preview.append(art, this.node('strong', '', 'card-hover-name'), this.node('p', '', 'card-hover-type'), this.node('p', '', 'card-hover-text'));
      this.document.body.append(preview);
    }
    if (!card) { preview.hidden = true; return; }
    if (preview.dataset.card !== card.name) {
      preview.dataset.card = card.name;
      const [art, name, type, text] = preview.children;
      art.hidden = !card.art;
      if (card.art) art.src = card.art; else art.removeAttribute('src');
      name.textContent = card.name;
      type.textContent = [card.cost, card.type].filter(Boolean).join(' · ');
      text.textContent = card.text || '';
      text.hidden = !card.text;
    }
    preview.hidden = false;
    const view = this.document.defaultView;
    const width = preview.offsetWidth || 250, height = preview.offsetHeight || 420;
    const left = event.clientX + 18 + width > view.innerWidth ? event.clientX - width - 18 : event.clientX + 18;
    preview.style.left = Math.max(8, left) + 'px';
    preview.style.top = Math.max(8, Math.min(event.clientY - height / 2, view.innerHeight - height - 8)) + 'px';
  }

  showCard(name, card) {
    this.previewCard(null);
    this.get('card-title').textContent = name;
    this.get('card-type').textContent = [card.cost, card.type].filter(Boolean).join(' · ');
    this.get('card-rules').textContent = card.text || '';
    const art = this.get('card-art');
    art.hidden = !card.art;
    if (card.art) art.src = card.art;
    else art.removeAttribute('src');
    this.get('card-detail').showModal();
  }

  manaPips(cost) {
    const wrap = this.node('span', '', 'mtg-pips');
    const firstFace = String(cost || '').split(' // ')[0];
    for (const [, raw] of firstFace.matchAll(/\{([^}]+)\}/gu)) {
      const sym = raw.trim().toUpperCase();
      const tone = /^[WUBRGC]$/.test(sym) ? sym : sym.includes('/') ? sym.split('/').find(c => /^[WUBRG]$/.test(c)) || 'num' : 'num';
      const pip = this.node('span', sym.replace('/', ''), `mtg-pip mtg-pip--${tone}`);
      wrap.append(pip);
    }
    return wrap;
  }

  primaryTypeGroup(card = {}) {
    if (card.isLand) return 'Lands';
    const t = String(card.type || '');
    for (const [needle, label] of [
      ['Creature', 'Creatures'], ['Planeswalker', 'Planeswalkers'], ['Instant', 'Instants'],
      ['Sorcery', 'Sorceries'], ['Artifact', 'Artifacts'], ['Enchantment', 'Enchantments'], ['Land', 'Lands'],
    ]) {
      if (new RegExp(`\\b${needle}\\b`, 'iu').test(t)) return label;
    }
    return 'Other';
  }

  renderStatsBar(list, analysis, deck) {
    const bar = this.get('stats-bar');
    if (!bar) return;
    bar.replaceChildren();
    if (!list) return;
    const isModern = list.format === 'modern';
    const totalCards = (list.commander ? 1 : 0) + (list.cards || []).reduce((sum, c) => sum + (c.count || 1), 0);
    const sbCount = (list.sideboard || []).reduce((sum, c) => sum + (c.count || 1), 0);
    const issues = deck?.checks?.issues || [];
    const summary = this.node('div', '', 'workshop-stats-summary');
    summary.append(
      this.node('span', isModern ? `${totalCards}/60+ main` : `${totalCards}/100 cards`,
        `workshop-stat-pill${isModern ? (totalCards >= 60 ? ' is-ok' : '') : (totalCards === 100 ? ' is-ok' : '')}`),
      ...(isModern || sbCount ? [this.node('span', `${sbCount}/15 sideboard`, `workshop-stat-pill${sbCount > 15 ? ' is-warn' : ''}`)] : []),
      // A draft may be mid-brew (59 cards is fine); "ready" is when it can be saved and played.
      this.node('span', issues.length ? `✎ Draft · ${issues.length} check${issues.length === 1 ? '' : 's'} before it’s ready` : '✓ Ready to play',
        `workshop-stat-pill${issues.length ? ' is-draft' : ' is-ok'}`),
    );
    const typeCounts = new Map();
    for (const entry of list.cards || []) {
      const card = Object.hasOwn(analysis?.cards || {}, entry.name) ? analysis.cards[entry.name] : {};
      const grp = this.primaryTypeGroup(card);
      typeCounts.set(grp, (typeCounts.get(grp) || 0) + (entry.count || 1));
    }
    const typeChips = this.node('div', '', 'workshop-stats-types');
    for (const grp of ['Creatures', 'Instants', 'Sorceries', 'Artifacts', 'Enchantments', 'Planeswalkers', 'Lands']) {
      const n = typeCounts.get(grp);
      if (n) typeChips.append(this.node('span', `${n} ${grp}`, 'workshop-type-count'));
    }
    const curve = analysis?.curve || [];
    const maxCurve = Math.max(1, ...curve.map(b => b.count || 0));
    const curveEl = this.node('div', '', 'workshop-stats-curve');
    for (const b of curve) {
      const col = this.node('div', '', 'workshop-curve-col');
      col.title = `MV ${b.label}: ${b.count} cards`;
      const fill = this.node('span', '', 'workshop-curve-bar');
      fill.style.height = `${Math.max(4, Math.round(((b.count || 0) / maxCurve) * 24))}px`;
      col.append(fill, this.node('span', b.label, 'workshop-curve-label'));
      curveEl.append(col);
    }
    bar.append(summary, typeChips, curveEl);
  }

  renderDecklist() {
    const deck = this.deck;
    if (!deck) return;
    const saved = deck.versions.find(item => item.version === this.version);
    const list = saved?.draft ?? deck.draft;
    const analysis = saved ? this.savedAnalysis : deck.analysis;
    this.renderStatsBar(list, analysis, deck);
    const mode = this.get('sort')?.value || 'type';
    const viewMode = this.get('view-mode')?.value || 'stacks';
    const filterText = (this.get('filter')?.value || '').trim().toLowerCase();
    const TYPE_ORDER = ['Creatures', 'Planeswalkers', 'Instants', 'Sorceries', 'Artifacts', 'Enchantments', 'Other', 'Lands'];
    const groups = new Map();
    const alphabetical = [...list.cards].sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of alphabetical) {
      const card = Object.hasOwn(analysis.cards, entry.name) ? analysis.cards[entry.name] : {};
      if (filterText && !`${entry.name} ${card.type || ''} ${card.text || ''}`.toLowerCase().includes(filterText)) continue;
      const groupKey = mode === 'type'
        ? this.primaryTypeGroup(card)
        : mode === 'mana'
          ? (card.isLand ? Infinity : card.manaValue ?? 'unknown')
          : 'All cards';
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push({ ...entry, card });
    }
    const order = key => {
      if (mode === 'type') {
        const idx = TYPE_ORDER.indexOf(key);
        return idx === -1 ? 99 : idx;
      }
      return key === 'unknown' ? Number.MAX_VALUE : key;
    };
    const sections = [...groups].sort(([a], [b]) => order(a) === order(b) ? 0 : order(a) < order(b) ? -1 : 1);
    const rendered = this.get('list');
    rendered.replaceChildren();
    rendered.className = viewMode === 'stacks' ? 'workshop-list workshop-columns' : 'workshop-list';

    const buildTile = ({ name, count, card, isCommander = false, isSideboard = false }) => {
      const tooltip = [
        isCommander ? `${name} (Commander)` : name,
        [card.cost, card.type].filter(Boolean).join(' · '),
        card.text,
      ].filter(Boolean).join('\n');
      if (viewMode === 'stacks') {
        const row = this.node('li', '', `workshop-stack-card${isCommander ? ' is-commander' : ''}`);
        const btn = this.button('', () => this.showCard(name, card), 'workshop-stack-btn');
        btn.title = tooltip;
        btn.setAttribute('aria-label', isCommander ? `${name}, Commander` : count === 1 ? name : `${name}, ${count} copies`);
        if (card.art) {
          const bg = this.node('img', '', 'workshop-stack-art');
          bg.src = card.art; bg.alt = ''; bg.loading = 'lazy'; bg.draggable = false;
          btn.append(bg);
        }
        const qty = this.node('span', isCommander ? '👑' : `${count}×`, 'workshop-stack-qty');
        const info = this.node('span', '', 'workshop-stack-info');
        info.append(this.node('strong', name, 'workshop-stack-name'));
        const meta = [card.type, card.manaValue != null && !card.isLand ? `MV ${card.manaValue}` : ''].filter(Boolean).join(' · ');
        if (meta) info.append(this.node('span', meta, 'workshop-stack-meta'));
        btn.append(qty, info);
        if (card.cost) btn.append(this.manaPips(card.cost));
        row.append(btn);
        if (!saved && !isCommander) {
          this.makeDraggable(btn, { name, source: isSideboard ? 'side' : 'deck', commander: card.commander });
          const remove = this.button('×', () => void this.edit({ edits: [{ action: 'remove', name, ...(isSideboard && { zone: 'side' }) }] }), 'workshop-remove-card');
          remove.title = 'Remove a copy of ' + name;
          remove.setAttribute('aria-label', remove.title);
          row.append(remove);
        }
        return row;
      }
      const tile = this.node('li', '', `workshop-deck-card${isCommander ? ' is-commander' : ''}`);
      const preview = this.button('', () => this.showCard(name, card), 'workshop-deck-card-art');
      preview.title = tooltip;
      preview.setAttribute('aria-label', isCommander ? `${name}, Commander` : count === 1 ? name : `${name}, ${count} copies`);
      if (card.art) {
        const img = this.node('img');
        img.src = card.art; img.alt = ''; img.loading = 'lazy'; img.draggable = false;
        preview.append(img);
      }
      if (card.cost) preview.append(this.manaPips(card.cost));
      const label = this.node('div', '', 'workshop-deck-card-meta');
      label.append(this.node('strong', name, 'workshop-deck-card-name'));
      if (card.type) label.append(this.node('span', card.type, 'workshop-deck-card-type'));
      preview.append(label);
      if (isCommander) preview.append(this.node('span', '👑', 'workshop-copies'));
      else if (count > 1) preview.append(this.node('span', '×' + count, 'workshop-copies'));
      tile.append(preview);
      if (!saved && !isCommander) {
        this.makeDraggable(preview, { name, source: isSideboard ? 'side' : 'deck', commander: card.commander });
        const remove = this.button('×', () => void this.edit({ edits: [{ action: 'remove', name, ...(isSideboard && { zone: 'side' }) }] }), 'workshop-remove-card');
        remove.title = 'Remove a copy of ' + name;
        remove.setAttribute('aria-label', remove.title);
        tile.append(remove);
      }
      return tile;
    };

    if (list.commander && (!filterText || list.commander.toLowerCase().includes(filterText))) {
      const cmdSection = this.node('section', '', viewMode === 'stacks' ? 'workshop-column workshop-column--commander' : 'workshop-mana-group');
      cmdSection.append(this.node('h3', '👑 Commander'));
      const cmdTiles = this.node('ul', '', viewMode === 'stacks' ? 'workshop-stack-list' : 'workshop-card-grid');
      const cmdCard = analysis?.commanderCard ?? { art: analysis?.commanderArt ?? null };
      cmdTiles.append(buildTile({ name: list.commander, count: 1, card: cmdCard, isCommander: true }));
      cmdSection.append(cmdTiles);
      rendered.append(cmdSection);
    }
    for (const [key, cards] of sections) {
      const total = cards.reduce((s, c) => s + (c.count || 1), 0);
      const section = this.node('section', '', viewMode === 'stacks' ? 'workshop-column' : 'workshop-mana-group');
      const heading = mode === 'type'
        ? `${key} (${total})`
        : mode === 'mana'
          ? `${key === Infinity ? 'Lands' : key === 'unknown' ? 'Unknown mana value' : 'Mana value ' + key} (${total})`
          : `${key} (${total})`;
      section.append(this.node('h3', heading));
      const tiles = this.node('ul', '', viewMode === 'stacks' ? 'workshop-stack-list' : 'workshop-card-grid');
      for (const item of cards) tiles.append(buildTile(item));
      section.append(tiles);
      rendered.append(section);
    }
      const sbList = (list.sideboard || [])
      .filter(entry => {
        const card = Object.hasOwn(analysis.cards, entry.name) ? analysis.cards[entry.name] : {};
        return !filterText || `${entry.name} ${card.type || ''} ${card.text || ''}`.toLowerCase().includes(filterText);
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    if (sbList.length) {
      const sbTotal = sbList.reduce((s, c) => s + (c.count || 1), 0);
      const sbSection = this.node('section', '', viewMode === 'stacks' ? 'workshop-column workshop-column--sideboard' : 'workshop-mana-group');
      sbSection.append(this.node('h3', `🎒 Sideboard (${sbTotal})`));
      const sbTiles = this.node('ul', '', viewMode === 'stacks' ? 'workshop-stack-list' : 'workshop-card-grid');
      for (const entry of sbList) {
        const card = Object.hasOwn(analysis.cards, entry.name) ? analysis.cards[entry.name] : {};
        sbTiles.append(buildTile({ ...entry, card, isSideboard: true }));
      }
      sbSection.append(sbTiles);
      rendered.append(sbSection);
    }
    if (!rendered.childElementCount) rendered.append(this.node('p', saved ? 'This list is empty.' : filterText ? 'No cards match that filter.' : 'Ask Steve for cards in Brew, then drag them here.'));
  }

  // One lifecycle per game (2026-12-22): a status chip, one Learn button that resumes wherever the game stopped, the
  // failure in plain words when a stage failed, and Reprocess for a deliberate redo from a chosen stage.
  learningChip(learning) {
    const state = learning?.status ?? 'new';
    const icon = { new: '✧', partial: '✦', running: '⟳', failed: '⚠', waiting: '✉', done: '✓' }[state] ?? '✧';
    const chip = this.node('span', icon + ' ' + (learning?.label ?? 'Not learned yet'), 'learn-chip learn-chip--' + state);
    if (learning?.outdated?.length) chip.title = 'Made with an older version: ' + learning.outdated.join(', ');
    return chip;
  }

  learnable(game) {
    const state = game.learning?.status ?? 'new';
    return state === 'new' || state === 'partial' || state === 'failed';
  }

  renderGames(deck = this.deck, selected = deck?.versions.find(item => item.version === this.version)) {
    const games = this.get('games');
    if (!games || !deck) return;
    const shown = deck.games.filter(game => !selected || game.version === selected.version);
    const todo = shown.filter(game => this.learnable(game));
    const header = this.node('div', '', 'learn-all');
    if (todo.length) {
      header.append(this.button('✨ Learn from all (' + todo.length + ')', () => void this.run(async () => {
        await this.apply('learn_all', { games: todo.map(game => game.id) });
      }, 'Steve is learning from ' + todo.length + ' game' + (todo.length === 1 ? '' : 's') + '…'), 'btn sm glow'));
    }
    games.replaceChildren(...(todo.length ? [header] : []), ...shown.map(game => {
      const details = this.node('details', '', 'workshop-game');
      details.dataset.game = game.id;
      const result = game.winner === 'steve' ? 'Won' : game.winner === 'opponent' ? 'Lost' : 'Played';
      const summary = this.node('summary', result + ' · v' + game.version + ' vs ' + game.opponent + ' ');
      summary.append(this.learningChip(game.learning));
      details.append(summary, this.node('small', game.id));
      const learning = game.learning;
      if (learning?.failed) details.append(this.node('p', '⚠ ' + learning.failed.error, 'learn-error'));
      if (learning?.waiting) details.append(this.node('p', '✉ ' + learning.waiting.why + ' in Deck Memory.', 'learn-waiting'));
      if (game.recap) details.append(this.node('p', game.recap));
      const actions = this.node('div', '', 'learn-actions');
      if (this.learnable(game)) {
        actions.append(this.button(learning?.status === 'failed' ? '↻ Resume learning' : learning?.status === 'partial' ? '✨ Keep learning' : '✨ Learn from this game',
          () => void this.run(() => this.apply('learn', { game: game.id }), 'Steve is learning from this game…'), 'btn sm glow'));
      }
      if (learning && learning.status !== 'new' && learning.status !== 'running') {
        const from = this.node('select', '', 'learn-from');
        from.append(...[['moments', 'Redo from key moments'], ['reflected', 'Redo from his reflection'], ['extracted', 'Redo the lessons'],
          ['integrated', 'Redo deck memory placement'], ['generalized', 'Redo domain learning']].map(([value, text]) => this.option(value, text)));
        actions.append(from, this.button('Reprocess', () => {
          if (!this.document.defaultView.confirm('Redo this game from “' + from.selectedOptions[0].textContent.replace(/^Redo /u, '') + '”? Unreviewed lessons from before are superseded; approved ones stay.')) return;
          void this.run(() => this.apply('reprocess', { game: game.id, from: from.value }), 'Reprocessing…');
        }));
      }
      if (actions.childElementCount) details.append(actions);
      const record = this.node('div', '', 'workshop-game-record');
      details.append(this.button('Read game record', async () => {
        if (record.childElementCount) { record.replaceChildren(); return; }
        try {
          const data = await this.request('/' + deck.id + '/game?' + new URLSearchParams({ game: game.id }));
          record.replaceChildren(...data.turns.map(turn => {
            const line = this.node('article');
            const who = { table: 'Table', result: 'Result', coach: 'Brad', in_game: 'Steve’s reasoning', coach_reply: 'Steve', recap: 'Steve’s postgame note', moment: '✨ Key moment (record)', reflection: '💭 Steve’s reflection' };
            line.append(this.node('strong', who[turn.kind] || 'Record'), this.node('p', turn.content));
            return line;
          }));
        } catch (error) { this.say(error.message); }
      }), record);
      return details;
    }));
    if (!shown.length) games.append(this.node('p', 'No completed games for this view.', 'table-status'));
  }

  /** A game's lifecycle moved (server event game_learning): update its card in place, keeping open cards open. */
  onLearning({ game, learning } = {}) {
    const found = this.deck?.games?.find(item => item.id === game);
    if (!found) return;
    found.learning = learning;
    const open = new Set([...(this.get('games')?.querySelectorAll('details[open]') ?? [])].map(node => node.dataset.game));
    this.renderGames();
    for (const node of this.get('games')?.querySelectorAll('details') ?? []) if (open.has(node.dataset.game)) node.open = true;
    if (['done', 'waiting', 'failed'].includes(learning?.status)) void this.refreshGames();
  }

  /** Re-reads the deck's games (their notes and lifecycle) without touching the rest of the view. */
  async refreshGames() {
    if (!this.deck) return;
    try {
      const { deck } = await this.request('/' + this.deck.id);
      if (deck?.id !== this.deck?.id) return;
      this.deck.games = deck.games;
      const open = new Set([...(this.get('games')?.querySelectorAll('details[open]') ?? [])].map(node => node.dataset.game));
      this.renderGames();
      for (const node of this.get('games')?.querySelectorAll('details') ?? []) if (open.has(node.dataset.game)) node.open = true;
    } catch { /* the next update tries again */ }
  }

  render() {
    const deck = this.deck;
    const selected = deck?.versions.find(item => item.version === this.version);
    const list = selected?.draft ?? deck?.draft;
    const analysis = selected ? this.savedAnalysis : deck?.analysis;
    this.get('editor').hidden = !deck;
    this.get('library').hidden = Boolean(deck);
    this.get('heading').textContent = list?.name ?? 'Workshop';
    this.get('chat-deck').textContent = selected ? 'Reviewing ' + list.name + ' v' + selected.version
      : deck ? 'Brewing ' + list.name : 'Open a deck to brew with Steve.';
    this.setArt(this.get('hero'), analysis?.commanderArt);
    const log = this.get('chat-log');
    log.replaceChildren();
    if (!deck) { this.analytics.update(null); this.setAvailable(); return; }
    this.get('name').value = deck.draft.name;
    this.get('source').hidden = !deck.source;
    this.get('source').textContent = deck.source ? 'Imported from ' + deck.source.draft.name : '';
    this.analytics.update(analysis, deck.id + ':' + (this.version ?? 'draft'), list.commander, list.name);
    this.get('commander').textContent = list.commander || 'Ask Steve to find a commander in Brew.';
    this.get('check-title').textContent = deck.checks.issues.length ? deck.checks.issues.length + ' Commander checks to resolve' : 'Ready to save';
    this.get('issues').replaceChildren(...deck.checks.issues.map(issue => this.node('li', issue)));
    this.renderDecklist();
    this.renderConsidering();
    this.renderDashboard();
    // Cards Steve names become chips (2026-12-14): the deck's cards, plus whatever he looked up in that turn.
    const known = new Map(Object.entries(analysis?.cards ?? {}));
    if (list.commander && analysis?.commanderCard) known.set(list.commander, analysis.commanderCard);
    const deckMatcher = cardMatcher([...known.keys()]);
    for (const turn of deck.turns) {
      const entry = this.node('li');
      const looked = new Map((turn.lookup?.cards ?? []).filter(card => card?.name).map(card => [card.name, card]));
      const cards = new Map([...looked, ...known]);
      const matcher = looked.size ? cardMatcher([...cards.keys()]) : deckMatcher;
      // Steve's words are his proposal; the outcome card under them is the Workshop's word on what happened (2026-12-19).
      const outcome = turn.outcome ?? (turn.changes?.length ? { status: 'applied', changes: turn.changes }
        : turn.editError ? { status: 'refused', reasons: [turn.editError] } : null);
      const said = renderChatMarkdown(this.document, turn.reply, 'workshop-line--steve chat-md',
        { cards: { matcher, chip: (name, text) => this.cardChip(name, text, cards.get(name) ?? {}) } });
      if (turn.proposal || outcome) {
        said.classList.add('workshop-line--proposal');
        said.prepend(this.node('span', 'Steve’s proposal', 'workshop-proposal-tag'));
      }
      entry.append(this.node('p', turn.message, 'workshop-line--brad'), said);
      if (turn.version != null) entry.append(this.node('small', 'Saved v' + turn.version, 'table-status'));
      if (outcome?.status === 'filed') {
        const card = this.node('div', '', 'workshop-outcome workshop-outcome--filed');
        card.setAttribute('role', 'status');
        card.append(this.node('strong', '📋 On the Considering board — the deck is unchanged until you accept'));
        for (const id of outcome.swaps) {
          const swap = this.deck?.considering?.find(item => item.id === id);
          const line = this.button(`${id}${swap ? ': ' + [swap.out.map(i => '−' + i.count + ' ' + i.name + (i.zone === 'side' ? ' (SB)' : '')).join(', '),
            swap.in.map(i => '+' + i.count + ' ' + i.name + (i.zone === 'side' ? ' (SB)' : i.zone === 'commander' ? ' 👑' : '')).join(', ')].filter(Boolean).join(' · ') + (swap.status !== 'pending' ? ` (${swap.status})` : '') : ''}`, () => {
            this.get('considering').open = true;
            this.get('swap-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 'workshop-outcome-line workshop-outcome-link');
          card.append(line);
        }
        for (const reason of outcome.reasons ?? []) card.append(this.node('span', '✗ Not filed: ' + reason, 'workshop-outcome-line'));
        entry.append(card);
      } else if (outcome) {
        const applied = outcome.status === 'applied';
        const card = this.node('div', '', 'workshop-outcome workshop-outcome--' + (applied ? 'applied' : 'refused'));
        card.setAttribute('role', 'status');
        card.append(this.node('strong', applied ? '✓ Applied to the draft' : turn.swaps ? '✗ Not filed — the board and the draft are unchanged' : '✗ Not applied — the draft is unchanged'));
        const lines = applied ? outcome.changes : outcome.reasons;
        card.append(...lines.map(line => this.node('span', line, 'workshop-outcome-line')));
        entry.append(card);
      }
      // The cards he recommended, as the Workshop checked them against this deck's pool (2026-12-19).
      if (turn.recommendations?.length) {
        const box = this.node('div', '', 'workshop-checked');
        box.setAttribute('role', 'status');
        box.append(this.node('strong', 'Checked against the pool'));
        const MARK = { grounded: '✓', unverified: '⚠', ineligible: '✗' };
        const list = this.node('div', '', 'workshop-checked-list');
        for (const rec of turn.recommendations) {
          const row = this.node('div', '', 'workshop-checked-row workshop-checked-row--' + rec.verdict);
          const chip = this.cardChip(rec.name, MARK[rec.verdict] + ' ' + rec.name, rec);
          const note = rec.verdict === 'grounded' ? 'from ' + rec.from + (rec.why ? ' · ' + rec.why : '') : rec.reason;
          row.append(chip, this.node('small', note, 'workshop-checked-note'));
          list.append(row);
        }
        box.append(list);
        entry.append(box);
      }
      if (turn.lookup?.cards?.length) {
        const results = this.node('details', '', 'workshop-chat-results');
        results.append(this.node('summary', 'Cards Steve looked up'));
        results.append(...turn.lookup.cards.map(card => this.card(card)));
        entry.append(results);
      }
      if (turn.lookup?.found) {
        const rules = this.node('details', '', 'workshop-chat-results');
        rules.append(this.node('summary', turn.lookup.found.title), this.node('p', turn.lookup.found.lines.join('\n')));
        entry.append(rules);
      }
      log.append(entry);
    }
    log.scrollTop = log.scrollHeight;
    this.renderGames(deck, selected);
    this.renderVersion();
  }
}
