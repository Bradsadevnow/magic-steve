const MANA = {
  W: { name: 'White', color: '#f2dfa9' }, U: { name: 'Blue', color: '#72c9ef' },
  B: { name: 'Black', color: '#bba5d5' }, R: { name: 'Red', color: '#f48c76' },
  G: { name: 'Green', color: '#87d6a4' }, C: { name: 'Colorless', color: '#c2ccd8' },
};
const VIEWS = [
  ['structure', 'Structure'],
  ['curve', 'Mana curve'],
  ['colors', 'Color costs'],
  ['roles', 'Role constellation'],
  ['mana', '💧 Mana'],
  ['performance', 'Performance'],
];
const MANA_TABS = [['deck', '💧 Deck', 'What the list requires and could produce'], ['odds', '🎲 Odds', 'Source availability estimates'],
  ['pilot', '🛠️ Pilot', 'Harness diagnostics · for Brad, never shown to Steve']];
const pct = p => Math.round(p * 100) + '%';
const PALETTES = {
  W: '#ead194', U: '#73bae7', B: '#b695d5', R: '#f08b76', G: '#8bd2a2', C: '#c2ccd8',
};
const INK = '#e5dcf2';
const GRID = '#9790af38';
let plotlyReady;

function loadPlotly(document) {
  plotlyReady ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/workshop/plotly.js';
    script.onload = () => document.defaultView.Plotly
      ? resolve(document.defaultView.Plotly) : reject(new Error('Chart engine did not initialize.'));
    script.onerror = () => { script.remove(); reject(new Error('Chart engine could not load.')); };
    document.head.append(script);
  }).catch(error => {
    plotlyReady = null;
    throw error;
  });
  return plotlyReady;
}

export function manaSymbol(document, color) {
  const symbol = MANA[color] ?? MANA.C;
  const holder = document.createElement('span');
  holder.className = 'workshop-mana-symbol';
  holder.title = symbol.name;
  holder.setAttribute('role', 'img');
  holder.setAttribute('aria-label', symbol.name);
  holder.textContent = MANA[color] ? color : 'C';
  const image = document.createElement('img');
  image.alt = '';
  image.src = 'https://svgs.scryfall.io/card-symbols/' + (MANA[color] ? color : 'C') + '.svg';
  image.addEventListener('error', () => image.remove(), { once: true });
  holder.append(image);
  return holder;
}

const escapeLabel = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const basin = (id, label, bucket, unit = 'cards') => ({ id, label, cards: bucket.cards, count: bucket.count, unit });
const single = (id, entry) => ({ id, label: entry.name, cards: [entry], count: entry.count, unit: 'cards' });

export function structureNodes(analysis) {
  const rootCards = analysis.composition.flatMap(bucket => bucket.cards);
  const nodes = [{ ...basin('root', 'Matched cards', { cards: rootCards, count: analysis.covered }), parent: '' }];
  for (const pile of analysis.composition.filter(bucket => bucket.count)) {
    const land = pile.label === 'Lands';
    const parent = land ? 'lands' : 'nonlands';
    nodes.push({ ...basin(parent, pile.label, pile), parent: 'root' });
    for (const type of analysis.types.filter(bucket => (bucket.label === 'Land') === land)) {
      const typeId = 'type:' + type.label;
      const cardParent = land ? parent : typeId;
      if (!land) nodes.push({ ...basin(typeId, type.label, type), parent });
      for (const entry of type.cards) nodes.push({ ...single('card:' + entry.name, entry), parent: cardParent });
    }
  }
  return nodes;
}

export function roleNetwork(analysis) {
  const cards = new Map();
  const links = [];
  const roles = analysis.roles.map(role => {
    const id = 'role:' + role.label;
    for (const entry of role.cards) {
      const cardId = 'card:' + entry.name;
      if (!cards.has(cardId)) cards.set(cardId, { ...single(cardId, entry), roles: [] });
      cards.get(cardId).roles.push(id);
      links.push({ source: id, target: cardId });
    }
    return basin(id, role.label, role);
  });
  return { roles, cards: [...cards.values()], links };
}

export function roleOverlaps(network) {
  const pairs = new Map();
  const roles = new Map(network.roles.map(role => [role.id, role.label]));
  for (const card of network.cards) {
    for (let i = 0; i < card.roles.length; i++) {
      for (const second of card.roles.slice(i + 1)) {
        const first = card.roles[i];
        const id = 'overlap:' + first + ':' + second;
        if (!pairs.has(id)) pairs.set(id, {
          id, first, second, label: roles.get(first) + ' × ' + roles.get(second), cards: [], count: 0, unit: 'cards',
        });
        const pair = pairs.get(id);
        pair.cards.push({ name: card.label, count: card.count });
        pair.count += card.count;
      }
    }
  }
  return [...pairs.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

const TYPE_TONES = {
  Land: '#9fd4aa', Creature: '#d9afe8', Artifact: '#9ec7e3', Enchantment: '#f2aebd',
  Instant: '#91dacc', Sorcery: '#edc39c', Planeswalker: '#f3dcac', Battle: '#eda98f', Other: '#c0c6da',
};

function blend(base, accent) {
  const channels = [1, 3, 5].map(index => {
    const a = Number.parseInt(base.slice(index, index + 2), 16);
    const b = Number.parseInt(accent.slice(index, index + 2), 16);
    return Math.round(.7 * a + .3 * b).toString(16).padStart(2, '0');
  });
  return '#' + channels.join('');
}

export function cumulativeCurve(buckets) {
  const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  let sum = 0;
  return buckets.map(bucket => {
    sum += bucket.count;
    return total ? (100 * sum / total) : null;
  });
}

export class WorkshopAnalytics {
  constructor(root, onCard) {
    this.root = root;
    this.document = root.ownerDocument;
    this.onCard = onCard;
    this.details = root.closest('details');
    this.view = 'structure';
    this.manaTab = 'deck';
    this.drawMode = 'first';
    this.structure = 'sunburst';
    this.roleView = 'constellation';
    this.paintId = 0;
    this.deckName = '';
    this.perfPlots = [];
    this.details.addEventListener('toggle', () => {
      if (this.details.open) this.render();
      else this.release();
    });
  }

  node(tag, text = '', className = '') {
    const element = this.document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  button(text, action, className = 'btn sm quiet') {
    const button = this.node('button', text, className);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
  }

  update(analysis, scope, commander, deckName = '') {
    if (scope !== this.scope) this.selection = null;
    this.scope = scope;
    this.analysis = analysis;
    this.commander = commander;
    this.deckName = deckName || '';
    if (this.details.open) void this.render();
    else if (!analysis) this.release();
  }

  release() {
    this.paintId++;
    this.graph?.destroy();
    for (const el of this.perfPlots || []) this.plotly?.purge(el);
    this.perfPlots = [];
    if (this.plot) this.plotly?.purge(this.plot);
    this.graph = null;
    this.plotly = null;
    this.plot = null;
  }

  palette() {
    const identity = [...(this.analysis.commanderIdentity || 'C')].filter(color => Object.hasOwn(PALETTES, color));
    return [PALETTES[identity[0]] || PALETTES.C, PALETTES[identity[1]] || '#d4a0d7'];
  }

  render() {
    this.release();
    const paintId = this.paintId;
    const analysis = this.analysis;
    this.root.replaceChildren();
    if (!analysis) return;
    const [accent, secondary] = this.palette();
    this.root.style.setProperty('--insight-accent', accent);
    this.root.style.setProperty('--insight-secondary', secondary);
    const header = this.node('header', '', 'insight-header');
    const title = this.node('div');
    title.append(this.node('h2', 'Deck explorer'),
      this.node('p', analysis.catalogReady ? analysis.covered + ' / ' + analysis.mainCount + ' main-deck cards matched · Commander excluded'
        : 'Build the card catalog to explore this list.', 'insight-caption'));
    header.append(title);
    const minor = this.node('div', '', 'insight-commander');
    for (const color of analysis.commanderIdentity || 'C') minor.append(manaSymbol(this.document, color));
    if (this.commander) minor.append(this.node('span', this.commander));
    header.append(minor);
    this.root.append(header);
    if (!analysis.covered) return;
    const navigation = this.node('nav', '', 'insight-views');
    navigation.setAttribute('aria-label', 'Deck visualizations');
    for (const [key, name] of VIEWS) {
      const button = this.button(name, () => {
        this.view = key;
        this.selection = null;
        this.render();
        this.root.querySelector('[data-insight="' + key + '"]')?.focus();
      }, 'insight-view');
      button.dataset.insight = key;
      button.setAttribute('aria-pressed', String(key === this.view));
      navigation.append(button);
    }
    this.root.append(navigation);
    if (this.view === 'mana') {
      this.root.append(this.renderMana(analysis));
      return;
    }
    const main = this.node('div', '', 'insight-stage');
    const canvas = this.node('section', '', 'insight-canvas');
    const controls = this.node('div', '', 'insight-controls');
    const plot = this.node('div', '', 'insight-plot');
    plot.setAttribute('aria-label', VIEWS.find(([key]) => key === this.view)[1]);
    const inspector = this.node('aside', '', 'insight-inspector');
    inspector.setAttribute('aria-label', 'Chart selection');
    canvas.append(controls, plot);
    main.append(canvas, inspector);
    this.root.append(main);
    if (this.view === 'performance') {
      void this.renderPerformance({ plot, controls, inspector, paintId });
      return;
    }
    const view = this.figure(analysis, accent, secondary, controls);
    let selected = view.items.find(item => item.id === this.selection) ?? view.items[0];
    const select = (id, cardFocus) => {
      const item = view.items.find(entry => entry.id === id);
      if (!item) return;
      selected = item;
      this.selection = id;
      this.inspect(inspector, view.items, selected, select, cardFocus);
      this.highlightRole(id);
      for (const chord of plot.querySelectorAll('[data-insight-pair]')) chord.setAttribute('aria-pressed', String(chord.dataset.insightPair === id));
    };
    this.inspect(inspector, view.items, selected, select);
    void this.draw({ plot, view, paintId, select, selected, accent, secondary }).catch(() => {
      if (this.paintId === paintId) plot.replaceChildren(this.node('p',
        'The visualization could not load. Use the inspector to explore the recorded counts.', 'insight-caption'));
    });
  }

  symbols(text) {
    const parts = String(text).split('/');
    const holder = this.node('span', '', 'mana-symbols' + (parts.length > 1 ? ' is-hybrid' : ''));
    if (parts.length > 1) holder.title = 'Hybrid: ' + parts.join(' or ');
    parts.forEach((part, i) => { if (i) holder.append(this.node('i', '/')); holder.append(manaSymbol(this.document, part)); });
    return holder;
  }

  cardList(cards) {
    const list = this.node('div', '', 'mana-cards');
    for (const card of cards) {
      const chip = this.button((card.count > 1 ? card.count + '× ' : '') + card.name, () => this.onCard?.(card.name), 'mana-card-chip');
      list.append(chip);
    }
    return list;
  }

  renderMana(analysis) {
    const panel = this.node('section', '', 'mana-panel');
    const tabs = this.node('div', '', 'mana-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Mana analysis views');
    for (const [key, name, hint] of MANA_TABS) {
      const button = this.button(name, () => { this.manaTab = key; this.render(); this.root.querySelector('[data-mana-tab="' + key + '"]')?.focus(); },
        'mana-tab' + (key === 'pilot' ? ' is-pilot' : ''));
      button.dataset.manaTab = key;
      button.title = hint;
      button.setAttribute('aria-pressed', String(key === this.manaTab));
      tabs.append(button);
    }
    panel.append(tabs);
    if (!analysis.mana) {
      panel.append(this.node('p', 'Build the card catalog to read this deck\'s mana.', 'insight-caption'));
      return panel;
    }
    if (this.manaTab === 'deck') panel.append(this.manaDeck(analysis.mana.deck));
    else if (this.manaTab === 'odds') panel.append(this.manaOdds(analysis.mana.odds));
    else panel.append(this.manaPilot(analysis.pilot));
    return panel;
  }

  manaDeck(deck) {
    const box = this.node('div', '', 'mana-body');
    box.append(this.node('p', 'Observable characteristics of the list: ' + deck.library + ' main-deck cards, ' + deck.landCount
      + ' lands. A mana value is not the turn a card must be cast.', 'insight-caption'));
    // A color only any-color lands could make (Cavern of Souls in an RG deck) is noise unless something needs it.
    const used = ['W', 'U', 'B', 'R', 'G', 'C'].filter(c => deck.colors[c].potential > deck.colors[c].any
      || deck.requirements.some(r => r.color.split('/').includes(c)));
    const grid = this.node('div', '', 'mana-colors');
    for (const c of used) {
      const s = deck.colors[c];
      const card = this.node('article', '', 'mana-color');
      card.style.setProperty('--mana', MANA[c].color);
      const head = this.node('header');
      head.append(manaSymbol(this.document, c), this.node('strong', MANA[c].name));
      const big = this.node('p', '', 'mana-big');
      big.append(this.node('b', String(s.potential)), this.node('span', ' potential land sources'));
      const bar = this.node('div', '', 'mana-bar');
      bar.setAttribute('aria-hidden', 'true');
      const total = Math.max(1, s.potential);
      for (const [key, n] of [['direct', s.direct], ['fetch', s.fetch], ['any', s.any], ['conditional', s.conditionalOnly]]) {
        if (!n) continue;
        const seg = this.node('span', '', 'mana-seg is-' + key);
        seg.style.flexGrow = String(n / total);
        seg.title = n + ' ' + key;
        bar.append(seg);
      }
      const facts = this.node('ul', '', 'mana-facts');
      for (const line of [
        s.direct + ' direct · ' + s.fetch + ' by fetch · ' + s.any + ' any-color' + (s.conditionalOnly ? ' · ' + s.conditionalOnly + ' conditional only' : ''),
        s.unconditional + ' untapped & unconditional · ' + s.tappedOrConditional + ' enter tapped or conditionally',
        (s.rocks || s.dorks || s.other) ? '+ ' + [s.rocks && s.rocks + ' rocks', s.dorks && s.dorks + ' dorks', s.other && s.other + ' other'].filter(Boolean).join(', ') : '',
      ].filter(Boolean)) facts.append(this.node('li', line));
      card.append(head, big, bar, facts);
      const needs = deck.requirements.filter(r => r.color.split('/').includes(c));
      if (needs.length) {
        const list = this.node('div', '', 'mana-needs');
        for (const r of needs) {
          const row = this.node('details', '', 'mana-need is-' + r.kind);
          const summary = this.node('summary');
          summary.append(this.node('span', r.text));
          row.append(summary, this.cardList(r.cards));
          list.append(row);
        }
        card.append(list);
      }
      grid.append(card);
    }
    box.append(grid);
    if (deck.unread.length || deck.unknown.length) {
      const warn = this.node('aside', '', 'mana-unread');
      warn.append(this.node('strong', '❔ Not read (left out of the counts, not guessed)'));
      const list = this.node('ul');
      for (const u of deck.unread) list.append(this.node('li', u.count + '× ' + u.name + ': ' + u.reason));
      for (const u of deck.unknown) list.append(this.node('li', u.count + '× ' + u.name + ': not in the card catalog'));
      warn.append(list);
      box.append(warn);
    }
    const all = this.node('details', '', 'mana-sources');
    all.append(this.node('summary', '🧾 Every source (' + deck.sources.length + ')'));
    const table = this.node('ul', '', 'mana-source-list');
    for (const src of deck.sources) {
      const row = this.node('li');
      const name = this.button((src.count > 1 ? src.count + '× ' : '') + src.name, () => this.onCard?.(src.name), 'mana-card-chip');
      const makes = this.node('span', '', 'mana-makes');
      for (const c of src.direct) makes.append(manaSymbol(this.document, c));
      if (src.conditional.length) makes.append(this.node('em', 'if: ' + src.conditional.join('')));
      if (src.fetched.length) makes.append(this.node('em', 'fetch: ' + src.fetched.join('')));
      const tags = [src.kind, src.entry && src.entry !== 'untapped' ? (src.entry === 'tapped' ? 'enters tapped' : 'conditional entry') : '', src.any ? 'any color' : ''].filter(Boolean);
      row.append(name, makes, this.node('span', tags.join(' · '), 'mana-tags'));
      if (src.notes.length) row.title = src.notes.join('\n');
      table.append(row);
    }
    all.append(table);
    box.append(all);
    return box;
  }

  manaOdds(odds) {
    const box = this.node('div', '', 'mana-body');
    const head = this.node('header', '', 'mana-odds-head');
    head.append(this.node('h3', '🎲 ' + odds.label));
    const modes = this.node('div', '', 'mana-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Draw assumption');
    for (const [key, label] of Object.entries(odds.modes)) {
      const button = this.button(label, () => { this.drawMode = key; this.render(); }, 'mana-mode');
      button.setAttribute('aria-pressed', String(key === this.drawMode));
      modes.append(button);
    }
    head.append(modes);
    box.append(head);
    const mode = odds.modes[this.drawMode] ? this.drawMode : 'first';
    const drops = this.node('div', '', 'mana-drops');
    drops.setAttribute('aria-label', 'Chance of hitting each land drop');
    for (const row of odds.landDrops[mode]) {
      const drop = this.node('div', '', 'mana-drop');
      drop.style.setProperty('--p', String(row.p));
      drop.append(this.node('b', pct(row.p)), this.node('span', 'land ' + row.turn + ' by T' + row.turn));
      drops.append(drop);
    }
    box.append(drops);
    const colors = this.node('div', '', 'mana-colors is-odds');
    for (const [c, m] of Object.entries(odds.colors)) {
      const v = m[mode];
      const card = this.node('article', '', 'mana-color');
      card.style.setProperty('--mana', (MANA[c] ?? MANA.C).color);
      const top = this.node('header');
      top.append(manaSymbol(this.document, c), this.node('strong', 'average ' + pct(v.average)));
      card.append(top, this.node('p', 'Lowest: ' + v.worst.name + ' (' + v.worst.needs + ' at mana value ' + v.worst.mv + ') ' + pct(v.worst.p), 'mana-worst'));
      colors.append(card);
    }
    box.append(colors);
    const list = this.node('ol', '', 'mana-odds-list');
    const sorted = [...odds.cards].sort((a, b) => a[mode].lands - b[mode].lands || a.name.localeCompare(b.name));
    for (const card of sorted) {
      const row = this.node('li');
      const v = card[mode];
      row.style.setProperty('--p', String(v.lands));
      row.style.setProperty('--u', String(v.upper));
      const name = this.button((card.count > 1 ? card.count + '× ' : '') + card.name + (card.commander ? ' 👑' : ''), () => this.onCard?.(card.name), 'mana-card-chip');
      const needs = this.node('span', '', 'mana-makes');
      for (const n of card.needs) needs.append(this.symbols(n));
      const bar = this.node('span', '', 'mana-odds-bar');
      bar.title = 'Lands: ' + pct(v.lands) + ' · with rocks and dorks (upper-bound proxy): ' + pct(v.upper);
      row.append(name, needs, this.node('span', 'MV ' + card.mv, 'mana-tags'), bar,
        this.node('b', pct(v.lands)), this.node('span', '≤ ' + pct(v.upper), 'mana-upper'));
      if (v.method) row.append(this.node('span', 'simulated', 'mana-sim'));
      list.append(row);
    }
    box.append(this.node('p', 'Each row: the chance the lands seen by the turn equal to its mana value could pay its colored and {C} pips at once. "≤" adds rocks and dorks as an upper-bound proxy.', 'insight-caption'), list);
    const notes = this.node('details', '', 'mana-assumptions');
    notes.append(this.node('summary', '📐 Assumptions · mana_model ' + odds.model));
    const ul = this.node('ul');
    for (const a of odds.assumptions) ul.append(this.node('li', a));
    notes.append(ul);
    box.append(notes);
    return box;
  }

  manaPilot(pilot) {
    const box = this.node('div', '', 'mana-body is-pilot');
    if (!pilot) {
      box.append(this.node('p', 'No pilot diagnostics for this view.', 'insight-caption'));
      return box;
    }
    const banner = this.node('aside', '', 'mana-pilot-banner');
    banner.append(this.node('strong', '🛠️ ' + pilot.note),
      this.node('span', 'Play environment ' + pilot.environment + ' · ability order verified: ' + (pilot.ability_order_verified ? 'yes' : 'no')
        + ' · for you only: Steve never sees this.'));
    box.append(banner);
    const totals = this.node('div', '', 'mana-pilot-totals');
    for (const [key, label] of Object.entries(pilot.labels)) {
      if (!pilot.totals[key]) continue;
      totals.append(this.node('span', label + ' · ' + pilot.totals[key], 'mana-status is-' + key));
    }
    box.append(totals);
    const list = this.node('ul', '', 'mana-source-list is-pilot');
    for (const row of pilot.sources) {
      const item = this.node('li');
      item.append(this.button((row.count > 1 ? row.count + '× ' : '') + row.name, () => this.onCard?.(row.name), 'mana-card-chip'),
        this.node('span', pilot.labels[row.status], 'mana-status is-' + row.status),
        this.node('span', row.reason, 'mana-reason'),
        this.node('span', row.evidence, 'mana-tags'));
      list.append(item);
    }
    box.append(list);
    return box;
  }

  async renderPerformance({ plot, controls, inspector, paintId }) {
    plot.replaceChildren(this.node('p', 'Counting deck performance…', 'insight-caption'));
    inspector.replaceChildren(this.node('h3', this.deckName || 'Deck performance'), this.node('p', 'Loading game history…', 'insight-caption'));
    const qs = this.deckName ? `?deck=${encodeURIComponent(this.deckName)}` : '';
    let data;
    try {
      const res = await fetch(`/api/magic/stats${qs}`);
      data = await res.json();
    } catch (error) {
      data = { ok: false, error: error.message };
    }
    if (this.paintId !== paintId) return;
    if (!data?.ok) {
      plot.replaceChildren(this.node('p', data?.error || 'Performance stats are unavailable.', 'insight-caption'));
      return;
    }
    const o = data.overall || {};
    const decisions = data.by_decision_type || [];
    if (decisions.length) {
      controls.classList.add('exp-plan-outcomes');
      controls.append(
        this.node('span', 'By decision:', 'exp-plan-label'),
        ...decisions.slice(0, 6).map(r => {
          const tone = r.failed > 0 ? 'warn' : (r.first_try_pct ?? 100) >= 95 ? 'ok' : 'muted';
          const suffix = r.failed > 0 ? ` · ${r.failed} forced` : '';
          return this.node('span', `${r.key}: ${r.first_try_pct == null ? '—' : r.first_try_pct + '%'} (${r.asked}${suffix})`, `exp-plan-pill is-${tone}`);
        }),
      );
    }

    const cards = data.card_impact || [];
    inspector.replaceChildren(
      this.node('h3', this.deckName || 'All decks'),
      this.node('p', o.games
        ? `${o.wins}–${o.losses} (${o.win_rate ?? 0}%) across ${o.games} finished game${o.games === 1 ? '' : 's'} · ${o.first_try_pct == null ? '—' : o.first_try_pct + '%'} 1st-try legal`
        : 'No finished games recorded for this deck yet.', 'insight-caption'),
    );
    if (o.games) {
      inspector.append(this.node('p',
        `Avg length: ${o.avg_turns ?? '—'} turns · Avg mulligans: ${o.avg_mulligans ?? 0}`, 'insight-caption'));
    }
    if (cards.length) {
      const list = this.node('ul', '', 'insight-card-links');
      for (const c of cards.slice(0, 8)) {
        const li = this.node('li');
        const btn = this.button(`${c.name} (${c.delta >= 0 ? '+' : ''}${c.delta}%, ${c.wins}/${c.games})`, () => this.onCard?.(c.name), 'insight-card-link');
        li.append(btn);
        list.append(li);
      }
      inspector.append(this.node('h4', 'Top impact cards'), list);
    }

    const grid = this.node('div', '', 'exp-charts-grid');
    const sitCard = this.node('div', '', 'exp-chart-card');
    sitCard.append(this.node('h3', 'Play / Draw, Mulligans & Game Length'));
    const sitPlot = this.node('div', '', 'exp-plotly');
    sitCard.append(sitPlot);

    const impactCard = this.node('div', '', 'exp-chart-card');
    impactCard.append(this.node('h3', 'Card Win-Rate Impact (vs Deck Avg)'));
    const impactPlot = this.node('div', '', 'exp-plotly');
    impactCard.append(impactPlot);

    grid.append(sitCard, impactCard);
    plot.replaceChildren(grid);

    const situational = data.by_situational || [];
    const Plotly = await loadPlotly(this.document).catch(() => null);
    if (this.paintId !== paintId) return;
    this.plotly = Plotly;

    if (!situational.length) {
      sitPlot.replaceChildren(this.node('p', o.games ? 'Restart server to load play/draw breakdown.' : 'No finished games yet.', 'insight-caption'));
    } else if (!Plotly) {
      sitPlot.replaceChildren(...situational.map(r => this.node('p', `${r.key}: ${r.wins}–${r.losses} (${r.win_rate ?? '—'}%)`, 'insight-caption')));
    } else {
      await Plotly.newPlot(sitPlot, [{
        type: 'bar', name: 'Win rate %',
        x: situational.map(r => `${r.key} (${r.games}g)`),
        y: situational.map(r => r.win_rate ?? 0),
        text: situational.map(r => `${r.wins}–${r.losses}`), textposition: 'auto',
        hovertemplate: '%{x}<br>Win rate: %{y}% (%{text})<br>Avg turns: %{customdata[0]}<br>Avg mulligans: %{customdata[1]}<extra></extra>',
        customdata: situational.map(r => [r.avg_turns ?? '?', r.avg_mulligans ?? 0]),
        marker: { color: situational.map(r => (r.win_rate ?? 0) >= 50 ? '#8bd2a2' : '#ff8fd2') },
      }], {
        paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
        margin: { t: 16, r: 12, b: 84, l: 42 }, font: { color: INK, size: 11 },
        yaxis: { range: [0, 105], gridcolor: GRID, ticksuffix: '%' },
        xaxis: { tickangle: -20, automargin: true }, showlegend: false,
      }, { displayModeBar: false, responsive: true });
      this.perfPlots.push(sitPlot);
    }

    if (!cards.length) {
      impactPlot.replaceChildren(this.node('p', 'Play at least 2 games with a card to see its win-rate impact.', 'insight-caption'));
    } else if (!Plotly) {
      impactPlot.replaceChildren(...cards.slice(0, 10).map(c => this.node('p', `${c.name}: ${c.delta >= 0 ? '+' : ''}${c.delta}% (${c.wins}/${c.games})`, 'insight-caption')));
    } else {
      const top = cards.slice(0, 7);
      const bottom = cards.length > 7 ? cards.slice(-7).filter(c => !top.includes(c)) : [];
      const shown = [...top, ...bottom].sort((a, b) => a.delta - b.delta);
      await Plotly.newPlot(impactPlot, [{
        type: 'bar', orientation: 'h',
        y: shown.map(c => `${c.name} (${c.games}g)`),
        x: shown.map(c => c.delta),
        text: shown.map(c => `${c.delta >= 0 ? '+' : ''}${c.delta}%`), textposition: 'auto',
        hovertemplate: '%{y}<br>Win rate when played: %{customdata[0]}% (%{customdata[1]}-%{customdata[2]})<br>Delta vs %{customdata[3]}% avg: %{text}<extra></extra>',
        customdata: shown.map(c => [c.win_rate, c.wins, c.games - c.wins, o.win_rate ?? 0]),
        marker: { color: shown.map(c => c.delta >= 0 ? '#8bd2a2' : '#f08b76') },
      }], {
        paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
        margin: { t: 12, r: 24, b: 36, l: 155 }, font: { color: INK, size: 11 },
        xaxis: { gridcolor: GRID, ticksuffix: '%', zeroline: true, zerolinecolor: '#c9a6ff66' },
        yaxis: { automargin: true }, showlegend: false,
      }, { displayModeBar: false, responsive: true });
      this.perfPlots.push(impactPlot);
    }
  }

  figure(analysis, accent, secondary, controls) {
    if (this.view === 'structure') {
      const nodes = structureNodes(analysis);
      for (const [kind, title] of [['sunburst', 'Sunburst'], ['treemap', 'Treemap']]) {
        const button = this.button(title, () => {
          this.structure = kind;
          this.render();
          this.root.querySelector('[data-structure="' + kind + '"]')?.focus();
        });
        button.dataset.structure = kind;
        button.setAttribute('aria-pressed', String(this.structure === kind));
        controls.append(button);
      }
      controls.append(this.node('span', 'Lands and nonlands → primary type → cards', 'insight-caption'));
      const tones = new Map([['root', '#c3afdc'], ['lands', blend(TYPE_TONES.Land, secondary)], ['nonlands', blend(TYPE_TONES.Creature, accent)]]);
      for (const node of nodes.slice(1)) {
        if (tones.has(node.id)) continue;
        tones.set(node.id, node.id.startsWith('type:') ? blend(TYPE_TONES[node.label] ?? TYPE_TONES.Other, accent) : tones.get(node.parent));
      }
      const hierarchical = {
        type: this.structure, ids: nodes.map(node => node.id), parents: nodes.map(node => node.parent),
        labels: nodes.map(node => escapeLabel(node.label)), values: nodes.map(node => node.count), branchvalues: 'total',
        customdata: nodes.map(node => node.id), sort: false, maxdepth: 3,
        hovertemplate: '%{label}<br>%{value} cards<extra></extra>',
        leaf: { opacity: 1 },
        marker: { colors: nodes.map(node => tones.get(node.id)),
          line: { width: 2, color: '#151021' } },
        textfont: { color: '#110d1d', size: 13 },
        insidetextorientation: this.structure === 'sunburst' ? 'radial' : undefined,
      };
      return { items: nodes, traces: [hierarchical], layout: { margin: { t: 12, b: 12, l: 8, r: 8 } } };
    }

    if (this.view === 'curve') {
      controls.append(this.node('span', 'Printed nonland mana value · line shows the cumulative share of charted cards', 'insight-caption'));
      const items = analysis.curve.map(bucket => basin('curve:' + bucket.label, 'Mana value ' + bucket.label, bucket));
      const x = analysis.curve.map(bucket => bucket.label);
      const customdata = items.map(item => item.id);
      return { items, traces: [
        { type: 'bar', x, y: items.map(item => item.count), customdata, name: 'Copies',
          marker: { color: accent, line: { width: 1, color: '#ede0ff65' } },
          hovertemplate: 'Mana value %{x}<br>%{y} copies<extra></extra>' },
        { type: 'scatter', mode: 'lines+markers', x, y: cumulativeCurve(analysis.curve), customdata, yaxis: 'y2',
          line: { color: secondary, width: 3, shape: 'hv' }, marker: { size: 7 },
          name: 'At or below', hovertemplate: '%{y:.0f}% at or below %{x}<extra></extra>' },
      ], layout: {
        margin: { t: 28, b: 60, l: 45, r: 55 },
        xaxis: { type: 'category', title: { text: 'Mana value' }, tickmode: 'array', tickvals: x, fixedrange: true },
        yaxis: { title: { text: 'Copies' }, rangemode: 'tozero', gridcolor: GRID, fixedrange: true },
        yaxis2: { range: [0, 105], ticksuffix: '%', overlaying: 'y', side: 'right', showgrid: false, fixedrange: true },
        legend: { orientation: 'h', x: 0, y: 1.15 }, hovermode: 'x', showlegend: true,
      } };
    }

    if (this.view === 'colors') {
      controls.append(this.node('span', 'Front-face cost symbols · each hybrid contributes to both colors', 'insight-caption'));
      const items = analysis.colors.map(bucket => basin('color:' + bucket.label, MANA[bucket.label].name, bucket, 'symbols'));
      return { items, traces: [{
        type: 'barpolar', r: items.map(item => item.count), theta: [0, 72, 144, 216, 288], width: [54, 54, 54, 54, 54],
        customdata: items.map(item => item.id), text: items.map(item => item.label), opacity: .86,
        marker: { color: analysis.colors.map(bucket => MANA[bucket.label].color), line: { color: '#171123', width: 2 } },
        hovertemplate: '%{text}<br>%{r} cost symbols<extra></extra>',
      }], layout: {
        margin: { t: 24, l: 40, r: 40, b: 30 },
        polar: { bgcolor: 'transparent', angularaxis: { rotation: 90, direction: 'clockwise',
          tickmode: 'array', tickvals: [0, 72, 144, 216, 288], ticktext: Object.keys(MANA).slice(0, 5), gridcolor: GRID },
        radialaxis: { rangemode: 'tozero', range: [0, Math.max(1, ...items.map(item => item.count)) * 1.12], gridcolor: GRID } },
      } };
    }

    const network = roleNetwork(analysis);
    for (const [kind, title] of [['constellation', 'Constellation'], ['overlap', 'Overlap chords']]) {
      const button = this.button(title, () => {
        this.roleView = kind;
        this.selection = null;
        this.render();
        this.root.querySelector('[data-role-view="' + kind + '"]')?.focus();
      });
      button.dataset.roleView = kind;
      button.setAttribute('aria-pressed', String(this.roleView === kind));
      controls.append(button);
    }
    if (this.roleView === 'overlap') {
      controls.append(this.node('span', 'Wider chords mean more copies tagged with both roles.', 'insight-caption'));
      const overlaps = roleOverlaps(network);
      return { overlapRoles: network.roles, overlaps, items: overlaps };
    }
    controls.append(this.node('span', 'Links show catalog tags. A card can fill multiple roles.', 'insight-caption'));
    controls.append(this.button('Fit view', () => this.graph?.fit(undefined, 28)));
    return { network, items: [...network.roles, ...network.cards] };
  }

  inspect(panel, items, selected, select, cardFocus) {
    panel.replaceChildren();
    if (!selected) {
      panel.append(this.node('p', 'There are no matching catalog tags for this view.', 'insight-caption'));
      return;
    }
    const label = this.node('label', 'Inspect', 'insight-label');
    const menu = this.node('select');
    for (const item of items) {
      const option = this.node('option', item.label + ' · ' + item.count);
      option.value = item.id;
      menu.append(option);
    }
    menu.value = selected.id;
    menu.addEventListener('change', () => select(menu.value, true));
    label.append(menu);
    panel.append(label);
    if (cardFocus) menu.focus();
    if (selected.id.startsWith('color:')) {
      const symbols = this.node('div', '', 'insight-symbols');
      for (const bucket of this.analysis.colors) {
        const button = this.button(String(bucket.count), () => select('color:' + bucket.label, true));
        button.prepend(manaSymbol(this.document, bucket.label));
        button.setAttribute('aria-label', MANA[bucket.label].name + ', ' + bucket.count + ' symbols');
        button.setAttribute('aria-pressed', String(selected.id === 'color:' + bucket.label));
        symbols.append(button);
      }
      panel.append(symbols);
    }
    const count = this.node('div', '', 'insight-reading');
    count.append(this.node('strong', String(selected.count)), this.node('span', selected.label + ' · ' + selected.unit));
    panel.append(count);
    const list = this.node('ul', '', 'insight-card-links');
    for (const entry of selected.cards) {
      const item = this.node('li');
      const card = Object.hasOwn(this.analysis.cards, entry.name) ? this.analysis.cards[entry.name] : {};
      const button = this.button('', () => this.onCard(entry.name, card), 'insight-card-link');
      if (card.art) {
        const art = this.node('img');
        art.src = card.art; art.loading = 'lazy'; art.alt = '';
        button.append(art);
      }
      button.append(this.node('span', entry.name));
      if (entry.count > 1) button.append(this.node('small', selected.unit === 'symbols' ? String(entry.count) : '×' + entry.count));
      item.append(button);
      list.append(item);
    }
    panel.append(list);
  }

  async draw({ plot, view, paintId, select, selected, accent, secondary }) {
    if (view.overlaps) {
      this.drawOverlap(plot, view, select, selected, accent, secondary);
      return;
    }
    if (view.network) {
      if (!view.network.roles.length) {
        plot.append(this.node('p', 'Role tags will appear when the catalog has them for this list.', 'insight-caption'));
        return;
      }
      const { default: cytoscape } = await import('/vendor/workshop/cytoscape.mjs');
      if (this.paintId !== paintId) return;
      const graph = this.graph = cytoscape({
        container: plot, elements: this.graphElements(view.network),
        layout: { name: 'preset', padding: 36 },
        minZoom: .2, maxZoom: 3,
        style: [
          { selector: 'node', style: {
            width: 35, height: 35, 'background-color': secondary, 'background-image': 'data(art)',
            'background-fit': 'cover', 'border-width': 2, 'border-color': accent,
          } },
          { selector: 'node.role', style: {
            width: 66, height: 66, label: 'data(label)', color: '#100d18', 'font-size': 14,
            'text-valign': 'center', 'text-halign': 'center', 'font-weight': 'bold', 'background-color': accent,
          } },
          { selector: 'edge', style: { width: 1.2, 'line-color': accent, opacity: .48, 'curve-style': 'bezier' } },
          { selector: '.dim', style: { opacity: .19 } },
          { selector: 'node.highlight', style: { 'border-width': 4, 'border-color': '#ffefba' } },
          { selector: 'edge.highlight', style: { opacity: .92, width: 2.8 } },
        ],
      });
      graph.on('tap', 'node', event => select(event.target.id()));
      if (this.selection) this.highlightRole(this.selection);
      return;
    }

    const plotly = await loadPlotly(this.document);
    if (this.paintId !== paintId) return;
    this.plotly = plotly;
    this.plot = plot;
    await plotly.newPlot(plot, view.traces, {
      autosize: true, paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
      font: { color: INK, family: 'system-ui, sans-serif', size: 12 }, ...view.layout,
    }, { responsive: true, displayModeBar: false, displaylogo: false, scrollZoom: false });
    if (this.paintId !== paintId) { plotly.purge(plot); return; }
    const onSelect = event => {
      const current = event?.points?.[0];
      if (current?.customdata) select(current.customdata);
    };
    plot.on(this.view === 'structure' ? 'plotly_' + this.structure + 'click' : 'plotly_click', onSelect);
  }

  drawOverlap(plot, view, select, selected, accent, secondary) {
    if (!view.overlaps.length) {
      plot.append(this.node('p', 'No cards in this list share two of the supported role tags.', 'insight-caption'));
      return;
    }
    const svgElement = (name, attrs = {}) => {
      const element = this.document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
      return element;
    };
    const svg = svgElement('svg', { viewBox: '0 0 420 420', 'aria-label': 'Shared role tags' });
    svg.classList.add('insight-chord');
    const center = 210;
    const radius = 144;
    svg.append(svgElement('circle', { cx: center, cy: center, r: radius, class: 'insight-chord-ring' }));
    const anchors = new Map(view.overlapRoles.map((role, index, all) => {
      const angle = index * 2 * Math.PI / all.length - Math.PI / 2;
      return [role.id, { angle, x: center + radius * Math.cos(angle), y: center + radius * Math.sin(angle) }];
    }));
    for (const pair of [...view.overlaps].reverse()) {
      const a = anchors.get(pair.first);
      const b = anchors.get(pair.second);
      const path = 'M' + a.x + ',' + a.y + ' Q' + center + ',' + center + ' ' + b.x + ',' + b.y;
      const group = svgElement('g', {
        role: 'button', tabindex: 0, 'aria-label': pair.label + ', ' + pair.count + (pair.count === 1 ? ' card' : ' cards'),
        'aria-pressed': String(selected?.id === pair.id),
      });
      group.dataset.insightPair = pair.id;
      const title = svgElement('title');
      title.textContent = pair.label + ' · ' + pair.count;
      group.append(title,
        svgElement('path', { d: path, class: 'insight-chord-path', stroke: blend(accent, secondary), 'stroke-width': 2 + pair.count * 2.2 }),
        svgElement('path', { d: path, class: 'insight-chord-target', 'stroke-width': Math.max(18, 2 + pair.count * 2.2) }));
      group.addEventListener('click', () => select(pair.id));
      group.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        select(pair.id);
      });
      svg.append(group);
    }
    for (const role of view.overlapRoles) {
      const { x, y, angle } = anchors.get(role.id);
      const label = svgElement('text', { x: center + (radius + 31) * Math.cos(angle), y: center + (radius + 26) * Math.sin(angle),
        'text-anchor': 'middle', 'dominant-baseline': 'middle', class: 'insight-chord-label' });
      label.textContent = role.label;
      svg.append(svgElement('circle', { cx: x, cy: y, r: 6, fill: accent }), label);
    }
    plot.append(svg);
  }

  graphElements(network) {
    const roleNodes = network.roles.map((role, index) => {
      const angle = 2 * Math.PI * index / network.roles.length - Math.PI / 2;
      const position = { x: 135 * Math.cos(angle), y: 135 * Math.sin(angle) };
      return { data: { id: role.id, label: role.label }, classes: 'role', position };
    });
    const ordered = [...network.cards].sort((a, b) => a.roles.join().localeCompare(b.roles.join()) || a.label.localeCompare(b.label));
    const cardNodes = ordered.map((card, index) => {
      const angle = 2 * Math.PI * index / ordered.length - Math.PI / 2;
      const radius = Math.max(236, ordered.length * 7.5);
      const art = Object.hasOwn(this.analysis.cards, card.label) ? this.analysis.cards[card.label].art : null;
      return { data: { id: card.id, art: art || 'none' }, position: { x: radius * Math.cos(angle), y: radius * Math.sin(angle) } };
    });
    const edges = network.links.map((link, index) => ({ data: { ...link, id: 'link:' + index } }));
    return [...roleNodes, ...cardNodes, ...edges];
  }

  highlightRole(id) {
    if (!this.graph) return;
    const node = this.graph.getElementById(id);
    this.graph.batch(() => {
      const elements = this.graph.elements();
      elements.removeClass('highlight dim');
      if (!node.length) return;
      const neighbors = node.closedNeighborhood();
      elements.difference(neighbors).addClass('dim');
      neighbors.addClass('highlight');
    });
  }
}

