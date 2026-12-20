/**
 * Compact Coaching panel embedded inside the vertical second-screen Planner (planner.html).
 * Combines "Steve wants to…" (Let him / Reconsider / Play my pick) and "Talk to Steve" chat
 * into one unified desk right above the Planner timeline, reusing the existing REST endpoints:
 *   - GET  /api/magic/state
 *   - POST /api/magic/decision  ({ action: 'approve' | 'reconsider' | 'override', ... })
 *   - POST /api/magic/chat      ({ message })
 */

function h(tag, className = '', text = '') {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null && text !== '') el.textContent = String(text);
  return el;
}

function formatPendingQuestion(pending) {
  return pending?.question ?? pending?.message ?? '';
}

function formatPendingSummary(pending, proposal) {
  const raw = proposal?.describe
    ?? (proposal?.reply?.choice != null ? `chose ${proposal.reply.choice}` : null)
    ?? (proposal?.choice != null ? `chose ${proposal.choice}` : null)
    ?? '';
  const m = /^chose\s+(\d+|p\d+)$/iu.exec(String(raw).trim());
  if (m && Array.isArray(pending?.choices)) {
    const want = m[1];
    const match = pending.choices.find((ch) => String(ch.id ?? ch.index ?? '') === want);
    if (match) {
      const label = /see screenshot/i.test(match.description || '') ? (match.name ?? want) : (match.description ?? match.name ?? want);
      return label;
    }
  }
  return raw;
}

function formatPendingWhy(pending, proposal) {
  return proposal?.why ?? proposal?.reply?.why ?? pending?.proposed?.reply?.why ?? pending?.proposed?.why ?? pending?.why ?? '';
}

export function createPlannerCoach({ doc = document, win = window } = {}) {
  const host = doc.getElementById('planner-app');
  if (!host || doc.getElementById('pp-coach-panel')) return null;

  let lastState = null;
  let forceOpen = false;
  let selectedOverride = null;
  let busy = false;
  let pollTimer = null;

  const panel = h('section', 'pp-coach-panel');
  panel.id = 'pp-coach-panel';
  panel.setAttribute('aria-label', 'Coaching');
  panel.hidden = true;

  const header = h('div', 'pp-coach-head');
  const titleWrap = h('div', 'pp-coach-title-wrap');
  titleWrap.append(h('span', 'pp-coach-title', 'Coach'), h('span', 'pp-coach-status', 'Live'));
  const statusEl = titleWrap.lastChild;
  const closeBtn = h('button', 'pp-coach-toggle', 'Hide');
  closeBtn.type = 'button';
  header.append(titleWrap, closeBtn);

  const proposalBox = h('div', 'pp-coach-proposal');
  const moveEl = h('div', 'pp-coach-move');
  const whyEl = h('div', 'pp-coach-why');
  const choicesEl = h('div', 'pp-coach-choices');
  const actionsRow = h('div', 'pp-coach-actions');
  const approveBtn = h('button', 'pp-coach-btn pp-coach-btn--primary', '✓ Let him');
  approveBtn.type = 'button';
  const reconsiderBtn = h('button', 'pp-coach-btn', '↻ Reconsider');
  reconsiderBtn.type = 'button';
  const overrideBtn = h('button', 'pp-coach-btn', 'Play my pick');
  overrideBtn.type = 'button';
  overrideBtn.disabled = true;
  const msgEl = h('div', 'pp-coach-msg');
  actionsRow.append(approveBtn, reconsiderBtn, overrideBtn);
  proposalBox.append(moveEl, whyEl, choicesEl, actionsRow, msgEl);

  const chatBox = h('div', 'pp-coach-chat');
  const chatLog = h('ul', 'pp-coach-log');
  const form = h('form', 'pp-coach-form');
  const input = h('input', 'pp-coach-input');
  input.type = 'text';
  input.placeholder = 'Ask about the board, explain a play, teach him something…';
  input.autocomplete = 'off';
  const sendBtn = h('button', 'pp-coach-btn pp-coach-btn--primary', 'Send');
  sendBtn.type = 'submit';
  form.append(input, sendBtn);
  chatBox.append(chatLog, form);

  panel.append(header, proposalBox, chatBox);

  // Add a compact toggle pill into the Planner header when rendered.
  const ensureTogglePill = () => {
    const ppHead = host.querySelector('.pp-head');
    if (!ppHead || doc.getElementById('pp-coach-pill')) return;
    const pill = h('button', 'pp-coach-toggle', 'Coach');
    pill.id = 'pp-coach-pill';
    pill.type = 'button';
    pill.title = 'Show or hide the Coach panel';
    pill.addEventListener('click', () => {
      forceOpen = panel.hidden;
      panel.hidden = !forceOpen;
      if (forceOpen) mountPosition();
    });
    const nav = ppHead.querySelector('.pp-nav') ?? ppHead;
    nav.prepend(pill);
  };

  const mountPosition = () => {
    // Mount outside #planner-app so planner-popout.js re-renders never detach or blur the chat input.
    if (panel.parentElement !== doc.body) {
      host.before(panel);
    }
  };

  async function postJson(route, body = {}) {
    busy = true;
    msgEl.textContent = '';
    try {
      const res = await win.fetch(`/api/magic/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({ ok: false, error: 'No answer from server.' }));
      if (!data.ok) msgEl.textContent = data.error || 'Request failed.';
      else {
        selectedOverride = null;
        if (data.game !== undefined) render(data);
      }
      return data;
    } catch (e) {
      msgEl.textContent = e.message;
      return { ok: false, error: e.message };
    } finally {
      busy = false;
    }
  }

  function render(state) {
    lastState = state;
    ensureTogglePill();

    const active = Boolean(state?.active);
    const game = state?.game ?? null;
    const pending = state?.pending ?? null;
    const proposal = state?.proposal ?? null;
    const isCoaching = active && (game?.run_mode === 'coaching' || Boolean(state?.controls?.coaching));
    const shouldShow = forceOpen || isCoaching || Boolean(pending);
    panel.hidden = !shouldShow;
    if (!shouldShow) return;
    mountPosition();

    statusEl.textContent = pending ? 'Waiting for you' : isCoaching ? 'Coaching live' : active ? 'Game running' : 'Idle';
    statusEl.className = `pp-coach-status${pending ? ' pp-coach-status--wait' : ''}`;

    // Proposal section
    proposalBox.hidden = !pending;
    if (pending) {
      const q = formatPendingQuestion(pending);
      const summary = formatPendingSummary(pending, proposal);
      if (proposal?.failed) {
        const err = proposal.attempts?.at(-1)?.error || proposal.error || 'Model did not produce a valid move.';
        moveEl.textContent = `Current decision: ⚠ Proposal failed (${err})`;
        whyEl.textContent = '';
        whyEl.hidden = true;
      } else if (summary) {
        moveEl.textContent = `Current decision: → ${summary}`;
        const why = formatPendingWhy(pending, proposal);
        whyEl.textContent = why ? `“${why}”` : '';
        whyEl.hidden = !why;
      } else {
        moveEl.textContent = q ? `Current decision: ${q} — Thinking…` : 'Current decision: Thinking…';
        whyEl.textContent = '';
        whyEl.hidden = true;
      }

      choicesEl.replaceChildren();
      const rawChoices = Array.isArray(pending.choices)
        ? pending.choices
        : (Array.isArray(state?.prompt?.choices) ? state.prompt.choices : (Array.isArray(pending.prompt?.choices) ? pending.prompt.choices : []));
      const isBoolean = !rawChoices.length && (pending.response_type === 'boolean' || /\?$/u.test(String(q || '')));
      const choiceButtons = rawChoices.length
        ? rawChoices.slice(0, 16).map((ch) => {
          const val = String(ch.id ?? ch.index ?? ch.value ?? ch.choice ?? ch);
          const base = /see screenshot/i.test(ch.description || '') ? (ch.name ?? val) : (ch.description ?? ch.name ?? val);
          const label = `${base}${ch.action ? ` · ${ch.action}` : ch.choice_type ? ` · ${ch.choice_type}` : ''}`;
          return { val, label };
        })
        : isBoolean
          ? [{ val: 'yes', label: 'Yes' }, { val: 'no', label: 'No / pass' }]
          : [{ val: 'no', label: 'Pass / no' }];

      for (const { val, label } of choiceButtons) {
        const btn = h('button', `pp-coach-choice${selectedOverride === val ? ' active' : ''}`, label);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          selectedOverride = selectedOverride === val ? null : val;
          overrideBtn.disabled = !selectedOverride;
          render(lastState);
        });
        choicesEl.append(btn);
      }
      overrideBtn.disabled = !selectedOverride || busy;
      approveBtn.disabled = busy || !proposal || Boolean(proposal?.failed);
      reconsiderBtn.disabled = busy || !proposal;
    }

    // Chat log (skip DOM churn if unchanged so typing/selection stays smooth)
    const lines = Array.isArray(state?.chat) ? state.chat : [];
    const sig = lines.map((item) => `${item.role ?? item.who}:${item.text ?? item.message ?? item.content ?? ''}`).join('\n');
    if (chatLog.dataset.sig !== sig) {
      chatLog.dataset.sig = sig;
      chatLog.replaceChildren();
      if (!lines.length) {
        chatLog.append(h('li', 'pp-coach-empty', 'No coaching notes yet — talk to Steve here and hit ↻ Reconsider when you want him to re-pick.'));
      } else {
        for (const item of lines.slice(-30)) {
          const who = item.role === 'user' || item.who === 'brad' ? 'You' : 'Steve';
          const text = item.text ?? item.message ?? item.content ?? '';
          const li = h('li', `pp-coach-line${who === 'You' ? ' pp-coach-line--you' : ''}`);
          li.append(h('strong', '', `${who}: `), doc.createTextNode(text));
          chatLog.append(li);
        }
        chatLog.scrollTop = chatLog.scrollHeight;
      }
    }
    const canChat = active && game?.run_mode !== 'benchmark';
    input.disabled = !canChat;
    sendBtn.disabled = !canChat;
    input.placeholder = canChat
      ? 'Ask about the board, explain a play, teach him something…'
      : 'Start a coached/autonomous game to chat with Steve here.';
  }

  closeBtn.addEventListener('click', () => {
    forceOpen = false;
    panel.hidden = true;
  });

  approveBtn.addEventListener('click', () => {
    if (!busy) void postJson('decision', { action: 'approve' });
  });

  reconsiderBtn.addEventListener('click', () => {
    if (!busy) {
      const note = input.value.trim();
      if (note) input.value = '';
      void postJson('decision', { action: 'reconsider', ...(note && { note }) });
    }
  });

  overrideBtn.addEventListener('click', () => {
    if (!busy && selectedOverride) {
      void postJson('decision', { action: 'override', reply: { choice: selectedOverride } });
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    const res = await postJson('chat', { message: text });
    if (!res.ok) input.value = text;
  });

  async function poll() {
    try {
      const res = await win.fetch('/api/magic/state');
      if (res.ok) {
        const data = await res.json();
        render(data);
      }
    } catch { /* server may be restarting */ }
  }

  void poll();
  pollTimer = win.setInterval(poll, 1500);
  return { refresh: poll, destroy: () => win.clearInterval(pollTimer) };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => createPlannerCoach());
  } else {
    createPlannerCoach();
  }
}
