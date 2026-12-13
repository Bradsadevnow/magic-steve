/**
 * The Warden boundary for Steve at the Magic table.
 *
 * Every game move, Steve's or the runtime's, is a nomination that passes the
 * gate (../tools/gate.mjs) before the bridge hears about it. There is no other
 * execution path: the loop never calls choose_action itself.
 *
 * Two principals act here, and receipts keep them apart:
 *   steve          Steve's own moves
 *   table_runtime  the loop stepping in after Steve fails twice (a fallback
 *                  pass, or a forced first-legal pick when passing isn't legal)
 *
 * Game verbs write no canonical state (writes: false). Like the web search
 * explorer in steve-boundary.mjs, an authorized move is FULFILLED after the
 * gate says yes: the coordinator hands its args to the bridge.
 *
 * Concede is declared but not permitted: Steve doesn't get to quit a game
 * unless Brad flips it on.
 */
import { Boundary, Gate } from '../tools/gate.mjs';
import { Coordinator } from '../tools/coordinator.mjs';

const ID = 'p[0-9]+';

export const TABLE_SPEC = {
  task: 'steve_magic_table',
  domain: 'Magic',
  description: 'Steve plays Magic: The Gathering against an XMage opponent through the mage-bench bridge.',
  state_scope: ['game/*'],
  groups: { table: {} },
  principals: {
    steve: { kind: 'agent', groups: ['table'], name: 'Steve', job: 'Plays Magic.', owner: 'brad' },
    table_runtime: { kind: 'agent', groups: ['table'], name: 'Table runtime', job: 'Keeps the game moving when Steve fails to answer.', owner: 'brad' },
    brad: { kind: 'human', groups: ['table'], name: 'Brad' },
  },
  policy: [
    { id: 'steve-plays', effect: 'allow', to: ['steve'], verbs: ['mtg_choose', 'mtg_pass', 'mtg_chat'] },
    { id: 'runtime-keeps-it-moving', effect: 'allow', to: ['table_runtime'], verbs: ['mtg_choose', 'mtg_pass'] },
    // Coaching: Brad can take over one of Steve's decisions. His moves are receipted under his own name.
    { id: 'brad-coaches', effect: 'allow', to: ['brad'], verbs: ['mtg_choose', 'mtg_pass'] },
  ],
  invariants: [],
  verbs: {
    mtg_choose: {
      label: 'Answer the pending decision (play a card, pick a target, attack, block...)', permitted: true, writes: false,
      what: 'game/table', args: {
        choice: { type: 'str', pattern: '[A-Za-z0-9_-]{1,24}', optional: true },
        attackers: { type: 'str', pattern: `all|${ID}(,${ID})*`, max_len: 200, optional: true },
        blockers: { type: 'str', pattern: `${ID}:${ID}(,${ID}:${ID})*`, max_len: 200, optional: true },
        amount: { type: 'int', min: 0, max: 1000, optional: true },
        amounts: { type: 'str', pattern: '[0-9]+(,[0-9]+)*', max_len: 100, optional: true },
        pile: { type: 'int', min: 1, max: 2, optional: true },
        text: { type: 'str', pattern: '[^;\\n]{1,80}', optional: true },
        mana_plan: { type: 'str', pattern: '[A-Za-z0-9:,]{1,120}', optional: true },
      },
    },
    mtg_pass: {
      label: 'Pass (decline to act at this decision)', permitted: true, writes: false,
      what: 'game/table', args: {},
    },
    mtg_chat: {
      label: 'Say something in the game chat', permitted: true, writes: false,
      what: 'game/table', args: { message: { type: 'str', pattern: '[^;\\n]{1,200}' } },
    },
    mtg_concede: {
      label: 'Concede the game', permitted: false, writes: false,
      what: 'game/table', args: {},
    },
  },
};

const INT_ARGS = new Set(['amount', 'pile']);
const LIST_INT_ARGS = new Set(['amounts']);

/** Turn the coordinator's string args back into what choose_action expects. */
export function bridgeArgs(args) {
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (INT_ARGS.has(k)) out[k] = parseInt(v, 10);
    else if (LIST_INT_ARGS.has(k)) out[k] = String(v).split(',').map((n) => parseInt(n, 10));
    else out[k] = v;
  }
  return out;
}

/** Format one nomination line plus its rationale, the grammar the gate reads. */
export function nomination(verb, args, rationale) {
  const argText = Object.entries(args || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}:${v}`).join(';');
  const why = String(rationale || '').replace(/\s+/g, ' ').trim() || '(no reason given)';
  return `${why}\nNOMINATE what=game/table verb=${verb} args=${argText}`;
}

/**
 * Build the table's Warden: one gate and coordinator per principal over the
 * same boundary, each fulfilling authorized moves through `bridge`.
 * act(principal, verb, args, rationale) -> { decision, stage, receipt, feedback, fetched }
 */
export function createTableWarden({ bridge, spec = TABLE_SPEC } = {}) {
  const boundary = new Boundary(spec);
  const meta = {
    mtg_choose: { kind: 'game', source: null, fulfill: (a) => bridge.call('choose_action', bridgeArgs(a)) },
    mtg_pass: { kind: 'game', source: null, fulfill: () => bridge.call('choose_action', { choice: 'no' }) },
    mtg_chat: { kind: 'game', source: null, fulfill: (a) => bridge.call('send_chat_message', { message: a.message }) },
    mtg_concede: { kind: 'game', source: null },
  };
  const noEffect = () => ({});
  const tools = Object.fromEntries(Object.keys(spec.verbs).map((v) => [v, noEffect]));
  const desks = {};
  for (const principal of ['steve', 'table_runtime', 'brad']) {
    const gate = new Gate(boundary, {}, tools, { principal });
    // A decision may take two of Steve's attempts plus one runtime step; a game runs to hundreds.
    desks[principal] = new Coordinator(gate, meta, { budgetPerTurn: 4, budgetPerDay: 100000 });
  }

  return {
    /** Call at the top of every decision. */
    startDecision() { for (const c of Object.values(desks)) c.startTurn(); },
    async act(principal, verb, args, rationale) {
      const desk = desks[principal];
      if (!desk) throw new Error(`no Warden desk for principal '${principal}'`);
      return desk.run(nomination(verb, args, rationale));
    },
  };
}
