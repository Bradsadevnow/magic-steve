/**
 * Steve's instance of the Warden boundary (see gate.mjs).
 *
 * This declares what Steve the agent is allowed to be. The gate compiles SPEC
 * into machinery; nothing in gate.mjs knows what "music" is. The effect
 * functions in VERBS are the ONLY code that writes Steve's canonical tool state,
 * and only the gate calls them.
 *
 * The declaration is a plain object (not YAML) so there is no parser dependency
 * and no second trust problem in a config file — the module IS the source, and
 * the gate's compiler is the trust root that turns it into the gate.
 *
 * Steve's canonical tool state is small and entirely under data/ at runtime. It
 * is NOT his memory, dreams or identity: those are out of scope here by
 * construction, so no verb can write them. "Memories come only from chat" is
 * enforced by the boundary, not merely honoured.
 *
 * Wired to nothing yet: imported only by the coordinator and the tests.
 */

// YouTube video ids are 11 chars of [A-Za-z0-9_-].
const VIDEO_ID = '^[A-Za-z0-9_-]{11}$';

export const WHIMSY_GENRES = [
  'creature',
  'neo_soul',
  'silent_film_lydian',
  'bossa_nova_salon',
  'smoky_jazz',
  'victorian_tonnetz',
  'modal_drone',
  'gamelan_pelog',
  'vaudeville_waltz',
  'baroque_chorale',
  'renaissance_counterpoint',
  'doowop_ballad',
  'parlor_ragtime',
  'blues_twelve_bar',
  'swing_ballroom',
  'tango_habanera',
  'andalusian_flamenco',
  'klezmer_freygish',
  'sea_shanty',
  'sacred_harp',
  'gospel_shout',
  'gothic_horror',
  'raw_chaos',
];

// When Steve names the conversation, the bed picks a style from the group of the feeling he named it in.
// 'creature' (makes up its own rules) is left out on purpose.
export const WHIMSY_GENRES_BY_FEELING = Object.freeze({
  surging: ['bossa_nova_salon', 'swing_ballroom', 'parlor_ragtime', 'vaudeville_waltz'],
  pressing: ['gospel_shout', 'sea_shanty', 'klezmer_freygish', 'raw_chaos'],
  assured: ['gamelan_pelog', 'silent_film_lydian', 'victorian_tonnetz', 'renaissance_counterpoint'],
  doubting: ['tango_habanera', 'andalusian_flamenco', 'blues_twelve_bar'],
  bracing: ['gothic_horror', 'smoky_jazz', 'baroque_chorale'],
  slipping: ['modal_drone', 'sacred_harp', 'doowop_ballad', 'neo_soul'],
});

export const SPEC = {
  task: 'steve_tools',
  domain: 'Steve',
  description: 'Steve can look through Brad\'s Magic decks and suggest a match for Brad to set up with one click, look things up on the web (with a free Wikimedia picture when it helps) and, rarely, rickroll Brad. Music, Whimsy and YouTube verbs stay declared but are not his to use; Brad drives the Whimsy bed music himself. He cannot touch his own mind, and he cannot spend or destroy anything.',

  // Canonical state the gate may write, plus the read surfaces the edge verbs name.
  // `player` is Steve's own music deck. `whimsy` is his stage bed music engine.
  // `web` and `youtube` are read-only labels (edge explorers name them as `what`;
  // no verb writes them).
  state_scope: ['player/*', 'whimsy/*', 'web', 'youtube', 'prank', 'decks', 'table', 'cards', 'rules'],

  groups: { crew: {} },
  principals: {
    steve: { kind: 'agent', groups: ['crew'], name: 'Steve', job: 'Co-host. Looks things up and plays music.', owner: 'brad' },
    brad: { kind: 'human', groups: ['crew'], name: 'Brad', login: 'bradleybates1@gmail.com' },
  },

  // Deny beats everything; no allow is a deny. Brad's call (2026-12-07): Steve
  // only needs web search, plus the rickroll because it is funny. The other
  // verbs stay declared (permitted: false) so they can come back by flipping a
  // flag; Brad's own cockpit controls for Whimsy do not go through the gate.
  policy: [
    {
      id: 'steve-day-to-day', effect: 'allow', to: ['group:crew'],
      verbs: ['find_decks', 'suggest_match', 'search_cards', 'rules_lookup', 'web_search', 'rickroll'],
    },
  ],

  // Facts about resulting state, tested on a copy before commit. The arg bounds
  // already stop a bad `level` or a too-long value at the args stage; these are
  // the floor that stays true even if an effect function is buggy, and the
  // aggregate one (queue length) is a thing no per-action check can express.
  invariants: [
    { name: 'volume_floor', scope: 'player/*', field: 'volume', op: '>=', vs_value: 0 },
    { name: 'volume_ceiling', scope: 'player/*', field: 'volume', op: '<=', vs_value: 100 },
    { name: 'queue_capped', scope: 'player/*', field: 'queue_count', op: '<=', vs_value: 50 },
    { name: 'whimsy_volume_floor', scope: 'whimsy/*', field: 'volume', op: '>=', vs_value: 0 },
    { name: 'whimsy_volume_ceiling', scope: 'whimsy/*', field: 'volume', op: '<=', vs_value: 100 },
  ],

  verbs: {
    // Harmless end-to-end prove-out. Reads the clock, touches no state.
    clock: {
      label: 'Check the time', permitted: false, writes: false,
      what: 'player/deck', args: {},
    },

    // EDGE EXPLORERS (read the outside world). writes:false, so they change no
    // canonical state; their result is returned in the receipt as quoted data.
    // Real fetch logic lands in later steps; here the effect is a stub.
    // The Magic client (2026-12-13, D-021): Steve reads Brad's deck folders and suggests a match. A suggestion is
    // a card in the chat; nothing is set up until Brad clicks it, and nothing starts until he deals.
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
    // Cards and rules (2026-12-13, D-023): local files built from Scryfall and Wizards; read only.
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

    web_search: {
      label: 'Search the web', permitted: true, writes: false,
      what: 'web', args: {
        query: { type: 'str', pattern: '.*\\S.*', max_len: 200 },
        // Optional: a short subject to illustrate with a free Wikimedia Commons picture.
        image: { type: 'str', pattern: '.*\\S.*', max_len: 80, optional: true },
      },
    },

    // The one prank. No args, so it can only ever play the one song.
    rickroll: {
      label: 'Rickroll Brad (a rare prank; at most once an hour)', permitted: true, writes: false,
      what: 'prank', args: {},
    },

    youtube_lookup: {
      label: 'Read Brad\'s YouTube', permitted: false, writes: false,
      what: 'youtube', args: { kind: { type: 'str', enum: ['liked', 'playlists', 'subscriptions'] } },
    },

    // INTERIOR WRITES (Steve's own music deck). The only code touching player state.
    music_play: {
      label: 'Play a track', permitted: false, writes: true,
      what: 'player/deck', args: { video_id: { type: 'str', pattern: VIDEO_ID } },
    },
    music_pause: {
      label: 'Pause', permitted: false, writes: true,
      what: 'player/deck', args: {},
    },
    music_skip: {
      label: 'Skip to the next queued track', permitted: false, writes: true,
      what: 'player/deck', args: {},
    },
    music_queue: {
      label: 'Queue a track', permitted: false, writes: true,
      what: 'player/deck', args: { video_id: { type: 'str', pattern: VIDEO_ID } },
    },
    music_volume: {
      label: 'Set the volume', permitted: false, writes: true,
      what: 'player/deck', args: { level: { type: 'int', min: 0, max: 100 } },
    },

    // INTERIOR WRITES (The Whimsy Machine bed music on /stage).
    whimsy_play: {
      label: 'Compose and play stage bed music', permitted: false, writes: true,
      what: 'whimsy/bed', args: { phrase: { type: 'str', pattern: '.*\\S.*', max_len: 120 }, genre: { type: 'str', enum: WHIMSY_GENRES } },
    },
    whimsy_stop: {
      label: 'Stop the stage bed music', permitted: false, writes: true,
      what: 'whimsy/bed', args: {},
    },
    whimsy_volume: {
      label: 'Set stage bed music volume', permitted: false, writes: true,
      what: 'whimsy/bed', args: { level: { type: 'int', min: 0, max: 100 } },
    },
  },
};

/**
 * Per-verb metadata the GATE does not need but the COORDINATOR does: the risk
 * class and, for taint, whether a verb reads the public internet or Brad's
 * private data. `screen: true` marks a verb whose args carry a literal command
 * the destructive guard should read (none in this batch; it's the floor for
 * when MCP/edge command tools arrive).
 */
import { webSearch } from './web-search.mjs';
import { commonsImage } from './wikimedia.mjs';
import { findDecks, suggestMatch } from '../magic/deck-tools.mjs';
import { cardSearch, rulesLookup } from '../magic/card-tools.mjs';

export const RICKROLL = Object.freeze({ video_id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up' });

/** Search the web and, if Steve asked for one, find a picture in parallel. A
 * missing picture never fails the search. */
async function searchWithPicture(a) {
  const [found, image] = await Promise.all([
    webSearch(a.query),
    a.image ? commonsImage(a.image).catch(() => null) : Promise.resolve(null),
  ]);
  return { ...found, image: image || null, imageWanted: a.image || null };
}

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
  // `fulfill` runs AFTER the gate authorizes the read: the coordinator reaches
  // out and returns the data for the follow-up beat. Nothing here writes state.
  web_search: {
    kind: 'read_public', source: 'public', fulfill: searchWithPicture,
    hint: 'Add image:<subject> (a few words, e.g. image:capybara) when a picture would help; you will get to see it. Most searches need none.',
  },
  // cooldownSec is enforced by the coordinator, before the gate, like the budget.
  rickroll: {
    kind: 'interior', source: null, cooldownSec: 3600,
    hint: 'A rare prank: it plays Never Gonna Give You Up on Brad\'s screen. Save it for when the bit truly earns it.',
  },
  youtube_lookup: { kind: 'read_private', source: 'private' },
  music_play: { kind: 'act_reversible', source: null },
  music_pause: { kind: 'act_reversible', source: null },
  music_skip: { kind: 'act_reversible', source: null },
  music_queue: { kind: 'act_reversible', source: null },
  music_volume: { kind: 'act_reversible', source: null },
  whimsy_play: { kind: 'act_reversible', source: null },
  whimsy_stop: { kind: 'act_reversible', source: null },
  whimsy_volume: { kind: 'act_reversible', source: null },
};

/** Fresh canonical tool state. In-memory for now; persisted under data/ later. */
export function seed() {
  return {
    player: { deck: { playing: null, paused: false, queue: [], queue_count: 0, volume: 50 } },
    whimsy: { bed: { playing: true, phrase: 'velvet midnight rain', genre: 'neo_soul', volume: 35, tempo: null, dreamAutoScore: true, chatAutoScore: true, updatedAt: 0 } },
  };
}

const deck = (state) => state.player.deck;
const whimsy = (state) => state.whimsy.bed;

/** The verbs. Plain functions over canonical state; only the gate may call them.
 * None validates anything — the gate already did. Each reversible write returns
 * an `undo` the coordinator can store for an Undo button later. */
export const VERBS = {
  clock: () => ({ now: new Date().toISOString() }),

  // Stubs until steps 3 and 5 wire the real APIs. They return shaped, clearly
  // attributed data and touch no state.
  find_decks: (state, what, a) => ({ source: 'decks', query: a.query ?? null, colors: a.colors ?? null }),
  suggest_match: (state, what, a) => ({ source: 'match', deck: a.deck, opponent: a.opponent ?? null, run: a.run ?? null }),
  search_cards: (state, what, a) => ({ source: 'cards', query: a.query ?? null }),
  rules_lookup: (state, what, a) => ({ source: 'rules', query: a.query }),
  web_search: (state, what, a) => ({ source: 'web', query: a.query, image: a.image ?? null }),
  rickroll: () => ({ ...RICKROLL }),
  youtube_lookup: (state, what, a) => ({ source: 'youtube', kind: a.kind, note: 'youtube not connected yet', items: [] }),

  music_play: (state, what, a) => {
    const d = deck(state);
    const undo = { playing: d.playing, paused: d.paused };
    d.playing = a.video_id;
    d.paused = false;
    return { playing: d.playing, undo };
  },
  music_pause: (state) => {
    const d = deck(state);
    const undo = { paused: d.paused };
    d.paused = true;
    return { paused: true, undo };
  },
  music_skip: (state) => {
    const d = deck(state);
    const undo = { playing: d.playing, queue: [...d.queue], queue_count: d.queue_count };
    d.playing = d.queue.shift() ?? null;
    d.queue_count = d.queue.length;
    d.paused = false;
    return { playing: d.playing, undo };
  },
  music_queue: (state, what, a) => {
    const d = deck(state);
    const undo = { queue: [...d.queue], queue_count: d.queue_count };
    d.queue.push(a.video_id);
    d.queue_count = d.queue.length;
    return { queued: a.video_id, queue_count: d.queue_count, undo };
  },
  music_volume: (state, what, a) => {
    const d = deck(state);
    const undo = { volume: d.volume };
    d.volume = a.level;
    return { volume: d.volume, undo };
  },

  whimsy_play: (state, what, a) => {
    const w = whimsy(state);
    const undo = { target: 'whimsy', playing: w.playing, phrase: w.phrase, genre: w.genre, updatedAt: w.updatedAt };
    w.playing = true;
    w.phrase = a.phrase.trim();
    w.genre = a.genre;
    w.updatedAt = Date.now();
    return { playing: true, phrase: w.phrase, genre: w.genre, undo };
  },
  whimsy_stop: (state) => {
    const w = whimsy(state);
    const undo = { target: 'whimsy', playing: w.playing, updatedAt: w.updatedAt };
    w.playing = false;
    w.updatedAt = Date.now();
    return { playing: false, undo };
  },
  whimsy_volume: (state, what, a) => {
    const w = whimsy(state);
    const undo = { target: 'whimsy', volume: w.volume, updatedAt: w.updatedAt };
    w.volume = a.level;
    w.updatedAt = Date.now();
    return { volume: w.volume, undo };
  },
};
