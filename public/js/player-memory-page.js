/** The Memory page's players (2026-12-31, Brad: "select the agent, it loads their database"). Steve's own memory is the last chip. */
import { PLAYERS } from './table-plan.js';
import { memoriesHtml, memoryAction } from './player-memory-view.js';

const STEVE = 'steve-helper';
const call = async (url, body) => { const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}), data = await res.json(); if (!data.ok) throw new Error(data.error || 'The server did not answer.'); return data; };
/** The faces and colors the Table's setup gave them. */
const looks = () => { try { return { ...PLAYERS, ...JSON.parse(localStorage.getItem('magic-table-players') || '{}') }; } catch { return PLAYERS; } };

export function createPlayerMemory({ chips, panel, onPick, api = call } = {}) {
  if (!chips || !panel) return null;
  let players = [], who = null, shown = false, steve = false, asked = 0;
  const say = text => { const p = document.createElement('p'); p.className = 'subtext'; p.textContent = text; panel.replaceChildren(p); };

  function draw() {
    const face = looks(), all = [...players.map(p => ({ id: p.id, name: p.name, face: face[p.id]?.face ?? '🙂', c: face[p.id]?.c, note: `${p.memories}` })), { id: STEVE, name: 'Steve', face: '🐱', c: '#ff8fcf', note: 'app helper' }];
    chips.replaceChildren(...all.map(p => {
      const on = p.id === STEVE ? steve : !steve && p.id === who, chip = document.createElement('button'), i = document.createElement('i'), small = document.createElement('small');
      chip.type = 'button'; chip.className = `who-chip${on ? ' active' : ''}`; chip.setAttribute('aria-pressed', String(on));
      if (p.c) chip.style.setProperty('--c', p.c);
      i.textContent = p.face; i.setAttribute('aria-hidden', 'true'); small.textContent = p.note;
      chip.append(i, p.name, small);
      chip.addEventListener('click', () => { if (p.id !== STEVE) who = p.id; onPick(p.id === STEVE); void read(); });
      return chip;
    }));
  }
  async function read() {
    const mine = ++asked;
    if (!shown || steve) return;
    if (!who) return say('Nobody remembers anything yet. After a game with other players, each one keeps a few things.');
    try {
      const { player } = await api(`/api/players/${encodeURIComponent(who)}`);
      if (mine === asked) panel.innerHTML = memoriesHtml(player, players.find(p => p.id === who)?.name ?? player.name);
    } catch (e) { if (mine === asked) say(e.message); }
  }
  async function load() {
    try { players = (await api('/api/players')).players; } catch (e) { say(e.message); }
    if (!players.some(p => p.id === who)) who = players[0]?.id ?? null;
    draw(); await read();
  }
  panel.addEventListener('click', async e => {
    const button = e.target.closest('button');
    if (!button) return;
    try { if (await memoryAction(button.dataset, { id: who, name: players.find(p => p.id === who)?.name, api }) != null) await load(); } catch (error) { say(error.message); }
  });
  return { setVisible(on, atSteve) { const fresh = on && !shown; shown = on; steve = atSteve; chips.hidden = !on; panel.hidden = !on || steve; if (fresh) void load(); else if (on) draw(); } };
}
