export const TABLE_CHANNEL = 'magic-steve-table';

export function boardReplayRef(game, n) {
  if (!/^[0-9_-]+_[a-z]+$/u.test(String(game)) || !Number.isSafeInteger(n) || n < 1) return null;
  return { game, n };
}

export function tableReplayHref(game, n) {
  return '/controls?' + new URLSearchParams({ view: 'table', table: 'game', replay: game + ':' + n });
}

export function readBoardReplay(search) {
  const [game, n, extra] = new URLSearchParams(search).get('replay')?.split(':') ?? [];
  return extra === undefined && /^[1-9][0-9]*$/u.test(n ?? '') ? boardReplayRef(game, Number(n)) : null;
}

export function plannerBoardPacket(game, frame) {
  if (!boardReplayRef(game, frame?.n) || !Array.isArray(frame.before?.board)) return null;
  const { n, before, context, message, table } = frame;
  return { game, frame: { n, before, context, message, table } };
}

export function findOpenGameTable(channel, request, timeout = 200) {
  return new Promise(resolve => {
    let latest = null;
    const offer = ({ data }) => {
      if (data?.type !== 'planner-board-offer' || data.request !== request || typeof data.target !== 'string' ||
          !Number.isFinite(data.focusedAt)) return;
      if (!latest || data.focusedAt > latest.focusedAt) latest = data;
    };
    channel.addEventListener('message', offer);
    channel.postMessage({ type: 'planner-board-find', request });
    setTimeout(() => {
      channel.removeEventListener('message', offer);
      resolve(latest?.target ?? null);
    }, timeout);
  });
}
