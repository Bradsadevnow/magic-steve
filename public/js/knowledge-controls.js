/**
 * Steve's Knowledge Library & Inspector (Phase 2).
 * Domain-agnostic semantic knowledge browser: renders any registered domain's buckets,
 * topics (Unpopulated vs populated), standing badges, revision history, and application stats.
 */
import { burstFrom } from './sparkle.js';

export class KnowledgeControls {
  constructor(document) {
    this.doc = document;
    this.root = document.getElementById('knowledge-panel');
    if (!this.root) return;
    this.domainSelect = document.getElementById('knowledge-domain');
    this.summaryEl = document.getElementById('knowledge-summary');
    this.treeEl = document.getElementById('knowledge-tree');
    this.inspectorEl = document.getElementById('knowledge-inspector');
    this.domainId = 'mtg';
    this.tree = null;
    this.selectedId = null;

    this.domainSelect?.addEventListener('change', () => {
      this.domainId = this.domainSelect.value;
      this.selectedId = null;
      void this.refresh();
    });
    void this.refresh();
  }

  el(tag, cls, text) {
    const node = this.doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  async refresh() {
    if (!this.root) return;
    const res = await fetch(`/api/knowledge?domain=${encodeURIComponent(this.domainId)}`).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!data?.ok) return;
    this.renderDomains(data.domains || []);
    this.tree = data.tree;
    this.renderTree();
    if (this.selectedId) void this.selectNode(this.selectedId);
    else this.renderEmptyInspector();
  }

  renderDomains(domains) {
    if (!this.domainSelect) return;
    this.domainSelect.replaceChildren();
    for (const d of domains) {
      const opt = this.el('option', null, d.label);
      opt.value = d.id;
      this.domainSelect.append(opt);
    }
    if (domains.some((d) => d.id === this.domainId)) this.domainSelect.value = this.domainId;
  }

  renderTree() {
    if (!this.treeEl) return;
    this.treeEl.replaceChildren();
    const t = this.tree;
    if (!t) {
      this.treeEl.append(this.el('p', 'subtext', 'No knowledge domains registered yet.'));
      return;
    }
    const gaps = (t.nodes || []).filter((n) => n.standing === 'gap').length;
    if (this.summaryEl) {
      this.summaryEl.textContent = `${t.total_nodes} principle${t.total_nodes === 1 ? '' : 's'}${gaps ? ` · ${gaps} gap${gaps === 1 ? '' : 's'}` : ''} · ${t.buckets.length} buckets`;
    }
    for (const bucket of t.buckets) {
      const card = this.el('section', 'card knowledge-bucket');
      const head = this.el('div', 'knowledge-bucket-head');
      head.append(
        this.el('h3', null, bucket.label),
        this.el('span', 'pill knowledge-count-pill', `${bucket.count} / ${bucket.topics.length} topics`),
      );
      card.append(head);
      const list = this.el('ul', 'knowledge-topic-list');
      for (const topic of bucket.topics) {
        if (topic.unpopulated) {
          const item = this.el('li', 'knowledge-topic is-empty');
          item.append(
            this.el('span', 'knowledge-topic-name', topic.label),
            this.el('span', 'knowledge-empty-pill', 'Unpopulated'),
          );
          list.append(item);
        } else {
          for (const node of topic.nodes) {
            const item = this.el('li', `knowledge-topic is-populated${this.selectedId === node.id ? ' is-selected' : ''}`);
            const btn = this.el('button', 'knowledge-topic-btn');
            btn.type = 'button';
            btn.append(
              this.el('span', 'knowledge-topic-name', node.title || topic.label),
              this.el('span', `knowledge-standing standing-${node.standing}`, node.standing),
              this.el('span', 'knowledge-rev-pill', `r${node.revision}`),
            );
            btn.addEventListener('click', () => void this.selectNode(node.id));
            item.append(btn);
            list.append(item);
          }
        }
      }
      card.append(list);
      this.treeEl.append(card);
    }
  }

  renderEmptyInspector() {
    if (!this.inspectorEl) return;
    this.inspectorEl.replaceChildren();
    const box = this.el('div', 'card knowledge-inspector-card is-empty');
    box.append(
      this.el('h3', null, 'Knowledge Inspector ✦'),
      this.el('p', 'subtext', 'Steve’s domain knowledge starts intentionally empty. As he plays, gets coached, and sleeps, his maintained principles, exceptions, contradictions, and learning gaps will appear here.'),
    );
    this.inspectorEl.append(box);
  }

  async selectNode(id) {
    this.selectedId = id;
    this.renderTree();
    const res = await fetch(`/api/knowledge/nodes/${encodeURIComponent(id)}`).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!data?.ok || !data.node) { this.renderEmptyInspector(); return; }
    this.renderInspector(data.node);
  }

  renderInspector(node) {
    if (!this.inspectorEl) return;
    this.inspectorEl.replaceChildren();
    const card = this.el('article', 'card knowledge-inspector-card');

    const crumb = this.el('div', 'knowledge-crumb');
    crumb.append(
      this.el('span', 'subtext', `${node.domain.toUpperCase()} / ${node.buckets.join(', ') || 'General'} / ${node.topic}`),
      this.el('span', `knowledge-standing standing-${node.standing}`, node.standing),
    );
    card.append(crumb, this.el('h3', 'knowledge-node-title', node.title), this.el('p', 'knowledge-principle', node.principle));

    if (node.reasoning) {
      card.append(this.el('h4', 'knowledge-subhead', 'Reasoning'), this.el('p', 'knowledge-copy', node.reasoning));
    }
    if (node.conditions) {
      card.append(this.el('h4', 'knowledge-subhead', 'Applies when'), this.el('p', 'knowledge-copy', node.conditions));
    }
    if (node.exceptions?.length) {
      card.append(this.el('h4', 'knowledge-subhead', 'Exceptions'));
      const exList = this.el('ul', 'knowledge-exceptions');
      for (const ex of node.exceptions) exList.append(this.el('li', null, ex));
      card.append(exList);
    }

    const stats = this.el('div', 'knowledge-metrics');
    const tr = node.track_record || {};
    const metric = (label, value) => {
      const m = this.el('div', 'knowledge-metric');
      m.append(this.el('span', 'subtext', label), this.el('strong', null, String(value)));
      return m;
    };
    stats.append(
      metric('Revision', `#${node.revision}`),
      metric('Applications', `${tr.applied ?? 0} (${tr.retrieved ?? 0} retrieved)`),
      metric('Adherence', tr.adherence_pct != null ? `${tr.adherence_pct}%` : '—'),
    );
    card.append(stats);

    // Transfer (M-17): the decks its evidence came from, the deck memories it generalizes, and the situations behind it.
    const refs = (node.evidence_refs || []).filter((r) => r && typeof r === 'object');
    const decks = [...new Set(refs.filter((r) => r.deck).map((r) => r.deck))];
    const examples = refs.filter((r) => /^memory:\d+$/u.test(String(r.ref)) && r.stance !== 'contradictory');
    const tags = new Map();
    for (const r of refs) for (const t of r.situation?.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
    if (decks.length || examples.length || tags.size) {
      const transfer = this.el('div', 'knowledge-transfer');
      transfer.append(this.el('h4', 'knowledge-subhead', decks.length >= 2 ? `✨ Transfers · seen with ${decks.length} decks` : decks.length ? 'One deck so far · a hypothesis until a second deck or Brad backs it' : 'Where it came from'));
      const pills = this.el('p', 'knowledge-transfer-pills');
      for (const d of decks) pills.append(this.el('span', 'knowledge-deck-pill', d.replace(/^(workshop:[0-9a-f]{8})[0-9a-f-]*$/u, '$1').replace(/^stock:/u, '')));
      for (const r of examples) pills.append(this.el('span', 'knowledge-example-pill', `example ${r.ref.replace('memory:', '#')}`));
      if (pills.childElementCount) transfer.append(pills);
      if (tags.size) {
        const sit = this.el('p', 'knowledge-transfer-pills');
        for (const [t, c] of [...tags].sort((a, b) => b[1] - a[1]).slice(0, 8)) sit.append(this.el('span', 'knowledge-situation-pill', `${t.replace(/_/gu, ' ')} ×${c}`));
        transfer.append(this.el('p', 'subtext', 'Situations its decisions happened in:'), sit);
      }
      card.append(transfer);
    }

    const evDet = this.el('details', 'knowledge-details');
    evDet.append(this.el('summary', null, `Supporting & contradictory evidence (${node.evidence_refs?.length || 0})`));
    const evList = this.el('ul', 'knowledge-ev-list');
    for (const ref of node.evidence_refs || []) {
      const txt = typeof ref === 'string' ? ref : `${ref.stance === 'contradictory' ? '✗ ' : '✓ '}${ref.summary || ref.ref || JSON.stringify(ref)}`;
      evList.append(this.el('li', ref?.stance === 'contradictory' ? 'is-contradictory' : '', txt));
    }
    if (!node.evidence_refs?.length) evList.append(this.el('li', 'subtext', 'No evidence attached.'));
    evDet.append(evList);
    card.append(evDet);

    const revDet = this.el('details', 'knowledge-details');
    revDet.append(this.el('summary', null, `Revision history (${node.revisions?.length || 0})`));
    const revList = this.el('ol', 'knowledge-rev-list');
    for (const rev of [...(node.revisions || [])].reverse()) {
      const li = this.el('li', 'knowledge-rev-item');
      const head = this.el('div', 'knowledge-rev-head');
      head.append(this.el('strong', null, `r${rev.revision} · ${rev.op}`), this.el('span', 'subtext', `${rev.source} · ${rev.created_at.slice(0, 10)}`));
      if (rev.revision < node.revision) {
        const revertBtn = this.el('button', 'btn sm quiet', '↺ Revert here');
        revertBtn.type = 'button';
        revertBtn.addEventListener('click', (event) => void this.revertTo(node.id, rev.revision, event.currentTarget));
        head.append(revertBtn);
      }
      li.append(head, this.el('p', 'knowledge-rev-reason', rev.reason));
      revList.append(li);
    }
    revDet.append(revList);
    card.append(revDet);

    this.inspectorEl.append(card);
  }

  async revertTo(nodeId, targetRevision, btn) {
    const res = await fetch('/api/knowledge/op', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'revert', node_id: nodeId, target_revision: targetRevision, reason: `Reverted to revision ${targetRevision} from Knowledge Inspector`, source: 'operator' }),
    });
    const data = await res.json().catch(() => null);
    if (data?.ok) {
      if (btn) burstFrom(btn);
      await this.refresh();
    }
  }
}
