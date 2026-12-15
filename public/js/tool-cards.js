// Per-turn tool cards under Steve's replies in Chat, and the rickroll pop-up.
// A search card shows what he looked up, the Wikimedia picture he saw (with the
// credit its licence asks for), and the sources; the gate's details fold away.
// The rickroll plays once in a floating sticker player that lives outside the
// chat log, so the chat redrawing never restarts the song.
import { DECISION, bodyText, verbOf } from './tools-panel.js';
import { burstFrom } from './sparkle.js';

function el(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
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
export function toolCard(document, r, { onSetup } = {}) {
  const verb = verbOf(r.nomination) || 'tool';
  const d = DECISION[r.decision] || { tag: 'no', word: String(r.decision || 'unknown').toLowerCase() };
  const ok = r.decision === 'ACCEPT';
  const card = el(document, 'div', 'tool-card');
  card.dataset.tag = d.tag;
  card.dataset.kind = verb === 'find_decks' ? 'decks' : verb === 'suggest_match' ? 'match'
    : verb === 'search_cards' ? 'cards' : verb === 'rules_lookup' ? 'rules' : 'tool';

  const head = el(document, 'div', 'tool-card-head');
  const icon = { find_decks: '🗃️', suggest_match: '⚔️', search_cards: '🃏', rules_lookup: '📜' }[verb] || '🛠';
  const asked = [r.fetched?.query && `“${r.fetched.query}”`, r.fetched?.colors && r.fetched.colors].filter(Boolean).join(' · ');
  const title = verb === 'find_decks' ? `Looked through your decks${asked ? ` for ${asked}` : ''}`
    : verb === 'suggest_match' ? 'How about this match?'
    : verb === 'search_cards' ? `Dug through every card${cardsAsked(r.fetched) ? ` for ${cardsAsked(r.fetched)}` : ''}`
    : verb === 'rules_lookup' ? `Checked the rules on “${r.fetched?.query || ''}”` : verb;
  head.append(el(document, 'span', 'tool-card-icon', icon), el(document, 'span', 'tool-card-title', title));
  if (!ok) head.append(el(document, 'span', 'tool-card-badge', d.word));
  card.append(head);

  if (verb === 'find_decks' && ok && r.fetched) {
    card.append(deckList(document, r.fetched, onSetup));
  } else if (verb === 'suggest_match' && ok && r.fetched) {
    card.append(matchCard(document, r.fetched, onSetup));
  } else if (verb === 'search_cards' && ok && r.fetched) {
    card.append(cardGrid(document, r.fetched));
  } else if (verb === 'rules_lookup' && ok && r.fetched) {
    card.append(rulesCard(document, r.fetched));
  } else if (!ok) {
    const why = bodyText(r);
    if (why) card.append(el(document, 'p', 'tool-card-note', why));
  }
  card.append(gateDetails(document, r));
  return card;
}
