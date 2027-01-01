/**
 * The Beef Ledger on the board (server/magic/beef-ledger.mjs): a tag on each player for everybody they have something
 * with, and the tab that tells the story: deals, who has beef now, what got squashed and how, and who took theirs to the grave. Strings only, so it can be tested without a page.
 *
 * Nothing here decides who may see it. While Brad plays with his own key, the server sends only his own ledger, and the tab is
 * where he keeps it. The dealer's key brings them all.
 */
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Each stand: its sign, and how it reads about somebody. */
export const SIGNS = { beef: ['🥩', n => `Beef with ${n}`], allies: ['🤝', n => `Allies with ${n}`], i_owe_them: ['🫡', n => `Owes ${n}`], they_owe_me: ['💰', n => `${n} owes them`], even: ['⚖️', n => `Even with ${n}`], squashed: ['🧊', n => `Squashed it with ${n}`] };
const SETTLED = ['even', 'squashed'], settled = k => !k || SETTLED.includes(k);
const sign = k => SIGNS[k] ?? SIGNS.even;

/** What the view holds for a pod frame: each player's rows, and every entry so far in order. Empty when this key shows none. */
export function beefOf(view, names) {
  const at = n => (n && n === view?.table?.dm ? 'dm' : names.indexOf(n)), there = i => i === 'dm' || i >= 0, seats = view?.seats ?? (view?.you ? [view.you] : []), rows = Object.fromEntries(seats.filter(s => s.beef).map(s => [s.name, Object.entries(s.beef).map(([who, r]) => ({ ...r, who: at(who) })).filter(r => there(r.who))]));
  return { on: Boolean(view?.table?.beef), open: Boolean(view?.seats) && Object.keys(rows).length > 0, mine: !view?.seats && view?.you?.beef ? names.indexOf(view.you.name) : null, rows: names.map(n => rows[n] ?? null),
    news: view?.seats || view?.you ? (view.events ?? []).filter(e => e.type === 'beef' && at(e.to) >= 0 && there(at(e.player))).map(e => ({ n: e.n, by: at(e.to), who: at(e.player), stands: e.stands, was: e.was, why: e.why, because: e.because ?? [], ...(e.saw && { saw: e.saw }), round: e.round ?? null })) : [] };
}
/** Small tags beside a player's name. Hovering one tells the reason and the receipt, clicking opens the tab. */
export const beefTags = (rows, who) => (rows ?? []).filter(r => !settled(r.stands) && !who(r.who).out).map(r => { const [icon, says] = sign(r.stands), p = who(r.who); return `<span class="bf ${r.stands}" data-k="bf${r.who}" data-tab="beef" style="--w:${p.c}" data-list="${esc([`${icon} ${says(p.name)}`, r.why, ...(r.because ?? []).map(b => `🧾 ${b.text}`), ...(r.angle ? [`Their angle: ${r.angle}`] : [])].join('\n'))}">${icon}<b>${esc(p.name)}</b></span>`; }).join('');
/** Worth telling: anything new but a first "even", or one settled thing becoming another. */
export const worthIt = e => e.was !== e.stands && !(settled(e.stands) && settled(e.was));

/**
 * What the tab tells, newest first. `live`: how each player feels about another now. `squashed`: what ended, with what it
 * was about and how it ended; `both` is whether the other one has let it go too. `grave`: what a death left open.
 */
export function beefStory(beef, who) {
  const rows = (beef?.rows ?? []).flatMap((r, by) => (r ?? []).map(x => ({ ...x, by }))), stance = (by, to) => rows.find(r => r.by === by && r.who === to)?.stands;
  const n = (by, to) => (beef?.news ?? []).findLast(e => e.by === by && e.who === to)?.n ?? 0, newest = list => list.sort((a, b) => b.n - a.n);
  const open = rows.filter(r => !settled(r.stands)).map(r => ({ ...r, n: n(r.by, r.who) })), gone = r => who(r.by)?.out || who(r.who)?.out;
  const before = new Map(), squashed = [];
  for (const e of beef?.news ?? []) {
    const k = `${e.by}>${e.who}`, old = before.get(k);
    if (settled(e.stands) && old && !settled(old.stands)) squashed.push({ ...e, was: old.stands, about: old.why, both: stance(e.who, e.by) !== 'beef', again: !settled(stance(e.by, e.who)) });
    before.set(k, e);
  }
  return { live: newest(open.filter(r => !gone(r))), squashed: newest(squashed), grave: newest(open.filter(gone)) };
}

const pair = (a, b) => `<span class="bf-two"><span class="face" style="--c:${a.c}" aria-hidden="true">${a.face}</span><span class="face" style="--c:${b.c}" aria-hidden="true">${b.face}</span></span>`;
const slip = (r, max = 1) => (r.because ?? []).slice(0, max).map(b => `<div class="bf-slip">🧾 ${esc(b.text)}</div>`).join('');
/** What a player pointed to, and under it what the game itself has on the two of them. Entries from before 2027-01-01 have no `saw`. */
const proof = r => (r.saw ? `${slip(r) || '<small class="bf-bare">🤷 pointed to nothing</small>'}<div class="bf-saw" data-list="${esc(['What the game saw between them. Nobody at the table wrote this.', ...r.saw.map(s => `🎥 ${s.text}`)].join('\n'))}"><small>🎥 The game saw</small>${r.saw.length ? r.saw.slice(-2).map(s => `<p>${esc(s.text)}</p>`).join('') : '<p>nothing between them yet</p>'}</div>` : slip(r));
const when = r => (r.round ? `<small>round ${r.round}</small>` : '');
/** One change of heart, as it reads in the middle of the conversation. */
export function beefLine(e, who) {
  const a = who(e.by), b = who(e.who), [icon, says] = sign(e.stands), over = settled(e.stands);
  return `<div class="bf-line ${over ? 'squashed' : e.stands}" data-k="b${e.n}"><span class="bf-icon">${over ? '🧊' : icon}</span><span><b>${esc(a.name)}</b>: ${esc(over ? `squashed it with ${b.name}` : says(b.name).replace('owes them', `owes ${a.name}`))}<i>${esc(e.why)}</i></span></div>`;
}
const ends = d => `${d.until.player ? `${d.until.player}’s turn, ` : ''}round ${d.until.round}`;
/** Both answers to an offer. The number holds the tap to the offer he read. */
export const dealAnswers = (d, from) => `<span class="bf-answers"><button type="button" class="bf-shake" data-shake="${esc(from)}" data-n="${d.n}">🤝 Shake on it</button><button type="button" class="bf-nah" data-nah="${esc(from)}" data-n="${d.n}">Nah</button></span>`;
/** What is on or offered now. Everybody at the table heard these, so they show while Brad plays too. */
export function dealCards(deals, who) {
  const now = (deals ?? []).filter(d => d.state === 'on' || d.state === 'offered');
  return now.map(d => { const a = who(d.a), b = who(d.b), on = d.state === 'on'; return `<article class="bf-deal ${d.state}" data-k="d${d.n}">${pair(a, b)}<div><b>${on ? `🤝 ${esc(a.name)} and ${esc(b.name)}` : `${esc(a.name)} offers ${esc(b.name)} a deal`}</b><p>${esc(d.terms)}</p><small>${on ? `until ${esc(ends(d))}` : `if they shake now, until ${esc(ends(d))}`}</small>${on ? '' : d.mine ? dealAnswers(d, a.xmage ?? a.name) : '<small>no answer yet</small>'}</div></article>`; }).join('');
}
/** The last few that ran out, so a quiet table still shows what was agreed. */
const pastDeals = (deals, who) => (deals ?? []).filter(d => d.state === 'over').slice(-3).reverse().map(d => `<div class="bf-past" data-k="p${d.n}">🏁 <b>${esc(who(d.a).name)}</b> and <b>${esc(who(d.b).name)}</b>: ${esc(d.terms)}</div>`).join('');

/** What he says out loud about it, if he wants to. Starting with the name makes that player hear it at once. */
const ALOUD = { beef: ['🥩', 'we’ve got beef'], allies: ['🫂', 'I’m with you'], i_owe_them: ['🫡', 'I owe you one'], they_owe_me: ['💰', 'you owe me one'], even: ['⚖️', 'we’re even'], squashed: ['🧊', 'we’re good'] };
export const aloud = (stands, name, why = '') => `${ALOUD[stands][0]} ${name}, ${ALOUD[stands][1]}${why.trim() ? `: ${why.trim()}` : ''}`.slice(0, 280);
const FEEL = { beef: 'Beef', allies: 'Allies', i_owe_them: 'I owe them', they_owe_me: 'They owe me', even: 'Even', squashed: 'Squashed' };
/**
 * His own ledger while he plays. One tap says how he feels, then he may say why. `pick` is { who, stands, loud } while a
 * feeling waits for its reason. Nothing but something open can be squashed.
 */
export function myLedger(beef, who, people, pick = null) {
  const rows = beef.rows[beef.mine] ?? [];
  return people.map(({ i, xmage }) => {
    const p = who(i), r = rows.find(x => x.who === i), open = r && !settled(r.stands), [icon, says] = sign(r?.stands), now = pick?.who === xmage ? pick : null;
    const chips = Object.keys(FEEL).filter(k => k !== 'squashed' || open).filter(k => k !== 'even' || !open).map(k => `<button type="button" data-feel="${k}" data-at="${esc(xmage)}" aria-pressed="${(now?.stands ?? r?.stands ?? 'even') === k}">${SIGNS[k][0]} ${FEEL[k]}</button>`).join('');
    const why = now ? `<form class="bf-why" data-k="why" data-at="${esc(xmage)}"><input id="bf-why" maxlength="200" autocomplete="off" value="${esc(now.why ?? '')}" placeholder="What did they do? (or skip it)" aria-label="Why, if you want to say"><div><button type="button" class="bf-loud" data-loud="1" aria-pressed="${now.loud}" title="Say it to the table too">${now.loud ? '📣 Out loud' : '🤫 Just me'}</button><button class="bf-write">Write it down</button></div></form>` : '';
    return `<article class="bf-mine ${r?.stands ?? 'even'}" data-k="mine${i}" style="--w:${p.c}"><header><span class="face" style="--c:${p.c}" aria-hidden="true">${p.face}</span><div><b>${icon} ${esc(r ? says(p.name).replace('owes them', 'owes you').replace(/^Owes /u, 'You owe ') : p.name)}</b>${r?.why ? `<p>${esc(r.why)}</p>` : '<p class="nah">Nothing between you yet.</p>'}</div></header><div class="bf-feel">${chips}</div>${why}</article>`;
  }).join('');
}

/** Offers waiting for his answer, right above where he types. */
export const offerStrip = (deals, who) => (deals ?? []).filter(d => d.mine && d.state === 'offered').map(d => { const a = who(d.a); return `<div class="deal-ask" data-k="ask${d.n}"><span class="face" style="--c:${a.c}" aria-hidden="true">${a.face}</span><div><b>${esc(a.name)} offers you a deal</b><p>${esc(d.terms)}</p><small>Would run until ${esc(ends(d))}</small>${dealAnswers(d, a.xmage ?? a.name)}</div></div>`; }).join('');
/** Whom a typed line might be offering a deal, out of the people he can offer one. Only ever a suggestion: he has to tap it. */
export function dealHint(text, offer) {
  if (!/\b(?:deal|truce|peace|alliance|ally|team up|call it even|leave me alone|if you|don.?t (?:attack|hit|swing|touch))\b/iu.test(text)) return null;
  const at = offer.filter(o => [o.name, o.xmage].some(n => n && new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text)));
  return at.length === 1 ? at[0] : null;
}
/** The Beef Ledger tab. */
export function beefTab(beef, deals, who, offer = [], { people = [], pick = null, dealing = false } = {}) {
  const part = (k, icon, title, body, n) => (body ? `<section class="bf-part ${k}" data-k="${k}"><h4>${icon} ${title}${n ? `<em>${n}</em>` : ''}</h4>${body}</section>` : '');
  const top = part('deals', '🤝', 'Deals', (dealCards(deals, who) || (dealing ? '<p class="bf-none">No deals on right now.</p>' : '')) + pastDeals(deals, who) + (offer.length ? `<div class="bf-offer" data-k="offer"><small>Offer one to</small>${offer.map(o => `<button data-offer="${esc(o.xmage)}">${esc(o.name)}</button>`).join('')}</div>` : ''));
  if (beef?.mine != null) return `${top}${part('live', '🥩', 'Your beef', myLedger(beef, who, people, pick))}<p class="bf-none" data-k="shut">🤫 Theirs stay hidden while you play. They open once you’re out or the game is over.</p>`;
  if (!beef?.open) return `${top}<p class="bf-none" data-k="shut">${beef?.on ? '🤫 Hidden while you play, so you can’t read their minds. It opens once you’re out or the game is over.' : 'No ledger at this table.'}</p>`;
  const { live, squashed, grave } = beefStory(beef, who);
  const card = r => { const a = who(r.by), b = who(r.who), [icon, says] = sign(r.stands), head = r.stands === 'they_owe_me' ? `${b.name} owes ${a.name}` : `${a.name} ${{ beef: 'has beef with', allies: 'is allied with', i_owe_them: 'owes' }[r.stands] ?? says('')} ${b.name}`; return `<article class="bf-card ${r.stands}${b.isDm ? ' dm' : ''}" data-k="c${r.by}-${r.who}-${r.n}" style="--w:${a.c}">${pair(a, b)}<div><b>${icon} ${esc(head)}${b.isDm ? ' <span class="dm-tag">the DM</span>' : ''}</b>${when(r)}<p>${esc(r.why)}</p>${proof(r)}${r.angle ? `<p class="bf-say"><i>The plan</i> ${esc(r.angle)}</p>` : ''}</div></article>`; };
  const ended = r => { const a = who(r.by), b = who(r.who); return `<article class="bf-card squashed" data-k="q${r.n}">${pair(a, b)}<div><b>🧊 ${esc(a.name)} let it go${r.again ? '… for a bit' : ''}</b>${when(r)}<p class="was">${SIGNS[r.was]?.[0] ?? ''} ${esc(r.about)}</p><p>${esc(r.why)}</p><small class="bf-both">${r.again ? '🔥 It’s back on' : r.both ? '🤝 Both sides are good' : `👀 ${esc(b.name)} hasn’t let it go`}</small></div></article>`; };
  const dead = r => { const a = who(r.by), b = who(r.who); return `<article class="bf-card grave" data-k="g${r.by}-${r.who}">${pair(a, b)}<div><b>${a.out ? `🪦 ${esc(a.name)} took this to the grave` : `🪦 ${esc(b.name)} died with this open`}</b><p>${sign(r.stands)[0]} ${esc(a.name)} on ${esc(b.name)}: ${esc(r.why)}</p></div></article>`; };
  return `${top}${part('live', '🥩', 'Going on now', live.map(card).join('') || '<p class="bf-none">Everybody is getting along. Suspicious.</p>', live.length)}${part('squashed', '🧊', 'Squashed', squashed.map(ended).join(''), squashed.length)}${part('grave', '🪦', 'To the grave', grave.map(dead).join(''), grave.length)}`;
}
