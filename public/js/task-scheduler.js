// Mind & Scoring → Task scheduler (shadow mode, 2026-12-15): which of his tasks were ready, blocked or still being
// pursued at the latest decision, and what his move did with them. Recorded only; Steve never sees this card's data.
const OUTCOME = {
  took_ready: o => `took ${o.task}${o.deferred.length ? `, deferred ${o.deferred.join(', ')}` : ''}`,
  passed: o => `passed with ${o.deferred.join(', ')} ready (his call)`,
  other_move: o => `chose another move with ${o.deferred.join(', ')} ready (his call)`,
  none_ready: () => 'no task was ready',
};

export const outcomeText = o => (o ? (OUTCOME[o.kind]?.(o) ?? o.kind) : 'waiting for his move');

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
}
