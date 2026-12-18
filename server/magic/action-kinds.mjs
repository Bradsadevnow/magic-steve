/**
 * What kind of action an offered choice is (environment 47, 2026-12-18), shared by the prompt and the hold verifier so
 * they never disagree. XMage labels a flashback cast "activate" ("Lava Dart (activate: Flashback sacrifice a
 * Mountain)"); it is a cast from the graveyard, and both the prompt and a hold scoped to "cast" treat it as one.
 */

export const HOLD_ACTIONS = ['play_land', 'cast', 'activate', 'spend_mana'];

const GRAVEYARD_CAST = /^(flashback|jump-start|escape|retrace|harmonize)\b[\s—-]*(.*)$/iu;

/** A choice that casts its card from the graveyard: { keyword, cost } (cost as XMage words it), else null. */
export function graveyardCast(c) {
  if (c?.action !== 'activate') return null;
  for (const raw of c.playable_abilities ?? []) {
    const m = GRAVEYARD_CAST.exec(String(raw).replace(/&mdash;/gu, '—').trim());
    if (m) return { keyword: m[1].toLowerCase(), cost: m[2].replace(/\.$/u, '').trim() };
  }
  return null;
}

/** 'play_land', 'cast', 'activate' or null for one offered choice. */
export function choiceActionKind(c) {
  if (!c) return null;
  if (c.action === 'land') return 'play_land';
  if (c.action === 'cast') return 'cast';
  if (c.action === 'activate') return graveyardCast(c) ? 'cast' : 'activate';
  return null;
}

/** A card's own spell text, without its keyword-cost lines (flashback and the like) and their reminder text. */
export function spellText(rules = [], name = '') {
  return rules.map(r => String(r).replace(/&mdash;/gu, '—').replace(/\{this\}/gu, name).trim())
    .filter(r => r && !GRAVEYARD_CAST.test(r) && !/^(dredge|suspend|cycling|madness)\b/iu.test(r));
}
