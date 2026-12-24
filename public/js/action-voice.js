/** Confirmed XMage history only. No model calls or narration of proposed moves. */
export function actionLines(text) {
  return String(text).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&')
    .split(/\r?\n/).map(s => s.trim().replace(/^[-•]\s*/, ''))
    .filter(s => /^(?:Turn \d+ \(Steve\)|Steve (?:plays?|played|casts?|cast|attacks?|attacked|creates?|created|wins?|won|loses the game|lost the game)\b)/i.test(s))
    .map(s => s.replace(/^Turn (\d+) \(Steve\).*$/i, "My turn. Turn $1.")
      .replace(/^Steve (?:plays?|played) /i, 'Playing ')
      .replace(/^Steve (?:casts?|cast) /i, 'Casting ')
      .replace(/^Steve (?:attacks?|attacked) /i, 'Attacking ')
      .replace(/^Steve (?:creates?|created) /i, 'Making ')
      .replace(/^Steve (?:wins?|won) the game.*$/i, 'I won!')
      .replace(/^Steve (?:loses|lost) the game.*$/i, 'Good game.'))
    .filter(s => s.length < 240).slice(-3);
}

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
    panel.append(this.toggle, this.select, this.volume, preview, this.status); box.append(panel); host.append(box);
    try {
      const saved = JSON.parse(platform.localStorage.getItem('steve-action-voice') || '{}');
      this.preferred = saved.voice || '';
      if (Number.isFinite(saved.volume)) this.volume.value = String(Math.max(0, Math.min(1, saved.volume)));
    } catch { /* storage may be unavailable */ }
    this.loadVoices = () => {
      this.voices = this.synth.getVoices().filter(v => v.localService);
      this.select.replaceChildren(...this.voices.map(v => { const o = make('option', v.name + ' (' + v.lang + ')'); o.value = v.voiceURI; return o; }));
      this.select.value = this.voices.find(v => v.voiceURI === this.preferred)?.voiceURI
        || this.voices.find(v => v.lang.startsWith('en'))?.voiceURI || this.voices[0]?.voiceURI || '';
      if (!this.voices.length) { this.stop(); this.enabled = false; this.status.textContent = 'Waiting for an installed Windows voice.'; }
      this.toggle.disabled = preview.disabled = !this.voices.length;
    };
    this.synth.addEventListener('voiceschanged', this.loadVoices); this.loadVoices();
    const save = () => { try { platform.localStorage.setItem('steve-action-voice', JSON.stringify({ voice: this.select.value, volume: Number(this.volume.value) })); } catch {} };
    this.select.addEventListener('change', () => { this.preferred = this.select.value; this.stop(); save(); });
    this.volume.addEventListener('input', save);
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
  say(text) {
    const voice = this.voices?.find(v => v.voiceURI === this.select.value);
    if (!voice) return;
    if (this.busy) { this.queue = [...this.queue, { text, at: Date.now() }].slice(-2); return; }
    const speech = new this.platform.SpeechSynthesisUtterance(text);
    speech.voice = voice; speech.volume = Number(this.volume.value);
    this.busy = true;
    const generation = this.generation;
    const finish = () => {
      if (generation !== this.generation || !this.busy) return;
      this.busy = false; this.platform.clearTimeout(this.timer);
      const next = this.queue.shift();
      if (next && Date.now() - next.at < 6000) this.say(next.text);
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
    if (id !== this.game) { this.stop(); this.game = id; this.cursor = last; return; }
    const fresh = rows.filter(r => r.n > this.cursor);
    this.cursor = Math.max(this.cursor, last);
    if (replay || (!table.active && table.game?.status !== 'finished') || !this.enabled || this.select?.ownerDocument.hidden) { this.stop(); return; }
    for (const line of actionLines(fresh.map(r => r.text).join('\n'))) this.say(line);
  }
}
