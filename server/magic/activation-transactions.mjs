const ability = '{1}{G}: Return target basic land card from your graveyard to your hand.';
const yours = p => p.board?.find(seat => seat.is_you);
const byId = (cards, id) => cards?.some(card => card.id === id);
const picked = (p, key) => p.choices?.find(c => c.id === key || String(c.index) === String(key));
const isTarget = p => p.action_type === 'GAME_TARGET' && /^Select a basic land card\.?$/iu.test(p.message ?? '');
const matches = (p, tx) => Array.isArray(p.stack) ? p.stack.filter(item => item.owner === tx.owner && item.ability_text === ability &&
  (!item.source_id || item.source_id === tx.source) && item.targets?.some(card => card.id === tx.target)) : [];
const newer = (p, seq) => Number.isSafeInteger(p.game_seq) && p.game_seq > seq;
const live = tx => !tx.closed;
const turn = p => Number(/^T(\d+)\b/u.exec(p.context ?? '')?.[1]) || null;
function sourceFor(p, choice) {
  if (choice?.action !== 'activate' || choice.playable_abilities?.length !== 1 ||
    typeof choice.playable_abilities[0] !== 'string' ||
    !ability.startsWith(choice.playable_abilities[0].replace(/\.{3}$/u, ''))) return null;
  return yours(p)?.battlefield?.find(card => card.id === choice.id && card.name === 'Groundskeeper' && card.rules?.includes(ability));
}

export function activationDependencies(p, move, reply, sequence, ledger) {
  if (!isTarget(p)) return [];
  const target = picked(p, move.args.choice);
  if (!target?.id) return [];
  const step = sequence?.steps[sequence.cursor];
  const dependencies = step?.until === 'in_hand' && step.card === target.id ?
    [{ type: 'sequence', id: sequence.startedAt, checkpoint: sequence.cursor }] : [];
  const refs = Array.isArray(reply?.transaction_for) ? reply.transaction_for.slice(0, 4) : [];
  for (const entry of ledger?.entries ?? []) {
    if (entry.status === 'active' && refs.includes(entry.id) &&
      ['task', 'plan', 'objective', 'policy'].includes(entry.type)) {
      dependencies.push({ type: entry.type, id: entry.id, version: entry.versions.at(-1)?.v });
    }
  }
  return dependencies;
}

export function activationRegression(receipt, sequence, ledger) {
  if (!receipt.closed || !['CONTRADICTED', 'UNKNOWN', 'EXPIRED'].includes(receipt.status)) return null;
  const dependencies = receipt.dependencies.filter(ref => ref.type === 'sequence'
    ? sequence?.startedAt === ref.id && sequence.cursor === ref.checkpoint
    : ledger?.entries?.some(entry => entry.id === ref.id && entry.status === 'active' && entry.versions.at(-1)?.v === ref.version));
  if (!dependencies.length) return null;
  return { ...receipt, dependencies,
    remaining_sequence: dependencies.some(ref => ref.type === 'sequence') ? sequence.steps.slice(sequence.cursor) : [] };
}

// One journal per seat and game. The bridge exposes a stable card ID across the two zones.
export function createActivationTransactions() {
  let proposal = null;
  let receipts = [];
  let latest = -1;
  const transactions = [];
  const duplicates = new Set();
  const targetWindows = new Map();

  function onStack(p, tx) {
    const items = matches(p, tx);
    return items?.some(item => item.source_id === tx.source) || items?.length === 1 &&
      transactions.filter(other => live(other) && other.target === tx.target && other.owner === tx.owner).length === 1;
  }

  function guard(p, move, decision) {
    if (move.verb !== 'mtg_choose') return null;
    const choice = picked(p, move.args.choice);
    let pending;
    if (proposal && isTarget(p) && newer(p, proposal.seq)) {
      pending = transactions.find(tx => live(tx) && tx.source === proposal.source && tx.target === choice?.id && onStack(p, tx));
    } else if (p.action_type === 'GAME_SELECT' && sourceFor(p, choice)) {
      const window = targetWindows.get(choice.id);
      const grave = yours(p)?.graveyard;
      if (!window || !grave?.length || !grave.every(card => window.grave.has(card.id))) return null;
      const targets = grave.filter(card => window.targets.has(card.id));
      const already = transactions.filter(tx => live(tx) && tx.source === choice.id && onStack(p, tx));
      if (targets.length && targets.every(card => already.some(tx => tx.target === card.id))) pending = already[0];
    }
    if (!pending) return null;
    const reason = `Groundskeeper already has an activation pending for ${pending.target_name} (${pending.target}). ` +
      (isTarget(p) ? 'Choose another target or cancel this activation.' : 'Pass or take another action.');
    const key = `${p.game_seq}:${pending.id}`;
    if (!duplicates.has(key)) {
      duplicates.add(key);
      receipts.push({ ...pending, event: 'duplicate_held', decision, game_seq: p.game_seq, reason });
    }
    return reason;
  }

  function accepted(p, move, execution, decision, dependencies = []) {
    const response = execution.fetched;
    if (execution.decision !== 'ACCEPT' || !response || response.success === false || response.error ||
      /^(?:cancelled|bridge_intervened)/u.test(response.action_taken ?? '') || !Number.isSafeInteger(p.game_seq)) return;
    const choice = picked(p, move.args.choice);
    const you = yours(p);
    if (p.action_type === 'GAME_SELECT') {
      const source = sourceFor(p, choice);
      if (!source || proposal?.seq === p.game_seq) return;
      proposal = { id: `groundskeeper-${p.game_seq}`, source: source.id, owner: you.name, seq: p.game_seq,
        decision, receipt: execution.receipt?.id ?? null };
      receipts.push({ id: proposal.id, event: 'activation_accepted', status: 'PENDING', decision, game_seq: p.game_seq,
        source: source.id, ability, activation_decision: decision, activation_receipt: proposal.receipt });
      return;
    }
    if (!proposal || !isTarget(p) || !newer(p, proposal.seq) || !choice?.id ||
      !byId(you?.graveyard, choice.id) || !p.stack?.some(item =>
        item.owner === proposal.owner && item.ability_text === ability && !item.targets?.length)) return;
    const id = proposal.id;
    if (transactions.some(tx => tx.id === id)) return;
    if (you.graveyard.every(card => card.id) && p.choices?.every(card => card.id)) {
      targetWindows.set(proposal.source, { grave: new Set(you.graveyard.map(card => card.id)),
        targets: new Set(p.choices.map(card => card.id)) });
    }
    const tx = { id, intent: `Return ${choice.name} to hand`, source: proposal.source,
      ability, target: choice.id, target_name: choice.name, expected: { zone: 'hand', card: choice.id },
      resources: { mana_cost: '{1}{G}', payment: 'unverified' }, remaining_operations: [],
      dependencies: structuredClone(dependencies), owner: proposal.owner, status: 'PENDING',
      activation_receipt: proposal.receipt, activation_decision: proposal.decision,
      target_receipt: execution.receipt?.id ?? null, target_decision: decision, submitted_seq: p.game_seq, turn: turn(p) };
    transactions.push(tx);
    receipts.push({ ...tx, event: 'target_accepted', decision, game_seq: p.game_seq });
    proposal = null;
  }

  function reconcile(p, decision, { terminal = false } = {}) {
    if (!terminal && (!Number.isSafeInteger(p.game_seq) || p.game_seq < latest)) return [];
    if (Number.isSafeInteger(p.game_seq)) latest = Math.max(latest, p.game_seq);
    const priority = p.action_type === 'GAME_SELECT';
    if (terminal || (priority && proposal && newer(p, proposal.seq))) proposal = null;
    // Until payment/target selection is over, a stack entry can still be a preview.
    if (!priority && !terminal) return [];
    const you = yours(p);
    const transitions = [];
    for (const tx of transactions.filter(live)) {
      const fresh = newer(p, tx.submitted_seq);
      if (!terminal && !fresh) continue;
      const possible = matches(p, tx);
      const waiting = onStack(p, tx);
      const complete = fresh && Array.isArray(you?.hand) && Array.isArray(you?.graveyard) && Array.isArray(p.stack) &&
        (!possible?.length || waiting);
      if (!terminal && !complete && tx.verified_seq === p.game_seq) continue;
      if (complete) tx.verified_seq = p.game_seq;
      if (waiting && complete) tx.resources = { ...tx.resources, payment: 'activation_on_stack' };
      const actual = ['hand', 'graveyard'].find(zone => byId(you?.[zone], tx.target)) ??
        ['exile', 'battlefield', 'command_zone'].find(zone => p.board?.some(seat => byId(seat[zone], tx.target))) ?? null;
      let status;
      let reason;
      let closed = false;
      if (complete && !waiting && actual === 'hand') {
        status = 'SATISFIED'; reason = 'XMage shows the exact card in hand.'; closed = true;
      } else if (fresh && actual && !['hand', 'graveyard'].includes(actual)) {
        status = 'CONTRADICTED'; reason = `XMage shows the target in ${actual}.`; closed = true;
      } else if (terminal) {
        status = 'EXPIRED'; reason = 'The game ended before the consequence was observed.'; closed = true;
      } else if (complete && !waiting) {
        status = 'UNKNOWN'; reason = 'The activation is absent from the stack and the expected zone change is unverified.'; closed = true;
      } else if (!waiting && tx.turn != null && turn(p) > tx.turn) {
        status = 'EXPIRED'; reason = 'The turn ended without evidence of the expected zone change.'; closed = true;
      } else if (!complete) {
        status = 'UNKNOWN'; reason = 'The required stack or zone observation is missing.';
      } else if (waiting) {
        status = 'PENDING'; reason = 'XMage shows the targeted activation on the stack.';
      }
      if (!status || (tx.status === status && tx.closed === closed && tx.reason === reason)) continue;
      Object.assign(tx, { status, closed, reason });
      const receipt = { ...tx, event: 'consequence', decision, game_seq: p.game_seq ?? null,
        actual: { zone: actual, observation: p.observation ?? null,
          matching_stack_item: Array.isArray(p.stack) && (!possible?.length || waiting) ? Boolean(waiting) : null } };
      receipts.push(receipt);
      transitions.push(receipt);
    }
    return transitions;
  }

  return {
    guard, accepted, reconcile,
    awaiting: () => transactions.some(live),
    isTargeting: p => Boolean(proposal && isTarget(p) && newer(p, proposal.seq)),
    guidance(p) {
      const pending = transactions.filter(tx => live(tx) && onStack(p, tx));
      return pending.length ? pending.map(tx => `Groundskeeper (${tx.source}) is already returning ${tx.target_name} (${tx.target}). Its activation is on the stack. You may respond or choose a different target.`).join('\n') : '';
    },
    takeReceipts() { const result = receipts; receipts = []; return result; },
  };
}
