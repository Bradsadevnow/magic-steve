/** Bug reports: what the games themselves say went wrong. Looking is free; "Fixed" is the only thing it saves. */
import { REPLAY_TAB, boardReplayRef, tableReplayHref } from './table-replay.js';

const KIND = { flag: ['🚩', 'Flagged'], refused: ['🚫', 'Refused'], broke: ['💥', 'Broke'] };
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
const button = (cls, text, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };
const when = at => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };

/** What the page opens on: a refused move he got past on the next try is noise next to something a player flagged. */
export const FILTERS = [
  ['look', 'Needs a look', r => !r.fixed && !(r.kind === 'refused' && r.recovered)],
  ['flag', '🚩 Flagged', r => !r.fixed && r.kind === 'flag'], ['refused', '🚫 Refused moves', r => !r.fixed && r.kind === 'refused'],
  ['broke', '💥 Broke', r => !r.fixed && r.kind === 'broke'], ['fixed', '✅ Fixed', r => r.fixed],
];

/** The report as words for whoever fixes it: Claude, Codex or a person. */
export const reportText = r => [`Bug report from Magic Steve (${KIND[r.kind]?.[1] ?? r.kind})`, `Game: ${r.game}${r.folder ? ` (${r.folder})` : ''}`, r.players?.length && `Players: ${r.players.join(', ')}`, r.env && `Environment: ${r.env}`,
  [r.who && `From: ${r.who}`, r.turn != null && `turn ${r.turn}`, r.n != null && `decision ${r.n}`].filter(Boolean).join(', '), `What happened: ${r.text}`, r.tried && `Tried: ${r.tried}`].filter(Boolean).join('\n');

export function createBugReportsPage({ host, onOpen = () => {}, api = async (url, body) => (await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json() } = {}) {
  if (!host) return null;
  let reports = [], filter = 'look', note = 'Reading the games…', all = false;
  const bar = el('div', 'bug-filters'), list = el('ol', 'bug-list'), status = el('p', 'subtext'), more = button('btn sm quiet', '', () => { all = true; draw(); });
  bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Show'); status.setAttribute('role', 'status');
  host.replaceChildren(bar, status, list, more);

  function row(r) {
    const li = el('li', `card bug bug--${r.kind}${r.fixed ? ' is-fixed' : ''}`), body = el('div', 'bug-body'), acts = el('div', 'bug-acts'), icon = el('span', 'bug-icon', KIND[r.kind]?.[0] ?? '•');
    icon.setAttribute('aria-hidden', 'true');
    body.append(el('p', 'bug-meta', [KIND[r.kind]?.[1], r.who, r.turn != null && `turn ${r.turn}`, r.title, r.recovered && 'got it right after', when(r.at)].filter(Boolean).join(' · ')), el('p', 'bug-text', r.text), el('p', 'bug-game', r.players?.join(' vs ') || r.game));
    if (r.link && r.n != null) acts.append(button('btn sm quiet', '✦ See the moment', () => onOpen(r)));
    if (r.link && boardReplayRef(r.link, r.n)) { const a = el('a', 'btn sm quiet', '🎴 Board'); a.href = tableReplayHref(r.link, r.n); a.target = REPLAY_TAB; acts.append(a); }
    const copy = button('btn sm quiet', '📋 Copy', async () => { try { await navigator.clipboard.writeText(reportText(r)); copy.textContent = 'Copied ✓'; } catch { copy.textContent = 'Couldn’t copy'; } setTimeout(() => { copy.textContent = '📋 Copy'; }, 1600); });
    copy.title = 'Copy it with its game folder, to paste to whoever fixes it';
    acts.append(copy, button('btn sm quiet', r.fixed ? '↺ Reopen' : '✅ Fixed', async () => { const res = await api('/api/magic/bugs', { key: r.key, fixed: !r.fixed }).catch(() => null); if (res?.ok) { r.fixed = !r.fixed; draw(); } else { note = res?.error || 'That didn’t save.'; draw(); } }));
    li.append(icon, body, acts);
    return li;
  }
  function draw() {
    bar.replaceChildren(...FILTERS.map(([id, label, test]) => { const b = button(`bug-filter${id === filter ? ' active' : ''}`, label, () => { filter = id; all = false; draw(); }); b.setAttribute('aria-pressed', String(id === filter)); b.append(el('span', 'cog-count', String(reports.filter(test).length))); return b; }));
    const shown = reports.filter(FILTERS.find(([id]) => id === filter)[2]);
    status.textContent = note; status.hidden = !note;
    list.replaceChildren(...(shown.length || note ? shown.slice(0, all ? undefined : 30).map(row) : [el('li', 'card bug-none', filter === 'fixed' ? 'Nothing marked fixed yet.' : '✨ Nothing here. The table is behaving.')]));
    more.hidden = all || shown.length <= 30; more.textContent = `Show all ${shown.length}`;
  }
  async function load() {
    try { const data = await api('/api/magic/bugs'); if (!data.ok) throw new Error(data.error); reports = data.reports; note = ''; } catch (e) { note = `Could not read the games: ${e.message}`; }
    draw();
  }
  draw();
  return { load };
}
