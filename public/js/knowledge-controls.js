/**
 * Steve's Knowledge Library & Inspector (Phase 2).
 * Domain-agnostic semantic knowledge browser: renders any registered domain's buckets,
 * topics (Unpopulated vs populated), standing badges, revision history, and application stats.
 */
import { burstFrom } from './sparkle.js';
import { ARCHETYPE_ORDER, archetypeChip, scopeText, themeChips } from './archetype-chips.js';

export class KnowledgeControls {
  constructor(document) {
    this.doc = document;
    this.root = document.getElementById('knowledge-panel');
    if (!this.root) return;
    this.domainSelect = document.getElementById('knowledge-domain');
    this.summaryEl = document.getElementById('knowledge-summary');
    this.treeEl = document.getElementById('knowledge-tree');
    this.inspectorEl = document.getElementById('knowledge-inspector');
    this.proposalsEl = document.getElementById('knowledge-proposals');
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
    void this.refreshProposals();
  }

  /**
   * Changes to what Steve believes, waiting at the admission boundary (2026-12-22): a new principle, a refinement, an
   * exception, a contest, a promotion. Evidence attaches on its own; these wait for Brad.
   */
  async refreshProposals() {
    if (!this.proposalsEl) return;
    const res = await fetch(`/api/knowledge/proposals?domain=${encodeURIComponent(this.domainId)}`).catch(() => null);
    const data = await res?.json().catch(() => null);
    const proposals = data?.ok ? data.proposals : [];
    this.proposalsEl.hidden = !proposals.length;
    if (!proposals.length) { this.proposalsEl.replaceChildren(); return; }
    const VERB = { establish: '✦ New principle', identify_gap: '◌ Something to learn', refine: '✎ Reword', add_exception: '⑂ Add an exception',
      contest: '⚖ Contest', promote: '★ Promote to supported' };
    const head = this.el('h3', 'knowledge-proposals-title', `Proposed changes · ${proposals.length} waiting for you`);
    const list = this.el('div', 'knowledge-proposal-list');
    for (const p of proposals) {
      const card = this.el('article', `knowledge-proposal knowledge-proposal--${p.op}`);
      card.append(this.el('strong', 'knowledge-proposal-verb', VERB[p.op] ?? p.op));
      if (p.node) card.append(this.el('p', 'knowledge-proposal-node', `${p.node.title} (${p.node.standing}): ${p.node.principle}`));
      const change = p.change ?? {};
      const what = p.op === 'add_exception' ? change.exception : p.op === 'promote' || p.op === 'contest' ? null : [change.title, change.principle].filter(Boolean).join(': ');
      if (what) card.append(this.el('p', 'knowledge-proposal-change', what));
      if (change.conditions) card.append(this.el('p', 'knowledge-proposal-when', `When: ${change.conditions}`));
      if (p.reason) card.append(this.el('p', 'knowledge-proposal-why', p.reason));
      if (change.evidence?.length) {
        const ev = this.el('details', 'knowledge-proposal-evidence');
        ev.append(this.el('summary', null, `${change.evidence.length} piece${change.evidence.length === 1 ? '' : 's'} of evidence${p.game ? ` · ${p.game}` : ''}`));
        for (const e of change.evidence) ev.append(this.el('p', null, `${e.ref}${e.authority ? ` [${e.authority}]` : ''}: ${e.summary}`));
        card.append(ev);
      }
      const row = this.el('div', 'knowledge-proposal-actions');
      const decide = (decision) => async (event) => {
        const target = event.currentTarget;
        row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        const r = await fetch(`/api/knowledge/proposals/${p.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) }).catch(() => null);
        const out = await r?.json().catch(() => null);
        if (out?.ok && decision === 'approved' && out.result?.status === 'approved') burstFrom(target);
        if (out?.ok && out.result?.status === 'stale') this.summaryEl.textContent = `Not applied: ${out.result.why}`;
        else if (!out?.ok) this.summaryEl.textContent = out?.error ?? 'Could not save that decision.';
        await this.refresh();
      };
      const yes = this.el('button', 'btn sm glow', 'Approve');
      const no = this.el('button', 'btn sm quiet', 'Reject');
      yes.type = 'button'; no.type = 'button';
      yes.addEventListener('click', decide('approved'));
      no.addEventListener('click', decide('rejected'));
      row.append(yes, no);
      card.append(row);
      list.append(card);
    }
    this.proposalsEl.replaceChildren(head, list);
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

  /**
   * The library grouped by where each lesson applies (environment 24): a card per archetype of Steve's ("Any" first:
   * the fundamentals), and inside it one group per opponent archetype. Themes, phases and format show on each lesson.
   */
  renderTree() {
    if (!this.treeEl) return;
    this.treeEl.replaceChildren();
    const t = this.tree;
    if (!t) {
      this.treeEl.append(this.el('p', 'subtext', 'No knowledge domains registered yet.'));
      return;
    }
    const nodes = (t.nodes || []).filter((n) => n.standing !== 'superseded');
    const gaps = nodes.filter((n) => n.standing === 'gap').length;
    const key = (list) => (list?.length ? [...list].sort().join('+') : 'any');
    const groups = new Map();
    for (const n of nodes) {
      const as = key(n.scope?.as);
      if (!groups.has(as)) groups.set(as, new Map());
      const against = key(n.scope?.against);
      if (!groups.get(as).has(against)) groups.get(as).set(against, []);
      groups.get(as).get(against).push(n);
    }
    if (this.summaryEl) {
      this.summaryEl.textContent = `${nodes.length} principle${nodes.length === 1 ? '' : 's'}${gaps ? ` · ${gaps} gap${gaps === 1 ? '' : 's'}` : ''} · ${groups.size} archetype group${groups.size === 1 ? '' : 's'}`;
    }
    if (!nodes.length) {
      const empty = this.el('section', 'card knowledge-bucket knowledge-empty-library');
      empty.append(this.el('h3', null, 'A clean library ✦'),
        this.el('p', 'subtext', 'Lessons arrive from reviewed games, each scoped to the archetypes it was learned in: yours, the opponent\'s, or both.'));
      const row = this.el('div', 'arch-tags');
      row.append(...ARCHETYPE_ORDER.map((a) => archetypeChip(this.doc, a)));
      empty.append(row);
      this.treeEl.append(empty);
      return;
    }
    const order = (k) => (k === 'any' ? -1 : ARCHETYPE_ORDER.indexOf(k.split('+')[0]));
    for (const [as, byAgainst] of [...groups].sort((a, b) => order(a[0]) - order(b[0]))) {
      const card = this.el('section', 'card knowledge-bucket');
      const head = this.el('div', 'knowledge-bucket-head');
      const title = this.el('h3', 'knowledge-arch-title');
      if (as === 'any') title.textContent = '✦ Fundamentals · any deck';
      else title.append(...as.split('+').map((a) => archetypeChip(this.doc, a, { prefix: 'As ' })));
      const count = [...byAgainst.values()].reduce((sum, list) => sum + list.length, 0);
      head.append(title, this.el('span', 'pill knowledge-count-pill', `${count} lesson${count === 1 ? '' : 's'}`));
      card.append(head);
      for (const [against, list] of [...byAgainst].sort((a, b) => order(a[0]) - order(b[0]))) {
        const sub = this.el('div', 'knowledge-against');
        const label = this.el('p', 'knowledge-against-head');
        if (against === 'any') label.textContent = 'vs any opponent';
        else label.append(this.el('span', 'subtext', 'vs '), ...against.split('+').map((a) => archetypeChip(this.doc, a)));
        sub.append(label);
        const ul = this.el('ul', 'knowledge-topic-list');
        for (const node of list) {
          const item = this.el('li', `knowledge-topic is-populated${this.selectedId === node.id ? ' is-selected' : ''}`);
          const btn = this.el('button', 'knowledge-topic-btn');
          btn.type = 'button';
          btn.append(
            this.el('span', 'knowledge-topic-name', node.title || node.topic),
            this.el('span', `knowledge-standing standing-${node.standing}`, node.standing),
            this.el('span', 'knowledge-rev-pill', `r${node.revision}`),
          );
          const extra = [...themeChips(this.doc, node.scope?.as_themes, { mark: 'your ' }), ...themeChips(this.doc, node.scope?.against_themes, { mark: 'their ' })];
          if (node.scope?.phases?.length) extra.push(this.el('span', 'theme-chip is-phase', node.scope.phases.join('/').replaceAll('_', ' ')));
          if (node.scope?.format) extra.push(this.el('span', 'theme-chip is-format', node.scope.format));
          if (extra.length) {
            const tags = this.el('span', 'arch-tags is-small');
            tags.append(...extra);
            btn.append(tags);
          }
          btn.addEventListener('click', () => void this.selectNode(node.id));
          item.append(btn);
          ul.append(item);
        }
        sub.append(ul);
        card.append(sub);
      }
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
      this.el('span', 'subtext', `${node.domain.toUpperCase()} / ${scopeText(node.scope)} / ${node.topic}`),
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
