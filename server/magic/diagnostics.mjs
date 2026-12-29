import fs from 'node:fs';
import path from 'node:path';
import { gamesDir } from './record.mjs';

export function experimentDirectory() {
  return path.resolve(gamesDir(), '..', 'experiments');
}

export const openingCase = { game: '2026-12-16_16-00-08_knowledge', decision: 3, memory: 136 };
export const validExperimentId = id => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(id);

export function readExperiment(id, directory = experimentDirectory()) {
  if (!validExperimentId(id)) return null;
  const file = path.join(directory, id, 'results.jsonl');
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

export function listExperiments(directory = experimentDirectory()) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).filter(d => d.isDirectory() && validExperimentId(d.name))
    .map(({ name: id }) => {
      const rows = readExperiment(id, directory);
      if (!rows?.length) return null;
      const first = rows[0];
      return { id, game: first.game, decision: first.n, deck: first.evidence?.deck ?? null, model: first.model,
        environment: first.evidence?.environment, memory_revision: first.evidence?.memory?.revision, trials: rows.length,
        at: fs.statSync(path.join(directory, id, 'results.jsonl')).mtime.toISOString() };
    }).filter(Boolean).sort((a, b) => b.at.localeCompare(a.at));
}

// A catalog over original evidence, including losses and games that stopped early.
export function replayGames(directory = gamesDir()) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).filter(d => d.isDirectory())
    .flatMap(({ name: id }) => {
      const game = replaySource(id, directory);
      if (!game) return [];
      const { meta, result } = game;
      return [{ id, deck: meta.deck, model: meta.model, mode: meta.run_mode, started_at: meta.started_at,
        winner: result?.winner ?? null, end: result?.end_reason ?? null }];
    }).sort((a, b) => String(b.started_at ?? b.id).localeCompare(String(a.started_at ?? a.id)));
}

export function replaySource(id, directory = gamesDir(), { decisions = false } = {}) {
  if (typeof id !== 'string' || !/^[\w-]+$/u.test(id)) return null;
  const folder = path.join(directory, id);
  const read = name => {
    const file = path.join(folder, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  };
  const meta = JSON.parse(read('meta.json'));
  if (!meta) return null;
  const result = JSON.parse(read('result.json'));
  if (!decisions) return { meta, result };
  const rows = (read('decisions.jsonl') ?? '').split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { meta, result, decisions: rows.map(row => ({
    n: row.n, turn: row.turn, message: row.message ?? row.action_type, outcome: row.outcome,
    replayable: Boolean(row.prompt && (row.initial_system_prompt ?? row.calibration_system) && row.visible_state?.board),
  })) };
}

function timing(values) {
  const samples = values.filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = p => samples[Math.ceil(samples.length * p) - 1] ?? null;
  return { samples: samples.length, p50: percentile(0.5), p95: percentile(0.95), peak: samples.at(-1) ?? null };
}

export function resourceStats(games) {
  const decisions = games.flatMap(g => g.decisions);
  const calls = decisions.flatMap(d => d.calls ?? []);
  const planning = games.flatMap(g => (g.plans ?? []).flatMap(p => p.calls ?? []));
  const recall = games.flatMap(g => [...g.decisions, ...(g.plans ?? [])].map(d => d.recall).filter(Boolean));
  const metrics = (stage, rows, ms, input, output) => ({
    stage, ...timing(rows.map(ms)), rows: rows.length,
    measured_input: rows.map(input).filter(Number.isFinite).reduce((sum, n) => sum + n, 0),
    measured_output: rows.map(output).filter(Number.isFinite).reduce((sum, n) => sum + n, 0),
    token_samples: rows.filter(r => Number.isFinite(input(r)) || Number.isFinite(output(r))).length,
    estimated_samples: rows.filter(r => r.estimated === true || r.tokens?.estimated === true).length,
  });
  return [
    metrics('Recall', recall, r => r.ms, () => null, () => null),
    metrics('Planning', planning, r => r.latency_ms, r => r.estimated ? null : r.prompt_tokens, r => r.estimated ? null : r.completion_tokens),
    metrics('Policy resolution', decisions.filter(d => d.policy_trace), d => d.diagnostic_timing?.policy_ms, () => null, () => null),
    metrics('Executor', calls, r => r.latency_ms, r => r.estimated ? null : r.prompt_tokens, r => r.estimated ? null : r.completion_tokens),
    metrics('Action validation', decisions.flatMap(d => d.attempts ?? []).filter(a => a.move || a.result === 'illegal'),
      a => a.validation_ms, () => null, () => null),
  ];
}

export function compareRuns(games) {
  const groups = new Map();
  for (const game of games) {
    const meta = game.meta;
    const pin = { run: meta.batch_id ?? null, deck: meta.deck, opponent: meta.opponent_deck,
      deck_version: meta.workshop?.version, list: meta.workshop?.list_sha256, model: meta.model, mode: meta.run_mode,
      rung: meta.mode, temperature: meta.temperature, environment: meta.env_version, memory: meta.workshop?.deck_memory?.revision,
      knowledge: meta.knowledge_revisions, recall: meta.recall_config, prompt: meta.system_prompt_sha, policy: meta.policy_mode };
    const key = JSON.stringify(pin);
    const row = groups.get(key) ?? { ...pin, won: 0, lost: 0, other: 0, interrupted: 0, games: [] };
    row.games.push(game.id);
    if (!game.result || ['stopped', 'decision_cap', 'bridge_errors', 'interrupted', 'error', 'stalled', 'model_unreachable'].includes(game.result.end_reason)) row.interrupted++;
    else if (game.result.winner === 'steve') row.won++;
    else if (game.result.winner === 'opponent') row.lost++;
    else row.other++;
    groups.set(key, row);
  }
  return [...groups.values()].reverse();
}
