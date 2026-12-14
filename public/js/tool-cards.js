// Per-turn tool cards under Steve's replies in Chat, and the rickroll pop-up.
// A search card shows what he looked up, the Wikimedia picture he saw (with the
// credit its licence asks for), and the sources; the gate's details fold away.
// The rickroll plays once in a floating sticker player that lives outside the
// chat log, so the chat redrawing never restarts the song.
import { DECISION, bodyText, verbOf } from './tools-panel.js';
import { burstFrom, fireworks } from './sparkle.js';

export const RICKROLL_ID = 'dQw4w9WgXcQ';
// Wikimedia's picture hosts; a picture from anywhere else is never shown.
const PICTURE_HOSTS = ['upload.wikimedia.org', 'thumb.wikimedia.org'];
const SEEN_KEY = 'steve.rickrolled';
const FRESH_SEC = 180;

const hostOf = url => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
};
const httpsOnly = url => {
  try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; } catch { return null; }
};
const queryOf = r => r.fetched?.query || /query:([^;]*)/.exec(r.nomination || '')?.[1]?.trim() || '';

function el(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function link(document, href, text, className) {
  const a = el(document, 'a', className, text);
  a.setAttribute('href', href);
  a.setAttribute('target', '_blank');
  a.setAttribute('rel', 'noopener noreferrer');
  return a;
}

/** The gate's side of the story, folded away. */
function gateDetails(document, r) {
  const more = el(document, 'details', 'tool-card-more');
  more.append(el(document, 'summary', null, 'Gate receipt'));
  more.append(el(document, 'code', null, r.nomination || ''));
  const why = r.decision === 'ACCEPT' ? 'Allowed: every check passed.' : bodyText(r);
  if (why) more.append(el(document, 'p', null, why));
  return more;
}

const DECK_ART = name => `/api/magic/art?name=${encodeURIComponent(name)}`;
const RUN_WORD = { coaching: 'Coaching · you at the table', autonomous: 'Autonomous', benchmark: 'Benchmark · unassisted' };

function pips(document, colors) {
  const box = el(document, 'span', 'deck-tile-pips');
  for (const c of String(colors || 'C').split('')) box.append(el(document, 'span', `mana-pip pip-${c}`, c));
  return box;
}

function deckFace(document, d, className = 'chat-deck') {
  const face = el(document, 'div', className);
  if (d.cover) {
    const img = el(document, 'img', 'chat-deck-art');
    img.setAttribute('src', DECK_ART(d.cover));
    img.setAttribute('alt', '');
    img.setAttribute('loading', 'lazy');
    img.addEventListener?.('error', () => img.remove(), { once: true });
    face.append(img);
  }
  const info = el(document, 'div', 'chat-deck-info');
  info.append(pips(document, d.colors), el(document, 'span', 'chat-deck-name', d.name),
    el(document, 'span', 'chat-deck-cat', `${d.category}${d.count ? ` · ${d.count} cards` : ''}`));
  face.append(info);
  return face;
}

function action(document, label, className, onClick) {
  const b = el(document, 'button', `btn sm ${className}`, label);
  b.setAttribute('type', 'button');
  b.dataset.sparkleClick = 'custom';
  b.addEventListener('click', event => { burstFrom(event.currentTarget); onClick(); });
  return b;
}

const cardsAsked = f => [f?.query && `“${f.query}”`, f?.colors, f?.type, f?.format, f?.mv != null && `≤ ${f.mv} mana`, f?.commander && 'commanders']
  .filter(Boolean).join(' · ');

/** "{2}{W}" → mana pips. */
function costPips(document, cost) {
  const box = el(document, 'span', 'chat-card-cost');
  // A double-faced card's cost is "{2}{W}{W} // {1}{W}": the front face's is what you pay to cast it.
  for (const [, sym] of String(cost || '').split(' // ')[0].matchAll(/\{([^}]+)\}/g)) {
    const s = sym.replace('/', '');
    box.append(el(document, 'span', `mana-pip ${/^[WUBRGC]$/.test(s) ? `pip-${s}` : 'pip-N'}`, s));
  }
  return box;
}

/** Cards from the catalog: art, cost, type and text, each one flips open on a click. */
function cardGrid(document, fetched) {
  const box = el(document, 'div', 'chat-cards');
  if (fetched.missing) { box.append(el(document, 'p', 'tool-card-note', 'The card catalog isn’t built yet: run node scripts/build-catalog.mjs.')); return box; }
  if (!fetched.cards?.length) { box.append(el(document, 'p', 'tool-card-note', 'No card XMage can play matched.')); return box; }
  for (const c of fetched.cards) {
    const face = el(document, 'details', 'chat-card');
    face.dataset.identity = c.identity || 'C';
    const top = el(document, 'summary', 'chat-card-top');
    const img = el(document, 'img', 'chat-card-art');
    img.setAttribute('src', DECK_ART(c.name));
    img.setAttribute('alt', '');
    img.setAttribute('loading', 'lazy');
    img.addEventListener?.('error', () => img.remove(), { once: true });
    const head = el(document, 'div', 'chat-card-head');
    head.append(el(document, 'span', 'chat-card-name', c.name), costPips(document, c.cost));
    top.append(img, head, el(document, 'span', 'chat-card-type', `${c.type}${c.pt ? ` · ${c.pt}` : ''}${c.loyalty ? ` · ✦${c.loyalty}` : ''}`));
    face.append(top, el(document, 'p', 'chat-card-text', c.text));
    const badges = el(document, 'div', 'chat-card-badges');
    if (c.commander) badges.append(el(document, 'span', 'chat-card-badge is-commander', '👑 Commander'));
    if (c.legal?.length) badges.append(el(document, 'span', 'chat-card-badge', c.legal.join(' · ')));
    face.append(badges);
    box.append(face);
  }
  if (fetched.total > fetched.cards.length) box.append(el(document, 'p', 'tool-card-note', `${fetched.total - fetched.cards.length} more cards match.`));
  return box;
}

/** The rule as written: its number, title and lines. */
function rulesCard(document, fetched) {
  const box = el(document, 'div', 'chat-rule');
  if (fetched.missing) { box.append(el(document, 'p', 'tool-card-note', 'The rules aren’t built yet: run node scripts/build-rules.mjs.')); return box; }
  if (!fetched.found) { box.append(el(document, 'p', 'tool-card-note', 'Nothing in the Comprehensive Rules matched.')); return box; }
  box.append(el(document, 'div', 'chat-rule-title', fetched.found.title));
  for (const line of fetched.found.lines) box.append(el(document, 'p', line.trimStart().startsWith('Example:') ? 'chat-rule-example' : 'chat-rule-line', line.trim()));
  if (fetched.effective) box.append(el(document, 'p', 'tool-card-note', `Comprehensive Rules, effective ${fetched.effective}`));
  return box;
}

/** Decks Steve found: each one can go to Steve or the Mage with a click. */
function deckList(document, fetched, onSetup) {
  const box = el(document, 'div', 'chat-decks');
  if (!fetched.decks?.length) {
    box.append(el(document, 'p', 'tool-card-note', 'Nothing on the shelf matched.'));
    return box;
  }
  for (const d of fetched.decks) {
    const row = deckFace(document, d);
    const buttons = el(document, 'div', 'chat-deck-actions');
    buttons.append(action(document, '🃏 Steve plays it', 'chat-deck-pick', () => onSetup?.({ steve: d })),
      action(document, '😈 The Mage plays it', 'chat-deck-pick', () => onSetup?.({ opp: d })));
    row.append(buttons);
    box.append(row);
  }
  if (fetched.total > fetched.decks.length) box.append(el(document, 'p', 'tool-card-note', `${fetched.total - fetched.decks.length} more on the shelf match.`));
  return box;
}

/** A match Steve suggests: one click sets the Table up; dealing stays yours. */
function matchCard(document, fetched, onSetup) {
  const box = el(document, 'div', 'chat-match');
  if (!fetched.deck) {
    box.append(el(document, 'p', 'tool-card-note', `No deck called “${fetched.missing?.[0] ?? '?'}” is on the shelf.`));
    return box;
  }
  const versus = el(document, 'div', 'chat-match-versus');
  const side = (who, d) => {
    const wrap = el(document, 'div', `chat-match-side chat-match-side--${who}`);
    wrap.append(el(document, 'span', 'chat-match-who', who === 'steve' ? '🃏 Steve' : '😈 The Mage'));
    wrap.append(d ? deckFace(document, d, 'chat-deck chat-deck--tall') : el(document, 'p', 'tool-card-note', 'whatever is picked'));
    return wrap;
  };
  versus.append(side('steve', fetched.deck), el(document, 'span', 'chat-match-vs', 'VS'), side('opp', fetched.opponent));
  box.append(versus, el(document, 'p', 'chat-match-run', RUN_WORD[fetched.run] || fetched.run));
  if (fetched.missing?.length) box.append(el(document, 'p', 'tool-card-note', `Not on the shelf: ${fetched.missing.join(', ')}.`));
  const go = action(document, '✨ Set it up at the Table', 'primary chat-match-go', () => {
    onSetup?.({ steve: fetched.deck, opp: fetched.opponent, run: fetched.run });
    go.textContent = '✓ Set up: deal when ready';
  });
  box.append(go);
  return box;
}

/** A card for one tool use on one reply. */
export function toolCard(document, r, { onReplay, onSetup } = {}) {
  const verb = verbOf(r.nomination) || 'tool';
  const d = DECISION[r.decision] || { tag: 'no', word: String(r.decision || 'unknown').toLowerCase() };
  const ok = r.decision === 'ACCEPT';
  const card = el(document, 'div', 'tool-card');
  card.dataset.tag = d.tag;
  card.dataset.kind = verb === 'web_search' ? 'search' : verb === 'rickroll' ? 'rickroll'
    : verb === 'find_decks' ? 'decks' : verb === 'suggest_match' ? 'match'
    : verb === 'search_cards' ? 'cards' : verb === 'rules_lookup' ? 'rules' : 'tool';

  const head = el(document, 'div', 'tool-card-head');
  const icon = { web_search: '🔎', rickroll: '🎵', find_decks: '🗃️', suggest_match: '⚔️', search_cards: '🃏', rules_lookup: '📜' }[verb] || '🛠';
  const asked = [r.fetched?.query && `“${r.fetched.query}”`, r.fetched?.colors && r.fetched.colors].filter(Boolean).join(' · ');
  const title = verb === 'web_search' ? `Looked up “${queryOf(r)}”`
    : verb === 'rickroll' ? (ok ? 'Rickrolled you' : 'Tried to rickroll you')
    : verb === 'find_decks' ? `Looked through your decks${asked ? ` for ${asked}` : ''}`
    : verb === 'suggest_match' ? 'How about this match?'
    : verb === 'search_cards' ? `Dug through every card${cardsAsked(r.fetched) ? ` for ${cardsAsked(r.fetched)}` : ''}`
    : verb === 'rules_lookup' ? `Checked the rules on “${r.fetched?.query || ''}”` : verb;
  head.append(el(document, 'span', 'tool-card-icon', icon), el(document, 'span', 'tool-card-title', title));
  if (!ok) head.append(el(document, 'span', 'tool-card-badge', d.word));
  card.append(head);

  if (verb === 'web_search' && ok && r.fetched) {
    const image = r.fetched.image;
    const thumb = image?.thumb && PICTURE_HOSTS.includes(hostOf(image.thumb)) ? image.thumb : null;
    if (thumb) {
      const figure = el(document, 'figure', 'tool-card-picture');
      const img = el(document, 'img');
      img.setAttribute('src', thumb);
      img.setAttribute('alt', image.title || 'Picture from Wikimedia Commons');
      img.setAttribute('loading', 'lazy');
      img.setAttribute('referrerpolicy', 'no-referrer');
      const page = image.page && hostOf(image.page) === 'commons.wikimedia.org' ? image.page : null;
      figure.append(page ? (() => { const a = link(document, page, null, 'tool-card-picture-link'); a.append(img); return a; })() : img);
      figure.append(el(document, 'figcaption', null, `${image.title} · ${image.author} · ${image.license} · Wikimedia Commons`));
      card.append(figure);
    } else if (r.fetched.imageWanted) {
      card.append(el(document, 'p', 'tool-card-note', `No free picture of “${r.fetched.imageWanted}” turned up.`));
    }
    if (r.fetched.error) card.append(el(document, 'p', 'tool-card-note', `The search failed: ${r.fetched.error}`));
    const sources = (r.fetched.links || []).map(l => ({ href: httpsOnly(l.url), title: l.title })).filter(l => l.href);
    if (sources.length) {
      const list = el(document, 'ul', 'tool-card-sources');
      for (const source of sources) {
        const li = el(document, 'li');
        const a = link(document, source.href, hostOf(source.href) || 'source', 'tool-card-source');
        if (source.title) a.setAttribute('title', source.title);
        li.append(a);
        list.append(li);
      }
      card.append(list);
    }
    if (r.fetched.summary) {
      const notes = el(document, 'details', 'tool-card-more');
      notes.append(el(document, 'summary', null, 'What he read'), el(document, 'p', 'tool-card-notes', r.fetched.summary));
      card.append(notes);
    }
  } else if (verb === 'find_decks' && ok && r.fetched) {
    card.append(deckList(document, r.fetched, onSetup));
  } else if (verb === 'suggest_match' && ok && r.fetched) {
    card.append(matchCard(document, r.fetched, onSetup));
  } else if (verb === 'search_cards' && ok && r.fetched) {
    card.append(cardGrid(document, r.fetched));
  } else if (verb === 'rules_lookup' && ok && r.fetched) {
    card.append(rulesCard(document, r.fetched));
  } else if (verb === 'rickroll' && ok) {
    const row = el(document, 'div', 'tool-card-rickroll');
    row.append(el(document, 'span', null, 'Never Gonna Give You Up'));
    const replay = el(document, 'button', 'btn sm tool-card-replay', 'Replay 🎵');
    replay.setAttribute('type', 'button');
    replay.dataset.sparkleClick = 'custom';
    replay.addEventListener('click', () => onReplay?.(replay));
    row.append(replay);
    card.append(row);
  } else if (!ok) {
    const why = bodyText(r);
    if (why) card.append(el(document, 'p', 'tool-card-note', why));
  }
  card.append(gateDetails(document, r));
  return card;
}

/** The floating rickroll player. Plays once per new prank, never on old ones. */
export class RickrollPlayer {
  constructor(document, { storage = globalThis.localStorage, now = () => Date.now() / 1000 } = {}) {
    this.document = document;
    this.storage = storage;
    this.now = now;
    this.pop = null;
    try { this.seen = new Set(JSON.parse(storage?.getItem(SEEN_KEY) || '[]')); } catch { this.seen = new Set(); }
  }

  remember(id) {
    this.seen.add(String(id));
    try { this.storage?.setItem(SEEN_KEY, JSON.stringify([...this.seen].slice(-50))); } catch { /* private mode */ }
  }

  /** Look over fresh receipts; a rickroll nobody has seen yet, made just now, plays. */
  check(receipts = []) {
    let fresh = null;
    for (const r of receipts) {
      if (r.decision !== 'ACCEPT' || verbOf(r.nomination) !== 'rickroll' || r.id == null || this.seen.has(String(r.id))) continue;
      this.remember(r.id);
      const ts = Number(r.receipt?.ts);
      if (Number.isFinite(ts) && this.now() - ts < FRESH_SEC) fresh = r;
    }
    if (fresh) this.play();
    return Boolean(fresh);
  }

  play(fromEl) {
    const doc = this.document;
    if (!doc.body) return;
    this.close();
    const pop = el(doc, 'div', 'rickroll-pop');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Steve rickrolled you');
    const banner = el(doc, 'div', 'rickroll-banner', '🎵 YOU’VE BEEN RICKROLLED 🎵');
    const frame = el(doc, 'iframe', 'rickroll-frame');
    frame.setAttribute('src', `https://www.youtube-nocookie.com/embed/${RICKROLL_ID}?autoplay=1&rel=0&playsinline=1`);
    frame.setAttribute('title', 'Never Gonna Give You Up');
    frame.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    const close = el(doc, 'button', 'rickroll-close', '×');
    close.setAttribute('type', 'button');
    close.setAttribute('aria-label', 'Close the rickroll');
    close.addEventListener('click', () => this.close());
    // YouTube refuses to embed the official video in some places (it did in the
    // in-app browser on 2026-12-07), so the classic rickroll stays one click away.
    const fallback = link(doc, `https://www.youtube.com/watch?v=${RICKROLL_ID}`, 'Won’t play here? Open it on YouTube ↗', 'rickroll-link');
    pop.append(banner, frame, fallback, close);
    doc.body.append(pop);
    this.pop = pop;
    fireworks(banner);
    if (fromEl) burstFrom(fromEl, { count: 14, speed: 140 });
  }

  close() {
    this.pop?.remove();
    this.pop = null;
  }
}
