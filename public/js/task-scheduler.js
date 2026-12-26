// Mind & Scoring → Task scheduler (shadow mode, 2026-12-15): which of his tasks were ready, blocked or still being
// pursued at the latest decision, and what his move did with them. Since environment 33 (2026-12-17) Steve sees the same
// schedule as the TASK TRACKER block in his prompt, and can say why he deferred a ready task.
const DEFER = { threat: 'an immediate threat', better: 'a better opportunity', save: 'preserving resources', changed: 'circumstances changed' };
const why = o => (o.defer ? `: ${DEFER[o.defer] ?? o.defer}` : '');
const early = o => (o.dependency_violation ? ` · ahead of its plan (${o.dependency_violation})` : '');
const OUTCOME = {
  took_ready: o => `took ${o.task}${o.deferred.length ? `, deferred ${o.deferred.join(', ')}` : ''}`,
  passed: o => `passed with ${o.deferred.join(', ')} ready (his call${why(o)})`,
  other_move: o => `chose another move with ${o.deferred.join(', ')} ready (his call${why(o)})`,
  none_ready: () => 'no task was ready',
};

export const outcomeText = o => (o ? `${OUTCOME[o.kind]?.(o) ?? o.kind}${early(o)}` : 'waiting for his move');

/** The latest decision that recorded a schedule, and the game's running tally of what his moves did with it. */
export function scheduleView(decisions = []) {
  const scheduled = decisions.filter(d => d.schedule?.tasks);
  const latest = scheduled.at(-1) ?? null;
  const tally = { took_ready: 0, passed: 0, other_move: 0, none_ready: 0 };
  for (const d of scheduled) if (d.schedule.outcome?.kind in tally) tally[d.schedule.outcome.kind] += 1;
  return { latest, tally, count: scheduled.length };
}

export function drawSchedule(document, root, decisions) {
  if (!root) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const { latest, tally, count } = scheduleView(decisions);
  root.hidden = !count;
  if (!count) return root.replaceChildren();
  const head = el('div', 'ts-head');
  head.append(el('h3', null, '🗓️ Task scheduler'), el('span', 'ts-mode', 'shadow'));
  const s = latest.schedule;
  const lanes = el('div', 'ts-lanes');
  for (const [status, label] of [['ready', 'Ready'], ['blocked', 'Blocked'], ['pursuing', 'Pursuing']]) {
    const lane = el('section', `ts-lane ts-${status}`);
    const tasks = s.tasks.filter(t => t.status === status);
    lane.append(el('h4', null, `${label} · ${tasks.length}`));
    for (const t of tasks) {
      const card = el('div', `ts-task${s.outcome?.task === t.id ? ' ts-selected' : ''}`);
      card.append(el('strong', null, t.id), el('span', null, ` ${t.text}`));
      if (t.choices?.length) card.append(el('p', 'ts-reason', `legal now: ${t.choices.join(', ')}`));
      if (t.reason) card.append(el('p', 'ts-reason', t.reason));
      lane.append(card);
    }
    if (!tasks.length) lane.append(el('p', 'subtext', '—'));
    lanes.append(lane);
  }
  const move = el('p', 'ts-outcome');
  move.append(el('span', 'ts-n', `#${latest.n}${latest.turn ? ` · T${latest.turn}` : ''}`), ` ${latest.move ?? ''} → `, el('strong', null, outcomeText(s.outcome)));
  const sums = el('p', 'subtext ts-tally', `This game: took a ready task ${tally.took_ready} · passed with one ready ${tally.passed} · other move ${tally.other_move} · none ready ${tally.none_ready}`);
  root.replaceChildren(head, move, lanes, sums,
    el('p', 'subtext ts-note', 'Feasibility only. Steve retains discretion to defer a ready task.'));
  const withTrace = [...(decisions || [])].reverse().find(d => d.policy_trace || d.delegated_payments?.length || d.activation_transactions?.length);
  if (withTrace) {
    root.append(renderWireSteve(document, { ...withTrace.policy_trace, delegated_payments: withTrace.delegated_payments,
      activation_transactions: withTrace.activation_transactions }, { decisionN: withTrace.n, turn: withTrace.turn }));
  }
}

const TIER_LABEL = { 0: 'T0 RUNTIME', 1: 'T1 OPERATOR', 2: 'T2 PLANNER', 3: 'T3 PREF' };

/**
 * WireSteve packet-inspector view for one decision's policy resolution trace + independent exception audit.
 * Uses plain createElement + className + textContent so it renders identically in browser and lightweight test mocks.
 */
export function renderWireSteve(document, trace, { decisionN = null, turn = null } = {}) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const panel = el('section', 'ws-panel');
  if (!trace) return panel;

  const head = el('div', 'ws-head');
  const title = trace.activation_transactions?.length ? 'WireSteve' : 'WireSteve Policy Trace';
  const titleText = `📡 ${title}${decisionN != null ? ` · #${decisionN}` : ''}${turn != null ? ` · T${turn}` : ''}`;
  head.append(
    el('h4', 'ws-title', titleText),
    el('span', `ws-mode ws-mode-${trace.policy_mode || 'shadow'}`, trace.policy_mode || 'shadow'),
    el('span', 'ws-mode', `knowledge: ${trace.knowledge_routing || 'both'}`),
  );
  panel.append(head);

  const v = trace.versions || {};
  const verBar = el('div', 'ws-versions');
  const pins = [
    trace.resolver_version || 'wiresteve-v1',
    trace.observed?.decisions?.length ? `dec: ${trace.observed.decisions.join('/')}` : null,
    trace.observed?.phases?.length ? `phase: ${trace.observed.phases.join('/')}` : null,
    v.state_revision != null ? `state r${v.state_revision}` : 'state —',
    v.observation ? v.observation : null,
    v.ledger_revision != null ? `ledger r${v.ledger_revision}` : null,
    v.deck_memory_revision != null ? `mem r${v.deck_memory_revision}` : null,
    Array.isArray(v.knowledge_revisions) ? `knowledge ${v.knowledge_revisions.length} pinned` : null,
  ].filter(Boolean);
  for (const pin of pins) verBar.append(el('span', 'ws-pin', pin));
  panel.append(verBar);

  for (const payment of trace.delegated_payments ?? []) {
    const details = el('details', 'ws-row');
    const observed = payment.observed;
    details.append(el('summary', null, `Delegated payment · ${payment.choice ?? 'cast'} · ${observed?.status ?? 'not executed'}`));
    for (const [name, evidence] of [['Requested', payment.requested], ['Validated', payment.validated],
      ['Authorized', payment.authorized], ['Transmitted', payment.transmitted], ['Observed', observed?.tapped]]) {
      const nameOf = id => payment.source_names?.[id] ? `${payment.source_names[id]} (${id})` : id;
      const value = Array.isArray(evidence) ? evidence.map(card => nameOf(card.id)).join(', ') : evidence?.mana_plan?.split(',').map(nameOf).join(', ');
      details.append(el('p', 'ws-text', `${name} · ${value || '—'}`));
    }
    if (payment.set_aside) details.append(el('p', 'ws-text', `Plan set aside, the game picked the lands · ${payment.set_aside.reason}`));
    if (payment.transmitted) details.append(el('p', 'ws-text',
      `Automatic payment · ${payment.transmitted.auto_tap === false ? 'Disabled' : 'Allowed'}`));
    for (const [label, ids] of [['Missing sources', observed?.missing], ['Unexpected sources', observed?.unexpected?.map(card => card.id)]]) {
      if (ids?.length) details.append(el('p', 'ws-text', `${label} · ${ids.join(', ')}`));
    }
    if (observed?.remaining_untapped?.length) details.append(el('p', 'ws-text',
      `Still untapped · ${observed.remaining_untapped.map(card => card.name).join(', ')}`));
    if (observed?.order_mismatch) details.append(el('p', 'ws-text', 'Observed tap order differs from the transmitted plan.'));
    if (observed?.resources_restored != null) details.append(el('p', 'ws-text',
      `Resources restored · ${observed.resources_restored ? 'Yes' : 'No'}`));
    if (payment.live_validation || observed?.reason) details.append(el('p', 'ws-text', payment.live_validation ?? observed.reason));
    panel.append(details);
  }

  for (const receipt of trace.activation_transactions ?? []) {
    const details = el('details', 'ws-row');
    const label = receipt.event === 'duplicate_held' ? 'Duplicate held' : receipt.status;
    const target = receipt.target ? `→ ${receipt.target_name} (${receipt.target})` : '· Selecting target';
    details.append(el('summary', null, `Groundskeeper ${target} · ${label}`));
    details.append(el('p', 'ws-text', `Source ${receipt.source} · ${receipt.ability}`));
    details.append(el('p', 'ws-text', `Activation accepted at #${receipt.activation_decision}${receipt.activation_receipt ? ` · ${receipt.activation_receipt}` : ''}`));
    if (receipt.target_decision != null) details.append(el('p', 'ws-text',
      `Target accepted at #${receipt.target_decision}${receipt.target_receipt ? ` · ${receipt.target_receipt}` : ''}`));
    if (receipt.reason) details.append(el('p', 'ws-text', receipt.reason));
    if (receipt.dependencies?.length) {
      details.append(el('p', 'ws-text', `Dependencies · ${receipt.dependencies.map(ref => ref.type === 'sequence' ? `sequence from #${ref.id}` : ref.id).join(', ')}`));
    }
    panel.append(details);
  }

  if (!trace.entries?.length) {
    panel.append(el('p', 'subtext ws-empty', Array.isArray(trace.entries)
      ? 'No active policies in the ledger at this decision.' : 'Policy applicability was not recorded.'));
    return panel;
  }

  const list = el('div', 'ws-rows');
  for (const entry of trace.entries) {
    const outcomeKey = String(entry.outcome || 'UNKNOWN').toLowerCase();
    const row = el('div', `ws-row ws-${outcomeKey}`);
    const left = el('div', 'ws-main');
    const top = el('div', 'ws-row-top');
    top.append(
      el('span', 'ws-ref', entry.ref || entry.id),
      el('span', `ws-tier ws-tier-${entry.authority_tier ?? 2}`, `${TIER_LABEL[entry.authority_tier] || entry.authority} · P${entry.priority ?? 3}`),
      el('span', `ws-strength ws-str-${entry.strength || 'prefer'}`, (entry.strength || 'prefer').toUpperCase()),
    );
    if (entry.overridable === false) top.append(el('span', 'ws-lock', '🔒 locked'));
    if (entry.bind && entry.bind !== 'game') top.append(el('span', 'ws-bind', `bind ${entry.bind}`));
    for (const src of entry.sources || []) top.append(el('span', 'ws-src', src));
    left.append(top, el('p', 'ws-text', entry.text));

    const scopeParts = [];
    if (entry.scope?.decisions?.length) scopeParts.push(`on ${entry.scope.decisions.join('/')}`);
    if (entry.scope?.phases?.length) scopeParts.push(`in ${entry.scope.phases.join('/')}`);
    if (entry.scope?.players?.length) scopeParts.push(`vs ${entry.scope.players.join(', ')}`);
    if (entry.scope?.cards?.length) scopeParts.push(`cards ${entry.scope.cards.join(', ')}`);
    if (entry.when?.length) scopeParts.push(`when ${entry.when.join(', ')}`);
    if (entry.unless_tags?.length) scopeParts.push(`unless ${entry.unless_tags.join(', ')}`);
    if (entry.unless_text) scopeParts.push(`unless "${entry.unless_text}"`);
    if (scopeParts.length) {
      const scopeLine = el('div', 'ws-checks');
      for (const sp of scopeParts) scopeLine.append(el('span', 'ws-pin', sp));
      left.append(scopeLine);
    }

    const checksLine = el('div', 'ws-checks');
    for (const chk of entry.checks || []) {
      checksLine.append(el('span', `ws-check ws-chk-${String(chk.outcome || '').toLowerCase()}`, chk.reason));
    }
    left.append(checksLine);

    const badge = el('span', `ws-outcome ws-out-${outcomeKey}`, entry.outcome);
    row.append(left, badge);
    list.append(row);
  }
  panel.append(list);

  if (trace.exception_audit) {
    const ex = trace.exception_audit;
    const statusKey = String(ex.status || 'unverified').toLowerCase();
    const box = el('div', `ws-exception ws-exc-${statusKey}`);
    const exHead = el('div', 'ws-exc-head');
    exHead.append(
      el('strong', null, `⚡ Exception request: ${ex.target_policy}${ex.citing_policy ? ` ← ${ex.citing_policy}` : ''}`),
      el('span', `ws-exc-badge ws-exc-${statusKey}`, (ex.status || 'unverified').toUpperCase()),
    );
    box.append(exHead);
    if (ex.why) box.append(el('p', 'ws-exc-why', `Claimed reason: “${ex.why}”`));
    box.append(el('p', 'ws-exc-reason', ex.reason || ''));
    const steps = el('div', 'ws-checks');
    for (const c of ex.checks || []) {
      const mark = c.ok === true ? '✓' : c.ok === false ? '✗' : '·';
      const tone = c.ok === true ? 'match' : c.ok === false ? 'skip' : 'unknown';
      steps.append(el('span', `ws-check ws-chk-${tone}`, `${mark} ${c.detail}`));
    }
    box.append(steps);
    panel.append(box);
  }

  if (trace.compliance?.entries?.length) {
    const comp = trace.compliance;
    const disp = String(comp.overall_disposition || 'ALLOW').toLowerCase();
    const label = comp.overall_disposition === 'HOLD' && !comp.enforced ? 'WOULD HOLD (UNENFORCED)' : comp.overall_disposition;
    const cBox = el('div', `ws-exception ws-comp-${disp}`);
    const cHead = el('div', 'ws-exc-head');
    cHead.append(
      el('strong', null, '🛡️ Pre-execution Policy Compliance'),
      el('span', `ws-exc-badge ws-comp-badge-${disp}`, label),
    );
    cBox.append(cHead);
    const steps = el('div', 'ws-checks');
    for (const item of comp.entries) {
      const tone = item.status?.startsWith('compliant') ? 'match' : item.status === 'unknown' ? 'unknown' : 'skip';
      steps.append(el('span', `ws-check ws-chk-${tone}`, `${item.policy} [${item.disposition}]: ${item.reason}`));
    }
    cBox.append(steps);
    panel.append(cBox);
  }

  return panel;
}
