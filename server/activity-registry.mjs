import crypto from 'node:crypto';

const registry = new Map();
export function registerActivity(definition) {
  if (!/^[a-z][a-z0-9_]*$/.test(definition.id) || registry.has(definition.id)) throw new Error('Invalid or duplicate activity ID.');
  if (typeof definition.start !== 'function' || !Number.isInteger(definition.version)) throw new Error('Activity needs a version and start function.');
  registry.set(definition.id, definition);
}
export function getActivityDefinition(id) {
  const definition = registry.get(id);
  if (!definition) throw new Error(`Unknown activity: ${id}`);
  return definition;
}
// The starter decks were cut (2026-12-13), but old sessions may still have one selected or in their history: those
// stay "starters", so a typed message goes to the ordinary conversation and their cards stay out of his history.
const RETIRED_STARTERS = new Set(['conversation_starters', 'premise_deck']);
export function isStarterActivity(id) {
  return RETIRED_STARTERS.has(id) || registry.get(id)?.starterOnly === true;
}
export function listActivities() {
  return [...registry.values()].filter(d => !d.hidden).map(d => ({
    id: d.id, label: d.label, version: d.version,
    canOpen: typeof d.openingPrompt === 'function',
    ...(d.topicOptions ? { topicOptions: d.topicOptions() } : {}),
    actions: Object.entries(d.actions || {}).map(([id, a]) => ({ id, label: a.label, input: a.input || null })),
  }));
}

registerActivity({
  id: 'open_conversation', label: 'Open Conversation', version: 1,
  start: () => ({ context: { summary: 'Open conversation with Steve.', objective: 'Respond naturally to the conversation.', rules: [], data: {} }, state: {} }),
});

// Talk at the table during a game (Magic Steve, 2026-12-13): Brad, coaching or watching, chats with Steve in
// the game's live session. Chat never moves a card or changes his plans; the session is binned when the game is filed.
registerActivity({
  id: 'magic_table_talk', label: 'Table talk', version: 1, hidden: true,
  start: ({ payload }) => {
    const game = payload?.game || {};
    return { context: {
      summary: `Talking with Brad during a Magic game: ${game.deck || 'Steve\'s deck'} vs ${game.opponent_deck || 'the opponent'}`,
      objective: 'You are in the middle of a game of Magic: The Gathering against a computer opponent. Brad, your friend and coach, is watching the table and talking with you.',
      rules: [
        'The top block before "---" is the live table from the game engine; everything after "---" is what Brad actually just said to you.',
        'Read Brad’s tone first: if he is joking, teasing, or talking shit, banter back like yourself—don’t go stiff or recite old memories.',
        'If he is asking why you made a play or coaching you on the line, lock in and talk through the actual board, life totals, and choices clearly.',
        'Talking never makes a move or changes your plans: you play your moves at the table, one decision at a time. Don’t say you have played or will certainly play something.',
        'Keep replies punchy, natural, and grounded in what is actually on the table.',
      ],
      data: { game_id: game.id || null, deck: game.deck || null, opponent_deck: game.opponent_deck || null, mode: game.mode || null, run_mode: game.run_mode || null },
    }, state: {} };
  },
});

// Talking one decision through with Brad (Magic Steve, 2026-12-13). Opened from the Table on any decision; closing
// it compresses the conversation into lessons (server/magic/review.mjs).
registerActivity({
  id: 'magic_decision_review', label: 'Talking a decision through', version: 1, hidden: true,
  start: ({ payload }) => {
    const d = payload?.decision || {};
    return { context: {
      summary: `Reviewing one Magic decision with Brad: ${d.message || 'a decision'} (game turn ${d.turn ?? '?'})`,
      objective: 'Brad, your coach, is going over one decision you made in a game of Magic: The Gathering with you: what you saw, what you did, and why. Work out together what to take from it.',
      rules: [
        'The first message starts with the table\'s record of the decision: what you saw, what you did and your reason then. That part is the record, not Brad\'s words.',
        'Say honestly what you were thinking, and where you were unsure. If the record shows you misread something (whose spell or creature it was, what a choice did), own it plainly.',
        'If Brad teaches you something, say how you understand it, in your own words, and when you would use it.',
        'Do not invent cards, plays or numbers that are not in the record.',
      ],
      data: { game_id: d.game || null, decision: d.n ?? null },
    }, state: {} };
  },
});

// The postgame at the Magic table (Magic Steve, 2026-12-12). The game runner starts it in the game's own
// session; it is never picked from the cockpit. The other speaker is the Table: XMage's record, not a person.
registerActivity({
  id: 'magic_match', label: 'Magic match', version: 1, hidden: true,
  start: ({ payload }) => {
    const game = payload?.game || {};
    const outcome = game.winner === 'steve' ? 'Steve won' : game.winner === 'opponent' ? 'Steve lost' : 'the winner is unknown';
    return { context: {
      summary: `Magic match: ${game.deck || 'Steve\'s deck'} vs ${game.opponent_deck || 'the opponent'} (${game.mode || 'planning'}) — ${outcome.toLowerCase()}`,
      objective: 'Look back on the game of Magic: The Gathering you just played against a computer opponent, and say how it went for you.',
      rules: [
        'The other speaker is the Table: the game engine’s record of what happened and what you were asked. It is not a person.',
        'The one exception: a message that begins "Brad (your coach, during the game):" is what Brad said to you while you played, and the message after it is your answer to him. Keep what Brad taught you apart from what you found out yourself.',
        'Your earlier messages in this conversation are the reasons you gave at the table, numbered to match the Table’s list of what you were asked.',
        'Stick to what the record shows. Do not invent cards, plays or numbers. If a reason you gave does not match what you actually did, say so.',
        'Your memories are your own past games and thoughts about them. Bring one up when this game agrees with it or shows it wrong.',
      ],
      data: { game_id: game.id || null, winner: game.winner || null, deck: game.deck || null, opponent_deck: game.opponent_deck || null },
    }, state: {} };
  },
});
