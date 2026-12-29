const zones = ['battlefield', 'hand', 'graveyard', 'exile', 'command_zone'];

/** The bridge already projects a seat. Keep other seats' private fields out of the record. */
export function seatBoard(players) {
  return players.map(player => {
    if (player.is_you === true) return structuredClone(player);
    const { name, life, hand_size, library_size, battlefield, graveyard, exile, command_zone,
      commanders, commander_tax, commander_damage_received, commander_damage_from, mana_pool, counters, is_active } = player;
    return structuredClone({ name, life, hand_size, library_size, battlefield, graveyard, exile, command_zone,
      commanders, commander_tax, commander_damage_received, commander_damage_from, mana_pool, counters, is_active });
  });
}

const visibleCards = board => new Map(board.flatMap(player => zones.flatMap(zone =>
  (Array.isArray(player[zone]) ? player[zone] : []).filter(card => card?.id)
    .map(card => [card.id, { seat: player.name, zone, name: card.name, tapped: card.tapped, power: card.power,
      toughness: card.toughness, base_power: card.base_power, base_toughness: card.base_toughness,
      card_types: card.card_types, attachments: card.attachments, attached_to: card.attached_to, attached_to_id: card.attached_to_id,
      counters: card.counters, rules: card.rules }]))));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createSituation(commit) {
  let current = null;
  const revisions = [];
  const applySnapshot = (snapshot) => {
    if (!snapshot?.available || !Array.isArray(snapshot.players) || !Number.isSafeInteger(snapshot.game_seq) ||
        !Number.isSafeInteger(snapshot.snapshot_id) ||
        (current?.snapshot_id === snapshot.snapshot_id && current.game_seq === snapshot.game_seq) ||
        (current && snapshot.game_seq < current.game_seq)) return current;
    const board = seatBoard(snapshot.players);
    if (board.filter(player => player.is_you === true).length !== 1) return current;
    const before = current;
    const previousCards = visibleCards(before?.board ?? []);
    const cards = visibleCards(board);
    const changedCards = [...new Set([...previousCards.keys(), ...cards.keys()])]
      .filter(id => !same(previousCards.get(id), cards.get(id)));
    const ownSeat = board.find(player => player.is_you === true).name;
    const leftBattlefield = changedCards.filter(id =>
      previousCards.get(id)?.seat === ownSeat && previousCards.get(id)?.zone === 'battlefield' &&
      (cards.get(id)?.seat !== ownSeat || cards.get(id)?.zone !== 'battlefield'));
    const revision = revisions.length + 1;
    const stack = structuredClone(snapshot.stack ?? []);
    const combat = structuredClone(snapshot.combat ?? []);
    const events = Array.isArray(snapshot.events) ? structuredClone(snapshot.events) : null;
    const changedFacts = before ? [
      ...(!same(before.board.map(seat => [seat.name, seat.life]), board.map(seat => [seat.name, seat.life])) ? ['life'] : []),
      ...(!same(before.stack, stack) ? ['stack'] : []),
      ...(!same(before.combat, combat) ? ['combat'] : []),
    ] : [];
    const causality = events
      ? (events.length ? `xmage_events:${events.map(e => e.type).filter(Boolean).join(',')}` : 'xmage_transition')
      : 'unknown';
    const next = {
      revision, observation: `O${revision}`, source: events ? 'xmage_transition' : 'xmage_snapshot', causality,
      previous_snapshot_id: before?.snapshot_id ?? null, snapshot_id: snapshot.snapshot_id, game_seq: snapshot.game_seq,
      // A gap: the bridge's buffer overflowed, or the board moved on and no transition covered the way there.
      gap: Boolean(snapshot.__truncated || snapshot.__uncovered),
      turn: snapshot.turn, phase: snapshot.phase, step: snapshot.step, board,
      active_player: snapshot.active_player, priority_player: snapshot.priority_player,
      stack, stack_observed: Array.isArray(snapshot.stack), combat, ...(events ? { events } : {}), changed_facts: changedFacts,
      changed_cards: changedCards, left_battlefield: leftBattlefield,
    };
    commit(next);
    revisions.push({ observation: next.observation, changed_cards: next.changed_cards,
      changed_facts: next.changed_facts, planning: next.planning });
    current = next;
    return current;
  };
  return {
    get current() { return current; },
    // XMage's snapshot_id is a content hash (BridgeCursorState.java), not a counter: it can't order anything. game_seq
    // orders states. Until 2026-12-15 the live board was taken only when its id was larger than the last one, so once a
    // large hash landed the board froze until a larger one came by (game 2026-12-15_22-00-15: turns 2 and 3 lost).
    observe(snapshot) {
      const before = current;
      const truncated = Boolean(snapshot?.transitions_truncated);
      const steps = (Array.isArray(snapshot?.transitions) ? snapshot.transitions : [])
        .filter(tr => Number.isSafeInteger(tr?.game_seq) && (!before || tr.game_seq >= before.game_seq))
        .sort((a, b) => a.game_seq - b.game_seq);
      for (const transition of steps) {
        applySnapshot(truncated && current === before ? { ...transition, __truncated: true } : transition);
      }
      // The ordered buffer covers its own entries. Check for an uncovered jump after the last accepted one.
      const uncovered = current && snapshot?.game_seq > current.game_seq + 1;
      return applySnapshot(uncovered || (truncated && current === before)
        ? { ...snapshot, __uncovered: uncovered, __truncated: truncated && current === before }
        : snapshot);
    },
    freshness(from, { premises = [], serves } = {}) {
      if (!from || !current) return { status: 'unknown', observations: [] };
      const after = revisions.slice(from.revision);
      const related = after.filter(item => [...item.changed_cards, ...item.changed_facts].some(id => premises.includes(id)) ||
        item.planning?.some(change => change.id === serves));
      return {
        status: related.length ? 'stale' : after.length ? 'unknown' : 'fresh',
        observations: (related.length ? related : after).map(item => item.observation),
      };
    },
  };
}

/** One read at a time, shared by the periodic sampler and decision boundaries. */
export function observeWhilePlaying(read, situation, { interval = 250, onError = () => {} } = {}) {
  let inFlight;
  let stopped = false;
  const refresh = () => {
    if (stopped) return null;
    inFlight ??= Promise.resolve().then(() => read(situation.current?.snapshot_id)).then(snapshot => {
      if (!stopped) return situation.observe(snapshot);
    }).catch(onError).finally(() => { inFlight = null; });
    return inFlight;
  };
  const timer = setInterval(refresh, interval);
  timer.unref?.();
  return { refresh, stop() { stopped = true; clearInterval(timer); } };
}
