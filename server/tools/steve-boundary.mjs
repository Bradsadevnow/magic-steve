/**
 * Steve's instance of the Warden boundary (see gate.mjs).
 *
 * This declares what Steve the agent is allowed to be. The gate compiles SPEC
 * into machinery; the effect functions in VERBS are the only code that writes
 * Steve's canonical tool state, and only the gate calls them.
 *
 * Steve's memory and identity are out of scope here by construction, so no verb
 * can write them.
 */
import { findDecks, suggestMatch } from '../magic/deck-tools.mjs';
import { cardSearch, rulesLookup } from '../magic/card-tools.mjs';

export const SPEC = {
  task: 'steve_tools',
  domain: 'Steve',
  description: 'Steve can look through Brad\'s Magic decks, suggest a match for Brad to set up, search Magic cards, and look up Magic rules. He cannot touch his own mind, and he cannot spend or destroy anything.',

  state_scope: ['decks', 'table', 'cards', 'rules'],

  groups: { crew: {} },
  principals: {
    steve: { kind: 'agent', groups: ['crew'], name: 'Steve', job: 'Magic co-host.', owner: 'brad' },
    brad: { kind: 'human', groups: ['crew'], name: 'Brad', login: 'bradleybates1@gmail.com' },
  },

  policy: [
    {
      id: 'steve-day-to-day', effect: 'allow', to: ['group:crew'],
      verbs: ['find_decks', 'suggest_match', 'search_cards', 'rules_lookup'],
    },
  ],

  invariants: [],

  verbs: {
    clock: {
      label: 'Check the time', permitted: false, writes: false,
      what: 'decks', args: {},
    },
    find_decks: {
      label: 'Look through Brad\'s Magic decks', permitted: true, writes: false,
      what: 'decks', args: {
        query: { type: 'str', pattern: '.*\\S.*', max_len: 60, optional: true },
        colors: { type: 'str', pattern: '[WUBRGCwubrgc]{1,5}', optional: true },
      },
    },
    suggest_match: {
      label: 'Suggest a match for Brad to set up at the Table', permitted: true, writes: false,
      what: 'table', args: {
        deck: { type: 'str', pattern: '.*\\S.*', max_len: 120 },
        opponent: { type: 'str', pattern: '.*\\S.*', max_len: 120, optional: true },
        run: { type: 'str', enum: ['coaching', 'autonomous', 'benchmark'], optional: true },
      },
    },
    search_cards: {
      label: 'Search every Magic card', permitted: true, writes: false,
      what: 'cards', args: {
        query: { type: 'str', pattern: '.*\\S.*', max_len: 80, optional: true },
        colors: { type: 'str', pattern: '[WUBRGCwubrgc]{1,5}', optional: true },
        type: { type: 'str', pattern: '.*\\S.*', max_len: 40, optional: true },
        format: { type: 'str', enum: ['standard', 'pioneer', 'modern', 'legacy', 'vintage', 'pauper', 'commander', 'brawl'], optional: true },
        mv: { type: 'str', pattern: '\\d{1,2}', optional: true },
        commander: { type: 'str', enum: ['yes', 'no'], optional: true },
      },
    },
    rules_lookup: {
      label: 'Look up the official Magic rules', permitted: true, writes: false,
      what: 'rules', args: {
        query: { type: 'str', pattern: '.*\\S.*', max_len: 60 },
      },
    },
  },
};

export const TOOLMETA = {
  clock: { kind: 'interior', source: null },
  find_decks: {
    kind: 'interior', source: null, fulfill: findDecks,
    example: 'NOMINATE what=decks verb=find_decks args=query:landfall;colors:G',
    hint: 'query: a few words from a deck\'s name, archetype or folder (e.g. query:landfall); colors: letters from WUBRG, C for colourless (e.g. colors:RW). Either or both; with neither you get a sample of the shelf.',
  },
  suggest_match: {
    kind: 'interior', source: null, fulfill: suggestMatch,
    example: 'NOMINATE what=table verb=suggest_match args=deck:boros-aggro;opponent:selesnya-landfall;run:coaching',
    hint: 'deck is yours, opponent is the Mage\'s; use exact names from find_decks. run is coaching (Brad at the table, the default), autonomous or benchmark. It only puts a card in the chat: Brad clicks it to set the Table up, then deals the game.',
  },
  search_cards: {
    kind: 'interior', source: null, fulfill: a => cardSearch(a),
    example: 'NOMINATE what=cards verb=search_cards args=query:equipment;colors:RW;type:creature',
    hint: 'query: words from what the card does, its name or its role (equipment, ramp, removal, draw, counterspell, tokens...); colors: the deck\'s colours (cards outside them are left out); type: creature, artifact, instant...; format: commander, modern...; mv: the most mana value; commander:yes for cards that can lead a Commander deck. Only cards XMage can play come back, most-played first.',
  },
  rules_lookup: {
    kind: 'interior', source: null, fulfill: a => rulesLookup(a),
    example: 'NOMINATE what=rules verb=rules_lookup args=query:ward',
    hint: 'query: a keyword (ward, equip, trample), a game term (any target, mana value) or a rule number (702.6). Quote the rules rather than guess.',
  },
};

/** Fresh canonical tool state. */
export function seed() {
  return {};
}

export const VERBS = {
  clock: () => ({ now: new Date().toISOString() }),
  find_decks: (state, what, a) => ({ source: 'decks', query: a.query ?? null, colors: a.colors ?? null }),
  suggest_match: (state, what, a) => ({ source: 'match', deck: a.deck, opponent: a.opponent ?? null, run: a.run ?? null }),
  search_cards: (state, what, a) => ({ source: 'cards', query: a.query ?? null }),
  rules_lookup: (state, what, a) => ({ source: 'rules', query: a.query }),
};
