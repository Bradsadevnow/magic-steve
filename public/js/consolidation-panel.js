// Consolidation in the cockpit: start a run, watch its steps, and review the identity it proposes.
const endpoint = '/api/consolidation';
export const CONSOLIDATION_STEPS = [
  ['self', 'Steve’s memories'],
  ['sleep', 'Sorting memories'],
  ['knowledge', 'Domain knowledge'],
  ['identity', 'Identity'],
];

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const when = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || 'Consolidation is unavailable.');
  return data;
}

/** What one finished step did, in a few words. */
export function stepResult(name, result) {
  if (!result) return '';
  if (result.error) return 'Didn’t finish';
  if (result.skipped) return result.skipped.replace(/\.$/u, '');
  if (name === 'self') return result.conversations ? `${plural(result.proposals, 'suggestion')} from ${plural(result.conversations, 'conversation')}` : 'All caught up';
  if (name === 'sleep') return result.summary || 'Left everything as it was';
  if (name === 'links') return `${plural(result.added, 'link')} suggested`;
  if (name === 'knowledge') return result.summary || `${plural(result.applied || 0, 'update')}`;
  if (name === 'dream') return result.title ? `“${result.title}”` : 'Written';
  if (name === 'identity') return result.unchanged ? 'No changes' : 'Update proposed';
  return 'Done';
}

/** Renders identity markdown as the same section cards the identity panel uses. */
export function renderIdentityMarkdown(document, parent, markdown) {
  parent.innerHTML = '';
  let card = null;
  for (const raw of String(markdown || '').split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.match(/^#{1,3}\s+(.+)$/u);
    if (heading || !card) {
      card = document.createElement('div');
      card.className = 'identity-section';
      const title = document.createElement('div');
      title.className = 'identity-section-title';
      title.textContent = heading ? heading[1] : 'Notes';
      card.append(title);
      parent.append(card);
      if (heading) continue;
    }
    const item = document.createElement('div');
    item.className = 'identity-line';
    item.textContent = line.replace(/^[-*]\s+/u, '');
    card.append(item);
  }
}

export class ConsolidationPanel {
  constructor(document, { onFinished = () => {}, onIdentityReviewed = () => {}, onState = () => {} } = {}) {
    this.document = document;
    this.onFinished = onFinished;
    this.onState = onState;
    this.onIdentityReviewed = onIdentityReviewed;
    const get = id => document.getElementById(id);
    this.waiting = get('consolidate-waiting');
    this.steps = get('consolidate-steps');
    this.status = get('consolidate-status');
    this.proposalBox = get('identity-proposal');
    this.proposalChanges = get('identity-proposal-changes');
    this.proposalNotes = get('identity-proposal-notes');
    this.proposalMeta = get('identity-proposal-meta');
    this.approve = get('identity-proposal-approve');
    this.dismiss = get('identity-proposal-dismiss');
    this.state = null;
    this.approve.addEventListener('click', () => this.review('approved'));
    this.dismiss.addEventListener('click', () => this.review('rejected'));
  }

  setVisible(visible) {
    this.visible = visible;
    if (visible) this.load();
    else clearTimeout(this.pollTimer);
  }

  async load() {
    clearTimeout(this.pollTimer);
    try {
      this.setState(await request(endpoint));
    } catch (error) {
      if (this.status) this.status.textContent = error.message;
    }
  }

  setState(state) {
    const previous = this.state;
    this.state = state;
    this.render();
    this.onState(state);
    if (state.running && this.visible) this.pollTimer = setTimeout(() => this.load(), 1500);
    // Also catches a run that finished while the tab was elsewhere.
    const newRun = previous && state.lastRun?.id && state.lastRun.id !== previous.lastRun?.id;
    if (!state.running && (previous?.running || newRun)) this.onFinished(state);
  }

  render() {
    const { running, step, available, lastRun, waiting } = this.state;
    if (this.waiting) {
      const parts = [];
      if (waiting.conversations) parts.push(`${plural(waiting.conversations, 'conversation')} to consolidate`);
      if (waiting.memories) parts.push(`${waiting.memories} new ${waiting.memories === 1 ? 'memory' : 'memories'}`);
      if (waiting.selfBacklog) parts.push(`${plural(waiting.selfBacklog, 'conversation')} to search for Steve`);
      this.waiting.textContent = running ? 'Consolidating memories & knowledge…' : (parts.length ? parts.join(' · ') : 'Runs automatically when you click ✦ Extract memories');
    }
    if (this.steps) {
      const showSteps = running || lastRun;
      this.steps.hidden = !showSteps;
      this.steps.innerHTML = '';
      const order = CONSOLIDATION_STEPS.map(([name]) => name);
      for (const [name, label] of CONSOLIDATION_STEPS) {
        const chip = this.document.createElement('li');
        chip.className = 'consolidate-step';
        const results = running ? {} : lastRun?.steps || {};
        const state = running
          ? (name === step ? 'active' : order.indexOf(name) < order.indexOf(step) ? 'done' : 'waiting')
          : results[name]?.error ? 'error' : results[name]?.skipped ? 'skipped' : results[name] ? 'done' : 'waiting';
        chip.dataset.state = state;
        const title = this.document.createElement('span');
        title.className = 'consolidate-step-label';
        title.textContent = label;
        const detail = this.document.createElement('span');
        detail.className = 'consolidate-step-detail';
        detail.textContent = state === 'active' ? 'Working…' : running ? '' : stepResult(name, results[name]);
        if (results[name]?.error) chip.title = results[name].error;
        chip.append(title, detail);
        this.steps.append(chip);
      }
    }
    if (this.status) {
      this.status.textContent = !available ? 'Configure Steve’s GPT connection to consolidate.'
        : running ? ''
          : lastRun?.status === 'failed' ? `The last run didn’t finish: ${lastRun.error || 'every step failed'}.`
            : lastRun ? `Last run ${when(lastRun.finishedAt || lastRun.startedAt)}${lastRun.steps?.trigger === 'auto' ? ', on its own' : ''}.` : 'Steve hasn’t consolidated yet.';
      if (!running && lastRun?.steps?.snapshot) this.status.textContent += ` Snapshot before it: ${lastRun.steps.snapshot}`;
    }
    this.renderProposal();
  }

  renderProposal() {
    const proposal = this.state.pendingIdentity;
    this.proposalBox.hidden = !proposal;
    if (!proposal) return;
    this.proposalMeta.textContent = `From consolidation run #${proposal.runId} · ${when(proposal.createdAt)}`;
    this.proposalChanges.innerHTML = '';
    for (const change of proposal.changes) {
      const item = this.document.createElement('li');
      item.textContent = change;
      this.proposalChanges.append(item);
    }
    this.proposalChanges.hidden = !proposal.changes.length;
    renderIdentityMarkdown(this.document, this.proposalNotes, proposal.content);
    this.approve.disabled = this.dismiss.disabled = Boolean(this.busy);
  }

  async review(decision) {
    const proposal = this.state?.pendingIdentity;
    if (!proposal || this.busy) return;
    this.busy = true;
    this.renderProposal();
    try {
      const data = await request(`/api/identity-proposals/${proposal.id}/review`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }),
      });
      this.busy = false;
      this.setState(data);
      this.onIdentityReviewed(data.brain);
    } catch (error) {
      this.busy = false;
      if (this.status) this.status.textContent = error.message;
      this.render();
    }
  }
}
