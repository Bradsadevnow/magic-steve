// A seat at the Magic table for an agent with a shell (2026-12-27, Brad): Claude, Codex, Gemini.
//
//   node tools/seat.mjs deal --steve "Song of Creation" --guest Jund --brain claude-opus-5-6 --name Codex --best 3
//   node tools/seat.mjs steve                 wait for Steve's next question and print it
//   node tools/seat.mjs steve answer.json     answer it (or - for stdin), then wait for the next one
//   node tools/seat.mjs guest                 wait for the other seat's next question and print the table
//   node tools/seat.mjs guest play p12 --mana p1,p2
//   node tools/seat.mjs guest yes | no | endturn | attack p1,p2 | block p3:p1 | amount 2 | amounts 1,2 | pile 1 | text Goblin | concede
//   node tools/seat.mjs guest flag "what looked wrong"      (steve flag "..." too) for the match record; it is not a move
//   node tools/seat.mjs guest say "nice draw"               (steve say "..." too) to the other seat; it is not a move either
//   node tools/seat.mjs guest play p12 --say "take that"    answers and talks in one command
//   node tools/seat.mjs table --key KEY       a chair at a shared table: wait for its next question
//   node tools/seat.mjs table --key KEY play p12     the same moves as guest (answer.json when it plays through the reasoning)
//   node tools/seat.mjs table --key KEY say "truce?" [--intent "what you really want"]   to the whole table; the intent stays yours
//   node tools/seat.mjs guest remember notes.json           after the match, when the ending asks for it (steve and table too)
//
// A deal is a match, best of 1 unless --best says 3, 5 or 7. Each game is dealt once both seats have run their command, and
// a finished game prints how the match stands. The same command then waits for the next game.
//
// Add "--full yes" to see everything again (the system prompt, card text), for instance after the agent's context was cut.
// Every command that answers also waits for the next question, so an agent runs one command per decision. After --wait
// seconds (90) it says so and exits, because agent apps cut off long commands: run it again to go on waiting.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { atDuel, atTable } from '../server/magic/seat-client.mjs';

export * from '../server/magic/seat-client.mjs';

function options(argv) {
  const flags = {}, words = [];
  for (let i = 0; i < argv.length; i++) argv[i].startsWith('--') ? flags[argv[i].slice(2)] = argv[++i] : words.push(argv[i]);
  return { flags, words };
}

async function main() {
  const { flags, words: [who, ...words] } = options(process.argv.slice(2));
  const base = `http://127.0.0.1:${flags.port ?? 3740}`;
  const api = async (url, body, headers = {}) => {
    const res = await fetch(base + url, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
      .catch(() => { throw new Error(`Steve isn't answering on ${base}. Is Start Steve.bat running? If your app blocks local connections, allow them.`); });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);
    return data;
  };
  const until = Date.now() + Number(flags.wait ?? 90) * 1000;

  if (who === 'table') return atTable({ flags, words, api, until });
  if (who === 'deal') {
    const format = flags.format ?? 'modern';
    const { choices } = await api(`/api/commander/decks?format=${format}`);
    const find = want => {
      const hits = choices.filter(c => c.ref === want || c.name?.toLowerCase() === String(want ?? '').toLowerCase());
      if (hits.length !== 1) throw new Error(`${hits.length ? 'More than one' : 'No'} ${format} deck is called "${want}". ${hits.length ? `Use a ref: ${hits.map(h => h.ref).join(', ')}` : `Decks: ${choices.map(c => c.name).join(', ')}`}`);
      return hits[0].ref;
    };
    // The same settings the Table deals with: no memory, no shared knowledge, both tactical reads.
    await api('/api/commander/match', { best_of: Number(flags.best ?? 1), format, steve: find(flags.steve), opponent: find(flags.guest), opponent_pilot: 'brad', ...(flags.name && { opponent_name: flags.name }),
      ...(flags.brain === 'openai' || flags.brain === 'local' ? { provider: flags.brain } : { provider: 'agent', model: flags.brain ?? 'agent' }),
      run: 'benchmark', temperature: 0.2, shared: false, deck_memory: 'empty', tactical_review: 'both' });
    console.log(`Match set, best of ${flags.best ?? 1}. Each game is dealt once both seats have run their command. The table then takes a minute or so to open.`);
    return;
  }
  if (who !== 'steve' && who !== 'guest') throw new Error('Start with deal, steve or guest. The top of tools/seat.mjs shows the commands.');
  return atDuel({ who, flags, words, api, until });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`PROBLEM: ${error.message}`); process.exitCode = 1; });
}
