/**
 * What an MCP seat may reach, spelled out. mcp-seat.mjs has no other way into the game.
 *
 * The seat code asks for the same addresses the command line does. Only the ones here are answered, and the chair always
 * comes from the key, never from what the app sent.
 */
const closed = () => { throw new Error('That isn’t something a seat can do.'); };

/** A chair at a shared table. Not the operator's key, which sees every hand, and not a person's own chair. */
export function tableDoor(tables) {
  return {
    seatOf: key => tables.agentSeat(key),
    async call(key, seat, path, body) {
      if (tables.agentSeat(key) !== seat) closed();
      if (path === '/api/table/state' && body === undefined) { tables.sit(key); return tables.view(key); }
      if (path === '/api/table/memory') return tables.memory(key, { remember: body?.remember });
      if (path !== '/api/table/act') return closed();
      const { id, reply, content, concede, flag, say, intent, heard, beef, deal } = body ?? {};
      return tables.act(key, { id, reply, content, concede, flag, say, intent, heard, beef, deal });
    },
  };
}

/** The game a match is on, or one it has played. A key must not open a later game that isn't part of its match. */
const ours = (runs, game) => { const { match } = runs.matchView(); return Boolean(game && match && (match.current === game.id || match.games.some(g => g.id === game.id))); };

/** A chair in a duel or a match: 'steve' answers through the reasoning, 'guest' plays directly. */
export function duelDoor({ across, runs }) {
  return {
    seatOf: key => runs.seatOf(key),
    async call(key, seat, path, body) {
      if (runs.seatOf(key) !== seat) closed();
      switch (path) {
        case `/api/play/memory?seat=${seat}`: return runs.memory({ seat });
        case '/api/play/checkin': return runs.checkIn({ heard: body.heard, ready: body.ready, talk: body.talk, seat });
        case '/api/play/say': return runs.say({ text: body.text, intent: body.intent, seat });
        case '/api/play/memory': return runs.memory({ remember: body?.remember ?? null, seat });
        case '/api/play/note': return runs.note({ text: body.text, seat });
        default:
      }
      if (seat === 'steve') {
        if (path !== '/api/play/brain') return closed();
        const his = across.brain(), mine = ours(runs, his.game);
        if (body === undefined) return { ...(mine ? his : { game: null, ask: null }), ...runs.matchView() };
        return mine ? across.think(body.id, body.content) : closed();
      }
      const play = across.snapshot(), mine = ours(runs, play.game);
      if (path === '/api/play/state' && body === undefined) return { play: { ...(mine ? play : { game: null, seat: null }), ...runs.matchView() } };
      if (!mine) return closed();
      if (path === '/api/play/act') return across.act(body.id, body.reply);
      if (path === '/api/play/concede') return across.concede();
      return closed();
    },
  };
}
