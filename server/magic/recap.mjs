// Steve's postgame recap: his interpretation of a game, written once it is over.
// It reads the same record the memory path files (XMage's table turns and his in-game reasons),
// and is saved apart from the evidence as recap.md, with its cost in recap.json.
import fs from 'node:fs';
import path from 'node:path';
import { gameConversation } from './file-game.mjs';

export const RECAP_TEMPERATURE = 0.4;
export const RECAP_MAX_TOKENS = 400;

export const RECAP_PROMPT = [
  'You are Steve. You just finished a game of Magic: The Gathering against a computer opponent.',
  'Below is the game: "Table" lines are the game engine’s record of what happened and what you were asked; "Steve" lines are the reasons you gave at the time, numbered to match.',
  'Write your postgame recap in the first person, 80 to 150 words of plain text: how the game went, one thing that worked, and one thing you would do differently next time.',
  'Stick to what the record shows. Do not invent cards, plays or numbers. If a reason you gave does not match what you actually did, say so.',
].join('\n');

export function recapInput(dir) {
  const game = gameConversation(dir);
  return game.turns.filter(turn => turn.kind !== 'recap')
    .map(turn => `${turn.role === 'table' ? 'Table' : 'Steve'}:\n${turn.content}`).join('\n\n');
}

/** Writes recap.md and recap.json into the game's folder and returns the recap text. */
export async function writeRecap(dir, { callModel, model = null, clock = () => Date.now() }) {
  const started = clock();
  const res = await callModel({
    messages: [{ role: 'system', content: RECAP_PROMPT }, { role: 'user', content: recapInput(dir) }],
    temperature: RECAP_TEMPERATURE, maxTokens: RECAP_MAX_TOKENS,
  });
  const text = String(res?.content || '').trim();
  if (!text) throw new Error('The recap came back empty.');
  fs.writeFileSync(path.join(dir, 'recap.md'), `${text}\n`);
  fs.writeFileSync(path.join(dir, 'recap.json'), `${JSON.stringify({
    kind: 'interpretation', model, temperature: RECAP_TEMPERATURE, max_tokens: RECAP_MAX_TOKENS,
    prompt_tokens: res?.usage?.prompt_tokens ?? null, completion_tokens: res?.usage?.completion_tokens ?? null,
    latency_ms: clock() - started, written_at: new Date().toISOString(),
  }, null, 2)}\n`);
  return text;
}
