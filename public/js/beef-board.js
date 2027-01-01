/**
 * The Beef Ledger on the board (server/magic/beef-ledger.mjs): a tag on each player for everybody they aren't even with, a
 * card that pops up when that changes, and the book with every ledger. Strings only, so it can be tested without a page.
 *
 * Nothing here decides who may see it. While Brad plays with his own key, the server sends no ledgers, so there is nothing
 * to draw. The dealer's key brings them all.
 */
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Each stand: its sign, and how it reads about somebody. */
export const SIGNS = { beef: ['🥩', n => `Beef with ${n}`], allies: ['🤝', n => `Allies with ${n}`], i_owe_them: ['🫡', n => `Owes ${n}`], they_owe_me: ['💰', n => `${n} owes them`], even: ['⚖️', n => `Even with ${n}`] };
const sign = k => SIGNS[k] ?? SIGNS.even;

/** What the view holds for a pod frame: each player's rows, and every entry so far in order. Empty when this key shows none. */
export function beefOf(view, names) {
  const at = n => names.indexOf(n), rows = Object.fromEntries((view?.seats ?? []).filter(s => s.beef).map(s => [s.name, Object.entries(s.beef).map(([who, r]) => ({ ...r, who: at(who) })).filter(r => r.who >= 0)]));
  return { on: Boolean(view?.table?.beef), open: Object.keys(rows).length > 0, rows: names.map(n => rows[n] ?? null),
    news: view?.seats ? (view.events ?? []).filter(e => e.type === 'beef' && at(e.to) >= 0 && at(e.player) >= 0).map(e => ({ n: e.n, by: at(e.to), who: at(e.player), stands: e.stands, was: e.was, why: e.why, because: e.because ?? [] })) : [] };
}
/** Small tags beside a player's name. Hovering one tells the reason and the receipt. */
export const beefTags = (rows, who) => (rows ?? []).filter(r => r.stands !== 'even').map(r => { const [icon, says] = sign(r.stands), p = who(r.who); return `<span class="bf ${r.stands}" data-k="bf${r.who}" data-beefbook="1" style="--w:${p.c}" data-list="${esc([`${icon} ${says(p.name)}`, r.why, ...(r.because ?? []).map(b => `🧾 ${b.text}`), ...(r.angle ? [`Their angle: ${r.angle}`] : [])].join('\n'))}">${icon}<b>${esc(p.name)}</b></span>`; }).join('');
/** The card that pops up when a player's standing with somebody changes. */
export function beefCard(e, who) {
  const [icon, says] = sign(e.stands), a = who(e.by), b = who(e.who), head = e.stands === 'even' ? 'Squashed' : says(b.name);
  return `<div class="bf-head"><span class="bf-icon">${icon}</span><span><small>Beef Ledger · ${esc(a.name)}</small><b>${esc(head)}</b></span></div><p>${esc(e.why)}</p>${e.because.slice(0, 2).map(r => `<div class="bf-slip">🧾 ${esc(r.text)}</div>`).join('')}`;
}
/** Worth a pop-up: anything new but a first "even", which says nothing. */
export const worthIt = e => e.was !== e.stands && !(e.stands === 'even' && (!e.was || e.was === 'even'));
/** Every ledger at the table, for the book. */
export function beefBook(beef, who) {
  const close = '<button class="old" data-beefbook="1" aria-label="Close">✕</button>';
  if (!beef?.open) return `<h3>🥩 Beef Ledger${close}</h3><p>${beef?.on ? 'Hidden while you play, so you can’t read their minds. It opens once you’re out or the game is over.' : 'No ledger here. Commander tables keep one, unless New game has it off.'}</p>`;
  const books = beef.rows.flatMap((rows, i) => { if (!rows) return []; const p = who(i);
    return [`<section data-k="b${i}" style="--c:${p.c}"><h4><span class="face" style="--c:${p.c}" aria-hidden="true">${p.face}</span>${esc(p.name)}</h4>${rows.map(r => { const [icon, says] = sign(r.stands), o = who(r.who); return `<article class="bf-row ${r.stands}" data-k="r${r.who}" style="--w:${o.c}"><b>${icon} ${esc(says(o.name))}</b>${r.round ? `<small>round ${r.round}</small>` : ''}<p>${esc(r.why)}</p>${(r.because ?? []).map(b => `<div class="bf-slip">🧾 ${esc(b.text)}</div>`).join('')}${r.wants ? `<p class="bf-say"><i>They want</i> ${esc(r.wants)}</p>` : ''}${r.angle ? `<p class="bf-say"><i>The angle</i> ${esc(r.angle)}</p>` : ''}</article>`; }).join('') || '<p class="bf-none">Nothing written yet.</p>'}</section>`]; });
  return `<h3>🥩 Beef Ledger${close}</h3><p>How each player thinks they stand with the others. Nobody at the table can read anybody else’s.</p>${books.join('')}`;
}
