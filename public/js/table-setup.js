/**
 * New game, at the Table (/stream.html, 2026-12-30, Brad: "we don't need three places"). The only place a game or a run is
 * dealt from: pick a board, fill the chairs, deal. The rules about who can sit where are in table-plan.js.
 */
import { appOf, APPS, castFor, chair, connectStep, CONTROLLERS, formatOf, fresh, idOf, inviteFor, MEMORY, mixedUp, needsDoor, planGame, playerFor, PLAYERS, playsMagic, podBatch, mcpInvite, reasons, room, SEATS, SHAPES, shortModel, tableInvite } from './table-plan.js';
import { liveRun, pastRuns, progress } from './run-results.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const FACES = ['🐱', '🦊', '🦉', '🐬', '🐙', '🐰', '🎧', '🤖', '🐸', '🐼', '🦄', '🐉', '👻', '🦇'], COLORS = ['#ff8fce', '#ff9f7a', '#7be8cf', '#8fb6ff', '#a6e88f', '#cfaeff', '#ffd37a', '#ff8296', '#b9b3c9'];
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } };
const PIPS = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' }, STARS = 'magic_commander_favs';
/** A chair or player saved under a built-in name that has changed since. A name somebody typed is theirs. */
const renamed = (who, name) => ({ claude: 'Claude', gemma: 'Gemma' })[who] === name;
const and = names => names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const LENGTH = [[1, 'One game'], [3, 'Best of 3'], [5, 'Best of 5'], [7, 'Best of 7']];

/** page: { root, sheet, morph(a, b), toast(text), burst(el, n), go(view), look(), stream: { hands, cam, talk }, changed() }. look() asks the server about the pod now. */
export function createSetup(page) {
  const { root, sheet } = page, $ = s => root.querySelector(s);
  let s = tidy(read('magic-table-setup', null)), players = { ...PLAYERS, ...read('magic-table-players', {}) }, cast = read('magic-table-cast', null), pod = null;
  let decks = { modern: [], commander: [] }, ready = null, runs = [], runBusy = false, play = null, table = null, dealing = false, trouble = '', offline = '', picked = null, invited = new Set(), poll = null, find = { text: '', arch: '', colors: new Set() }, target = 0, door = null, doorBusy = false, reading = null;
  // A player from before IDs and apps gets both. Whoever is new is written back the first time it changes.
  for (const [k, p] of Object.entries(players)) if (PLAYERS[k] && mixedUp({ ...PLAYERS[k], ...p, id: idOf(k, PLAYERS[k]) })) players[k] = PLAYERS[k];
  for (const [k, p] of Object.entries(players)) players[k] = { ...PLAYERS[k], ...p, id: idOf(k, { ...PLAYERS[k], ...p }), ...((p.ctl === 'agent' && !p.app) && { app: PLAYERS[k]?.app ?? 'cli' }) };

  for (const [k, p] of Object.entries(players)) if (renamed(k, p.name)) players[k] = { ...p, name: PLAYERS[k].name };

  /** What was saved, with anything a newer page doesn't know put back to normal. */
  function tidy(old) {
    const base = fresh();
    if (!old?.chairs) return base;
    const out = { ...base, ...old, format: { ...base.format, ...old.format }, test: { ...base.test, ...old.test } };
    if (!SEATS[out.board]) out.board = 'duel';
    if (!SHAPES[out.shape]) out.shape = 'gauntlet';
    out.test.mode = 'benchmark';   // a bench measures; learning from it is parked
    const whose = was => (was.id ? {} : { id: idOf(PLAYERS[was.who] ? was.who : was.name, PLAYERS[was.who]), app: PLAYERS[was.who]?.app ?? (was.ctl === 'agent' ? 'cli' : null), social: 'write' });
    const right = c => { const k = mixedUp(c); return k ? { ...chair(k), harness: c.harness, decks: c.decks } : c; };
    out.chairs = Object.fromEntries(Object.entries(base.chairs).map(([b, seats]) => [b, seats.map((c, i) => { const was = old.chairs[b]?.[i]; return was && CONTROLLERS[was.ctl] ? right({ ...c, ...whose(was), ...was, ...(renamed(was.who, was.name) && { name: PLAYERS[was.who].name }), decks: { modern: was.decks?.modern ?? [], commander: was.decks?.commander ?? [] } }) : c; })]));
    return out;
  }
  const chairs = () => s.chairs[s.board], format = () => formatOf(s), legal = () => decks[format()], byRef = ref => legal().find(d => d.ref === ref);
  const art = d => `style="background-image:url('${esc(d.art || `/api/magic/art?name=${encodeURIComponent(d.cover || d.commander || d.name).replace(/'/g, '%27')}`)}')"`;
  const save = () => write('magic-table-setup', s), changed = () => { trouble = ''; save(); draw(); };
  const showing = () => !root.hidden;

  async function api(path, body, headers = {}) {
    const res = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ ok: false, error: 'The server didn’t answer.' }));
    if (!data.ok) throw new Error(data.error || 'That didn’t work.');
    return data;
  }
  async function loadDecks() {
    const [modern, commander] = await Promise.all(['modern', 'commander'].map(f => api(`/api/commander/decks?format=${f}`)));
    decks = { modern: modern.choices.filter(d => d.legal !== false), commander: commander.choices.filter(d => d.legal !== false) };
    for (const seats of Object.values(s.chairs)) for (const c of seats) for (const f of ['modern', 'commander']) c.decks[f] = c.decks[f].filter(ref => decks[f].some(d => d.ref === ref));
  }
  const savePlayers = () => write('magic-table-players', players);
  /** A chair's player, saved as it is now: a new name or face is still the same player, with the same memories, on every board. */
  function keepPlayer(c) {
    const k = Object.keys(players).find(k => players[k].id === c.id); if (!k) return;
    const now = { name: c.name, face: c.face, c: c.c, app: c.app, social: c.social }; Object.assign(players[k], now);
    for (const seats of Object.values(s.chairs)) for (const o of seats) if (o.id === c.id) Object.assign(o, now);
    savePlayers();
  }
  const loadReady = async () => { ready = await api('/api/magic/setup-status?ready=1'); };
  const loadRuns = async () => { const r = await api('/api/commander/runs'); runs = r.runs; runBusy = r.busy; };
  const each = async (...jobs) => { const failed = (await Promise.allSettled(jobs.map(j => j()))).find(r => r.status === 'rejected'); offline = failed ? 'The server isn’t answering. Is Steve running?' : ''; if (failed && !(failed.reason instanceof TypeError)) offline = failed.reason.message; draw(); };

  // ---------- what is happening at the table ----------
  const gameOn = () => ['starting', 'running'].includes(play?.game?.status ?? '') || Boolean(table?.active) || Boolean(pod?.active);
  const waiting = () => (play?.match?.phase === 'waiting' ? play.match : null);
  /** A match this page dealt, whose agents are still sitting down. Its chairs stay as they were dealt. */
  const ours = () => (waiting() && cast?.match === waiting().id && s.board === 'duel' ? waiting() : null);
  /** The pod dealt from this browser, with every key to it: { id, operator, keys, person, names, faces }. Read fresh, so a second tab knows it too. */
  const mine = () => read('magic-table-pod', null);
  /** That pod while its agents are still sitting down, or null. */
  const open4 = () => { const t = s.board === 'pod' && pod?.active ? pod.table : null; return t && mine()?.id === t.id ? t : null; };
  const away = t => t.chairs.filter(c => c.agent && !c.seated);
  const busy = () => dealing || gameOn() || Boolean(waiting()) || runBusy;

  /** Two models may both use Steve's reasoning. An agent can't yet, so when chair i takes it, an agent across plays on its own. `asked`: he pressed the button himself, so it isn't undone. */
  function settle(i, asked = false) {
    const c = chairs()[i], other = chairs()[1 - i];
    if (s.board !== 'duel' || !reasons(c) || !reasons(other)) return;
    const flip = other.ctl === 'agent' ? 1 - i : c.ctl === 'agent' && !asked ? i : null;
    if (flip != null) { chairs()[flip].harness = 'direct'; invited.delete(flip); }
  }

  // ---------- the door for web apps ----------
  const doorFor = () => chairs().filter(needsDoor), linked = () => read('magic-table-connected', {});
  const loadDoor = async () => { if (doorFor().length || door?.open) door = (await api('/api/tunnel')).tunnel; };
  const connect = c => connectStep(c.app, { url: door?.url, script: ready?.seat_script ?? '', port: ready?.mcp_url ? new URL(ready.mcp_url).port : '3741' });
  /** Connected before, to the address in use now. Claude Desktop's never changes. */
  const isLinked = c => { const step = connect(c); return Boolean(step) && linked()[c.app] === step.copy; };
  const link = c => { const step = connect(c); if (step) write('magic-table-connected', { ...linked(), [c.app]: step.copy }); };
  async function doorDo(action) {
    if (doorBusy) return;
    doorBusy = action; draw();
    try { door = (await api('/api/tunnel', { action })).tunnel; if (action === 'install') { doorBusy = 'open'; draw(); door = (await api('/api/tunnel', { action: 'open' })).tunnel; } if (door.open && action !== 'close') page.toast('The door is open ✨'); } catch (e) { page.toast(e.message); } finally { doorBusy = false; draw(); }
  }
  /** Opens it for a player who was just seated, if it isn't open yet. Nobody else ever opens it. */
  const knock = async () => { if (!doorFor().length || door?.open || doorBusy) return; await loadDoor().catch(() => {}); if (door?.open || !door?.installed) return draw(); void doorDo('open'); };
  function doorHtml() {
    const who = doorFor(); if (!who.length && !door?.open) return '';
    const names = and([...new Set(who.map(c => c.name))]), going = doorBusy || door?.opening;
    const [mood, text, button] = going === 'install' ? ['sits', 'Getting cloudflared from Cloudflare…', ''] : going === 'close' ? ['sits', 'Closing the door…', ''] : going ? ['sits', `Opening the door for ${names || 'the web'}…`, '']
      : door?.open ? ['ok', `The door is open${names ? ` for ${names}` : ', and nobody here needs it'}`, door.by_hand ? '<small>Close its window to close it</small>' : '<button class="pill" data-door="close">Close it</button>']
        : door && !door.installed ? ['', `${names} needs cloudflared, Cloudflare’s free tunnel app`, door.can_install ? '<button class="glow" data-door="install">⬇ Get it from Cloudflare</button>' : '<small>Install it with your package manager</small>'] : ['', `${names} plays from the web and needs a door`, '<button class="glow" data-door="open">🚪 Open the door</button>'];
    return `<section class="door ${mood}" data-k="door"><i aria-hidden="true">🚪</i><div><b>${esc(text)}</b><small>${door?.error && !going ? `<span class="bad">${esc(door.error)}</span> ` : ''}It leads to the chairs and nowhere else, and only a seat’s key opens one.</small><small>Cloudflare’s free address changes every time the door opens, so a web app needs the new one once per session. Steve is one indie dev’s project, and this is as easy as we could make it 💜</small></div>${button}</section>`;
  }
  /** One paste box for each agent, in place of the options, which can't change once the cards are out. */
  function seatsHtml(seatOf) {
    const t = open4(), m = ours(), rows = chairs().map((c, i) => ({ c, i })).filter(x => x.c.ctl === 'agent');
    if (!(t || m) || !rows.length) return '';
    return `<section class="gather" data-k="gather"><h2>✨ Get everyone in</h2><p class="hint">Copy each box into that player’s app. They take it from there.</p><div class="cards">${rows.map(({ c, i }) => {
      const seated = t ? t.chairs.find(x => x.name === mine().names[i])?.seated : m.seats[seatOf(i)]?.ready, app = appOf(c), step = connect(c), known = isLinked(c), text = inviteText(i);
      if (seated && step && !known) link(c);   // it sat down, so the connection works
      return `<article class="ticket ${seated ? 'ok' : ''}" style="--c:${c.c}" data-k="t${i}"><div class="line"><span class="whose">${face(c)}<span><b>${esc(c.name)}</b><small>${esc(app.name)}</small></span></span><span class="status ${seated ? 'ok' : invited.has(i) ? 'sits' : ''}"><i class="dot"></i>${seated ? 'Seated' : invited.has(i) ? 'On the way…' : 'Not here yet'}</span></div>
        ${seated ? '' : app.web && !door?.open ? '<p class="hint">Open the door first. It’s just above.</p>' : `${step ? known ? `<p class="linked">🔗 ${esc(app.name)} is connected <button class="link" data-unlink="${i}">Not anymore?</button></p>` : `<div class="step"><b><em>1</em> Connect ${esc(app.name)}</b><small>${esc(step.how)}</small><div class="row"><code>${esc(step.copy.split('\n')[0].length > 2 ? step.copy : 'the settings')}</code><button class="pill" data-give="connect" data-i="${i}">📋 Copy</button><button class="pill" data-link="${i}">✓ Connected</button></div></div>` : ''}
          <div class="step"><b>${step && !known ? '<em>2</em> ' : ''}Paste this to ${esc(c.name)}</b><button class="${invited.has(i) ? 'pill' : 'glow'} wide" data-give="invite" data-i="${i}"${text ? '' : ' disabled'}>📋 ${invited.has(i) ? 'Copy it again' : `Copy ${esc(c.name)}’s box`}</button><details><summary>See what’s in it</summary><pre>${esc(text ?? '')}</pre></details>${app.how === 'cli' ? '<small>Start it in an empty folder, not in Steve’s.</small>' : ''}</div>`}</article>`; }).join('')}</div></section>`;
  }

  // ---------- drawing ----------
  const seg = (key, value, opts, extra = '') => `<span class="seg" role="group">${opts.map(([v, l, tip]) => `<button data-set="${key}" data-v="${v}"${extra} aria-pressed="${String(value) === String(v)}"${tip ? ` title="${esc(tip)}"` : ''}>${l}</button>`).join('')}</span>`;
  const face = c => `<span class="face" style="--c:${c.c}" aria-hidden="true">${c.face}</span>`;
  const plays = c => (c.ctl === 'api' ? ready?.openai_model ?? 'OpenAI' : c.ctl === 'local' ? shortModel(c.model ?? ready?.local_default ?? 'Local model') : c.ctl === 'xmage' ? 'Its own built-in AI' : c.ctl === 'human' ? 'You, at this table' : appOf(c).name);
  const pips = colors => `<span class="pips">${[...(colors || 'C')].filter(x => PIPS[x]).map(x => `<i class="pip ${x}"></i>`).join('')}</span>`;

  function deckPart(c, i) {
    const list = c.decks[format()].map(byRef).filter(Boolean).slice(0, room(s, i));
    if (room(s, i) > 1) return `<div class="many"><div class="line"><b>${list.length} deck${list.length === 1 ? '' : 's'}</b><span><button class="pill" data-some="${i}">🎲 Random 8</button> <button class="pill" data-clear="${i}"${list.length ? '' : ' disabled'}>Clear</button></span></div>
      <div class="chips">${list.map(d => `<button class="dk" data-drop="${i}" data-ref="${esc(d.ref)}" title="Take ${esc(d.name)} out"><span class="art" ${art(d)}></span><b>${esc(d.name)}</b></button>`).join('')}<button class="dk add" data-deck="${i}">＋ Add decks</button></div></div>`;
    const dealt = ours() && cast.decks[cast.at_chair.steve === i ? 'steve' : 'guest'][0];   // a surprise is known once it's dealt
    const at4 = open4()?.chairs.find(x => x.name === mine().names[i])?.deck;
    const d = at4 ? legal().find(x => x.name === at4) ?? list[0] : list[0] ?? (dealt && legal().find(x => x.name === dealt)), bench = s.board === 'bench';
    return `<div class="deckline"><button class="deck${d ? '' : ' none'}" data-deck="${i}"><span class="art" ${d ? art(d) : ''}>${d ? pips(d.colors) : '🎲'}</span><span><b>${d ? esc(d.name) : bench ? 'Pick a deck' : 'Surprise me'}</b><small>${d ? esc(d.commander || d.archetype || d.strategy || 'Click to change') : bench ? 'Click to choose' : 'A random deck. Click to choose one.'}</small></span></button>
      ${d?.id ? `<a class="pill" href="/controls?view=workshop&amp;deck=${encodeURIComponent(d.id)}" target="magic-cockpit" title="Open this deck in the Workshop" aria-label="Open ${esc(d.name)} in the Workshop">✎</a>` : ''}</div>`;
  }
  function chairHtml(c, i, seatOf) {
    const at4 = open4(), locked = Boolean(ours() || at4) || dealing, off = locked ? ' disabled' : '', can = SEATS[s.board][i], agent = c.ctl === 'agent';
    const models = (ready?.local_models ?? []).filter(playsMagic), pick = c.ctl === 'local' && models.length > 1, apps = agent, two = pick || apps;
    const seat = at4 ? (x => x && { ready: x.seated })(at4.chairs.find(x => x.name === mine().names[i])) : ours()?.seats[seatOf(i)], state = !agent ? '' : seat?.ready ? 'ok' : seat ? 'sits' : '';
    const mem = s.board === 'bench' || c.ctl === 'xmage' ? '<span class="na">Not used</span>' : c.ctl === 'human' ? '<span class="na">Your own head</span>'
      : `<span class="memrow"><select data-sel="social" data-i="${i}"${off} aria-label="What ${esc(c.name)} remembers about the other players">${MEMORY.map(([v, l, tip]) => `<option value="${v}" title="${esc(tip)}"${c.social === v ? ' selected' : ''}>${l}</option>`).join('')}</select><button class="pill" data-mems="${i}" title="What ${esc(c.name)} remembers about other players">💭 Read</button></span>`;
    return `<article class="chair${locked ? ' locked' : ''}" data-k="${s.board}${i}" style="--c:${c.c}"><div class="top"><button class="face" data-look="${i}"${off} title="Change picture and color" aria-label="Change picture and color for chair ${i + 1}">${c.face}</button><div class="who"><input class="name" data-name="${i}" value="${esc(c.name)}" maxlength="14"${off} aria-label="Name for chair ${i + 1}"><div class="kind">${esc(plays(c))}</div></div><button class="pill" data-swap="${i}"${off}>Players</button></div>
      <fieldset${off}>${deckPart(c, i)}</fieldset>
      <div class="rowset"><label for="ctl${i}">Who plays</label><span class="${two ? 'two' : ''}"><select id="ctl${i}" data-sel="ctl" data-i="${i}"${off}>${Object.entries(CONTROLLERS).map(([k, l]) => `<option value="${k}"${c.ctl === k ? ' selected' : ''}${can.includes(k) ? '' : ' disabled'}>${l}${can.includes(k) ? '' : ' · not on the bench'}</option>`).join('')}</select>${pick ? `<select data-sel="model" data-i="${i}"${off} aria-label="Which local model"><option value="">${esc(shortModel(ready.local_default ?? 'Pick a model'))}</option>${models.filter(m => m !== ready.local_default).map(m => `<option value="${esc(m)}"${c.model === m ? ' selected' : ''}>${esc(shortModel(m))}</option>`).join('')}</select>` : ''}${apps ? `<select data-sel="app" data-i="${i}"${off} aria-label="Which app ${esc(c.name)} runs in">${Object.entries(APPS).map(([k, a]) => `<option value="${k}"${(c.app ?? 'cli') === k ? ' selected' : ''}>${a.name}</option>`).join('')}</select>` : ''}</span>
        <span class="l">Thinks with</span>${agent ? seg('harness', c.harness, [['steve', '🧠 Steve’s reasoning', 'His planner, checks and payment help'], ['direct', 'On its own', 'Reads the table and plays, with no help']], ` data-i="${i}"${off}`) : `<span class="${reasons(c) ? 'brain' : 'na'}">${reasons(c) ? '🧠 Steve’s reasoning' : c.ctl === 'human' ? 'Your own head' : 'XMage’s own AI'}</span>`}
        <span class="l">Memory</span>${mem}</div>
      ${agent ? `<div class="status ${state}"><span><i class="dot"></i>${state === 'ok' ? `${esc(c.name)} is seated` : seat ? `Waiting for ${esc(c.name)} to sit down…` : 'Deal, and its paste box shows up here'}</span></div>` : ''}</article>`;
  }
  /** Rough minutes a game, from the December 23 Gemma gauntlet; Commander and pods run longer, GPT faster. */
  function estimate(plan) {
    const n = plan.pairs, batch = s.shape === 'batch', low = n * (batch ? s.games : { 1: 1, 3: 2.5, 5: 4, 7: 5.5 }[s.best]), high = n * (batch ? s.games : s.best);
    const h = low * (format() === 'commander' ? 12 : 6) * (podBatch(s) ? 2 : 1) * (plan.body.provider === 'openai' ? 0.6 : 1) / 60;
    return `${n > 1 ? `${n} pairings · ` : ''}${Math.round(low) === high ? `${high} game${high === 1 ? '' : 's'}` : `${Math.round(low)} to ${high} games`} · about ${h < 1 ? `${Math.max(5, Math.round(h * 12) * 5)} minutes` : `${h.toFixed(h < 10 ? 1 : 0)} hours`}${s.repeat && !podBatch(s) ? ' a round, until you stop it' : ''}`;
  }
  const onoff = (key, on, text, tip) => `<button class="switch" data-flip="${key}" aria-pressed="${Boolean(on)}"${tip ? ` title="${esc(tip)}"` : ''}><i></i>${text}</button>`;
  function options() {
    const t = s.test, st = page.stream;
    if (s.board === 'bench') return `<section data-k="opts"><h2>Run</h2><div class="opts three">
      <div class="opt wide"><b>Shape</b><div class="shapes">${Object.entries(SHAPES).map(([k, x]) => `<button data-set="shape" data-v="${k}" aria-pressed="${s.shape === k}"><i>${x.ico}</i><b>${x.name}</b><small>${x.note}</small></button>`).join('')}</div></div>
      <div class="opt"><b>How many</b>${s.shape === 'batch' ? `<label class="knob">Games <input id="games" type="number" min="1" max="100" value="${s.games}"></label>` : `<span>Each pairing</span>${seg('best', s.best, LENGTH.map(([n]) => [n, n === 1 ? '1' : `Bo${n}`]))}`}${podBatch(s) ? '' : onoff('repeat', s.repeat, 'Repeat until I stop it')}${s.shape === 'batch' && format() === 'commander' && s.chairs.bench[1].ctl === 'xmage' ? onoff('podBatch', s.podBatch, 'Four-player pods', 'Two more XMage bots with random decks') : ''}</div>
      <div class="opt"><b>Test settings</b><label class="knob">Temperature <input id="temp" type="number" min="0" max="2" step="0.05" value="${t.temperature}"></label><label class="knob">Tactical review <select id="tactical">${[['both', 'Order and value'], ['sequence', 'Order of plays'], ['valuation', 'Value of resources'], ['off', 'Off']].map(([v, l]) => `<option value="${v}"${t.tactical === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>${onoff('rules', t.rules, 'Rules on the table')}</div></div></section>`;
    return `<section data-k="opts"><h2>Match and stream</h2><div class="opts">
      <div class="opt"><b>Match length</b>${s.board === 'pod' ? '<p>A pod is one game. Last player standing wins.</p>' : seg('best', s.best, LENGTH.map(([n, l]) => [n, n === 1 ? l : `Bo${n}`, l]))}</div>
      <div class="opt"><b>Hands on stream</b>${seg('hands', st.hands, [['auto', 'Auto'], ['all', 'Show all'], ['none', 'Hide all']])}<p>${{ auto: 'Shows every hand, but hides your opponent’s when you’re playing.', all: 'Viewers see everything. So do you, if you’re playing.', none: 'Card backs only.' }[st.hands]}</p></div>
      <div class="opt"><b>Camera corner</b>${seg('cam', st.cam, [[false, 'Off'], [true, 'Leave room']])}<p>Keeps the bottom right clear for your camera in StreamYard.</p></div>
      <div class="opt"><b>Table talk</b>${seg('talk', st.talk, [[true, 'On stream'], [false, 'Hidden']])}</div></div></section>`;
  }
  const MINI = { duel: '<div class="mini-b"><i></i><i style="--c:#7be8cf"></i></div>', pod: '<div class="mini-b pod"><i></i><i style="--c:#7be8cf"></i><i style="--c:#8fb6ff"></i><i style="--c:#cfaeff"></i></div>', bench: `<div class="mini-b bench">${[3, 9, 5, 7, 2, 8, 4, 10, 6, 1, 5, 9, 3, 7, 8].map(n => `<i style="--o:${n / 10}"></i>`).join('')}</div>` };
  const pill = (name, ok, yes, no) => `<span class="state ${ok == null ? '' : ok ? 'ok' : 'bad'}">${name} · ${ok == null ? 'checking' : ok ? yes : no}</span>`;
  function nowHtml() {
    const run = liveRun(runs), m = ours();
    if (m || (open4() && away(pod.table).length) || (!run && !gameOn())) return '';
    if (pod?.active) return `<section class="now-on" data-k="now"><i class="beat"></i><div><b>${esc(pod.table.chairs.map(c => c.name).join(', '))}</b><small>A Commander pod is going${pod.table.turn ? `, turn ${pod.table.turn}` : ''}.</small></div><button class="glow" data-watch="1">👀 Watch</button>${mine()?.id === pod.table.id ? '<button class="pill" data-stop="table">■ Stop the game</button>' : ''}</section>`;
    const p = run ? progress(run) : { title: `${table?.game?.deck ?? play?.game?.deck ?? 'A game'} vs ${table?.game?.opponent_deck ?? play?.game?.brad_deck ?? 'the other chair'}`, sub: 'A game is going at the table.', pct: null };
    return `<section class="now-on" data-k="now"><i class="beat"></i><div><b>${esc(p.title)}</b><small>${esc(p.sub)}</small>${p.pct == null || run.setup.count === 1 ? '' : `<div class="bar"><i style="width:${p.pct}%"></i></div>`}</div><button class="glow" data-watch="1">👀 Watch</button><button class="pill" data-stop="${run ? 'run' : 'game'}"${run?.status === 'stopping' ? ' disabled' : ''}>■ ${run ? 'Stop after this game' : 'Stop the game'}</button></section>`;
  }
  function draw() {
    if (!showing()) return;
    const plan = planGame(s, { decks: legal(), ready }), m = ours(), four = open4(), b = s.board, cs = chairs(), at = m ? cast.at_chair : plan.at, seatOf = i => (at?.steve === i ? 'steve' : 'guest');
    const B = [['duel', 'Duel', 'Two chairs, Modern or Commander'], ['pod', 'Commander pod', 'Four players, everybody for themselves'], ['bench', 'Bench', 'Lots of games, nobody watching']], html = cs.map((c, i) => chairHtml(c, i, seatOf));
    const next = root.cloneNode(false);
    next.innerHTML = `<header><div><h1>New game</h1><p>Pick a board, fill the chairs, deal.</p></div><div class="states">${pill('XMage', ready?.xmage, 'ready', 'not running')}${pill(esc(ready?.local_default ? shortModel(ready.local_default) : 'Local model'), ready && Boolean(ready.unsloth && ready.local_default), 'ready', 'not loaded')}${pill('GPT', ready?.hasOpenAi, 'ready', 'no key')}</div></header>
      ${nowHtml()}<section data-k="boards"><div class="boards">${B.map(([k, n, t]) => `<button class="boardpick" data-board="${k}" aria-pressed="${b === k}"${m || four || dealing ? ' disabled' : ''}>${MINI[k]}<span><b>${n}</b><small>${t}</small></span></button>`).join('')}</div></section>
      <section data-k="chairs"><div class="line"><h2>Chairs</h2>${b === 'pod' ? '<span class="hint">Commander</span>' : seg('format', format(), [['modern', '⚡ Modern'], ['commander', '👑 Commander']], m || dealing ? ' disabled' : '')}</div><div class="chairs${b === 'pod' ? ' four' : ''}">${b === 'pod' ? html.join('') : `${html[0]}<div class="orb" data-k="vs">VS</div>${html[1]}`}</div></section>${doorHtml()}${seatsHtml(seatOf) || options()}
      ${b === 'bench' ? `<section data-k="results"><h2>Results</h2>${pastRuns(runs, picked)}</section>` : ''}<div class="dealbar" data-k="bar"><div><span id="dealsay" role="status"></span>${m || four ? `<button class="pill" data-stop="${m ? 'match' : 'table'}">Call it off</button>` : ''}<button class="glow" id="deal" data-deal="1"></button></div></div>`;
    const typing = document.activeElement; page.morph(root, next);
    // What was typed lives beside the markup, so put it back in step, except where he is typing now.
    for (const e of root.querySelectorAll('input[value]')) if (e !== typing) e.value = e.getAttribute('value');
    for (const e of root.querySelectorAll('select')) { const on = [...e.options].findIndex(o => o.hasAttribute('selected')); e.selectedIndex = Math.max(0, on); }
    const missing = m ? Object.values(m.seats).filter(x => !x.ready) : four ? away(four) : [], agents = cs.filter(c => c.ctl === 'agent'), say = trouble || offline || (dealing ? 'Opening the table. This takes a minute.' : four ? missing.length ? `Send ${and(missing.map(x => x.name))} ${missing.length > 1 ? 'their boxes' : 'the box'}. The board opens when everyone’s seated.` : 'Everyone’s seated. Have fun!' : m ? missing.length ? `Waiting for ${and(missing.map(x => castName(x)))}. The cards go out when everyone’s seated.` : 'Everyone’s seated. Shuffling…'
      : busy() ? 'The table is taken. Watch it, or wait for it to finish.' : plan.why ?? (b === 'bench' ? estimate(plan) : agents.length ? `Deal, and the game starts once ${and(agents.map(c => c.name))} sit${agents.length === 1 ? 's' : ''} down.${` What to paste shows up here.`}` : 'Everyone’s here. Ready to deal.'));
    $('#dealsay').textContent = say; $('#dealsay').classList.toggle('bad', Boolean(trouble || offline || (plan.why && legal().length && !busy())));
    $('#deal').disabled = busy() || Boolean(plan.why) || (!play && !table); $('#deal').textContent = dealing || m || missing.length ? '🎴 Dealing…' : b === 'bench' ? '▶ Run' : '✨ Deal';
  }
  const castName = seat => (seat.name === 'Steve' ? cast?.faces.steve.name : cast?.faces.guest?.name) ?? seat.name;

  // ---------- the sheets ----------
  const open = html => { sheet.innerHTML = `<div>${html}</div>`; sheet.hidden = false; (sheet.querySelector('input') ?? sheet.querySelector('button'))?.focus(); }, close = () => { if (sheet.hidden) return; sheet.hidden = true; };
  const head = t => `<header><h2>${t}</h2><button class="pill" data-close="1">Close</button></header>`;
  const look = () => { const c = chairs()[target]; open(`${head('Picture and color')}<div class="big">${face(c)}${esc(c.name)}</div><div class="swatches">${FACES.map(f => `<button data-face="${f}" aria-pressed="${c.face === f}" aria-label="Picture ${f}">${f}</button>`).join('')}</div><div class="swatches">${COLORS.map(x => `<button data-color="${x}" style="background:${x}" aria-pressed="${c.c === x}" aria-label="Color ${x}"></button>`).join('')}</div>`); };
  function swap() {
    const c = chairs()[target], can = SEATS[s.board][target];
    open(`${head('Saved players')}<p>Everybody here keeps their own memories. A new name or picture is still the same player. For somebody new, use New player.</p><div class="regs">${Object.entries(players).map(([k, p]) => `<div class="regwrap"><button class="reg" style="--c:${esc(p.c)}" data-reg="${esc(k)}"${can.includes(p.ctl) ? '' : ' disabled'}>${face(p)}<b>${esc(p.name)}</b><small>${p.ctl === 'agent' ? appOf(p).name : CONTROLLERS[p.ctl]}</small><small>${reasons({ harness: 'steve', ...p }) ? '🧠 Steve’s reasoning' : 'On their own'}</small></button>${PLAYERS[k] ? '' : `<button class="forget" data-forget="${esc(k)}" aria-label="Forget ${esc(p.name)}" title="Forget this player">✕</button>`}</div>`).join('')}<button class="reg" data-keep="1"><span class="face">＋</span><b>New player</b><small>With memories of its own</small></button></div>`);
  }
  function deckSheet() {
    const kinds = [...new Set(legal().map(d => d.archetype).filter(Boolean))].sort();
    open(`<header><h2>${room(s, target) > 1 ? 'Add decks for' : 'A deck for'} ${esc(chairs()[target].name)}</h2><button class="pill" data-close="1">Done</button></header><div class="finder"><input id="find" type="search" placeholder="Search decks or commanders…" aria-label="Search decks" value="${esc(find.text)}"><span class="pipf">${Object.entries(PIPS).map(([k, n]) => `<button data-pip="${k}" aria-pressed="${find.colors.has(k)}" title="${n}" aria-label="${n}"><i class="pip ${k}"></i></button>`).join('')}</span>${kinds.length ? `<select id="arch" aria-label="Kind of deck"><option value="">Any kind</option>${kinds.map(k => `<option${find.arch === k ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select>` : ''}</div><div class="decks" id="decklist"></div>`);
    deckList();
  }
  function deckList() {
    const stars = read(STARS, []), want = find.text.trim().toLowerCase(), held = chairs()[target].decks[format()], many = room(s, target) > 1;
    const list = legal().filter(d => (!want || [d.name, d.commander, d.subtitle, d.archetype, d.strategy].join(' ').toLowerCase().includes(want)) && (!find.arch || d.archetype === find.arch) && [...find.colors].every(x => (d.colors || 'C').includes(x))).sort((a, b) => stars.includes(b.ref) - stars.includes(a.ref));
    sheet.querySelector('#decklist').innerHTML = `${many || s.board === 'bench' || want || find.arch || find.colors.size ? '' : `<div class="dkwrap"><button class="dk add" data-dk="">🎲 Surprise me</button></div>`}${list.map(d => `<div class="dkwrap"><button class="dk${held.includes(d.ref) ? ' on' : ''}" data-dk="${esc(d.ref)}" title="${esc([d.name, d.commander || d.subtitle].filter(Boolean).join(' · '))}"><span class="art" ${art(d)}></span>${pips(d.colors)}<b>${esc(d.name)}<small>${esc(d.commander || d.archetype || d.strategy || '')}</small></b></button><button class="star" data-star="${esc(d.ref)}" aria-pressed="${stars.includes(d.ref)}" aria-label="Star ${esc(d.name)}" title="Starred decks come first">${stars.includes(d.ref) ? '★' : '☆'}</button></div>`).join('') || '<p class="hint">No decks match.</p>'}`;
  }
  /** The words that put one agent in its chair, for the app it runs in. Null while its key doesn't exist yet. */
  function inviteText(i) {
    const c = chairs()[i], other = chairs()[1 - i], t = open4(), k = t && mine(), m = t ? null : ours(), seat = reasons(c) ? 'steve' : 'guest', name = k?.names[i] ?? c.name;
    if (!ready?.seat_script || !(t || m)) return null;
    const mcp = appOf(c).how === 'mcp', key = t ? k.keys[name] : cast.keys?.[seat], deck = t?.chairs.find(x => x.name === name)?.deck ?? null, game = m?.best_of > 1 ? `a best of ${m.best_of} match` : 'a game', script = ready.seat_script, port = location.port || '3740';
    if (mcp && !key) return null;
    if (mcp) return mcpInvite({ name, others: t ? k.names.filter(n => n !== name) : [other.name], deck, key, reasoning: reasons(c), ...(!t && { game: `${game} of Magic: The Gathering` }) });
    return t ? tableInvite({ name, others: k.names.filter(n => n !== name), deck, key, reasoning: reasons(c), script, port }) : inviteFor(seat, { name: c.name, other: other.name, script, port, game });
  }
  async function copy(text, said) { try { await navigator.clipboard.writeText(text); page.toast(said); return true; } catch { page.toast('Your browser wouldn’t copy. Open the box and copy it from there.'); return false; } }
  async function give(i, what) {
    const c = chairs()[i], step = connect(c);
    if (what === 'connect') return void copy(step.copy, `Copied. That connects ${appOf(c).name}.`);
    const text = inviteText(i); if (!text) return page.toast('Deal first. The chair’s key exists once the table does.');
    if (await copy(text, `Copied. Paste it to ${c.name}.`)) { invited.add(i); draw(); }
  }

  // ---------- what a player remembers ----------
  const WHAT = { said: ['💬', 'Said out loud'], meant: ['🤫', 'What they were after'], happened: ['⚔️', 'What happened'], concluded: ['💭', 'Their guess'] };
  async function memories(id, name) {
    let p; try { p = (await api(`/api/players/${encodeURIComponent(id)}`)).player; } catch (e) { return page.toast(e.message); }
    reading = { id, name };
    const all = p.memories, resting = all.filter(m => m.retired), mine = all.filter(m => !m.retired), said = id => all.find(m => m.id === id)?.text, most = p.holds ?? 100;
    const row = m => `<li class="${esc(m.kind)}${m.kept?.length && !m.retired ? ' held' : ''}"><i aria-hidden="true">${WHAT[m.kind]?.[0] ?? '💭'}</i><div><small>${m.kept?.length && !m.retired ? '<em>💗 Holding on to it</em> ' : ''}${esc(WHAT[m.kind]?.[1] ?? m.kind)} · about ${esc(and(m.about.map(a => a.name)))} · ${esc(new Date(m.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))}, ${esc(m.game.label)}</small><b>${esc(m.text)}</b>
        ${m.links?.some(said) ? `<small>🧵 Goes with: ${esc(said(m.links.find(said)))}</small>` : ''}${m.from ? `<small>🪄 Made from ${m.from.length} older notes</small>` : ''}${m.retired?.into && said(m.retired.into) ? `<small>🪄 Now part of: ${esc(said(m.retired.into))}</small>` : m.retired?.full ? '<small>Rested because the diary was full</small>' : ''}
        <details><summary>What it rests on</summary>${m.evidence.map(e => `<q>${e.game || e.when ? `<small>${esc([e.game, e.when].filter(Boolean).join(', '))}</small> ` : ''}${e.who ? `${esc(e.who)}: ` : ''}${esc(e.text)}</q>`).join('')}${m.game.result ? `<small>${esc(m.game.result)}</small>` : ''}<small>From ${esc(m.game.id)}</small></details></div><span class="acts">${m.retired ? `<button class="pill" data-revive="${esc(m.id)}">Bring back</button>` : ''}<button class="pill" data-unlearn="${esc(m.id)}" aria-label="Delete this memory" title="Delete this memory">✕</button></span></li>`;
    open(`${head(`What ${esc(name)} remembers`)}<p>Only ${esc(name)} is told these, when they sit down with somebody they’re about or when something in the game brings one back. ${esc(name)} looks after them. Deleting one can’t be undone.</p>
      ${all.length ? `<div class="holds" role="img" aria-label="${mine.length} of ${most} notes"><span style="width:${Math.min(100, mine.length / most * 100)}%"></span><b>${mine.length} of ${most}</b></div>
        ${mine.length ? `<ul class="mems">${mine.map(row).join('')}</ul>` : ''}${resting.length ? `<details class="resting"><summary>🌙 Resting (${resting.length})</summary><p>${esc(name)} let these go. They don’t come to mind anymore.</p><ul class="mems">${resting.map(row).join('')}</ul></details>` : ''}<button class="pill danger" data-unlearn="all">Delete all ${all.length === 1 ? 'of it' : all.length}</button>`
        : `<div class="none big-none"><span aria-hidden="true">🫧</span><b>Nothing yet</b><small>After a game with other players, ${esc(name)} looks back and keeps a few things.</small></div>`}`);
  }

  // ---------- doing ----------
  async function deal(el) {
    const plan = planGame(s, { decks: legal(), ready });
    if (plan.why || busy()) return;
    void knock();
    const at = Date.now(); dealing = true; trouble = ''; page.burst(el, 30); draw();
    try {
      if (plan.action === 'table') {
        invited.clear();
        const r = await api('/api/table/deal', plan.body);
        write('magic-table-pod', { id: r.id, operator: r.operator_key, keys: r.keys, ...plan.cast });
        await page.look(); if (!chairs().some(c => c.ctl === 'agent')) page.go('live');
        return;
      }
      const r = await api(`/api/commander/${plan.action}`, plan.body);
      cast = { ...plan.cast, at, at_chair: plan.at, match: plan.action === 'match' ? r.run.id : null, ...(r.keys && { keys: r.keys }) }; write('magic-table-cast', cast);
      if (r.run) { runs = [r.run, ...runs.filter(x => x.id !== r.run.id)]; runBusy = true; picked = r.run.id; }
      dealing = false;
      if (s.board !== 'bench' && !chairs().some(c => c.ctl === 'agent')) page.go('live');
      else if (s.board === 'bench') page.toast('Running.');
    } catch (e) { trouble = e.message; } finally { dealing = false; draw(); page.changed(); }
  }
  async function stop(what) {
    if (['game', 'table'].includes(what) && !confirm('Stop this game? It’s saved as stopped.')) return;
    if (what === 'table') { try { await api('/api/table/stop', {}, { 'x-table-key': mine().operator }); invited.clear(); await page.look(); } catch (e) { page.toast(e.message); } return draw(); }
    try { await api(what === 'game' ? '/api/magic/stop' : '/api/commander/stop', {}); if (what === 'match') invited.clear(); } catch (e) { page.toast(e.message); }
    await each(loadRuns);
  }
  /** Puts a saved run's chairs and decks back, older records included. */
  function again(run) {
    const x = run.setup, f = x.format === 'modern' ? 'modern' : 'commander', a = x.steves ?? [x.steve].filter(Boolean), b = x.opponents ?? [x.opponent === 'mirror' ? x.steve : x.opponent].filter(Boolean);
    if (![...a, ...b].every(ref => decks[f].some(d => d.ref === ref))) return page.toast('A deck from that run has changed since. Pick the decks again.');
    const seats = run.kind === 'seats', board = seats ? 'duel' : 'bench', pilot = { openai: 'gpt', local: 'gemma', agent: 'claude' }[x.provider] ?? 'gemma', who = b => ({ openai: 'gpt', local: 'gemma' })[b.provider] ?? 'gemma', twin = x.opponent_pilot === 'steven', guest = x.opponent_name && Object.keys(players).find(k => players[k].name === x.opponent_name);
    s.board = board; s.format[board] = f; s.best = x.best_of ?? s.best;
    const one = chair(pilot, players), two = twin ? chair(who(x.opponent_brain ?? x), players) : seats ? chair(guest || (x.opponent_name ? 'codex' : 'brad'), players) : chair('xmage', players);
    if (x.opponent_name && !guest) Object.assign(two, { name: x.opponent_name, who: null }); if (seats && x.opponent_name) Object.assign(two, { ctl: 'agent', harness: 'direct' });
    if (x.provider === 'local' && x.model) one.model = x.model;
    if (twin) { if (two.ctl === 'local') two.model = (x.opponent_brain ?? x).model ?? null; if (two.name === one.name) Object.assign(two, { who: 'steve', name: PLAYERS.steve.name, face: PLAYERS.steve.face, c: PLAYERS.steve.c }); }
    one.decks = { modern: [], commander: [], [f]: a }; two.decks = { modern: [], commander: [], [f]: b }; s.chairs[board] = [one, two];
    if (!seats) { s.shape = a.length > 1 && b.length > 1 ? 'matrix' : a.length > 1 ? 'roulette' : b.length > 1 || x.best_of ? 'gauntlet' : 'batch'; s.games = x.games ?? (x.best_of ? s.games : x.count) ?? s.games; s.repeat = x.repeat === true; s.podBatch = x.pod === true;
      s.test = { mode: 'benchmark', temperature: x.temperature ?? 0.2, rules: x.rules !== false, tactical: x.tactical_review ?? 'both' }; }
    changed(); scrollTo({ top: 0, behavior: 'smooth' }); page.toast('Set up. Deal when you’re ready.');
  }
  /** From a deck or match card in the chat: Steve's deck, the other one's, or both. */
  function suggest(want) {
    if (!want.steve && !want.opp) return;
    const at = x => { for (const f of ['modern', 'commander']) { const d = decks[f].find(d => [d.ref, d.id, d.name.toLowerCase()].includes(x) || d.name.toLowerCase() === String(x).toLowerCase()); if (d) return { f, d }; } return null; };
    const a = want.steve && at(want.steve), b = want.opp && at(want.opp), f = a?.f ?? b?.f; if (!f) return page.toast('That deck isn’t on the shelf anymore.');
    s.board = 'duel'; s.format.duel = f; const i = Math.max(0, s.chairs.duel.findIndex(reasons));
    if (a) s.chairs.duel[i].decks[f] = [a.d.ref]; if (b?.f === f) s.chairs.duel[1 - i].decks[f] = [b.d.ref]; changed();
  }

  // ---------- wiring ----------
  const cast1 = v => (v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? +v : v);
  root.addEventListener('click', e => {
    const el = e.target.closest('button'), d = el?.dataset; if (!d || el.disabled) return; const f = format();
    if (d.board) { s.board = d.board; return changed(); }
    if (d.set) {
      const v = cast1(d.v);
      if (d.i != null) { chairs()[+d.i][d.set] = v; if (d.set === 'harness') { invited.delete(+d.i); settle(+d.i, true); } } else if (d.set in page.stream) { page.stream[d.set] = v; page.changed(); return draw(); } else if (d.set === 'format') s.format[s.board] = v; else s[d.set] = v;
      return changed();
    }
    if (d.flip) { if (d.flip === 'rules') s.test.rules = !s.test.rules; else s[d.flip] = !s[d.flip]; return changed(); }
    if (d.look) { target = +d.look; return look(); } if (d.swap) { target = +d.swap; return swap(); } if (d.deck) { target = +d.deck; return deckSheet(); }
    if (d.drop) { const c = chairs()[+d.drop]; c.decks[f] = c.decks[f].filter(r => r !== d.ref); return changed(); }
    if (d.clear) { chairs()[+d.clear].decks[f] = []; return changed(); }
    if (d.some) { const i = +d.some, used = new Set(chairs()[1 - i].decks[f]); chairs()[i].decks[f] = legal().filter(x => !used.has(x.ref)).map(x => [Math.random(), x.ref]).sort((a, b) => a[0] - b[0]).slice(0, 8).map(x => x[1]); page.burst(el, 14); return changed(); }
    if (d.give) return void give(+d.i, d.give); if (d.link) { link(chairs()[+d.link]); return draw(); } if (d.unlink) { write('magic-table-connected', { ...linked(), [chairs()[+d.unlink].app]: null }); return draw(); }
    if (d.door) return void doorDo(d.door); if (d.mems) { const c = chairs()[+d.mems]; return void memories(c.id, c.name); } if (d.deal) return void deal(el); if (d.stop) return void stop(d.stop); if (d.watch) return page.go('live');
    if (d.grid) { picked = d.grid; return draw(); } if (d.again) return again(runs.find(r => r.id === d.again));
  });
  root.addEventListener('change', e => {
    const t = e.target, i = t.dataset.i, name = t.dataset.name;
    if (t.dataset.sel) { const c = chairs()[+i]; if (t.dataset.sel === 'model') c.model = t.value || null; else if (t.dataset.sel === 'app') { const k = playerFor(t.value, c); if (k) chairs()[+i] = { ...chair(k, players), harness: c.harness, decks: c.decks }; else { c.app = t.value; keepPlayer(c); } invited.delete(+i); void knock(); } else if (t.dataset.sel === 'social') { c.social = t.value; keepPlayer(c); }
      else { const fits = Object.entries(players).filter(([, p]) => p.ctl === t.value), free = fits.filter(([k, p]) => !chairs().some(x => x.name === p.name) && k !== 'steve'), alone = chairs().some(x => x !== c && reasons(x)), next = free.find(([, p]) => (p.harness === 'direct') === alone) ?? free[0] ?? fits[0]; c.ctl = t.value; c.model = null; invited.delete(+i); if (c.ctl === 'agent') c.harness = next?.[1].harness ?? 'direct'; if (next) Object.assign(c, { who: next[0], id: next[1].id, app: next[1].app ?? null, social: next[1].social ?? 'write', name: next[1].name, face: next[1].face, c: next[1].c }); settle(+i); void knock(); } return changed(); }
    if (name != null) { chairs()[+name].name = t.value.trim() || PLAYERS[chairs()[+name].who]?.name || 'Player'; t.value = chairs()[+name].name; invited.delete(+name); keepPlayer(chairs()[+name]); return changed(); }
    if (t.id === 'games') { s.games = Math.max(1, Math.min(100, Math.round(+t.value) || 1)); t.value = s.games; } if (t.id === 'temp') { s.test.temperature = Math.max(0, Math.min(2, +t.value || 0)); t.value = s.test.temperature; } if (t.id === 'tactical') s.test.tactical = t.value; changed();
  });
  sheet.addEventListener('click', e => {
    if (e.target === sheet) return close(); const el = e.target.closest('button'), d = el?.dataset; if (!d) return; const c = chairs()[target], f = format();
    if (d.close) return close();
    if (d.revive) return void api(`/api/players/${encodeURIComponent(reading.id)}`, { revive: d.revive }).then(() => { memories(reading.id, reading.name); page.toast('It comes to mind again.'); }, e => page.toast(e.message));
    if (d.unlearn) { if (d.unlearn === 'all' && !confirm(`Delete everything ${reading.name} remembers? This can’t be undone.`)) return; return void api(`/api/players/${encodeURIComponent(reading.id)}`, { forget: d.unlearn }).then(() => memories(reading.id, reading.name), e => page.toast(e.message)); }
    if (d.face) { c.face = d.face; keepPlayer(c); changed(); return look(); } if (d.color) { c.c = d.color; keepPlayer(c); changed(); return look(); }
    if (d.reg) { chairs()[target] = { ...chair(d.reg, players), decks: c.decks }; invited.delete(target); settle(target); close(); void knock(); return changed(); }
    if (d.keep) { const id = `p-${Math.random().toString(36).slice(2, 10)}`; players[id] = { id, name: 'Newbie', face: '🐼', c: '#cfaeff', ctl: 'agent', harness: 'direct', app: 'cli', social: 'write' }; savePlayers(); chairs()[target] = { ...chair(id, players), decks: c.decks }; settle(target); close(); changed(); const n = $(`[data-name="${target}"]`); n?.focus(); n?.select(); return; }
    if (d.forget) { delete players[d.forget]; savePlayers(); return swap(); }
    if (d.pip) { find.colors.has(d.pip) ? find.colors.delete(d.pip) : find.colors.add(d.pip); el.setAttribute('aria-pressed', String(find.colors.has(d.pip))); return deckList(); }
    if (d.star) { const st = read(STARS, []); write(STARS, st.includes(d.star) ? st.filter(x => x !== d.star) : [d.star, ...st].slice(0, 24)); return deckList(); }
    if (d.dk != null) {
      const held = c.decks[f], many = room(s, target) > 1;
      if (!many) { c.decks[f] = d.dk ? [d.dk] : []; page.burst(el, 14); close(); return changed(); }
      if (!held.includes(d.dk) && held.length >= room(s, target)) return page.toast(`A chair holds ${room(s, target)} decks.`);
      c.decks[f] = held.includes(d.dk) ? held.filter(x => x !== d.dk) : [...held, d.dk]; el.classList.toggle('on'); return changed();
    }
  });
  sheet.addEventListener('input', e => { if (e.target.id === 'find') { find.text = e.target.value; deckList(); } if (e.target.id === 'arch') { find.arch = e.target.value; deckList(); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

  let loaded = false, beat = 0;
  return {
    close,
    /** Newer views of the table and the other chair. */
    take(nextTable, nextPlay, nextPod) { table = nextTable; play = nextPlay; pod = nextPod; draw(); },
    /** The keys and faces of the pod dealt here, and whether its agents are all in their chairs. */
    pod: mine, seated: () => !open4() || !away(pod.table).length,
    /** The faces to draw this game with, or null for the usual ones. */
    cast: (game, match) => castFor(cast, { game, match }),
    /** True when the game that just started was dealt from the Bench, which nobody asked to watch. */
    quiet: () => s.board === 'bench' && runBusy,
    open(want = {}) {
      draw(); clearInterval(poll);
      void each(...(loaded ? [] : [loadDecks]), loadReady, loadRuns, loadDoor).then(() => { loaded = legal().length > 0; suggest(want); });
      poll = setInterval(() => { if (!showing()) return clearInterval(poll); beat++; void each(...(!loaded ? [async () => { await loadDecks(); loaded = true; }] : []), ...(runBusy || beat % 4 === 0 ? [loadRuns] : []), ...(beat % 4 === 0 ? [loadReady, loadDoor] : [])); }, 2500);
    },
  };
}
