export function boardReplayRef(game, n) {
  if (!/^[0-9_-]+_[a-z]+$/u.test(String(game)) || !Number.isSafeInteger(n) || n < 1) return null;
  return { game, n };
}

/** A decision's board, on the stream board. The target is one named tab, so the next link moves that tab along. */
export const REPLAY_TAB = 'steve-replay';
export function tableReplayHref(game, n) { return '/stream.html?' + new URLSearchParams({ replay: game, decision: n }); }
