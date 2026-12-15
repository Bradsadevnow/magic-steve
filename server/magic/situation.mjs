const zones = ['battlefield', 'hand', 'graveyard', 'exile', 'command_zone'];

/** The bridge already projects a seat. Keep other seats' private fields out of the record. */
export function seatBoard(players) {
  return players.map(player => {
    if (player.is_you === true) return structuredClone(player);
    const { name, life, hand_size, library_size, battlefield, graveyard, exile, command_zone,
      commanders, commander_tax, mana_pool, is_active } = player;
    return structuredClone({ name, life, hand_size, library_size, battlefield, graveyard, exile, command_zone,
      commanders, commander_tax, mana_pool, is_active });
  });
}

const visibleCards = board => new Map(board.flatMap(player => zones.flatMap(zone =>
  (Array.isArray(player[zone]) ? player[zone] : []).filter(card => card?.id)
    .map(card => [card.id, { seat: player.name, zone, name: card.name, tapped: card.tapped, power: card.power,
      toughness: card.toughness, counters: card.counters, rules: card.rules }]))));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createSituation(commit) {
  let current = null;
  const revisions = [];
  return {
    get current() { return current; },
    observe(snapshot) {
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
      const changedFacts = before ? [
        ...(!same(before.board.map(seat => [seat.name, seat.life]), board.map(seat => [seat.name, seat.life])) ? ['life'] : []),
        ...(!same(before.stack, stack) ? ['stack'] : []),
        ...(!same(before.combat, combat) ? ['combat'] : []),
      ] : [];
      const next = {
        revision, observation: `O${revision}`, source: 'xmage_snapshot', causality: 'unknown',
        previous_snapshot_id: before?.snapshot_id ?? null, snapshot_id: snapshot.snapshot_id, game_seq: snapshot.game_seq,
        gap: Boolean(before && snapshot.game_seq > before.game_seq + 1),
        turn: snapshot.turn, phase: snapshot.phase, step: snapshot.step, board,
        active_player: snapshot.active_player, priority_player: snapshot.priority_player,
        stack, combat, changed_facts: changedFacts,
        changed_cards: changedCards, left_battlefield: leftBattlefield,
      };
      commit(next);
      revisions.push({ observation: next.observation, changed_cards: next.changed_cards,
        changed_facts: next.changed_facts, planning: next.planning });
      current = next;
      return current;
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
