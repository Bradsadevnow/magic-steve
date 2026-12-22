/**
 * Targeted planner repair (environment 68, Brad, 2026-12-21). Measured over 16 Gemma 4 12B games: 64% of planner ops
 * were valid on the first pass but only 33% of whole replies were, so the old "send your whole answer again" retry
 * threw away 546 valid ops, and 87 of 230 retries brought errors that weren't there before.
 *
 * Now the first reply's valid ops are staged (applied to a copy of the ledger, never committed on their own), and
 * only the refused ops go back to him. An op that hangs off a refused establish (its "for" names that label) is
 * refused with it and asked for as one group. Accepted ops are frozen: a repair may add, never revise, keep or close
 * what this reply already did; one that tries is an escalation to a whole-answer retry. The merged result goes through
 * applyOps' own consistency checks on the staged ledger before anything commits.
 */

const CHANGERS = new Set(['revise', 'keep', 'complete', 'completed', 'achieve', 'fail', 'failed', 'abandon', 'abandoned', 'invalidate', 'invalidated']);
const opName = op => String(op?.op ?? '').trim().toLowerCase();
/** His own ops' outcomes: the ones with a position in his reply. Cascades and lifecycle changes are the engine's. */
export const ownOps = items => (items ?? []).filter(a => !a.cascade && a.at != null);

/** Whether a first pass can be repaired in place: something was refused, something real was kept, no rollback. */
export function canRepair(result) {
  if (!result || result.rolled_back) return false;
  return ownOps(result.applied).length > 0 && (result.rejected ?? []).length > 0;
}

/**
 * The refused ops in groups. A group is a refused establish plus every refused op that pointed at its label (they
 * failed because it did), transitively; any other refused op is a group of one. Broken JSON fragments are their own.
 */
export function refusalGroups(result) {
  const refused = result?.rejected ?? [];
  const labelOf = r => (opName(r.op) === 'establish' && r.op?.id != null ? String(r.op.id) : null);
  const failedOn = r => (r.resolution ?? []).filter(x => x.outcome === 'label_failed').map(x => x.original);
  const groups = [];
  const placed = new Set();
  for (const root of refused) {
    if (placed.has(root) || failedOn(root).length) continue;
    const group = [root];
    placed.add(root);
    for (let i = 0; i < group.length; i++) {
      const label = labelOf(group[i]);
      if (!label) continue;
      for (const r of refused) if (!placed.has(r) && failedOn(r).includes(label)) { group.push(r); placed.add(r); }
    }
    groups.push(group);
  }
  // A dependent whose root was not refused in this pass (it can't happen today, but never lose one): alone.
  for (const r of refused) if (!placed.has(r)) groups.push([r]);
  return groups;
}

/** What the accepted ops made or touched: entry ids, and players whose read they set. Frozen during repair. */
export function frozenTargets(result) {
  const ids = new Set();
  const players = new Set();
  for (const a of result?.applied ?? []) {
    if (a.cascade) continue;
    if (a.id) ids.add(String(a.id));
    if ((a.op === 'assess' || a.op === 'intend') && a.player) players.add(`${a.op}:${a.player}`);
  }
  return { ids, players };
}

const sameOp = (x, y) => JSON.stringify(x) === JSON.stringify(y);

/**
 * Sort a repair reply's ops. "echo" repeats an op the first pass accepted (he resent his whole answer): ignored.
 * "touches" would revise, keep, close or re-read something the first pass already did: an escalation. The rest are
 * the replacements.
 */
export function sortRepairOps(ops, firstOps, result, labels = new Map()) {
  const accepted = new Set((result?.applied ?? []).filter(a => !a.cascade && a.at != null).map(a => a.at));
  const acceptedOps = (firstOps ?? []).filter((_, i) => accepted.has(i));
  const { ids, players } = frozenTargets(result);
  const out = { replacements: [], echoes: [], touches: [] };
  for (const op of ops ?? []) {
    if (acceptedOps.some(a => sameOp(a, op))) { out.echoes.push(op); continue; }
    const name = opName(op);
    const raw = op?.id != null ? String(op.id) : null;
    const target = raw && labels.get(raw)?.status === 'created' ? labels.get(raw).assigned : raw;
    if (CHANGERS.has(name) && target && ids.has(target)) { out.touches.push({ op, target }); continue; }
    if ((name === 'assess' || name === 'intend') && players.has(`${name}:${op?.player}`)) { out.touches.push({ op, target: `${name} ${op.player}` }); continue; }
    out.replacements.push(op);
  }
  return out;
}

const show = r => (r.broken ? r.op?.fragment ?? '' : JSON.stringify(r.op));

/** The repair prompt: what was accepted (with the ids it got), then each refused group, and the reply shape. */
export function repairPrompt(result, { broken = [] } = {}) {
  const kept = ownOps(result.applied);
  const groups = refusalGroups(result);
  const lines = [`${kept.length} of your ops were accepted and are kept as they are:`];
  for (const a of kept) {
    const label = a.label?.label && a.label.label !== a.id ? ` (your label "${a.label.label}")` : '';
    lines.push(`- ${a.op} ${a.id ?? a.player ?? ''}${label}${a.text ? `: ${a.text}` : a.threat ? `: ${a.threat}` : a.intent ? `: ${a.intent}` : ''}`.trimEnd());
  }
  lines.push('', `${groups.length === 1 ? 'This was' : 'These were'} refused:`);
  groups.forEach((group, g) => {
    const head = groups.length > 1 ? `${g + 1}. ` : '';
    if (group.length > 1) lines.push(`${head}These ${group.length} ops go together: the later ones point at the first, so fix them as one.`);
    for (const r of group) lines.push(`${group.length > 1 ? '   - ' : `${head}`}${show(r)}\n   Refused: ${r.error}`);
  });
  for (const b of broken) if (!(result.rejected ?? []).some(r => r.broken && r.op?.fragment === b.fragment?.slice(0, 220))) lines.push(`- ${b.fragment}\n   Refused: not valid JSON`);
  lines.push('', 'Reply with replacements for the refused ops only, as one JSON object: {"ops": [...]}. Use the accepted entries\' ids (or your labels) to point at them. Don\'t resend, revise or close the accepted ops. To drop a refused op, leave it out; {"ops": []} drops them all.');
  return lines.join('\n');
}

/** Each committed op's source, and what was refused and never replaced. */
export function provenance({ first, repair = null, syntaxRepaired = false }) {
  const tag = (items, source) => (items ?? []).filter(a => !a.cascade).map(a => ({ ...a, source: a.at == null ? 'engine' : source }));
  return {
    committed: [...tag(first.applied, syntaxRepaired ? 'syntax_repaired' : 'first_pass'), ...tag(repair?.applied, 'targeted_repair')],
    // The original refused ops and why: evidence for prompt tuning.
    refused_first: (first.rejected ?? []).map(r => ({ at: r.at ?? null, op: r.op, error: r.error, ...(r.broken && { broken: true }) })),
    // Replacements the repair sent that were refused too.
    refused_in_repair: (repair?.rejected ?? []).map(r => ({ op: r.op, error: r.error })),
    // Refused first-pass ops with no accepted replacement: left out on purpose, or refused again.
    unreplaced: Math.max(0, (first.rejected ?? []).length - ownOps(repair?.applied).length),
  };
}
