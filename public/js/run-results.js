/** Past runs on the Table's Bench: what is playing now, the win grid, and every saved run (moved here from the cockpit's Setup, 2026-12-30). */
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const going = run => ['running', 'stopping'].includes(run?.status);
export const liveRun = runs => runs.find(going) ?? null;

/** Every pairing's score in a run, older records included: a plain batch is one pairing of its games. */
export function scores(run) {
  if (run.matches?.length) {
    return run.matches.map(m => ({ steveRef: m.steve_ref ?? run.setup.steve, steveName: m.steve_name ?? run.settings.seats.steve?.name ?? 'Steve',
      oppRef: m.ref, oppName: m.name, w: m.steve, l: m.opponent, status: m.status, games: m.games.length }));
  }
  const seats = run.settings.seats, done = run.games.filter(g => g.status === 'completed');
  return [{ steveRef: run.setup.steve, steveName: seats.steve?.name ?? 'Steve', oppRef: run.setup.opponent, oppName: seats.opponent?.name ?? 'Opponent',
    w: done.filter(g => g.winner === 'steve').length, l: done.filter(g => g.winner === 'opponent').length, status: going(run) ? 'playing' : 'played', games: run.games.length }];
}
export function kindOf(run) {
  if (run.kind === 'seats') return `🎴 vs ${run.setup.opponent_name ?? 'Brad'}`;
  const steves = run.setup.steves?.length ?? 1, opps = run.setup.opponents?.length ?? 1;
  return steves > 1 && opps > 1 ? '🔮 Matrix' : steves > 1 ? '🎡 Roulette' : opps > 1 ? '⚔️ Gauntlet' : run.setup.best_of ? `🃏 Best of ${run.setup.best_of}` : '🔁 Batch';
}
const model = run => String(run.settings.model ?? run.setup.provider ?? '').replace(/^.*\//u, '').replace(/-GGUF$/iu, '');

/** What is playing: a title, a line under it and how far along, 0 to 100. */
export function progress(run) {
  const all = scores(run), playing = run.matches?.find(m => m.status === 'playing'), i = playing ? run.matches.indexOf(playing) : -1;
  const round = run.matches ? (run.setup.steves?.length ?? 1) * (run.setup.opponents?.length ?? 1) : 1;
  const settled = run.matches ? run.matches.filter(m => !['pending', 'playing'].includes(m.status)).length : run.games.length;
  const s = all[Math.max(0, i)], n = (playing ? playing.games.length : run.games.length) + Number(Boolean(run.current));
  return { title: `${run.status === 'stopping' ? 'Stopping after this game · ' : ''}${s.steveName} vs ${s.oppName}${run.current ? ` · game ${n}` : ''}${run.setup.best_of > 1 ? ` of best of ${run.setup.best_of}` : ''} (${s.w}–${s.l})`,
    sub: round > 1 ? `Pairing ${(i >= 0 ? i % round : settled % round) + 1} of ${round}${run.setup.repeat ? ` · round ${run.round ?? 1}` : ''} · ${run.games.length} games recorded` : `${run.games.length} game${run.games.length === 1 ? '' : 's'} recorded · ${model(run)}`,
    pct: Math.round(100 * (run.setup.repeat ? (settled % round) / round : settled / Math.max(1, run.matches ? run.matches.length : run.setup.count))) };
}

/** Steve's decks down the side, opponents across: each cell is his game wins and losses for that pairing, all rounds summed. */
export function grid(run) {
  const all = scores(run), rows = [...new Map(all.map(s => [s.steveRef, s.steveName]))], cols = [...new Map(all.map(s => [s.oppRef, s.oppName]))], cell = new Map();
  for (const s of all) {
    const k = `${s.steveRef}|${s.oppRef}`, c = cell.get(k) ?? { w: 0, l: 0, games: 0, now: false };
    c.w += s.w; c.l += s.l; c.games += s.games; c.now ||= s.status === 'playing' && going(run); cell.set(k, c);
  }
  const rate = (w, l) => (w + l ? `${Math.round(100 * w / (w + l))}%` : '—'), sum = list => list.reduce((t, c) => ({ w: t.w + (c?.w ?? 0), l: t.l + (c?.l ?? 0) }), { w: 0, l: 0 });
  const total = t => `<td class="tot">${rate(t.w, t.l)}<small>${t.w}–${t.l}</small></td>`;
  const one = c => (!c || (!c.games && !c.now) ? '<td class="empty">·</td>' : `<td class="${c.now ? 'going' : ''}"${c.w + c.l ? ` style="background:color-mix(in oklab, #2f8a6a ${Math.round(100 * c.w / (c.w + c.l))}%, #6a2c4a)"` : ''}>${c.w}–${c.l}<small>${c.now ? 'live' : c.w + c.l ? rate(c.w, c.l) : 'no result'}</small></td>`);
  return `<table class="mx"><thead><tr><th></th>${cols.map(([, n]) => `<th>${esc(n)}</th>`).join('')}<th class="tot">Total</th></tr></thead><tbody>${rows.map(([ref, n]) => { const cs = cols.map(([o]) => cell.get(`${ref}|${o}`)); return `<tr><th>${esc(n)}</th>${cs.map(one).join('')}${total(sum(cs))}</tr>`; }).join('')}${rows.length > 1 ? `<tr><th class="tot">Total</th>${cols.map(([o]) => total(sum(rows.map(([r]) => cell.get(`${r}|${o}`))))).join('')}<td></td></tr>` : ''}</tbody></table>`;
}

export function pastRuns(runs, picked) {
  if (!runs.length) return '<p class="hint">Runs show up here once you start one.</p>';
  const open = runs.find(r => r.id === picked) ?? runs[0];
  return `<div class="grids"><p class="hint">${esc(kindOf(open))} · games the first chair won and lost</p>${grid(open)}</div><ul class="past">${runs.map(run => {
    const all = scores(run), done = run.games.filter(g => g.status === 'completed'), a = [...new Set(all.map(s => s.steveName))], b = [...new Set(all.map(s => s.oppName))];
    const won = all.filter(s => s.status === 'won').length, lost = all.filter(s => s.status === 'lost').length, unfiled = run.games.filter(g => g.filed?.ok === false).length, error = run.error || run.games.at(-1)?.error;
    const meta = [new Date(run.started_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), model(run), run.setup.run, run.setup.deck_memory === 'empty' && run.setup.shared === false ? 'memory off' : 'memory on', run.status,
      `${done.filter(g => g.winner === 'steve').length} of ${done.length} games won`, won + lost > 1 && `${won} of ${won + lost} matches`, run.round > 1 && `round ${run.round}`].filter(Boolean).join(' · ');
    return `<li data-k="${esc(run.id)}" class="${run.id === open.id ? 'on' : ''}"><div><b>${esc(kindOf(run))} · ${esc(a.length === 1 ? a[0] : `${a.length} decks`)} vs ${esc(b.length === 1 ? b[0] : `${b.length} decks`)}</b><small>${esc(meta)}</small>${error ? `<small class="bad">${esc(error)}</small>` : ''}${unfiled ? `<small class="bad">${unfiled} game(s) didn’t file to deck memory.</small>` : ''}</div>
      <div class="btns"><button class="pill" data-grid="${esc(run.id)}">▦ Grid</button>${going(run) ? '' : `<button class="pill" data-again="${esc(run.id)}">↻ Set up again</button>`}${run.games.length ? `<a class="pill" href="/api/commander/export?run=${encodeURIComponent(run.id)}" download title="This run and its game folders as one zip">📦 Export</a>` : ''}</div></li>`; }).join('')}</ul>`;
}
