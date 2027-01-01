/**
 * Brad's chair at the Table (/stream.html, 2026-12-30; it replaced the Play page). While he plays Steve, this turns the
 * stream board into something he can click: which cards light up, the buttons beside the board, and the questions that need
 * a box of their own. table-setup.js deals him in. The page keeps the drawing. When he isn't playing, nothing here shows.
 *
 * At a table of four (podPlay) it is the same chair with three players across. Its moves go to /api/table with his key, and
 * there is nobody to freeze.
 */
import { clickTargets, controlsFor, landPlan, manaLines, named, nextTap, offTable, plain, poolOf, promptKind } from './play-prompt.js';
import { missingMana, rich, shortName } from './card-tile.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const live = play => ['starting', 'running'].includes(play?.game?.status);
/** Brad himself in the chair, not an agent holding it. */
export const isBrads = play => Boolean(play?.game) && (play.game.opponent_name ?? 'Brad') === 'Brad';
const mine = play => play?.seat?.board?.find(p => p.is_you), theirs = play => (play?.seat?.board ?? []).filter(p => !p.is_you);
/** The open question's clickable things. Three players across need names of their own. */
const targetsOf = play => clickTargets(play?.seat?.prompt, { many: Boolean(play?.pod) });

/** A pod (/api/table/state) in the shape this file reads, or null when no person was dealt into it. */
export function podPlay(view, person) {
  const me = view?.seats?.find(s => s.name === person) ?? (view?.you?.name === person ? view.you : null), chair = view?.table?.chairs.find(c => c.name === person);
  if (!person || !chair) return null;
  const status = !view.active || view.table.result ? 'finished' : !['starting', 'playing'].includes(chair.status) ? 'out' : view.table.status === 'starting' ? 'starting' : 'running';
  return { pod: true, busy: view.active, game: { id: view.table.id, status, opponent_name: 'Brad', result: view.table.result, error: view.table.error }, seat: me?.seat ?? null, talk: view.table.talk ?? null, prefs: me?.prefs ?? { every: false, stops: [] }, person };
}
export const newPicks = () => ({ id: null, attackers: new Set(), blocks: new Map(), pick: null, paying: null, lands: [], hidden: false, at: 0 });
const attacks = hot => hot?.choices.some(c => c.choice_type === 'attacker'), blocks = hot => hot?.choices.some(c => c.choice_type === 'blocker');
const makesMana = c => !c.tapped && (manaLines(c).length > 0 || Boolean(c.card_types?.includes('Land')));

/** What lights up for the open question: id -> { can | aim, on, own, note, why, tips }. Players go under "me" and "him". */
export function marksFor(play, picks = newPicks(), { busy = false, facts = () => null, tapping = false } = {}) {
  const out = new Map(), q = busy ? null : play?.seat?.prompt, me = mine(play), them = theirs(play);
  if (!q || !me || !them.length) return out;
  const kind = promptKind(q), targets = targetsOf(play), field = [me, ...them].flatMap(p => p.battlefield ?? []);
  const nameOf = id => shortName(field.find(c => String(c.id) === String(id))?.name ?? '');
  const yours = play.seat.active === (play.seat.name ?? 'Brad');
  const put = (c, zone) => {
    const id = String(c.id), hot = targets.get(id), m = {};
    if (picks.paying) { if (zone === 'mine' && makesMana(c)) m.can = true; }
    // Tapping by hand: what makes mana glows, and the rest of his side waits. His hand stays ready, so he can cast right away.
    else if (tapping && zone === 'mine' && ['main', 'respond'].includes(kind)) { if (makesMana(c)) { m.can = true; m.tap = true; } }
    else if (kind === 'block' && picks.pick && (q.incoming ?? []).some(a => String(a.id) === id)) m.aim = true;
    else if (hot) m[kind === 'target' || kind === 'start' ? 'aim' : 'can'] = true;
    const tap = picks.lands.find(l => l.id === id), blockers = [...picks.blocks].filter(([, a]) => a === id).map(([b]) => nameOf(b));
    if (picks.attackers.has(id) || picks.blocks.has(id) || picks.pick === id || tap || picks.paying?.key === id) m.on = true;
    if (tap?.label) m.own = tap.label;
    if (picks.attackers.has(id)) m.note = '⚔️ Attacks';
    if (picks.blocks.has(id)) m.note = `🛡 Blocks ${nameOf(picks.blocks.get(id))}`;
    if (blockers.length) m.note = `🛡 Blocked by ${blockers.join(', ')}`;
    // A card he can't cast says so when the reason is a color. On Steve's turn that is only news for something he could cast then.
    if (zone === 'hand' && !hot && ['main', 'respond'].includes(kind)) {
      const f = facts(c.name), quick = /\bInstant\b/u.test(f?.type_line ?? '') || c.card_types?.includes('Instant') || /^flash\b/imu.test((c.rules ?? []).join('\n'));
      const why = (kind === 'main' && yours) || quick ? missingMana({ ...c, mana_cost: c.mana_cost ?? f?.mana_cost }, me) : '';
      if (why) m.why = why;
    }
    const tips = (hot?.choices ?? []).flatMap(x => x.playable_abilities ?? []).map(a => `✦ ${plain(a)}`);
    if (tips.length) m.tips = tips;
    if (Object.keys(m).length) out.set(id, m);
  };
  for (const c of me.battlefield ?? []) put(c, 'mine');
  for (const c of them.flatMap(p => p.battlefield ?? [])) put(c, 'his');
  for (const c of [...(me.hand ?? []), ...(Array.isArray(me.command_zone) ? me.command_zone.filter(c => c?.id != null) : [])]) put(c, 'hand');
  for (const s of play.seat.stack ?? []) if (s.id != null) put(s, 'stack');
  if (kind === 'target') for (const who of targets.keys()) if (/^(?:me|him|p:.+)$/u.test(who)) out.set(who, { aim: true });
  return out;
}

const PANELS = ['start', 'mulligan', 'ask', 'pick', 'amount', 'split', 'pile'];
const VOID = { quiet: 'Someone went quiet, so this one doesn’t count.', broken: 'The table broke, so this one doesn’t count.', no_winner: 'Nobody won, so this one doesn’t count.', stopped: 'Stopped, so this one doesn’t count.' };
const kept = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, keep = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };

/**
 * page: { got(play), redraw(), toast(text), burst(element, n), facts(name), cardFace(card, key), zoomOff(), newGame(), showing(), names() }
 *   got     takes a newer table from a reply      redraw   draws the board again now
 *   podAct, podStop  a move, or the end, of a pod
 *   showing whether the live board is on screen   names    { him } as the board calls him
 */
export function createSeat(page) {
  let play = null, picks = newPicks(), sending = false, tapping = false, tapTurn = null, sure = false, sureT, panelFor = null, off = [], seenError = null;
  const root = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'seat' }));
  root.innerHTML = `<div id="s-frost" hidden></div><div id="s-panel" role="dialog" aria-live="polite" hidden></div><div id="s-tray" hidden></div><aside id="s-log" aria-label="Game log" hidden></aside><div id="s-flag" role="dialog" aria-label="Flag a move" hidden></div>`;
  const $ = s => root.querySelector(s);

  // ---------- the server ----------
  async function api(path, body) {
    const res = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ ok: false, error: 'The server didn’t answer.' }));
    if (!data.ok) throw new Error(data.error || 'That didn’t work.');
    return data;
  }
  /** A pod's own routes for the same moves. Reading the table again afterwards is the page's job. */
  const POD = { act: b => b, prefs: b => ({ prefs: b }), concede: () => ({ concede: true }), flag: b => ({ flag: b.note }) };
  const post = async (action, body = {}) => {
    if (play?.pod) { try { await page.podAct(POD[action](body)); return true; } catch (e) { page.toast(plain(e.message)); return false; } }
    try { const d = await api(`/api/play/${action}`, body); if (d.play) page.got(d.play); return true; } catch (e) { page.toast(plain(e.message)); return false; }
  };
  const refresh = async () => { try { page.got((await api('/api/play/state')).play); } catch { /* the socket tries again */ } };

  const q = () => play?.seat?.prompt ?? null, me = () => mine(play);
  const seated = () => isBrads(play) && play.game.status === 'running' && Boolean(me());
  const kind = () => (sending ? 'wait' : promptKind(q())), yours = () => play?.seat?.active === (play?.seat?.name ?? 'Brad');
  const byLands = () => kept('playByLands') === '1';
  const his = () => page.names().him, waitingOn = () => (play?.pod ? play.seat?.active && !yours() ? `${play.seat.active}’s turn…` : 'The others are thinking…' : `${his()} is thinking…`);
  const match = () => (play?.match?.seats?.guest?.name === 'Brad' ? play.match : null);

  function take(next) {
    play = next;
    const p = q();
    if ((p?.id ?? null) !== picks.id) {
      // A refusal asks the same thing again, so choices that are still legal stay picked.
      const ok = new Set((p?.choices ?? []).map(c => String(c.id)));
      const before = p && play.seat.error ? [...picks.attackers].filter(x => ok.has(x)) : [];
      picks = { ...newPicks(), id: p?.id ?? null, attackers: new Set(before), at: Date.now() };
      $('#s-tray').hidden = true;
    }
    // Tapping by hand lasts until he casts, turns it off, or the turn moves on.
    const turn = `${play?.game?.id}/${play?.seat?.turn}/${play?.seat?.active}`; if (turn !== tapTurn) { tapTurn = turn; tapping = false; }
    const error = isBrads(play) ? play.seat?.error ?? null : null;
    if (error && error !== seenError) page.toast(plain(error));
    seenError = error;
  }

  async function answer(reply) {
    const p = q();
    if (!p || sending) return;
    sending = true; page.zoomOff(); $('#s-tray').hidden = true; page.redraw();
    await post('act', { id: p.id, reply });
    sending = false; page.redraw();
  }

  // ---------- clicking ----------
  const cardAt = id => [me(), ...theirs(play)].flatMap(p => p?.battlefield ?? []).find(c => String(c.id) === id);
  function clickCard(ids, el) {
    if (sending || !q()) return;
    const marks = marksFor(play, picks, { tapping }), id = ids.find(x => marks.get(x)?.can || marks.get(x)?.aim);
    if (!id) return;
    page.zoomOff();
    const hot = targetsOf(play).get(id), k = kind();
    if (picks.paying) { picks.lands = nextTap(picks.lands, cardAt(id)); return page.redraw(); }
    if (marks.get(id).tap) { page.burst(el, 8); return void answer({ tap: id }); }
    if (k === 'block') {
      if (picks.pick && !blocks(hot)) { picks.blocks.set(picks.pick, id); picks.pick = null; return page.redraw(); }
      if (blocks(hot)) {
        if (picks.blocks.has(id)) picks.blocks.delete(id);
        else if (q().incoming.length === 1) picks.blocks.set(id, String(q().incoming[0].id));
        else picks.pick = picks.pick === id ? null : id;
        return page.redraw();
      }
    }
    if (k === 'attack' && attacks(hot)) { picks.attackers.has(id) ? picks.attackers.delete(id) : picks.attackers.add(id); return page.redraw(); }
    choose(hot, el);
  }
  function choose(hot, el) {
    const pick = hot.choices[0];
    if (['cast', 'activate'].includes(pick.action)) tapping = false;
    if (byLands() && ['main', 'respond'].includes(kind()) && pick.action === 'cast') { picks.paying = { key: hot.key, name: pick.name }; picks.lands = []; $('#s-tray').hidden = true; return page.redraw(); }
    if (el && ['land', 'cast'].includes(pick.action)) page.burst(el, 14);
    void answer({ choice: hot.key });
  }
  const clickPlayer = who => { const hot = targetsOf(play).get(who); if (hot && ['target', 'start'].includes(kind())) void answer({ choice: hot.key }); };

  function controls() {
    const targets = targetsOf(play), canAttack = [...targets.values()].filter(attacks).length;
    const c = controlsFor(sending ? null : q(), { yourTurn: yours(), them: play.pod ? play.seat.active : 'Steve', phase: play.seat.phase, tapping, pool: poolOf(me()), attackers: [...picks.attackers], blocks: [...picks.blocks], canAttack, paying: picks.paying && { ...picks.paying, lands: picks.lands.length } });
    if (boxed()) return picks.hidden ? { ...c, hint: c.hint, go: { label: 'Back to the question', local: 'back' }, alt: null } : PANELS.includes(kind()) ? { hint: '', go: { label: 'Answer in the box', off: true } } : c;
    return c;
  }
  const boxed = () => Boolean(q()) && !sending && !picks.paying && (PANELS.includes(kind()) || (['target', 'mana'].includes(kind()) && off.length > 0));
  function press(which) {
    const b = controls()[which];
    if (!b || b.off || sending) return;
    if (b.local === 'back') { picks.hidden = false; panelFor = null; return page.redraw(); }
    if (b.local === 'pay') return void answer({ choice: picks.paying.key, ...(picks.lands.length && { mana_plan: landPlan(picks.lands) }) });
    if (b.local === 'unpay') { picks.paying = null; picks.lands = []; return page.redraw(); }
    if (b.local === 'all') { for (const [id, h] of targetsOf(play)) if (attacks(h)) picks.attackers.add(id); return page.redraw(); }
    void answer(b.reply);
  }

  // ---------- beside the board ----------
  const btn = (act, label, cls = 's-mini', more = '') => `<button class="${cls}" data-act="${act}" ${more}>${label}</button>`;
  /** The players a question may be answered with, as [key, name]. */
  const people = () => [...targetsOf(play).keys()].flatMap(w => (w === 'me' ? [[w, 'You']] : w === 'him' ? [[w, his()]] : w.startsWith('p:') ? [[w, w.slice(2)]] : []));
  /** The box under the talk: what is asked and the big button while he plays, the ending and the next game after. */
  function box() {
    if (seated()) {
      const c = controls(), steve = play.steve ?? {}, asking = q() && !sending, bad = play.seat.error && asking;
      const last = String(play.seat.log ?? '').trim().split('\n').findLast(l => /^\s*- /u.test(l))?.replace(/^\s*- /u, '');
      const long = play.pod && asking && Date.now() - picks.at > 7 * 60000;   // XMage gives a chair up after ten quiet minutes
      const hint = long ? 'Still there? XMage takes you out of the game after 10 quiet minutes.' : bad ? plain(play.seat.error) : asking ? c.hint : steve.held != null ? `${his()} is frozen, holding the next move.` : last ?? '';
      const go = asking ? c.go : null, faces = asking && kind() === 'target' ? people() : [];
      const extra = asking && ['main', 'respond', 'attack', 'block'].includes(kind()) && !picks.paying && off.length;
      const pool = poolOf(me()), canTap = asking && !picks.paying && ['main', 'respond'].includes(kind());
      return `<div class="box s-box${bad ? ' bad' : ''}${asking ? ' ask' : ''}" data-k="seat">${hint ? `<div class="s-hint" aria-live="polite">${rich(hint)}</div>` : ''}${pool ? `<div class="s-pool" title="Mana you made and haven’t spent">${rich(pool)}<small>floating</small></div>` : ''}
        ${faces.length ? `<div class="s-two">${faces.map(([w, l]) => btn('who', `🎯 ${esc(l)}`, 's-alt aim', `data-to="${esc(w)}"`)).join('')}</div>` : ''}${extra ? btn('extra', off.length === 1 && off[0].companion ? `🎒 Companion: ${esc(shortName(off[0].name))} to hand, costs 3` : `✨ Also playable: ${esc(off.length === 1 ? off[0].name : off.length)}`, 's-alt') : ''}${asking && c.alt ? btn('alt', esc(c.alt.label), 's-alt') : ''}
        ${btn('go', go ? `${esc(go.label)}${go.space ? '<small>Space</small>' : ''}` : sending ? '…' : steve.held != null ? `${esc(his())} is frozen` : esc(waitingOn()), 's-go', !go || go.off ? 'disabled' : '')}
        <div class="s-tools">${play.pod ? '' : btn('freeze', steve.frozen ? '▶ Unfreeze' : '❄ Freeze', 's-mini', `aria-pressed="${Boolean(steve.frozen)}" title="Hold ${esc(his())}'s next move before it happens (Z)"`)}${btn('flag', '🚩 Flag', 's-mini', 'title="Mark a move that looked wrong (F)"')}${btn('log', '📜 Log', 's-mini', 'title="What has happened (L)"')}${btn('concede', sure ? 'Sure? Again' : '🏳 Concede', `s-mini${sure ? ' sure' : ''}`)}
        ${btn('every', '✋ Stop always', 's-mini', `aria-pressed="${Boolean(play.prefs?.every)}" title="On: you're asked at every chance to respond, even with nothing to play."`)}${play.pod ? btn('tap', '🖐 Tap mana', 's-mini', `aria-pressed="${tapping && canTap}"${canTap ? '' : ' disabled'} title="Make mana yourself first, then cast with it (M)"`) : ''}${btn('lands', '🌲 Pick lands', 's-mini', `aria-pressed="${byLands()}" title="On: after you click a card, you click the lands that pay for it."`)}</div></div>`;
    }
    if (play?.pod) return podBox();
    if (live(play) || play?.busy) return '';
    return isBrads(play) && play.game.result ? ending() : play && !(play.match && play.match.phase !== 'over') ? `<div class="box s-box" data-k="seat">${btn('newgame', '🎲 New game', 's-go')}</div>` : '';
  }
  /** A pod before the cards are out, after he is out of it, and at the end. */
  function podBox() {
    const g = play.game, place = g.result?.standings?.find(x => x.name === play.person)?.place, th = ['', '1st', '2nd', '3rd', '4th'][place];
    if (g.status === 'starting' || g.status === 'running') return '';
    if (g.status === 'out') return `<div class="box s-box" data-k="seat"><div class="s-end">You’re out 💀</div><div class="s-hint">The others play on, and you can see every hand now.</div><div class="s-tools">${btn('log', '📜 Log')}${btn('stoptable', sure ? 'Sure? Again' : '■ End it here', `s-mini${sure ? ' sure' : ''}`)}</div></div>`;
    const w = g.result?.winner;
    return `<div class="box s-box ask" data-k="seat"><div class="s-end">${w === play.person ? 'You won the pod! 🏆' : w ? `${esc(w)} wins the pod 😼` : 'Game stopped'}</div>${w && w !== play.person && th ? `<div class="s-hint">You came ${th}.</div>` : !w && g.error ? `<div class="s-hint">${esc(g.error)}</div>` : ''}${btn('newgame', '🎲 New game', 's-go')}<div class="s-tools">${btn('log', '📜 Log')}</div></div>`;
  }
  function ending() {
    const g = play.game, m = match()?.games.some(x => x.id === g.id) ? match() : null, w = g.result?.winner, stopped = g.status === 'failed' || g.result?.end_reason === 'stopped', flags = play.steve?.flags?.length ?? 0;
    const title = m?.phase === 'over' && m.score.guest >= m.need ? 'You took the match! 🏆' : m?.phase === 'over' && m.score.steve >= m.need ? `${his()} takes the match 😼` : g.quiet ? 'No contest' : stopped ? 'Game stopped' : w === 'opponent' ? 'You got him! 🎉' : w === 'steve' ? `${his()} wins 😼` : 'It’s over';
    const said = m?.games.at(-1)?.void ? VOID[m.games.at(-1).void] : g.status === 'failed' ? g.error : flags ? `${flags} flagged move${flags > 1 ? 's' : ''} saved with this game.` : '';
    const more = m && m.phase !== 'over', ready = more && m.seats.guest.ready;
    return `<div class="box s-box ask" data-k="seat"><div class="s-end">${esc(title)}</div>${said ? `<div class="s-hint">${esc(said)}</div>` : ''}${more ? btn('ready', ready ? 'Shuffling…' : `Ready for game ${m.number}`, 's-go', ready ? 'disabled' : '') : btn('newgame', '🎲 New game', 's-go')}
      <div class="s-tools">${more ? btn('endmatch', '■ End the match') : ''}${flags ? btn('flags', '📋 Copy flags for Claude') : ''}${btn('log', '📜 Log')}</div></div>`;
  }
  /** Under "The table is set", before any game or between a match's chairs. */
  const waiting = () => {
    if (play?.pod && play.busy) return '';
    if (match()?.phase === 'waiting' && !match().seats.guest.ready) return btn('ready', 'I’m ready', 's-go');
    return play && !play.busy && !live(play) && play.match?.phase !== 'waiting' ? btn('newgame', '🎲 New game', 's-go') : '';
  };
  /** At a pod he can talk from the deal on, also once he is out and after the game. */
  const chat = ({ deal = null, more = '' } = {}) => ((match() || play?.pod) && play.talk ? `<form class="s-say${deal ? ' deal' : ''}" data-k="say">${more}<input id="s-say" maxlength="${deal ? 200 : 280}" autocomplete="off" placeholder="${deal ? 'You leave me alone, and I…' : 'Say something… (T)'}" aria-label="${deal ? `The deal you offer ${esc(deal.name)}` : 'Say something'}"><button aria-label="${deal ? 'Offer the deal' : 'Send'}">${deal ? '🤝' : '✦'}</button></form>` : '');

  // ---------- questions that need their own box ----------
  function panel() {
    const box = $('#s-panel'), p = q();
    if (!page.showing() || !seated() || !boxed() || picks.hidden) { box.hidden = true; if (!picks.hidden) panelFor = null; return; }
    if (panelFor === p.id) { box.hidden = false; return; }
    panelFor = p.id;
    const k = kind(); box.className = k === 'mana' ? 'side' : '';
    const title = k === 'start' ? 'Who goes first?' : k === 'mulligan' ? 'Keep this hand?' : plain(p.message) || 'Choose one';
    box.innerHTML = `<h3><span>${rich(title)}</span>${k === 'start' ? '' : '<button class="s-mini" data-act="hide">👁 See the table</button>'}</h3>${/^This asks whom/u.test(p.note ?? '') ? `<p>${rich(plain(p.note))}</p>` : ''}${p.detail ? `<p>${rich(plain(p.detail))}</p>` : ''}`;
    const add = html => { const d = document.createElement('div'); d.innerHTML = html; const n = d.firstElementChild; box.append(n); return n; };
    const answers = list => { const row = add('<div class="s-answers"></div>'); for (const [label, reply, yes] of list) { const b = document.createElement('button'); b.innerHTML = rich(label); if (yes) b.className = 'yes'; b.onclick = () => answer(typeof reply === 'function' ? reply() : reply); row.append(b); } return row; };
    const key = c => ({ choice: String(c.id ?? c.index) });
    const cards = (list, into, onPick) => list.forEach((c, i) => into.append(faceButton(c, `q${p.id}-${c.id ?? i}`, onPick)));
    if (k === 'start') { box.classList.add('start'); answers(people().sort((a, b) => (b[0] === 'me') - (a[0] === 'me')).map(([w, name]) => [w === 'me' ? '⚔️ I’ll go first' : `🐾 ${esc(name)} goes first`, { choice: targetsOf(play).get(w).key }, true])); }
    else if (k === 'mulligan') { box.classList.add('wide'); cards(p.your_hand ?? me()?.hand ?? [], add('<div class="s-cards"></div>')); const down = /down to (\d+)/iu.exec(p.message)?.[1]; answers([[down ? `Mulligan to ${down}` : 'Mulligan', { choice: 'yes' }], ['Keep it', { choice: 'no' }, true]]); }
    else if (k === 'ask') answers([[plain(p.no_label) || 'No', { choice: 'no' }], [plain(p.yes_label) || 'Yes', { choice: 'yes' }, true]]);
    else if (k === 'amount') {
      const min = p.min ?? 0, max = p.max ?? 99, input = counter(add, max < 1e6 ? `${min} to ${max}` : `${min} or more`, min, min, max);
      answers([['That many', () => ({ amount: Math.trunc(+input.value) }), true]]);
    } else if (k === 'split') {
      let row; const sum = () => { const n = inputs.reduce((s, x) => s + +x.value, 0), lo = p.total_min ?? 0, hi = p.total_max ?? Infinity; note.textContent = `${n} given out. It has to be ${lo === hi ? lo : hi === Infinity ? `at least ${lo}` : `${lo} to ${hi}`}.`; row.querySelector('button').disabled = n < lo || n > hi; };
      const inputs = (p.items ?? []).map(it => counter(add, plain(it.description), it.default ?? it.min ?? 0, it.min ?? 0, it.max ?? 999, () => sum())), note = add('<p></p>');
      row = answers([['Done', () => ({ amounts: inputs.map(x => Math.trunc(+x.value)) }), true]]); sum();
    } else if (k === 'pile') { box.classList.add('wide'); [p.pile1, p.pile2].forEach((list, i) => { const d = add('<div class="s-pile"><div class="s-cards"></div></div>'); cards(list ?? [], d.firstElementChild); const b = document.createElement('button'); b.className = 's-opt'; b.textContent = `Take pile ${i + 1}`; b.onclick = () => answer({ pile: i + 1 }); d.append(b); }); }
    else {
      const list = k === 'pick' ? p.choices ?? [] : off, withCards = list.filter(c => c.id != null && c.name && c.choice_type == null), rest = list.filter(c => !withCards.includes(c));
      if (withCards.length) { if (withCards.length > 4) box.classList.add('wide'); cards(withCards, add('<div class="s-cards"></div>'), c => answer(key(c))); }
      // Naming a creature type can offer hundreds: typing narrows the list, and Enter names anything.
      if (/text=/u.test(p.respond_with ?? '') || rest.length > 12) { const w = add('<input class="s-word" placeholder="Type to find it" aria-label="Type a name">'), all = () => [...box.querySelectorAll('.s-opts .s-opt')]; w.oninput = () => { for (const b of all()) b.hidden = !b.textContent.toLowerCase().includes(w.value.trim().toLowerCase()); }; w.onkeydown = e => { if (e.key !== 'Enter' || !w.value.trim()) return; const seen = all().filter(b => !b.hidden); if (seen.length === 1) seen[0].click(); else answer({ text: w.value.trim() }); }; }
      if (rest.length) { const opts = add('<div class="s-opts"></div>'); for (const c of rest) { const b = document.createElement('button'); b.className = 's-opt'; b.innerHTML = rich(plain(c.description ?? [c.name, c.count && `×${c.count}`, c.ability].filter(Boolean).join(' '))); b.onclick = () => answer(key(c)); opts.append(b); } }
      if (k === 'pick' && p.action_type === 'GAME_CHOOSE_ABILITY') answers([['Never mind', { choice: 'no' }]]);
      const c = controlsFor(p); if (k === 'target' && !c.go.off) answers([[c.go.label, { choice: 'no' }]]);
    }
    box.hidden = false; box.scrollTop = 0;
  }
  function counter(add, label, value, min, max, onChange = () => {}) {
    const row = add(`<div class="s-count"><span>${rich(label)}</span><span><button data-d="-1" aria-label="One less">−</button><input type="number" value="${value}" min="${min}" max="${max}" aria-label="${esc(label)}"><button data-d="1" aria-label="One more">+</button></span></div>`), input = row.querySelector('input');
    row.querySelectorAll('button').forEach(b => { b.onclick = () => { input.value = Math.max(min, Math.min(max, +input.value + +b.dataset.d)); onChange(); }; }); input.oninput = onChange;
    return input;
  }
  function faceButton(c, k, onPick) {
    const b = document.createElement(onPick ? 'button' : 'div'); b.className = `s-card${onPick ? ' go' : ''}`; b.dataset.k = k; b.innerHTML = page.cardFace(c, k);
    if (onPick) { b.setAttribute('aria-label', c.name); b.onclick = () => { page.zoomOff(); onPick(c); }; }
    return b;
  }
  function tray(list) {
    const t = $('#s-tray'); t.innerHTML = `<h3>Also playable ${btn('untray', '✕', 's-mini', 'aria-label="Close"')}</h3><div class="s-cards"></div>`;
    for (const c of list) t.lastElementChild.append(faceButton(c, `t${c.id ?? c.index}`, x => choose({ key: String(x.id ?? x.index), choices: [x] })));
    t.hidden = false;
  }

  // ---------- freeze, flag, log ----------
  async function freeze() { const on = !play.steve?.frozen; if (await post('freeze', { on })) page.toast(on ? play.steve.held != null ? 'Frozen. The move hasn’t happened yet.' : `Frozen. ${his()} holds at the next move.` : `${his()} is back.`); }
  const flagOf = n => (play?.steve?.flags ?? []).find(f => f.n === n);
  /** One of his moves at a time. Only what he did: his reasons and hand stay in the cockpit. */
  async function openFlag(n) {
    if (play?.pod) {
      const box = $('#s-flag'); box.hidden = false;
      box.innerHTML = `<h3>🚩 What looked wrong?</h3><p>It’s saved with this game, and the game keeps going.</p><textarea aria-label="What looked wrong"></textarea><div class="s-answers">${btn('unflag', 'Cancel', '')}<button class="yes" data-save>Save flag</button></div>`;
      box.querySelector('textarea').focus();
      box.querySelector('[data-save]').onclick = async () => { const note = box.querySelector('textarea').value.trim(); if (note && await post('flag', { note })) { box.hidden = true; page.toast('Flagged.'); } };
      return;
    }
    n ??= play?.steve?.held ?? play?.steve?.last;
    if (n == null) return page.toast(`${his()} hasn’t done anything yet.`);
    const rows = (await api('/api/play/peek').catch(() => null))?.decisions ?? [], at = rows.findIndex(d => d.n === n), had = flagOf(n), box = $('#s-flag');
    let sort = had?.kind ?? '';
    const older = rows[at + 1]?.n, newer = at > 0 ? rows[at - 1].n : null;
    box.innerHTML = `<h3>🚩 ${esc(rows[at]?.move ?? 'The move being held')}</h3><div class="s-two">${btn('flagto', '◀ Earlier move', 's-mini', older == null ? 'disabled' : `data-n="${older}"`)}${btn('flagto', 'Later move ▶', 's-mini', newer == null ? 'disabled' : `data-n="${newer}"`)}</div><p>What went wrong?</p><div class="s-chips">${['Bad attack', 'Bad block', 'Wasted a card', 'Misread the board', 'Too slow', 'Just weird'].map(t => `<button class="s-mini" aria-pressed="${t === sort}">${t}</button>`).join('')}</div><textarea placeholder="Optional note" aria-label="Note">${esc(had?.note)}</textarea><div class="s-answers">${btn('unflag', 'Cancel', '')}<button class="yes" data-save>Save flag</button></div>`;
    box.hidden = false;
    box.querySelectorAll('.s-chips button').forEach(b => { b.onclick = () => { sort = b.textContent; box.querySelectorAll('.s-chips button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); }; });
    box.querySelector('[data-save]').onclick = async () => { if (await post('flag', { n, kind: sort, note: box.querySelector('textarea').value.trim() })) { box.hidden = true; page.toast('Flagged. The game keeps going.'); } };
  }
  const flagText = () => `I played Steve in game ${play.game.id} (data/magic/games/${play.game.id}, notes in flags.jsonl). Look at ${play.steve.flags.map(f => `#${f.n} turn ${f.turn}: ${f.move}. He said: "${f.why}". I flagged it: ${[f.kind, f.note].filter(Boolean).join(', ') || 'no note'}`).join('\n')}`;
  function log() {
    const b = $('#s-log'), text = String(play?.seat?.log ?? '');
    if (!b.hidden && !play) b.hidden = true;
    if (b.hidden || b.dataset.of === `${play?.game?.id}${text.length}`) return;
    b.dataset.of = `${play?.game?.id}${text.length}`; b.innerHTML = `<h3>What happened ${btn('log', '✕', 's-mini', 'aria-label="Close"')}</h3>${text.split('\n').map(l => (/^Turn/u.test(l) ? `<b>${esc(l)}</b>` : /^\s*- /u.test(l) ? `<div>${esc(l.replace(/^\s*- /u, ''))}</div>` : '')).join('') || 'Nothing yet.'}`; b.scrollTop = b.scrollHeight;
  }
  const toggleLog = () => { const b = $('#s-log'); b.hidden = !b.hidden; b.dataset.of = ''; log(); };

  // ---------- wiring ----------
  const canTapNow = () => play?.pod && seated() && q() && !sending && !picks.paying && ['main', 'respond'].includes(kind());
  const ACTS = { tap: () => { if (!canTapNow()) return; tapping = !tapping; page.redraw(); }, go: () => press('go'), alt: () => press('alt'), who: b => clickPlayer(b.dataset.to), freeze: () => (play?.pod ? null : freeze()), flag: () => openFlag(), flagto: b => openFlag(+b.dataset.n), unflag: () => { $('#s-flag').hidden = true; }, log: toggleLog,
    extra: () => tray(off), untray: () => { $('#s-tray').hidden = true; }, hide: () => { picks.hidden = true; page.redraw(); },
    every: () => post('prefs', { every: !play.prefs.every }), lands: () => { keep('playByLands', byLands() ? '' : '1'); page.redraw(); },
    concede: () => { clearTimeout(sureT); if (sure) { sure = false; void post('concede'); } else { sure = true; sureT = setTimeout(() => { sure = false; page.redraw(); }, 3000); } page.redraw(); },
    stoptable: () => { clearTimeout(sureT); if (sure) { sure = false; page.podStop().catch(e => page.toast(e.message)); } else { sure = true; sureT = setTimeout(() => { sure = false; page.redraw(); }, 3000); } page.redraw(); },
    ready: () => post('checkin', { seat: 'guest', ready: true, ...(play.game && { heard: play.game.id }) }),
    endmatch: async () => { try { await api('/api/commander/stop', {}); } catch (e) { page.toast(e.message); } await refresh(); },
    flags: () => navigator.clipboard?.writeText(flagText()).then(() => page.toast('Copied. Paste it to Claude.'), () => page.toast('Couldn’t copy.')),
    newgame: () => page.newGame() };
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (b) { if (!b.disabled) void ACTS[b.dataset.act]?.(b); return; }
    if (!seated() || !page.showing() || root.contains(e.target)) return;
    const ph = e.target.closest('[data-ph]'); if (ph) { const stops = new Set(play.prefs.stops), x = ph.dataset.ph; stops.has(x) ? stops.delete(x) : stops.add(x); return void post('prefs', { stops: [...stops] }); }
    const card = e.target.closest('[data-ids]'); if (card) return clickCard(card.dataset.ids.split(' '), card);
    const who = e.target.closest('[data-who]'); if (who) clickPlayer(who.dataset.who);
  });
  document.addEventListener('submit', async e => { if (!e.target.matches('.s-say')) return; e.preventDefault(); const input = e.target.querySelector('input'), text = input.value.trim(); if (!text) return; const to = play?.pod ? page.takeDeal?.() : null; input.value = '';   // the tag goes at once, so the next line is only talk
     try { await (to ? page.podAct({ deal: { with: to.xmage, terms: text } }) : play?.pod ? page.podAct({ say: text }) : api('/api/play/say', { seat: 'guest', text })); } catch (x) { page.toast(x.message); if (!input.value) { input.value = text; if (to) page.untakeDeal(to); } } });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { $('#s-tray').hidden = $('#s-flag').hidden = true; if (e.target.id === 's-say') e.target.blur(); if (picks.paying || picks.pick) { picks.paying = picks.pick = null; picks.lands = []; page.redraw(); } if (tapping) { tapping = false; page.redraw(); } return; }
    if (e.target.matches('textarea, input, select') || e.ctrlKey || e.metaKey || e.altKey || !page.showing()) return;
    const k = e.key.toLowerCase(), say = document.querySelector('#s-say');
    if (k === 't' && say) { e.preventDefault(); return say.focus(); }
    if (!seated()) return;
    // Space only presses buttons that give nothing up, and never one that appeared under his thumb a moment ago.
    if (k === ' ') { e.preventDefault(); if (!e.repeat && controls().go?.space && Date.now() - picks.at > 350) press('go'); }
    else if (k === 'enter' && e.target.matches?.('[data-ids], [data-who]')) e.target.click();
    else if (k === 'f') { e.preventDefault(); void openFlag(); } else if (k === 'm') ACTS.tap(); else if (k === 'z') void ACTS.freeze(); else if (k === 'l') toggleLog();
  });

  return {
    take, seated, box, chat, waiting,
    marks: () => (seated() ? marksFor(play, picks, { busy: sending, facts: page.facts, tapping }) : new Map()),
    stops: () => (seated() ? play.prefs?.stops ?? [] : null),
    /** Before the board is drawn: which choices it will not be able to show. `visible` holds every id on it. */
    look(visible) { off = seated() && q() && !sending ? offTable(q(), visible).map(named) : []; },
    /** After it: the box, the frost and the log follow the same table. */
    after() { panel(); log(); $('#s-frost').hidden = !(page.showing() && seated() && play.steve?.frozen); if (!page.showing() || !seated()) { $('#s-tray').hidden = $('#s-flag').hidden = true; } if (!page.showing()) $('#s-log').hidden = true; },
  };
}
