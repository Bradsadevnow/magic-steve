/** What one player remembers, as a page. The Table's setup and the cockpit's Memory show the same one. */
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const and = names => names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const WHAT = { said: ['💬', 'Said out loud'], meant: ['🤫', 'What they were after'], happened: ['⚔️', 'What happened'], concluded: ['💭', 'Their guess'] };

/** `p` is what /api/players/<id> answers. Buttons carry data-revive and data-unlearn, for memoryAction. */
export function memoriesHtml(p, name = p.name) {
  const all = p.memories, resting = all.filter(m => m.retired), mine = all.filter(m => !m.retired), said = id => all.find(m => m.id === id)?.text, most = p.holds ?? 100;
  const row = m => `<li class="${esc(m.kind)}${m.kept?.length && !m.retired ? ' held' : ''}"><i aria-hidden="true">${WHAT[m.kind]?.[0] ?? '💭'}</i><div><small>${m.kept?.length && !m.retired ? '<em>💗 Holding on to it</em> ' : ''}${esc(WHAT[m.kind]?.[1] ?? m.kind)} · about ${esc(and(m.about.map(a => a.name)))} · ${esc(new Date(m.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))}, ${esc(m.game.label)}</small><b>${esc(m.text)}</b>
      ${m.links?.some(said) ? `<small>🧵 Goes with: ${esc(said(m.links.find(said)))}</small>` : ''}${m.from ? `<small>🪄 Made from ${m.from.length} older notes</small>` : ''}${m.retired?.into && said(m.retired.into) ? `<small>🪄 Now part of: ${esc(said(m.retired.into))}</small>` : m.retired?.full ? '<small>Rested because the diary was full</small>' : ''}
      <details><summary>What it rests on</summary>${m.evidence.map(e => `<q>${e.game || e.when ? `<small>${esc([e.game, e.when].filter(Boolean).join(', '))}</small> ` : ''}${e.who ? `${esc(e.who)}: ` : ''}${esc(e.text)}</q>`).join('')}${m.game.result ? `<small>${esc(m.game.result)}</small>` : ''}<small>From ${esc(m.game.id)}</small></details></div><span class="acts">${m.retired ? `<button class="pill" data-revive="${esc(m.id)}">Bring back</button>` : ''}<button class="pill" data-unlearn="${esc(m.id)}" aria-label="Delete this memory" title="Delete this memory">✕</button></span></li>`;
  return `<p>Only ${esc(name)} is told these, when they sit down with somebody they’re about or when something in the game brings one back. ${esc(name)} looks after them. Deleting one can’t be undone.</p>
      ${all.length ? `<div class="holds" role="img" aria-label="${mine.length} of ${most} notes"><span style="width:${Math.min(100, mine.length / most * 100)}%"></span><b>${mine.length} of ${most}</b></div>
        ${mine.length ? `<ul class="mems">${mine.map(row).join('')}</ul>` : ''}${resting.length ? `<details class="resting"><summary>🌙 Resting (${resting.length})</summary><p>${esc(name)} let these go. They don’t come to mind anymore.</p><ul class="mems">${resting.map(row).join('')}</ul></details>` : ''}<button class="pill danger" data-unlearn="all">Delete all ${all.length === 1 ? 'of it' : all.length}</button>`
        : `<div class="none big-none"><span aria-hidden="true">🫧</span><b>Nothing yet</b><small>After a game with other players, ${esc(name)} looks back and keeps a few things.</small></div>`}`;
}

/** Does what a memory's button says. Resolves to a line worth saying, '' for nothing, or null when it wasn't one of its buttons. */
export async function memoryAction({ revive, unlearn } = {}, { id, name, api, sure = text => confirm(text) }) {
  if (!revive && !unlearn) return null;
  if (unlearn === 'all' && !sure(`Delete everything ${name} remembers? This can’t be undone.`)) return null;
  await api(`/api/players/${encodeURIComponent(id)}`, revive ? { revive } : { forget: unlearn });
  return revive ? 'It comes to mind again.' : '';
}
