// The Brew starter interview (2026-12-14): a scripted set of questions that walks Steve through a deck's identity,
// mulligans on real dealt hands, game plan, synergies and tactics, ending in a pilot's guide. The cockpit sends each
// step as an ordinary Brew message; Brad then extracts the conversation into Deck Memory and reviews it there.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cardByName } from './catalog.mjs';

const SCRIPT = fileURLToPath(new URL('./starter-interview.json', import.meta.url));

/** The script's steps, read fresh so Brad's edits apply to the next interview. */
export function loadInterview(file = SCRIPT) {
  const steps = JSON.parse(fs.readFileSync(file, 'utf8')).steps;
  if (!Array.isArray(steps) || !steps.length) throw new Error('The starter interview has no steps.');
  return steps.map(step => ({ kind: step.kind === 'hand' ? 'hand' : 'question', title: String(step.title || ''), text: String(step.text || '') }));
}

/** The 99 as single cards, shuffled with Fisher-Yates, and the top seven. */
export function dealHand(cards, random = Math.random) {
  const library = cards.flatMap(card => Array.from({ length: Math.max(0, Number(card.count) || 0) }, () => card.name));
  for (let i = library.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [library[i], library[j]] = [library[j], library[i]];
  }
  return library.slice(0, 7);
}

/**
 * One line per card, with cost and type from the catalog so Steve can judge curve and colors, then the land count.
 * In the first live run (2026-12-14) he kept a one-land hand and planned a two-drop on turn 1; the count is a fact
 * he can see at a glance, as a player would.
 */
export function handText(hand, catalog) {
  let lands = 0;
  const lines = hand.map(name => {
    const card = cardByName(catalog, name);
    if (/\bLand\b/u.test(String(card?.type ?? '').split('//')[0])) lands += 1;
    const facts = card ? [card.cost, card.type].filter(Boolean).join(', ') : 'not in the catalog';
    return `- ${name} (${facts})`;
  });
  return [...lines, `Lands: ${lands} of ${hand.length}.`].join('\n');
}

/** The messages for one interview of this draft, hands dealt now. */
export function interviewMessages(draft, catalog, { random = Math.random, steps = loadInterview() } = {}) {
  if (!draft.cards?.length) throw new Error('Add cards to the deck before the starter interview.');
  const commander = draft.commander || 'our commander';
  return steps.map(step => ({
    title: step.title,
    message: step.text
      .replaceAll('{commander}', commander)
      .replaceAll('{deck}', draft.name || 'this deck')
      .replaceAll('{hand}', step.kind === 'hand' ? handText(dealHand(draft.cards, random), catalog) : ''),
  }));
}
