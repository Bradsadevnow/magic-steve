// Table talk on the Play page (2026-12-29): what the two seats say to each other. The page only draws the match's ledger
// and sends Brad's own lines. It never speaks for an agent.
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const $ = s => document.querySelector(s);

/** Where each line sits: Steve on the left with his sticker, the other chair on the right, and a divider for each game. */
export function talkHtml(lines, fresh = 0) {
  let number = null;
  return (lines ?? []).map(l => {
    const cut = l.number !== number ? `<div class="gamecut"><span>Game ${esc(l.number)}</span></div>` : '';
    number = l.number;
    return `${cut}<div class="say ${l.seat === 'steve' ? 'steve' : 'guest'}${l.n > fresh ? ' new' : ''}">${l.seat === 'steve' ? '<img src="/assets/steve-sticker.png" alt="" />' : ''}<p><small>${esc(l.name)}${l.round ? ` · round ${esc(l.round)}` : ''}</small>${esc(l.text)}</p></div>`;
  }).join('');
}

/** `send(text)` resolves true once the server has the line. `sparkle(element)` is the page's own glitter. */
export function createTalk({ send, sparkle, onOpen = () => {} }) {
  let match = null, drawn = 0, read = 0, primed = false;
  const box = $('#talk'), list = $('#talklines'), input = $('#talkinput'), btn = $('#talkbtn');
  const open = () => !box.hidden;
  function badge(lines) {
    const n = lines.filter(l => l.n > read).length;
    btn.querySelector('b').textContent = n > 9 ? '9+' : n || '';
    btn.classList.toggle('unread', n > 0);
  }
  function bubble(l) {
    document.querySelector(`.speech.${l.seat}`)?.remove();
    const e = document.createElement('div');
    e.className = `speech ${l.seat}`;
    e.textContent = l.text;
    document.body.append(e);
    sparkle(e);
    setTimeout(() => e.remove(), 4500 + l.text.length * 45);
  }
  let latest = [];
  function toggle(on = box.hidden) {
    box.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (!on) return;
    onOpen();
    document.querySelectorAll('.speech').forEach(e => e.remove());
    read = latest.at(-1)?.n ?? 0;
    badge(latest);
    list.scrollTop = list.scrollHeight;
    if (!$('#talkform').hidden) input.focus();
  }
  $('#talkform').onsubmit = async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    if (!await send(text)) input.value = text;   // a line that didn't go isn't lost
  };
  $('#talkclose').onclick = () => toggle(false);
  btn.onclick = () => toggle();
  return {
    open, toggle,
    draw(play) {
      const on = Boolean(play?.match && play.talk);
      btn.hidden = !on;
      if (!on) { if (open()) toggle(false); return; }
      latest = play.talk;
      if (match !== play.match.id) { match = play.match.id; drawn = 0; read = 0; primed = false; list.dataset.of = ''; }
      const last = latest.at(-1)?.n ?? 0, key = `${match}:${last}`;
      $('#talkform').hidden = play.match.seats.guest.name !== 'Brad';
      $('#talkwho').textContent = `Steve & ${play.match.seats.guest.name === 'Brad' ? 'you' : play.match.seats.guest.name}`;
      if (list.dataset.of === key) return;
      list.dataset.of = key;
      const low = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
      list.innerHTML = talkHtml(latest, primed ? drawn : last) || '<p class="hush">Nobody has said anything yet.</p>';
      if (low || latest.at(-1)?.seat === 'guest') list.scrollTop = list.scrollHeight;
      // Opening the page mid-match doesn't replay old lines as bubbles.
      if (primed && !open()) for (const l of latest.filter(x => x.n > drawn)) bubble(l);
      if (open()) read = last;
      drawn = last;
      primed = true;
      badge(latest);
    },
  };
}
