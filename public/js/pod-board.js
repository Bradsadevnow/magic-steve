const BASICS = /^(?:Snow-Covered )?(?:Plains|Island|Swamp|Mountain|Forest|Wastes)$/u;

function make(doc, tag, className, text) {
  const node = doc.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(doc, className, text, action) {
  const node = make(doc, 'button', className, text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

export function drawPodBoard(root, table, { combat, auras, isLand, renderCards, renderCard, renderCommand = renderCard, targets, highlight, onSample, onLayout }) {
  const doc = root.ownerDocument;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const buttonFor = (cls, text, action) => button(doc, cls, text, action);
  // Live and recorded pods as well as the samples (2026-12-21): whatever the table has, nothing assumed.
  const players = table.seat_board ?? [];
  const steve = players.find(player => player.is_you) ?? { name: 'Steve', is_you: true, battlefield: [], hand: [] };
  const opponents = players.filter(player => !player.is_you);
  const { active_player: active, priority_player: priority, stack = [] } = table.seat_state ?? {};
  const commanders = table.game?.workshop?.podCommanders ?? {};
  const out = seat => Boolean(seat.has_left) || Number(seat.life) <= 0;
  const standing = opponents.filter(seat => !out(seat));
  const featured = combat.arrows.find(arrow => arrow.defender)?.defender ?? (priority && priority !== steve.name ? priority : null)
    ?? (standing[0] ?? opponents[0])?.name;
  const headings = [];
  const bodies = [];
  let focused = opponents.some(seat => seat.name === root.dataset.focus) ? root.dataset.focus : '';

  function updateFocus() {
    root.dataset.focus = focused;
    const shown = focused || featured;
    for (const [index, heading] of headings.entries()) {
      const picked = opponents[index].name === shown;
      heading.setAttribute('aria-pressed', String(opponents[index].name === focused));
      heading.dataset.featured = String(picked);
      bodies[index].dataset.featured = String(picked);
    }
    onLayout();
  }

  const toolbar = el('div', 'pod-toolbar');
  toolbar.append(el('strong', 'pod-preview-label', table.podPreview ? '✦ Commander pod preview'
    : `✦ Commander pod · ${standing.length} of ${opponents.length} opponents still in`));
  const presets = el('div', 'pod-presets');
  presets.setAttribute('role', 'group');
  presets.setAttribute('aria-label', 'Preview positions');
  for (const [key, label] of [['attack', 'Lathril attack'], ['crowded', 'Crowded table']]) {
    const preset = buttonFor('btn sm quiet pod-preset', label, () => onSample(key));
    preset.setAttribute('aria-pressed', String(table.podPreview === key));
    presets.append(preset);
  }
  if (table.podPreview) toolbar.append(presets);

  function seatHead(seat, index) {
    const label = el('span', 'pod-seat-name', seat.name);
    const life = el('strong', 'pod-seat-life', out(seat) && !seat.is_you ? '💀 Out' : `♥ ${seat.life}`);
    const commander = el('span', 'pod-seat-commander', commanders[seat.name] ?? '');
    commander.title = commanders[seat.name] ?? '';
    const head = seat.is_you ? el('div', 'pod-seat-head') : buttonFor('pod-seat-head', '', () => {
      focused = focused === seat.name ? '' : seat.name;
      updateFocus();
    });
    head.style.setProperty('--seat', String(index + 1));
    head.dataset.defender = seat.name;
    if (out(seat) && !seat.is_you) head.dataset.out = 'true';
    head.dataset.active = String(seat.name === active);
    head.dataset.priority = String(seat.name === priority);
    const aimed = targets.players.get(seat.name) ?? [];
    if (aimed.length) head.dataset.targetOf = aimed.map(item => `s${item.index}`).join(' ');
    const status = [seat.name === active && 'Active', seat.name === priority && 'Priority'].filter(Boolean);
    if (!seat.is_you) {
      head.setAttribute('aria-controls', `pod-seat-${index}`);
      head.setAttribute('aria-label', `Inspect ${seat.name}, ${seat.life} life${status.length ? `, ${status.join(', ')}` : ''}`);
    }
    head.append(label, life, commander);
    if (status.length) head.append(el('span', 'pod-seat-status', status.join(' · ')));
    return head;
  }

  function makeInspectable(node) {
    const cards = node.tagName === 'BUTTON' ? [node] : node.querySelectorAll('.mtg-card');
    for (const card of cards) card.tabIndex = 0;
    return node;
  }

  function field(seat, index) {
    const body = el('section', 'pod-seat-body');
    body.id = `pod-seat-${index}`;
    body.setAttribute('aria-label', `${seat.name} battlefield`);
    body.style.setProperty('--seat', String(index + 1));
    if (out(seat) && !seat.is_you) body.dataset.out = 'true';
    const permanents = (seat.battlefield ?? []).filter(card => !auras.hosts.has(String(card.id)));
    const field = el('div', 'pod-field');
    const options = { combatMap: combat, auras, commander: commanders[seat.name] };
    const pieces = permanents.filter(card => !isLand(card));
    // Keep attackers, blockers and stack targets in the first row of a crowded seat.
    const attention = card => Number(combat.byId.has(String(card.id)) || targets.cards.has(String(card.id)));
    pieces.sort((a, b) => attention(b) - attention(a));
    // The command zone (Brad, 2026-12-22): each seat's commander waiting there, crowned, first in the field.
    const waiting = (seat.command_zone ?? []).filter(card => card && typeof card === 'object' && card.name);
    if (waiting.length) {
      const zone = el('div', 'pod-command');
      zone.setAttribute('aria-label', `${seat.name} command zone`);
      const tax = Number.isInteger(seat.commander_tax) && seat.commander_tax > 0 ? ` · tax +${seat.commander_tax * 2}` : '';
      zone.append(el('span', 'pod-command-label', `👑 Command${tax}`), ...waiting.map(card => makeInspectable(renderCommand(card))));
      field.append(zone);
    }
    field.append(...renderCards(pieces, options).map(makeInspectable));
    const lands = permanents.filter(isLand);
    const basics = lands.filter(card => BASICS.test(card.name));
    const landRow = el('div', 'pod-lands');
    landRow.setAttribute('aria-label', `${seat.name} lands`);
    landRow.append(...renderCards(lands.filter(card => !BASICS.test(card.name)), options).map(makeInspectable),
      ...renderCards(basics, { ...options, forceStack: true }).map(makeInspectable));
    const facts = el('div', 'pod-seat-facts', `${lands.filter(card => !card.tapped).length}/${lands.length} lands untapped · ${seat.hand_size ?? seat.hand?.length ?? 0} in hand`);
    for (const [zone, label] of [['graveyard', 'Graveyard'], ['exile', 'Exile']]) {
      const cards = seat[zone];
      if (!cards?.length) continue;
      const details = el('details', 'pod-zone');
      details.append(el('summary', '', `${label} ${cards.length}`), el('div', 'pod-zone-list', cards.map(card => card.name).join(' · ')));
      facts.append(details);
    }
    body.append(field, landRow, facts);
    return body;
  }

  const away = el('div', 'pod-opponents');
  for (const [index, seat] of opponents.entries()) {
    headings.push(seatHead(seat, index));
    bodies.push(field(seat, index));
  }
  away.append(...headings, ...bodies);

  const stackBar = el('section', 'pod-stack');
  stackBar.setAttribute('aria-label', 'Stack');
  const stackLine = (item, index) => {
    const label = el('strong', 'pod-stack-name', `${item.name || item.source_card}${item.ability_text ? ' · ability' : ''}`);
    const who = [item.owner, ...(item.targets ?? []).map(target => target.name ?? target)].filter(Boolean);
    const info = el('span', 'pod-stack-who', who.join(' → '));
    const line = el('div', 'pod-stack-line');
    line.tabIndex = 0;
    line.append(label, info);
    line.addEventListener('mouseenter', () => highlight(index, true));
    line.addEventListener('mouseleave', () => highlight(index, false));
    line.addEventListener('focus', () => highlight(index, true));
    line.addEventListener('blur', () => highlight(index, false));
    return line;
  };
  const items = stack ?? [];
  stackBar.append(el('strong', 'pod-stack-label', items.length ? '⚡ Next to resolve' : '⚡ Stack empty'));
  if (items.length) {
    stackBar.append(stackLine(items[0], 0));
    const detail = el('details', 'pod-stack-details');
    const list = el('ol', 'pod-stack-popover');
    for (const [index, item] of items.entries()) {
      const row = el('li', '');
      row.append(stackLine(item, index));
      if (item.ability_text) row.append(el('p', '', item.ability_text));
      list.append(row);
    }
    detail.append(el('summary', 'btn sm quiet', `Stack · ${items.length}`), list);
    stackBar.append(detail);
  }

  const home = el('div', 'pod-steve');
  const cards = el('div', 'pod-hand-cards');
  cards.append(...(steve.hand ?? []).map(card => makeInspectable(renderCard(card))));
  const hand = el('div', 'pod-hand');
  hand.append(el('strong', 'pod-hand-label', 'Hand'), cards);
  home.append(seatHead(steve, 3), field(steve, 3), hand);
  root.replaceChildren(toolbar, away, stackBar, home);
  updateFocus();
}
