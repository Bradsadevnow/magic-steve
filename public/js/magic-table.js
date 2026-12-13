/** The Table: Steve's live Magic game in the cockpit (server/magic/runtime.mjs). It draws what a player at the
 * table could see (both battlefields, his hand, the stack, the decision), his goals and plans, his game mind and
 * every decision, and in a coaching game it holds the controls: pause, one decision at a time, and a review of
 * each move (let him, ask him to reconsider, or play your own pick). It renders the server's snapshot and owns
 * no game state. */
import { MIND, MIND_ICONS, MIND_POLES, moodLabel } from './feelings.js';
import { burstFrom } from './sparkle.js';

const art = name => `/api/magic/art?name=${encodeURIComponent(name)}`;
let doc = globalThis.document;   // the page this Table draws in (set by the constructor)
const el = (tag, cls, text) => {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

/** "T4 Precombat Main (Steve) YOUR_MAIN" -> { turn: 4, phase: 'Precombat Main', player: 'Steve' } */
export function readContext(context) {
  const m = /^T(\d+)\s+([^()]*?)\s*(?:\(([^)]*)\))?(?:\s|$)/u.exec(String(context || ''));
  return m ? { turn: Number(m[1]), phase: m[2] || '', player: m[3] || '' } : { turn: null, phase: '', player: '' };
}

const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);
/** XMage's board doesn't mark lands: a card with no power that is a basic or taps for mana is drawn as one.
 * Mana creatures and lands turned into creatures keep their power, so they stay with the creatures. */
export function isLand(c) {
  if (c.is_land != null) return Boolean(c.is_land);
  if (c.power != null) return false;
  return BASICS.has(c.name) || (c.rules || []).some(r => /^\{T\}: Add \{/u.test(r));
}

const OUTCOME_LABEL = {
  chose: 'chose', passed: 'passed', chose_after_retry: 'chose on retry', passed_after_retry: 'passed on retry',
  invalid_fallback: 'runtime passed', runtime_forced: 'runtime picked', auto_passed: 'auto-pass', brad_chose: 'your pick', brad_passed: 'you passed',
};

export class MagicTable {
  constructor(document) {
    doc = document;
    const get = id => document.getElementById(id);
    this.root = get('table-panel');
    if (!this.root) return;
    this.status = get('table-status');
    this.startForm = get('table-start');
    this.startMsg = get('table-start-msg');
    this.gameEl = get('table-game');
    this.them = get('table-them');
    this.me = get('table-me');
    this.middle = get('table-middle');
    this.decisionBody = get('table-decision-body');
    this.proposal = get('table-proposal');
    this.proposalBody = get('table-proposal-body');
    this.proposalPrompt = get('table-proposal-prompt');
    this.proposalRaw = get('table-proposal-raw');
    this.proposalMsg = get('table-proposal-msg');
    this.overrideBtn = get('table-override');
    this.ledger = get('table-ledger');
    this.ledgerBody = get('table-ledger-body');
    this.mindBody = get('table-mind-body');
    this.historyList = get('table-history-list');
    this.chatLog = get('table-chat-log');
    this.chatForm = get('table-chat-form');
    this.chatInput = get('table-chat-input');
    this.buttons = { pause: get('table-pause'), step: get('table-step'), resume: get('table-resume'), stop: get('table-stop') };
    this.reviewWrap = get('table-review-wrap');
    this.review = get('table-review');
    this.table = null;
    this.picked = new Set();   // your pick, for "play my pick instead"
    this.mind = null;
    this.lastDecision = 0;

    this.startForm.addEventListener('submit', event => { event.preventDefault(); void this.start(); });
    for (const [what, btn] of Object.entries(this.buttons)) {
      btn.addEventListener('click', () => {
        if (what === 'stop' && globalThis.confirm?.('Stop this game? It is saved as stopped and not filed.') === false) return;
        void this.post(what);
      });
    }
    this.review.addEventListener('change', () => void this.post('review', { on: this.review.checked }));
    get('table-approve').addEventListener('click', event => { burstFrom(event.currentTarget); void this.decide({ action: 'approve' }); });
    this.overrideBtn.addEventListener('click', () => void this.decide({ action: 'override', reply: this.pickReply() }));
    get('table-reconsider').addEventListener('submit', event => {
      event.preventDefault();
      const note = get('table-reconsider-note');
      void this.decide({ action: 'reconsider', note: note.value.trim() }).then(ok => { if (ok) note.value = ''; });
    });
    this.chatForm.addEventListener('submit', event => { event.preventDefault(); void this.chat(); });
    void this.refresh();
  }

  async refresh() {
    try {
      const res = await fetch('/api/magic/state');
      const data = await res.json();
      if (data.ok) this.render(data);
    } catch { /* the socket will bring the next update */ }
  }

  async post(route, body = {}) {
    const res = await fetch(`/api/magic/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ ok: false, error: 'No answer from the server.' }));
    if (data.ok && data.game !== undefined) this.render(data);
    return data;
  }

  async start() {
    const get = id => doc.getElementById(id);
    this.startMsg.textContent = 'Opening the table… (the XMage windows take a minute)';
    const data = await this.post('games', {
      mode: get('table-start-mode').value, run_mode: get('table-start-run').value, temperature: Number(get('table-start-temp').value),
      paused: get('table-start-paused').checked, review: get('table-start-review').checked, file: get('table-start-file').checked, launch: true,
    });
    this.startMsg.textContent = data.ok ? '' : data.error;
    if (data.ok) burstFrom(get('table-start-go'));
  }

  async decide(verdict) {
    this.proposalMsg.textContent = '';
    const data = await this.post('decision', verdict);
    if (!data.ok) this.proposalMsg.textContent = data.error;
    else this.picked.clear();
    return data.ok;
  }

  async chat() {
    const text = this.chatInput.value.trim();
    if (!text) return;
    this.chatInput.value = '';
    this.chatInput.disabled = true;
    const data = await this.post('chat', { message: text });
    this.chatInput.focus();
    if (!data.ok) {
      this.chatInput.disabled = false;
      this.chatInput.value = text;   // nothing was said: give his words back
      this.chatLog.append(el('li', 'table-chat-line table-chat-line--error', data.error));
    }
  }

  setMind(affect) {
    this.mind = affect;
    this.renderMind();
  }

  // ---- drawing -------------------------------------------------------------------------------

  render(table) {
    if (!this.root) return;
    this.table = table;
    const g = table.game;
    const live = table.active;
    this.startForm.hidden = live;
    this.gameEl.hidden = !g;
    const c = table.controls || {};
    const coaching = live && c.coaching;
    this.buttons.pause.hidden = !coaching || c.paused;
    this.buttons.resume.hidden = !coaching || !c.paused;
    this.buttons.step.hidden = !coaching || !c.paused;
    this.buttons.stop.hidden = !live;
    this.reviewWrap.hidden = !coaching;
    this.review.checked = Boolean(c.review);
    this.root.dataset.paused = String(Boolean(coaching && c.paused));
    this.status.textContent = this.statusText(table);
    if (!g) return;
    const canTalk = live && g.status === 'running' && g.run_mode !== 'benchmark';
    this.chatInput.disabled = !canTalk || Boolean(c.talking);
    this.chatInput.placeholder = !live ? 'The game is over.' : g.run_mode === 'benchmark' ? 'Benchmark games are unassisted: no chat.'
      : c.talking ? 'Steve is answering…' : 'Ask about the board, explain a play, teach him something…';
    const players = table.pending?.board || [];
    this.drawSide(this.them, players.find(p => !p.is_you), false);
    this.drawSide(this.me, players.find(p => p.is_you), true);
    this.drawMiddle(table.pending);
    this.drawDecision(table.pending, table.proposal);
    this.drawProposal(table.proposal, table.pending);
    this.drawLedger(table.ledger);
    this.drawHistory(table.decisions || []);
    this.drawChat(table.chat || []);
    this.moves = table.mind?.moves || [];
    this.renderMind();
  }

  statusText(table) {
    const g = table.game;
    if (!g) return 'No game yet. Deal one below.';
    const ctx = readContext(table.pending?.context);
    const where = ctx.turn ? `Turn ${ctx.turn} · ${ctx.phase}${ctx.player ? ` (${ctx.player})` : ''}` : '';
    const how = `${g.mode} · ${g.run_mode}`;
    if (g.status === 'starting') return `Opening the table… ${g.starting || ''}`;
    if (g.status === 'failed') return `The game failed: ${g.error}`;
    if (g.status === 'finished') {
      const r = g.result || {};
      const who = r.winner === 'steve' ? 'Steve won! 🎉' : r.winner === 'opponent' ? 'Steve lost.' : 'Game over.';
      const filed = g.filed ? (g.filed.ok === false ? ` Not filed: ${g.filed.error}` : ` Filed as conversation #${g.filed.archiveId}.`) : '';
      return `${who} (${r.end_reason}) · ${how}.${filed}`;
    }
    const paused = table.controls?.paused ? ' · ⏸ paused' : '';
    const waiting = table.proposal ? ' · waiting for you' : '';
    return `${where} · ${how}${paused}${waiting}`;
  }

  card(c, { choosable = false, small = false } = {}) {
    const node = el('button', `mtg-card${c.tapped ? ' is-tapped' : ''}${isLand(c) ? ' is-land' : ''}${small ? ' is-small' : ''}${choosable ? ' is-choice' : ''}${this.picked.has(String(c.id)) ? ' is-picked' : ''}`);
    node.type = 'button';
    node.title = [c.name, c.mana_cost, ...(c.rules || [])].filter(Boolean).join('\n');
    const img = el('img', 'mtg-card-art');
    img.alt = '';
    img.loading = 'lazy';
    img.src = art(c.name);
    img.addEventListener('error', () => img.remove(), { once: true });
    node.append(img, el('span', 'mtg-card-name', c.name));
    if (c.mana_cost) node.append(el('span', 'mtg-card-cost', c.mana_cost.replace(/[{}]/gu, '')));
    if (c.power != null && c.toughness != null) node.append(el('span', 'mtg-card-pt', `${c.power}/${c.toughness}`));
    const flags = [c.summoning_sick && '💤', c.counters && Object.keys(c.counters).length && '◆'].filter(Boolean);
    if (flags.length) node.append(el('span', 'mtg-card-flags', flags.join(' ')));
    node.dataset.id = c.id;
    if (choosable) node.addEventListener('click', () => this.togglePick(String(c.id)));
    else node.tabIndex = -1;
    return node;
  }

  choiceIds() {
    return new Set((this.table?.pending?.choices || []).map(ch => String(ch.id ?? ch.index)));
  }

  drawSide(root, player, mine) {
    root.replaceChildren();
    if (!player) return;
    const head = el('div', 'table-side-head');
    head.append(el('span', 'table-name', mine ? 'Steve' : player.name),
      el('span', 'table-life', `❤ ${player.life}`),
      el('span', 'table-count', `🂠 ${player.hand_size ?? (player.hand || []).length} in hand`),
      el('span', 'table-count', `📚 ${player.library_size}`));
    if (player.graveyard?.length) head.append(el('span', 'table-count', `🪦 ${player.graveyard.length}`));
    root.append(head);
    const choices = this.choiceIds();
    const canPick = Boolean(this.table?.proposal);
    const field = el('div', 'table-row table-battlefield');
    const lands = (player.battlefield || []).filter(isLand);
    const others = (player.battlefield || []).filter(c => !isLand(c));
    for (const c of others) field.append(this.card(c, { choosable: canPick && choices.has(String(c.id)) }));
    const landRow = el('div', 'table-row table-lands');
    for (const c of lands) landRow.append(this.card(c, { small: true, choosable: canPick && choices.has(String(c.id)) }));
    if (mine) {
      root.append(landRow, field);
      const hand = el('div', 'table-row table-hand');
      for (const c of player.hand || []) hand.append(this.card(c, { choosable: canPick && choices.has(String(c.id)) }));
      root.append(el('h4', 'table-zone', 'Hand'), hand);
    } else {
      root.append(field, landRow);
    }
    if (player.graveyard?.length) root.append(el('p', 'table-yard', `Graveyard: ${player.graveyard.map(c => c.name).join(', ')}`));
  }

  drawMiddle(p) {
    this.middle.replaceChildren();
    if (!p) return;
    const stack = p.stack || [];
    if (stack.length) {
      const box = el('div', 'table-stack');
      box.append(el('h4', 'table-zone', 'Stack'));
      for (const s of stack) box.append(el('div', 'table-stack-item', s.name || s.description || JSON.stringify(s)));
      this.middle.append(box);
    }
    if (p.incoming_attackers?.length) {
      this.middle.append(el('div', 'table-combat', `⚔ Attacking Steve: ${p.incoming_attackers.map(a => `${a.name}${a.power != null ? ` ${a.power}/${a.toughness}` : ''}`).join(', ')}`));
    }
    if (!stack.length && !p.incoming_attackers?.length) this.middle.append(el('div', 'table-middle-empty', '✦'));
  }

  drawDecision(p, proposal) {
    this.decisionBody.replaceChildren();
    if (!p) { this.decisionBody.append(el('p', 'subtext', 'Waiting for the game…')); return; }
    this.decisionBody.append(el('p', 'table-ask', p.message || p.action_type));
    const list = el('ul', 'table-choices');
    for (const ch of p.choices || []) {
      const key = String(ch.id ?? ch.index);
      const item = el('li');
      const btn = el('button', `table-choice${this.picked.has(key) ? ' is-picked' : ''}`);
      btn.type = 'button';
      btn.disabled = !proposal;
      btn.textContent = `${ch.description ?? ch.name ?? key}${ch.action ? ` · ${ch.action}` : ch.choice_type ? ` · ${ch.choice_type}` : ''}`;
      btn.addEventListener('click', () => this.togglePick(key));
      item.append(btn);
      list.append(item);
    }
    if (!(p.choices || []).length) list.append(el('li', 'subtext', 'Nothing to do but pass.'));
    this.decisionBody.append(list);
    if (proposal) {
      const pass = el('button', `table-choice table-choice--pass${this.picked.has('no') ? ' is-picked' : ''}`, 'Pass / no');
      pass.type = 'button';
      pass.addEventListener('click', () => { this.picked = new Set(['no']); this.render(this.table); });
      this.decisionBody.append(pass);
    }
  }

  togglePick(key) {
    const attack = (this.table?.pending?.choices || []).some(ch => ch.choice_type === 'attacker');
    if (attack && key !== 'all') {
      this.picked.delete('no');
      this.picked.delete('all');
      if (this.picked.has(key)) this.picked.delete(key); else this.picked.add(key);
    } else {
      this.picked = new Set([key]);
    }
    this.render(this.table);
  }

  /** Your pick as a reply the server validates like any of Steve's. */
  pickReply() {
    const keys = [...this.picked];
    const p = this.table?.pending || {};
    if (!keys.length) return null;
    if (keys[0] === 'no') return { choice: 'no' };
    if ((p.choices || []).some(ch => ch.choice_type === 'attacker')) return keys.includes('all') ? { attackers: 'all' } : { attackers: keys.join(',') };
    return { choice: keys[0] };
  }

  drawProposal(proposal) {
    this.proposal.hidden = !proposal;
    this.overrideBtn.disabled = !this.picked.size;
    if (!proposal) return;
    this.proposalBody.replaceChildren();
    if (proposal.failed) {
      this.proposalBody.append(el('p', 'table-proposal-move', 'He couldn’t find a legal move twice. Pick one for him, or the runtime will.'));
    } else {
      this.proposalBody.append(el('p', 'table-proposal-move', `→ ${proposal.describe}`));
      if (proposal.self_target) this.proposalBody.append(el('p', 'table-proposal-warn', '⚠ He’s aiming his own spell at himself.'));
      if (proposal.why) this.proposalBody.append(el('p', 'table-proposal-why', `“${proposal.why}”`));
    }
    for (const c of proposal.coaching || []) {
      if (c.kind === 'reconsider') this.proposalBody.append(el('p', 'table-proposal-note', `You asked him to reconsider${c.note ? `: ${c.note}` : ''}`));
    }
    this.proposalPrompt.textContent = proposal.prompt || '';
    this.proposalRaw.textContent = proposal.raw || proposal.attempts?.map(a => `${a.result}: ${a.error || ''}\n${a.raw}`).join('\n\n') || '';
    doc.getElementById('table-approve').disabled = Boolean(proposal.failed);
  }

  drawLedger(ledger) {
    const entries = ledger?.entries || [];
    this.ledger.hidden = !ledger;
    if (!ledger) return;
    this.ledgerBody.replaceChildren();
    const goals = entries.filter(e => e.type === 'goal');
    if (!goals.length) { this.ledgerBody.append(el('p', 'subtext', 'No goals yet; he sets them at the start of his turn.')); return; }
    for (const goal of goals) {
      const box = el('div', `table-goal is-${goal.status}`);
      box.append(el('p', 'table-goal-text', `${goal.id} · ${goal.versions.at(-1).text}`));
      for (const plan of entries.filter(e => e.type === 'plan' && e.goal === goal.id)) {
        const v = plan.versions.at(-1);
        const line = el('p', `table-plan is-${plan.status}`);
        line.append(el('span', `table-plan-kind kind-${v.kind}`, v.kind), ` ${plan.id}: ${v.text}`);
        if (v.cards?.length) line.append(el('span', 'table-plan-cards', ` (${v.cards.map(c => c.name).join(', ')})`));
        if (plan.versions.length > 1) line.append(el('span', 'table-plan-v', ` v${v.v}`));
        box.append(line);
      }
      this.ledgerBody.append(box);
    }
    for (const f of ledger.flags || []) this.ledgerBody.append(el('p', 'table-flag', `⚑ ${f.plan}: ${f.name} ${f.where}`));
  }

  drawHistory(decisions) {
    this.historyList.replaceChildren();
    for (const d of [...decisions].reverse()) {
      if (d.decided_by === 'auto') continue;
      const item = el('li', `table-history-item by-${d.decided_by}`);
      const head = el('p', 'table-history-head');
      head.append(el('span', 'table-history-n', `#${d.n}${d.turn ? ` · T${d.turn}` : ''}`), ` ${d.message} → `, el('strong', null, d.move),
        el('span', `table-outcome outcome-${d.outcome}`, OUTCOME_LABEL[d.outcome] || d.outcome));
      item.append(head);
      if (d.why) item.append(el('p', 'table-history-why', d.why));
      const chips = el('p', 'table-history-chips');
      if (d.serves && d.serves !== 'none') chips.append(el('span', 'table-chip', `serves ${d.serves}`));
      for (const v of d.plan_check || []) if (v.verdict !== 'unrelated') chips.append(el('span', `table-chip verdict-${v.verdict}`, `${v.plan} ${v.verdict}`));
      for (const c of d.coaching || []) if (c.kind !== 'approve') chips.append(el('span', 'table-chip coach', c.kind === 'reconsider' ? '↺ reconsidered' : '🫵 your pick'));
      if (chips.childElementCount) item.append(chips);
      this.historyList.append(item);
    }
    const newest = decisions.at(-1)?.n || 0;
    if (newest > this.lastDecision && this.lastDecision) this.historyList.firstElementChild?.classList.add('is-new');
    this.lastDecision = newest;
  }

  drawChat(chat) {
    this.chatLog.replaceChildren();
    for (const line of chat) {
      const item = el('li', `table-chat-line table-chat-line--${line.who}`);
      item.append(el('span', 'table-chat-who', line.who === 'brad' ? 'You' : 'Steve'), el('span', 'table-chat-text', line.text));
      this.chatLog.append(item);
    }
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  renderMind() {
    if (!this.mindBody) return;
    const m = this.mind;
    this.mindBody.replaceChildren();
    if (!m) return;
    this.mindBody.append(el('p', 'table-mood', moodLabel(m)));
    for (const key of MIND) {
      const v = Number(m[key] ?? 0.5);
      const row = el('div', 'table-mind-row');
      row.append(el('span', 'table-mind-label', `${MIND_ICONS[key]} ${key}`));
      const bar = el('span', `table-mind-bar mind-${key}`);
      const fill = el('span', 'table-mind-fill');
      fill.style.width = `${Math.round(v * 100)}%`;
      bar.append(fill);
      row.append(bar, el('span', 'table-mind-poles', `${MIND_POLES[key][0]} ↔ ${MIND_POLES[key][1]}`));
      this.mindBody.append(row);
    }
    const moves = (this.moves || []).filter(m => m.reaction).slice(-5).reverse();
    if (moves.length) {
      const list = el('ol', 'table-mind-moves');
      for (const m of moves) {
        const item = el('li', `table-mind-move feel-${m.reaction}`);
        item.append(el('span', 'table-mind-turn', `T${m.turn}`), el('span', 'table-mind-feel', `${m.reaction}${m.secondary ? ` · ${m.secondary}` : ''} ${'✦'.repeat(m.intensity || 0)}`));
        if (m.situation) item.append(el('span', 'table-mind-why', m.situation));
        list.append(item);
      }
      this.mindBody.append(list);
    }
    this.mindBody.append(el('p', 'subtext', 'These feelings belong to this game: they start at rest when it starts and move as each turn ends. Baseline and Planning decisions never see them.'));
  }
}
