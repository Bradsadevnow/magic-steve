// One lifecycle for every finished game (Brad, 2026-12-22): filed → moments → reflected → extracted → reviewed →
// integrated → generalized. Whatever started it (the end of a game, Learn on a game card, Learn from all on a batch,
// Extract in Deck Memory, the file API), it is this module that runs the stages, each by its one implementation.
//
// - Each game's state lives in one place, learning.json in its folder: every stage's status, the version that produced
//   it, when, its error if it failed, and what it made (the filed conversation's id, counts).
// - Idempotent: a stage that is done is skipped, so Learn twice does nothing new the second time.
// - Explicit failure: a stage that throws stops the run and is saved as failed with its error. The next Learn resumes
//   at that stage. Nothing falls back to another method.
// - Review is a boundary, not a job: "reviewed" is waiting while lessons await Brad, which ends the run without
//   holding anything. The run goes on when he finishes reviewing.
// - Versions: a stage done at an older version stays done. Reprocessing is deliberate (reprocess), from a chosen
//   stage, and redoes that stage and the ones after it.
import fs from 'node:fs';
import path from 'node:path';

export const STAGES = ['filed', 'moments', 'reflected', 'extracted', 'reviewed', 'integrated', 'generalized'];
export const STAGE_LABELS = {
  filed: 'Filed', moments: 'Key moments', reflected: 'Reflected', extracted: 'Lessons proposed',
  reviewed: 'Reviewed', integrated: 'In deck memory', generalized: 'Learned',
};
// Stages whose output becomes part of the filed conversation: redoing one files a new revision of it.
const REFILE = new Set(['filed', 'moments', 'reflected']);

export const learningFile = dir => path.join(dir, 'learning.json');

export function readLearning(dir) {
  try {
    const saved = JSON.parse(fs.readFileSync(learningFile(dir), 'utf8'));
    return { game: path.basename(dir), revision: 1, stages: {}, ...saved };
  } catch {
    return { game: path.basename(dir), revision: 1, stages: {} };
  }
}

function writeLearning(dir, state) {
  const file = learningFile(dir);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...state, updated_at: new Date().toISOString() }, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/**
 * Where a game stands, for its card: the last stage done, whether it is running, failed, waiting on review or done,
 * and which done stages were made at an older version than now.
 */
export function learningStatus(dir, { versions = {}, running = false } = {}) {
  const state = readLearning(dir);
  const done = STAGES.filter(stage => state.stages[stage]?.status === 'done');
  const failed = STAGES.find(stage => state.stages[stage]?.status === 'failed');
  const waiting = STAGES.find(stage => state.stages[stage]?.status === 'waiting');
  const last = done.at(-1) ?? null;
  const outdated = done.filter(stage => versions[stage] != null && (state.stages[stage].version ?? 0) < versions[stage]);
  const status = running ? 'running' : failed ? 'failed' : waiting ? 'waiting' : done.length === STAGES.length ? 'done' : done.length ? 'partial' : 'new';
  return {
    status, stage: last, label: running ? `${STAGE_LABELS[nextStage(state) ?? last] ?? 'Learning'}…`
      : failed ? `${STAGE_LABELS[failed]} failed` : waiting ? state.stages[waiting].waiting || 'Waiting for review'
        : last ? STAGE_LABELS[last] : 'Not learned yet',
    revision: state.revision,
    ...(failed && { failed: { stage: failed, error: state.stages[failed].error, at: state.stages[failed].at } }),
    ...(waiting && { waiting: { stage: waiting, why: state.stages[waiting].waiting } }),
    ...(outdated.length && { outdated }),
    stages: Object.fromEntries(STAGES.map(stage => [stage, { status: state.stages[stage]?.status ?? 'pending',
      version: state.stages[stage]?.version ?? null, at: state.stages[stage]?.at ?? null }])),
  };
}

const nextStage = state => STAGES.find(stage => state.stages[stage]?.status !== 'done') ?? null;

/**
 * The runner. `stages` maps each stage name to async ({ id, dir, state }) => result. A result is saved on the stage;
 * { waiting: 'why' } ends the run there without failing. `versions` maps each stage to its current version.
 * `gamesDir()` names the folder games live in. `onChange(id, status)` is told about every stage change.
 */
export function createLearner({ gamesDir, stages, versions = {}, onChange = () => {} }) {
  const running = new Map();
  const dirOf = id => path.join(gamesDir(), id);

  const status = id => learningStatus(dirOf(id), { versions, running: running.has(id) });

  async function run(id, { through = STAGES.at(-1) }) {
    const dir = dirOf(id);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) throw Object.assign(new Error('That game was not found.'), { status: 404 });
    const last = STAGES.indexOf(through);
    if (last < 0) throw new Error(`Unknown stage: ${through}`);
    for (const stage of STAGES.slice(0, last + 1)) {
      const state = readLearning(dir);
      if (state.stages[stage]?.status === 'done') continue;
      state.stages[stage] = { ...state.stages[stage], status: 'running', started_at: new Date().toISOString() };
      delete state.stages[stage].error;
      writeLearning(dir, state);
      onChange(id, status(id));
      let result;
      try {
        result = await stages[stage]({ id, dir, state });
      } catch (error) {
        const after = readLearning(dir);
        after.stages[stage] = { ...after.stages[stage], status: 'failed', error: String(error?.message || error).slice(0, 600), at: new Date().toISOString() };
        writeLearning(dir, after);
        onChange(id, status(id));
        return status(id);
      }
      const after = readLearning(dir);
      if (result?.waiting) {
        after.stages[stage] = { status: 'waiting', waiting: String(result.waiting), version: versions[stage] ?? 1, at: new Date().toISOString() };
        writeLearning(dir, after);
        onChange(id, status(id));
        return status(id);
      }
      after.stages[stage] = { ...(result ?? {}), status: 'done', version: versions[stage] ?? 1, at: new Date().toISOString() };
      writeLearning(dir, after);
      onChange(id, status(id));
    }
    return status(id);
  }

  /** Runs the lifecycle for one game, through `through`. A second call while one runs joins it. */
  function learn(id, { through } = {}) {
    if (running.has(id)) return running.get(id);
    const job = run(id, { through })
      .finally(() => { running.delete(id); onChange(id, status(id)); })
      .then(() => status(id));
    running.set(id, job);
    return job;
  }

  /**
   * Redo a game from `from` on, deliberately (for example after the moment detectors improve). Stages from `from` are
   * reset; a stage whose output is filed turns files a new revision of the conversation, and what the older revision
   * proposed but nobody reviewed is superseded by `supersede(state)`. Approved lessons stay as they are.
   */
  async function reprocess(id, from, { through, supersede = () => {} } = {}) {
    if (running.has(id)) throw Object.assign(new Error('This game is learning right now. Try again when it finishes.'), { status: 409 });
    if (!STAGES.includes(from)) throw new Error(`Unknown stage: ${from}`);
    const dir = dirOf(id);
    const state = readLearning(dir);
    await supersede(state, from);
    const reset = STAGES.slice(STAGES.indexOf(from));
    const refile = reset.some(stage => REFILE.has(stage)) && state.stages.filed?.status === 'done';
    const history = [...(state.history ?? []), { at: new Date().toISOString(), from, revision: state.revision,
      stages: Object.fromEntries(reset.filter(stage => state.stages[stage]).map(stage => [stage, state.stages[stage]])) }];
    const next = { ...state, revision: refile ? state.revision + 1 : state.revision, history, stages: { ...state.stages } };
    for (const stage of reset) delete next.stages[stage];
    if (refile) delete next.stages.filed;
    writeLearning(dir, next);
    onChange(id, status(id));
    return learn(id, { through });
  }

  return { learn, reprocess, status, isRunning: id => running.has(id), runningCount: () => running.size };
}
