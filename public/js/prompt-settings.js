/** How a game's prompts are built, for experiments: which prompt text Steve gets, and whether he may look things up.
 * Saved on the server; a change applies from the next game. (These two lived on the retired Recall tuning card.) */
const DEFAULTS = { promptMode: 'modular', retrievalMode: 'hybrid' };

export class PromptSettings {
  constructor(document, request) {
    this.request = request;
    this.prompt = document.getElementById('table-prompt-mode');
    this.retrieval = document.getElementById('table-retrieval-mode');
    this.status = document.getElementById('table-prompt-status');
    if (!this.prompt || !this.retrieval) return;
    for (const pick of [this.prompt, this.retrieval]) pick.addEventListener('change', () => void this.save());
    document.getElementById('table-prompt-reset')?.addEventListener('click', () => { this.apply(DEFAULTS); void this.save(); });
    void this.load();
  }

  apply(config = {}) {
    if (config.promptMode) this.prompt.value = config.promptMode;
    if (config.retrievalMode) this.retrieval.value = config.retrievalMode === 'automatic' ? 'automatic' : 'hybrid';   // 'active' and 'hybrid' play the same now
  }

  say(text) { if (this.status) this.status.textContent = text; }

  async load() {
    try { this.apply((await this.request('/api/magic/recall-config'))?.config); } catch { this.say('Could not read these settings.'); }
  }

  async save() {
    this.say('Saving…');
    try {
      const res = await this.request('/api/magic/recall-config', { promptMode: this.prompt.value, retrievalMode: this.retrieval.value });
      if (!res?.ok) throw new Error(res?.error || 'Could not save.');
      this.apply(res.config);
      this.say('Saved. Applies from the next game.');
    } catch (error) { this.say(error.message); }
  }
}
