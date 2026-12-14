// The Steve dock (Brad, 2026-12-13: "i like chat on the side"): Steve's column beside every tab. His mood on top, then
// three channels that each keep their own session: 💬 Chat (his main conversation), 🃏 Table talk (the live game:
// coaching, his proposals, chat at the table) and 🔎 Talk it through (one decision, shown only while one is open).
// It folds to a slim strip; a channel that speaks while you aren't looking gets a glowing dot. On wide screens the nav
// rail's Steve face (#rail-steve, 2026-12-14) folds and opens him too, and carries the same dot. The rail's size pill
// ([data-dock-size], Brad 2026-12-14) picks split (half the screen), side, or hidden; his face reopens at the last size.

const INPUTS = { chat: 'chat-input', workshop: 'workshop-chat-input', table: 'table-chat-input', talk: 'table-talk-input' };

export class SteveDock {
  constructor(document, { storage = globalThis.localStorage, body = document.body } = {}) {
    this.document = document;
    this.storage = storage;
    this.body = body;
    const get = (id) => document.getElementById(id);
    this.fold = get('dock-fold');
    this.unread = get('dock-unread');
    this.folds = [this.fold, get('rail-steve')].filter(Boolean);
    this.unreads = [this.unread, get('rail-unread')].filter(Boolean);
    this.buttons = [...(document.querySelectorAll?.('[data-channel]') || [])];
    this.panes = [...(document.querySelectorAll?.('[data-channel-pane]') || [])];
    this.channel = 'chat';
    this.before = 'chat';
    for (const button of this.buttons) button.addEventListener('click', () => this.setChannel(button.dataset.channel, { focus: true }));
    for (const fold of this.folds) fold.addEventListener('click', () => this.setFolded(!this.folded));
    this.sizes = [...(document.querySelectorAll?.('[data-dock-size]') || [])];
    for (const button of this.sizes) button.addEventListener('click', () => this.setSize(button.dataset.dockSize));
    this.setSize(this.read('steve.dock.size') === 'split' ? 'split' : 'side', { open: false });
    const saved = this.read('steve.dock.channel');
    if (saved && saved !== 'talk') this.setChannel(saved);
    this.setFolded(this.read('steve.dock.folded') === '1');
  }

  read(key) { try { return this.storage?.getItem(key) ?? null; } catch { return null; } }
  write(key, value) { try { this.storage?.setItem(key, value); } catch { /* private mode */ } }
  button(name) { return this.buttons.find((b) => b.dataset.channel === name); }

  get folded() { return this.body?.classList?.contains('dock-folded') ?? false; }

  setFolded(folded) {
    this.body?.classList?.toggle('dock-folded', folded);
    for (const fold of this.folds) {
      fold.setAttribute('aria-expanded', String(!folded));
      fold.title = folded ? 'Open Steve' : 'Fold Steve away';
    }
    this.write('steve.dock.folded', folded ? '1' : '0');
    if (!folded) this.markRead(this.channel);
    this.showSize();
  }

  /** The size he opens at: split or side. 'hidden' folds him and keeps the last open size. */
  get size() { return this.body?.classList?.contains('dock-split') ? 'split' : 'side'; }

  setSize(size, { open = true } = {}) {
    if (size === 'hidden') return this.setFolded(true);
    if (size !== 'split' && size !== 'side') return;
    this.body?.classList?.toggle('dock-split', size === 'split');
    this.write('steve.dock.size', size);
    if (open && this.folded) this.setFolded(false);
    else this.showSize();
  }

  showSize() {
    const current = this.folded ? 'hidden' : this.size;
    for (const button of this.sizes || []) {
      const active = button.dataset.dockSize === current;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  /** Show one channel; the others keep their place and their sessions. */
  setChannel(name, { focus = false } = {}) {
    if (!this.panes.some((pane) => pane.dataset.channelPane === name)) return;
    if (name !== this.channel) this.before = this.channel;
    this.channel = name;
    for (const pane of this.panes) pane.hidden = pane.dataset.channelPane !== name;
    for (const button of this.buttons) {
      const active = button.dataset.channel === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    if (name !== 'talk') this.write('steve.dock.channel', name);
    if (this.folded && focus) this.setFolded(false);
    this.markRead(name);
    if (focus) this.document.getElementById(INPUTS[name])?.focus?.({ preventScroll: true });
  }

  markRead(name) {
    const dot = this.button(name)?.querySelector?.('.dock-dot');
    if (dot) dot.hidden = true;
    const hidden = !this.buttons.some((b) => b.querySelector?.('.dock-dot')?.hidden === false);
    for (const unread of this.unreads) unread.hidden = hidden;
  }

  /** Something new in a channel: a dot on it when you're elsewhere or folded. */
  notify(name) {
    if (name === this.channel && !this.folded) return;
    const dot = this.button(name)?.querySelector?.('.dock-dot');
    if (dot) dot.hidden = false;
    for (const unread of this.unreads) unread.hidden = false;
  }

  /** A game started or stopped running: Table talk comes forward for it, and Chat comes back after. */
  live(running) {
    if (running) this.setChannel('table');
  }

  /** A talk-through opened or was put away. */
  talk(open) {
    const button = this.button('talk');
    if (button) button.hidden = !open;
    if (open) { this.setChannel('talk', { focus: true }); if (this.folded) this.setFolded(false); }
    else if (this.channel === 'talk') this.setChannel(this.before === 'talk' ? 'chat' : this.before);
  }
}
