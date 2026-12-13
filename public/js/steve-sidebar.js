import { feelingLabel } from './feelings.js';
import { feelingOf } from './sparkle.js';
import { MoodPrism } from './mood-prism.js';
import { MoodUniverse } from './mood-universe.js';

export const AFFECT_STATS = {
  posture: { label: 'Posture', help: 'How Steve wants to play right now (0 careful … 1 aggressive). Rests at 0.5.' },
  momentum: { label: 'Momentum', help: 'How he thinks his games are going (0 losing ground … 1 on a roll). Wins lift it, blowouts drop it.' },
  confidence: { label: 'Confidence', help: 'How sure he is of his own plan (0 doubtful … 1 sure). Misplays and plans that fall apart knock it.' },
};

function attachAffectHelp(document) {
  for (const button of document.querySelectorAll('[data-affect-help]')) {
    const tooltip = document.createElement('span');
    tooltip.id = button.id + '-help';
    tooltip.className = 'affect-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.textContent = AFFECT_STATS[button.dataset.affectHelp].help;
    button.parentElement.append(tooltip);
    button.setAttribute('aria-describedby', tooltip.id);
    button.addEventListener('keydown', event => {
      if (event.key === 'Escape') button.setAttribute('data-dismissed', '');
    });
    button.addEventListener('blur', () => button.removeAttribute('data-dismissed'));
    button.parentElement.addEventListener('pointerleave', () => button.removeAttribute('data-dismissed'));
    button.addEventListener('click', () => {
      button.removeAttribute('data-dismissed');
      button.focus();
    });
  }
}

export class SteveSidebar {
  constructor(document, inspectTurn = () => {}) {
    this.document = document;
    this.mood = document.getElementById('steve-mood');
    this.toggle = document.getElementById('steve-sidebar-toggle');
    this.affectPanel = document.getElementById('steve-affect');
    this.reaction = document.getElementById('steve-reaction');
    this.reactionTurn = document.getElementById('steve-reaction-turn');
    this.appraisal = document.getElementById('steve-reaction-appraisal');
    this.reactionTurn.addEventListener('click', () => {
      if (this.latestReply) inspectTurn(this.latestReply.trace_id, this.latestReply.trace_number, this.reactionTurn);
    });
    this.stats = Object.keys(AFFECT_STATS).map(field => ({
      field,
      row: document.getElementById('steve-' + field),
      meter: document.getElementById('steve-' + field + '-meter'),
      value: document.getElementById('steve-' + field + '-value'),
    }));
    attachAffectHelp(document);
    this.universe = new MoodUniverse(document);
    this.prism = new MoodPrism(document, { onOpen: () => this.universe.open() });
    this.expanded = false;
    this.toggle.addEventListener('click', () => {
      this.expanded = !this.expanded;
      this.toggle.setAttribute('aria-expanded', String(this.expanded));
    });
  }

  setBrain(brain) {
    const affect = brain.affect;
    if (affect?.mood) {
      const label = affect.mood.charAt(0).toUpperCase() + affect.mood.slice(1);
      this.mood.textContent = label;
      this.toggle.textContent = 'Steve · ' + label;
      // The mood colours the aura around his name.
      this.mood.dataset.mood = affect.mood;
      this.toggle.dataset.mood = affect.mood;
    }
    let hasStats = false;
    for (const stat of this.stats) {
      const value = affect?.[stat.field];
      stat.row.hidden = !Number.isFinite(value);
      if (stat.row.hidden) continue;
      hasStats = true;
      stat.meter.value = value;
      stat.value.textContent = value.toFixed(2);
    }
    this.affectPanel.hidden = !hasStats;
    if (hasStats) {
      const moodKey = this.stats.map(stat => affect[stat.field]).join(',');
      this.prism.update(affect);
      if (moodKey !== this.moodKey && this.moodKey !== undefined) this.universe.refreshIfOpen();
      this.moodKey = moodKey;
    }

    const latest = brain.stmTurns?.findLast(turn => turn.role === 'assistant');
    const reply = latest?.trace_id ? latest : null;
    if (reply?.trace_id === this.latestReply?.trace_id) return;
    this.latestReply = reply;
    this.renderReaction();
  }

  renderReaction() {
    const turn = this.latestReply;
    this.reaction.hidden = !turn;
    if (!turn) return;

    this.reactionTurn.textContent = `Turn #${turn.trace_number}`;
    this.reactionTurn.setAttribute('aria-label', `Inspect turn ${turn.trace_number}`);
    this.appraisal.hidden = !turn.trace_reaction;
    if (turn.trace_reaction) this.appraisal.dataset.feeling = feelingOf(turn.trace_reaction);
    else delete this.appraisal.dataset.feeling;
    this.appraisal.textContent = turn.trace_reaction
      ? [feelingLabel(turn.trace_reaction),
        Number.isFinite(turn.trace_intensity) ? `${turn.trace_intensity}/5` : ''].filter(Boolean).join(' · ')
      : '';
  }
}
