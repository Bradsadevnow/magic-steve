// One editor for live and historical decisions. A held target and its DOM survive Table updates.
const LEVELS = ['Blunder', 'Weak', 'Fine', 'Good', 'Sharp'];
const TAGS = ['wrong_target', 'missed_line', 'bad_block', 'bad_attack', 'good_restraint', 'good_read', 'plan_mismatch'];
const eligible = d => d && !['runtime', 'auto'].includes(d.decided_by);
const same = (a, b) => a?.game === b?.game && a?.decision.n === b?.decision.n && Boolean(a?.decision.isCurrentProposal) === Boolean(b?.decision.isCurrentProposal);

export class DecisionFeedback {
  constructor(document, root, { load, save, onOpen = () => {}, chatNote = () => '' }) {
    this.document = document;
    this.root = root;
    this.load = load;
    this.save = save;
    this.onOpen = onOpen;
    this.chatNote = chatNote;
    this.latest = null;
    this.target = null;
    this.held = false;
    void this.select(null);
  }

  node(tag, cls, text) {
    const node = this.document.createElement(tag);
    node.className = cls || '';
    if (text != null) node.textContent = text;
    return node;
  }

  update(game, decisions = [], proposal = null, pending = null) {
    const current = proposal?.n != null ? {
      n: proposal.n,
      turn: pending?.turn ?? null,
      message: pending?.message || 'Current decision',
      move: proposal.describe || (proposal.failed ? 'No valid move' : 'Pending move'),
      why: proposal.why || '',
      isCurrentProposal: true,
    } : null;
    const decision = current || decisions.findLast(eligible);
    this.latest = game && decision ? { game, decision: structuredClone(decision) } : null;
    if (!this.held && !same(this.target, this.latest)) void this.select(this.latest);
    this.showStatus();
  }

  open(game, decision) {
    this.onOpen();
    if (this.held && !same(this.target, { game, decision })) {
      this.message.textContent = 'Save or dismiss this feedback before opening another decision.';
      return;
    }
    this.held = true;
    if (!same(this.target, { game, decision })) void this.select({ game, decision: structuredClone(decision) });
    this.showStatus();
    this.root.scrollIntoView?.({ block: 'nearest' });
  }

  hold() { this.held = true; this.showStatus(); }

  showStatus() {
    if (!this.status || !this.target) return;
    if (this.held) {
      this.status.textContent = `📌 Holding #${this.target.decision.n} until save or dismiss${!same(this.target, this.latest) ? ' · Play has moved on' : ''}`;
      return;
    }
    this.status.textContent = this.target.decision?.isCurrentProposal
      ? `✦ Current decision #${this.target.decision.n} · rate before or after approving`
      : '✦ Latest completed move · edit to hold it here';
  }

  async select(target) {
    this.target = target;
    this.root.replaceChildren();
    if (!target) {
      this.root.append(this.node('p', 'subtext', 'Steve’s completed move and feedback will appear here.'));
      return;
    }
    const d = target.decision;
    this.status = this.node('p', 'decision-feedback-status');
    this.message = this.node('p', 'table-msg');
    this.message.setAttribute('role', 'status');
    const identity = this.node('p', 'decision-feedback-id', `${target.game} · #${d.n}${d.turn ? ` · Turn ${d.turn}` : ''}`);
    this.root.append(this.status);
    if (!d.isCurrentProposal) {
      this.root.append(identity, this.node('p', 'table-ask', d.message),
        this.node('p', 'table-proposal-move', `→ ${d.move}`));
      if (d.why) this.root.append(this.node('p', 'table-proposal-why', d.why));
    }
    const form = this.node('form', 'table-score-editor');
    form.addEventListener('focusin', () => this.hold());
    this.root.append(form, this.message);
    this.message.textContent = 'Loading feedback…';
    this.showStatus();
    try {
      const saved = await this.load(target.game, d.n);
      if (this.target !== target) return;
      this.message.textContent = '';
      this.drawForm(form, target, saved);
    } catch (error) {
      if (this.target !== target) return;
      this.message.textContent = error.message;
      const retry = this.node('button', 'btn sm', 'Retry feedback');
      retry.type = 'button';
      retry.addEventListener('click', () => void this.select(target));
      form.append(retry);
      const dismiss = this.node('button', 'btn sm quiet', 'Dismiss');
      dismiss.type = 'button';
      dismiss.addEventListener('click', () => { this.held = false; void this.select(this.latest); });
      form.append(dismiss);
    }
  }

  drawForm(form, target, saved) {
    let score = saved?.score ?? null;
    const tags = new Set(saved?.tags || []);
    const fields = this.node('fieldset', 'decision-feedback-fields');
    fields.append(this.node('legend', '', 'Your feedback'));
    const ratings = this.node('div', 'table-score-bar');
    const buttons = LEVELS.map((label, value) => {
      const button = this.node('button', `table-score-btn score-${value}${score === value ? ' is-picked' : ''}`, `${value} ${label}`);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(score === value));
      button.addEventListener('click', () => {
        this.hold(); score = value;
        buttons.forEach((btn, i) => { btn.classList.toggle('is-picked', i === value); btn.setAttribute('aria-pressed', String(i === value)); });
      });
      ratings.append(button);
      return button;
    });
    const tagRow = this.node('div', 'table-score-tags');
    for (const tag of TAGS) {
      const button = this.node('button', `table-tag-btn${tags.has(tag) ? ' is-picked' : ''}`, tag.replaceAll('_', ' '));
      button.type = 'button';
      button.setAttribute('aria-pressed', String(tags.has(tag)));
      button.addEventListener('click', () => {
        this.hold();
        if (tags.has(tag)) tags.delete(tag); else tags.add(tag);
        button.classList.toggle('is-picked', tags.has(tag));
        button.setAttribute('aria-pressed', String(tags.has(tag)));
      });
      tagRow.append(button);
    }
    fields.append(ratings, tagRow);
    const actions = this.node('div', 'table-history-actions');
    const save = this.node('button', 'btn sm primary', 'Save feedback'); save.type = 'submit';
    const dismiss = this.node('button', 'btn sm quiet', 'Dismiss'); dismiss.type = 'button';
    dismiss.addEventListener('click', () => { this.held = false; void this.select(this.latest); });
    actions.append(save, dismiss); fields.append(actions); form.append(fields);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (fields.disabled) return;
      this.hold();
      if (score == null) { this.message.textContent = 'Choose a rating from 0 to 4 first.'; return; }
      fields.disabled = true; this.message.textContent = 'Saving…';
      try {
        const note = saved?.note || (target.decision.isCurrentProposal ? String(this.chatNote() || '').trim().slice(0, 500) : '');
        await this.save({ game: target.game, n: target.decision.n, score, tags: [...tags],
          note, better_play: saved?.better_play || '', decided_by: target.decision.decided_by, move: target.decision.move }, save);
        this.held = false;
        await this.select(this.latest);
        if (this.message) this.message.textContent = `Saved feedback for #${target.decision.n} · ${target.game}`;
      } catch (error) {
        fields.disabled = false;
        this.message.textContent = `Could not save: ${error.message}. Your feedback is still here.`;
      }
    });
  }
}
