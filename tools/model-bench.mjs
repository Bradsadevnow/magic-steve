// Compare models or thinking settings from recorded games, planner and executor apart. Read-only.
//   node tools/model-bench.mjs --arm "Gemma off=<run id>" --arm "OSS low=<run id>,<game id>" [--out <file without extension>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { benchArm, benchMarkdown } from '../server/magic/model-bench.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/magic/games');
const json = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const lines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
const args = process.argv.slice(2);
const all = name => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []));
const arms = all('arm').map(text => {
  const cut = text.indexOf('=');
  const ids = text.slice(cut + 1).split(',').flatMap(id => (json(path.join(root, 'commander-runs', `${id}.json`))?.games?.map(g => g.id) ?? [id]));
  const games = ids.map(id => ({ id, meta: json(path.join(root, id, 'meta.json')), result: json(path.join(root, id, 'result.json')), plans: lines(path.join(root, id, 'plans.jsonl')), decisions: lines(path.join(root, id, 'decisions.jsonl')) }));
  const missing = games.filter(g => !g.meta).map(g => g.id);
  if (missing.length) throw new Error(`No game or run called ${missing.join(', ')}.`);
  return { name: text.slice(0, cut), settings: [...new Set(games.map(g => JSON.stringify({ model: g.meta.model, env: g.meta.env_version, thinking: g.meta.thinking })))].map(s => JSON.parse(s)), bench: benchArm(games) };
});
if (!arms.length) throw new Error('Give --arm "name=<run or game id>".');
const text = benchMarkdown(arms);
const out = all('out')[0];
if (out) { fs.writeFileSync(`${out}.md`, text); fs.writeFileSync(`${out}.json`, JSON.stringify(arms, null, 2)); }
console.log(text);
