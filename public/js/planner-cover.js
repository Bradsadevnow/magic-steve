/**
 * Covers Steve's hand in the planner while Brad is the one playing him (2026-12-24, play.html). His plan and reasons
 * name cards he's holding, so every name in his hand is covered wherever it appears, until "Show me everything".
 * In any other game this does nothing. The planner itself is untouched: only text on screen changes.
 */
const COVER = '🂠 hidden card';
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Matches the hand's names, longest first, plus the short form before a comma ("Doran" for "Doran, the Siege Tower"). */
export function handPattern(names) {
  const all = [...new Set(names.flatMap(n => [n, n.split(',')[0], ...n.split(' // ')]).map(n => n.trim()).filter(n => n.length > 2))].sort((a, b) => b.length - a.length);
  return all.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${all.map(escape).join('|')})(?:e?s)?(?![\\p{L}\\p{N}])`, 'giu') : null;
}
export const cover = (text, pattern) => (pattern ? String(text).replace(pattern, COVER) : text);

if (typeof document !== 'undefined') {
  const root = document.getElementById('planner-app');
  const bar = document.createElement('button');
  bar.type = 'button';
  bar.className = 'btn sm glitter-btn';
  bar.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:90;box-shadow:0 6px 22px #000a';
  bar.hidden = true;
  // The Coach box lists his open choices, and Brad doesn't coach the one he's playing against.
  const style = document.createElement('style');
  style.textContent = 'body.hand-covered #pp-coach-panel, body.hand-covered #pp-coach-pill { display: none !important; }';
  document.body.append(style, bar);
  let playing = false, shown = false, names = [], asked = 0;
  const said = new Map();   // node -> what it really says, and what it was changed to

  const watcher = new MutationObserver(() => { if (playing && !shown) void refresh(); });
  const watch = () => watcher.observe(root, { childList: true, subtree: true, characterData: true });
  const put = (node, get, set, pattern) => {
    const had = said.get(node), now = get(), real = had && had.now === now ? had.real : now, next = pattern ? cover(real, pattern) : real;
    if (next !== now) set(next);
    if (next !== real) said.set(node, { real, now: next }); else said.delete(node);
  };
  function paint() {
    watcher.disconnect();
    const pattern = playing && !shown ? handPattern(names) : null;
    for (const node of said.keys()) if (!(node.ownerElement ?? node).isConnected) said.delete(node);
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) { const n = walk.currentNode; put(n, () => n.data, v => { n.data = v; }, pattern); }
    for (const el of root.querySelectorAll('[title], [aria-label]')) for (const a of ['title', 'aria-label']) { const attr = el.getAttributeNode(a); if (attr) put(attr, () => attr.value, v => { attr.value = v; }, pattern); }
    root.style.filter = '';
    document.body.classList.toggle('hand-covered', playing && !shown);
    bar.hidden = !playing;
    bar.textContent = shown ? '🙈 Cover his hand' : '👁 Show me everything';
    if (playing) watch();
  }
  /** Blurred until his current hand is known, so a card he just drew never shows for a moment. */
  async function refresh() {
    const mine = ++asked;
    if (playing && !shown) { root.style.filter = 'blur(9px)'; document.body.classList.add('hand-covered'); }
    try {
      const data = await (await fetch('/api/play/peek')).json();
      if (mine !== asked) return;
      if (data.ok) names = data.hand;
      else if (playing && !shown) throw new Error(data.error);
      paint();
    } catch { if (mine === asked) setTimeout(() => { if (mine === asked) void refresh(); }, 1000); }
  }
  function take(play) {
    const on = ['starting', 'running'].includes(play?.game?.status);
    if (on === playing && !on) return;
    if (on && !playing) shown = false;
    playing = on;
    if (on) void refresh(); else { asked++; paint(); }
  }
  bar.onclick = () => { shown = !shown; if (shown) { asked++; paint(); } else void refresh(); };
  const state = () => fetch('/api/play/state').then(r => r.json()).then(d => take(d.play)).catch(() => {});
  (function connect() {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws');
    ws.addEventListener('open', state);
    ws.addEventListener('message', event => { try { const packet = JSON.parse(event.data); if (packet.type === 'play_update') take(packet.play); } catch { /* the next one can still be read */ } });
    ws.addEventListener('close', () => setTimeout(connect, 2000));
  }());
}
