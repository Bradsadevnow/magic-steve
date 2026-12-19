// Full-art card faces for the Table (Brad, 2026-12-18): the art fills a portrait card and the card's words sit on
// frosted panels over it, so the hand, the stack and the battlefield can be read without hovering. Basic lands stay
// small tiles. The frame is our own: a name bar, mana pips, a type line and a text panel, no copied card frame.

export const BASIC_NAMES = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);

/** Basic lands (snow ones too) keep the compact tile; everything else gets a face. */
export function isBasicLand(name) {
  const n = String(name || '').replace(/^Snow-Covered\s+/u, '');
  return BASIC_NAMES.has(n);
}

/** "{2}{B}{G/P}" → ["2", "B", "G/P"]. */
export function manaPips(cost) {
  return [...String(cost || '').matchAll(/\{([^}]+)\}/gu)].map(m => m[1].toUpperCase());
}

const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];

/**
 * The card's colors for its frame tint: from its mana cost, else (lands, mostly) from the mana its text adds.
 * Returns letters in WUBRG order; [] is colorless.
 */
export function cardColors(cost, text = '') {
  const fromCost = new Set(manaPips(cost).flatMap(p => p.split('/')).filter(s => COLOR_ORDER.includes(s)));
  if (fromCost.size) return COLOR_ORDER.filter(c => fromCost.has(c));
  const adds = new Set();
  for (const m of String(text || '').matchAll(/Add ((?:\{[^}]+\}(?:,? (?:or )?)?)+)/gu)) {
    for (const p of manaPips(m[1])) if (COLOR_ORDER.includes(p)) adds.add(p);
  }
  if (/any color/iu.test(text)) return [...COLOR_ORDER];
  return COLOR_ORDER.filter(c => adds.has(c));
}

/**
 * XMage's rules lines are HTML-ish: "&mdash;", "ICON_..." markers, empty ": " lines and "Ability: x" joins. Clean
 * them into plain lines for a card face, used only when the catalog has no Oracle text.
 */
export function cleanRules(rules = []) {
  const decode = s => s.replace(/&mdash;/gu, '—').replace(/&ndash;/gu, '–').replace(/&amp;/gu, '&').replace(/&quot;/gu, '"')
    .replace(/&#39;|&apos;/gu, "'").replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/<[^>]+>/gu, '');
  return (Array.isArray(rules) ? rules : [rules])
    .map(r => decode(String(r ?? '')))
    .filter(r => !/^ICON_/u.test(r.trim()))
    .map(r => r.replace(/^:\s*/u, '').replace(/:\s*(?=[A-Z][a-z]+ —)/u, '\n').trim())
    .filter(r => r && r !== ':')
    .join('\n');
}

/** A text size class for the panel, so long Oracle text still fits: short, medium, long, epic. */
export function textSize(text) {
  const n = String(text || '').length;
  return n <= 90 ? 'short' : n <= 200 ? 'medium' : n <= 340 ? 'long' : 'epic';
}

/** Frame tint: one color's name, "multi" for two or more, "colorless" for none. */
export function frameTint(colors) {
  if (!colors.length) return 'colorless';
  if (colors.length > 1) return 'multi';
  return { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' }[colors[0]];
}

/**
 * The words on a face: { title, cost, typeLine, text }. An ability on the stack is its source's ability, with only
 * the ability's text (environment 48 draws it the same way for Steve).
 */
export function faceWords(c, info = null, { ability = null } = {}) {
  if (ability) {
    return { title: `${c.name}'s ability`, cost: '', typeLine: /^(when|whenever|at)\b/iu.test(ability) ? 'Triggered ability' : 'Ability', text: ability };
  }
  if (info?.name?.includes(' // ') && info?.type_line?.includes(' // ')) {
    const [frontName, backName] = info.name.split(' // ').map(s => s.trim());
    const [frontType, backType] = info.type_line.split(' // ').map(s => s.trim());
    const [frontText = '', backText = ''] = String(info.oracle_text || '').split(/\n—\n/u);
    const asBackLand = Boolean(c.is_land && /\bLand\b/iu.test(backType) && !/\bLand\b/iu.test(frontType));
    const asBackName = String(c.name || '').trim().toLowerCase() === backName.toLowerCase();
    if (asBackLand || asBackName) {
      return {
        title: backName,
        cost: '',
        typeLine: `${backType} · ⇄ ${frontName}`,
        text: backText.trim() || cleanRules(c.rules),
      };
    }
    return {
      title: frontName,
      cost: c.mana_cost || info.mana_cost || '',
      typeLine: `${frontType} · ⇄ ${backName} (${backType})`,
      text: [frontText.trim(), backText.trim() ? `⇄ ${backName} (${backType}): ${backText.trim()}` : ''].filter(Boolean).join('\n'),
    };
  }
  const text = info?.oracle_text || cleanRules(c.rules);
  return { title: c.name || 'Card', cost: c.mana_cost || info?.mana_cost || '', typeLine: info?.type_line || c.type || '', text };
}
