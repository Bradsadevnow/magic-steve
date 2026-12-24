// The harness report in the Laboratory (2026-12-23, step C). What the recorded games say is wrong with the harness:
// four glowing buckets, every chance to act and how it was used, mechanics against the previous environment, problem
// cards an engineer can pick up, and a review queue where Brad confirms or overturns each label. Labels are saved by
// POST /api/magic/harness/review; a laptop run comes in by its zip (POST /api/magic/harness/import).

const BUCKETS = [
  { id: 'observation', label: 'Observation', glyph: '👁', tone: 'teal', blurb: "Couldn't see or read it" },
  { id: 'execution', label: 'Execution', glyph: '⚙', tone: 'gold', blurb: "Meant it, couldn't do it" },
  { id: 'reasoning', label: 'Reasoning', glyph: '🧠', tone: 'pink', blurb: 'Had the facts, chose poorly' },
  { id: 'runtime', label: 'Runtime', glyph: '⚡', tone: 'violet', blurb: 'The machinery failed' },
];
const STATUS = [
  { id: 'used', label: 'Used' },
  { id: 'strategic', label: 'Strategic' },
  { id: 'unclassifiable', label: 'Unclear' },
  { id: 'suspected', label: 'Suspected' },
  { id: 'confirmed', label: 'Confirmed' },
];
const KIND = { cast_main: '✨ Castable spell in his main phase', land_drop: '🌱 Land drop' };
const VERDICT = { confirmed: '✓ Confirmed', strategic: '♟ Strategic', not_a_failure: '✗ Not a failure' };
const pct = r => (r == null ? '—' : `${Math.round(r * 100)}%`);

function h(doc, tag, attrs = {}, ...kids) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'style') node.style.cssText = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(typeof kid === 'string' ? doc.createTextNode(kid) : kid);
  return node;
}

export class HarnessLab {
  constructor(document, { fetchJson = (url, options) => fetch(url, options).then(r => r.json()), onInspect = null } = {}) {
    this.document = document;
    this.fetchJson = fetchJson;
    this.onInspect = onInspect;
    const get = id => document.getElementById(id);
    this.root = get('harness-lab');
    this.envSelect = get('harness-env');
    this.sourceSelect = get('harness-source');
    this.refreshBtn = get('harness-refresh');
    this.importInput = get('harness-import');
    this.status = get('harness-status');
    this.body = get('harness-body');
    this.filter = 'open';
    this.report = null;
    if (!this.root) return;
    this.envSelect?.addEventListener('change', () => void this.load({ fresh: false }));
    this.sourceSelect?.addEventListener('change', () => void this.load({ fresh: false }));
    this.refreshBtn?.addEventListener('click', () => void this.load({ fresh: true }));
    this.importInput?.addEventListener('change', () => void this.importZip(this.importInput.files?.[0]));
  }

  setStatus(text, tone = '') {
    if (!this.status) return;
    this.status.textContent = text;
    this.status.dataset.tone = tone;
  }

  async load({ fresh = false } = {}) {
    if (!this.root || this.loading) return;
    this.loading = true;
    this.root.classList.add('is-loading');
    this.setStatus('Reading the games… ✦');
    const params = new URLSearchParams();
    if (this.envSelect?.value) params.set('env', this.envSelect.value);
    if (this.sourceSelect?.value && this.sourceSelect.value !== 'all') params.set('source', this.sourceSelect.value);
    if (fresh) params.set('fresh', '1');
    try {
      const data = await this.fetchJson(`/api/magic/harness?${params}`);
      if (!data?.ok) throw new Error(data?.error || 'The report could not be made.');
      this.report = data.report;
      this.render();
      const s = this.report.scope;
      this.setStatus(this.report.empty ? 'No games here yet.' : `${s.games} games · ${s.decisions.toLocaleString()} decisions · environment ${s.envs.join(', ')} · ${this.report.reviewed} labelled by you`);
    } catch (error) {
      this.setStatus(error.message, 'bad');
    } finally {
      this.loading = false;
      this.root.classList.remove('is-loading');
    }
  }

  async importZip(file) {
    if (!file) return;
    this.setStatus(`Bringing in ${file.name}…`);
    try {
      const data = await this.fetchJson('/api/magic/harness/import', { method: 'POST', headers: { 'Content-Type': 'application/zip', 'X-File-Name': file.name }, body: file });
      if (!data?.ok) throw new Error(data?.error || 'That zip could not be imported.');
      this.importInput.value = '';
      if (this.sourceSelect) this.sourceSelect.value = 'all';
      await this.load({ fresh: true });
      this.setStatus(`Imported ${data.name}: ${data.games} games, ${data.added} new ✦`, 'good');
    } catch (error) {
      this.setStatus(error.message, 'bad');
    }
  }

  async label(item, verdict) {
    const next = item.review?.verdict === verdict ? null : verdict;
    try {
      const data = await this.fetchJson('/api/magic/harness/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: item.key, verdict: next }) });
      if (!data?.ok) throw new Error(data?.error || 'The label was not saved.');
      this.report.reviewed += Number(Boolean(data.review)) - Number(Boolean(item.review));
      item.review = data.review;
      this.renderQueue();
      this.setStatus(next ? `Labelled ${item.ref} ${VERDICT[next]}. Refresh to recount.` : `Cleared the label on ${item.ref}.`, 'good');
    } catch (error) {
      this.setStatus(error.message, 'bad');
    }
  }

  renderEnvChoices() {
    const sel = this.envSelect;
    if (!sel || !this.report?.available) return;
    const keep = sel.value;
    const avail = [...this.report.available].reverse();
    const opts = [['', 'Latest two'], ...avail.map(e => [String(e), `Environment ${e}`]), ...(avail.length > 1 ? [[avail.slice().reverse().join(','), 'Every environment']] : [])];
    sel.replaceChildren(...opts.map(([v, t]) => h(this.document, 'option', { value: v, text: t })));
    sel.value = opts.some(([v]) => v === keep) ? keep : '';
  }

  render() {
    const d = this.document;
    const r = this.report;
    this.renderEnvChoices();
    if (r.empty) {
      this.body.replaceChildren(h(d, 'p', { class: 'hr-empty', text: 'No recorded games match. Play a run, or bring one in from the laptop with “Import a run zip”.' }));
      return;
    }
    this.queueBox = h(d, 'div', { class: 'hr-queue-list' });
    this.body.replaceChildren(
      this.renderBuckets(),
      h(d, 'div', { class: 'hr-split' }, this.renderLedger(), this.renderMechanics()),
      this.renderProblems(),
      this.renderQueueShell(),
    );
    this.renderQueue();
  }

  renderBuckets() {
    const d = this.document;
    const b = this.report.buckets;
    const tiles = BUCKETS.map(k => {
      const v = b[k.id];
      return h(d, 'article', { class: `stats-tile stats-tile--${k.tone} hr-bucket`, title: k.blurb },
        h(d, 'span', { class: 'stats-tile-glyph', 'aria-hidden': 'true', text: k.glyph }),
        h(d, 'span', { class: 'stats-tile-value', text: String(v.incidents + v.suspected_opportunities) }),
        h(d, 'span', { class: 'stats-tile-label', text: k.label }),
        h(d, 'span', { class: 'stats-tile-sub', text: `${v.incidents} incidents (${v.occurrences} tries) · ${v.suspected_opportunities} missed chances · ${v.confirmed} confirmed` }),
        h(d, 'span', { class: 'hr-bucket-blurb', text: k.blurb }));
    });
    const un = b.unbucketed;
    return h(d, 'section', { class: 'hr-buckets', 'aria-label': 'Buckets' }, ...tiles,
      un && (un.incidents || un.suspected_opportunities) ? h(d, 'p', { class: 'subtext hr-unbucketed', text: `Unbucketed (no rule matched yet): ${un.incidents} incidents, ${un.occurrences} tries.` }) : null);
  }

  renderLedger() {
    const d = this.document;
    const rows = Object.entries(this.report.ledger).map(([kind, v]) => {
      const bar = h(d, 'div', { class: 'hr-stack', role: 'img', 'aria-label': STATUS.map(s => `${s.label} ${v[s.id]}`).join(', ') },
        ...STATUS.filter(s => v[s.id]).map(s => h(d, 'span', { class: `hr-seg hr-seg--${s.id}`, style: `flex:${v[s.id]}`, title: `${s.label}: ${v[s.id]}` })));
      return h(d, 'div', { class: 'hr-ledger-row' },
        h(d, 'div', { class: 'hr-ledger-head' }, h(d, 'strong', { text: KIND[kind] ?? kind }), h(d, 'span', { class: 'subtext', text: `${v.observed} chances` })),
        bar,
        h(d, 'div', { class: 'hr-legend' }, ...STATUS.map(s => h(d, 'span', { class: `hr-key hr-key--${s.id}` }, h(d, 'i'), `${s.label} ${v[s.id]}`))));
    });
    const st = this.report.stats;
    return h(d, 'section', { class: 'card stats-card hr-ledger' },
      h(d, 'h3', { text: '🎯 Chances to act' }),
      h(d, 'p', { class: 'subtext', text: 'Every chance counted once. A pass is suspected only when his reason claims no mana while the cast was offered, or the runtime passed for him.' }),
      ...rows,
      h(d, 'p', { class: 'hr-stat-line' },
        `${st.turns_ending_with_untapped_lands} of ${st.turns} turns ended with lands untapped (mean ${st.mean_untapped_lands_at_turn_end?.toFixed(1) ?? '—'}) · attacked in ${st.attacked} of ${st.attack_steps} attack steps · ${st.mulligans} mulligans`),
      h(d, 'p', { class: 'subtext', text: 'Statistics, never failures by themselves.' }));
  }

  renderMechanics() {
    const d = this.document;
    const list = this.report.mechanics.slice(0, 14);
    const max = Math.max(0.01, ...list.map(m => m.rate ?? 0), ...list.map(m => m.previous?.rate ?? 0));
    return h(d, 'section', { class: 'card stats-card hr-mechanics' },
      h(d, 'h3', { text: `🧩 Mechanics · environment ${this.report.scope.latest_env ?? '—'}` }),
      h(d, 'p', { class: 'subtext', text: 'Problems per decision that offered it. The faint bar is the previous environment.' }),
      list.length ? h(d, 'ol', { class: 'hr-mech-list' }, ...list.map(m => {
        const delta = m.previous?.rate == null || m.rate == null ? null : m.rate - m.previous.rate;
        return h(d, 'li', { class: 'hr-mech' },
          h(d, 'span', { class: 'hr-mech-name', text: m.mechanic }),
          h(d, 'span', { class: 'hr-mech-bars' },
            m.previous?.rate != null ? h(d, 'i', { class: 'hr-mech-prev', style: `width:${(m.previous.rate / max) * 100}%` }) : null,
            h(d, 'i', { class: 'hr-mech-now', style: `width:${((m.rate ?? 0) / max) * 100}%` })),
          h(d, 'span', { class: 'hr-mech-rate', title: `${m.incidents} incidents, ${m.failed_opportunities} missed chances, ${m.exposures} decisions` }, pct(m.rate),
            delta == null ? h(d, 'small', { class: 'subtext', text: ' new' }) : h(d, 'small', { class: delta > 0 ? 'hr-up' : 'hr-down', text: ` ${delta > 0 ? '▲' : '▼'}${Math.abs(Math.round(delta * 100))}` })));
      })) : h(d, 'p', { class: 'subtext', text: 'Nothing recurring yet.' }));
  }

  renderProblems() {
    const d = this.document;
    const cards = this.report.problems.slice(0, 12).map((p, i) => {
      const f = p.frequency;
      const bucket = BUCKETS.find(b => b.id === p.bucket);
      const trend = f.latest?.rate != null && f.previous?.rate != null ? (f.latest.rate > f.previous.rate ? 'hr-up' : 'hr-down') : '';
      const examples = p.examples.slice(0, 3).map(e => h(d, 'div', { class: 'hr-example' },
        h(d, 'div', { class: 'hr-example-head' },
          h(d, 'code', { text: e.ref }), h(d, 'span', { class: 'subtext', text: ` env ${e.env}${e.source && e.source !== 'local' ? ` · ${e.source.replace('import:', 'laptop: ')}` : ''}${e.prompt_had_fact ? ` · prompt had the fact: ${e.prompt_had_fact}` : ''}` }),
          this.onInspect && e.source === 'local' ? h(d, 'button', { type: 'button', class: 'btn sm quiet', text: 'Inspect', onclick: () => this.onInspect(e.ref.split('#')[0], Number(e.ref.split('#')[1])) }) : null,
          h(d, 'button', { type: 'button', class: 'btn sm quiet', text: 'Copy replay', title: e.replay, onclick: ev => this.copy(e.replay, ev.currentTarget) })),
        h(d, 'dl', { class: 'hr-symptom' }, ...Object.entries(e.symptom ?? {}).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))
          .flatMap(([k, v]) => [h(d, 'dt', { text: k }), h(d, 'dd', { text: Array.isArray(v) ? v.join(', ') : String(v) })])),
        e.state ? h(d, 'p', { class: 'hr-state', text: `True state: life ${e.state.life ?? '—'} · untapped ${e.state.untapped_lands.join(', ') || 'none'} · hand ${e.state.hand.join(', ') || '—'}` }) : null,
        e.excerpt?.length ? h(d, 'pre', { class: 'hr-excerpt', text: e.excerpt.join('\n') }) : null));
      return h(d, 'details', { class: `hr-problem hr-problem--${p.bucket}`, open: i === 0 },
        h(d, 'summary', {},
          h(d, 'span', { class: 'hr-chip', text: `${bucket?.glyph ?? '?'} ${bucket?.label ?? 'Unbucketed'}` }),
          h(d, 'strong', { class: 'hr-problem-title', text: p.title }),
          h(d, 'span', { class: `hr-problem-rate ${trend}`, text: f.latest ? `${f.latest.count} in env ${f.latest.env} (${pct(f.latest.rate)})${f.previous ? ` · was ${pct(f.previous.rate)}` : ''}` : '' })),
        h(d, 'div', { class: 'hr-problem-body' },
          h(d, 'p', {}, h(d, 'b', { text: 'Frequency: ' }), `${f.incidents} incidents, ${f.occurrences} tries, ${f.confirmed} confirmed, in ${f.games} games and ${f.runs} runs.`),
          h(d, 'p', {}, h(d, 'b', { text: 'Suspected cause: ' }), p.causes.map(c => `${c.cause} — ${c.evidence}`).join(' / ')),
          h(d, 'p', {}, h(d, 'b', { text: 'Mechanics: ' }), p.mechanics.map(m => `${m.mechanic} (${m.count})`).join(', ') || '—'),
          h(d, 'p', { class: 'subtext' }, `Seen under env ${p.versions.envs.join(', ')} · ${p.versions.models.map(m => m.replace(/^.*\//u, '')).join(', ')}`),
          ...examples));
    });
    return h(d, 'section', { class: 'hr-problems' }, h(d, 'h3', { text: '🛠 Problems, for whoever fixes them' }), ...cards);
  }

  renderQueueShell() {
    const d = this.document;
    const tabs = [['open', 'To review'], ['labelled', 'Labelled'], ['all', 'Everything']];
    this.queueTabs = h(d, 'div', { class: 'hr-tabs', role: 'tablist' }, ...tabs.map(([id, text]) => h(d, 'button', {
      type: 'button', role: 'tab', class: 'hr-tab', 'aria-selected': String(this.filter === id), text,
      onclick: () => { this.filter = id; this.renderQueue(); },
    })));
    return h(d, 'section', { class: 'card stats-card hr-queue' },
      h(d, 'h3', { text: '🔎 Your review' }),
      h(d, 'p', { class: 'subtext', text: 'A rule only ever suspects. Your label makes it confirmed, strategic, or not a failure, and every count follows it.' }),
      this.queueTabs, this.queueBox);
  }

  renderQueue() {
    const d = this.document;
    if (!this.queueBox) return;
    for (const tab of this.queueTabs.children) tab.setAttribute('aria-selected', String(tab.textContent === { open: 'To review', labelled: 'Labelled', all: 'Everything' }[this.filter]));
    const items = this.report.queue.filter(i => (this.filter === 'all' ? true : this.filter === 'labelled' ? Boolean(i.review) : !i.review && i.status !== 'strategic'));
    if (!items.length) {
      this.queueBox.replaceChildren(h(d, 'p', { class: 'hr-empty', text: this.filter === 'labelled' ? 'Nothing labelled yet.' : 'All caught up ✦' }));
      return;
    }
    this.queueBox.replaceChildren(...items.slice(0, 80).map(item => {
      const bucket = BUCKETS.find(b => b.id === item.bucket);
      return h(d, 'article', { class: `hr-item${item.review ? ' is-labelled' : ''}` },
        h(d, 'div', { class: 'hr-item-head' },
          h(d, 'span', { class: `hr-status hr-status--${item.review?.verdict ?? item.status}`, text: item.review ? VERDICT[item.review.verdict] : item.status }),
          h(d, 'strong', { text: item.title }),
          h(d, 'span', { class: 'subtext', text: ` T${item.turn ?? '?'} · ${item.ref}${bucket ? ` · ${bucket.glyph} ${bucket.label}` : ''}${item.source !== 'local' ? ' · laptop' : ''}` })),
        item.said ? h(d, 'p', { class: 'hr-said' }, h(d, 'span', { class: 'subtext', text: 'He said: ' }), `“${item.said}”`) : null,
        item.harness ? h(d, 'p', { class: 'hr-harness' }, h(d, 'span', { class: 'subtext', text: 'Harness: ' }), item.harness) : null,
        item.state ? h(d, 'p', { class: 'hr-state', text: `Untapped: ${item.state.untapped_lands.join(', ') || 'none'}${item.prompt_had_fact ? ` · prompt had the fact: ${item.prompt_had_fact}` : ''}${item.cause ? ` · reading: ${item.cause}` : ''}` }) : null,
        h(d, 'div', { class: 'hr-verdicts' },
          ...Object.entries(VERDICT).map(([v, text]) => h(d, 'button', {
            type: 'button', class: `hr-verdict hr-verdict--${v}`, 'aria-pressed': String(item.review?.verdict === v), text,
            onclick: () => void this.label(item, v),
          })),
          this.onInspect && item.source === 'local' ? h(d, 'button', { type: 'button', class: 'btn sm quiet', text: 'Inspect', onclick: () => this.onInspect(item.game, item.n) }) : null));
    }), items.length > 80 ? h(d, 'p', { class: 'subtext', text: `Showing 80 of ${items.length}.` }) : '');
  }

  async copy(text, button) {
    try {
      await globalThis.navigator?.clipboard?.writeText(text);
      const was = button.textContent;
      button.textContent = 'Copied ✦';
      setTimeout(() => { button.textContent = was; }, 1400);
    } catch {
      this.setStatus(text);
    }
  }
}
