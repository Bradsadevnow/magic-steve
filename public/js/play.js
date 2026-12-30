// The Play page (2026-12-24): Brad across the table from Steve. The server holds the game (human-seat.mjs); this draws
// what Brad's seat sees and sends one answer per question. Look and feel: public/mockups/play.html.
import { clickTargets, controlsFor, landPlan, manaLines, nextTap, offTable, plain, promptKind } from './play-prompt.js';
import { createTalk } from './play-talk.js';
import { counterWords, faceHtml, grown, keywords, landChange, landLines, landMana, missingMana, pip, rich, rulesText, trimText, untold, zoomHtml } from './card-tile.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PHASES = ['Upkeep', 'Main', 'Combat', 'Main 2', 'End'];
const still = matchMedia('(prefers-reduced-motion: reduce)');
const art = n => `url("/api/magic/art?name=${encodeURIComponent(n)}")`;

let play = null;            // the server's view: { game, seat, steve, prefs, busy }
let local = { id: null, attackers: new Set(), blocks: new Map(), pick: null, paying: null, lands: [], hidden: false, at: 0 };
let busy = false;           // an answer is on its way
let lastClick = null;       // the card the next question is probably about
let watched = null;         // the game this page saw being played, so its ending is shown once
let shown = {};             // life totals and ids last drawn
let kind = 'wait', targets = new Map(), ctl = {};
const els = new Map(), info = new Map();

// What the seats say to each other. It shares its corner with the log and Peek, so opening one closes the others.
const talk = createTalk({ sparkle, onOpen: () => { $('#logbox').hidden = true; if ($('#peek').getAttribute('aria-pressed') === 'true') togglePeek(false); },
  send: async text => { try { await api('/api/play/say', { seat: 'guest', text }); return true; } catch (e) { toast(e.message); return false; } } });

// ---------- the server ----------
async function api(path, body) {
  const res = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({ ok: false, error: 'The server didn’t answer.' }));
  if (!data.ok) throw new Error(data.error || 'That didn’t work.');
  return data;
}
const post = async (action, body = {}) => { try { const d = await api(`/api/play/${action}`, body); if (d.play) take(d.play); return true; } catch (e) { toast(e.message); return false; } };
async function refresh() { try { take((await api('/api/play/state')).play); } catch { /* the socket tries again */ } }
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
  ws.onopen = refresh;
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.type === 'play_update') take(m.play); };
  ws.onclose = () => setTimeout(connect, 1500);
}

const p = () => play?.seat?.prompt ?? null;
const me = () => play?.seat?.board?.find(x => x.is_you), him = () => play?.seat?.board?.find(x => !x.is_you);
const live = () => ['starting', 'running'].includes(play?.game?.status);
const yours = () => play?.seat?.active === (play?.seat?.name ?? 'Brad');

function take(next) {
  if (next.seq < play?.seq) return;   // an older table, arriving late
  const before = play;
  play = next;
  const q = p();
  if ((q?.id ?? null) !== local.id) {
    // A refusal asks the same thing again, so choices that are still legal stay picked.
    const ok = new Set((q?.choices ?? []).map(c => String(c.id)));
    const same = q && play.seat.error;
    local = { id: q?.id ?? null, attackers: new Set(same ? [...local.attackers].filter(x => ok.has(x)) : []), blocks: new Map(), pick: null, paying: null, lands: [], hidden: false, at: Date.now() };
  }
  if (live()) watched = play.game.id;
  talk.draw(play);
  if (play.seat?.error && play.seat.error !== before?.seat?.error) toast(play.seat.error);
  render();
  if ($('#peek').getAttribute('aria-pressed') === 'true') drawerSoon();
}

async function answer(reply) {
  const q = p();
  if (!q || busy) return;
  busy = true;
  hideZoom();
  $('#game').classList.add('sending');
  await post('act', { id: q.id, reply });
  busy = false;
  $('#game').classList.remove('sending');
  render();
}

// ---------- clicking ----------
/** How a card can be clicked now: 'can', 'aim', or ''. */
function clickable(c) {
  if (busy || !p()) return '';
  const id = String(c.id);
  if (local.paying) return canMakeMana(c) ? 'can' : '';
  if (kind === 'block' && local.pick && p().incoming.some(a => String(a.id) === id)) return 'aim';
  if (!targets.has(id)) return '';
  return kind === 'target' ? 'aim' : 'can';
}
const canMakeMana = c => me()?.battlefield?.some(x => x.id === c.id) && !c.tapped && (manaLines(c).length > 0 || c.card_types?.includes('Land'));

function clickCard(c, el) {
  hideZoom();
  if (!clickable(c)) return;
  const id = String(c.id), hot = targets.get(id);
  if (local.paying) { local.lands = nextTap(local.lands, c); return render(); }
  if (kind === 'block') {
    if (local.pick && !hot) { local.blocks.set(local.pick, id); local.pick = null; return render(); }
    if (hot?.choices.some(x => x.choice_type === 'blocker')) {
      if (local.blocks.has(id)) local.blocks.delete(id);
      else if (p().incoming.length === 1) local.blocks.set(id, String(p().incoming[0].id));
      else local.pick = local.pick === id ? null : id;
      return render();
    }
  }
  if (kind === 'attack' && hot.choices.some(x => x.choice_type === 'attacker')) { local.attackers.has(id) ? local.attackers.delete(id) : local.attackers.add(id); return render(); }
  lastClick = { id, at: Date.now() };
  const pick = hot.choices[0];
  if ($('#bylands').checked && ['main', 'respond'].includes(kind) && pick.action === 'cast') { local.paying = { key: hot.key, name: pick.name }; local.lands = []; return render(); }
  if (el && pick.action === 'land') sparkle(el);
  $('#tray').hidden = true;
  void answer({ choice: hot.key });
}
function clickPlayer(who) { const hot = targets.get(who); if (hot && kind === 'target' && !busy) void answer({ choice: hot.key }); }

function press(which) {
  const b = ctl[which];
  if (!b || b.off || busy) return;
  if (b.local === 'pay') return void answer({ choice: local.paying.key, mana_plan: landPlan(local.lands) });
  if (b.local === 'unpay') { local.paying = null; local.lands = []; return render(); }
  if (b.local === 'all') { for (const [id, h] of targets) if (h.choices.some(x => x.choice_type === 'attacker')) local.attackers.add(id); return render(); }
  void answer(b.reply);
}

// ---------- cards ----------
function facts(name) {
  if (!info.has(name)) info.set(name, fetch(`/api/magic/card?name=${encodeURIComponent(name)}`).then(r => r.json()).then(j => j.card ?? null).catch(() => null).then(f => { info.set(name, f); return f; }));
  return info.get(name);
}
const known = name => { const f = facts(name); return f instanceof Promise ? null : f; };
const isType = (c, t) => (c.card_types ?? []).some(x => String(x).toLowerCase() === t);
const isLand = c => (isType(c, 'land') || c.is_land) && !isType(c, 'creature');
const inFight = side => new Set((play?.seat?.combat ?? []).flatMap(g => g[side] ?? []).map(x => String(x.id)));

/** The line under a card's words: what it wears, its counters, and why it can't be used yet. */
function noteFor(c, zone) {
  if (zone === 'hand' && c.commander) return '👑 Commander';
  if (zone !== 'field') return '';
  return [isType(c, 'creature') && c.summoning_sick && '💤 New', ...counterWords(c), c.attachments?.length && `✨ ${c.attachments.map(a => a.name).join(', ')}`, c.copy && 'Copy'].filter(Boolean).join(' · ');
}
const bodyOf = c => c.power != null && c.toughness != null && c.power !== '' ? `${c.power}/${c.toughness}` : c.loyalty != null ? `♦${c.loyalty}` : '';
/** A card in hand that isn't offered says so when the reason is mana of a color you don't have. On his turn that is only news for something you could cast then. */
function whyNot(c, f) {
  if (!['main', 'respond'].includes(kind) || targets.has(String(c.id)) || (!isMain() && !/\bInstant\b/u.test(f?.type_line ?? '') && !/^flash\b/imu.test((c.rules ?? []).join('\n')))) return '';
  return missingMana({ ...c, mana_cost: c.mana_cost ?? f?.mana_cost }, me() ?? {});
}
const isMain = () => kind === 'main' && yours();
function cardEl(c, zone, key = String(c.id), level = 'full') {
  let e = els.get(key);
  if (!e || e.dataset.name !== c.name) {
    e = document.createElement('button'); els.set(key, e); e.dataset.name = c.name;
    e.innerHTML = '<div class="inside"></div><div class="own"></div>';
    e.onmouseenter = () => showZoom(e); e.onmouseleave = hideZoom;
    void Promise.resolve(facts(c.name)).then(() => { if (!e.isConnected) return; if (isLand(e.card)) return relay(); dress(e); trimText(e); });
  }
  e.card = c; e.zone = zone; e.level = level;
  e.onclick = () => clickCard(e.card, e);
  const id = String(c.id), how = zone === 'stack' ? (kind === 'target' && targets.has(id) ? 'aim' : '') : clickable(c), body = zone === 'pile' ? '' : bodyOf(c);
  const attacking = local.attackers.has(id) || inFight('attackers').has(id);
  e.className = ['card', isLand(c) && 'land', how, c.tapped && zone === 'field' && 'tapped', zone === 'field' && isType(c, 'creature') && c.summoning_sick && 'sick', attacking && zone === 'field' && 'attacking',
    (local.blocks.has(id) || local.pick === id || local.lands.some(l => l.id === id) || local.paying?.key === id) && 'on'].filter(Boolean).join(' ');
  const tap = local.lands.find(l => l.id === id), own = e.querySelector('.own'); own.hidden = !tap?.label; own.innerHTML = tap?.label ? rich(tap.label) : '';
  dress(e);
  e.setAttribute('aria-label', `${c.name}${body ? ` ${body}` : ''}${c.tapped ? ', tapped' : ''}${how ? ', can be clicked' : ''}${e.why ? `, ${e.why}` : ''}`);
  return e;
}
/** A land's tile can turn out wider once the catalog says what it used to tap for, so the rows are laid out again. */
let relaying; function relay() { clearTimeout(relaying); relaying = setTimeout(render, 60); }
/** What a land has to say on its tile, once the catalog can tell what it used to tap for. */
const saysOf = c => { const lines = rulesText(c.rules, c.name), said = landLines(untold(lines, c.counters?.lore), c.name); return said.length ? said : [landChange(landMana(lines), known(c.name)), noteFor(c, 'field')].filter(Boolean); };
/** Draws the face. Its words are the game's own; the catalog has the printed ones for a card the game said nothing about. */
function dress(e) {
  const c = e.card, f = known(e.dataset.name), live = rulesText(c.rules, c.name), printed = String(f?.oracle_text ?? '').split('\n').filter(Boolean), land = e.level === 'land' || e.level === 'wide';
  const lines = live.length || c.modified ? live : printed; e.why = e.zone === 'hand' ? whyNot(c, f) : '';
  const html = faceHtml({ name: c.name, cost: e.level === 'land' ? landMana(live) : land ? '' : c.mana_cost ?? f?.mana_cost ?? '', lines: e.level === 'wide' ? saysOf(c) : untold(lines, c.counters?.lore), kw: keywords(lines),
    pt: e.zone === 'pile' ? '' : bodyOf(c), up: grown(c), note: land && !live.length ? '' : e.level === 'wide' && !landLines(live, c.name).length ? '' : noteFor(c, e.zone), why: e.why }, e.level);
  const box = e.querySelector('.inside'); if (e.html !== html) { e.html = html; box.innerHTML = html; }
}
/** Every card in a row at the largest size that fits; past a readable minimum they overlap instead of scrolling. Lands stay
 * small, and one with something to say is wider while there's room. */
function lay(id, cards, zone) {
  const box = $(id), W = box.clientWidth, H = Math.min(260, box.clientHeight - (zone === 'hand' ? 12 : 10)), n = cards.length, gap = 10, lands = id.endsWith('-lands');
  const big = lands ? Math.min(H, 120) : Math.min(H * .92, 210), w = Math.max(big * (lands ? .74 : .62), Math.min(big, (W - gap * (n - 1)) / Math.max(n, 1)));
  let room = W - n * (w + gap); const wide = cards.map(c => { const extra = w * 1.15; if (!lands || room < extra || !saysOf(c).length) return false; room -= extra; return true; });
  const step = n > 1 ? Math.min(w + gap, (W - w) / (n - 1)) : 0, nodes = cards.map((c, i) => cardEl(c, zone, String(c.id), wide[i] ? 'wide' : lands ? 'land' : zone === 'hand' || (w >= 122 && step >= w) ? 'full' : 'words'));
  box.classList.toggle('tight', step > 0 && step < w);
  nodes.forEach((e, i) => { e.style.setProperty('--w', `${wide[i] ? w * 2.15 : w}px`); e.style.setProperty('--h', `${H}px`); if (lands) e.style.setProperty('--fs', `${Math.max(10, H * .118)}px`); else e.style.removeProperty('--fs'); e.style.marginLeft = i ? `${step - w}px` : '0'; });
  if (nodes.length !== box.children.length || nodes.some((e, i) => box.children[i] !== e)) box.replaceChildren(...nodes);
}

// ---------- the whole table ----------
function render() {
  matchbar();
  lobby();
  const seat = play?.seat, B = me(), S = him();
  if (!B || !S) return;
  const old = new Map([...els].filter(([, e]) => e.isConnected && e.closest('#game')).map(([id, e]) => [id, e.getBoundingClientRect()]));
  const q = p();
  kind = busy ? 'wait' : promptKind(q); targets = clickTargets(q);
  const canAttack = [...targets.values()].filter(h => h.choices.some(c => c.choice_type === 'attacker')).length;
  ctl = controlsFor(busy ? null : q, { yourTurn: yours(), phase: seat.phase, attackers: [...local.attackers], blocks: [...local.blocks], canAttack, paying: local.paying && { ...local.paying, lands: local.lands.length } });

  const mine = B.battlefield ?? [], his = S.battlefield ?? [];
  // Creatures sit nearest the middle's center; the rest of the row follows them.
  const order = list => list.filter(c => !isLand(c)).sort((a, b) => Number(isType(b, 'creature')) - Number(isType(a, 'creature')));
  lay('#steve-lands', his.filter(isLand), 'field'); lay('#steve-field', order(his), 'field');
  lay('#your-field', order(mine), 'field'); lay('#your-lands', mine.filter(isLand), 'field');
  lay('#hand', [...(Array.isArray(B.command_zone) ? B.command_zone.filter(c => c?.id && c.name).map(c => ({ ...c, commander: true })) : []), ...(B.hand ?? [])], 'hand');

  const st = $('#stack'), items = (seat.stack ?? []).slice(0, 4);
  st.replaceChildren(...items.toReversed().map(s => { const e = cardEl({ ...s, name: s.source_card ?? s.name, rules: s.rules ?? (s.ability_text ? [s.ability_text] : []) }, 'stack', `s${s.id ?? s.source_id}`); e.style.setProperty('--w', `${Math.min(st.clientWidth * .82, 170)}px`); return e; }));
  if (items.length) { const top = items[0], cap = document.createElement('div'); cap.className = 'stackcap'; cap.textContent = `${top.owner === seat.name ? 'You' : top.owner}: ${plain(top.ability_text ?? top.name).replaceAll('{this}', top.source_card ?? top.name)}${items.length > 1 ? ` (+${seat.stack.length - 1} more)` : ''}`; st.append(cap); }

  trimText($('#game'));
  if (!still.matches) for (const [id, r] of old) { const e = els.get(id); if (!e?.isConnected) continue; const n = e.getBoundingClientRect(), dx = r.left - n.left, dy = r.top - n.top; if (Math.abs(dx) + Math.abs(dy) > 3) e.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' }); }
  players(B, S, seat);

  const steve = play.steve ?? {}, waiting = !q && !busy;
  $('#game').classList.toggle('held', steve.held != null);
  bubble(steve.held != null ? '❄ …' : waiting && live() ? 'hmm…' : '');
  if (!faceTimer) $('.chibi').dataset.face = waiting && live() ? 'think' : 'idle';
  $('#frost').hidden = !steve.frozen; $('#freeze').setAttribute('aria-pressed', String(Boolean(steve.frozen))); $('#freeze span').textContent = steve.frozen ? '▶ Unfreeze' : '❄ Freeze Steve';
  const lastLine = String(seat.log ?? '').trim().split('\n').findLast(l => /^\s*- /.test(l))?.replace(/^\s*- /, '') ?? '';
  const hint = $('#hint'); hint.classList.toggle('bad', Boolean(seat.error && q)); const says = seat.error && q ? plain(seat.error) : q ? (panelKinds.includes(kind) && !local.hidden ? '' : ctl.hint) : steve.held != null ? 'Steve is frozen, holding his next move.' : lastLine || (live() ? 'Steve is thinking…' : '');
  hint.innerHTML = rich(says);
  $('#phases').innerHTML = `<em>Turn ${seat.turn ?? '–'} · ${yours() ? 'You' : seat.active || '–'}</em>` + PHASES.map(x => `<button class="ph${seat.phase === x ? ' now' : ''}" data-ph="${x}" aria-pressed="${play.prefs.stops.includes(x)}" title="Click to always stop here">${x}</button>`).join('');
  $('#every').checked = play.prefs.every;
  const go = $('#go'), alt = $('#alt'), g = q && !busy ? ctl.go : null;
  go.innerHTML = g ? `${esc(g.label)}${g.space ? '<small>Space</small>' : ''}` : busy ? '…' : steve.held != null ? 'Steve is frozen' : 'Steve is thinking…'; go.disabled = !g || Boolean(g.off);
  if (!live()) { go.textContent = match()?.phase === 'waiting' ? 'Next game' : 'New game'; go.disabled = false; }
  alt.hidden = !(q && !busy && ctl.alt); alt.textContent = ctl.alt?.label ?? '';
  panel(q); wires(); log(seat.log); ending();
}
function players(B, S, seat) {
  for (const [who, x, key] of [['steve', S, 'him'], ['you', B, 'me']]) {
    const box = $(`#life-${who}`), aim = kind === 'target' && targets.has(key); box.querySelector('b').textContent = `💖 ${x.life}`; box.classList.toggle('aim', aim);
    const extra = Object.entries(x.counters ?? {}).map(([k, n]) => `${n} ${k}`).join(' · '); box.querySelector('small').textContent = [who === 'you' ? 'You' : '', extra].filter(Boolean).join(' · ');
    const was = shown.game === play.game?.id ? shown[who] : null, d = was == null ? 0 : x.life - was;
    if (d) { const r = box.getBoundingClientRect(); popup(`${d > 0 ? '+' : '−'}${Math.abs(d)}`, r, d > 0); if (d < 0) { box.classList.remove('hit'); void box.offsetWidth; box.classList.add('hit'); if (d < -2) face(who === 'steve' ? 'oops' : 'smug', 1600); } }
    shown[who] = x.life;
    const pile = (zone, label) => { const n = (x[zone] ?? []).length, hot = (x[zone] ?? []).some(c => targets.has(String(c.id))); return zone !== 'exile' || n ? `<button class="pile" data-zone="${zone}" data-who="${who}"${hot ? ' style="border-color:var(--go);box-shadow:0 0 14px #ffcf7a77"' : ''}><b>${n}</b>${label}</button>` : ''; };
    $(`#piles-${who}`).innerHTML = `<div class="pile"><b>${x.library_size ?? '?'}</b>Library</div>${pile('graveyard', 'Grave')}${pile('exile', 'Exile')}`;
  }
  $('#life-you .pool').innerHTML = Object.entries(B.mana_pool ?? {}).filter(([, n]) => n > 0).map(([c, n]) => pip(c).repeat(Math.min(n, 9))).join('');
  const n = S.hand_size ?? 0; $('#backs').innerHTML = Array.from({ length: n }, (_, i) => `<i class="back" style="rotate:${(i - (n - 1) / 2) * 7}deg"></i>`).join('');
  const ids = new Set([...(B.battlefield ?? []), ...(S.battlefield ?? [])].map(c => String(c.id)));
  if (shown.game === play.game?.id && shown.ids) for (const id of ids) if (!shown.ids.has(id)) sparkle(els.get(id));
  shown.game = play.game?.id; shown.ids = ids;
}
function wires() {
  const svg = $('#wires'), mid = e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, lines = [], el = id => els.get(String(id));
  for (const [b, a] of local.blocks) lines.push([el(b), el(a), '#7ff0e0']);
  for (const g of play.seat.combat ?? []) for (const b of g.blockers ?? []) for (const a of g.attackers ?? []) lines.push([el(b.id), el(a.id), '#7ff0e0']);
  for (const s of play.seat.stack ?? []) for (const t of s.targets ?? []) { const who = play.seat.board.find(x => x.name === String(t.name).replace(/ \(you\)$/, '')); lines.push([el(`s${s.id ?? s.source_id}`), el(t.id)?.isConnected ? el(t.id) : who ? $(who.is_you ? '#life-you' : '#life-steve') : null, '#ff8296']); }
  const draw = () => { svg.innerHTML = lines.filter(([a, b]) => a?.isConnected && b?.isConnected).map(([a, b, col]) => { const [x, y] = mid(a), [u, v] = mid(b); return `<path d="M${x} ${y}Q${(x + u) / 2 + 40} ${(y + v) / 2} ${u} ${v}" stroke="${col}" color="${col}"/><circle cx="${u}" cy="${v}" r="9" fill="${col}"/>`; }).join(''); }; draw(); if (lines.length) setTimeout(draw, 300);
}

// ---------- questions that need their own panel ----------
const panelKinds = ['mulligan', 'ask', 'pick', 'amount', 'split', 'pile'];
let panelFor = null;
function panel(q) {
  const box = $('#panel'), back = $('#peekboard'), extra = $('#extra');
  const visible = new Set([...document.querySelectorAll('#game .card')].map(e => String(e.card.id)));
  const off = q && !busy ? offTable(q, visible) : [];
  extra.hidden = !(['main', 'respond', 'attack', 'block'].includes(kind) && off.length); extra.textContent = `✨ Also playable: ${off.length === 1 ? off[0].name : off.length}`; extra.cards = off;
  const need = q && !busy && !local.paying && (panelKinds.includes(kind) || (['target', 'mana'].includes(kind) && off.length));
  if (!need) { box.hidden = back.hidden = true; panelFor = null; return; }
  if (local.hidden) { box.hidden = true; back.hidden = false; return; }
  back.hidden = true;
  if (panelFor === q.id) { box.hidden = false; return; }
  panelFor = q.id; box.className = '';
  const title = plain(kind === 'mulligan' ? 'Keep this hand?' : q.message) || 'Choose one';
  box.innerHTML = `<h3><span>${rich(title)}</span><button class="mini" data-hide>👁 Table</button></h3>${q.detail ? `<p>${rich(plain(q.detail))}</p>` : ''}`;
  const add = html => { const d = document.createElement('div'); d.innerHTML = html; const n = d.firstElementChild; box.append(n); return n; };
  const answers = list => { const row = add('<div class="answers"></div>'); for (const [label, reply, yes] of list) { const b = document.createElement('button'); b.innerHTML = rich(label); if (yes) b.className = 'yes'; b.onclick = () => answer(typeof reply === 'function' ? reply() : reply); row.append(b); } return row; };
  const cards = (list, into, onPick) => list.forEach((c, i) => { const e = cardEl({ ...c, id: c.id ?? `x${i}` }, 'pile', `q${q.id}-${c.id ?? i}`, 'words'); if (onPick) { e.classList.add('aim'); e.onclick = () => { hideZoom(); onPick(c); }; } into.append(e); });
  const key = c => ({ choice: String(c.id ?? c.index) });
  if (kind === 'mulligan') { box.classList.add('wide'); cards(q.your_hand ?? me()?.hand ?? [], add('<div class="deck"></div>')); const down = /down to (\d+)/i.exec(q.message)?.[1]; answers([[down ? `Mulligan to ${down}` : 'Mulligan', { choice: 'yes' }], ['Keep it', { choice: 'no' }, true]]); }
  else if (kind === 'ask') answers([[plain(q.no_label) || 'No', { choice: 'no' }], [plain(q.yes_label) || 'Yes', { choice: 'yes' }, true]]);
  else if (kind === 'amount') {
    const min = q.min ?? 0, max = q.max ?? 99, row = add(`<div class="count"><span>${max < 1e6 ? `${min} to ${max}` : `${min} or more`}</span><span><button data-d="-1">−</button><input type="number" value="${min}" min="${min}" max="${max}" aria-label="Amount"/><button data-d="1">+</button></span></div>`), input = row.querySelector('input');
    row.querySelectorAll('button').forEach(b => { b.onclick = () => { input.value = Math.max(min, Math.min(max, +input.value + +b.dataset.d)); }; }); answers([['That many', () => ({ amount: Math.trunc(+input.value) }), true]]);
  } else if (kind === 'split') {
    const inputs = (q.items ?? []).map(it => { const row = add(`<div class="count"><span>${rich(plain(it.description))}</span><span><button data-d="-1">−</button><input type="number" value="${it.default ?? it.min ?? 0}" aria-label="Amount"/><button data-d="1">+</button></span></div>`), input = row.querySelector('input'); row.querySelectorAll('button').forEach(b => { b.onclick = () => { input.value = Math.max(it.min ?? 0, Math.min(it.max ?? 999, +input.value + +b.dataset.d)); sum(); }; }); input.oninput = () => sum(); return input; });
    const note = add('<p></p>'), row = answers([['Done', () => ({ amounts: inputs.map(x => Math.trunc(+x.value)) }), true]]);
    const sum = () => { const n = inputs.reduce((s, x) => s + +x.value, 0), lo = q.total_min ?? 0, hi = q.total_max ?? Infinity; note.textContent = `${n} given out. It has to be ${lo === hi ? lo : hi === Infinity ? `at least ${lo}` : `${lo} to ${hi}`}.`; row.querySelector('button').disabled = n < lo || n > hi; }; sum();
  } else if (kind === 'pile') { box.classList.add('wide'); [q.pile1, q.pile2].forEach((list, i) => { const d = add('<div class="pileof"><div class="deck"></div></div>'); cards(list ?? [], d.firstElementChild); const b = document.createElement('button'); b.className = 'opt'; b.textContent = `Take pile ${i + 1}`; b.onclick = () => answer({ pile: i + 1 }); d.append(b); }); }
  else {
    const list = kind === 'pick' ? q.choices : off, withCards = list.filter(c => c.id != null && c.name && c.choice_type == null);
    if (withCards.length) { if (withCards.length > 4) box.classList.add('wide'); cards(withCards, add('<div class="deck"></div>'), c => answer(key(c))); }
    const rest = list.filter(c => !withCards.includes(c));
    // Naming a creature type can offer hundreds: typing narrows the list, and Enter names anything.
    if (/text=/.test(q.respond_with ?? '') || rest.length > 12) { const w = add('<input class="word" placeholder="Type to find it" aria-label="Type a name"/>'); w.oninput = () => { for (const b of box.querySelectorAll('.opt')) b.hidden = !b.textContent.toLowerCase().includes(w.value.trim().toLowerCase()); }; w.onkeydown = e => { if (e.key !== 'Enter' || !w.value.trim()) return; const seen = [...box.querySelectorAll('.opt')].filter(b => !b.hidden); if (seen.length === 1) seen[0].click(); else answer({ text: w.value.trim() }); }; }
    if (rest.length) { const opts = add('<div class="opts"></div>'); for (const c of rest) { const b = document.createElement('button'); b.className = 'opt'; b.innerHTML = rich(plain(c.description ?? [c.name, c.count && `×${c.count}`, c.ability].filter(Boolean).join(' '))); b.onclick = () => answer(key(c)); opts.append(b); } }
    if (kind === 'pick' && q.action_type === 'GAME_CHOOSE_ABILITY') answers([['Never mind', { choice: 'no' }]]);
    if (kind === 'target' && !ctl.go.off) answers([[ctl.go.label, { choice: 'no' }]]);
  }
  box.hidden = false; box.scrollTop = 0;
  // A few actions on the card he just clicked open right above it; everything else opens in the middle.
  const from = lastClick && Date.now() - lastClick.at < 20000 && kind === 'pick' && !box.classList.contains('wide') ? els.get(lastClick.id) : null, r = from?.isConnected ? from.getBoundingClientRect() : null;
  const x = r ? r.left + r.width / 2 : innerWidth / 2, y = r ? r.top - 10 - box.offsetHeight : (innerHeight - box.offsetHeight) * .42;
  // Floating mana sits by the big button, out of the way of the lands it's an alternative to.
  if (kind === 'mana') { const g = $('#act').getBoundingClientRect(); box.style.left = `${innerWidth - box.offsetWidth - 10}px`; box.style.top = `${Math.max(8, g.top - box.offsetHeight - 10)}px`; return; }
  box.style.left = `${Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, x - box.offsetWidth / 2))}px`; box.style.top = `${Math.max(8, y)}px`;
}
function tray(title, list, near) {
  const t = $('#tray'); t.innerHTML = `<h3>${esc(title)} <button class="x" aria-label="Close">✕</button></h3>`;
  for (const c of list) { const e = cardEl(c, 'pile', `t${c.id}`, 'words'); e.style.marginLeft = 0; e.style.setProperty('--w', '92px'); t.append(e); }
  if (!list.length) t.append('Empty'); t.style.top = near === 'you' ? 'auto' : '24vh'; t.style.bottom = near === 'you' ? '32vh' : 'auto'; t.style.maxHeight = '50vh'; t.style.overflow = 'auto'; t.hidden = false; t.querySelector('.x').onclick = () => { t.hidden = true; };
}

// ---------- hover ----------
let zoomTimer; function hideZoom() { clearTimeout(zoomTimer); $('#zoom').hidden = true; }
function showZoom(e) {
  clearTimeout(zoomTimer); zoomTimer = setTimeout(async () => {
    const f = await facts(e.dataset.name); if (!e.matches(':hover')) return; const c = e.card, z = $('#zoom'), notes = [];
    if (c.summoning_sick && isType(c, 'creature') && e.zone === 'field') notes.push('Just arrived: can’t attack yet'); if (c.attachments?.length) notes.push(`Wearing ${c.attachments.map(a => a.name).join(', ')}`); if (c.attached_to) notes.push(`On ${c.attached_to}`);
    const counters = Object.entries(c.counters ?? {}).map(([k, n]) => `${n} ${k}`).join(', '); if (counters) notes.push(`Counters: ${counters}`); if (c.copy) notes.push('A copy');
    for (const x of targets.get(String(c.id))?.choices ?? []) for (const a of x.playable_abilities ?? []) notes.push(`✦ ${plain(a)}`);
z.innerHTML = zoomHtml({ name: c.name, cost: c.mana_cost, lines: rulesText(c.rules, c.name), types: c.card_types, pt: bodyOf(c), notes: [...notes, e.why && `Can’t cast it: ${e.why.toLowerCase()}`] }, f);
    z.style.zIndex = 60; z.hidden = false; const r = e.getBoundingClientRect(), side = !$('#drawer').hidden || !$('#logbox').hidden;
    z.style.left = side || r.left + r.width / 2 < innerWidth / 2 ? `${innerWidth - z.offsetWidth - 10}px` : '10px'; z.style.top = `${Math.max(8, Math.min(innerHeight - z.offsetHeight - 8, innerHeight * .46 - z.offsetHeight / 2))}px`;
  }, 260);
}

// ---------- small effects ----------
let faceTimer; function face(f, ms) { clearTimeout(faceTimer); $('.chibi').dataset.face = f; faceTimer = setTimeout(() => { faceTimer = null; render(); }, ms); }
function bubble(t) { $('#bubble').hidden = !t; $('#bubble').textContent = t; }
function popup(text, r, good) { const e = document.createElement('div'); e.className = `pop${good ? ' good' : ''}`; e.textContent = text; e.style.left = `${r.left + r.width / 2 - 18}px`; e.style.top = `${r.top}px`; document.body.append(e); setTimeout(() => e.remove(), 1100); }
function sparkle(e) { if (!e?.isConnected || still.matches) return; const r = e.getBoundingClientRect(); for (let i = 0; i < 14; i++) { const s = document.createElement('i'); s.className = 'spark'; s.textContent = '✦'; s.style.cssText = `left:${r.left + Math.random() * r.width}px;top:${r.top + Math.random() * r.height}px;--dx:${(Math.random() - .5) * 170}px;--dy:${(Math.random() - .5) * 170}px;color:${['#ffe1a6', '#ff9fd2', '#c9a6ff'][i % 3]}`; document.body.append(s); setTimeout(() => s.remove(), 800); } }
let toastTimer; function toast(t) { const e = $('#toast'); e.textContent = plain(t); e.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { e.hidden = true; }, 3200); }
const copy = text => navigator.clipboard?.writeText(text).then(() => toast('Copied. Paste it to Claude.'), () => toast('Couldn’t copy.'));
function log(text) { const b = $('#logbox'); if (b.hidden || b.dataset.len === String(text?.length)) return; b.dataset.len = text?.length; b.innerHTML = String(text ?? '').split('\n').map(l => (/^Turn/.test(l) ? `<b>${esc(l)}</b>` : /^\s*- /.test(l) ? `<div>${esc(l.replace(/^\s*- /, ''))}</div>` : '')).join('') || 'Nothing yet.'; b.scrollTop = b.scrollHeight; }

// ---------- peek, flag, freeze ----------
let head = null, headTimer;
function drawerSoon() { clearTimeout(headTimer); headTimer = setTimeout(drawer, 120); }
async function look() { try { head = await api('/api/play/peek'); } catch { head = null; } return head; }
const flagOf = n => (play?.steve?.flags ?? []).find(f => f.n === n);
async function drawer() {
  const box = $('#drawer'), open = $('#peek').getAttribute('aria-pressed') === 'true'; box.hidden = !open; if (!open) return;
  const h = await look(), top = box.scrollTop, up = h?.upcoming, d = up ?? h?.decisions[0], rest = (h?.decisions ?? []).filter(x => x !== d);
  box.innerHTML = `<h3>Inside Steve's head <span><button class="mini" data-pop title="His whole planner in its own window. His hand starts covered.">↗ Pop out</button> <button class="x" data-close aria-label="Close">✕</button></span></h3>`
    + (d ? `<div class="now"><label>${up ? (up.held ? 'Frozen, about to' : 'About to') : 'Last decision'} · #${d.n}</label><b>${esc(up ? up.what : d.move)}</b><label>Why</label>${esc(d.why || 'He gave no reason.')}<label>What he could have done</label>${d.options.map(esc).join(' · ') || 'Nothing else'}</div>` : '<p>He hasn\'t decided anything yet.</p>')
    + `<div class="now" style="border-color:var(--border);background:#2b1c3799"><label>His hand</label>${(h?.hand ?? []).map(esc).join(', ') || 'Empty'}<label>His plan</label><div style="white-space:pre-wrap">${esc(h?.plan || 'No plan yet.')}</div></div>${d ? '<div class="btns"><button data-copy>Copy for Claude</button></div>' : ''}`
    + (rest.length ? '<label>Earlier · click one to flag it</label>' : '') + rest.map(x => `<button class="dec${flagOf(x.n) ? ' fl' : ''}" data-dec="${x.n}">${flagOf(x.n) ? '🚩 ' : ''}<b>#${x.n} ${esc(x.move)}</b><p>${esc(x.why)}</p></button>`).join(''); box.scrollTop = top;
}
function togglePeek(on) { const b = $('#peek'); b.setAttribute('aria-pressed', String(on ?? b.getAttribute('aria-pressed') !== 'true')); if (b.getAttribute('aria-pressed') === 'true') { $('#logbox').hidden = true; talk.toggle(false); } void drawer(); }
async function toggleFreeze() { if (!live()) return toast('Steve isn’t playing.'); const on = !play.steve?.frozen; if (await post('freeze', { on })) toast(on ? (play.steve.held != null ? 'Frozen. His move hasn’t happened yet.' : 'Frozen. He’ll hold at his next move.') : 'Steve is back.'); }
async function openFlag(n) {
  const held = play?.steve?.held; n ??= held ?? play?.steve?.last;
  if (n == null) return toast('Steve hasn’t done anything yet.');
  const h = await look(), row = h?.decisions.find(d => d.n === n), box = $('#flagbox'), had = flagOf(n); let sort = had?.kind ?? '';
  box.innerHTML = `<h3>🚩 #${n} · ${esc(row?.move ?? 'the move he’s holding')}</h3><p>What went wrong?</p><div class="chips">${['Bad attack', 'Bad block', 'Wasted a card', 'Misread the board', 'Too slow', 'Just weird'].map(t => `<button class="${t === sort ? 'sel' : ''}">${t}</button>`).join('')}</div><textarea placeholder="Optional note">${esc(had?.note)}</textarea><div class="btns"><button data-no>Cancel</button><button class="yes">Save flag</button></div>`; box.hidden = false;
  box.querySelectorAll('.chips button').forEach(b => { b.onclick = () => { sort = b.textContent; box.querySelectorAll('.chips button').forEach(x => x.classList.toggle('sel', x === b)); }; });
  box.querySelector('[data-no]').onclick = () => { box.hidden = true; };
  box.querySelector('.yes').onclick = async () => { if (await post('flag', { n, kind: sort, note: box.querySelector('textarea').value.trim() })) { box.hidden = true; toast(`Flagged #${n}. The game keeps going.`); } };
}
const flagText = () => `I played Steve in game ${play.game.id} (data/magic/games/${play.game.id}, notes in flags.jsonl). Look at ${play.steve.flags.map(f => `#${f.n} turn ${f.turn}: ${f.move}. He said: "${f.why}". I flagged it: ${[f.kind, f.note].filter(Boolean).join(', ') || 'no note'}`).join('\n')}`;

// ---------- before and after ----------
let decks = [], seatPick = 'you', format = localStorage.playFormat === 'commander' ? 'commander' : 'modern', dismissed = null;
const chosen = () => { try { return JSON.parse(localStorage[`playDecks-${format}`] ?? '{}'); } catch { return {}; } };
async function loadDecks() { try { decks = (await api(`/api/commander/decks?format=${format}`)).choices.filter(d => d.legal !== false); } catch (e) { decks = []; note(e.message, true); } drawDecks(); lobby(); }
function note(t, bad) { const e = $('#lobbynote'); e.textContent = t; e.classList.toggle('bad', Boolean(bad)); }
function drawDecks() {
  const want = $('#search').value.trim().toLowerCase(), pick = chosen(); document.querySelectorAll('#format button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === format)));
  for (const who of ['steve', 'you']) { const b = $(`#pick-${who}`), d = decks.find(x => x.ref === pick[who]); b.setAttribute('aria-pressed', String(who === seatPick)); b.querySelector('b').textContent = d?.name ?? 'Pick a deck'; b.style.backgroundImage = d ? art(d.cover || d.commander) : ''; }
  $('#decks').replaceChildren(...decks.filter(d => !want || [d.name, d.commander, d.subtitle, d.archetype].join(' ').toLowerCase().includes(want)).map(d => { const b = document.createElement('button'); b.className = `deckt${pick[seatPick] === d.ref ? ' sel' : ''}`; b.style.backgroundImage = art(d.cover || d.commander); b.title = [d.name, d.subtitle].filter(Boolean).join(' · '); b.innerHTML = `<b>${esc(d.name)}</b>`; b.onclick = () => choose(d.ref, b); return b; }));
}
function choose(ref, el) { const pick = chosen(); pick[seatPick] = ref; localStorage[`playDecks-${format}`] = JSON.stringify(pick); const other = seatPick === 'you' ? 'steve' : 'you'; if (!pick[other]) seatPick = other; if (el) sparkle(el); drawDecks(); lobby(); }
let dealing = false;
function lobby() {
  const g = play?.game, box = $('#lobby'), pick = chosen(), ready = decks.some(d => d.ref === pick.steve) && decks.some(d => d.ref === pick.you), other = play?.busy && !live(), table = Boolean(g?.status === 'running' && me());
  box.hidden = table || (g != null && !live() && watched === g.id && dismissed !== g.id && Boolean(me()));
  const opening = dealing || live(); $('#dealme').disabled = !play || !ready || Boolean(other) || opening; $('#dealme').textContent = opening ? 'Shuffling…' : 'Deal me in';
  if (!play) note('This page needs a newer Steve than the one running. Restart Start Steve.bat once he’s done with his games.');
  else if (opening) note(g?.starting ? `${g.starting}…` : 'Opening the table. This takes a minute.'); else if (play.match?.phase === 'waiting') note(`Waiting for ${Object.values(play.match.seats).filter(s => !s.ready).map(s => s.name).join(' and ') || 'the dealer'} to sit down for game ${play.match.number}.`); else if (other) note('Steve is busy with another game or run. Stop it on the Setup screen, or come back when it’s done.'); else if (g?.status === 'failed' && watched === g.id) note(`The last game fell over: ${g.error}`, true); else if (!$('#lobbynote').classList.contains('bad')) note('');
}
/** The match around the game: a paw for each win, his on one side and yours on the other. */
const match = () => play?.match ?? null;
const paws = (n, need) => Array.from({ length: need }, (_, i) => `<i class="paw${i < n ? ' won' : ''}">🐾</i>`).join('');
const other = m => m.seats.guest.name === 'Brad' ? 'You' : m.seats.guest.name;
function matchbar() {
  // A single game dealt after a match is not part of it, so the old score stays away.
  const m = match(), bar = $('#matchbar'), show = m && m.best_of > 1 && (live() ? m.current === play.game.id || m.games.some(g => g.id === play.game.id) : m.phase !== 'over'); bar.hidden = !show; if (!show) { bar.dataset.of = ''; return; }
  const of = JSON.stringify([m.id, m.score, m.number, m.phase]); if (bar.dataset.of === of) return; const won = bar.dataset.of && bar.dataset.of !== of && m.phase === 'waiting'; bar.dataset.of = of;
  bar.innerHTML = `<b>Game ${m.number}</b><small>best of ${m.best_of}</small><span>Steve</span><em>${paws(m.score.steve, m.need)}</em><span>${esc(other(m))}</span><em>${paws(m.score.guest, m.need)}</em>`; if (won) sparkle(bar);
}
const VOID = { quiet: 'Someone went quiet, so this one doesn’t count.', broken: 'The table broke, so this one doesn’t count.', no_winner: 'Nobody won, so this one doesn’t count.', stopped: 'Stopped, so this one doesn’t count.' };
async function sitDown() { const g = play.game; els.clear(); shown = {}; $('#over').hidden = true; dismissed = g?.id ?? null; await post('checkin', { seat: 'guest', ready: true, ...(g && { heard: g.id }) }); }
let bestOf = [1, 3, 5].includes(+localStorage.playBestOf) ? +localStorage.playBestOf : 1;
function drawBestOf() { document.querySelectorAll('#bestof button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.n === bestOf))); }
async function deal() {
  const pick = chosen(); dealing = true; dismissed = play?.game?.id ?? null; $('#over').hidden = true; note(''); lobby();
  try {
    // The same settings as the runs he's measured on: no memory, no shared knowledge, both tactical reads.
    // An agent in Steve's chair can talk, and talk belongs to a match, so even one game is a match then.
    const asMatch = bestOf > 1 || $('#brain').value === 'agent';
    await api(asMatch ? '/api/commander/match' : '/api/commander/deal', { ...(asMatch && { best_of: bestOf }), format, steve: pick.steve, opponent: pick.you, opponent_pilot: 'brad', provider: $('#brain').value, ...($('#brain').value === 'agent' && { model: 'claude' }), run: 'benchmark', temperature: 0.2, shared: false, deck_memory: 'empty', tactical_review: 'both' });
    els.clear(); shown = {}; $('#over').hidden = true;
  } catch (e) { note(e.message, true); } finally { dealing = false; await refresh(); lobby(); }
}
function ending() {
  const g = play.game, box = $('#over'); if (!g || live() || watched !== g.id || dismissed === g.id || box.dataset.seen === g.id || !me()) { box.hidden = true; return; }
  const m = match()?.games.some(x => x.id === g.id) ? match() : null; if (match()?.current === g.id) return;   // not scored yet
  const key = `${g.id}${play.steve.flags.length}${m ? m.phase + m.seats.guest.ready : ''}`;
  if (!box.hidden && box.dataset.game === key) return;
  const w = g.result?.winner, stopped = g.status === 'failed' || g.result?.end_reason === 'stopped', flags = play.steve.flags.length;
  box.dataset.game = key; if (!stopped && !g.quiet) face(w === 'steve' ? 'smug' : 'oops', 6000);
  box.innerHTML = `<h1>${m && m.phase === 'over' && m.score.guest >= m.need ? 'You took the match! 🏆' : m && m.phase === 'over' && m.score.steve >= m.need ? 'Steve takes the match 😼' : g.quiet ? 'No contest' : stopped ? 'Game stopped' : w === 'opponent' ? 'You got him! 🎉' : w === 'steve' ? 'Steve wins 😼' : 'It’s over'}</h1>${m ? `<p class="score"><b>Steve</b>${paws(m.score.steve, m.need)}<span>${m.score.steve}–${m.score.guest}</span>${paws(m.score.guest, m.need)}<b>${esc(other(m))}</b></p>` : ''}<p>${esc(m?.games.at(-1)?.void ? VOID[m.games.at(-1).void] : g.status === 'failed' ? g.error : flags ? `${flags} flagged move${flags > 1 ? 's' : ''} saved with this game.` : 'No moves flagged.')}</p><div class="answers">${m && m.phase !== 'over' ? `<button data-next ${m.seats.guest.ready ? 'disabled' : ''}>${m.seats.guest.ready ? 'Shuffling…' : `Ready for game ${m.number}`}</button>` : '<button data-again>Deal again</button>'}${flags ? '<button class="quiet" data-flags>Copy flags for Claude</button>' : ''}${play.talk ? '<button class="quiet" data-talk>💬 Say something</button>' : ''}<button class="quiet" data-look>Look at the table</button>${m && m.phase !== 'over' ? '<button class="quiet" data-endmatch>End the match</button>' : '<button class="quiet" data-lobby>Change decks</button>'}</div>`;
  box.hidden = false;
  box.querySelector('[data-next]')?.addEventListener('click', sitDown);
  box.querySelector('[data-endmatch]')?.addEventListener('click', async () => { try { await api('/api/commander/stop', {}); } catch (e) { toast(e.message); } dismissed = g.id; box.hidden = true; await refresh(); lobby(); });
  if (box.querySelector('[data-again]')) box.querySelector('[data-again]').onclick = deal; if (box.querySelector('[data-lobby]')) box.querySelector('[data-lobby]').onclick = () => { dismissed = g.id; box.hidden = true; lobby(); };
  box.querySelector('[data-talk]')?.addEventListener('click', () => talk.toggle(true));
  box.querySelector('[data-look]').onclick = () => { box.hidden = true; box.dataset.seen = g.id; }; box.querySelector('[data-flags]')?.addEventListener('click', () => copy(flagText()));
}

// ---------- wiring ----------
$('#go').onclick = () => { if (play && !live() && match()?.phase === 'waiting') { delete $('#over').dataset.seen; ending(); } else if (play && !live()) { dismissed = play.game?.id; lobby(); } else press('go'); };
$('#alt').onclick = () => press('alt');
$('#flag').onclick = () => openFlag(); $('#freeze').onclick = toggleFreeze; $('#peek').onclick = () => togglePeek();
$('#logbtn').onclick = () => { const b = $('#logbox'); b.hidden = !b.hidden; if (!b.hidden) { togglePeek(false); talk.toggle(false); b.dataset.len = ''; log(play?.seat?.log); } };
$('#concede').onclick = async e => { const b = e.currentTarget; if (!live()) return; if (b.dataset.sure) { delete b.dataset.sure; b.textContent = '🏳 Concede'; return post('concede'); } b.dataset.sure = 1; b.textContent = '🏳 Sure? Click again'; setTimeout(() => { delete b.dataset.sure; b.textContent = '🏳 Concede'; }, 3000); };
$('#extra').onclick = () => tray('Also playable', $('#extra').cards, 'you');
$('#every').onchange = e => post('prefs', { every: e.target.checked });
$('#bylands').checked = localStorage.playByLands === '1'; $('#bylands').onchange = e => { localStorage.playByLands = e.target.checked ? '1' : ''; };
$('#life-steve').onclick = () => clickPlayer('him'); $('#life-you').onclick = () => clickPlayer('me');
$('#peekboard').onclick = () => { local.hidden = false; panelFor = null; render(); };
$('#dealme').onclick = deal; $('#search').oninput = drawDecks; $('#random').onclick = () => { if (decks.length) choose(decks[Math.floor(Math.random() * decks.length)].ref); };
for (const who of ['steve', 'you']) $(`#pick-${who}`).onclick = () => { seatPick = who; drawDecks(); };
document.querySelectorAll('#bestof button').forEach(b => { b.onclick = () => { bestOf = +b.dataset.n; localStorage.playBestOf = bestOf; drawBestOf(); }; }); drawBestOf();
document.querySelectorAll('#format button').forEach(b => { b.onclick = () => { format = b.dataset.f; localStorage.playFormat = format; void loadDecks(); }; });
document.addEventListener('click', e => {
  const t = e.target, ph = t.closest('[data-ph]'), z = t.closest('[data-zone]'), dec = t.closest('[data-dec]');
  if (ph) { const s = new Set(play.prefs.stops), x = ph.dataset.ph; s.has(x) ? s.delete(x) : s.add(x); void post('prefs', { stops: [...s] }); }
  if (z) { const who = z.dataset.who, name = z.dataset.zone, box = $('#tray'), k = who + name; if (!box.hidden && box.dataset.of === k) box.hidden = true; else { box.dataset.of = k; tray(`${who === 'you' ? 'Your' : 'Steve’s'} ${name}`, (who === 'you' ? me() : him())?.[name] ?? [], who); } }
  if (dec) void openFlag(+dec.dataset.dec); if (t.closest('[data-close]')) togglePeek(false);
  if (t.closest('[data-hide]')) { local.hidden = true; render(); }
  if (t.closest('[data-pop]')) window.open('/planner.html', 'steve-planner', 'popup,width=680,height=980');
  if (t.closest('[data-copy]') && head) { const u = head.upcoming, d = u ?? head.decisions[0]; copy(`Look at Steve's decision #${d.n} in game ${play.game.id}: ${u ? u.what : d.move}. He said: "${d.why}". He could have done: ${d.options.join(', ')}.`); }
});
document.addEventListener('keydown', e => {
  if (e.target.matches('textarea, input:not([type=checkbox]), select')) { if (e.key === 'Escape') { $('#flagbox').hidden = true; if (e.target.id === 'talkinput') talk.toggle(false); } return; } if (e.ctrlKey || e.metaKey || e.altKey || !$('#lobby').hidden) return;
  const k = e.key.toLowerCase();
  // Space only presses buttons that give nothing up, and never one that appeared under his thumb a moment ago.
  if (k === ' ') { e.preventDefault(); if (!e.repeat && ctl.go?.space && Date.now() - local.at > 350) press('go'); }
  else if (k === 'f') { e.preventDefault(); void openFlag(); } else if (k === 'z') void toggleFreeze(); else if (k === 'p') togglePeek(); else if (k === 'l') $('#logbtn').click(); else if (k === 't' && !$('#talkbtn').hidden) { e.preventDefault(); talk.toggle(); }
  else if (k === 'escape') { if (local.paying) press('alt'); local.pick = null; $('#tray').hidden = $('#flagbox').hidden = true; render(); }
});
addEventListener('resize', () => render());
setInterval(() => { if (!$('#lobby').hidden && !live()) void refresh(); }, 8000);
void loadDecks(); connect();
