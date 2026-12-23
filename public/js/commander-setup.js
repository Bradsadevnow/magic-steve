import { manaSymbol } from './workshop-analytics.js';
import { burstFrom } from './sparkle.js';
import { archetypeChip, themeChips } from './archetype-chips.js';

// Four-player Commander (2026-12-21): Commander seats Steve and three XMage bots, Modern seats one opponent.
const SEATS = ['steve', 'opponent', 'pod1', 'pod2'];
const POD_SEATS = ['pod1', 'pod2'];
const tones = { W: '#ead194', U: '#73bae7', B: '#b695d5', R: '#f08b76', G: '#8bd2a2', C: '#c2ccd8' };
const counts = new Intl.NumberFormat();

export class CommanderSetup {
  constructor(document, { request, onDeal, onWorkshop, onWatch }) {
    this.document = document;
    this.request = request;
    this.hooks = { onDeal, onWorkshop, onWatch };
    this.choices = [];
    this.runs = [];
    this.format = 'commander';
    this.timer = null;
    this.pending = false;
    this.live = false;
    this.busy = false;
    this.visible = false;
    this.gallerySeat = 'steve';
    this.galleryColor = '';
    this.cardCache = new Map();
    this.hoverCardName = '';
    this.get('setup-form').addEventListener('submit', event => { event.preventDefault(); void this.launch(false); });
    this.get('batch').addEventListener('click', () => void this.launch(true));
    this.get('stop').addEventListener('click', () => void this.stop());
    this.get('watch').addEventListener('click', onWatch);
    this.get('refresh').addEventListener('click', () => void this.refresh());
    this.get('format-tabs')?.querySelectorAll('[data-format]').forEach(btn => {
      btn.addEventListener('click', () => void this.setFormat(btn.dataset.format));
    });
    this.get('provider').addEventListener('change', () => this.renderPilot());
    this.get('mode').addEventListener('change', () => this.renderPilot());
    this.get('calibration')?.addEventListener('change', () => this.available());
    for (const seat of SEATS) {
      this.get(seat).addEventListener('change', () => { this.renderSeats(); if (seat === 'steve') this.renderGauntlet(); });
      this.get(seat + '-workshop').addEventListener('click', () => void this.openWorkshop(seat));
      this.get(seat + '-fav')?.addEventListener('click', () => this.toggleFavoriteForSeat(seat));
      this.get(seat + '-rand')?.addEventListener('click', () => this.pickRandomForSeat(seat));
      this.get(seat + '-browse')?.addEventListener('click', () => this.toggleGallery(seat));
      this.get(seat + '-art')?.addEventListener('click', () => this.toggleGallery(seat, true));
      this.get(seat + '-art')?.addEventListener('mouseenter', () => {
        const deck = this.selection(seat);
        if (deck?.commander) void this.showCardHover(deck.commander, this.get(seat + '-art'));
      });
      this.get(seat + '-art')?.addEventListener('mouseleave', () => this.hideCardHover());
    }
    this.get('opponent-pilot')?.addEventListener('change', () => this.renderTable());
    // Gauntlet (2026-12-23): Modern opponents to rotate through, best of N each. Kept between visits.
    this.gauntlet = new Set(this.readList('magic-gauntlet-modern'));
    this.get('gauntlet-clear')?.addEventListener('click', () => { this.gauntlet.clear(); this.saveGauntlet(); });
    this.get('best-of')?.addEventListener('change', () => this.renderGauntlet());
    this.initGallery();
    this.renderTable();
  }

  /** A pod when Commander is dealt with XMage bots; Steven still plays a Commander duel. */
  podMode() {
    return this.format !== 'modern' && this.get('opponent-pilot')?.value !== 'steven';
  }

  /** Shows the seats the table has: three stacked XMage seats in a pod, one otherwise. */
  renderTable() {
    const pod = this.podMode();
    this.get('opponents')?.classList.toggle('is-pod', pod);
    this.document.querySelectorAll('[data-pod-seat]').forEach(node => { node.hidden = !pod; });
    const title = this.get('opp-title');
    if (title) title.textContent = pod ? 'XMage · seat 2' : 'XMage’s seat';
    const gallerySeat = this.get('gallery-seat-opponent');
    if (gallerySeat) gallerySeat.textContent = pod ? 'Seat 2' : 'XMage’s seat';
    const sub = this.get('setup-sub');
    if (sub && this.format !== 'modern') sub.textContent = pod ? 'Four seats · 40 life · free-for-all' : 'Two seats · 40 life';
    if (!pod && POD_SEATS.includes(this.gallerySeat)) this.setGallerySeat('opponent');
    this.renderGauntlet();
  }

  readList(key) {
    try { const list = JSON.parse(globalThis.localStorage?.getItem(key) ?? '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
  }

  /** The gauntlet's opponents in pick order, never Steve's own deck. */
  gauntletRefs() { const steve = this.get('steve')?.value; return [...(this.gauntlet ?? [])].filter(ref => ref !== steve); }

  gauntletActive() { return this.format === 'modern' && this.gauntletRefs().length > 0; }

  saveGauntlet() {
    try { globalThis.localStorage?.setItem('magic-gauntlet-modern', JSON.stringify([...this.gauntlet])); } catch { /* ignore */ }
    this.renderGauntlet();
    this.available();
  }

  renderGauntlet() {
    const box = this.get('gauntlet');
    if (!box || !this.gauntlet) return;
    box.hidden = this.format !== 'modern';
    const known = new Set(this.choices.map(c => c.ref));
    for (const ref of this.gauntlet) if (this.choices.length && !known.has(ref)) this.gauntlet.delete(ref);
    const steve = this.get('steve')?.value;
    const decks = this.format === 'modern' ? this.choices.filter(c => c.ref !== steve) : [];
    const chips = decks.map(deck => {
      const on = this.gauntlet.has(deck.ref);
      const chip = this.el('button', '', 'gauntlet-chip' + (on ? ' is-on' : ''));
      chip.type = 'button';
      chip.setAttribute('aria-pressed', String(on));
      chip.title = [deck.strategy, deck.subtitle].filter(Boolean).join(' · ');
      const dots = this.el('span', '', 'gauntlet-dots');
      for (const c of deck.colors?.length ? deck.colors : ['C']) {
        const dot = this.el('i');
        dot.style.background = tones[c] ?? tones.C;
        dots.append(dot);
      }
      chip.append(dots, this.el('span', deck.name));
      if (on) chip.append(this.el('b', String(this.gauntletRefs().indexOf(deck.ref) + 1), 'gauntlet-order'));
      chip.addEventListener('click', () => {
        if (this.gauntlet.has(deck.ref)) this.gauntlet.delete(deck.ref); else { this.gauntlet.add(deck.ref); burstFrom(chip); }
        this.saveGauntlet();
      });
      return chip;
    });
    this.get('gauntlet-chips').replaceChildren(...chips);
    const n = this.gauntletActive() ? this.gauntletRefs().length : 0;
    const bestOf = Number(this.get('best-of')?.value ?? 3);
    this.get('batch').textContent = n ? `Run Gauntlet · ${n}` : 'Run Batch';
    const note = this.get('batch-note');
    if (note) note.textContent = n
      ? `Gauntlet: ${n} opponent${n === 1 ? '' : 's'}, best of ${bestOf}, up to ${n * bestOf} games (more if a game is replayed).`
      : 'Batch uses these settings for every game.';
    const count = this.get('count');
    if (count) count.disabled = Boolean(n);
  }

  get(id) { return this.document.getElementById('commander-' + id); }

  el(tag, text, className) {
    const node = this.document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  say(text) { this.get('message').textContent = text; }

  async api(action, body) {
    const data = await this.request('/api/commander/' + action, body);
    if (!data.ok) throw new Error(data.error || 'Commander Setup did not receive a response.');
    return data;
  }

  setVisible(visible) {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible) void this.refresh();
    else clearTimeout(this.timer);
  }

  setLive(live) {
    if (this.live === live) return;
    this.live = live;
    this.available();
    if (!live && this.visible) void this.loadRuns();
  }

  async refresh() {
    this.get('refresh').disabled = true;
    try {
      await Promise.all([this.loadChoices(), this.loadReadiness(), this.loadRuns()]);
    } catch (error) { this.say(error.message); }
    finally { this.get('refresh').disabled = false; }
  }

  async setFormat(format) {
    const next = format === 'modern' ? 'modern' : 'commander';
    if (this.format === next) return;
    this.format = next;
    this.get('format-tabs')?.querySelectorAll('[data-format]').forEach(btn => {
      const active = btn.dataset.format === next;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('quiet', !active);
      btn.setAttribute('aria-selected', String(active));
    });
    const title = this.get('setup-title');
    if (title) title.textContent = next === 'modern' ? 'Modern Setup' : 'Commander Setup';
    const sub = this.get('setup-sub');
    if (sub) sub.textContent = next === 'modern' ? 'Two seats · 20 life · Constructed' : 'Two seats · 40 life';
    this.renderTable();
    await this.loadChoices();
  }

  async loadChoices() {
    const prev = Object.fromEntries(SEATS.map(seat => [seat, this.get(seat).value]));
    const { choices } = await this.api('decks?format=' + encodeURIComponent(this.format));
    this.choices = choices;
    const stockLabel = this.format === 'modern' ? 'Stock decks' : 'Stock precons';
    const workshopLabel = this.format === 'modern' ? 'Modern Metagame & Workshop' : 'Saved Workshop revisions';
    const emptyLabel = this.format === 'modern' ? 'Choose a Modern deck' : 'Choose a Commander deck';
    for (const seat of SEATS) {
      const select = this.get(seat);
      const option = (value, label) => Object.assign(this.el('option', label), { value });
      select.replaceChildren(option(seat === 'opponent' ? 'mirror' : '',
        seat === 'opponent' ? 'Mirror Steve’s deck' : POD_SEATS.includes(seat) ? 'Random stock precon' : emptyLabel));
      for (const [source, name] of [['workshop', workshopLabel], ['stock', stockLabel]]) {
        const group = Object.assign(this.el('optgroup'), { label: name });
        for (const choice of choices.filter(choice => choice.source === source)) {
          group.append(option(choice.ref, choice.version ? choice.name + ' · v' + choice.version : choice.name));
        }
        if (group.children.length) select.append(group);
      }
      if (choices.some(choice => choice.ref === prev[seat]) || prev[seat] === 'mirror') select.value = prev[seat];
      else if (seat === 'steve') {
        const preferred = this.format === 'modern'
          ? (choices.find(choice => /\bburn\b/i.test(choice.name) && choice.legal !== false) ?? choices.find(choice => choice.legal !== false) ?? choices[0])
          : (choices.find(choice => /elven empire/i.test(choice.name)) ?? choices[0]);
        select.value = preferred?.ref ?? '';
      }
    }
    this.renderSeats();
    this.renderGauntlet();
  }

  async loadReadiness() {
    const data = await this.request('/api/magic/setup-status?ready=1');
    if (!data.ok) throw new Error(data.error || 'Could not check XMage and the pilot.');
    const xmage = this.get('xmage');
    xmage.textContent = data.xmage ? 'XMage · ready' : 'XMage · offline';
    xmage.classList.toggle('is-ok', Boolean(data.xmage));
    xmage.classList.toggle('is-err', !data.xmage);
    this.ready = data;
    const provider = this.get('provider');
    provider.options[1].disabled = !data.hasOpenAi;
    if (!this.providerReady) {
      provider.value = data.brain;
      this.providerReady = true;
    }
    this.renderPilot();
  }

  renderPilot() {
    const provider = this.get('provider').value;
    const local = provider === 'local';
    const ready = local ? this.ready?.unsloth : this.ready?.hasOpenAi;
    const status = this.get('model-status');
    // Local plays whatever the server pins (llm.mjs defaultLocalModel); Setup only says which.
    const localModel = this.ready?.local_default ?? null;
    const name = (local ? localModel : this.ready?.openai_model) || (local ? 'Unsloth' : 'OpenAI');
    const usable = local && this.ready?.unsloth && !localModel ? false : ready;
    status.textContent = name + (usable == null ? ' · checking' : usable ? ' · ready'
      : local && this.ready?.unsloth ? ' · keep one Gemma' : ' · offline');
    status.title = local && this.ready?.local_models?.length > 1 && !localModel ? `Available: ${this.ready.local_models.join(', ')}` : '';
    status.classList.toggle('is-ok', usable === true);
    status.classList.toggle('is-err', usable === false);
    this.get('temperature').disabled = !local;
    const coaching = this.get('mode').value === 'coaching';
    this.get('review-wrap').hidden = !coaching;
    const calibrationWrap = this.get('calibration-wrap');
    if (calibrationWrap) calibrationWrap.hidden = !coaching;
    this.available();
  }

  selection(seat) {
    const ref = this.get(seat).value;
    return this.choices.find(choice => choice.ref === (ref === 'mirror' ? this.get('steve').value : ref));
  }

  renderSeats() {
    for (const seat of SEATS) {
      const deck = this.selection(seat);
      const face = this.get(seat + '-art');
      face.replaceChildren();
      const colors = [...(deck?.colors || 'C')].filter(color => tones[color]);
      face.style.setProperty('--commander-color', tones[colors.at(-1)] ?? tones.C);
      if (deck?.art || deck?.commander) {
        const art = this.el('img', '', 'commander-card-art');
        art.alt = '';
        art.src = deck.art || '/api/magic/art?name=' + encodeURIComponent(deck.commander);
        art.addEventListener('error', () => art.remove(), { once: true });
        face.append(art);
      }
      const info = this.el('div', '', 'commander-art-title');
      const pips = this.el('div', '', 'commander-pips');
      for (const color of colors) pips.append(manaSymbol(this.document, color));
      if (!deck && POD_SEATS.includes(seat)) info.append(this.el('span', 'Dealt at the table'), this.el('strong', '🎲 Random precon'), this.el('span', 'Pick one, or leave it to chance'));
      else if (!deck) info.append(this.el('strong', 'Choose a deck'));
      else {
        const subLabel = deck.commander || deck.subtitle || (this.format === 'modern' ? 'Modern · 60-card' : '');
        const badgeText = deck.source === 'stock'
          ? (this.format === 'modern' ? 'Historical stock' : 'Stock precon')
          : (deck.seeded ? `Meta 2026${deck.strategy ? ` · ${deck.strategy}` : ''} · v${deck.version}` : 'Workshop · v' + deck.version);
        info.append(this.el('span', badgeText),
          this.el('strong', deck.name), ...(subLabel ? [this.el('span', subLabel)] : []), pips);
        // Environment 24: the deck's archetype and themes, which the matchup and the knowledge gate read.
        if (deck.archetype || deck.themes?.length) {
          const tags = this.el('div', '', 'arch-tags');
          tags.append(archetypeChip(this.document, deck.archetype), ...themeChips(this.document, deck.themes));
          info.append(tags);
        }
      }
      face.append(info);
      this.get(seat + '-workshop').disabled = !deck;
    }
    this.renderTrays();
    this.renderGallery();
    this.available();
  }

  readStoredList(key) {
    try {
      const raw = globalThis.localStorage?.getItem(key);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x) : [];
    } catch { return []; }
  }

  writeStoredList(key, list) {
    try { globalThis.localStorage?.setItem(key, JSON.stringify(list)); } catch { /* ignore */ }
  }

  getFavorites() {
    return this.readStoredList('magic_commander_favs');
  }

  toggleFavoriteRef(ref) {
    if (!ref || ref === 'mirror') return;
    const favs = this.getFavorites();
    const idx = favs.indexOf(ref);
    if (idx >= 0) favs.splice(idx, 1);
    else favs.unshift(ref);
    this.writeStoredList('magic_commander_favs', favs.slice(0, 24));
    this.renderTrays();
    this.renderGallery();
  }

  toggleFavoriteForSeat(seat) {
    const deck = this.selection(seat);
    if (!deck) return;
    this.toggleFavoriteRef(deck.ref);
    const btn = this.get(seat + '-fav');
    if (btn) burstFrom(btn);
  }

  recordRecent(seat, ref) {
    if (!ref || ref === 'mirror') return;
    const key = `magic_commander_recent_${seat}`;
    const next = [ref, ...this.readStoredList(key).filter(x => x !== ref)].slice(0, 6);
    this.writeStoredList(key, next);
    this.renderTrays();
  }

  selectDeck(seat, ref) {
    const select = this.get(seat);
    // An empty ref is "random at the table", for seats 3 and 4 only.
    if (!select || (!ref && !POD_SEATS.includes(seat))) return;
    select.value = ref;
    this.renderSeats();
  }

  pickRandomForSeat(seat) {
    if (!this.choices.length) return;
    const pick = this.choices[Math.floor(Math.random() * this.choices.length)];
    if (pick) {
      this.selectDeck(seat, pick.ref);
      const btn = this.get(seat + '-rand');
      if (btn) burstFrom(btn);
    }
  }

  renderTrays() {
    const favs = this.getFavorites();
    for (const seat of SEATS) {
      const currentRef = this.get(seat)?.value;
      const deck = this.selection(seat);
      const favBtn = this.get(seat + '-fav');
      if (favBtn) {
        const isFav = Boolean(deck && favs.includes(deck.ref));
        favBtn.classList.toggle('is-fav', isFav);
        favBtn.textContent = isFav ? '★ Starred' : '☆ Fav';
        favBtn.disabled = !deck;
      }
      const tray = this.get(seat + '-tray');
      if (!tray) continue;
      tray.replaceChildren();
      const makeChip = (ref, { removable = false } = {}) => {
        const meta = this.choices.find(c => c.ref === ref);
        if (!meta) return null;
        const chip = this.el('button', '', `deck-chip${currentRef === ref ? ' is-active' : ''}`);
        chip.type = 'button';
        chip.title = `${meta.name} · ${meta.commander || ''}`;
        for (const c of [...(meta.colors || 'C')].filter(col => tones[col])) {
          chip.append(this.el('span', '', `deck-chip-dot pip-${c}`));
        }
        chip.append(this.el('span', meta.name, 'deck-chip-name'));
        chip.addEventListener('click', () => this.selectDeck(seat, ref));
        if (removable) {
          const x = this.el('span', '×', 'deck-chip-remove');
          x.title = 'Remove favorite';
          x.addEventListener('click', e => {
            e.stopPropagation();
            this.toggleFavoriteRef(ref);
          });
          chip.append(x);
        }
        return chip;
      };

      const favRow = this.el('div', '', 'deck-tray-row');
      favRow.append(this.el('span', '★ Favorites', 'deck-tray-label'));
      const favChips = this.el('div', '', 'deck-tray-chips');
      const favNodes = favs.map(r => makeChip(r, { removable: true })).filter(Boolean);
      if (favNodes.length) favChips.append(...favNodes);
      else favChips.append(this.el('span', 'Click ☆ Fav to pin decks', 'deck-tray-empty'));
      favRow.append(favChips);
      tray.append(favRow);

      const recentNodes = this.readStoredList(`magic_commander_recent_${seat}`).map(r => makeChip(r)).filter(Boolean);
      if (recentNodes.length) {
        const recRow = this.el('div', '', 'deck-tray-row');
        recRow.append(this.el('span', '🕘 Recent', 'deck-tray-label'));
        const recChips = this.el('div', '', 'deck-tray-chips');
        recChips.append(...recentNodes);
        recRow.append(recChips);
        tray.append(recRow);
      }
    }
  }

  initGallery() {
    const gallery = this.get('gallery');
    if (!gallery) return;
    this.get('gallery-seat-steve')?.addEventListener('click', () => this.setGallerySeat('steve'));
    this.get('gallery-seat-opponent')?.addEventListener('click', () => this.setGallerySeat('opponent'));
    for (const seat of POD_SEATS) this.get('gallery-seat-' + seat)?.addEventListener('click', () => this.setGallerySeat(seat));
    this.get('gallery-search')?.addEventListener('input', () => this.renderGallery());
    this.get('gallery-source')?.addEventListener('change', () => this.renderGallery());
    this.get('gallery-archetype')?.addEventListener('change', () => this.renderGallery());
    this.get('gallery-close')?.addEventListener('click', () => { gallery.hidden = true; });
    const pips = this.get('gallery-pips');
    if (pips) {
      const pipOpts = [
        { value: '', label: 'All', title: 'All color identities' },
        { value: 'W', label: 'W', title: 'White' },
        { value: 'U', label: 'U', title: 'Blue' },
        { value: 'B', label: 'B', title: 'Black' },
        { value: 'R', label: 'R', title: 'Red' },
        { value: 'G', label: 'G', title: 'Green' },
        { value: 'multi', label: '✦', title: 'Multicolor' },
        { value: 'C', label: '◇', title: 'Colorless' },
      ];
      const sync = () => {
        for (const b of pips.children) b.classList.toggle('active', b.dataset.color === this.galleryColor);
      };
      for (const opt of pipOpts) {
        const btn = this.el('button', opt.label, `deck-pip-btn${opt.value ? ` pip-${opt.value}` : ' pip-all'}`);
        btn.type = 'button';
        btn.dataset.color = opt.value;
        btn.title = opt.title;
        btn.addEventListener('click', () => {
          this.galleryColor = this.galleryColor === opt.value && opt.value !== '' ? '' : opt.value;
          sync();
          this.renderGallery();
        });
        pips.append(btn);
      }
      sync();
    }
  }

  setGallerySeat(seat) {
    this.gallerySeat = seat;
    for (const each of SEATS) this.get('gallery-seat-' + each)?.classList.toggle('active', seat === each);
    this.renderGallery();
  }

  toggleGallery(seat, forceOpen = false) {
    const gallery = this.get('gallery');
    if (!gallery) return;
    if (forceOpen || gallery.hidden || this.gallerySeat !== seat) {
      gallery.hidden = false;
      this.setGallerySeat(seat);
      gallery.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    } else {
      gallery.hidden = true;
    }
  }

  renderGallery() {
    const gallery = this.get('gallery');
    const grid = this.get('gallery-grid');
    if (!gallery || !grid || gallery.hidden) return;
    const q = (this.get('gallery-search')?.value || '').trim().toLowerCase();
    const src = this.get('gallery-source')?.value || '';
    const arch = this.get('gallery-archetype')?.value || '';
    const col = this.galleryColor;
    const current = this.get(this.gallerySeat)?.value;
    const favs = new Set(this.getFavorites());
    const matchColor = choice => {
      if (!col) return true;
      const c = choice.colors || 'C';
      if (col === 'multi') return c.length > 1;
      if (col === 'C') return c === 'C';
      return c.includes(col);
    };
    const list = this.choices
      .filter(c => (!src || c.source === src) && (!arch || (arch === 'unknown' ? !c.archetype : c.archetype === arch)) && matchColor(c) && (!q || `${c.name} ${c.commander || ''} ${c.subtitle || ''} ${c.colors || ''}`.toLowerCase().includes(q)))
      .sort((a, b) => Number(favs.has(b.ref)) - Number(favs.has(a.ref)));

    grid.replaceChildren();
    if (this.gallerySeat === 'opponent') {
      const mirror = this.el('button', '', `commander-gallery-card is-mirror${current === 'mirror' ? ' is-selected' : ''}`);
      mirror.type = 'button';
      mirror.append(
        this.el('div', 'Mirror Steve’s deck', 'commander-gallery-name'),
        this.el('div', 'Play the exact same list & commander as Steve', 'commander-gallery-sub')
      );
      mirror.addEventListener('click', () => this.selectDeck('opponent', 'mirror'));
      grid.append(mirror);
    }
    if (POD_SEATS.includes(this.gallerySeat)) {
      const random = this.el('button', '', `commander-gallery-card is-mirror${!current ? ' is-selected' : ''}`);
      random.type = 'button';
      random.append(this.el('div', '🎲 Random precon', 'commander-gallery-name'), this.el('div', 'Dealt at the table from the stock precons', 'commander-gallery-sub'));
      random.addEventListener('click', () => { this.selectDeck(this.gallerySeat, ''); this.renderGallery(); });
      grid.append(random);
    }
    if (!list.length) {
      grid.append(this.el('p', 'No Commander decks match those filters.', 'subtext'));
      return;
    }
    for (const deck of list) {
      const card = this.el('button', '', `commander-gallery-card${current === deck.ref ? ' is-selected' : ''}`);
      card.type = 'button';
      const colors = [...(deck.colors || 'C')].filter(c => tones[c]);
      card.style.setProperty('--commander-color', tones[colors.at(-1)] ?? tones.C);
      if (deck.art || deck.commander) {
        const img = this.el('img', '', 'commander-gallery-art');
        img.alt = '';
        img.loading = 'lazy';
        img.src = deck.art || '/api/magic/art?name=' + encodeURIComponent(deck.commander);
        img.addEventListener('error', () => img.remove(), { once: true });
        card.append(img);
      }
      const scrim = this.el('div', '', 'commander-gallery-scrim');
      const top = this.el('div', '', 'commander-gallery-top');
      top.append(this.el('span', deck.source === 'stock' ? (this.format === 'modern' ? 'Historical' : 'Precon') : (deck.seeded ? `Meta · v${deck.version}` : `v${deck.version}`), 'commander-gallery-badge'));
      const star = this.el('span', favs.has(deck.ref) ? '★' : '☆', `commander-gallery-star${favs.has(deck.ref) ? ' is-fav' : ''}`);
      star.title = 'Toggle favorite';
      star.addEventListener('click', e => {
        e.stopPropagation();
        this.toggleFavoriteRef(deck.ref);
      });
      top.append(star);
      const body = this.el('div', '', 'commander-gallery-body');
      const pips = this.el('div', '', 'commander-pips');
      for (const c of colors) pips.append(manaSymbol(this.document, c));
      body.append(this.el('strong', deck.name, 'commander-gallery-name'), this.el('span', deck.commander || '', 'commander-gallery-sub'), pips);
      if (deck.archetype || deck.themes?.length) {
        const tags = this.el('div', '', 'arch-tags is-small');
        tags.append(archetypeChip(this.document, deck.archetype), ...themeChips(this.document, (deck.themes || []).slice(0, 3)));
        body.append(tags);
      }
      card.append(scrim, top, body);
      card.addEventListener('click', () => {
        this.selectDeck(this.gallerySeat, deck.ref);
        burstFrom(card);
      });
      if (deck.commander) {
        card.addEventListener('mouseenter', () => void this.showCardHover(deck.commander, card));
        card.addEventListener('mouseleave', () => this.hideCardHover());
      }
      grid.append(card);
    }
  }

  async showCardHover(cardName, anchorEl) {
    if (!this.document?.body) return;
    this.hoverCardName = cardName;
    let tip = this.document.getElementById('table-deck-hover');
    if (!tip) {
      tip = this.el('div', '', 'deck-hover-card');
      tip.id = 'table-deck-hover';
      tip.hidden = true;
      const img = this.el('img', '', 'deck-hover-img');
      img.alt = '';
      const head = this.el('div', '', 'deck-hover-head');
      head.append(this.el('span', '', 'deck-hover-meta'), this.el('span', '', 'deck-hover-cost'));
      const body = this.el('div', '', 'deck-hover-body');
      body.append(head, this.el('div', '', 'deck-hover-type'), this.el('div', '', 'deck-hover-text'), this.el('div', '', 'deck-hover-pt'));
      tip.append(img, body);
      this.document.body.append(tip);
    }
    const setDetails = card => {
      const cost = tip.querySelector('.deck-hover-cost');
      const type = tip.querySelector('.deck-hover-type');
      const text = tip.querySelector('.deck-hover-text');
      const pt = tip.querySelector('.deck-hover-pt');
      if (cost) cost.textContent = card?.mana_cost ? card.mana_cost.replace(/[{}]/gu, ' ').trim() : '';
      if (type) type.textContent = card?.type_line || '';
      if (text) text.textContent = card?.oracle_text || (card ? '(No rules text)' : 'Loading card text…');
      if (pt) {
        pt.textContent = card?.power != null && card?.toughness != null ? `${card.power}/${card.toughness}` : '';
        pt.hidden = !pt.textContent;
      }
    };
    const img = tip.querySelector('.deck-hover-img');
    const meta = tip.querySelector('.deck-hover-meta');
    if (img) img.src = '/api/magic/art?name=' + encodeURIComponent(cardName);
    if (meta) meta.textContent = cardName;
    const cached = this.cardCache.get(cardName);
    setDetails(cached || null);
    const rect = anchorEl.getBoundingClientRect();
    const winW = this.document.defaultView?.innerWidth || 1280;
    const winH = this.document.defaultView?.innerHeight || 800;
    const left = rect.right + 296 <= winW ? rect.right + 12 : Math.max(12, rect.left - 288);
    const top = Math.min(winH - 360, Math.max(12, rect.top - 20));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.hidden = false;
    if (!cached) {
      const data = await this.request('/api/magic/card?name=' + encodeURIComponent(cardName)).catch(() => null);
      if (data?.ok && data.card) {
        this.cardCache.set(cardName, data.card);
        if (this.hoverCardName === cardName && !tip.hidden) setDetails(data.card);
      } else if (this.hoverCardName === cardName && !tip.hidden) {
        setDetails({ type_line: '', oracle_text: '(No card text found)' });
      }
    }
  }

  hideCardHover() {
    this.hoverCardName = '';
    const tip = this.document?.getElementById('table-deck-hover');
    if (tip) tip.hidden = true;
  }

  available() {
    const needsModel = this.get('provider').value === 'local' && this.ready?.unsloth && !this.ready?.local_default;
    const base = this.live || this.busy || this.pending || needsModel || !this.selection('steve');
    const disabled = base || !this.selection('opponent');
    this.get('deal').disabled = disabled;
    // A gauntlet names its own opponents, so the opponent seat doesn't need one.
    this.get('batch').disabled = (this.gauntletActive() ? base : disabled) || this.calibrationSelected();
  }

  calibrationSelected() {
    return this.get('mode').value === 'coaching' && this.get('calibration')?.checked === true;
  }

  inputs() {
    return {
      format: this.format,
      steve: this.get('steve').value, opponent: this.get('opponent').value, provider: this.get('provider').value,
      opponent_pilot: this.get('opponent-pilot')?.value === 'steven' ? 'steven' : 'xmage',
      // Four-player Commander (2026-12-21): the other two seats are dealt by the server.
      pod: this.podMode(),
      ...(this.podMode() && { pod_opponents: POD_SEATS.map(seat => this.get(seat).value).filter(Boolean) }),
      run: this.get('mode').value, temperature: Number(this.get('temperature').value), count: Number(this.get('count').value),
      rules: this.get('rules').checked, shared: this.get('shared').checked, review: this.get('review').checked,
      deck_memory: this.get('memory')?.value === 'empty' ? 'empty' : 'latest',
      calibration: this.calibrationSelected(),
      tactical_review: this.get('tactical')?.value ?? 'both',
    };
  }

  batchInputs() {
    const inputs = this.inputs();
    if (!this.gauntletActive()) return inputs;
    return { ...inputs, pod: false, opponents: this.gauntletRefs(), best_of: Number(this.get('best-of')?.value ?? 3) };
  }

  async launch(batch) {
    const button = this.get(batch ? 'batch' : 'deal');
    if (button.disabled || !this.get('setup-form').reportValidity()) return;
    this.pending = true;
    this.available();
    const formInputs = batch ? this.batchInputs() : this.inputs();
    this.recordRecent('steve', formInputs.steve);
    this.recordRecent('opponent', formInputs.opponent);
    for (const seat of POD_SEATS) if (formInputs.pod) this.recordRecent(seat, this.get(seat).value);
    this.say(batch ? (formInputs.opponents ? 'Pinning every gauntlet deck and starting the first match.' : 'Pinning the decks and starting the batch.') : 'Opening the Commander table.');
    try {
      const response = await this.api(batch ? 'runs' : 'deal', formInputs);
      burstFrom(button);
      this.say('');
      if (batch) {
        this.busy = true;
        this.runs = [response.run, ...this.runs];
        this.renderRuns();
        await this.loadRuns();
      } else this.hooks.onDeal(response.table);
    } catch (error) { this.say(error.message); }
    finally { this.pending = false; this.available(); }
  }

  async openWorkshop(seat) {
    const deck = this.selection(seat);
    if (!deck) return;
    const button = this.get(seat + '-workshop');
    button.disabled = true;
    try {
      const id = deck.id || (await this.api('workshop', { ref: deck.ref, format: this.format })).id;
      await this.hooks.onWorkshop(id, deck.version && deck.version !== 'draft' ? deck.version : null);
    } catch (error) { this.say(error.message); }
    finally { button.disabled = !this.selection(seat); }
  }

  async stop() {
    this.get('stop').disabled = true;
    try {
      await this.api('stop', {});
      await this.loadRuns();
    } catch (error) { this.say(error.message); this.get('stop').disabled = false; }
  }

  async loadRuns() {
    clearTimeout(this.timer);
    try {
      const { runs, busy } = await this.api('runs');
      this.runs = runs;
      this.busy = busy;
      this.renderRuns();
      this.available();
    } catch (error) { this.say(error.message); }
    finally {
      if (this.visible && this.busy) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.loadRuns(), 2000);
      }
    }
  }

  duplicate(run) {
    const { setup } = run;
    if (setup.opponents) {
      if (this.format !== (setup.format ?? 'commander')) { this.say('Switch Setup to ' + setup.format + ' first, then duplicate.'); return; }
      this.gauntlet = new Set(setup.opponents.filter(ref => this.choices.some(choice => choice.ref === ref)));
      if (this.get('best-of')) this.get('best-of').value = String(setup.best_of ?? 3);
      this.saveGauntlet();
    }
    for (const seat of setup.opponents ? ['steve'] : ['steve', 'opponent']) {
      if (setup[seat] === 'mirror' || this.choices.some(choice => choice.ref === setup[seat])) continue;
      this.say('A pinned deck from that run is unavailable in Setup.');
      return;
    }
    for (const key of ['steve', 'opponent', 'provider', 'count', 'temperature']) if (setup[key] != null) this.get(key).value = setup[key];
    // A pod's other two seats, as that run pinned them (a run before pods leaves them to chance).
    POD_SEATS.forEach((seat, i) => { const ref = setup.pod_opponents?.[i]; this.get(seat).value = this.choices.some(c => c.ref === ref) ? ref : ''; });
    this.get('mode').value = setup.run;
    if (this.get('calibration')) this.get('calibration').checked = false;
    if (this.get('tactical')) this.get('tactical').value = setup.tactical_review ?? 'both';
    this.get('review').checked = setup.review !== false;
    this.get('rules').checked = setup.rules !== false;
    this.get('shared').checked = setup.shared !== false;
    if (this.get('memory')) this.get('memory').value = setup.deck_memory === 'empty' ? 'empty' : 'latest';
    this.renderSeats();
    this.renderPilot();
    this.say('Setup copied. The next run will pin the current deck memory, model, and shared knowledge.');
    this.get('steve-browse')?.focus();
  }

  renderRuns() {
    const running = this.runs.find(run => ['running', 'stopping'].includes(run.status));
    const progress = this.get('progress');
    const stop = this.get('stop');
    const watch = this.get('watch');
    progress.hidden = !running;
    stop.hidden = !running;
    stop.disabled = running?.status === 'stopping';
    watch.hidden = !running?.current;
    const playing = running?.matches?.find(m => m.status === 'playing');
    this.get('progress-text').textContent = running
      ? (running.status === 'stopping' ? 'Stopping after the current game. ' : '') + (running.matches
        ? 'Match ' + (running.matches.filter(m => !['pending', 'playing'].includes(m.status)).length + 1) + ' of ' + running.matches.length +
          (playing ? ' · ' + playing.name + ' · Steve ' + playing.steve + '–' + playing.opponent : '')
        : running.games.length + ' of ' + running.setup.count + ' recorded') + (running.current ? ' · playing game ' + (running.games.length + 1) : '')
      : this.runs.length ? '' : 'Batches will appear here after you start one.';
    if (running?.matches) { progress.max = running.matches.length; progress.value = running.matches.filter(m => !['pending', 'playing'].includes(m.status)).length; }
    else if (running) { progress.max = running.setup.count; progress.value = running.games.length; }
    const list = this.runs.map(run => {
      const { steve } = run.settings.seats;
      const opponent = run.settings.seats.opponent ?? { name: (run.matches?.length ?? 0) + ' opponents · best of ' + (run.setup.best_of ?? 3) };
      const current = ['running', 'stopping'].includes(run.status);
      const wins = run.games.filter(game => game.winner === 'steve').length;
      const finished = run.games.filter(game => game.status === 'completed').length;
      const losses = run.games.filter(game => game.winner === 'opponent').length;
      const interrupted = run.games.length - finished + Number(Boolean(run.current && run.status === 'interrupted'));
      const tokens = run.games.reduce((sum, game) => sum + game.decision_tokens + game.planning_tokens, 0);
      const row = this.el('li', '', 'commander-run');
      const body = this.el('div');
      body.append(this.el('strong', steve.name + ' vs ' + opponent.name),
        this.el('span', (run.setup.run || 'benchmark') + ' · ' + run.status + ' · ' + finished + ' finished · ' + interrupted + ' interrupted · ' +
          wins + ' wins / ' + losses + ' losses · ' + counts.format(tokens) + ' tokens', 'subtext'));
      const error = run.error || run.games.at(-1)?.error;
      if (error) body.append(this.el('span', error, 'subtext'));
      const saved = run.games.filter(game => game.filed?.ok).length;
      if (saved) body.append(this.el('span', saved + ' saved to Deck Memory', 'subtext'));
      for (const game of run.games.filter(game => game.filed?.ok === false)) {
        body.append(this.el('span', `Deck Memory filing failed for ${game.id}. ${game.filed.error}`, 'subtext'));
      }
      if (run.matches) {
        const won = run.matches.filter(m => m.status === 'won').length;
        const lost = run.matches.filter(m => m.status === 'lost').length;
        body.append(this.el('span', 'Matches: ' + won + ' won / ' + lost + ' lost', 'subtext'));
        const strip = this.el('div', '', 'gauntlet-results');
        for (const m of run.matches) {
          const pill = this.el('span', m.name + ' ' + m.steve + '–' + m.opponent, 'gauntlet-result is-' + m.status);
          pill.title = m.status === 'undecided' ? 'Too many interrupted games; left undecided.' : m.status;
          strip.append(pill);
        }
        body.append(strip);
      }
      row.append(body);
      if (!current) {
        const copy = this.el('button', 'Duplicate Setup', 'btn sm quiet');
        copy.type = 'button';
        copy.addEventListener('click', () => this.duplicate(run));
        row.append(copy);
      }
      return row;
    });
    this.get('run-list').replaceChildren(...list);
  }
}
