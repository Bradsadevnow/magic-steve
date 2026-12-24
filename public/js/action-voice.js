const cleanLines = text => String(text).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&')
  .split(/\r?\n/).map(s => s.trim().replace(/^[-•]\s*/, ''));
const SPOKEN = /^(?:Turn \d+ \(Steve\)|Steve (?:plays?|played|casts?|cast|activated|attacks?|attacked|creates?|created|wins?|won|loses the game|lost the game)\b)/i;
const spoken = s => s.replace(/^Turn (\d+) \(Steve\).*$/i, "My turn. Turn $1.")
  .replace(/^Steve (?:plays?|played) /i, 'Playing ')
  .replace(/^Steve (?:casts?|cast) /i, 'Casting ')
  .replace(/^Steve activated (.+?)(?:'s ability)?$/i, 'Activating $1')
  .replace(/^Steve (?:attacks?|attacked) /i, 'Attacking ')
  .replace(/^Steve (?:creates?|created) /i, 'Making ')
  .replace(/^Steve (?:wins?|won) the game.*$/i, 'I won!')
  .replace(/^Steve (?:loses|lost) the game.*$/i, 'Good game.');

/** Confirmed XMage history only. No model calls or narration of proposed moves. */
export function actionLines(text) {
  return cleanLines(text).filter(s => SPOKEN.test(s)).map(spoken).filter(s => s.length < 240).slice(-3);
}

/**
 * Confirmed history plus Steve's reasons (narration, 2026-12-23). The server sends each reason in the same message as
 * the history line that confirmed his move, keyed by that move's decision number (server/magic/narration.mjs), so a
 * reason is only ever spoken with the exact line it belongs to. An attack has no history line: its confirmation is the
 * combat the game showed, and it arrives with its own spoken line.
 */
export function narratedLines(text, narration = [], { sayWhy = true } = {}) {
  const reasons = new Map();
  for (const item of narration ?? []) if (item?.line && item.why) reasons.set(item.line, item.why);
  const lines = cleanLines(text).filter(s => SPOKEN.test(s)).map(s => {
    const line = spoken(s);
    const why = sayWhy ? reasons.get(s) : null;
    return why ? `${line}. ${why}` : line;
  });
  for (const item of narration ?? []) {
    if (item?.line || !item?.spoken) continue;
    lines.push(sayWhy && item.why ? `${item.spoken} ${item.why}` : item.spoken);
  }
  return lines.filter(s => s.length < 400).slice(-3);
}

// The voice stays with the game (2026-12-23): at most this many lines wait, none older than MAX_AGE_MS, and a new turn
// drops whatever is still waiting from the turn before.
const QUEUE_LIMIT = 2;
const MAX_AGE_MS = 8000;

export class ActionVoice {
  constructor(host, platform = globalThis) {
    this.platform = platform;
    this.synth = platform.speechSynthesis;
    this.cursor = 0;
    this.game = null;
    this.queue = [];
    this.enabled = false; // explicit click required each time the cockpit opens
    this.generation = 0;
    if (!host || !this.synth) return;
    const doc = host.ownerDocument;
    const make = (tag, text) => { const e = doc.createElement(tag); if (text) e.textContent = text; return e; };
    const box = make('details');
    box.className = 'action-voice';
    box.append(make('summary', '🔊 Action voice'));
    const panel = make('div'); panel.className = 'action-voice-panel';
    this.toggle = make('button', 'Enable voice'); this.toggle.type = 'button'; this.toggle.className = 'btn sm';
    this.toggle.setAttribute('aria-pressed', 'false');
    this.select = make('select'); this.select.setAttribute('aria-label', 'Windows voice');
    this.volume = make('input'); this.volume.type = 'range'; this.volume.min = '0'; this.volume.max = '1'; this.volume.step = '0.05';
    this.volume.value = '0.7'; this.volume.setAttribute('aria-label', 'Speech volume');
    const preview = make('button', 'Preview'); preview.type = 'button'; preview.className = 'btn sm quiet';
    this.status = make('span', 'Muted. Local voices only.'); this.status.setAttribute('role', 'status');
    const whyRow = make('label'); whyRow.className = 'action-voice-why';
    this.sayWhy = make('input'); this.sayWhy.type = 'checkbox'; this.sayWhy.checked = true;
    const knob = make('span'); knob.className = 'switch'; knob.setAttribute('aria-hidden', 'true');
    const label = make('span', '💭 Say why'); label.className = 'label';
    label.append(make('small', 'His reason after each move he makes')); label.lastChild.className = 'hint';
    whyRow.append(this.sayWhy, knob, label);
    panel.append(this.toggle, this.select, this.volume, whyRow, preview, this.status); box.append(panel); host.append(box);
    try {
      const saved = JSON.parse(platform.localStorage.getItem('steve-action-voice') || '{}');
      this.preferred = saved.voice || '';
      if (Number.isFinite(saved.volume)) this.volume.value = String(Math.max(0, Math.min(1, saved.volume)));
      if (saved.sayWhy === false) this.sayWhy.checked = false;
    } catch { /* storage may be unavailable */ }
    this.loadVoices = () => {
      this.voices = this.synth.getVoices().filter(v => v.localService);
      this.select.replaceChildren(...this.voices.map(v => { const o = make('option', v.name + ' (' + v.lang + ')'); o.value = v.voiceURI; return o; }));
      this.select.value = this.voices.find(v => v.voiceURI === this.preferred)?.voiceURI
        || this.voices.find(v => v.lang.startsWith('en'))?.voiceURI || this.voices[0]?.voiceURI || '';
      if (!this.voices.length) { this.stop(); this.enabled = false; this.status.textContent = 'Waiting for an installed Windows voice.'; }
      else if (!this.enabled) this.status.textContent = 'Muted. Local voices only.';
      this.toggle.disabled = preview.disabled = !this.voices.length;
    };
    this.synth.addEventListener('voiceschanged', this.loadVoices); this.loadVoices();
    const save = () => { try { platform.localStorage.setItem('steve-action-voice', JSON.stringify({ voice: this.select.value, volume: Number(this.volume.value), sayWhy: this.sayWhy.checked })); } catch {} };
    this.select.addEventListener('change', () => { this.preferred = this.select.value; this.stop(); save(); });
    this.volume.addEventListener('input', save);
    this.sayWhy.addEventListener('change', save);
    this.toggle.addEventListener('click', () => {
      this.enabled = !this.enabled; this.stop();
      this.toggle.textContent = this.enabled ? 'Mute voice' : 'Enable voice';
      this.toggle.setAttribute('aria-pressed', String(this.enabled));
      this.status.textContent = this.enabled ? 'Listening for new game actions.' : 'Muted.';
    });
    preview.addEventListener('click', () => { this.stop(); this.say('Your move. Let’s play some Magic.'); });
    platform.addEventListener?.('pagehide', () => this.stop());
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) this.stop(); });
  }
  stop() {
    this.generation++;
    this.queue = [];
    this.busy = false;
    if (this.timer) this.platform.clearTimeout(this.timer);
    this.synth?.cancel();
  }
  say(text, turn = this.turn ?? 0) {
    const voice = this.voices?.find(v => v.voiceURI === this.select.value);
    if (!voice) return;
    if (turn < (this.turn ?? 0)) return;
    if (this.busy) { this.queue = [...this.queue, { text, at: Date.now(), turn }].slice(-QUEUE_LIMIT); return; }
    const speech = new this.platform.SpeechSynthesisUtterance(text);
    speech.voice = voice; speech.volume = Number(this.volume.value);
    this.busy = true;
    const generation = this.generation;
    const finish = () => {
      if (generation !== this.generation || !this.busy) return;
      this.busy = false; this.platform.clearTimeout(this.timer);
      this.queue = this.queue.filter(item => Date.now() - item.at < MAX_AGE_MS && item.turn >= (this.turn ?? 0));
      const next = this.queue.shift();
      if (next) this.say(next.text, next.turn);
    };
    speech.onend = finish;
    speech.onerror = () => { if (this.status) this.status.textContent = 'Speech failed. Try Preview or choose another local voice.'; finish(); };
    this.timer = this.platform.setTimeout(() => { if (generation === this.generation) { this.synth.cancel(); finish(); } }, 12000);
    this.synth.speak(speech);
  }
  update(table, { replay = false } = {}) {
    const id = table.game?.id;
    const rows = table.speechHistory || [];
    const last = rows.at(-1)?.n || 0;
    if (id !== this.game) { this.stop(); this.game = id; this.cursor = last; this.turn = 0; this.announced = 0; return; }
    const fresh = rows.filter(r => r.n > this.cursor);
    this.cursor = Math.max(this.cursor, last);
    if (replay || (!table.active && table.game?.status !== 'finished') || !this.enabled || this.select?.ownerDocument.hidden) { this.stop(); return; }
    for (const row of fresh) {
      // Any player's turn line moves the voice on: what was waiting from the turn before is dropped.
      const turns = [...String(row.text ?? '').matchAll(/^\s*(?:[-•]\s*)?Turn (\d+)\b/gmu)].map(m => Number(m[1]));
      if (turns.length && Math.max(...turns) > (this.turn ?? 0)) {
        this.turn = Math.max(...turns);
        this.queue = this.queue.filter(item => item.turn >= this.turn);
      }
      for (const line of narratedLines(row.text, row.narration, { sayWhy: this.sayWhy?.checked !== false })) {
        // XMage repeats the turn header in every history chunk: announce each of his turns once.
        const mine = /^My turn\. Turn (\d+)\.$/u.exec(line);
        if (mine) { if (Number(mine[1]) <= (this.announced ?? 0)) continue; this.announced = Number(mine[1]); }
        this.say(line, this.turn ?? 0);
      }
    }
  }
}
