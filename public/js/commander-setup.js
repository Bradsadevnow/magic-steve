import { manaSymbol } from './workshop-analytics.js';
import { burstFrom } from './sparkle.js';

const tones = { W: '#ead194', U: '#73bae7', B: '#b695d5', R: '#f08b76', G: '#8bd2a2', C: '#c2ccd8' };
const counts = new Intl.NumberFormat();

export class CommanderSetup {
  constructor(document, { request, onDeal, onWorkshop, onWatch }) {
    this.document = document;
    this.request = request;
    this.hooks = { onDeal, onWorkshop, onWatch };
    this.choices = [];
    this.runs = [];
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
    this.get('provider').addEventListener('change', () => this.renderPilot());
    this.get('mode').addEventListener('change', () => this.renderPilot());
    this.get('memory')?.addEventListener('change', () => void this.syncMemoryOptions());
    this.get('memory-branch')?.addEventListener('change', () => void this.syncMemoryRevisions());
    for (const seat of ['steve', 'opponent']) {
      this.get(seat).addEventListener('change', () => this.renderSeats());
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
    this.initGallery();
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

  async loadChoices() {
    const prev = { steve: this.get('steve').value, opponent: this.get('opponent').value };
    const { choices } = await this.api('decks');
    this.choices = choices;
    for (const seat of ['steve', 'opponent']) {
      const select = this.get(seat);
      const option = (value, label) => Object.assign(this.el('option', label), { value });
      select.replaceChildren(option(seat === 'opponent' ? 'mirror' : '',
        seat === 'opponent' ? 'Mirror Steve’s deck' : 'Choose a Commander deck'));
      for (const [source, name] of [['stock', 'Stock precons'], ['workshop', 'Saved Workshop revisions']]) {
        const group = Object.assign(this.el('optgroup'), { label: name });
        for (const choice of choices.filter(choice => choice.source === source)) {
          group.append(option(choice.ref, choice.version ? choice.name + ' · v' + choice.version : choice.name));
        }
        if (group.children.length) select.append(group);
      }
      if (choices.some(choice => choice.ref === prev[seat]) || prev[seat] === 'mirror') select.value = prev[seat];
      else if (seat === 'steve') select.value = (choices.find(choice => /elven empire/i.test(choice.name)) ?? choices[0])?.ref ?? '';
    }
    this.renderSeats();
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
    const name = (local ? this.ready?.local_model : this.ready?.openai_model) || (local ? 'Unsloth' : 'OpenAI');
    status.textContent = name + (ready == null ? ' · checking' : ready ? ' · ready' : ' · offline');
    status.classList.toggle('is-ok', ready === true);
    status.classList.toggle('is-err', ready === false);
    this.get('temperature').disabled = !local;
    this.get('review-wrap').hidden = this.get('mode').value !== 'coaching';
  }

  selection(seat) {
    const ref = this.get(seat).value;
    return this.choices.find(choice => choice.ref === (ref === 'mirror' ? this.get('steve').value : ref));
  }

  renderSeats() {
    for (const seat of ['steve', 'opponent']) {
      const deck = this.selection(seat);
      const face = this.get(seat + '-art');
      face.replaceChildren();
      const colors = [...(deck?.colors || 'C')].filter(color => tones[color]);
      face.style.setProperty('--commander-color', tones[colors.at(-1)] ?? tones.C);
      if (deck?.commander) {
        const art = this.el('img', '', 'commander-card-art');
        art.alt = '';
        art.src = deck.art || '/api/magic/art?name=' + encodeURIComponent(deck.commander);
        art.addEventListener('error', () => art.remove(), { once: true });
        face.append(art);
      }
      const info = this.el('div', '', 'commander-art-title');
      const pips = this.el('div', '', 'commander-pips');
      for (const color of colors) pips.append(manaSymbol(this.document, color));
      if (!deck) info.append(this.el('strong', 'Choose a deck'));
      else {
        info.append(this.el('span', deck.source === 'stock' ? 'Stock precon' : 'Workshop · v' + deck.version),
          this.el('strong', deck.name), this.el('span', deck.commander), pips);
      }
      face.append(info);
      this.get(seat + '-workshop').disabled = !deck;
    }
    this.renderTrays();
    this.renderGallery();
    void this.syncMemoryOptions();
    this.available();
  }

  deckScopeId(deck) {
    if (!deck) return null;
    if (deck.deckId) return deck.deckId;
    if (deck.source === 'workshop' && deck.id) return `workshop:${deck.id}`;
    if (deck.name) return `stock:${deck.name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')}`;
    return null;
  }

  async syncMemoryOptions() {
    const modeEl = this.get('memory');
    const branchWrap = this.get('memory-branch-wrap');
    const revWrap = this.get('memory-rev-wrap');
    if (!modeEl) return;
    const pinned = modeEl.value === 'pinned';
    if (branchWrap) branchWrap.hidden = !pinned;
    if (revWrap) revWrap.hidden = !pinned;
    const footerLabel = this.document.querySelector('.commander-actions span strong');
    if (!pinned) {
      if (footerLabel) footerLabel.textContent = 'Empty';
      return;
    }
    const deckId = this.deckScopeId(this.selection('steve'));
    const branchSel = this.get('memory-branch');
    if (!deckId || !branchSel) return;
    try {
      const data = await this.api(`memory/${encodeURIComponent(deckId)}`);
      const branches = data.branches?.length ? data.branches : [{ branch: 'main', current_revision: 0 }];
      this.memoryBranches = branches;
      const prev = branchSel.value || 'main';
      branchSel.replaceChildren();
      for (const b of branches) {
        const opt = this.el('option', `${b.branch} (r${b.current_revision})`);
        opt.value = b.branch;
        branchSel.append(opt);
      }
      branchSel.value = branches.some(b => b.branch === prev) ? prev : branches[0].branch;
      this.syncMemoryRevisions();
    } catch { /* ignore */ }
  }

  syncMemoryRevisions() {
    const branchSel = this.get('memory-branch');
    const revSel = this.get('memory-revision');
    const footerLabel = this.document.querySelector('.commander-actions span strong');
    if (!branchSel || !revSel) return;
    const active = (this.memoryBranches || []).find(b => b.branch === branchSel.value);
    const maxRev = Number(active?.current_revision || 0);
    const prev = revSel.value;
    revSel.replaceChildren(Object.assign(this.el('option', `Latest (r${maxRev})`), { value: '' }));
    for (let r = maxRev; r >= 1; r--) {
      revSel.append(Object.assign(this.el('option', `r${r}`), { value: String(r) }));
    }
    revSel.value = prev && Number(prev) <= maxRev ? prev : '';
    if (footerLabel && this.get('memory')?.value === 'pinned') {
      footerLabel.textContent = `${branchSel.value}@r${revSel.value || maxRev}`;
    }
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
    if (!select || !ref) return;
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
    for (const seat of ['steve', 'opponent']) {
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
    this.get('gallery-search')?.addEventListener('input', () => this.renderGallery());
    this.get('gallery-source')?.addEventListener('change', () => this.renderGallery());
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
    this.get('gallery-seat-steve')?.classList.toggle('active', seat === 'steve');
    this.get('gallery-seat-opponent')?.classList.toggle('active', seat === 'opponent');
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
      .filter(c => (!src || c.source === src) && matchColor(c) && (!q || `${c.name} ${c.commander || ''} ${c.colors || ''}`.toLowerCase().includes(q)))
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
    if (!list.length) {
      grid.append(this.el('p', 'No Commander decks match those filters.', 'subtext'));
      return;
    }
    for (const deck of list) {
      const card = this.el('button', '', `commander-gallery-card${current === deck.ref ? ' is-selected' : ''}`);
      card.type = 'button';
      const colors = [...(deck.colors || 'C')].filter(c => tones[c]);
      card.style.setProperty('--commander-color', tones[colors.at(-1)] ?? tones.C);
      if (deck.commander) {
        const img = this.el('img', '', 'commander-gallery-art');
        img.alt = '';
        img.loading = 'lazy';
        img.src = deck.art || '/api/magic/art?name=' + encodeURIComponent(deck.commander);
        img.addEventListener('error', () => img.remove(), { once: true });
        card.append(img);
      }
      const scrim = this.el('div', '', 'commander-gallery-scrim');
      const top = this.el('div', '', 'commander-gallery-top');
      top.append(this.el('span', deck.source === 'stock' ? 'Precon' : `v${deck.version}`, 'commander-gallery-badge'));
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
    const disabled = this.live || this.busy || this.pending || !this.selection('steve') || !this.selection('opponent');
    this.get('deal').disabled = disabled;
    this.get('batch').disabled = disabled;
  }

  inputs() {
    const memMode = this.get('memory')?.value || 'empty';
    const memBranch = this.get('memory-branch')?.value || 'main';
    const memRev = this.get('memory-revision')?.value;
    return {
      steve: this.get('steve').value, opponent: this.get('opponent').value, provider: this.get('provider').value,
      run: this.get('mode').value, temperature: Number(this.get('temperature').value), count: Number(this.get('count').value),
      rules: this.get('rules').checked, shared: this.get('shared').checked, review: this.get('review').checked,
      memory: memMode,
      ...(memMode === 'pinned' ? { memory_branch: memBranch, ...(memRev ? { memory_revision: Number(memRev) } : {}) } : {}),
    };
  }

  async launch(batch) {
    const button = this.get(batch ? 'batch' : 'deal');
    if (button.disabled || !this.get('setup-form').reportValidity()) return;
    this.pending = true;
    this.available();
    const formInputs = this.inputs();
    this.recordRecent('steve', formInputs.steve);
    this.recordRecent('opponent', formInputs.opponent);
    this.say(batch ? 'Pinning the decks and starting the batch.' : 'Opening the Commander table.');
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
      const id = deck.id || (await this.api('workshop', { ref: deck.ref })).id;
      await this.hooks.onWorkshop(id, deck.version);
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
    for (const seat of ['steve', 'opponent']) {
      if (setup[seat] === 'mirror' || this.choices.some(choice => choice.ref === setup[seat])) continue;
      this.say('A pinned deck from that run is unavailable in Setup.');
      return;
    }
    for (const [key, value] of Object.entries(setup)) {
      if (key === 'rules' || key === 'shared') this.get(key).checked = value;
      else this.get(key === 'run' ? 'mode' : key).value = value;
    }
    this.renderSeats();
    this.renderPilot();
    this.say('Setup copied. The next run will pin the current model and shared knowledge.');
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
    this.get('progress-text').textContent = running
      ? (running.status === 'stopping' ? 'Stopping after the current game. ' : '') +
        running.games.length + ' of ' + running.setup.count + ' recorded' + (running.current ? ' · playing game ' + (running.games.length + 1) : '')
      : this.runs.length ? '' : 'Batches will appear here after you start one.';
    if (running) { progress.max = running.setup.count; progress.value = running.games.length; }
    const list = this.runs.map(run => {
      const { steve, opponent } = run.settings.seats;
      const current = ['running', 'stopping'].includes(run.status);
      const wins = run.games.filter(game => game.winner === 'steve').length;
      const finished = run.games.filter(game => game.status === 'completed').length;
      const losses = run.games.filter(game => game.winner === 'opponent').length;
      const interrupted = run.games.length - finished + Number(Boolean(run.current && run.status === 'interrupted'));
      const tokens = run.games.reduce((sum, game) => sum + game.decision_tokens + game.planning_tokens, 0);
      const row = this.el('li', '', 'commander-run');
      const body = this.el('div');
      body.append(this.el('strong', steve.name + ' vs ' + opponent.name),
        this.el('span', run.status + ' · ' + finished + ' finished · ' + interrupted + ' interrupted · ' +
          wins + ' wins / ' + losses + ' losses · ' + counts.format(tokens) + ' tokens', 'subtext'));
      const error = run.error || run.games.at(-1)?.error;
      if (error) body.append(this.el('span', error, 'subtext'));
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
