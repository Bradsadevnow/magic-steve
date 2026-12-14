// Snapshots in the cockpit: save one, see what each holds, restore or delete it.
const endpoint = '/api/memory/snapshots';
const SHOWN = 5;
const CONFIRM_MS = 4000;

const plural = (count, word, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || 'Snapshots are unavailable.');
  return data;
}

/** A snapshot's label in words, and whether Steve took it on his own. */
export function describeSnapshot(snapshot) {
  const label = String(snapshot?.label || 'manual');
  if (label === 'before-consolidation') return { title: 'Before a consolidation run', kind: 'consolidation' };
  if (label.startsWith('before-restore-of-')) {
    const of = snapshotTime(label.slice('before-restore-of-'.length));
    return { title: of ? `Before restoring the snapshot from ${of}` : 'Before a restore', kind: 'restore' };
  }
  const words = label.replace(/[-_]+/gu, ' ').trim() || 'manual';
  return { title: words[0].toUpperCase() + words.slice(1), kind: 'manual' };
}

/** "2026-12-05T19-59-32-602Z-label" → a readable time, or '' if the name has none. */
export function snapshotTime(name) {
  const match = String(name || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/u);
  if (!match) return '';
  const date = new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Counts worth showing, as short phrases. */
export function snapshotCounts(counts = {}) {
  return [
    counts.memories != null && plural(counts.memories, 'memory', 'memories'),
    counts.pendingSuggestions ? `${counts.pendingSuggestions} waiting` : null,
    counts.links != null && plural(counts.links, 'link'),
    counts.conversations != null && plural(counts.conversations, 'conversation'),
    counts.dreams != null && plural(counts.dreams, 'dream'),
  ].filter(Boolean);
}

export class SnapshotsPanel {
  constructor(document, { onRestored = () => {} } = {}) {
    this.document = document;
    this.onRestored = onRestored;
    const get = id => document.getElementById(id);
    this.list = get('snapshot-list');
    this.count = get('snapshot-count');
    this.form = get('snapshot-form');
    this.label = get('snapshot-label');
    this.save = get('snapshot-save');
    this.more = get('snapshot-more');
    this.status = get('snapshot-status');
    this.snapshots = [];
    this.scope = { deckId: null, branch: 'main' };
    this.expanded = false;
    this.armed = null; // { name, action }
    this.form.addEventListener('submit', event => { event.preventDefault(); this.take(); });
    this.more.addEventListener('click', () => { this.expanded = !this.expanded; this.render(); });
  }

  setScope({ deckId = null, branch = 'main' } = {}) {
    this.scope = { deckId: deckId || null, branch: branch || 'main' };
    this.armed = null;
    this.expanded = false;
    this.snapshots = [];
    if (this.status) this.status.textContent = '';
    this.render();
  }

  setVisible(visible) {
    if (visible) this.load();
  }

  async load() {
    try {
      if (this.scope.deckId) {
        const data = await request(`/api/commander/memory/${encodeURIComponent(this.scope.deckId)}?branch=${encodeURIComponent(this.scope.branch || 'main')}`);
        this.snapshots = (data.revisions || []).map(r => {
          const reason = String(r.reason || '');
          const manual = reason.startsWith('snapshot:');
          return {
            name: `r${r.revision}`,
            revision: r.revision,
            kind: manual ? 'manual' : 'auto',
            label: manual ? `r${r.revision} · ${reason.slice('snapshot:'.length)}` : `r${r.revision} · ${reason || 'revision'}`,
            createdAt: r.createdAt,
            counts: { memories: r.memories },
            deckScoped: true,
          };
        });
      } else {
        this.snapshots = (await request(endpoint)).snapshots;
      }
      this.render();
    } catch (error) {
      this.status.textContent = error.message;
    }
  }

  render() {
    const { snapshots } = this;
    this.count.hidden = !snapshots.length;
    this.count.textContent = `${snapshots.length} saved`;
    this.save.disabled = Boolean(this.busy);
    this.list.innerHTML = '';
    if (!snapshots.length) {
      const empty = this.document.createElement('li');
      empty.className = 'snapshot-empty cute-empty';
      empty.textContent = 'No snapshots yet. Steve saves one before every consolidation run, or save one now.';
      this.list.append(empty);
    }
    const shown = this.expanded ? snapshots : snapshots.slice(0, SHOWN);
    shown.forEach((snapshot, index) => this.list.append(this.row(snapshot, index === 0)));
    this.more.hidden = snapshots.length <= SHOWN;
    this.more.textContent = this.expanded ? 'Show fewer' : `Show all ${snapshots.length}`;
  }

  row(snapshot, newest) {
    const doc = this.document;
    const { title, kind } = describeSnapshot(snapshot);
    const item = doc.createElement('li');
    item.className = 'snapshot-row';
    item.dataset.kind = kind;
    if (newest) item.dataset.newest = 'true';

    const text = doc.createElement('div');
    text.className = 'snapshot-text';
    const head = doc.createElement('div');
    head.className = 'snapshot-title';
    head.textContent = title;
    if (kind !== 'manual') {
      const tag = doc.createElement('span');
      tag.className = 'snapshot-tag';
      tag.textContent = 'auto';
      tag.title = 'Steve saved this one on his own.';
      head.append(tag);
    }
    const meta = doc.createElement('div');
    meta.className = 'snapshot-meta';
    meta.textContent = new Date(snapshot.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    meta.title = snapshot.name;
    const chips = doc.createElement('ul');
    chips.className = 'snapshot-counts';
    for (const phrase of snapshotCounts(snapshot.counts)) {
      const chip = doc.createElement('li');
      chip.textContent = phrase;
      chips.append(chip);
    }
    text.append(head, meta, chips);

    const actions = doc.createElement('div');
    actions.className = 'snapshot-actions';
    actions.append(
      this.button(snapshot, 'restore', 'Restore', 'Restore?', snapshot.deckScoped
        ? 'Restore this deck branch to this revision. A new forward revision is recorded so history is preserved.'
        : 'Put Steve’s memory back to this snapshot. What’s there now is saved first, so you can undo it.'),
    );
    if (!snapshot.deckScoped) {
      actions.append(this.button(snapshot, 'delete', 'Delete', 'Delete?', 'Delete this snapshot for good.'));
    }
    item.append(text, actions);
    return item;
  }

  button(snapshot, action, label, confirmLabel, title) {
    const button = this.document.createElement('button');
    button.type = 'button';
    const armed = this.armed?.name === snapshot.name && this.armed.action === action;
    button.className = `btn sm ${action === 'restore' ? 'snapshot-restore' : 'quiet snapshot-delete'}`;
    button.dataset.armed = armed ? 'true' : 'false';
    button.textContent = armed ? confirmLabel : label;
    button.title = armed ? 'Click again to confirm.' : title;
    button.disabled = Boolean(this.busy);
    button.addEventListener('click', () => {
      if (!armed) return this.arm(snapshot.name, action);
      this.armed = null;
      return action === 'restore' ? this.restore(snapshot) : this.remove(snapshot);
    });
    return button;
  }

  arm(name, action) {
    clearTimeout(this.armTimer);
    this.armed = { name, action };
    this.render();
    this.armTimer = setTimeout(() => { this.armed = null; this.render(); }, CONFIRM_MS);
  }

  async act(work) {
    if (this.busy) return;
    this.busy = true;
    clearTimeout(this.armTimer);
    this.render();
    try {
      await work();
    } catch (error) {
      this.status.textContent = error.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  take() {
    return this.act(async () => {
      if (this.scope.deckId) {
        const label = this.label.value;
        const res = await request(`/api/commander/memory/${encodeURIComponent(this.scope.deckId)}/snapshot`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ branch: this.scope.branch || 'main', label }),
        });
        this.label.value = '';
        await this.load();
        this.status.textContent = `Saved deck snapshot r${res.snapshot}.`;
        return;
      }
      const data = await request(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: this.label.value }),
      });
      this.snapshots = data.snapshots;
      this.label.value = '';
      this.status.textContent = `Saved “${describeSnapshot(data.snapshot).title}”.`;
    });
  }

  restore(snapshot) {
    return this.act(async () => {
      this.status.textContent = 'Restoring…';
      if (this.scope.deckId) {
        const data = await request(`/api/commander/memory/${encodeURIComponent(this.scope.deckId)}/restore`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ branch: this.scope.branch || 'main', revision: snapshot.revision }),
        });
        this.expanded = false;
        await this.load();
        this.status.textContent = `Restored ${snapshot.name} as new revision r${data.restored.revision}.`;
        this.onRestored();
        return;
      }
      const data = await request(`${endpoint}/${encodeURIComponent(snapshot.name)}/restore`, { method: 'POST' });
      this.snapshots = data.snapshots;
      this.expanded = false;
      this.status.textContent = `Restored the snapshot from ${snapshotTime(snapshot.name) || snapshot.name}. What was there before is saved at the top, in case you want it back.`;
      this.onRestored(data.brain);
    });
  }

  remove(snapshot) {
    return this.act(async () => {
      const data = await request(`${endpoint}/${encodeURIComponent(snapshot.name)}`, { method: 'DELETE' });
      this.snapshots = data.snapshots;
      this.status.textContent = 'Snapshot deleted.';
    });
  }
}
