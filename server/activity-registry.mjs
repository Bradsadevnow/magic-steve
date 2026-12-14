import crypto from 'node:crypto';
import { getDefaultPremiseCards, getPremiseDeckConfig, premiseId } from './premise-deck.mjs';
import { starterDeck } from './starter-deck.mjs';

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
export function isStarterActivity(id) {
  return registry.get(id)?.starterOnly === true;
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

registerActivity({ ...starterDeck, starterOnly: true });

const positionDeck = {
  id: 'premise_deck', label: 'Defend a Position', version: 6, starterOnly: true,
  openingPrompt: (context) => context.data?.premise_id
    ? 'Open the conversation by defending the current premise all-out. Pitch it like a shameless, slightly greasy founder closing a deal on the best idea on earth—hype the upside, get petty about the details, and use casual spoken English with zero stiff nerd or corporate words.'
    : null,
  start: ({ payload }) => {
    const order = payload?.order === 'shuffle' ? 'shuffle' : 'test';
    const { revision, cards } = getPremiseDeckConfig();
    const deck = cards.filter(card => card.enabled).map(({ id, text }) => ({ id, text }));
    const deckSetup = {
      context: {
        summary: 'Ready for a premise.', objective: 'Sell whatever premise is drawn with total conviction.',
        rules: [],
        data: { draw_order: order, deck_revision: revision },
      },
      state: { order, revision, deck, remaining: [], cycle: 0 },
    };
    return payload?.draw === true ? positionDeck.actions.draw.apply(deckSetup) : deckSetup;
  },
  actions: {
    draw: { label: 'Draw premise', apply: ({ state }) => {
      // Older deck runs stored indices into the seed deck. Convert them once
      // without applying any edits saved for subsequent runs.
      const deck = state.deck || getDefaultPremiseCards();
      const order = state.order || 'shuffle';
      const revision = state.revision || 0;
      let remaining = state.remaining || [];
      if (!state.deck) {
        remaining = remaining.map(index => deck.findIndex(card => card.id === premiseId(index))).filter(index => index >= 0);
      }
      let cycle = state.cycle || 0;
      if (!remaining.length) {
        remaining = deck.map((_, index) => index);
        cycle++;
      }
      if (!remaining.length) throw new Error('The Premise Deck has no cards.');
      const pick = order === 'test' ? 0 : crypto.randomInt(remaining.length);
      const card = deck[remaining[pick]];
      return { context: {
        summary: card.text, objective: 'Sell this premise with total conviction. Make the other person feel crazy for doubting it.',
        rules: [
          'Commit 100% to your side like a shameless hype-man or greasy founder pitching a killer product. Never wink or treat it like a silly hypothetical.',
          'Take up to a full, punchy paragraph when making your pitch or firing back. Sell the vision hard with concrete, petty, everyday reasons why you are right—casual spoken English only, zero nerd jargon or stiff phrasing.',
          'Take what the other person just added as true in the scene, spin it into proof your idea is even better, and double down.',
          'This is a live bit—assigned positions and invented claims stay inside the scene and are not real personal beliefs or lasting facts.',
        ], data: { premise_id: card.id, premise: card.text, cycle, draw_order: order, deck_revision: revision },
      }, state: { order, revision, deck, remaining: remaining.filter((_, i) => i !== pick), cycle } };
    } },
    challenge: { label: 'Introduce challenge', input: 'Challenge', apply: ({ context, state, payload }) => {
      if (!context.data?.premise_id) throw new Error('Draw a premise before introducing a challenge.');
      const challenge = String(payload?.text || '').trim();
      if (!challenge || challenge.length > 2000) throw new Error('Enter a challenge of 1–2000 characters.');
      return { context: { ...context, data: { ...context.data, challenge } }, state };
    } },
  },
};
registerActivity(positionDeck);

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
