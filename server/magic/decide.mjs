/**
 * Turning a pending XMage decision into a prompt, and Steve's reply back into a move.
 *
 * Pure functions, no I/O: the play loop (play.mjs) owns the model, the Warden
 * and the bridge. The decision primer (prompts/primer.md) is written for
 * Steve, with its structure informed by mage-bench's pilot prompt (MIT,
 * github.com/GregorStocks/mage-bench, puppeteer/prompts/default.md).
 */
import { decodeEntities } from './entities.mjs';
import { askedAbout, sourceLabel } from './same-name.mjs';
import { billLines, defaultRefusal, fatalBill, obligationLines, obligationRefusal, pickLines, pickRefusal, starvingRefusal, threatLines, underwritingLines } from './obligations.mjs';
import { deadRedirect, fatalActivation, fatalLife, lethalAttackLines, lifePaymentLines, pendingActivationLines, untapLoopLines, uselessUntap, zeroXNote } from './line-facts.mjs';
import { noTargetNote, revealedHandLine } from './target-facts.mjs';
import { tableGlance, readableHistory, recentNote, pressureLines } from './table-view.mjs';
import fs from 'node:fs';
import { blockAttackers, blockerChoices, blockError, blockOptions, writtenBlocks } from './block-assignment.mjs';
import { namedChoice, nameLines } from './card-names.mjs';
import { loopLines, loopRefusal, pieceWarning } from './loops.mjs';
import { pendingDamageLines, compactDamageStack } from './pending-damage.mjs';
import { cardByName, loadCatalog } from './catalog.mjs';
import { attachmentFacts, cardManaValue, combatRestriction, landLabel, landTypes, permanentFacts, RESTRICTION_ICON } from './static-facts.mjs';
import { commandZoneCast, coverManaOptions, hasActivatedMana, liveMana, liveManaAbilities, livePaymentPlan, manaOptions, pendingMana, warpCost, warpOnly } from './mana-payment.mjs';

/**
 * Contextual MDFC land-back info from the local catalog. Never changes isLandCard(): a card like
 * Sea Gate Restoration is simultaneously a Sorcery (nonland in library, for Charbelcher) and playable
 * as a Land back face from hand.
 */
export function mdfcLandBack(card) {
  const info = catalogCard(card?.name);
  if (!info || !info.type?.includes(' // ') || !info.name?.includes(' // ')) return null;
  const [frontType, backType] = info.type.split(' // ').map(s => s.trim());
  if (!/\bLand\b/iu.test(backType || '')) return null;
  const [frontName, backName] = info.name.split(' // ').map(s => s.trim());
  const backText = String(info.text || '').split(' // ')[1]?.trim() || '';
  const colors = [...new Set([...backText.matchAll(/Add ((?:\{[^}]+\}(?:,? (?:or )?)?)+)/giu)]
    .flatMap(m => [...m[1].matchAll(/\{([WUBRGC])\}/gu)].map(s => s[1])))];
  const boltMatch = /pay (\d+) life\b[\s\S]*?enters tapped/iu.exec(backText);
  const boltLife = boltMatch ? Number(boltMatch[1]) : null;
  const entersTapped = boltLife === null && /enters tapped/iu.test(backText);
  const entryNote = boltLife !== null
    ? `enters tapped unless you pay ${boltLife} life`
    : entersTapped ? 'enters tapped' : 'enters untapped';
  return { frontName, frontType, backName, backType, backText, colors, boltLife, entersTapped, entryNote };
}

function mdfcBackNote(mdfc) {
  const mana = mdfc.colors.length ? `; adds ${mdfc.colors.map(c => `{${c}}`).join(' or ')}` : '';
  return `MDFC back face: ${mdfc.backName} (${mdfc.backType}; ${mdfc.entryNote}${mana}) — nonland card outside the battlefield`;
}

/** A creature in hand that would enter restricted (Ketramose with 3 of 7 in exile), or an MDFC with a land back face. */
const handFacts = (c, board) => {
  const out = [];
  const r = board && c?.power != null ? combatRestriction(c, board) : null;
  if (r && (!r.canAttack || !r.canBlock)) out.push(`if cast now: ${r.text}`);
  const mdfc = mdfcLandBack(c);
  if (mdfc) out.push(mdfcBackNote(mdfc));
  return out;
};
import { abilityChoice, castChoice, handSources, hasExtraCost, TAP, tapSource, hasPayment, paidChoice, paymentError, paymentFields, planFromSources, setAsidePlan, withoutLoneAutoTap } from './mana-payment.mjs';
import { addCosts, additionalCostAsk, costParts as castingParts, describeSpell, partsText, spellFacts, totalCost } from './payment-context.mjs';
import { magicIdentity } from './identity.mjs';
import { mulliganLines, openingManaLines } from './opening-mana.mjs';
import { requestKind } from './request-kind.mjs';
import { graveyardCast, spellText } from './action-kinds.mjs';
import { dividedLines, fetchColorLines, landSacrificeLines } from './land-facts.mjs';
import { manaValueTargetNote, manaValueTargets, modeChoice, ownTargetsLine, printedModes } from './mode-choice.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROMPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'prompts');

/** The table's environment version: bump it whenever the primer, the rendering, the legality
 * checks or the fallbacks change. Games are only ever compared within one version.
 *   1  2026-12-12: quoted-id choices, priority stops classified by action type, damage splits.
 *   2  2026-12-13: whose spell is on the stack ("yours" / the Mage's, and what it targets), the target question
 *      names his own spell, and yes/no questions say what each answer does. In version 1 he aimed his own burn at
 *      himself in 99 of 138 targets, reading "Stack: Shock" as a spell coming at him. Target order is XMage's.
 *      A permanent in a target list says whose it is ("your permanent" / "Mage's permanent").
 *      A spell's later steps (mode, targets, kicker) open with why he started casting it (play.mjs castingLine).
 *      Baseline is gone; Planning is the first rung.
 *   3  2026-12-13: prominent Life line at the top, compact land lines (no mana-ability rules clutter), and a
 *      Recent turns recap on decisions so life totals and recent plays are immediately visible.
 *  10 / 11  2026-12-15 (Commander 10, the legacy table 11, so no number is shared): a battlefield land XMage doesn't
 *      flag (Command Tower, Guildgate) is recognized from the card catalog, so MANA AVAILABLE counts it (Steve was shown
 *      2 mana with 3); a spell on the stack shows its rules text (no model could read Pact of the Serpent's target
 *      clause); recent turns keep one line per event (they had run together). Found by decision replays.
 *  12      2026-12-15 (both tables; Commander skips 11 so no number is shared): each recalled memory starts with its id
 *      ([m96]) and a reply may list the ones he relied on ("lessons"), for the memory inspector.
 *  13      2026-12-15 (Commander only): a task may wait on others ("after"), shown in the ledger as "| after task1",
 *      and the shadow scheduler records which tasks were ready at each decision (recorded only; not in his prompt).
 *  14      2026-12-15 (Commander only, M-17): domain knowledge is recalled situated, like memory: gated by decision type
 *      and scored on decision fit, objectives, conditions checked against the board, the archetype his strategy
 *      describes, standing and evidence. A recalled deck memory that is an example of a recalled principle is shown
 *      under it ("Your example with this deck: [m96] …") instead of in RECALLED LESSONS.
 *  15      2026-12-15 (Commander only): the first live game on 14 (2026-12-15_21-10-48_knowledge) showed two phrase
 *      mistakes: the objective "Control ten creatures" made an elf swarm read as a control deck, and "helps reach those
 *      spells" read as the opponent being at low life, and "the opponent cannot profitably block" read as Steve facing an
 *      attack. The archetype now comes from the strategy first, and the three patterns are narrower.
 *  16      2026-12-15 (Commander only): track records (M-14). Recall's track-record factor reads Brad's ratings and the
 *      record check (it scored every memory 0.5 before); a model's "did he follow it?" verdicts don't count and no game
 *      is judged after it ends (Brad: "that's theater"). A deck belief from a game reads "From your games with this
 *      deck", not "While brewing … (untested)", and no lesson line shows "[followed in N games]".
 *  17      2026-12-16 (Commander only): opening-hand feasibility, procedure/entity recall lanes, and deferred T1 planning.
 *  18      2026-12-16 (Commander only): strict basic-land mana payment (mana_plan + auto_tap:false) preserved through Warden.
 *  19      2026-12-16 (Commander only): authoritative turn feasibility for planning (land-play availability, basic-land vs
 *      creature mana separation, raw opposing printed power), opponent_raw_lethal_pressure tag, pre-execution WireSteve
 *      policy compliance audit, and protected-mana-creature basic-land payment guidance.
 *  20 / 21 2026-12-16 (legacy / Commander): typed numeric replies and bounded recovery.
 *  22      2026-12-17 (the format pipeline, Modern and Commander; legacy Table stays 20): planning stops jamming and counts every land. In game 2026-12-17_15-26-42 the
 *      engine completed two objectives but left their plans open, and 51 planning answers were rolled back for it.
 *      A closed entry's open descendants now end with its outcome (completed stays completed, abandoned stays
 *      abandoned), a leftover orphan is closed before an answer is checked, and a failed planning call waits for a
 *      new turn or change. Feasibility reads each untapped land's mana from its rules text (Tron, duals, any-color)
 *      and what a legal land drop would add, and names colors no land makes.
 *  23      2026-12-17: a counter a card's own rules count (Chalice of the Void's X, Aether Vial's, Engineered Explosives')
 *      is shown even at 0. The bridge leaves out empty counters, so a Chalice for X = 0 showed no count at all. Land
 *      mana that can only be spent on some spells (Eldrazi Temple's {C}{C}) is named in feasibility, not counted.
 *  24      2026-12-17: knowledge goes only where it applies. Each deck has an archetype and themes; each game records
 *      the matchup (the opponent's actual labels and the ones disclosed to Steve, today the same) and opens every prompt
 *      with it. A lesson carries a scope (format, own and opponent archetypes and themes, deck, phases, decision types)
 *      checked before scoring; an unknown opponent passes only opponent-independent lessons; a lesson must clear a
 *      minimum score. Decisions are typed by what XMage asks (casting is priority, bottoming for a mulligan is the
 *      mulligan, modes, X values, targets and library picks have their own types). Deck-memory lessons are gated by
 *      the opponent archetype they were learned against. The library restarted empty (the Commander Elf lessons were
 *      retired, history kept).
 *  25      2026-12-17: the gameplay identity no longer says "a Commander player" (every Modern game read it); it is
 *      format-neutral, and the matchup line opens with the format ("This is a Modern game: two players, 20 life
 *      each."). The planning prompt's task example casts a <Card Name>, not a <Commander Name>. Situated knowledge
 *      recall records its situation on an empty library (record only).
 *  26 / 21 2026-12-17 (format games / legacy Table): show XMage's cast-from-exile options as casts.
 *  27 / 22 2026-12-17 (format games / legacy Table): each player's exile lists its cards with ids and rules, like the
 *      battlefield, instead of one line of names.
 *  28 / 23 2026-12-17: payment steps ("Choose which mana to produce from X", "Pay {B}…?") open with a PAYING block:
 *      the spell's cost, what is tapped for it, what is still owed, and which color choice strands the spell (paymentLines).
 *  29 / 24 2026-12-17: the planner contract, from 70 planning calls in four Jund games: strength has its own line and
 *      a kind put in strength is named as one; control takes "max" (at most, so max 0 is none) and "player": "opponent",
 *      and a name with a type counts by the name; a defend kind keeps creatures home to block.
 *  30 / 25 2026-12-17: a library search ("Select up to one Swamp or Mountain card") says which offered cards fit, or that
 *      none do; a pick that doesn't fit is refused before XMage sees it (searchFit).
 *  31 / 26 2026-12-17: exiled cards and cast-from-exile options show the catalog's mana cost when XMage sends none, and an
 *      X announcement says what each point of X costs, the mana he can see, and the most X can be (xCostLines).
 *  32 / 27 2026-12-17: an activate option lists the abilities it can use now, in full ("Shadowspear (activate: Equip {2}
 *      · {1}: …)"), instead of "(activate)"; XMage's cut-off ability text is completed from the card's rules.
 *  33 / 27 2026-12-17 (the legacy Table runs no scheduler and is unchanged): a TASK TRACKER block shows where each task stands (ready with its choices, blocked, pursuing, and
 *      done only when the game confirmed it); ready is an option, not an order, policies still govern, and he may say
 *      why he deferred ("defer"). The exact lines are recorded for the Planner replay; totals.tasks keeps the numbers.
 *  34 / 27 2026-12-18: tasks can name the exact ability they use ("uses": card, id, ability) and are ready only when
 *      that ability on that copy is offered; taking one starts an execution attempt (attempts.mjs) whose follow-ups,
 *      divergence and result (never inferred from the stack emptying) are recorded and shown as in progress.
 *  35 / 27 2026-12-18: static facts worked out from the board (static-facts.mjs): "can't attack or block now: 6 of 7
 *      cards in exile", land types ("Hallowed Fountain (Plains Island)") and landwalk against his lands. A this-turn
 *      defend policy on a creature that can't block is refused unless it says its prerequisite; longer ones are rechecked
 *      at each combat window. No planning mid-cast. A new strategy needs a why; churn is counted, not punished.
 *  36 / 27 2026-12-18: a "pay life or enter tapped" question shows the land's mana, his other untapped lands, and which
 *      known spells only it makes castable (landEntryLines); payments are followed to his next untap (land-entries.mjs).
 *      Land payment is checked exactly, so a dual land is not spent on the wrong color.
 *  37 / 27 2026-12-18: card references in criteria keep their identity ("p10 Arid Mesa" becomes the instance p10 named
 *      Arid Mesa; a wrong or missing id or an unknown name is refused), and MANA AVAILABLE separates mana untapped lands
 *      make now from fetch activations, which are actions whose mana is not promised.
 *  38 / 27 2026-12-18: a "life" criterion (player, max or min); "count": 0 reads as "max": 0. A planning reply with a
 *      broken op keeps the ops that parse, and the retry quotes the broken op with the shape he likely meant and names an
 *      identical resubmission. Cast options name the card's other ways to be cast (suspend, evoke, spectacle, …).
 *  39 / 27 2026-12-18: planner ops are normalized before validation ("reason" or a closing op's sole "note" as "why",
 *      "update" as revise, "remove" as abandon, an unambiguous "op": "task" as establishing a task), with the original,
 *      reading and outcome recorded; conflicts and ambiguity are refused with what to send. A bare id names its card,
 *      a close the same answer already made by cascade is a no-op, and duplicate active tasks are flagged.
 *  40 / 27 2026-12-18: an "id" on an establish is a label for that reply; later "for", "id", "after" and "bind" in the
 *      reply resolve to what it became, a refused establish never falls through to an older entry, and "after" a card
 *      id names the one task in the same plan that uses that card. Every resolution is recorded.
 *  41 / 27 2026-12-18: no op field is silently dropped: reads are tracked and an op that applied with an unread field is
 *      rolled back and refused, naming it; criteria have a schema per kind. "requirements", "<type>_id" and a type-less
 *      establish with a typed id are read where unambiguous. The prompt no longer advertises "Next free ids"; a guessed
 *      id after a refused establish of its type is refused. Parent refusals list the open entries.
 *  42 / 27 2026-12-18: the planning prompt's establish examples are one labelled chain (they taught "for": "objective1"
 *      for a new entry), and its policy example is valid. "source" is "sources" when every item is a source id, and a
 *      knowledge id must start k<digit> or k_.
 *  43 / 27 2026-12-18: the planning prompt has no example ops, ids or labels at all, only field descriptions and the
 *      allowed values; the models copied example content (GPT "Control two creatures" 63 times) and form.
 *  44 / 27 2026-12-18: the prompt says "criteria" is a list of objects with "kind", and shows operation and criterion
 *      shapes made only of <slots>; a slot copied as written is refused. Criteria keyed by kind ({"life": {...}},
 *      {"cast": "p14"}) or a single criterion object are read; criteria refusals say what came in and what's taken.
 *  45 / 28 2026-12-18: a card with another way to cast it (suspend, evoke, ...) says which of its costs his untapped
 *      lands pay; a suspend card he chose that lands in his exile is recorded as suspended, not cast, and his exile
 *      marks it as coming off at his next upkeep (inferred); the ending the bridge's exit hid is read from its log.
 *  46 / 29 2026-12-18: a zone_count criterion counts a player's graveyard or exile (optionally one card name); XMage's
 *      alternative-cost question says which cost his lands pay, and what XMage did with the pick is recorded; removal
 *      written without "player" is told to add it; objectives naming a zone with no zone criterion get an advisory.
 *  47 / 30 2026-12-18: a flashback (jump-start, escape, retrace) option is a cast from the graveyard with the spell's
 *      own text, not "activate: Flashback sacrifice a Mountain" (Steven held four Lava Darts through 103 offers, "no
 *      targets"); an offered land play says the drop is unused this turn and which hold policies cover it; a dredge
 *      question says the card goes to hand; hold policies take "actions" (play_land, cast, activate, spend_mana).
 *  48 / 31 2026-12-18: a triggered or activated ability on the stack is drawn as the card's ability with its own text
 *      (Arclight Phoenix's return trigger read as the Phoenix, and Steve cast Fatal Push at it 11 times); a spell he
 *      started and passed inside is told back at the next priority stop with what was offered; a hold without
 *      "actions" defaults by card type (lands play_land, spells cast/activate).
 *  49 / 32 2026-12-19: strict payment (mana_plan + auto_tap:false) takes any untapped source by its mana abilities,
 *      not only basic lands (decision #24 of 2026-12-19_17-14-13 tapped Sea Gate Wreckage + Wastes for Mind Stone and
 *      was refused as non-basic); mana beyond the cost is accepted and stays in the pool; a refusal says whether the
 *      plan is not legal or legal but not supported by strict payment yet, and lists the sources it can use.
 *  50 / 32 2026-12-19: a "choose one or more" spell's mode loop says how many modes are chosen and which, that "Done"
 *      casts with them, which modes no one can target, and which only hit his own permanents; XMage's stray label
 *      numbers ("3. Destroy target enchantment.") are dropped. A required target that is only his own says passing
 *      cancels the spell. (2026-12-19_23-17-34, decisions 130-143: Casualties of War picked the creature mode, read it
 *      as missing, added every other mode, refused to destroy his own Food Token and cancelled the spell three times.)
 *  51  The bridge's per-turn cap (25 interactions, then its default answer) is replaced by a loop guard that answers
 *      only a prompt that keeps returning with nothing changed. Every answer the bridge gives for him reaches his next
 *      prompt as "=== THE BRIDGE ACTED FOR YOU ===", framed as a change to his game (bridge-interventions.mjs); a
 *      guard out of recovery ends the game 'stalled' with no winner. (2026-12-19_23-42-03: the cap declared no
 *      attackers on two of his Eldrazi turns, and nothing in his record said so.)
 *  52  The planner sees what the executor learned and is told the strategy outlives this turn's mana. Every board
 *      shows each commander's rules, other faces, zone, casts so far and next cost with tax, and whether it is
 *      castable now; the mulligan shows his. Planning prompts add "=== WHAT YOUR MOVES DID ===" (his reasoning beside
 *      the runtime's observed before/after, planner-digest.mjs) and, when one fired, "=== WHY THIS REVIEW ===": a new
 *      trigger, strategic_opportunity, for a commander entering or leaving, a Station/level/graveyard threshold met,
 *      an interacting permanent entering, or a move of his that used cards his strategy doesn't name
 *      (strategic-opportunity.mjs). Policy mode is filtered and Rules on the Table on by default. (2026-12-20_01-33-36:
 *      the turn-1 strategy never saw Hearthhull's text, his engine moves on turn 7 reached the planner as bare
 *      events, and the strategy named the engine only on turn 10.)
 *  55  Activation transactions: a repeat activation at the same card is held while the first is on the stack, and
 *      PENDING ACTIVATIONS says which returns are on their way (activation-transactions.mjs).
 *  56  Fixes from the harness audit of eight Commander games (notes/harness-audit-2026-12-20.md). Strict payment
 *      takes a multi-ability land where exactly one ability pays a colored pip still unpaid at its turn, and every
 *      payment refusal names a plan that works or says to leave mana_plan out. A block onto a flyer or shadow
 *      creature is refused before the bridge, and the attackers line says "(flying)". A block XMage refuses anyway
 *      is not retried (its step is gone): the decision records block_not_declared and his next prompt says so.
 *      Replies with backslash-escaped quotes or a "why" left open before the next key are repaired and the repair is
 *      recorded; a broken op's hint names the real problem. A task's purpose, payment, trigger or timing clause no
 *      longer counts as a second action. A policy revise that leaves "cards" out drops cards that left and records
 *      them as dropped_cards.
 *  57  Temporal objectives (Brad: "A currently satisfied condition is not necessarily a completed objective"). An
 *      objective's "mode" is achieve (default), maintain, until or verify, with "until" one of end_of_combat,
 *      end_of_opponent_combat, end_of_turn, my_next_turn, opponent_next_turn, read from the observation stream's turn
 *      structure (plans.mjs temporalSpec, temporalEvent). Maintain and until fail on a criterion read as not holding,
 *      never on one that can't be read; the ledger shows "keep true until …" or "check at …".
 *  58  Deck design intent and strategy assumptions (Brad, 2026-12-20). Brew beliefs in design, game_plan and threats
 *      from the pinned deck memory reach the planner when it forms or reconsiders a strategy (design-intent.mjs);
 *      beliefs from play still never do. A strategy names up to three "assumptions" (text, optional criteria);
 *      a contradicted one raises a strategy-scope flag and a strategy_reconsideration call, never a close. The
 *      starter interview asks what the deck leaves out and why, filed as category design.
 *  59–62 are in docs/MAGIC.md and the handoff (Codex, 2026-12-21).
 *  63  Four-player Commander (Brad, 2026-12-21). A pod seats Steve and three XMage bots (Commander Free For All); the
 *      matchup names every opponent; a player who lost stays on the board marked OUT OF THE GAME (has_left from the
 *      bridge, or no life); an elimination calls a pod_changed re-plan with a THE TABLE block; "player": "opponent" in a
 *      criterion means any one opponent still in, judged seat by seat, and "opponent": "<name>" aims at one; he wins
 *      only as the last player standing, and the record keeps the eliminations and his placement. Duels unchanged.
 *  64  The planner reads an op written as a key, {"keep": {"id": ...}} or {"keep": "task1", ...}, as {"op": "keep",
 *      "id": ...}. Gemma 12B wrote those in the first four-player game; 74 of its 79 refused ops now read.
 *  65  The table made plain (Brad, 2026-12-21, from 2026-12-21_22-03-20): his side first under a divider and every
 *      opponent permanent tagged with its controller; identical permanents grouped; sickness says what it stops;
 *      "All attack" names its creatures and the creatures that can't attack say why; combat damage in the history
 *      names the attacker with a total; a TABLE AT A GLANCE line per player, whose attacks hit whom; choosing whom
 *      to attack gets the history; the planner sees at least a whole round with the right round note; rules text
 *      without HTML entities; a pod matchup names commanders, not "unknown archetype". Spell target picks get the glance.
 *  66  The planner anchored (Brad, 2026-12-21, from 2026-12-21_22-33-51, where a task tapped his only blocker for
 *      Hearthhull's Station at 15 life): a table read per opponent kept apart from the facts ("assess" threat,
 *      "intend" attack/disrupt/avoid/ignore); PRESSURE estimates immediate danger and rounds left, shown to the
 *      planner and with decisions, and names work and abilities that spend his blockers; the executor may defer a
 *      planned action with "survival"; keep only answers a flag (otherwise a no-op); every hold has a release
 *      ({"mana": N} or tags) and a card already held can't be held twice.
 *  67  Holds that end (Brad, 2026-12-21, from 2026-12-21_23-34-54): a hold made on cards in hand is closed by the engine
 *      once none is in hand (Binding the Old Gods was cast and its hold kept through the flag, active on a saga);
 *      a release naming its own "when" tag is refused, since the hold would let go the moment it applied.
 *  68  Targeted planner repair (Brad, 2026-12-21; Gemma 12B: 64% of ops valid first time, 33% of replies, 546 valid
 *      ops thrown away by whole retries): a Commander first reply's valid ops are staged and only the refused ops
 *      (with ops hanging off them, as a group) go back; accepted ops are frozen, and a repair that would change one
 *      escalates to a whole retry from the original ledger; each committed op records its source.
 *  69  A cost is not a target (Brad, 2026-12-21, from 2026-12-21_23-34-54, which stalled): a creature picked to pay a
 *      mana ability's "tap an untapped creature you control" cost reads as that cost, not as a target of the spell
 *      being paid for, and a prompt he has passed twice in a row and got straight back says passing isn't ending it.
 *  70  Combat in context (Brad, 2026-12-22, from 2026-12-22_00-06-58 #48-#49): whom to attack names the attackers he
 *      already declared and that not attacking is no longer an option; both combat prompts list his table-read
 *      intents; RECENT TURNS drops step headers with nothing under them and merges repeated ones.
 *  71  The hand and the read, plainly (Brad, 2026-12-22, from 2026-12-22_00-06-58, a one-land keep): the mulligan
 *      prompt opens with the hand's land count, what fewer than 3 means, and that a free mulligan keeps all 7; a
 *      nonbasic land's own "{T}: Add …" counts as first-drop mana; the planner is asked the pop-out's belief and
 *      staleness checks ("You rated X a low threat, but their attacks dealt you the most…") and answers with a fresh
 *      assess.
 *  72  Becoming a copy (Brad, 2026-12-22, from 2026-12-22_00-20-39 #162-#196, Mirage Mirror): an ability that makes
 *      its own permanent "become a copy" says it changes that permanent and makes nothing new; its target pick says
 *      the same; copy activations already on the stack are counted by target, since only the last to resolve counts.
 *  73  A sweep counts both sides (Brad, 2026-12-22, from 2026-12-22_00-37-24 #375, Perilous Vault): a spell or
 *      ability that exiles, destroys or returns all or each permanent of a type lists how many of his it hits, the
 *      biggest first, and each live opponent's count; one limited to opponents' permanents says nothing.
 *  74  Two fixes from 2026-12-22_00-37-24 (Brad, 2026-12-22): the repeated-pass note counts only a non-priority prompt
 *      back in the same step with the same stack (it fired through a whole opponent's turn, and at #430 he grew
 *      Y'shtola with Tyrite Sanctum after it); and attackers declared as {"attackers": "p6,p156"} reach the
 *      whom-to-attack line, which never fired in that game.
 *  75  What each answer does, from the overnight Abzan Armor batch (Brad, 2026-12-22): the command-zone question
 *      states the recast cost and tax and that a graveyard commander can't be cast; a keep-total-power sweep
 *      (Slaughter the Strong) counts every player's creatures, and its keep-pick says unpicked creatures are
 *      sacrificed; a choose-a-number sweep (Expel the Interlopers) lists each range's victims on every side; a spell
 *      payable only through a filter land's "{1}, {T}: Add …" says the harness can't pay that way yet.
 *  76  Mulligans (Brad, 2026-12-23, from the overnight Abzan Armor batch: four games kept 2 to 4 cards): a MULLIGAN
 *      section states the hand he holds, the hand a mulligan leaves, and the cost, and that the first one is free; the
 *      opening hand's mana is played forward by turn (rocks, mana creatures, lands that enter tapped, Signet taxes),
 *      guaranteed or conditional, instead of the first land drop alone (opening-mana.mjs).
 * 77 — the keep-or-mulligan question recalls no lessons (Brad, 2026-12-23): in the four-way replay the harness alone was right
 *      on 93/96 clear calls on Gemma and 95/96 on Terra, and every belief set lowered both. Bottoming cards still recalls.
 * 78 — combat as facts in every game (Brad, 2026-12-23, from decision 302 of 2026-12-23_15-19-45: Felothar 0/5 chump-blocked
 *      a 5/6, "toughness 5 is enough"). The block estimate now runs in four-player games: per block, damage taken, life
 *      left, what each creature takes and whether it dies, by toughness where a permanent says so, first and double
 *      strike, trample, deathtouch, lifelink, marked damage; anything else is named as not modelled; a dying commander
 *      says its tax. What is asked comes from XMage's request structure (request-kind.mjs): blocks no longer carry the
 *      required-spell-target warning, a "mana value" target is no longer a mana decision. The commander line's tax after a
 *      return is {2} per earlier cast (it said {2} more). Each table read shows what moved since it was written, and a
 *      big move (power, life, a player out) triggers one re-read.
 * 79 — keep-picks and two-button questions (Brad, 2026-12-23: Slaughter the Strong lost his board in 5 of 5 casts). The
 *      bridge now sends XMage's own yes/no button labels and second line ("Creature selection": yes = End the selection,
 *      no = Continue), and the prompt shows them. A keep-pick states every creature's power and whether all fit, marks
 *      what is kept (picking one again un-picks it), and takes one answer, {"keep": [...]}: the table sends the picks one
 *      at a time, finishes, and ends the selection.
 * 80 — prompts for a small model (Brad, 2026-12-23, from the Jund gauntlet: 77 main-phase passes with a castable spell, 21
 *      of them "one untapped land, no mana"). Replies write "why" (1-3 sentences) before "choice", and planning writes
 *      "think" before "ops". Every cast option says whether his lands pay it, and MANA AVAILABLE names what each untapped
 *      land makes. The DECISION block sits right above the legal choices, without its "Life:" line. RULES explains only
 *      keywords on the battlefield, the stack and the choices; the sequencing how-to shows only while a line is set
 *      (never used in 2,954 showings); the sideboard only when a card reaches outside the game. Opening hands and
 *      mulligans no longer read as turn-1 draws. The planning prompt uses the same section headers, and its four
 *      longest rules are bullets.
 * 81 — the dash loop (2026-12-23, from the harness report on game 2026-12-23_22-39-11). A choose-choice question never
 *      offers a pass: the bridge needs an index or text, and Ragavan's "choose an alternative cost" turned each "no" into
 *      a refused pass, 26 times over 13 decisions. Pay notes count mana already floating in the pool: with {R}x6 floating
 *      and every land tapped, both costs had said "missing {R}".
 * 82 — the harness report's environment-80 tickets (2026-12-23). Read as meant instead of refused: three JSON slips
 *      (an unclosed key quote, two ops run together, a bare criterion kind), "for" written as the type word with one
 *      such parent open, a "keep" after a revise in the same reply, an "id" on assess or intend, a control criterion
 *      with no type when its text names one, a card id with its name misspelled, and a policy "bind" written as an
 *      object. A plan or task repeating an open sibling is refused by naming it; the plan limit lists what is open and
 *      the abandon op. An illegal choice says whether it was a plan entry, a card with nothing offered, or a legal id
 *      inside a longer answer. Gemma's recorded first-try planning replies: 7 of 13 refused calls now go through.
 * 83 — one payment context (Brad, 2026-12-23, from Wastescape Battlemage in game 2026-12-24_01-09-18: three kicked casts
 *      cancelled, then the card was never offered again). Every payment decision shows what he is casting (type line,
 *      colors), the cost so far (printed or alternative, plus each additional cost he said yes to, multikicker counted
 *      per yes), what is paid and owed, which sources can legally pay for this spell and which can't (spend
 *      restrictions judged against the spell, a land's chosen creature type included), and whether each answer keeps a
 *      payable path. A yes to an additional cost that strands the spell is refused. "Choose a creature type" says what
 *      the type is for, counts his deck's creature types, and takes any type as {"text": "..."}. */
// Environment 84 / legacy 39: live planner parent IDs, legal-choice grounding and unique blocker assignments.
// Environment 85: the payment gaps from the environment-83 harness report (Eldrazi batch, 2026-12-23; 5 bridge
// "no mana source" cancels in 3 games). Identical same-name lands (two Unclaimed Territories) stand for each other when
// one is tapped; "one mana of any color" paid into a cost with no matching pip counts as generic; a cost modifier whose
// text excludes the spell (It That Heralds the End's "mana value 7 or greater" against a two-drop) no longer makes every
// mode "unverified"; for an X spell that threshold is checked against the X announced; an X spell's mana is judged
// against the spell. With the verdicts known, the existing refusals fire: tapping both Territories for colored mana a
// {1}{C} Battlemage can't use, X = 2 on Kozilek's Command and X = 1 on Chalice with too few lands.
export const TABLE_ENV_VERSION = 40;
// ENV_VERSION is every format game's environment (Modern and Commander share it; Brad moved to Modern on 2026-12-17
// for 2-player balance). It was COMMANDER_TABLE_ENV_VERSION, and the history above says "Commander only" for the
// versions from before the move. TABLE_ENV_VERSION is the legacy Table's.
// Environment 86: summarize unresolved fixed damage by target during targeting.
// Environment 87: each cast line judges restricted mana against its own card (Brad, 2026-12-23, game 2026-12-24_02-19-19:
// Cavern of Souls and Secluded Courtyard on Eldrazi read as {C} only, so three Eldrazi Linebreakers {1}{C}{R} said
// "missing {R}" and he passed for three turns). Without a card, restricted mana reads "maybe payable", never missing,
// and the untapped-lands line names it.
// Environment 88: two reply shapes from the environment-87 harness report read as meant: an answer written as JSON
// inside "choice" (a trample assignment refused twice, then forced) and "blockers": "no" with "choice": "no".
// Environment 89: cast lines count what the bridge taps (Brad's environment-88 matrix, 2026-12-24): Gemstone Mine and
// Horizon Canopy are read, mana creatures and rocks count, and an unread source reads "maybe". 110 of the 118 "not
// payable" lines on record were wrong. An activation that adds nothing or needs its own source tapped says so. Each
// blocker says what it can block, and the planner reads the slips whose meaning is fixed (plans.mjs, environment 89).
// Environment 90: the environment-89 harness report (2026-12-24, 11 games). A cast or activation whose removal needs a
// creature says when no opponent has one; a revealed hand says whose it is; the attack prompt shows how to attack with
// some of them, and ids listed in "choice" are read as attackers; a "why" left open whose object closes before
// "choice" is read; refusing an unoffered target no longer says the card "can't be played or paid" (target-facts.mjs).
// Environment 91: the environment-90 harness report (2026-12-25, 82 games). The bridge works out a whole payment before
// tapping and answers the land and color questions itself (ManaPaymentSolver; 40 of 40 lost spells were payable). A card
// that can be cast or cycled says both (hand-choices.mjs). An activation that can't be paid or adds nothing is refused,
// and priority with nothing else is passed: he read the warning and picked it anyway 26 times. The planner reads
// "end_of_opponent_turn", "survive the opponent's next turn" and a few more slips (plans.mjs).
// Environment 92: land facts from the six lost Dredge games (land-facts.mjs). A cost that sacrifices a land says how many
// he has left, a fetch says which colors each land makes and which his hand still needs, and a divided spell with all of
// its damage assigned is finished for him: he was asked the same finished question 8 times (2026-12-25_03-23-39 #78-85).
// Environment 93 (Brad, 2026-12-25): the planner's layers each answer one question. Strategy: how do I win. Objective: what
// should the board look like (make or keep true). Sequence: what do I do, in order. Policy: what rule holds for now.
// Sequences replace plans and tasks (steps.mjs, sequences.mjs): each step is a transaction judged by the game's own
// receipt, a failed or unclear one returns to the planner, failures outlive every replan, and finishing a sequence never
// completes its objective. He plans in his own main phase. Holds end after 3 rounds unless kept (plans.mjs).
// Environment 94: from six games on 93 (three matchups, Gemma then GPT). The X question for "unless its controller pays
// {X}" says X is the other player's bill, that 0 does nothing, and how much mana they have open. One attack declaration
// settles every attack step in a row; only the first was, so finished attacks read as missed. A fetchland's
// ability named in his own words is still that ability. A mana plan may cover a kicker, and auto-tap finishes it. A broken
// strategy assumption is raised once, not again after every revise (122 of 143 reconsiderations in 88 games were repeats).
// Environment 95: the environment-94 harness report (2026-12-25, 12 games; line-facts.mjs). A life payment that would lose
// the game is refused, and so is a redirect with no target to change (Spellskite, 6 activations, 2 life each, dead at 2).
// An attack with everything that wins through every block says so, as does a creature whose copies untap it (Splinter
// Twin on Deceiver Exarch, missed three times). X = 0 says when it does nothing, and convoke no longer hides the most X
// can be with no creature to tap. A dual fetched for "Forest" is that step done, and Blood Moon's lands aren't fetches.
// Environment 96: obligations (obligations.mjs, Brad's design 2026-12-26). What an action now makes him owe later is
// written down by the runtime, priced with everything else due then, and shown above his plans. A cast that makes a fatal
// debt he provably can't pay is refused unless an attack on the board already wins. Steve lost 12 of 128 games to
// Summoner's Pact on environment 95.
// Environment 97: "choose a card name" lists the opponent's deck instead of all 31,683 cards (card-names.mjs), and a
// block written in "choice" or "blocker" counts. In the overnight batch nine good blocks were refused twice and lost.
// Environment 98: loop accounting (loops.mjs, Brad's design 2026-12-26). What each lap of a repeated ability costs and
// gives, wins worked out from the board at every prompt, drains sent back to the planner, and one question before a
// combo piece is sacrificed.
// Environment 99: improvise. The bridge taps his artifacts for it (it never had: Kappa Cannoneer cancelled 4 of 4), and
// the cast line counts them. While he owes a Pact, a search says which cards leave him able to pay and refuses the ones
// that don't, and "put a land from your hand" counts only with a land in his hand.
// Environment 100: convoke and delve, the same bridge gap. The cast line, the plan check and the most X can be all count
// the creatures or graveyard cards the bridge will use, and say what that costs him (no blockers, an emptier graveyard).
// Environment 101: Mox Amber's and Mox Opal's mana is read from his board, so a spell or ability one mana short says so
// instead of "maybe payable" (Kappa Cannoneer twice in 2026-12-26_18-11-19, Urza's Saga's token once in 18-04-37).
// Environment 102: a Pact on an opponent's turn no longer counts a land drop or sorcery-speed cards he can't use before his
// upkeep (lost at 20 life, 2026-12-26_18-37-48), and another permanent's affinity no longer makes his X unverified.
// Environment 103: "yes" to a bill that loses the game unpaid (a Pact) is always sent to XMage, whatever his visible mana
// adds up to. Brad's rule: weigh what a guard takes away; this one could only hurt him.
// Environment 104: a mana plan he can't use no longer costs him the spell. A land with two plain mana abilities pays generic
// in a plan, and a payable cast whose plan strict payment can't carry goes to auto-tap, recorded and told to him (GPT,
// run d96cc3d4: 42 refusals, seven decisions lost).
// Environment 105: four wrong facts from Claude's first game in Steve's seat (2026-12-27_16-00-05). The planner's cost list
// takes affinity off (Emry read "not payable" while [playable]). A sweep whose mana value is known lists what it really
// hits (Engineered Explosives named Kappa Cannoneer). Fetchlands and Urza's Saga count as mana in an opening hand. An
// attack isn't done until whom it attacks is answered. No play is refused or added.
// Environment 106: what Claude and Codex found in game 2 (2026-12-27_16-30-43), with a bridge change. A kept mana plan
// answers only for the source it tapped, so a mode or ability is always asked. A warp card in exile counts as a spell in
// the planner's costs and the pay-life-or-tapped question. Casting a card whose ability is the sweep says casting it
// destroys nothing. Sunburst is named while paying, a Vehicle shows its crewed size, and a revealed hand is shown whole.
// Environment 107: what Claude found over three games against Codex (match c7513965, 2026-12-29), with a bridge change. A name
// with a comma can attack in a sequence, and a refused sequence says so at the next decision. A mana plan names the color
// of a two-color land or a Mox Opal. "no" while paying offers the card once more, and "no" to which mana a land makes is
// refused, because it only looped. "yes" ends an attack. The lethal line lets a hasty attacker come first when one removal
// spell would stop the win. A card only he looked at is shown (Mishra's Bauble), Drones block only fliers, the legend rule
// says the pick stays, and a card with one thing to do isn't asked about.
// Environment 108: what Claude and Codex found in match 5b9bb043 (2026-12-29); no bridge change. Attackers named together all
// attack when each is asked whom it attacks. Counters on a player (energy, poison) are shown for every seat. A card's
// condition says [yes] or [no]. "Has haste" is said only of a creature that has it.
// Environment 109: from the night bench (2026-12-30), with an XMage and a bridge change. The questions while paying a Pact or a
// tax say what is being paid, and mana that can't pay it isn't put to him when only one ability can. Sunken Citadel's chosen
// color is read. Extra quotes around an answer, and a land's color written as its own plan entry, are taken off instead of
// refused. XMage counts a loaded Ugin's Labyrinth as two, and Eldrazi Temple's second mana only for colorless Eldrazi.
// Environment 110: what Claude and Codex found in their brew match (2026-12-30), with a bridge change. A spell with a free
// way to be cast (Solitude's evoke, Force of Negation) says so and names the cards that can pay for it; it read only "not
// payable". Two permanents of one name say which one an ability or question is about. A question with one possible answer
// isn't asked: the ability he just chose, or the only cost his mana can pay. An Aether Vial with no counters has 0, and a
// creature that can't block isn't called a blocker. XMage's text codes are decoded everywhere. The bridge no longer offers
// half of a two-part card beside the whole card, and names a target token that has left.
// Environment 111: every seat is stopped at an opponent's end step, with a bridge change (Brad, 2026-12-30: he couldn't flash in
// Tishana's Tidebinder). XMage's default skips that step when the stack is empty. With nothing to play it is still passed for him.
// Environment 112: an activated ability's cost can be paid with named lands, like a spell's (Brad against Claude, 2026-12-30:
// Formidable Speaker's {1} took Sunken Citadel instead of a Forest, one mana short of Primeval Titan). A payment named on
// something that costs no mana is dropped instead of refused.
// Environment 113: the "whom to attack" question carries the reason given for the attack, and with several opponents the attack
// question asks for the player by name (Brad, table bb07, 2026-12-30). Command Tower and Arcane Signet are read, with a bridge
// change that also lets auto-tap plan with them.
// Environment 114, from the third pod (2026-12-30_22-21-54): an attacker with menace isn't offered to a lone blocker. A bridge
// change leaves out attackers going at somebody else and lists the creature types in play; an engine change counts Hazel of the
// Rootbloom's token mana as castable.
// Environment 115: at a shared table, the prompts carry what the players said out loud, and a decision may answer with "say"
// and a private "intent" (table-voice.mjs). Duels and solo games read exactly as before.
// Environment 116, from the first pod with table talk (2026-12-31_16-29-14): a call to talk names each player's permanents (GPT
// had agreed its own Sandwurm Convergence was the table's problem), and a blocker isn't offered creatures with landwalk it can't
// stop, or one that "can't block and can't be blocked".
// Environment 117, from the first duel over MCP (2026-12-31_18-19-44): Blood Artist was offered as a blocker for Mirran Crusader,
// which has protection from black. Protection from a color is read against the blocker's colors.
// Environment 118, from Claude Code against Claude on the web (2026-12-31_18-39-04): a keyword ability's cost isn't counted again
// from its reminder text (level up), "auto_tap": true alone is no payment request, and a plan refused as "legal, but not
// supported" can be followed by the cast without a plan, as the refusal advises.
// Environment 119 (2026-12-31): a player whose memory is on is told, with every question, what it remembers about the others
// (player-memory.mjs). With memory off, every prompt is what it was in 118.
// Environment 120, from the best of three between Claude Code and Claude on the web (2026-12-31_21-09-15): a spell the game
// cancelled is told at the next question he gets, planning included, and not only if the very next window asks him something.
// Environment 121 (2026-12-31, Brad): a player holds up to 100 notes about the others, tends them itself after a game, and
// something said or done can bring one back while playing (player-memory.mjs). A duel's seats can say what they meant, too.
// Environment 122 (2026-12-31, Brad): deck memory, brew notes and the shared Magic principles are retired (D-058). No prompt
// carries lessons from earlier games, and an investigation can no longer ask for them. What players remember about each other stays.
// Environment 123 (2026-12-31, Brad): an outside agent is told once a round to search its own memory of the others, and a model
// that has notes on them is told to use them. A model without notes reads what it read in 122.
// Environment 124 (2026-12-31, Brad): at a Commander table each player keeps a Beef Ledger, how it stands with every other
// player, read with every question and while talking (beef-ledger.mjs). With it off, every prompt is what it was in 123.
// Environment 125 (2026-12-31, Brad), from the first Beef Ledger pod: a beef can be squashed, a player is told when its ledger has
// fallen behind the game, and deals are a handshake with a cap: one lap, one at a time, no two in a row (table-pacts.mjs).
// Environment 126 (2027-01-01, Brad): whoever deals a table and doesn't play is its DM. They can talk, and the players can keep them in
// their Beef Ledgers and remember them.
// Environment 127 (2027-01-01, Brad): plain words will do for deals and the Beef Ledger (plain-words.mjs). An offer is answered yes or
// no, a ledger entry may point to nothing, and what the game saw is kept beside what its player thinks.
// Environment 128 (2027-01-01, Brad's first game at the table): a waiting agent is told plays and talk as they come, a person keeps a
// Beef Ledger too, and mana can be made by hand from a person's chair.
// Environment 129 (2027-01-01, the bug reports page): agents can make mana by hand ("tap:p12", "tap p12"), a direct agent's menu has one
// number a row with Cancel as a word and is told when it cancelled its own spell, and decayed and shadow-only blockers are read.
// Environment 130 (2027-01-02, four Craigs): naming a creature that is already kept finishes a Slaughter the Strong pick. It was counted
// twice and then un-picked, so CraigFour answered eight times and lost Queen Marchesa.
export const ENV_VERSION = 130;

/** The ablation ladder. Each rung adds one capability over the one before. */
// Baseline (no ledger, each decision alone) was the first rung until 2026-12-13; Brad dropped it: a Steve who
// can't hold an intent from one decision to the next isn't worth measuring or coaching. Its games stay on disk.
export const MODES = ['planning', 'memory', 'knowledge'];
export const BUILT_MODES = new Set(['planning', 'memory', 'knowledge']);
/** Rungs that keep a goal and plan ledger: Planning and every rung above it. */
export const PLANNING_MODES = new Set(['planning', 'memory', 'knowledge']);
// "memory" and "knowledge" once added recalled lessons (retired in environment 122) and now play like "planning". Games are
// still dealt as "knowledge", because every folder, stat and link of the last month is filed under that name.

const readPrompt = (name) => fs.readFileSync(path.join(PROMPTS, name), 'utf8').trim();
const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);
let cachedModules = null;
function loadDecisionModules() {
  if (!cachedModules) {
    cachedModules = JSON.parse(fs.readFileSync(path.join(PROMPTS, 'decision-modules.json'), 'utf8'));
  }
  return cachedModules;
}

export function pinCommanderPrompts({ sequences = false } = {}) {
  const library = structuredClone(loadDecisionModules());
  for (const module of Object.values(library.modules)) {
    if (!module.fromFile) continue;
    const text = readPrompt(module.fromFile);
    delete module.fromFile;
    module.standardText = module.commanderText = text;
  }
  return { library, system: systemPrompt('knowledge', { commander: true, sequences }),
    planning: planningSystemPrompt('knowledge', { commander: true, sequences }) };
}

/** The decision primer: the table primer plus the section on the ledger. */
export function primer() {
  return readPrompt('primer.md');
}

/** The decision system prompt for a rung. */
export function systemPrompt(mode, { commander = false, sequences = false } = {}) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode '${mode}' (one of ${MODES.join(', ')})`);
  if (!BUILT_MODES.has(mode)) throw new Error(`mode '${mode}' isn't built yet; only ${[...BUILT_MODES].join(', ')} so far`);
  const instructions = commander ? magicIdentity('gameplay') + '\n\n' + primer().replace(/\r\n/g, '\n').split('\n\n').slice(1).join('\n\n')
    .replace(/- Mulligan questions:[^\n]+/u, '- At a mulligan prompt, follow the stated hand size and cost. Yes requests the mulligan offered and no keeps the hand.') : primer();
  return `${instructions}\n\n${readPrompt(commander ? (sequences ? 'commander-decision-sequences.md' : 'commander-decision.md') : 'planning.md')}`;
}

/** Route a decision to composable instruction modules (structured fields first, message regex only as fallback). */
export function selectDecisionModules(p, { commander = false, planningOn = false, investigationOn = false } = {}) {
  const selected = [];
  const reasons = {};
  const add = (id, reason) => {
    if (!reasons[id]) {
      selected.push(id);
      reasons[id] = reason;
    }
  };

  add('core', 'constant core identity and JSON contract');
  if (commander) add('commander', 'commander format');
  if (planningOn) add('execution_contract', 'execution serves/depends_on contract');

  const at = String(p?.action_type || '').toUpperCase();
  const rt = String(p?.response_type || '').toLowerCase();
  const choices = p?.choices || [];
  const msg = String(p?.message || '').toLowerCase();
  const trivialChoice = rt === 'boolean' && !isPriority(p);
  if (investigationOn && !trivialChoice && at !== 'GAME_PLAY_MANA') {
    add('investigation_contract', 'active/hybrid investigation enabled');
  }
  const situation = [];
  const addSit = (id, reason) => {
    situation.push(id);
    add(id, reason);
  };

  if (at === 'GAME_MULLIGAN') addSit('mulligan', 'action_type=GAME_MULLIGAN');
  else if (requestKind(p).kind === 'mulligan') addSit('mulligan', `request kind: mulligan (${requestKind(p).source})`);

  if (at === 'GAME_DECLARE_BLOCKERS' || blockerChoices(p).length > 0) {
    addSit('declare_blockers', at === 'GAME_DECLARE_BLOCKERS' ? 'action_type=GAME_DECLARE_BLOCKERS' : 'blocker choice_type present');
  }
  if (at === 'GAME_DECLARE_ATTACKERS' || choices.some((c) => c.choice_type === 'attacker')) {
    addSit('declare_attackers', at === 'GAME_DECLARE_ATTACKERS' ? 'action_type=GAME_DECLARE_ATTACKERS' : 'attacker choice_type present');
  }
  if (at === 'GAME_PLAY_MANA') addSit('mana', 'action_type=GAME_PLAY_MANA');
  else if (requestKind(p).kind === 'mana_choice') addSit('mana', `request kind: mana_choice (${requestKind(p).source})`);

  if (rt === 'multi_amount' || at === 'GAME_GET_MULTI_AMOUNT') addSit('multi_amount', 'response_type=multi_amount');
  else if (rt === 'amount' || rt === 'number' || at === 'GAME_GET_AMOUNT') addSit('amount', `response_type=${rt || at}`);

  if (spellBeingTargeted(p) || choices.some((c) => c.target_type)) {
    addSit('target', 'target_type or spellBeingTargeted present');
  }
  if (isPriority(p)) addSit('priority', 'priority decision');
  if (rt === 'boolean' && !isPriority(p) && !situation.includes('mulligan')) {
    addSit('boolean', 'response_type=boolean');
  }
  if (!situation.length && choices.length && ['GAME_SELECT', 'GAME_CHOOSE_CHOICE', 'GAME_CHOOSE_ABILITY', 'GAME_CHOOSE_MODE', 'GAME_PLAY_ABILITY'].includes(at)) {
    addSit('priority', `structured choice action_type=${at}`);
  }

  if (!situation.length) {
    return {
      fallbackToMonolithic: true,
      fallbackReason: `unrecognized decision type (action_type=${at || 'none'}, response_type=${rt || 'none'})`,
      selected,
      reasons,
    };
  }
  return { fallbackToMonolithic: false, fallbackReason: null, selected, reasons };
}

function renderDecisionModule(id, mod, { commander, sequences = false }) {
  if (mod.useMagicIdentity) return magicIdentity(mod.useMagicIdentity);
  if (mod.fromFile) return readPrompt(mod.fromFile);
  if (commander && sequences && mod.sequencesText) return mod.sequencesText;
  if (commander && mod.commanderText) return mod.commanderText;
  if (!commander && mod.standardText) return mod.standardText;
  return mod.text || '';
}

/** Assemble modular or monolithic decision system prompt with per-module estimated token counts. */
export function assembleDecisionSystemPrompt(p, { mode = 'knowledge', commander = false, planningOn = false, investigationOn = false, promptMode = 'modular', library: candidate = null, pinnedPrompts = null, sequences = false } = {}) {
  // candidate: another module library (a rewrite under test in the replay tool); games use the file in prompts/.
  const library = candidate ?? pinnedPrompts?.library ?? loadDecisionModules();
  if (promptMode === 'monolithic') {
    const monolithic = pinnedPrompts?.system ?? systemPrompt(mode, { commander, sequences });
    return {
      system: monolithic,
      meta: {
        prompt_library_version: library.version,
        prompt_mode: 'monolithic',
        fallback_to_monolithic: false,
        fallback_reason: null,
        selected_modules: ['monolithic'],
        selection_reasons: { monolithic: 'experimental control' },
        estimated_module_tokens: { monolithic: estimateTokens(monolithic) },
        estimated_system_tokens: estimateTokens(monolithic),
      },
    };
  }

  const sel = selectDecisionModules(p, { commander, planningOn, investigationOn });
  if (sel.fallbackToMonolithic) {
    const monolithic = pinnedPrompts?.system ?? systemPrompt(mode, { commander, sequences });
    return {
      system: monolithic,
      meta: {
        prompt_library_version: library.version,
        prompt_mode: 'modular',
        fallback_to_monolithic: true,
        fallback_reason: sel.fallbackReason,
        selected_modules: ['monolithic'],
        selection_reasons: { monolithic: sel.fallbackReason },
        estimated_module_tokens: { monolithic: estimateTokens(monolithic) },
        estimated_system_tokens: estimateTokens(monolithic),
      },
    };
  }

  const parts = [];
  const estimatedModuleTokens = {};
  for (const id of sel.selected) {
    const mod = library.modules[id];
    if (!mod) continue;
    const text = renderDecisionModule(id, mod, { commander, sequences }).trim();
    if (!text) continue;
    parts.push(text);
    estimatedModuleTokens[id] = estimateTokens(text);
  }
  const systemText = parts.join('\n\n');
  return {
    system: systemText,
    meta: {
      prompt_library_version: library.version,
      prompt_mode: 'modular',
      fallback_to_monolithic: false,
      fallback_reason: null,
      selected_modules: Object.keys(estimatedModuleTokens),
      selection_reasons: sel.reasons,
      estimated_module_tokens: estimatedModuleTokens,
      estimated_system_tokens: estimateTokens(systemText),
    },
  };
}

/** The system prompt for the planning call at the start of each of his turns. */
export function planningSystemPrompt(mode = 'planning', { commander = false, sequences = false } = {}) {
  const planning = readPrompt(commander ? (sequences ? 'commander-sequences.md' : 'commander-planning.md') : 'planning-call.md');
  return `${commander ? magicIdentity('gameplay') + '\n\n' : ''}${planning}`;
}

// ---- rendering ---------------------------------------------------------------

export { decodeEntities };

function cleanRules(rules) {
  return (rules || [])
    .map((r) => {
      const line = decodeEntities(String(r));
      // Environment 108: the tick or cross is the news. Without it a false condition read as a true one (Fatal Push).
      return (line.startsWith(RESTRICTION_ICON) ? line.slice(RESTRICTION_ICON.length)
        : line.replace(/^ICON_GOOD/u, '[yes] ').replace(/^ICON_BAD/u, '[no] ').replace(/^ICON_(?:REQUIRE|DUNGEON_ROOM_CURRENT|DUNGEON_ROOM_NEXT)/u, '')).trim();
    })
    .filter((r) => r && r !== ':');
}

// Counters whose number the card's own rules depend on ("enters with X charge counters", "the number of charge counters
// on {this}"): Chalice of the Void, Engineered Explosives, Aether Vial. The bridge sends "counters" only when a permanent
// has some (BridgeGameStateBuilder), so a missing count here is zero, and it is shown as 0, not left out. Added
// 2026-12-17: Mage's Chalice entered with X = 0 and neither Steve nor the Table showed what it was set to.
// The same helper is in public/js/permanents.js and server/magic/decide.mjs.
export function countedCounters(card) {
  const rules = Array.isArray(card?.rules) ? card.rules.join('\n') : '';
  const kinds = new Set();
  for (const m of rules.matchAll(/\bwith X ([a-z+/0-9-]+) counters?\b|\bnumber of ([a-z+/0-9-]+) counters? on \{this\}/giu)) {
    kinds.add((m[1] ?? m[2]).toLowerCase());
  }
  if (!kinds.size) return card?.counters ?? null;
  const counters = { ...(card.counters ?? {}) };
  for (const kind of kinds) if (!Object.keys(counters).some(k => k.toLowerCase() === kind)) counters[kind] = 0;
  return counters;
}

function cardStatusFlags(c, { showTapState = false, side = null, canBlock = true } = {}) {
  const flags = [];
  if (showTapState) flags.push(c.tapped ? 'TAPPED' : 'UNTAPPED');
  else if (c.tapped) flags.push('TAPPED');
  // Environment 65: what sickness stops. On his side it stops attacking (Lathril "attacked" while sick at
  // 2026-12-21_22-03-20 #216); on an opponent's it stops nothing he must plan around: it still blocks.
  if (c.summoning_sick) {
    // Environment 108: haste it has, not haste its text gives (Ragavan's Dash, Emperor of Bones). XMage adds a "Haste" line when it has it.
    const haste = (c.rules ?? []).some(r => String(r).replace(/\([^)]*\)/gu, '').split(/[,;]/u).some(word => /^\s*haste\s*$/iu.test(word)));
    flags.push(haste ? 'SUMMONING SICK, but has haste'
      : side === 'you' ? "SUMMONING SICK: can't attack or use {T} abilities this turn"
        : side === 'opponent' && !c.tapped && canBlock ? 'SUMMONING SICK: can still block' : 'SUMMONING SICK');
  }
  if (c.playable) flags.push('playable');
  const counters = countedCounters(c);
  if (counters && Object.keys(counters).length) flags.push(`counters ${JSON.stringify(counters)}`);
  return flags;
}

function cardLine(c, { showRules = true, showTapState = false, facts = [], permanent = false, side = null, controller = null, ids = null } = {}) {
  // facts (environment 35): what the board makes true of this card now, worked out for him (static-facts.mjs).
  const flags = [...cardStatusFlags(c, { showTapState, side, canBlock: !facts.some(f => /^can't (?:attack or )?block\b/u.test(f)) }), ...facts];
  // Environment 65: an opponent's permanent names its controller on its own line, so a long board never leaves
  // whose it is to the heading 30 lines up.
  const prefix = `${controller ? `(${controller}) ` : ''}${flags.length ? `[${flags.join(', ')}] ` : ''}`;
  const bits = [ids?.length > 1 ? `${ids.length}× ${c.name} (ids ${ids.join(', ')})` : `${c.id} ${c.name}`];
  // A permanent's cost and mana value (2026-12-21): the bridge sends mana_cost only for cards in hand, so "exile target
  // creature with mana value X or less" was guessed at. The catalog fills both in; nothing is shown when it doesn't know.
  const showMv = permanent && !isLandCard(c);
  const cost = c.mana_cost || (showMv ? String(catalogCard(c.name)?.cost ?? '').split(' // ')[0].trim() : '');
  if (cost) bits.push(cost);
  const mv = showMv ? cardManaValue(c) : null;
  if (mv != null) bits.push(`(MV ${mv})`);
  if (c.power != null && c.toughness != null) bits.push(`${c.power}/${c.toughness}`);
  else if (c.crewed_size) bits.push(`${c.crewed_size} when crewed`);
  if (c.is_land) bits.push('land');
  const isBasicLand = /^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/u.test(String(c.name || ''));
  const rules = showRules && !isBasicLand ? cleanRules(c.rules) : [];
  return `  ${prefix}${bits.join(' ')}${rules.length ? ` — ${rules.join(' / ')}` : ''}`;
}

/** The card catalog's facts for a name (type, rules text), or null without a catalog. Fills what XMage leaves out. */
function catalogCard(name) {
  try { return cardByName(loadCatalog(), name); } catch { return null; }
}

/** XMage flags a land in hand but not always on the battlefield (Command Tower, Golgari Guildgate), so the catalog's
 * type line decides when the flag is missing. Only the front face counts: a spell // land card on the battlefield was
 * played as whichever face XMage names. */
export const isLandCard = (c) => Boolean(c?.is_land) || /^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/u.test(String(c?.name || ''))
  || (Array.isArray(c?.card_types) && c.card_types.some(type => String(type).toLowerCase() === 'land'))
  || /\bLand\b/u.test(String(catalogCard(c?.name)?.type || '').split(' // ')[0]);

const basicMana = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G', Wastes: 'C' };

/**
 * Environment 71 (Brad, 2026-12-22, from 2026-12-22_00-06-58 #1): a nonbasic land's plain "{T}: Add {C}." or
 * "{T}: Add {G} or {W}." from its own rules text, when it enters untapped with no condition. Arch of Orazca read as
 * "nonbasic land mana… need evaluation", and every spell of a one-land hand came out "unknown".
 */
export function landRulesMana(card) {
  const rules = (card?.rules?.length ? card.rules : [catalogCard(card?.name)?.text ?? '']).map(String);
  if (rules.some(r => /enters(?: the battlefield)? tapped|unless|as .* enters/iu.test(r))) return null;
  const colors = new Set();
  for (const r of rules) {
    const m = /^\{T\}: Add ((?:\{[WUBRGC]\})(?:,? (?:or )?\{[WUBRGC]\})*)\.?$/u.exec(r.trim());
    if (m) for (const c of m[1].matchAll(/\{([WUBRGC])\}/gu)) colors.add(c[1]);
  }
  return colors.size ? [...colors].join('') : null;
}

/**
 * Environment 71: the plain land count of an opening hand, said first. He kept Arch of Orazca and six spells costing
 * 3 to 7 on a free mulligan ("a solid mana base"), stayed on three lands into round 5 and died.
 */
export function openingLandLine(hand, message = '') {
  if (!Array.isArray(hand) || !hand.length) return null;
  const lands = hand.filter(isLandCard).length;
  const free = /for free/iu.test(String(message));
  const count = `This hand has ${lands} land${lands === 1 ? '' : 's'} in ${hand.length} cards.`;
  const usual = 'A Commander hand usually wants 3 or 4: with fewer, you need to draw a land on most of your first turns to cast anything.';
  const freeLine = free ? ' This mulligan is free: you draw a new 7 and keep all of them.' : '';
  return lands <= 2 ? `${count} ${usual}${freeLine}` : lands >= 6 ? `${count} That leaves ${hand.length - lands} spell${hand.length - lands === 1 ? '' : 's'}.${freeLine}` : `${count}${freeLine}`;
}

/** Mana payable on the first land drop from this visible hand alone. */
export function openingHandFeasibility(hand, commanders = []) {
  if (!Array.isArray(hand)) return null;
  const lands = hand.filter(isLandCard);
  const spells = hand.filter(card => !isLandCard(card));
  const mdfcLands = spells.map(card => ({ card, back: mdfcLandBack(card) })).filter(x => x.back);
  const mdfcUntapped = mdfcLands.filter(x => !x.back.entersTapped);
  const mdfcMana = [...new Set(mdfcLands.flatMap(x => x.back.colors))];
  const mdfcUntappedMana = [...new Set(mdfcUntapped.flatMap(x => x.back.colors))];
  const identities = (commanders ?? []).map(commander => catalogCard(typeof commander === 'string' ? commander : commander?.name)?.identity);
  const tower = identities.length && identities.every(identity => typeof identity === 'string') ? identities.join('') : null;
  const sources = lands.map(card => {
    if (Object.hasOwn(basicMana, card.name)) return basicMana[card.name];
    if (card.name === 'Command Tower') return tower;
    return landRulesMana(card);
  });
  const known = new Set(sources.flatMap(colors => [...(colors ?? '')]));
  const cards = spells.map(card => {
    const name = card.name;
    const cost = String(card.mana_cost ?? '').toUpperCase();
    if (!/^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(cost) || / \/\/ /u.test(name)) {
      return { name, status: 'unknown', reason: 'cost needs rules or alternate-cost evaluation' };
    }
    const symbols = [...cost.matchAll(/\{([^}]+)\}/gu)].map(match => match[1]);
    const colors = symbols.filter(symbol => /^[WUBRGC]$/u.test(symbol));
    const total = symbols.reduce((sum, symbol) => sum + (/^\d+$/u.test(symbol) ? Number(symbol) : 1), 0);
    if (total === 0 || (total === 1 && (colors.length ? known.has(colors[0]) : known.size))) {
      return { name, status: 'payable', reason: 'printed mana cost covered' };
    }
    if (total === 1 && mdfcUntapped.length && (!colors.length || mdfcUntappedMana.includes(colors[0]))) {
      const via = mdfcUntapped.find(x => !colors.length || x.back.colors.includes(colors[0]));
      const life = via.back.boltLife != null ? `pay ${via.back.boltLife} life` : 'enters untapped';
      return { name, status: 'unknown', reason: `conditional via MDFC land ${via.back.backName} (${life})` };
    }
    if (sources.includes(null)) return { name, status: 'unknown', reason: 'nonbasic land mana or entry conditions need evaluation' };
    const missing = [...new Set(colors.filter(color => !known.has(color)))];
    const reasons = [];
    if (total > Number(Boolean(known.size) || Boolean(mdfcUntapped.length))) reasons.push('insufficient total mana');
    if (missing.length) reasons.push(`missing mana ${missing.join(', ')}`);
    return { name, status: 'unpayable', reason: reasons.join('; ') };
  });
  return {
    lands: lands.map(card => card.name),
    mdfcLands: mdfcLands.map(({ back }) => ({
      name: back.frontName, backName: back.backName, colors: back.colors,
      entersTapped: back.entersTapped, boltLife: back.boltLife, entryNote: back.entryNote,
    })),
    knownMana: [...known],
    mdfcMana,
    mdfcUntappedMana,
    cards,
    landSourcesComplete: sources.every(source => source != null),
  };
}

const isCreatureCard = (c) => c?.power != null && c?.toughness != null && !isLandCard(c);
const isManaPermanent = (c) => !isLandCard(c) && hasActivatedMana(c);

/**
 * Find an exact ordered subset of basic-land entries [{ id, name, color }] that covers a fixed printed mana cost.
 * Returns the ordered array of source IDs when covered, or null when unpayable / variable / unsupported cost.
 */
export function matchBasicLandPayment(costRaw, basicSources) {
  const cost = String(costRaw ?? '').toUpperCase();
  if (!cost || !/^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(cost)) return null;
  const pool = basicSources.map(s => ({ ...s }));
  const chosen = [];
  const symbols = [...cost.matchAll(/\{(\d+|[WUBRGC])\}/gu)].map(m => m[1]);
  let generic = 0;
  for (const sym of symbols) {
    if (/^\d+$/u.test(sym)) generic += Number(sym);
    else {
      const idx = pool.findIndex(s => s.color === sym);
      if (idx < 0) return null;
      chosen.push(pool.splice(idx, 1)[0].id);
    }
  }
  if (pool.length < generic) return null;
  for (let i = 0; i < generic; i++) chosen.push(pool[i].id);
  return chosen;
}

function ownUntappedBasics(you) {
  return (you?.battlefield || [])
    .filter(c => isLandCard(c) && !c.tapped && Object.hasOwn(basicMana, c.name) && !c.card_types?.includes('Creature') && c.id)
    .map(c => ({ id: c.id, name: c.name, color: basicMana[c.name] }));
}

// What one untapped land taps for, read from its own rules text. Added 2026-12-17: the feasibility block counted only
// basic lands, so in game 2026-12-17_15-26-42 Steve was told "+3 nonbasic/conditional" and planned to "reach six
// mana" with Tron, which makes eight there. Only "{T}: Add ..." abilities count (no other cost); "If you control
// A and B, add X instead" is checked against the battlefield; a condition it can't see is reported, not assumed.
const COLORS = ['W', 'U', 'B', 'R', 'G'];
export function landMana(card, battlefield = [], spell = null) {
  const abilities = liveManaAbilities(card, battlefield, spell);
  const options = abilities.flatMap(ability => ability.options ?? []).filter(option => option.length);
  if (!options.length) return null;
  // Environment 87: restricted mana the reader couldn't judge (no spell given), so a gap is never stated as certain.
  const restricted = abilities.filter(ability => ability.options === null && /Spend this mana only/iu.test(ability.line ?? ''))
    .map(ability => /Add (.+?)\. Spend this mana only (.+)$/iu.exec(ability.line)).filter(Boolean).map(m => `${m[1]} only ${m[2]}`);
  const amount = Math.max(...options.map(option => option.length));
  const colors = [...new Set(options.flat())];
  const condition = abilities.map(ability => ability.condition).filter(Boolean).join('; ');
  const mixed = options.some(option => option.length !== amount || new Set(option).size > 1);
  return { id: card.id, name: card.name, amount, colors, ...(condition && { condition }), ...(mixed && { options }), ...(restricted.length && { restricted }) };
}

/** Untapped lands' mana: each taps once, for its best option in one color it can make. */
export function landManaPool(battlefield = [], spell = null) {
  const sources = battlefield.filter(c => isLandCard(c) && !c.tapped && !c.card_types?.includes('Creature'))
    .map(c => landMana(c, battlefield, spell));
  return { sources: sources.filter(Boolean), unread: sources.filter(x => !x).length };
}

/** Why lands miss these colors: nothing makes them, or the only land that does is needed for another color (Thundering Falls). */
function landColorGap(colors, sources) {
  const made = colors.filter(color => sources.some(source => source.colors.includes(color)));
  return made.length ? ` — they can't make every color at once: a land that makes ${made.join('/')} is needed for another part of the cost` : ` — none of them make ${colors.join('/')}`;
}

/** What the lands lack for this card: a color nothing makes, or enough mana, or a color another part of the cost uses up. */
function shortOf(colors, judged, card, total) {
  const makes = judged.reduce((n, source) => n + source.amount, 0);
  const absent = colors.filter(color => !judged.some(source => source.colors.includes(color)));
  if (absent.length) return landColorGap(absent, judged);
  const wanted = new Set(String(card.mana_cost ?? '').toUpperCase().match(/[WUBRG]/gu));
  if (wanted.size < 2 && makes < cardManaValue(card)) return ` — they make ${makes} mana`;
  return colors.length ? landColorGap(colors, judged) : ` — they make ${total} mana`;
}

/** Can these land sources pay a fixed cost? Returns the colors still missing, or [] when it can. */
export function landPaymentGap(cost, sources) {
  const pips = String(cost).toUpperCase().match(/\{([^}]+)\}/gu)?.map(x => x.slice(1, -1)) ?? [];
  const need = {};
  let generic = 0;
  for (const pip of pips) {
    if (/^\d+$/u.test(pip)) generic += Number(pip);
    else need[pip] = (need[pip] ?? 0) + 1;
  }
  let spare = 0;
  // Fewest color choices first, each spent on the color it can make that is still most needed.
  for (const src of [...sources].sort((a, b) => a.colors.length - b.colors.length)) {
    const pick = src.colors.filter(col => need[col] > 0).sort((a, b) => need[b] - need[a])[0];
    if (!pick) { spare += src.amount; continue; }
    const used = Math.min(need[pick], src.amount);
    need[pick] -= used;
    spare += src.amount - used;
  }
  const missing = Object.entries(need).filter(([, n]) => n > 0).map(([col]) => col);
  const options = sources.map(source => source.options ?? source.colors.map(color => Array(source.amount).fill(color)));
  const exact = coverManaOptions(String(cost).toUpperCase(), [], options);
  if (exact || (exact == null && !missing.length && spare >= generic)) return [];
  return missing.length ? missing : ['generic'];
}

// Words a search filter may use that every catalog type line spells out (supertypes, card types, basic land types).
const TYPE_WORDS = new Set(['basic', 'snow', 'legendary', 'land', 'creature', 'artifact', 'enchantment', 'instant', 'sorcery',
  'planeswalker', 'battle', 'plains', 'island', 'swamp', 'mountain', 'forest', 'wastes']);

/**
 * Which offered cards fit a library search (environment 30). XMage's "Select up to one Swamp or Mountain card" offers
 * the whole library and silently asks again when a card doesn't fit. Game 2026-12-17_23-00-50 decisions 115-133: no
 * Swamp or Mountain was left, Steve picked Fatal Push, Haywire Mite and Forest 19 times, and XMage then resolved the
 * fetch with nothing. Reads the filter from the message ("Swamp or Mountain", "a basic land", "a land") and the type
 * lines from the card catalog; returns null for filters it can't read (colors, mana values) or cards it can't look up.
 */
export function searchFit(p) {
  if (isPriority(p)) return null;
  const m = /^Select (?:up to )?(?:one|two|three|\d+)? ?(.+?) cards?$/iu.exec(String(p?.message ?? '').trim());
  const cards = (p?.choices ?? []).filter(c => c?.target_type === 'card' && c.name);
  if (!m || !cards.length || cards.length !== (p.choices ?? []).length) return null;
  const filter = m[1].replace(/^an? /iu, '').trim();
  const alternatives = filter.split(/,? or |, /u).map(alt => alt.toLowerCase().split(/\s+/u).filter(Boolean));
  if (!alternatives.length || alternatives.some(words => !words.length || words.some(w => !TYPE_WORDS.has(w)))) return null;
  const typed = cards.map(c => ({ c, type: catalogCard(c.name)?.type }));
  if (typed.some(x => !x.type)) return null;
  const fits = typed.filter(({ type }) => {
    const words = type.split(' // ')[0].toLowerCase().split(/[\s—–-]+/u);
    return alternatives.some(alt => alt.every(w => words.includes(w)));
  }).map(x => x.c);
  return { filter, fits };
}

/**
 * What X costs at an "Announce the value for {X}{X}" question (environment 31): how many times X is paid, the rest of
 * the spell's cost, and the mana he can see. Game 2026-12-17_23-15-39 decision 35: he announced X=1 for Walking
 * Ballista with one Treasure and every land tapped; {X}{X} at X=1 is 2 mana, and XMage cancelled the spell.
 * Counts untapped lands, the mana pool, and each untapped nonland mana source that isn't summoning sick as one.
 */
function xCost(p) {
  const m = /^Announce the value for ((?:\{X\})+)(?: \(source: (.+?)\))?/u.exec(String(p?.message ?? ''));
  if (!m) return null;
  const source = m[2]?.trim();
  const seat = p.board?.find(pl => pl.is_you);
  const attached = p.casting?.action === 'cast' && p.casting.name === source;
  const printed = attached ? p.casting.cost : !p.casting && source ? catalogCard(source)?.cost : null;
  // Environment 85: mana judged against the spell, so a land's restricted mana counts or not instead of "unverified".
  const mana = liveMana(seat, null, attached ? p.casting.spell ?? null : null);
  // Environment 100: creatures, artifacts or graveyard cards that can pay count toward X, so a cost uncertain only because of
  // them (casting.helped) is checked again: Chord of Calling at an X past everything he has is refused, not cancelled.
  mana.helpers = attached ? helperOptions(p.casting.spell, seat) : null;
  if ((p.casting?.costUncertain && !(p.casting.helped && mana.helpers)) || mana.helpers?.unread) mana.unknown = true;
  const xs = m[1].length / 3;
  // Environment 85: below the X where a "mana value N or greater" modifier starts to apply, the shown cost is exact.
  const threshold = attached ? p.casting.xThreshold : null;
  const certainUpTo = threshold ? Math.floor((threshold.mv - 1 - threshold.base) / xs) : null;
  return { notation: m[1], source, printed, xs, mana, certainUpTo };
}

function xAffordability(printed, mana, limit = Infinity) {
  const xs = String(printed ?? '').match(/\{X\}/gu)?.length;
  if (!xs) return null;
  const rest = printed.replace(/\{X\}/gu, '');
  if (rest && !/^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(rest)) return null;
  const options = [...manaOptions(mana.sources), ...(mana.helpers?.options ?? [])];
  const have = mana.pool.length + options.reduce((total, source) => total + Math.max(...source.map(o => o.length)), 0);
  const pays = x => coverManaOptions(rest + (x ? '{' + x * xs + '}' : ''), mana.pool, options);
  if (!pays(0)) return { max: -1, exact: !mana.unknown, have };
  let low = 0;
  let high = Math.min(Math.floor(have / xs), limit);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (pays(mid)) low = mid;
    else high = mid - 1;
  }
  return { max: low, exact: !mana.unknown || low === limit, have };
}

function withHelpers(pay, spell) {
  const helpers = pay?.mana && helperOptions(spell, pay.seat);
  return helpers ? { ...pay.mana, helpers, unknown: pay.mana.unknown || Boolean(helpers.unread) } : pay?.mana;
}

function xChoiceNote(cost, mana, name = null) {
  const result = xAffordability(cost, mana);
  if (!result) return '';
  const zero = result.max <= 0 && result.exact && name ? zeroXNote(name) : null;
  if (zero && result.max === 0) return `; only X = 0 is affordable at the printed cost, and ${zero}`;
  if (!result.exact) return result.max >= 0
    ? (result.max === 0 ? '; X = 0 is covered, positive X unverified' : '; verified through X = ' + result.max)
    : '; X affordability unverified';
  if (result.max < 0) return '; visible mana cannot cover even X = 0 at the printed cost';
  return result.max === 0 ? '; only X = 0 is affordable at the printed cost' : '; affordable X = 0–' + result.max + ' at the printed cost';
}

export function xCostLines(p) {
  const spell = xCost(p);
  if (!spell) return [];
  const { notation, xs, source, printed, mana } = spell;
  const rest = printed ? printed.replace(/\{X\}/gu, '') : null;
  const parts = rest != null ? costParts(rest) : null;
  const restMana = parts ? parts.generic + parts.pips.length : null;
  const lines = [`${notation}${source ? ` (${source}${printed ? `, ${printed}` : ''})` : ''}: each point of X costs ${xs} mana${xs > 1 ? `, so X = 1 is ${xs} mana and X = 2 is ${xs * 2}` : ''}${restMana ? `, on top of ${owedText(parts)} for the rest` : ''}.`];
  const result = xAffordability(printed, mana, p.max ?? Infinity);
  if (result) {
    const helpers = mana.helpers?.options.length;
    lines.push(`Mana you can see: ${result.have}${helpers ? `, counting ${helpers} ${mana.helpers.word}${helpers > 1 ? 's' : ''} that can each pay {1}` : ''}. ${describeLiveMana(mana)}`);
    if (!result.exact) lines.push(result.max < 0 ? 'Affordability is unverified.' : `Mana verified through X = ${result.max}. Higher values are unverified.`);
    else lines.push(result.max >= 0 ? `So X can be at most ${result.max} at the shown cost.` : 'Visible mana does not cover even X = 0 at the shown cost.');
  }
  const zero = source ? zeroXNote(source) : null;
  if (zero) lines.push(`${zero[0].toUpperCase()}${zero.slice(1)}.`);
  lines.push(...xTargetLines(source, p.board, result?.exact ? result.max : null));
  lines.push(...xTaxLines(source, p, result?.exact ? result.max : null));
  return lines;
}

/**
 * "Counter target spell unless its controller pays {X}" (environment 94): X is what the other player is charged. Game
 * 2026-12-25_18-34-21 decision 126: he cast Syncopate at X = 0 "to preserve mana", and it countered nothing.
 */
function xTaxLines(source, p, maxX) {
  const tax = /\bunless [^.]*?\bpays? \{X\}/iu.exec(String(catalogCard(source)?.text ?? ''));
  if (!tax) return [];
  const others = (p.board ?? []).filter(s => !s.is_you);
  const target = (p.stack ?? []).map(s => others.find(o => o.name === s.owner)).find(Boolean) ?? (others.length === 1 ? others[0] : null);
  const out = ['Here X is what the other player must pay to stop it, not only your cost. At X = 0 they pay nothing, so it does nothing.'];
  if (!target) return out;
  const mana = liveMana(target, null, null);
  const open = mana.pool.length + manaOptions(mana.sources).reduce((sum, source) => sum + Math.max(...source.map(o => o.length)), 0);
  const need = open + 1;
  out.push(`${target.name} has ${mana.unknown ? 'at least ' : ''}${open} mana open, so they can pay any X up to ${open}. X = ${need} or more is what they can't pay${mana.unknown ? ', as far as the board shows' : ''}${maxX != null && maxX >= 0 && maxX < need ? `; your most is ${maxX}` : ''}.`);
  return out;
}

/**
 * "Target creature with mana value X or less" (2026-12-21): the X each opposing permanent needs, and whether the most
 * he can afford reaches any. Kozilek's Command at X = 1 against a mana value 2 creature was cancelled 16 times.
 */
function xTargetLines(source, board, maxX) {
  const out = [];
  for (const mode of printedModes(catalogCard(source)?.text)) {
    const t = manaValueTargets(mode, board, cardManaValue);
    if (!t) continue;
    const needs = t.theirs.map(e => `${e.card.id} ${e.card.name} is mana value ${e.mv ?? '?'}${e.mv != null ? `, so it needs X = ${e.mv} or more` : ''}`);
    const note = maxX >= 0 && maxX != null ? manaValueTargetNote(mode, maxX, board, cardManaValue) : null;
    const noOpposingTarget = t.theirs.every(e => e.mv != null && e.mv > maxX);
    const reach = note && noOpposingTarget ? ` At your maximum, ${note.text}.` : '';
    out.push(`"${mode}": ${needs.length ? needs.join('; ') : `the opponent has no ${t.kind}`}.${reach}`);
  }
  return out;
}

/** A fixed cost's colored pips and generic amount: "{1}{R}{G}" → { pips: ['R','G'], generic: 1 }. */
function costParts(cost) {
  const pips = [];
  let generic = 0;
  for (const raw of String(cost ?? '').toUpperCase().match(/\{([^}]+)\}/gu) ?? []) {
    const pip = raw.slice(1, -1);
    if (/^\d+$/u.test(pip)) generic += Number(pip);
    else if (/^[WUBRGC]$/u.test(pip)) pips.push(pip);
    else return null; // hybrid, Phyrexian, X: not modeled, so say nothing rather than mislead
  }
  return { pips, generic };
}

/** Spend produced colors on a cost: matching pips first, then generic. Returns what is still owed and what fit nothing. */
function applyMana(parts, colors) {
  const pips = [...parts.pips];
  let generic = parts.generic;
  const unused = [];
  for (const col of colors) {
    const i = pips.indexOf(col);
    if (i >= 0) pips.splice(i, 1);
    else if (generic > 0) generic -= 1;
    else unused.push(col);
  }
  return { pips, generic, unused };
}

const owedText = (o) => `${o.generic ? `{${o.generic}}` : ''}${o.pips.map(c => `{${c}}`).join('')}` || 'nothing';
const manaText = colors => colors.length ? colors.map(color => '{' + color + '}').join('') : 'zero mana';

/**
 * Remember the color Steve chose from a land while paying for his spell, so the next payment step knows what is paid.
 * The land is asked about while still untapped; once it taps, its color comes from here.
 */
export function noteManaChoice(casting, p, args = {}) {
  if (!casting) return;
  // Environment 83: the cost accumulates. Each "yes" to an additional cost (kicker, multikicker asked again, buyback,
  // entwine) adds to it; an alternative cost chosen at "Cast with Dash alternative cost: {1}{R}" replaces the printed.
  const addition = additionalCostAsk(p, casting);
  if (addition) {
    if (String(args.choice ?? '').toLowerCase() === 'yes') casting.additions = [...(casting.additions ?? []), addition];
    return;
  }
  const picked = (p?.choices ?? []).find(c => String(c.index ?? c.id) === String(args.choice ?? ''));
  const alt = /^Cast with (.+?) alternative cost:\s*((?:\{[^}]+\})+)/iu.exec(String(picked?.description ?? ''));
  if (alt) {
    if (/^no$/iu.test(alt[1])) delete casting.alt;
    else casting.alt = { label: `${alt[1].toLowerCase()} (alternative cost)`, cost: alt[2] };
    return;
  }
  const warp = /^Cast .+ with Warp: Warp ((?:\{[^}]+\})+)/u.exec(String(picked?.description ?? ''));
  if (warp) {
    casting.alt = { label: 'warp (alternative cost)', cost: warp[1] };
    return;
  }
  // The modes he picked (2026-12-21), so a silent cancel can be explained with them (play.mjs silentCancel).
  if (/^Choose mode \(/u.test(String(p?.message ?? '')) && args.choice != null) {
    const mode = (p.choices ?? []).find(c => String(c.index ?? c.id) === String(args.choice))?.description;
    const label = String(mode ?? '').replace(/^\s*\d+\.\s+/u, '').trim();
    if (label && !/^(done|cancel)$/iu.test(label)) casting.modes = [...(casting.modes ?? []), label];
    return;
  }
  const pending = pendingMana(p);
  const ability = pending?.choices.find(c => c.key === String(args.choice))?.ability;
  if (pending?.card?.id && ability) {
    const id = pending.card.id;
    if (ability.storage > 0) casting.storageSource = id;
    else if (ability.options?.length === 1) casting.chosen = { ...casting.chosen, [id]: ability.options[0] };
    else if (ability.options?.length > 1 && ability.options.every(option => option.length === 1)) {
      // Environment 85: "one mana of any color" went into the cost, color unrecorded. When the cost leaves only one
      // sensible color (none of its pips are among the choices, so it paid generic; or exactly one is), that's what it
      // paid. Game 2026-12-24_01-37-54 #83 showed "Still owed: unverified" after a Territory's colored mana paid {1}.
      const cost = casting.cost ? totalCost(casting) : null;
      const pips = cost && FIXED_COST.test(cost) ? applyMana(costParts(cost), []).pips : null;
      const colors = pips ? [...new Set(ability.options.map(option => option[0]).filter(color => pips.includes(color)))] : null;
      if (colors?.length <= 1) casting.chosen = { ...casting.chosen, [id]: [colors[0] ?? ability.options[0][0]] };
    }
  } else if (casting.storageSource && Number.isInteger(args.amount) && isStorageAmount(p)) {
    casting.chosen = { ...casting.chosen, [casting.storageSource]: Array(args.amount).fill('C') };
    delete casting.storageSource;
  } else if (Number.isInteger(args.amount) && xCost(p)) {
    const xs = casting.cost?.match(/\{X\}/gu)?.length ?? 0;
    // Environment 85: the announced X decides whether a "mana value N or greater" modifier now applies.
    if (casting.xThreshold && casting.xThreshold.base + args.amount * xs >= casting.xThreshold.mv) casting.costUncertain = true;
    if (casting.cost?.includes('{X}')) casting.cost = addCosts(casting.cost.replaceAll('{X}', '{' + args.amount + '}')) ?? casting.cost.replaceAll('{X}', '{' + args.amount + '}');
    casting.x = args.amount;
  }
}

const isStorageAmount = p => /^Announce the value for \{X\} \(storage counters to remove\)/u.test(String(p?.message ?? ''));

function describeLiveMana(mana, { perSource = false } = {}) {
  const sources = mana.sources.filter(({ abilities }) => abilities.length).map(({ card, abilities }) =>
    `${card.id} ${card.name}: ${abilities.map(a => a.refused ? `${a.cost} → ${describeProduction({ options: a.production })} (can't be spent on this spell)`
      : a.options ? `${a.cost} → ${describeProduction(a)}` : `${a.line} (unverified)`).join(' or ')}`);
  const inventory = perSource ? `Current mana abilities:\n${sources.map(line => `  - ${line}`).join('\n')}`
    : `Other available sources: ${sources.join('; ')}.`;
  return [mana.pool.length ? `Floating: ${manaText(mana.pool)}.` : '', sources.length ? inventory : '',
    mana.unknown ? 'Some mana production or activation constraints are unverified.' : ''].filter(Boolean).join(perSource ? '\n' : ' ');
}

function paymentExample(cost, mana) {
  const plan = cost && livePaymentPlan(cost, mana);
  if (!plan) return '';
  const sources = plan.map(({ id, name, production }) => `${id} ${name} ${manaText(production)}`);
  if (mana.pool.length) sources.unshift(`floating ${manaText(mana.pool)}`);
  return sources.join(' + ');
}

function describeProduction(ability) {
  if (!ability?.options) return 'unverified production';
  if (!ability.options.length) return 'unavailable';
  if (ability.storage != null) return ability.storage
    ? `0–${ability.storage} {C} (${ability.storage} storage counter${ability.storage === 1 ? '' : 's'}, one removed per {C})`
    : 'zero mana (0 storage counters)';
  const anyColor = ability.options.length === 5 && ability.options.every(o => o.length === 1) && new Set(ability.options.map(o => o[0])).size === 5;
  return (anyColor ? 'one mana of any color' : ability.options.map(manaText).join(' or ')) + (ability.condition ? ` (${ability.condition})` : '');
}

function paymentState(p, casting, pending, exclude = pending?.card) {
  const seat = pending?.seat ?? p.board?.find(pl => pl.is_you);
  // Environment 83: mana is judged against the spell (spend restrictions), and the cost is the accumulated total:
  // printed or alternative, plus every additional cost he agreed to (kicker, multikicker, buyback, entwine).
  const mana = liveMana(seat, exclude, casting?.spell ?? null);
  const cost = casting?.cost ? totalCost(casting) : null;
  if (!cost || !/^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(cost)) return { mana };
  const field = seat?.battlefield ?? [];
  const before = casting.manaSources ?? field.filter(card => casting.untapped?.includes(String(card.id)));
  const spent = [];
  let unknown = false;
  for (const card of before) {
    const current = field.find(c => c.id === card.id);
    if (current && !current.tapped) continue;
    const abilities = liveManaAbilities(card, before, casting.action === 'bill' ? casting.spell : null);
    if (!abilities.length) continue;
    const options = abilities.flatMap(ability => ability.options ?? []);
    const seen = casting.chosen?.[card.id];
    if (seen) spent.push(...seen);
    else if (abilities.every(ability => ability.options && !ability.uncertain && ability.storage == null)
      && options.length && options.every(option => option.join() === options[0].join())
      && (current || abilities.every(ability => ability.sacrifice))) spent.push(...options[0]);
    else unknown = true;
  }
  const originalPool = casting.initialMana ?? [];
  // The current pool can contain mana already seen from those taps. Use the original pool and observed production
  // together, or the live pool where there has been no observed spending. Never count a tap and its floating mana twice.
  const available = spent.length || unknown ? [...originalPool, ...spent] : mana.pool.length ? mana.pool : originalPool;
  return { mana, available, unknown, cost, owed: applyMana(costParts(cost), available) };
}

const FIXED_COST = /^(?:\{(?:\d+|[WUBRGC])\})+$/u;

/** Environment 83: what the visible mana can't make toward a cost, in his terms ("{G}", "1 more mana"). */
function missingMana(cost, mana) {
  const need = applyMana(costParts(cost), []);
  const options = manaOptions(mana.sources);
  const most = count => mana.pool.filter(count).length + options.reduce((sum, source) => sum + Math.max(...source.map(option => option.filter(count).length)), 0);
  const missing = [];
  for (const color of new Set(need.pips)) {
    const short = need.pips.filter(c => c === color).length - most(c => c === color);
    if (short > 0) missing.push(...Array(short).fill(`{${color}}`));
  }
  const required = need.generic + need.pips.length;
  const total = most(() => true);
  if (total < required) missing.push(`${required - total} more mana`);
  return missing.length ? missing.join(', ') : 'the colors your sources make don\'t fit together';
}

/** Payable, short (with what is missing) or unknown: one verdict for a whole cost against spell-aware mana. */
export function costVerdict(cost, mana) {
  if (!cost || !FIXED_COST.test(cost)) return { state: 'unknown', why: 'the cost has X, hybrid or Phyrexian mana' };
  const covered = coverManaOptions(cost === '{0}' ? '' : cost, mana.pool, manaOptions(mana.sources));
  if (covered) return { state: 'payable', example: paymentExample(cost, mana) };
  if (mana.unknown) return { state: 'unknown', why: 'some mana sources are unverified' };
  return { state: 'short', missing: missingMana(cost, mana) };
}

const verdictText = v => v.state === 'payable' ? `payable${v.example ? ` (${v.example})` : ''}`
  : v.state === 'short' ? `not payable (missing ${v.missing})` : `unverified (${v.why})`;

/**
 * Environment 83: which of his mana sources can pay for this spell, and which can't because of a spend restriction
 * ("p19 Secluded Courtyard: any color only for creature spells of the chosen type (Drone)").
 */
function sourceLines(mana, bill = false) {
  const can = [];
  const cannot = [];
  const unsure = [];
  for (const { card, abilities } of mana.sources) {
    for (const ability of abilities) {
      if (ability.options === null) { unsure.push(`${card.id} ${card.name}: ${ability.line}`); continue; }
      if (ability.refused) {
        const chosen = (card.rules ?? []).map(rule => /^Chosen type:\s*(.+?)\.?$/iu.exec(String(rule))?.[1]).find(Boolean);
        cannot.push(`${card.id} ${card.name}'s ${describeProduction({ options: ability.production })} (${ability.restriction}${chosen ? `; its chosen type is ${chosen}` : ''})`);
      } else if (ability.options?.some(option => option.length)) {
        can.push(`${card.id} ${card.name} ${describeProduction(ability)}${ability.restriction ? ' (restricted mana this spell qualifies for)' : ''}`);
      }
    }
  }
  return [can.length ? `Sources that can pay for it: ${can.join('; ')}.` : 'No untapped source can pay for it.',
    ...(cannot.length ? [`Can't pay for ${bill ? 'it' : 'this spell'}: ${cannot.join('; ')}.`] : []),
    ...(unsure.length ? [`Can't tell whether these can pay for it: ${unsure.join('; ')} (unverified).`] : [])];
}

/** Environment 83: the first lines of every payment decision. What is being cast, the cost so far, paid and owed. */
function castingHeader(casting, state) {
  if (!casting) return [];
  if (casting.action === 'bill') {
    return [`You are paying ${casting.cost} for ${casting.name}. You are not casting a spell: this mana goes to that payment only.${casting.fatal ? ' If it isn\'t paid, you lose the game.' : ''}`,
      ...(state?.available?.length ? [`Paid so far: ${manaText(state.available)}.`] : []),
      ...(state?.owed ? [`Still owed: ${state.unknown ? 'unverified' : owedText(state.owed)}.`] : [])];
  }
  const lines = [`Casting: ${describeSpell(casting.spell ?? { name: casting.name })}.`];
  const parts = castingParts(casting);
  const total = totalCost(casting);
  if (parts.length) lines.push(`Cost so far: ${partsText(parts)}${parts.length > 1 && total ? ` = ${total}` : ''}${casting.costUncertain ? '; a cost modifier on the board may change it' : ''}.`);
  if (state?.available?.length) lines.push(`Paid so far: ${manaText(state.available)}.`);
  if (state?.owed) lines.push(`Still owed: ${state.unknown ? 'unverified' : owedText(state.owed)}.`);
  return lines;
}

/**
 * Environment 83: "Pay Kicker {G} ?" and the like, asked while the spell is put together. Both answers are priced
 * against everything already agreed to, so "yes" can't silently make the spell unpayable.
 */
export function additionalCostLines(p, casting = p.casting) {
  const add = additionalCostAsk(p, casting);
  if (!add) return null;
  const seat = p.board?.find(pl => pl.is_you);
  const mana = liveMana(seat, null, casting.spell ?? null);
  const now = totalCost(casting);
  const withIt = totalCost(casting, [add]);
  const yes = costVerdict(withIt, mana);
  const no = costVerdict(now, mana);
  const lines = [...castingHeader(casting, null), ...sourceLines(mana)];
  lines.push(`  "yes" adds ${add.cost} (${add.label}): total ${withIt ?? 'unverified'} — ${verdictText(yes)}.`);
  lines.push(`  "no": total ${now ?? 'unverified'} — ${verdictText(no)}.`);
  if (yes.state === 'short' && no.state !== 'short') lines.push(`Answering "yes" leaves the spell unpayable, and the game cancels it.`);
  return { add, yes, no, total: withIt, lines };
}

function optionPays(casting, state, options) {
  if (!state.owed || state.unknown || casting.costUncertain || !options?.length) return 'unknown';
  const cost = owedText(state.owed);
  if (options.some(option => coverManaOptions(cost === 'nothing' ? '' : cost, option, manaOptions(state.mana.sources)))) return 'payable';
  return state.mana.unknown ? 'unknown' : 'short';
}

function manaModeVerdict(casting, state, ability) {
  if (!ability?.options && /^\{1\}, \{T\}: Add one mana of any color in your commander's color identity$/iu.test(ability?.line ?? '')
    && state.owed && !state.unknown && !state.mana.unknown && !casting.costUncertain) {
    // Filtering spends one mana to make one. Even with any color, it cannot close a deficit in total mana.
    const total = manaOptions(state.mana.sources).reduce((sum, options) =>
      sum + Math.max(...options.map(option => option.length)), 0);
    if (total < state.owed.generic + state.owed.pips.length) return 'short';
  }
  return optionPays(casting, state, ability?.options);
}

/**
 * The one mana ability that can pay the bill being paid, when XMage offers others that can't (environment 109). Castle
 * Garenbrig's creature-only mana was offered for a Pact and picked, which lost the game. Null when there is a real choice.
 */
export function onlyManaForBill(p) {
  if (p.casting || !p.bill) return null;
  const choices = pendingMana(p)?.choices ?? [];
  const usable = choices.filter(c => !c.ability?.refused);
  return usable.length === 1 && choices.length > 1 && usable[0].ability?.options?.length ? usable[0].key : null;
}

export function requiredManaPickerChoice(p) {
  const casting = p.casting ?? p.bill;
  const pending = pendingMana(p);
  if (!pending?.picker || !pending.card) return null;
  const state = paymentState(p, casting, pending);
  if (optionPays(casting, state, [[]]) !== 'short') return null;
  return pending.choices.find(({ ability }) => manaModeVerdict(casting, state, ability) === 'payable')?.key ?? null;
}

function storagePayment(p, casting) {
  if (!casting?.storageSource || !isStorageAmount(p)) return null;
  const seat = p.board?.find(pl => pl.is_you);
  const card = seat?.battlefield?.find(c => c.id === casting.storageSource);
  const ability = card && liveManaAbilities(card, seat.battlefield).find(a => a.storage != null);
  if (!ability) return null;
  const state = paymentState(p, casting, { seat, card });
  const verdict = amount => optionPays(casting, state, [Array(amount).fill('C')]);
  return { card, ability, state, verdict };
}

function optionalPayment(p) {
  const cost = p.response_type === 'boolean' && /^Pay ((?:\{[^}]+\})+)/u.exec(String(p.message ?? ''))?.[1];
  if (!cost) return null;
  const mana = liveMana(p.board?.find(pl => pl.is_you), null, { bill: true });
  const payable = coverManaOptions(cost, mana.pool, manaOptions(mana.sources));
  return payable == null ? null : { cost, mana, payable };
}

export function livePaymentError(reply, p, casting = p.casting ?? p.bill) {
  const pending = pendingMana(p);
  if (pending?.card) {
    const ability = pending.choices.find(c => c.key === String(reply.choice))?.ability;
    if (ability?.options && !ability.options.length) return `${pending.name}'s selected mana ability is unavailable.`;
    const state = ability && paymentState(p, casting, pending);
    // Environment 108: refuse a mode only while another one might still pay. When none can, any answer lets XMage cancel the
    // spell; refusing them all ended the game (Force of Negation with one Sacred Foundry left, 2026-12-29_21-09-42).
    const wayOut = () => pending.choices.some(c => c.ability && manaModeVerdict(casting, state, c.ability) !== 'short');
    if (ability && manaModeVerdict(casting, state, ability) === 'short' && wayOut()) {
      if (!ability.options) return `${pending.name}'s selected mode spends {1} to make one mana, leaving the cast short on total mana`;
      // Environment 85: name what is still owed and the mode that keeps the spell payable.
      const keeps = pending.choices.filter(c => manaModeVerdict(casting, state, c.ability) === 'payable').map(c => `"${c.key}"`);
      const owed = state.owed ? owedText(state.owed) : null;
      return `${pending.name}'s selected ability makes ${describeProduction(ability)}. The visible sources cannot finish paying ${casting.name} ${totalCost(casting) ?? casting.cost}${owed && owed !== 'nothing' ? ` (still owed ${owed})` : ''} with that choice.${keeps.length ? ` Choose ${keeps.join(' or ')} instead.` : ''}`;
    }
  }
  if (Number.isInteger(reply.amount)) {
    const spell = xCost(p);
    const bounds = spell && xAffordability(spell.printed, spell.mana, p.max ?? Infinity);
    if (bounds?.exact && (!casting?.costUncertain || (casting.helped && spell.mana.helpers)) && reply.amount > bounds.max && !(spell.certainUpTo != null && reply.amount > spell.certainUpTo)) {
      return bounds.max < 0 ? 'Visible mana does not cover the cost even at X = 0.' : `Visible mana can pay for X up to ${bounds.max}; X = ${reply.amount} cannot be paid.`;
    }
    const storage = storagePayment(p, casting);
    if (storage) {
      if (reply.amount > storage.ability.storage) return `Only ${storage.ability.storage} storage counters can be removed.`;
      if (storage.verdict(reply.amount) === 'short') {
        return `Removing ${reply.amount} storage counters cannot finish paying ${casting.name} ${casting.cost}.`;
      }
    }
  }
  return null;
}

/**
 * What a payment step is paying for (environment 28). XMage asks "Choose which mana to produce from Stomping Ground"
 * and "Pay {B} and draw a card?" without the spell's cost or what is still owed. Game 2026-12-17_22-03-23 had Steve
 * tap Stomping Ground for {R} toward Wrenn and Six ({R}{G}) with only Blood Crypt ({B}/{R}) left, twice; XMage
 * cancelled both casts. Game 2026-12-17_21-32-35 had him say yes to "Pay {B}" with every land tapped.
 * Untapped lands and the mana pool are counted; other sources are named as unknown rather than assumed.
 */
/** Environment 106: sunburst and converge count the colors paid, so two answers that both "keep the spell payable" differ. */
function colorCountLines(p, casting) {
  const item = (p.stack ?? []).find(s => (s.source_card ?? s.name) === casting.name && !s.ability_text);
  const rules = [...(item?.rules ?? []), catalogCard(casting.name)?.text ?? ''].join('\n');
  return /\b(?:sunburst|converge)\b|for each color of mana spent to cast/iu.test(rules)
    ? [`${casting.name} counts how many different colors of mana you spend on it: paying with a color you haven't used yet adds one, the same color again doesn't.`] : [];
}

export function paymentLines(p, casting = p.casting ?? p.bill) {
  if (isPriority(p)) return [];
  const pending = pendingMana(p);
  // Environment 91: "Select a color of mana" named neither the spell nor its cost. He answered with Esper Charm's mode.
  if (!pending && casting && /color of mana to add|pick a mana type/iu.test(String(p.message ?? ''))) {
    return [...castingHeader(casting, paymentState(p, casting, null)),
      `This only picks the color of the mana paying for ${casting.name}, not what ${casting.name} does. Pick a color its cost still needs.`];
  }
  if (pending) {
    const state = paymentState(p, casting, pending);
    // Environment 83: the shared header (what, cost so far, paid, owed), the sources that can and can't pay for this
    // spell, whether the rest is payable from here, and which modes keep a payment path open.
    const lines = castingHeader(casting, state);
    const whole = paymentState(p, casting, pending, null);
    if (casting) lines.push(...sourceLines(whole.mana, casting.action === 'bill'), ...colorCountLines(p, casting));
    const floating = whole.mana.pool.length ? `Floating: ${manaText(whole.mana.pool)}.` : '';
    if (floating) lines.push(floating);
    if (whole.owed && !whole.unknown) {
      const rest = costVerdict(owedText(whole.owed) === 'nothing' ? '{0}' : owedText(whole.owed), { ...whole.mana, pool: [] });
      lines.push(`Payable from here: ${rest.state === 'payable' ? `yes${rest.example ? ` (${rest.example})` : ''}` : rest.state === 'short' ? `no (missing ${rest.missing}); the game will ${casting?.action === 'bill' ? 'take the payment back' : 'cancel the spell'}` : 'unverified'}.`);
    }
    if (state.mana.unknown && !casting) lines.push('Some mana production or activation constraints are unverified.');
    const payable = [];
    for (const { key, ability } of pending.choices) {
      const verdict = ability?.refused ? 'refused' : manaModeVerdict(casting, state, ability);
      if (verdict === 'payable') payable.push(key);
      const what = ability?.refused ? ` ${ability.cost} → ${describeProduction({ options: ability.production })} (${ability.restriction})`
        : ability?.options ? ` ${ability.cost} → ${describeProduction(ability)}` : ability ? ` ${ability.line} (production unverified)` : ': production unverified';
      lines.push(`  "${key}"${what}.${verdict === 'payable' ? ` Keeps ${casting?.action === 'bill' ? 'it' : 'the spell'} payable.` : verdict === 'refused' ? ` This mana can't be spent on ${casting?.name ?? 'this spell'}.`
        : verdict === 'short' ? ' Leaves the cost unpayable.' : ' Payment is unverified.'}`);
    }
    if (pending.picker) lines.push(`This is a payment choice for the ${casting?.action === 'bill' ? 'payment already started' : 'spell already being cast'}. Passing skips this mana choice and the game may ask again.${payable.length ? ` To continue paying, choose ${payable.map(key => `"${key}"`).join(' or ')}.` : ''}`);
    return lines;
  }
  const storage = storagePayment(p, casting);
  if (storage) {
    const { card, ability, state, verdict } = storage;
    const lines = [`${card.name}: ${ability.cost} → ${describeProduction(ability)}.`];
    if (state.owed) lines.push(`Still owed: ${state.unknown ? 'unverified' : owedText(state.owed)}.`);
    const other = describeLiveMana(state.mana);
    if (other) lines.push(other);
    if (Number.isSafeInteger(p.min) && Number.isSafeInteger(p.max)) {
      const minimum = smallestStoragePayment(storage, p.min, p.max);
      if (minimum != null && verdict(minimum) === 'payable') lines.push(`Removing ${minimum} or more counters covers the cost with the other visible mana.`);
    }
    return lines;
  }
  const addition = additionalCostLines(p, casting);
  if (addition) return addition.lines;
  const optional = optionalPayment(p);
  if (optional) {
    const { cost, mana, payable } = optional;
    return [describeLiveMana(mana), payable ? `You can pay ${cost}.` :
      !mana.unknown ? `Visible mana cannot pay ${cost}.` : `Whether you can pay ${cost} is unverified.`].filter(Boolean);
  }
  return [];
}

function landPlayedInCurrentTurn(recent, playerName) {
  if (!recent || !playerName) return null;
  const blocks = String(recent).split(/(?=^Turn \d+ \()/mu).filter(Boolean);
  const latestOwn = [...blocks].reverse().find(b => b.startsWith(`Turn `) && b.includes(`(${playerName}):`));
  if (!latestOwn) return null;
  const m = new RegExp(`-\\s+${playerName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} played ([^\\n]+)`, 'u').exec(latestOwn);
  return m?.[1]?.trim() || null;
}

/**
 * Authoritative turn & raw-pressure feasibility summary for Commander planning.
 * Separates resources available now, conditional after a legal basic land drop, and unknowns.
 * Printed opposing power is reported strictly as raw board pressure, never as simulated/verified lethal.
 */
/**
 * Environment 106: nonland cards with warp in his exile. The board doesn't say who exiled them, so the prompt says when
 * one can be cast. Pinnacle Emissary waited there while the prompts priced his hand alone (2026-12-27_16-30-43 #23).
 */
const WARPED = 'in exile; castable from there if you warped it on an earlier turn';
const warpedCards = you => (Array.isArray(you?.exile) ? you.exile : [])
  .filter(c => !isLandCard(c) && cleanRules(c.rules).some(r => /^Warp \{/u.test(r)))
  .map(c => ({ ...c, mana_cost: c.mana_cost || catalogCard(c.name)?.cost || '' }));

export function turnFeasibility(p, { recent = '' } = {}) {
  const board = Array.isArray(p?.board) ? p.board : [];
  const you = board.find(s => s?.is_you);
  if (!you) return null;
  const opponents = board.filter(s => s && !s.is_you);

  const hand = Array.isArray(you.hand) ? you.hand : null;
  const handLands = hand ? hand.filter(isLandCard) : [];
  const handSpells = hand ? hand.filter(c => !isLandCard(c)) : [];
  const legalLandChoices = (p?.choices || []).filter(c => c?.action === 'land');
  const stackActive = Array.isArray(p?.stack) && p.stack.length > 0;
  const inOwnMain = /\bmain\b/iu.test(p?.context || '') && Boolean(you.is_active || /\(Steve\)|YOUR_MAIN/iu.test(p?.context || ''));
  const playedThisTurn = landPlayedInCurrentTurn(recent, you.name);

  let landPlay;
  if (legalLandChoices.length > 0) {
    landPlay = {
      status: 'available_now',
      choices: legalLandChoices.map(c => ({ id: c.id, name: c.name })),
      text: `Land play: available now (${legalLandChoices.map(c => `${c.id} ${c.name}`).join(', ')}).`,
    };
  } else if (!hand) {
    landPlay = { status: 'unknown', choices: [], text: 'Land play: unknown (hand unavailable).' };
  } else if (!handLands.length) {
    landPlay = { status: 'none_in_hand', choices: [], text: 'Land play: no land card in hand.' };
  } else if (isPriority(p) && inOwnMain && !stackActive) {
    landPlay = {
      status: 'unavailable_now',
      choices: [],
      text: `Land play: none legal right now (${handLands.map(c => `${c.id} ${c.name}`).join(', ')} in hand cannot be played — land drop already spent or restricted this turn).`,
    };
  } else if (playedThisTurn) {
    landPlay = {
      status: 'spent_unless_extra_allowed',
      choices: [],
      text: `Land play: not offered now; recent history shows you already played ${playedThisTurn} this turn (${handLands.map(c => `${c.id} ${c.name}`).join(', ')} in hand cannot be played without an additional-land effect${stackActive ? '; stack is also active' : ''}).`,
    };
  } else {
    landPlay = {
      status: 'unknown',
      choices: [],
      text: `Land play: not offered at this stop (${handLands.map(c => `${c.id} ${c.name}`).join(', ')} in hand; timing or stack restricts land plays right now).`,
    };
  }

  const bf = Array.isArray(you.battlefield) ? you.battlefield : [];
  const untappedLands = bf.filter(c => isLandCard(c) && !c.tapped);
  const untappedBasics = ownUntappedBasics(you);
  const untappedNonbasics = untappedLands.filter(c => !Object.hasOwn(basicMana, c.name) || c.card_types?.includes('Creature'));
  const manaPerms = bf.filter(isManaPermanent);
  const untappedCreatureMana = manaPerms.filter(c => !c.tapped && isCreatureCard(c));
  const untappedOtherMana = manaPerms.filter(c => !c.tapped && !isCreatureCard(c));
  const tappedManaPerms = manaPerms.filter(c => c.tapped);

  const colorCounts = {};
  for (const b of untappedBasics) colorCounts[b.color] = (colorCounts[b.color] || 0) + 1;
  const colorSummary = Object.entries(colorCounts).map(([col, n]) => `${col}×${n}`).join(', ') || 'none';

  const manaParts = [`${untappedLands.length} untapped land${untappedLands.length === 1 ? '' : 's'} (known basic mana: ${colorSummary}${untappedNonbasics.length ? `; +${untappedNonbasics.length} nonbasic/conditional` : ''})`];
  if (untappedCreatureMana.length) {
    manaParts.push(`untapped creature mana: ${untappedCreatureMana.map(c => `${c.id} ${c.name}`).join(', ')} (tapping removes untapped blocker availability)`);
  }
  if (untappedOtherMana.length) {
    manaParts.push(`untapped noncreature mana: ${untappedOtherMana.map(c => `${c.id} ${c.name}`).join(', ')}`);
  }
  if (tappedManaPerms.length) {
    manaParts.push(`tapped mana permanents: ${tappedManaPerms.map(c => `${c.id} ${c.name}`).join(', ')} (unavailable now)`);
  }
  const pool = landManaPool(bf);
  const total = pool.sources.reduce((sum, src) => sum + src.amount, 0);
  const colorsOf = sources => {
    const made = [...new Set(sources.flatMap(src => src.colors))];
    const missing = COLORS.filter(col => !made.includes(col));
    return `makes ${made.length ? made.join('/') : 'nothing'}${missing.length ? `; no ${missing.join('/')}` : ''}`;
  };
  if (pool.sources.length) {
    manaParts.push(`untapped lands make up to ${total} mana now (${colorsOf(pool.sources)})${pool.unread ? `; ${pool.unread} land${pool.unread === 1 ? '' : 's'} with unread mana text` : ''}`);
  }
  const handById = new Map((hand ?? []).map(card => [card.id, card]));
  const afterDrops = legalLandChoices.map(choice => {
    const card = handById.get(choice.id) ?? choice;
    const next = [...bf, { ...card, tapped: false, card_types: card.card_types ?? ['Land'], is_land: true }];
    const after = landManaPool(next);
    return { id: choice.id, name: choice.name, sources: after.sources, total: after.sources.reduce((sum, src) => sum + src.amount, 0) };
  });
  const distinct = afterDrops.filter((drop, i) => afterDrops.findIndex(other => other.name === drop.name) === i);
  for (const drop of distinct) {
    if (drop.total !== total || drop.sources.length > pool.sources.length) {
      manaParts.push(`after playing ${drop.id} ${drop.name}: up to ${drop.total} (${colorsOf(drop.sources)})`);
    }
  }
  const visibleMana = liveMana(you);
  const liveText = describeLiveMana(visibleMana, { perSource: true });
  const manaText = `Mana sources: ${manaParts.join('; ')}.${liveText ? `\n${liveText}` : ''}`;

  const legalBasicLandDrops = legalLandChoices
    .filter(c => Object.hasOwn(basicMana, c.name))
    .map(c => ({ id: c.id, name: c.name, color: basicMana[c.name] }));

  const modeNote = paymentNote(bf, you.mana_pool, you.graveyard);
  const checkSpell = card => {
    const cost = String(card.mana_cost ?? '').toUpperCase();
    const fixed = Boolean(cost && /^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(cost) && !/ \/\/ /u.test(card.name || ''));
    if (!fixed) {
      return { id: card.id, name: card.name, cost, status: 'unknown', text: `${card.id} ${card.name}${cost ? ` ${cost}` : ''}: unknown here (variable or alternate cost).` };
    }
    // Environment 105: with affinity the printed cost isn't the price. The cast line has known this since 101.
    const facts = spellFacts(card.name, card);
    if (facts.affinity) {
      const paid = paymentCheck(bf, you.mana_pool, you.graveyard)(cost, facts);
      if (paid.reduced) {
        const text = `${card.id} ${card.name} ${cost}${paid.note}`;
        if (paid.state === 'payable') return { id: card.id, name: card.name, cost, status: 'available_now', text: `${text}. Leave mana_plan out.` };
        const drop = distinct.find(d => !landPaymentGap(paid.reduced, d.sources).length);
        if (drop) return { id: card.id, name: card.name, cost, status: 'conditional_on_land_play', land: { id: drop.id, name: drop.name }, text: `${text}; payable from lands after playing ${drop.id} ${drop.name}.` };
        return { id: card.id, name: card.name, cost, status: paid.state === 'unchecked' ? 'conditional_or_unknown' : 'unpayable_now', text: `${text}.` };
      }
    }
    // Environment 49: a strict plan from any source strict payment can use (lands, rocks), not basic lands alone.
    // Untapped mana creatures are left out so the plan keeps them as blockers.
    const keepCreatures = untappedCreatureMana.map(c => c.id);
    const preserveNote = untappedCreatureMana.length ? ` — preserves ${untappedCreatureMana.map(c => c.name).join(', ')} untapped` : '';
    const excessNote = plan => plan.excess.length ? `; leaves {${plan.excess.join('}{')}} in your pool` : '';
    const direct = planFromSources(cost, [{ ...you, is_you: true }], { exclude: keepCreatures });
    if (direct) {
      return {
        id: card.id, name: card.name, cost, status: 'available_now', mana_plan: direct.plan,
        text: `${card.id} ${card.name} ${cost}: payable now with "mana_plan": "${direct.plan.join(',')}"${excessNote(direct)}${preserveNote}.`,
      };
    }
    const spell = facts;
    const live = paymentExample(cost, liveMana(you, null, spell));
    if (live) {
      return { id: card.id, name: card.name, cost, status: 'available_now',
        text: `${card.id} ${card.name} ${cost}: visible payment uses ${live}.` };
    }
    if (spell.improvise || spell.convoke || spell.delve) {
      const paid = paymentCheck(bf, you.mana_pool, you.graveyard)(cost, spell);
      if (paid.state === 'payable') return { id: card.id, name: card.name, cost, status: 'available_now', text: `${card.id} ${card.name} ${cost}${paid.note}. Leave mana_plan out.` };
    }
    for (const drop of legalBasicLandDrops) {
      const played = { id: drop.id, name: drop.name, tapped: false, rules: [`{T}: Add {${drop.color}}.`] };
      const afterDrop = planFromSources(cost, [{ ...you, is_you: true, battlefield: [...bf, played] }], { exclude: keepCreatures });
      if (afterDrop) {
        return {
          id: card.id, name: card.name, cost, status: 'conditional_on_land_play', land: drop, mana_plan: afterDrop.plan,
          text: `${card.id} ${card.name} ${cost}: conditional — payable with "mana_plan": "${afterDrop.plan.join(',')}" after playing ${drop.id} ${drop.name}${excessNote(afterDrop)}${preserveNote}.`,
        };
      }
    }
    if (pool.sources.length > untappedBasics.length) {
      const judged = landManaPool(bf, spell).sources;
      const gap = landPaymentGap(cost, judged);
      if (!gap.length) {
        return { id: card.id, name: card.name, cost, status: 'available_now',
          text: `${card.id} ${card.name} ${cost}: payable now from untapped lands.` };
      }
      const drop = distinct.find(d => !landPaymentGap(cost, d.sources).length);
      if (drop) {
        return { id: card.id, name: card.name, cost, status: 'conditional_on_land_play', land: { id: drop.id, name: drop.name },
          text: `${card.id} ${card.name} ${cost}: conditional — payable from lands after playing ${drop.id} ${drop.name}.` };
      }
      const colors = gap.filter(col => col !== 'generic');
      if (!untappedOtherMana.length && !untappedCreatureMana.length && !pool.unread) {
        return { id: card.id, name: card.name, cost, status: 'unpayable_now',
          // Environment 108: judged against this card, so Cavern of Souls on Merfolk makes U for a Merfolk. One Cavern
          // for a three-drop is short of mana, not of blue (2026-12-29_18-26-52, turn 2).
          text: `${card.id} ${card.name} ${cost}: not payable from your lands${shortOf(colors, judged, card, total)}.` };
      }
    }
    if (untappedNonbasics.length || untappedOtherMana.length || untappedCreatureMana.length) {
      return {
        id: card.id, name: card.name, cost, status: 'conditional_or_unknown',
        text: `${card.id} ${card.name} ${cost}: no strict plan from your untapped sources (it may need a mana ability strict payment can't use yet; auto-tap may still pay it).`,
      };
    }
    return {
      id: card.id, name: card.name, cost, status: 'unpayable_now',
      text: `${card.id} ${card.name} ${cost}: unpayable from your untapped mana sources now.`,
    };
  };
  // Environment 106: warp and the like are ways to cast it too, and a warped card waits in exile with its full cost.
  const spellChecks = [
    ...handSpells.map(card => {
      const check = checkSpell(card);
      const modes = castModes(cleanRules(card.rules), modeNote, { hand: hand?.filter(c => c !== card), yourTurn: you.is_active });
      return modes.length ? { ...check, text: `${check.text.replace(/\.$/u, '')}; ${modes.join('; ')}.` } : check;
    }),
    ...warpedCards(you).map(card => {
      const check = checkSpell(card);
      return { ...check, zone: 'exile', text: `${check.text.replace(/\.$/u, '')} (${WARPED}).` };
    }),
  ];

  const myUntappedCreatures = bf.filter(c => isCreatureCard(c) && !c.tapped);
  const myLife = Number(you.life);
  const pressure = opponents.map(opp => {
    const oppBf = Array.isArray(opp.battlefield) ? opp.battlefield : null;
    if (!oppBf) return { opponent: opp.name, status: 'unknown', text: `${opp.name}: battlefield unavailable.` };
    const oppCreatures = oppBf.filter(isCreatureCard);
    const numP = c => { const n = Number(c.power); return Number.isFinite(n) ? n : 0; };
    const totalPower = oppCreatures.reduce((s, c) => s + numP(c), 0);
    const untappedPower = oppCreatures.filter(c => !c.tapped).reduce((s, c) => s + numP(c), 0);
    const tappedPower = totalPower - untappedPower;
    const rawLethalPressure = Number.isFinite(myLife) && myLife > 0 && totalPower >= myLife;
    return {
      opponent: opp.name,
      creatures: oppCreatures.length,
      total_printed_power: totalPower,
      untapped_printed_power: untappedPower,
      tapped_printed_power: tappedPower,
      raw_lethal_pressure: rawLethalPressure,
      text: `Raw opposing board pressure (printed power only; blockers, summoning sickness, and combat abilities not simulated): ${opp.name} controls ${oppCreatures.length} creature${oppCreatures.length === 1 ? '' : 's'} totaling ${totalPower} printed power (${untappedPower} untapped, ${tappedPower} tapped) vs your ${you.life} life and ${myUntappedCreatures.length} untapped creature${myUntappedCreatures.length === 1 ? '' : 's'}.`,
    };
  });

  const commanderChecks = (p.choices ?? []).flatMap(choice => {
    const cast = commandZoneCast(p, choice);
    if (!cast) return [];
    const example = paymentExample(cast.cost, visibleMana);
    return [`  - ${cast.card.id} ${cast.card.name}: cast from the command zone${cast.cost ? ` for ${cast.cost}` : ''}.${example ? ` Visible payment uses ${example}.` : ' No payment verified from the visible sources.'}`];
  });
  const sourceRules = new Map(bf.map(card => [String(card.id), cleanRules(card.rules)]));
  const activationCosts = (p.choices ?? []).filter(choice => choice.action === 'activate' && sourceRules.has(String(choice.id)))
    .flatMap(choice => activeAbilities(choice, sourceRules).flatMap(text => {
      const colon = text.indexOf(':');
      if (colon < 0 || /^\s*Add\b/iu.test(text.slice(colon + 1))) return [];
      return [`  - ${choice.id} ${choice.name}: pay ${text.slice(0, colon)} → ${text.slice(colon + 1).trim()}`];
    })).slice(0, 6);
  return { landPlay, manaText, spellChecks, commanderChecks, activationCosts, pressure, untappedBasics, untappedCreatureMana };
}

export function renderTurnFeasibility(p, opts = {}) {
  const f = turnFeasibility(p, opts);
  if (!f) return '';
  const lines = [f.landPlay.text, f.manaText];
  if (f.spellChecks.length) {
    lines.push('Hand spell costs vs your lands:', ...f.spellChecks.map(s => `  - ${s.text}`));
  }
  if (f.commanderChecks.length) lines.push('Commander casts offered:', ...f.commanderChecks);
  if (f.activationCosts.length) lines.push('Activated abilities offered with their costs:', ...f.activationCosts);
  for (const pr of f.pressure) lines.push(pr.text);
  return lines.join('\n');
}

/** "{T}, Pay 1 life, Sacrifice {this}: Search your library for a Mountain or Plains card…": a fetch, or null. */
function fetchAbility(card) {
  const lines = (Array.isArray(card?.rules) && card.rules.length ? card.rules : String(catalogCard(card?.name)?.text ?? '').split('\n'))
    .map(l => String(l).replace(/\{this\}/gu, card.name).replace(/^\(|\)$/gu, ''));
  if (lines.some(l => /^\{T\}: Add\b/u.test(l.trim()))) return null;
  for (const l of lines) {
    const m = /^(.*?Sacrifice [^:]+):\s*Search your library for (an? )?(.+? card)/u.exec(l.trim());
    if (m) return { cost: m[1].replace(/\{T\}/u, 'tap').replace(/Sacrifice .+$/u, 'sacrifice').replace(/, /gu, ', ').toLowerCase(), finds: `${m[2] ?? ''}${m[3]}` };
  }
  return null;
}

/**
 * Direct mana vs accessible mana (environment 37, 2026-12-18). Gemma 12B read "Untapped lands (2): p10 Arid Mesa,
 * p25 Bloodstained Mire" as two mana and never cracked them, so Dragon's Rage Channeler waited until turn 3. A fetch
 * makes no mana; it is an action. What it fetches, and whether that enters untapped, is not promised.
 */
/** "{B} or {R}", "{C}", "{C}{C}": one land's mana in symbols. */
function manaWords(m) {
  const base = m.options?.length ? m.options.map(o => o.map(col => `{${col}}`).join('')).filter((v, i, a) => a.indexOf(v) === i).join(' or ')
    : m.colors.map(col => `{${col}}`.repeat(m.amount)).join(' or ');
  // Environment 87: restricted mana is part of what the land makes ("or one mana of any color only to cast a creature
  // spell of the chosen type"); the land's chosen type is in its label.
  return m.restricted?.length ? `${base}, or ${m.restricted.join(', or ')}` : base;
}

function directManaLines(untapped, battlefield) {
  let direct = 0;
  let unread = 0;
  const fetches = [];
  for (const c of untapped) {
    const made = landMana(c, battlefield);
    if (made) { direct += made.amount; continue; }
    const f = fetchAbility(c);
    if (f) fetches.push({ c, f }); else unread += 1;
  }
  if (!untapped.length) return [];
  // Environment 80 (Brad, 2026-12-23): what each land makes, in so many words. In the Jund gauntlet 21 passes said
  // "only one untapped land and no mana" with a Swamp, Blood Crypt or Urza's Saga untapped; a Saga's line said only
  // "p20 Urza's Saga [counters …]".
  const each = untapped.map(c => { const m = landMana(c, battlefield); return m ? `${c.id} ${c.name} ${manaWords(m)}` : null; }).filter(Boolean);
  const out = [`Mana your untapped lands make now: ${direct}${each.length ? ` (${each.join('; ')})` : ''}${unread ? `, plus ${unread} land${unread === 1 ? '' : 's'} whose mana isn't read` : ''}`];
  if (fetches.length) {
    out.push(`Available fetch activations (${fetches.length}):`);
    for (const { c, f } of fetches) {
      out.push(`  ${c.id} ${c.name}: direct mana none. Available action: ${f.cost} to search for ${f.finds}. Potential mana: depends on the land fetched and how it enters.`);
    }
  }
  return out;
}

function manaBlock(you, board = null) {
  if (!you) return '';
  const lands = (you.battlefield || []).filter(isLandCard);
  const untapped = lands.filter((c) => !c.tapped);
  const tapped = lands.filter((c) => c.tapped);
  const fmt = (c) => landLabel(c, board);
  const lines = [`Untapped lands (${untapped.length}): ${untapped.length ? untapped.map(fmt).join(', ') : 'none'}`];
  if (tapped.length) lines.push(`Tapped lands (${tapped.length}): ${tapped.map(fmt).join(', ')}`);
  lines.push(...directManaLines(untapped, you.battlefield || []));
  const poolEntries = Object.entries(you.mana_pool ?? {}).filter(([, n]) => Number(n) > 0);
  if (poolEntries.length) {
    lines.push(`Mana pool (floating): ${poolEntries.map(([col, n]) => `{${col}}:${Number(n)}`).join(' ')}`);
  }
  const manaPerms = (you.battlefield || []).filter(isManaPermanent)
    .sort((a, b) => Number(Boolean(a.tapped)) - Number(Boolean(b.tapped)));
  if (manaPerms.length) {
    lines.push(`Nonland mana sources (${manaPerms.length}):`);
    for (const c of manaPerms) lines.push(cardLine(c, { showRules: false, showTapState: true }));
  }
  return lines.join('\n');
}

/** Total mana value of a cost like "{1}{B}{R}{G}" (hybrid and Phyrexian count 1, X counts 0). */
function costValue(cost) {
  return [...String(cost || '').matchAll(/\{([^}]+)\}/gu)].reduce((sum, [, sym]) => sum + (/^\d+$/u.test(sym) ? Number(sym) : /^X$/iu.test(sym) ? 0 : 1), 0);
}

/**
 * Each commander's rules, where it is, and what its next cast costs (environment 52, 2026-12-20). Until then the
 * command zone was names only: in game 2026-12-20_01-33-36 the planner set "Ramp via lands, then deploy value
 * threats" on turn 1 without ever seeing Hearthhull's land-sacrifice and Station text, and named that engine as the
 * strategy only on turn 10. This is what the table shows both players; nothing here is advice.
 * choices: the pending decision's legal choices, to say whether his commander can be cast right now.
 */
export function commanderLines(p, { choices = null } = {}) {
  // XMage drops "commanders" once the command zone is empty, but tags the card itself with a "Commander" rules line.
  const tagged = [...(p.battlefield || []), ...(p.exile || []), ...(p.graveyard || [])]
    .filter(c => typeof c === 'object' && (c.rules || []).some(r => /^Commander\b/u.test(String(r)))).map(c => c.name);
  const names = [...new Set([...(p.commanders || []), ...(p.command_zone || []).map(c => c.name), ...tagged].filter(Boolean))];
  if (!names.length) return [];
  const whose = p.is_you ? 'your commander' : `${p.name}'s commander`;
  const casts = Number.isInteger(p.commander_tax) ? p.commander_tax : 0;
  const tax = casts * 2;
  const where = name => {
    if ((p.command_zone || []).some(c => c.name === name)) return 'command zone';
    if ((p.battlefield || []).some(c => c.name === name)) return 'battlefield';
    if ((p.graveyard || []).some(c => (c.name ?? c) === name)) return 'graveyard';
    if ((p.exile || []).some(c => (c.name ?? c) === name)) return 'exile';
    if ((p.hand || []).some(c => c.name === name)) return 'hand';
    return null;
  };
  const castsText = `cast from the command zone ${casts} time${casts === 1 ? '' : 's'} so far`;
  const lines = [];
  for (const name of names) {
    const zone = where(name);
    const card = (p.command_zone || []).find(c => c.name === name);
    const info = catalogCard(name);
    const faces = String(info?.name || '').split(' // ');
    if (zone === 'command zone' && card) {
      lines.push(card.id ? cardLine(card) : cardLine({ ...card, id: '' }).replace(/^(\s*(?:\[[^\]]*\] )?) /u, '$1'));
      if (info?.type) lines.push(`    Type: ${String(info.type).split(' // ')[0]}`);
      if (faces.length > 1) {
        // A double-faced commander: XMage shows the front; the back is part of what the card can do.
        const costs = String(info.cost || '').split(' // ');
        const types = String(info.type || '').split(' // ');
        const texts = String(info.text || '').split(' // ');
        for (let i = 1; i < faces.length; i++) {
          lines.push(`    Other face: ${faces[i]}${costs[i] ? ` ${costs[i]}` : ''}${types[i] ? ` (${types[i]})` : ''}${texts[i] ? ` — ${texts[i].replace(/\n/gu, ' / ')}` : ''}`);
        }
      }
      const cost = card.mana_cost
        ? `${card.mana_cost}${tax ? ` plus {${tax}} commander tax (mana value ${costValue(card.mana_cost) + tax})` : ` (mana value ${costValue(card.mana_cost)}, no commander tax yet)`}`
        : 'not reported';
      let availability = '';
      if (p.is_you && Array.isArray(choices) && choices.length) {
        const offered = choices.some(c => c.id === card.id && (c.action === 'cast' || (c.playable_abilities || []).some(a => /^Cast\b/iu.test(a))));
        availability = offered ? ' It can be cast right now (it is among the legal choices).' : ' It is not among the legal choices right now.';
      }
      lines.push(`    ${whose}, in the command zone; ${castsText}. Next cast costs ${cost}.${availability}`);
    } else {
      // Tax is {2} per earlier cast from the command zone (rule 903.8): cast once so far, the next cast costs {2} more.
      const after = `if it goes back to the command zone, its next cast costs {${tax}} more than printed`;
      lines.push(`  ${name}: ${whose}, ${zone ? `on the ${zone === 'battlefield' ? 'battlefield' : `${zone}`}` : 'not in view'}; ${castsText}; ${after}.`);
    }
  }
  return lines;
}

function playerBlock(p, { includeHand = true, board = null, choices = null } = {}) {
  // Environment 65: each side opens with a divider saying whose it is, his own first.
  const who = p.is_you ? `══ YOUR SIDE: ${p.name} (you) ══` : `══ OPPONENT: ${p.name} ══`;
  const side = p.is_you ? 'you' : 'opponent';
  const controller = p.is_you ? null : p.name;
  // Four-player Commander (2026-12-21): a player who lost stays on XMage's board; nothing of theirs can matter now.
  if (seatOut(p) && !p.is_you) return [`${who} OUT OF THE GAME (lost${Number(p.life) <= 0 ? ` at ${p.life} life` : ''}).`].join('\n');
  // Environment 108: energy, poison and the like sit on the player. Energy decides what Galvanic Discharge can kill.
  const held = Object.entries(p.counters ?? {}).filter(([, n]) => Number(n) > 0).map(([kind, n]) => `, ${kind} ${n}`).join('');
  const lines = [`${who} life ${p.life}${held}, library ${p.library_size}, hand ${p.hand_size ?? (p.hand || []).length}${p.is_active ? (p.is_you ? ', active player (your turn)' : ', active player (their turn)') : ''}`];
  const permanentLines = (cards) => groupedLines(cards, c => ({ showTapState: true, permanent: true, side, controller, facts: board ? permanentFacts(c, board, p) : [] }));
  const commander = commanderLines(p, { choices });
  if (commander.length) lines.push(' Commander:', ...commander);
  if (includeHand && p.is_you && p.hand?.length) {
    lines.push(' Hand:');
    for (const c of p.hand) lines.push(cardLine(c, { facts: handFacts(c, board) }));
  }
  if (p.battlefield?.length) {
    const creatures = p.battlefield.filter(isCreatureCard)
      .sort((a, b) => Number(Boolean(a.tapped)) - Number(Boolean(b.tapped)));
    const otherNonlands = p.battlefield.filter((c) => !isLandCard(c) && !isCreatureCard(c))
      .sort((a, b) => Number(Boolean(a.tapped)) - Number(Boolean(b.tapped)));
    const lands = p.battlefield.filter(isLandCard);
    if (creatures.length) {
      lines.push(` ${p.is_you ? 'Your creatures' : `${p.name}'s creatures`} (${creatures.length}):`);
      lines.push(...permanentLines(creatures));
    }
    if (otherNonlands.length) {
      lines.push(` ${p.is_you ? 'Your other permanents' : `${p.name}'s other permanents`} (${otherNonlands.length}):`);
      lines.push(...permanentLines(otherNonlands));
    }
    if (lands.length) {
      // Land types (environment 35): "Hallowed Fountain (Plains Island)" is an Island for islandwalk.
      const describeLand = c => {
        const links = attachmentFacts(c);
        return landLabel(c, board) + (links.length ? ` [${links.join(', ')}]` : '');
      };
      const untapped = lands.filter(c => !c.tapped).map(describeLand);
      const tapped = lands.filter(c => c.tapped).map(describeLand);
      const parts = [];
      if (untapped.length) parts.push(`untapped (${untapped.length}): ${untapped.join(', ')}`);
      if (tapped.length) parts.push(`tapped (${tapped.length}): ${tapped.join(', ')}`);
      lines.push(` Lands: ${parts.join(' | ')}`);
    }
  }
  if (p.graveyard?.length) lines.push(` Graveyard: ${p.graveyard.map((c) => c.name).join(', ')}`);
  // Exile with ids and rules (environment 27): Agatha's Soul Cauldron grants the abilities of exiled creature cards,
  // and foretold or adventure cards are cast from there, so names alone hid what the zone can do.
  if (p.exile?.length) {
    lines.push(` Exile (${p.exile.length}):`);
    // XMage sends no cost for exiled cards; the catalog's makes a castable one read as what it costs (environment 31).
    for (const c of p.exile) {
      const line = cardLine(c.mana_cost ? c : { ...c, mana_cost: catalogCard(c.name)?.cost || undefined });
      // Environment 45: a card he suspended says so (suspends.mjs), so Rift Bolt in exile reads as coming, not gone.
      lines.push(c.suspend_note ? line.replace(/^ {2}/u, `  [${c.suspend_note}] `) : line);
    }
  }
  return lines.join('\n');
}

/** Environment 65: identical permanents in one line ("4× Beast Token (ids p78, p98, p120, p145) 4/4"). Cards group
 * only when everything shown for them but the id is the same: state, counters, attachments, facts and text. */
function groupedLines(cards, optsFor) {
  const groups = new Map();
  for (const c of cards) {
    const opts = optsFor(c);
    const key = cardLine({ ...c, id: '#' }, opts);
    if (groups.has(key)) groups.get(key).cards.push(c);
    else groups.set(key, { opts, cards: [c] });
  }
  return [...groups.values()].map(g => cardLine(g.cards[0], { ...g.opts, ids: g.cards.length > 1 ? g.cards.map(c => c.id) : null }));
}

const ACTION_WORDS = { land: 'play land', cast: 'cast', activate: 'activate', attack: 'attack with', block: 'block with' };

/** The bridge can label a spell outside the hand as "activate". Match its cast option to the exiled object by ID. */
export function exileCast(p, choice) {
  if (!isPriority(p) || choice?.id == null) return null;
  const abilities = choice.playable_abilities ?? [];
  const isCast = choice.action === 'cast' ||
    (choice.action === 'activate' && abilities.length > 0 && abilities.every(ability => /^cast\s/iu.test(ability)));
  if (!isCast) return null;
  const id = String(choice.id);
  return (p.board ?? []).flatMap(player => player.exile ?? []).find(card => card.id != null && String(card.id) === id) ?? null;
}

/** One legal choice, with its answer set apart in quotes at the end. Game 2 showed that a
 * line starting "p13: land Mountain" gets copied whole; the quoted id is the thing to copy. */
/**
 * The abilities an activate option can use now, in full (environment 32). XMage sends them as playable_abilities, cut at
 * about 50 characters ("{1}: Permanents your opponents control lose hexpr..."), and the prompt showed only
 * "Shadowspear (activate)". Steve never equipped Shadowspear in 77 games: Equip {2} was offered 25 times in five
 * games, and he only ever clicked in for the hexproof ability. A cut-off ability is completed from the card's rules.
 */
function activeAbilities(c, rulesById) {
  const offered = Array.isArray(c.playable_abilities) ? c.playable_abilities.map(a => String(a).trim()).filter(Boolean) : [];
  if (!offered.length) return [];
  const rules = (rulesById?.get(String(c.id)) ?? []).flatMap(r => [r.replace(/\{this\}/gu, c.name ?? ''), r]);
  return offered.map(ability => {
    if (!ability.endsWith('...')) return ability;
    const head = ability.slice(0, -3).replace(/\{this\}/gu, c.name ?? '');
    return rules.find(r => r.startsWith(head)) ?? ability;
  });
}

const COST = '((?:\\{[^}]+\\})+)';
/**
 * Other ways a card in hand can be cast, from its own rules (environment 38, 2026-12-18). The option read "Rift Bolt
 * (cast, {2}{R})" though XMage offered it for suspend's {R}: Gemma passed twice on turn 1 with "cannot cast Rift Bolt",
 * and later said casting it "will win the game immediately" when it was suspended to the next upkeep.
 */
export function castModes(rules = [], pay = null, { hand = null, yourTurn = null } = {}) {
  const out = freeModes(rules, hand, yourTurn);
  const note = (cost) => (pay ? pay(cost) : '');
  for (const raw of rules) {
    const r = String(raw).replace(/&mdash;|—|–/gu, '-');
    let m;
    if ((m = new RegExp(`^Suspend (\\d+)\\s*-\\s*${COST}`, 'u').exec(r))) {
      const n = Number(m[1]);
      out.push(`or suspend ${n} for ${m[2]}${note(m[2])}: cast free ${n === 1 ? 'at your next upkeep' : `after ${n} of your upkeeps`}, not now`);
    } else if ((m = new RegExp(`^Evoke ${COST}`, 'u').exec(r))) out.push(`or evoke for ${m[1]}${note(m[1])}: sacrificed as it enters`);
    else if ((m = new RegExp(`^Spectacle ${COST}`, 'u').exec(r))) out.push(`or spectacle for ${m[1]}${note(m[1])} if an opponent lost life this turn`);
    else if ((m = new RegExp(`^Dash ${COST}`, 'u').exec(r))) out.push(`or dash for ${m[1]}${note(m[1])}: haste, back to hand at the end step`);
    else if ((m = new RegExp(`^Overload ${COST}`, 'u').exec(r))) out.push(`or overload for ${m[1]}${note(m[1])}: "each" instead of "target"`);
    else if ((m = new RegExp(`^Blitz ${COST}`, 'u').exec(r))) out.push(`or blitz for ${m[1]}${note(m[1])}: haste, sacrificed at the end step, draws a card when it dies`);
    else if ((m = new RegExp(`^Emerge ${COST}`, 'u').exec(r))) out.push(`or emerge for ${m[1]}${note(m[1])} by sacrificing a creature, less its mana value`);
    else if ((m = new RegExp(`^Warp ${COST}`, 'u').exec(r))) out.push(`or warp for ${m[1]}${pay ? hybridNote(m[1], pay) : ''}: exiled at the end step, and you can cast it from exile on a later turn`);
  }
  return out;
}

const COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
/**
 * Ways to cast a card by exiling others from hand (environment 110): "Evoke-Exile a white card from your hand" (Solitude)
 * and "you may exile a blue card from your hand rather than pay this spell's mana cost" (Force of Negation). Both were
 * offered as "not payable from your untapped lands" and nothing more. `hand` is the rest of his hand.
 */
function freeModes(rules, hand, yourTurn) {
  const out = [];
  for (const raw of rules) {
    const r = decodeEntities(String(raw));
    const m = /^(Evoke)\s*[—–-]\s*Exile (an?|two) (white|blue|black|red|green) cards? from your hand/iu.exec(r)
      ?? /^(If it's not your turn, )?you may (?:pay (\d+) life and )?exile (an?|two) (white|blue|black|red|green) cards? from your hand rather than pay this spell's mana cost/iu.exec(r);
    if (!m) continue;
    const evoke = m.length === 4;
    const [life, count, color] = evoke ? [null, m[2], m[3]] : [m[2], m[3], m[4]];
    const n = count.toLowerCase() === 'two' ? 2 : 1;
    const what = `${life ? `paying ${life} life and ` : ''}exiling ${count} ${color} card${n > 1 ? 's' : ''} from your hand`;
    const can = hand?.filter(c => creatureColors(c)?.includes(COLOR_WORDS[color.toLowerCase()]));
    const wrongTurn = !evoke && m[1] && yourTurn === true;
    const note = wrongTurn ? ", but only on another player's turn: not now"
      : !can ? '' : can.length < n ? `, but you hold ${can.length ? `only ${can.length}` : 'no other one'}: not now` : ` (you hold ${can.map(c => `${c.id} ${c.name}`).join(', ')})`;
    out.push(`or ${evoke ? 'evoke' : 'cast'} for no mana by ${what}${note}${evoke ? ': sacrificed as it enters' : ''}`);
  }
  return out;
}

/** A payment note for a cost with two-color hybrid mana ({U/R}): payable if one way of reading it is (environment 101). */
function hybridNote(cost, pay) {
  let ways = [''];
  for (const pip of String(cost).match(/\{[^}]+\}/gu) ?? []) {
    const sides = /^\{([WUBRG])\/([WUBRG])\}$/u.exec(pip)?.slice(1).map(color => `{${color}}`) ?? [pip];
    ways = ways.flatMap(way => sides.map(side => way + side));
    if (ways.length > 16) return '';
  }
  const notes = ways.map(way => pay(way));
  return notes.find(note => note.startsWith(' — payable')) ?? (notes.every(note => note.startsWith(' — not payable'))
    ? (notes.length === 1 ? notes[0] : ' — not payable now') : '');
}

/**
 * Which of a card's costs his untapped lands can pay (environment 45, 2026-12-18). Game 2026-12-18_19-19-15 offered
 * "Rift Bolt (cast, {2}{R}, or suspend 1 for {R}: ...)" with two Mountains untapped. He chose it as "a direct win
 * condition if cast now" and XMage suspended it, the only mode he could pay. Returns a note for each cost, or '' when
 * the cost can't be checked (X, hybrid, Phyrexian). Other mana sources are named as not counted, never assumed.
 */
/**
 * Improvise (environment 99): each untapped artifact pays {1} of generic. One that makes mana he can read is counted as
 * mana instead, as the bridge does; creatures are tapped only when the rest falls short.
 */
function improviseCheck(cost, battlefield, mana, rocks) {
  const generic = [...String(cost).matchAll(/\{(\d+)\}/gu)].reduce((n, m) => n + Number(m[1]), 0);
  const artifacts = battlefield.filter(c => !c.tapped && c.card_types?.includes('Artifact') && !landMana(c, battlefield));
  const still = artifacts.filter(c => !c.card_types.includes('Creature'));
  const idle = [...still, ...artifacts.filter(c => c.card_types.includes('Creature'))];
  const left = n => { const g = generic - Math.min(generic, n); return `${String(cost).replace(/\{\d+\}/gu, '')}${g ? `{${g}}` : ''}` || '{0}'; };
  let gap = [];
  for (const used of [still, idle]) {
    const n = Math.min(generic, used.length);
    gap = landPaymentGap(left(n), [...mana, ...rocks]);
    if (n && !gap.length) {
      const bodies = used.slice(still.length, n).map(c => c.name);
      return { note: ` — payable with improvise: ${n} of your artifacts tap for {${n}}${bodies.length ? ` (that taps your creature${bodies.length > 1 ? 's' : ''} ${bodies.join(', ')})` : ''}${left(n) === '{0}' ? '' : `, your mana pays ${left(n)}`}` };
    }
  }
  return { gap, count: Math.min(generic, idle.length) };
}

/** Untapped creatures that make no mana right now (one that does is counted as mana), weakest first, as the bridge taps them. */
function convokers(battlefield) {
  return battlefield.filter(c => !c.tapped && c.card_types?.includes('Creature') && !landMana(c, battlefield))
    .sort((a, b) => (Number(a.power) || 0) - (Number(b.power) || 0));
}

/** A creature's colors: from the bridge, else the catalog; null for a token whose color isn't known. */
function creatureColors(card) {
  const colors = card.colors ?? (card.token ? null : catalogCard(card.name)?.colors);
  return colors == null ? null : [...String(colors).toUpperCase()].filter(c => /[WUBRG]/u.test(c));
}

/** Convoke (environment 100): a creature pays {1} or one mana of its color. A tapped creature can't block, so he is told which. */
function convokeCheck(cost, battlefield, mana) {
  const bodies = convokers(battlefield);
  const paid = used => landPaymentGap(cost, [...mana, ...used.map(c => ({ id: c.id, name: c.name, amount: 1, colors: ['C', ...(creatureColors(c) ?? [])] }))]);
  const gap = paid(bodies);
  if (gap.length) return { gap, count: bodies.length, unread: gap.some(g => g !== 'generic') ? bodies.filter(c => !creatureColors(c)) : [] };
  let used = bodies;
  for (const c of [...bodies].reverse()) if (!paid(used.filter(x => x !== c)).length) used = used.filter(x => x !== c);
  return used.length ? { note: ` — payable with convoke: ${used.length} of your creatures tap${used.length === 1 ? 's' : ''} (${used.map(c => c.name).join(', ')}) and can't block until you untap` } : { gap, count: 0, unread: [] };
}

const FROM_GRAVEYARD = /^\s*(?:flashback|escape|disturb|jump-start|retrace|aftermath|unearth|embalm|eternalize|encore|dredge|scavenge|recover|harmonize|mayhem)\b|(?:\{this\}|this card) from your graveyard/iu;

/** Delve (environment 100): each graveyard card exiled pays {1} of generic. The bridge exiles before it taps lands, and cards he can still use last. */
function delveCheck(cost, graveyard, mana) {
  const generic = [...String(cost).matchAll(/\{(\d+)\}/gu)].reduce((n, m) => n + Number(m[1]), 0);
  const left = n => `${String(cost).replace(/\{\d+\}/gu, '')}${generic > n ? `{${generic - n}}` : ''}`;
  let gap = [];
  const free = graveyard.filter(c => !(c.rules ?? []).some(r => FROM_GRAVEYARD.test(r)));
  for (const cards of [free, graveyard]) {
    const n = Math.min(generic, cards.length);
    gap = landPaymentGap(left(n), mana);
    if (n && !gap.length) return { note: ` — payable with delve: exiles ${n} of the ${graveyard.length} card${graveyard.length > 1 ? 's' : ''} in your graveyard for {${n}}${cards !== free && n > free.length ? ', some of which you could still use from there' : ''}${left(n) ? `, your mana pays ${left(n)}` : ''}` };
  }
  return { gap, count: Math.min(generic, graveyard.length) };
}

/** What can pay {1} besides mana for this spell, as mana options, so X counts it (Chord of Calling). `unread`: a creature's color is unknown. */
function helperOptions(spell, seat) {
  const field = seat?.battlefield ?? [];
  if (spell?.convoke) {
    const bodies = convokers(field);
    return { word: 'creature', options: bodies.map(c => [['C'], ...(creatureColors(c) ?? []).map(col => [col])]), unread: bodies.some(c => !creatureColors(c)) };
  }
  if (spell?.improvise) return { word: 'artifact', options: field.filter(c => !c.tapped && c.card_types?.includes('Artifact') && !landMana(c, field)).map(() => [['C']]) };
  if (spell?.delve) return { word: 'graveyard card', options: (seat?.graveyard ?? []).map(() => [['C']]) };
  return null;
}

export function paymentCheck(battlefield = [], manaPool = {}, graveyard = []) {
  const pool = landManaPool(battlefield);
  const lands = pool.sources.reduce((n, s) => n + s.amount, 0);
  // 2026-12-23 (harness report): mana already floating counts. Game 2026-12-23_22-39-11 had {R}x6 in the pool and every
  // land tapped; both of Ragavan's costs said "not payable (missing {R})", and Gemma answered "no" 26 times.
  const floating = Object.entries(manaPool ?? {}).map(([col, n]) => [String(col).toUpperCase(), Number(n)])
    .filter(([col, n]) => /^[WUBRGC]$/u.test(col) && n > 0).map(([col, n]) => ({ colors: [col], amount: n }));
  const floatTotal = floating.reduce((n, s) => n + s.amount, 0);
  const from = floatTotal ? 'your untapped lands and floating mana' : 'your untapped lands';
  const make = floatTotal ? `they make ${lands}, plus ${floatTotal} floating` : `they make ${lands}`;
  // Environment 89: mana creatures, rocks and animated lands are counted when their mana is read; the bridge taps them
  // to pay. Birds of Paradise "not counted" left Ohran Viper "missing {G}" with the {G} on the table (2026-12-24_02-59-40
  // #109). A source the bridge could tap but the reader can't read makes the answer "maybe", never "not payable"; one
  // whose ability itself costs mana (Chromatic Star) is only named, because the bridge won't tap it by itself.
  const others = battlefield.filter(c => !c.tapped && (isManaPermanent(c) || (isLandCard(c) && c.card_types?.includes('Creature'))));
  const unreadTap = c => liveManaAbilities(c, battlefield).some(a => a.options === null && /^\{T\}/u.test(a.cost) && !/\{[\dWUBRGC]\}/u.test(a.cost)
    && !/Spend this mana only/iu.test(a.line));
  const unreadSources = [...battlefield.filter(c => isLandCard(c) && !c.tapped && !c.card_types?.includes('Creature') && !landMana(c, battlefield)), ...others.filter(c => !landMana(c, battlefield))]
    .filter(unreadTap);
  const uncounted = [...others.filter(c => !landMana(c, battlefield) && !liveManaAbilities(c, battlefield).every(a => a.unavailable)).map(c => c.name),
    ...(pool.unread ? ['lands whose mana is unread'] : [])];
  const caveat = uncounted.length ? `; ${uncounted.join(', ')} not counted` : '';
  const check = (cost, spell = null) => {
    // Environment 101: affinity comes off the generic part first. Emry read "not payable" at {2}{U} with two artifacts out.
    const generic = Number(/\{(\d+)\}/u.exec(String(cost))?.[1] ?? 0);
    const off = spell?.affinity ? Math.min(generic, battlefield.filter(c => c.card_types?.includes('Artifact')).length) : 0;
    if (off) {
      const now = String(cost).replace(/\{\d+\}/u, generic > off ? `{${generic - off}}` : '') || '{0}';
      const result = check(now, { ...spell, affinity: false });
      return { ...result, reduced: now, note: ` — costs ${now} now, with {${off}} off for your artifacts${result.note}` };
    }
    const pips = String(cost).match(/\{([^}]+)\}/gu) ?? [];
    if (!pips.length || pips.some(p => /[X/]|P\}/u.test(p) || !/^\{(\d+|[WUBRGC])\}$/u.test(p))) {
      return { state: 'unchecked', note: ' — not checked: the cost has X, hybrid or Phyrexian mana', uncounted };
    }
    // Environment 87: each card's own check judges restricted mana against that card. Game 2026-12-24_02-19-19:
    // Cavern of Souls and Secluded Courtyard on Eldrazi read as {C} only, every Eldrazi Linebreaker {1}{C}{R} said
    // "missing {R}", and he passed with three in hand for three turns.
    const sources = spell ? landManaPool(battlefield, spell).sources : pool.sources;
    const gap = landPaymentGap(cost, [...sources, ...floating]);
    const unjudged = sources.filter(s => s.restricted?.length);
    const extra = gap.length ? others.map(c => landMana(c, battlefield, spell)).filter(Boolean) : [];
    // Environment 100: delve exiles before lands are tapped, so it is said even when the lands alone could pay.
    const all = spell?.delve || spell?.convoke ? [...sources, ...floating, ...others.map(c => landMana(c, battlefield, spell)).filter(Boolean)] : [];
    const delve = spell?.delve && graveyard?.length ? delveCheck(cost, graveyard, all) : null;
    if (delve?.note) return { state: 'payable', note: delve.note, uncounted };
    const improvise = gap.length && spell?.improvise ? improviseCheck(cost, battlefield, [...sources, ...floating], extra) : null;
    if (improvise?.note) return { state: 'payable', note: improvise.note, uncounted };
    if (extra.length && !landPaymentGap(cost, [...sources, ...floating, ...extra]).length) {
      const used = extra.filter(s => landPaymentGap(cost, [...sources, ...floating, ...extra.filter(x => x !== s)]).length);
      return { state: 'payable', note: ` — payable from ${from} plus ${used.length ? used.map(s => s.name).join(' and ') : `one of ${[...new Set(extra.map(s => s.name))].join(', ')}`}`, uncounted };
    }
    const convoke = gap.length && spell?.convoke ? convokeCheck(cost, battlefield, all) : null;
    if (convoke?.note) return { state: 'payable', note: convoke.note, uncounted };
    if (convoke?.unread.length) return { state: 'unchecked', note: ` — maybe payable with convoke: the color of ${convoke.unread.map(c => c.name).join(', ')} isn't read here`, uncounted };
    const helper = improvise ?? convoke ?? delve;
    const tried = improvise ? [`artifact`, 'tapping', 'improvise'] : convoke ? ['creature', 'tapping', 'convoke'] : ['graveyard card', 'exiling', 'delve'];
    if (gap.length && unreadSources.length) {
      return { state: 'unchecked', note: ` — maybe payable: ${unreadSources.map(c => `${c.id} ${c.name}`).join(', ')}'s mana isn't read here`, uncounted };
    }
    if (gap.length && unjudged.length) {
      return { state: 'unchecked', note: ` — maybe payable: ${unjudged.map(s => `${s.id} ${s.name}'s ${s.restricted[0]}`).join('; ')} isn't counted here`, uncounted };
    }
    return gap.length
      ? { state: 'not_payable', note: ` — not payable from ${from}${extra.length ? ` and ${extra.map(s => s.name).join(', ')}` : ''} (${extra.length ? `${make}, plus ${extra.reduce((n, s) => n + s.amount, 0)} from those` : make}; missing ${(helper ? helper.gap : extra.length ? landPaymentGap(cost, [...sources, ...floating, ...extra]) : gap).map(col => (col === 'generic' ? 'more mana' : `{${col}}`)).join(', ')}${helper?.count ? `, even ${tried[1]} ${helper.count} ${tried[0]}${helper.count > 1 ? 's' : ''} for ${tried[2]}` : ''})${helper ? '' : caveat}`, uncounted }
      : { state: 'payable', note: ` — payable from ${from}${spell && landPaymentGap(cost, [...pool.sources, ...floating]).length ? ' (using restricted mana this spell qualifies for)' : ''}`, uncounted };
  };
  return check;
}

/** What the cast line says about paying this choice: "payable", "unchecked" or "not_payable". */
export function castPayState(p, choice) {
  const cast = castChoice(p, choice);
  const seat = (p?.board ?? []).find(s => s?.is_you);
  if (!cast || !seat) return 'unchecked';
  const card = [...(seat.hand ?? []), ...(seat.graveyard ?? []), ...(seat.exile ?? [])].find(c => String(c.id) === String(cast.id)) ?? cast;
  const cost = (warpOnly(cast) && warpCost(card.rules)) || cast.mana_cost || '';
  return paymentCheck(seat.battlefield, seat.mana_pool ?? {}, seat.graveyard ?? [])(cost, spellFacts(cast.name, card)).state;
}

export function paymentNote(battlefield = [], manaPool = {}, graveyard = []) {
  const check = paymentCheck(battlefield, manaPool, graveyard);
  return (cost, spell = null) => { const r = check(cost, spell); return r.state === 'unchecked' && !/maybe payable/u.test(r.note) ? '' : r.note; };
}

/**
 * XMage's "choose an alternative cost" question (environment 46): "Cast with Dash alternative cost: {1}{R}" and "Cast
 * with no alternative cost: {R}". At decision 22 of 2026-12-18_19-40-40 the cast option said dash was not payable; this
 * question said nothing, he chose dash, and XMage cancelled the spell. Returns { cost, state, note } or null.
 */
export function altCostCheck(choice, battlefield = [], manaPool = {}) {
  const m = /alternative cost:\s*((?:\{[^}]+\})+)/iu.exec(String(choice?.description ?? choice?.name ?? ''));
  return m ? { cost: m[1], ...paymentCheck(battlefield, manaPool)(m[1]) } : null;
}

/** What he picked at a priority stop when it had one ability to use, so the next question can be checked against it. */
export function pickedAbility(p, choice, n) {
  if (!isPriority(p) || choice == null) return null;
  const c = (p.choices ?? []).find(x => String(x.id ?? x.index) === String(choice));
  return c?.action === 'activate' && c.playable_abilities?.length === 1 ? { n, name: c.name, ability: String(c.playable_abilities[0]) } : null;
}

/**
 * A question with one possible answer (environment 110), as { choice, why }, or null when there is something to decide.
 * Ghost Quarter was picked for its sacrifice ability and then asked whether to tap for mana (2026-12-30_14-21-04 #91);
 * Ragavan asked for dash or not with mana for only one of them (13-56-24 #43). `picked` is pickedAbility of the last decision.
 */
export function onlyAnswer(p, picked = null) {
  const choices = p?.choices ?? [];
  if (choices.length < 2) return null;
  const about = /^choose spell or ability to play:\s*(.+)$/iu.exec(String(p.message ?? ''))?.[1];
  if (about && picked?.name === about) {
    const text = value => decodeEntities(String(value ?? '')).replaceAll('{this}', about).trim();
    const ability = text(picked.ability), head = ability.replace(/\.\.\.$/u, '');
    const same = choices.filter(c => (ability.endsWith('...') ? text(c.description).startsWith(head) : text(c.description) === ability));
    return same.length === 1 ? { choice: String(same[0].id ?? same[0].index), why: `The ability of ${about} chosen just before.` } : null;
  }
  if (!/^You may choose an alternative cost/iu.test(String(p.message ?? ''))) return null;
  // Only when the cost is what it says: something that changes costs, or mana made from hand, could pay the other one.
  const seat = (p.board ?? []).find(s => s?.is_you);
  if (!seat || !p.casting?.cost || p.casting.costUncertain || p.casting.xThreshold) return null;
  if ((seat.hand ?? []).some(c => (c.rules ?? []).some(r => /exile .*from your hand: add/iu.test(String(r))))) return null;
  const costs = choices.map(c => ({ c, check: altCostCheck(c, seat.battlefield, seat.mana_pool ?? {}) }));
  const payable = costs.filter(x => x.check?.state === 'payable');
  if (payable.length !== 1 || costs.some(x => x !== payable[0] && x.check?.state !== 'not_payable')) return null;
  return { choice: String(payable[0].c.id ?? payable[0].c.index), why: `${payable[0].check.cost} is the only cost of ${p.casting.name} your mana can pay.` };
}

/**
 * Environment 89: what an activated ability's option hides. He activated Treetop Village, was asked again with it on the
 * stack, and activated it again; the bridge cancelled 17 of those for no mana (environment-88 harness report). A second
 * "becomes a creature" adds nothing, and the bridge never taps a permanent to pay for its own ability. Says nothing when
 * the cost is merely unpayable by this reading: XMage offered it, and a cost reduction may be why.
 */
export function activationNote(c, ability, pay) {
  const seat = (pay?.board ?? []).find(s => s?.is_you);
  const fatal = fatalActivation(ability, seat) || deadRedirect(ability, pay?.stack, seat);
  if (fatal) return fatal;
  const card = pay?.battlefield?.find(x => String(x.id) === String(c.id));
  if (!card) return '';
  if (/\bbecomes? an? .*\bcreature\b.*until end of turn/iu.test(ability)) {
    if ((pay.stack ?? []).some(item => String(item.source_id) === String(c.id) && /\bbecomes? an? .*\bcreature\b/iu.test(item.ability_text ?? ''))) {
      return ' — already activated and waiting on the stack: again adds nothing; pass to let it resolve';
    }
    if (isLandCard(card) && card.card_types?.includes('Creature')) return ' — it is already a creature this turn: again adds nothing';
  }
  // Environment 91: Pendelhaven was offered with no 1/1 in play, turn after turn.
  const size = /\btarget (\d+)\/(\d+) creature\b/iu.exec(ability);
  if (size && Array.isArray(pay.board) && pay.board.every(seat => Array.isArray(seat?.battlefield)) &&
    !pay.board.some(seat => seat.battlefield.some(x => x.power != null && Number(x.power) === Number(size[1]) && Number(x.toughness) === Number(size[2])))) {
    return ` — no ${size[1]}/${size[2]} creature in play to target`;
  }
  const cost = /^((?:\{(?:\d+|[WUBRGC])\})+)[,:]/u.exec(ability)?.[1];
  if (!cost || card.tapped || paymentCheck(pay.battlefield, pay.pool)(cost).state !== 'payable') return '';
  // Environment 101: tapped, not gone, so it still counts toward Mox Opal's three artifacts.
  return paymentCheck(pay.battlefield.map(x => (x === card ? { ...x, tapped: true } : x)), pay.pool)(cost).state === 'not_payable'
    ? ` — can't be paid now: ${cost} needs ${c.name} itself tapped, and it can't pay for its own ability here` : '';
}

/** Why choosing this activation can do nothing now, or null: every ability it offers has an activationNote. */
export function deadActivation(p, c) {
  if (!isPriority(p) || c?.action !== 'activate' || c.description) return null;
  const seat = (p.board ?? []).find(pl => pl.is_you);
  if (!Array.isArray(seat?.battlefield) || !seat.battlefield.some(x => String(x.id) === String(c.id))) return null;
  const abilities = activeAbilities(c, new Map([[String(c.id), cleanRules(seat.battlefield.find(x => String(x.id) === String(c.id)).rules)]]));
  const pay = { battlefield: seat.battlefield, pool: seat.mana_pool ?? {}, stack: p.stack ?? [], board: p.board };
  const notes = abilities.map(ability => activationNote(c, ability, pay));
  return notes.length && notes.every(Boolean) ? notes[0].replace(/^ — /u, '') : null;
}

function choiceLine(c, owners, exiled, rulesById, pay = null, commander = null, all = null) {
  const key = c.id ?? String(c.index);
  if (all) return `  All attack = ${all} -> "${key}"`;
  if (commander) {
    const example = paymentExample(commander.cost, pay.mana);
    const cost = commander.cost ? ` · mana cost ${commander.cost}` : (commander.printed ? ` · printed cost ${commander.printed}; commander tax unverified` : '');
    return `  Cast ${commander.card.name} from the command zone${cost}${example ? ` · payment: ${example}` : ''} -> "${key}"`;
  }
  if (exiled) {
    // XMage leaves the cost off a cast-from-exile option: Steve cast the Mage's Walking Ballista "for free" off a
    // Ragavan hit and had one Treasure for its {X}{X} (game 2026-12-17_23-15-39, decision 33). The catalog fills it in.
    const cost = c.mana_cost || exiled.mana_cost || catalogCard(exiled.name || c.name)?.cost;
    const details = [cost ? `mana cost ${cost}${xChoiceNote(cost, pay.mana, exiled.name || c.name)}` : '', ...cleanRules(exiled.rules)];
    return `  Cast ${exiled.name || c.name} from exile${details.filter(Boolean).map(detail => ` · ${detail}`).join('')} -> "${key}"`;
  }
  // Environment 47: XMage offers a flashback cast as an ability with only its cost. It is a cast from the graveyard,
  // and the spell's own text is what it does.
  const fromGraveyard = !c.description ? graveyardCast(c) : null;
  if (fromGraveyard) {
    const name = c.name ?? key;
    const card = catalogCard(name);
    const text = spellText(rulesById?.get(String(c.id)) ?? [], name);
    const effect = text.length ? text : String(card?.text || '').split('\n').filter(l => !/^(flashback|jump-start|escape|retrace|harmonize)\b/iu.test(l)).filter(Boolean);
    const needsManaCost = ['jump-start', 'retrace'].includes(fromGraveyard.keyword);
    const cost = [fromGraveyard.cost, needsManaCost && (c.mana_cost || card?.cost)].filter(Boolean).join(' + ');
    return `  Cast ${name} from your graveyard by ${fromGraveyard.keyword}${cost ? ` (${cost})` : ''}${effect.length ? ` · ${effect.join(' / ')}` : ''} -> "${key}"`;
  }
  const reportedAbility = [c.source_card, c.ability_text].filter(Boolean).join(' - ');
  const what0 = c.description ?? (reportedAbility || (c.name === 'Ability' ? 'Ability (source and effect unavailable)' : c.name)) ?? key;
  // Environment 46: each alternative cost says whether his lands pay it, as the cast option did.
  const alt = pay?.battlefield ? altCostCheck(c, pay.battlefield, pay.pool) : null;
  const what = alt ? String(what0).replace(alt.cost, `${alt.cost}${alt.note}`) : what0;
  const detail = [];
  const abilities = c.action === 'activate' && !c.description ? activeAbilities(c, rulesById) : [];
  if (abilities.length) detail.push(`activate: ${abilities.map(ability => `${ability}${activationNote(c, ability, pay)}`).join(' · ')}`);
  else if (c.action && !c.description) detail.push(ACTION_WORDS[c.action] || c.action);
  // Environment 45: with another way to cast it, each cost says whether his lands pay it.
  const modes = c.action === 'cast' ? castModes(rulesById?.get(String(c.id)) ?? [], pay,
    { hand: pay?.seat?.hand?.filter(card => String(card.id) !== String(c.id)), yourTurn: pay?.seat?.is_active }) : [];
  // Environment 80: every cast says whether his lands pay it, not only a card with a second way to cast (env 45).
  const warped = warpOnly(c) && modes.find(mode => mode.startsWith('or warp for '));
  if (warped) detail.push(`${warped.replace(/^or /u, '')}; the full cost ${c.mana_cost} isn't offered now`);
  else if (c.mana_cost) detail.push(`${c.mana_cost}${(modes.length || c.action === 'cast') && pay ? pay(c.mana_cost, c.action === 'cast' ? spellFacts(c.name, c) : null) : ''}${c.action === 'cast' ? xChoiceNote(c.mana_cost, withHelpers(pay, spellFacts(c.name, c)), c.name) : ''}`);
  detail.push(...modes.filter(mode => mode !== warped));
  // Environment 91: the other things a card in hand can do (cycling).
  if (c.also?.length) detail.push(...c.also.map(a => `or use its ability instead: ${a}`));
  if (c.power != null && c.toughness != null) detail.push(`${c.power}/${c.toughness}`);
  if (c.is_you) detail.push('you');
  // A permanent you might target says whose it is: he gave double strike to the Mage's creature in 28 of 47 tries.
  const owner = c.target_type === 'permanent' ? owners.get(String(c.id)) : null;
  if (owner) detail.push(`${owner} permanent`);
  else if (c.target_type && c.target_type !== 'card') detail.push(c.target_type);
  return `  ${what}${detail.length ? ` (${detail.join(', ')})` : ''} -> "${key}"`;
}

/** Environment 65: "All attack" names the creatures it sends. At 2026-12-21_22-03-20 #216 he chose "all" for
 * Lathril's menace when the only attacker on offer was an Elf token. */
function attackAll(p, c) {
  if (String(c.id ?? '') !== 'all' || !/all attack/iu.test(String(c.name ?? ''))) return null;
  const attackers = (p.choices || []).filter(x => x.choice_type === 'attacker');
  return attackers.length ? `only ${attackers.map(x => `${x.id} ${x.name}`).join(', ')} (every creature that can attack)` : null;
}

/** Environment 65: his creatures that are not offered as attackers, and why when the board says. */
function cannotAttackLine(p) {
  if (!/^select attackers/iu.test(String(p.message || '')) && !(p.choices || []).some(c => c.choice_type === 'attacker')) return null;
  const offered = new Set((p.choices || []).map(c => String(c.id ?? '')));
  const you = (p.board || []).find(s => s.is_you);
  const left = (you?.battlefield || []).filter(c => c.power != null && c.toughness != null && !c.is_land && !offered.has(String(c.id)));
  if (!left.length) return null;
  const why = c => (c.tapped ? 'tapped' : c.summoning_sick ? 'summoning sick' : 'not allowed to attack now');
  return `Can't attack this combat: ${left.map(c => `${c.id} ${c.name} (${why(c)})`).join(', ')}.`;
}

/** Environment 66: picking his own untapped creatures outside combat (a tap or sacrifice cost, Station, crew) while he
 * is in danger. In 2026-12-21_22-33-51 #137 he tapped his only creature for Hearthhull's Station and died next round. */
export const SPENDS_CREATURES = /\b(tap (another|an untapped|(?:one|two|three|x|\d+) untapped)?\s*(creature|creatures)[^.]*you control|sacrifice (another |a |an )?creature|crew \d|station\b)/iu;
function blockerSpendLine(p, pressure, combat) {
  if (!pressure?.danger || combat) return null;
  const mine = new Set((pressure.blockers ?? []).map(b => String(b.id)));
  const picked = (p.choices || []).filter(c => mine.has(String(c.id ?? '')));
  if (!picked.length) {
    // An ability whose cost taps or sacrifices his own creatures (Station, crew, convoke-like costs).
    const costly = (p.choices || []).filter(c => SPENDS_CREATURES.test([c.description, ...(c.playable_abilities ?? [])].filter(Boolean).join(' ')));
    if (!costly.length || !pressure.blockers?.length) return null;
    return `You are in danger (see PRESSURE): ${costly.map(c => `${c.id ? `${c.id} ` : ''}${c.name ?? c.description?.split('(')[0]?.trim() ?? 'this ability'}`).join(', ')} ${costly.length === 1 ? 'costs' : 'cost'} tapping or sacrificing your creatures, and you have ${pressure.blockers.length} untapped to block (${pressure.blockers.map(b => `${b.id} ${b.name}`).join(', ')}). If a planned task is what asks for it, you may decline and add "defer": "survival".`;
  }
  return `You are in danger (see PRESSURE): ${picked.map(c => `${c.id} ${c.name ?? ''}`.trim()).join(', ')} ${picked.length === 1 ? 'is one' : 'are'} of your ${pressure.blockers.length} untapped creature${pressure.blockers.length === 1 ? '' : 's'}. Tapping or spending ${picked.length === 1 ? 'it' : 'them'} here leaves fewer blockers until your next turn. If a planned task is what asks for it, you may decline and add "defer": "survival".`;
}

function yourName(board) {
  return board?.find((pl) => pl.is_you)?.name ?? null;
}

/** One stack item with whose it is and what it already targets: "Shock (yours)", "Lightning Bolt (Mage's) → Steve (you)". */
function stackLine(s, board) {
  const name = s.name || s.description || JSON.stringify(s);
  const me = yourName(board);
  const whose = s.owner ? (me && s.owner === me ? 'yours' : `${s.owner}'s`) : null;
  // Environment 48: a triggered or activated ability is not its card. Drawn with the card's whole rules, Arclight
  // Phoenix's return trigger read as the Phoenix itself on the stack, and Steve cast Fatal Push at it 11 times when the
  // only legal target was his own Nethergoyf (2026-12-18_21-12-41, #80-#101). XMage also lists the controller as the
  // target of an ability whose text targets nothing; that "target" is left out.
  if (s.ability_text) {
    const source = sourceLabel(s, board);
    const targeted = /\btarget/iu.test(s.ability_text);
    const aimed = (s.targets ?? []).filter(t => targeted || String(t.name).replace(/ \(you\)$/u, '') !== s.owner);
    const aimsAt = aimed.length ? ` → ${aimed.map((t) => t.name || t.id).join(', ')}` : '';
    return `${source}'s ability${whose ? ` (${whose})` : ''}${aimsAt} — ${String(s.ability_text).trim()}`;
  }
  const aims = s.targets?.length ? ` → ${s.targets.map((t) => t.name || t.id).join(', ')}` : '';
  // XMage sends a stack item's name only; its rules text says what choosing a target will do.
  const rules = cleanRules(s.rules);
  const text = rules.length ? rules.join(' / ') : String(catalogCard(s.name)?.text || '').replace(/\n/gu, ' / ');
  return `${name}${whose ? ` (${whose})` : ''}${aims}${text ? ` — ${text}` : ''}`;
}

export function planningStack(p) {
  if (!p.stack?.length) return '';
  return decodeEntities(`=== STACK ===\n${p.stack.map(s => s.ability_text
    ? stackLine(s, p.board) : `Spell: ${stackLine(s, p.board)}`).join('\n')}`);
}

function damageTargetLines(p, spell) {
  const effect = spell?.ability_text ?? '';
  const damage = /\bdeals? ([1-9]\d*) damage to (?:any target|target creature)\.?$/iu.exec(effect)?.[1];
  if (!damage) return [];
  const targets = new Set(p.choices.filter(choice => choice.target_type === 'permanent').map(choice => String(choice.id)));
  const lines = (p.board ?? []).flatMap(seat => (seat.battlefield ?? []).flatMap(card => {
    if (!targets.has(String(card.id)) || !isCreatureCard(card) || !Number.isFinite(Number(card.toughness))) return [];
    const gap = Number(card.toughness) - Number(damage);
    const marked = card.marked_damage ?? card.damage;
    if (gap <= 0) return [];
    return [`${card.id} ${card.name}: ${damage} damage alone is below ${card.toughness} toughness.${
      Number.isFinite(marked) ? ` ${marked} damage already marked.` : ` It would need ${gap} damage already marked to reach lethal damage; marked damage is unreported.`}`];
  })).slice(0, 8);
  if (!lines.length) return lines;
  const spells = (p.stack ?? []).filter(item => !item.ability_text && !item.targets?.length && (item.rules ?? []).some(rule =>
    /^[^:]+: .*deals? [1-9]\d* damage to each creature/iu.test(rule)));
  if (spells.length) lines.push(`${spells.map(item => item.name).join(', ')} on the stack is a spell being cast. Its printed activated damage ability is a separate action.`);
  const cost = effect.indexOf(':');
  if (cost >= 0) lines.unshift(`Ability cost: ${effect.slice(0, cost)}.`);
  return lines;
}

/** Whose each permanent on the board is: "your" or "Mage's", by card id. */
function permanentOwners(board) {
  const owners = new Map();
  for (const pl of board || []) for (const c of pl.battlefield || []) if (c.id != null) owners.set(String(c.id), pl.is_you ? 'your' : `${pl.name}'s`);
  return owners;
}

/** His own spell or ability on the stack that has no targets yet: the one a target question is for. */
/**
 * Environment 69 (Brad, 2026-12-21, from 2026-12-21_23-34-54): a prompt that is paying a cost, not choosing a target.
 * Casting Farhaven Elf with every land tapped, XMage paid through Jaspera Sentinel ("{T}, Tap an untapped creature you
 * control: Add one mana of any color") and asked "Select an untapped creature you control". The prompt said "You are
 * choosing the target for your own Farhaven Elf"; he reasoned, rightly, that Farhaven targets nothing, passed, and
 * the payment asked again, eight times, until the bridge called the game stalled. Returns the permanent whose cost
 * this is: his own tapped permanent whose ability taps untapped creatures he controls, while the choices are his
 * untapped creatures.
 */
const TAP_CREATURE_COST = /\btap (an|another|(?:one|two|three|x|\d+)) untapped creatures? you control\b/iu;
export function costBeingPaid(p) {
  if (!/untapped creatures? you control/iu.test(String(p?.message ?? ''))) return null;
  const me = (p.board ?? []).find(s => s?.is_you);
  if (!me) return null;
  const mine = new Set((me.battlefield ?? []).filter(c => !c.tapped).map(c => String(c.id)));
  if (!(p.choices ?? []).length || !(p.choices ?? []).every(c => mine.has(String(c.id)))) return null;
  const sources = (me.battlefield ?? []).filter(c => c.tapped && (c.rules ?? []).some(r => TAP_CREATURE_COST.test(r)));
  if (!sources.length) return null;
  const source = sources[0];
  return { source, ability: source.rules.find(r => TAP_CREATURE_COST.test(r)), paying: [...(p.stack ?? [])].reverse().find(s => s.owner === me.name)?.name ?? null };
}

/**
 * Environment 72 (Brad, 2026-12-22, from 2026-12-22_00-20-39 #162-#196): "becomes a copy" changes the permanent
 * itself. He read Mirage Mirror ("{2}: {this} becomes a copy of target artifact, creature, enchantment, or land until
 * end of turn") as making a second artifact, stacked three activations on Forge of Heroes for 6 mana, failed a fourth,
 * and spent two more on opponents' turns. Notes what activating does and which copy effects already wait on the stack.
 */
const BECOMES_COPY = name => new RegExp(`(?:\\{this\\}|${String(name).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}) becomes a copy of`, 'iu');
export function copyAbilityLines(p) {
  const me = (p?.board ?? []).find(s => s?.is_you);
  if (!me) return [];
  const byId = new Map((me.battlefield ?? []).map(c => [String(c.id), c]));
  const out = [];
  for (const c of p.choices ?? []) {
    if (c.action !== 'activate') continue;
    const card = byId.get(String(c.id));
    if (!card || !(card.rules ?? []).some(r => BECOMES_COPY(card.name).test(r))) continue;
    const artifact = (card.card_types ?? []).some(t => /artifact/iu.test(t));
    out.push(`${card.id} ${card.name}: activating turns ${card.name} itself into a copy of the target until end of turn. It makes no new permanent${artifact ? `, and while it copies a non-artifact it is not an artifact` : ''}.`);
  }
  const groups = new Map();
  for (const s of p.stack ?? []) {
    if (s.owner !== me.name || !s.source_id || !BECOMES_COPY(s.source_card ?? s.name).test(String(s.ability_text ?? ''))) continue;
    const target = s.targets?.[0];
    // The activation still choosing its target: say what the pick does.
    if (!target) { out.push(`You are picking what ${s.source_id} ${s.source_card ?? s.name} becomes a copy of until end of turn. It changes into that permanent; no new permanent is made.`); continue; }
    const key = `${s.source_id}|${target.id}`;
    const g = groups.get(key) ?? { n: 0, source: `${s.source_id} ${s.source_card ?? s.name}`, target: `${target.id} ${String(target.name ?? '').replace(/\s*\[.*$|\s*\(.*$/u, '')}` };
    g.n++;
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    out.push(`Already on the stack: ${g.n} activation${g.n === 1 ? '' : 's'} of ${g.source} targeting ${g.target}. Each one only turns it into a copy again; the last to resolve decides what it is until end of turn.`);
  }
  return out;
}

/**
 * Environment 73 (Brad, 2026-12-22, from 2026-12-22_00-37-24 #375): a sweep counts both sides. He activated Perilous
 * Vault ("Exile all nonland permanents") to "clear Y'shtola's board", and his own 11 went with her 14: a 9/6
 * commander, a 5/5 wearing Kaldra Compleat, and his engines. His reasoning named only her side. Effects limited to
 * opponents ("your opponents control", "you don't control") are left alone. A mana-value condition is worked out when
 * its number and every mana value are known (environment 105), else stated, not resolved.
 */
const SWEEP = /\b(exile|destroy|return)s? (?:all|each) (?:other )?((?:nonland |nontoken |nonartifact |noncreature )?(?:permanents?|creatures?|artifacts?|enchantments?|planeswalkers?)(?:(?:,| and| or|, and|, or) (?:nonland |nontoken )?(?:permanents?|creatures?|artifacts?|enchantments?|planeswalkers?))*)([^.]*)/iu;
const ONLY_THEIRS = /\b(?:your opponents control|an opponent controls|you don['’]t control|target (?:player|opponent) controls|that player controls)\b/iu;
function sweepRule(rules) {
  for (const r of rules ?? []) {
    const m = SWEEP.exec(String(r));
    if (m && !ONLY_THEIRS.test(m[3])) return { verb: m[1].toLowerCase(), types: m[2].toLowerCase(), tail: m[3].trim(), text: String(r) };
  }
  return null;
}
function sweptBy(sweep, c) {
  const types = (c.card_types ?? []).map(t => String(t).toLowerCase());
  const land = isLandCard(c);
  const creature = c.power != null || types.includes('creature');
  const is = word => word.startsWith('permanent') ? (!/nonland/u.test(sweep.types) || !land)
    : word.startsWith('creature') ? creature
      : word.startsWith('artifact') ? types.includes('artifact')
        : word.startsWith('enchantment') ? types.includes('enchantment')
          : word.startsWith('planeswalker') ? types.includes('planeswalker') : false;
  if (/nontoken/u.test(sweep.types) && /token/iu.test(c.name ?? '')) return false;
  return [...sweep.types.matchAll(/(permanents?|creatures?|artifacts?|enchantments?|planeswalkers?)/gu)].some(m => is(m[1]));
}
/**
 * Environment 105: the mana values a sweep really hits, as { mv, words, hits(card) }, or null when its number isn't
 * known now ("X or less", "the revealed card's mana value", a cast that will enter with counters).
 */
function sweepValue(sweep, card, activating) {
  const m = /^with mana value (?:equal to the number of ([a-z+/0-9-]+) counters on (?:\{this\}|.+)|(\d+)(?: or (less|greater))?)$/iu.exec(sweep.tail);
  if (!m) return null;
  if (m[1]) {
    if (!activating) return null;
    const mv = Number(Object.entries(countedCounters(card) ?? {}).find(([k]) => k.toLowerCase() === m[1].toLowerCase())?.[1]);
    return Number.isSafeInteger(mv) ? { words: `mana value ${mv}`, has: `has ${mv} ${m[1]} counter${mv === 1 ? '' : 's'}, so now it`, hits: n => n === mv } : null;
  }
  const mv = Number(m[2]);
  return { words: `mana value ${mv}${m[3] ? ` or ${m[3]}` : ''}`, has: '', hits: n => (m[3] === 'less' ? n <= mv : m[3] === 'greater' ? n >= mv : n === mv) };
}
/** A permanent's mana value: a token has 0 unless it copies a card the catalog knows; null when it can't be told. */
const permanentValue = c => cardManaValue(c) ?? (c.token ? 0 : null);

export function sweepLines(p) {
  const board = p?.board ?? [];
  const me = board.find(s => s?.is_you);
  if (!me) return [];
  const out = [];
  for (const c of p.choices ?? []) {
    if (c.action !== 'cast' && c.action !== 'activate') continue;
    const card = (c.action === 'cast' ? me.hand : me.battlefield)?.find(x => String(x.id) === String(c.id));
    const rules = card?.rules?.length ? card.rules : [catalogCard(c.name)?.text ?? ''];
    const keep = keepPowerRule(rules);
    if (keep) { out.push(keepPowerCastLine(c, keep, board)); continue; }
    const sweep = sweepRule(rules);
    if (!sweep) continue;
    const mine = (me.battlefield ?? []).filter(x => String(x.id) !== String(c.id) && sweptBy(sweep, x));
    if (!mine.length) continue;
    // Environment 106: "{2}, Sacrifice {this}: Destroy each..." is an ability. Casting the card destroys nothing.
    if (c.action === 'cast' && /^[^.]*:\s*(?:exile|destroy|return)\b/iu.test(sweep.text)) {
      out.push(`${c.id} ${c.name}: casting it ${sweep.verb === 'return' ? 'returns' : `${sweep.verb}s`} nothing. Its ability does that when you activate it, and can hit your own permanents too.`);
      continue;
    }
    const value = sweepValue(sweep, card, c.action === 'activate');
    const seats = board.filter(s => !s.is_you && !(Number(s.life) <= 0 || s.has_left))
      .map(s => ({ name: s.name, cards: (s.battlefield ?? []).filter(x => sweptBy(sweep, x)) }));
    if (value && [...mine, ...seats.flatMap(s => s.cards)].every(x => permanentValue(x) != null)) {
      const list = cards => {
        const hit = cards.filter(x => value.hits(permanentValue(x))).sort((a, b) => Number(b.power ?? -1) - Number(a.power ?? -1));
        return { n: hit.length, names: hit.length ? ` (${hit.slice(0, 6).map(x => `${x.id} ${x.name}${x.power != null ? ` ${x.power}/${x.toughness}` : ''}`).join(', ')}${hit.length > 6 ? ', …' : ''})` : '' };
      };
      const own = list(mine);
      const verb = sweep.verb === 'return' ? 'returns' : `${sweep.verb}s`;
      out.push(`${c.id} ${c.name} ${value.has ? `${value.has} ` : ''}${verb} only what has ${value.words}: ${own.n ? `${own.n} of yours${own.names}` : 'none of yours'} and ${seats.map(s => { const l = list(s.cards); return l.n ? `${l.n} of ${s.name}'s${l.names}` : `none of ${s.name}'s`; }).join(', ') || 'none of theirs'}.`);
      continue;
    }
    const theirs = board.filter(s => !s.is_you && !(Number(s.life) <= 0 || s.has_left))
      .map(s => ({ name: s.name, n: (s.battlefield ?? []).filter(x => sweptBy(sweep, x)).length }));
    const show = [...mine].sort((a, b) => Number(b.power ?? -1) - Number(a.power ?? -1)).slice(0, 6)
      .map(x => `${x.id} ${x.name}${x.power != null ? ` ${x.power}/${x.toughness}` : ''}`);
    const condition = sweep.tail && /mana value|power|toughness|less than|greater than|or less|or greater/iu.test(sweep.tail) ? ` Only those ${sweep.tail.replace(/^with /iu, 'with ')} are hit.` : '';
    out.push(`${c.id} ${c.name} ${sweep.verb === 'return' ? 'returns' : `${sweep.verb}s`} yours too: ${mine.length} of yours (${show.join(', ')}${mine.length > show.length ? ', …' : ''}) and ${theirs.map(t => `${t.n} of ${t.name}'s`).join(', ') || 'none of theirs'}.${condition}`);
  }
  return out;
}

/**
 * Environment 75 (Brad, 2026-12-22, from the overnight Abzan Armor batch): the prompts that tripped him up say what
 * each answer does. Facts only, every line: counts, names and costs from the board, never which answer to give.
 */
const creatureOf = c => c && (c.power != null || (c.card_types ?? []).some(t => /creature/iu.test(String(t))));
const liveSeats = board => (board ?? []).filter(s => !(Number(s.life) <= 0 || s.has_left));
const numberOf = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** "Each player chooses any number of creatures they control with total power N or less, then sacrifices all other
 * creatures" (Slaughter the Strong). At 2026-12-22_01-39-31 #242 he cast it at 74 life to "clear EzuriMage1's board
 * while leaving my high-toughness creatures intact" and lost Felothar. */
const KEEP_POWER = /each player chooses any number of creatures they control with total power (\d+) or less,? then sacrifices all other creatures/iu;
export function keepPowerRule(rules) {
  for (const r of rules ?? []) { const m = KEEP_POWER.exec(String(r)); if (m) return { limit: Number(m[1]) }; }
  return null;
}
/** The most creatures a player can keep under the limit (smallest power first), and how many must go. */
function keptUnder(creatures, limit) {
  let total = 0, kept = 0;
  for (const power of creatures.map(c => numberOf(c.power)).sort((a, b) => a - b)) { if (total + power > limit) break; total += power; kept += 1; }
  return { count: creatures.length, power: creatures.reduce((n, c) => n + numberOf(c.power), 0), lose: creatures.length - kept };
}
function keepPowerCastLine(c, keep, board) {
  const side = seat => {
    const k = keptUnder((seat.battlefield ?? []).filter(creatureOf), keep.limit);
    return `${seat.is_you ? 'You' : seat.name}: ${k.count} creature${k.count === 1 ? '' : 's'}, total power ${k.power}${k.count ? (k.lose ? `, at least ${k.lose} sacrificed` : ', all can stay') : ''}`;
  };
  const seats = liveSeats(board).sort((a, b) => Number(Boolean(b.is_you)) - Number(Boolean(a.is_you)));
  return `${c.id} ${c.name} hits every player, you too: each keeps creatures with total power ${keep.limit} or less and sacrifices the rest. ${seats.map(side).join('; ')}.`;
}

/** The keep-pick that follows it, one creature at a time. At #244 he answered "no", reasoning that his four creatures
 * (total power 4) all stayed by passing; finishing with none picked sacrificed all four. */
const KEEP_PICK = /creatures you control with total power (\d+) or less \(already selected total power (\d+)\)/iu;
/** A keep-pick (Slaughter the Strong): { limit, selected } from XMage's own message, or null. */
export function keepPick(p) {
  const m = KEEP_PICK.exec(String(p?.message ?? ''));
  return m ? { limit: Number(m[1]), selected: Number(m[2]) } : null;
}

/**
 * Environment 79 (Brad, 2026-12-23): five Slaughters, five lost boards. Three times he answered "no" believing it kept
 * everything; twice he picked his only creature fifteen times, and XMage un-picks a creature picked again (its source,
 * SlaughterTheStrong.java). He now answers once with the whole list ("keep"), and the table feeds XMage one pick at a
 * time. picked: the ids this table already sent in this selection (play.mjs tracks them).
 */
export function keepPowerLines(p, { picked = [] } = {}) {
  const k = keepPick(p);
  if (!k) return [];
  const me = (p.board ?? []).find(s => s?.is_you);
  const mine = (me?.battlefield ?? []).filter(creatureOf);
  const total = mine.reduce((n, c) => n + numberOf(c.power), 0);
  const lines = [`You are choosing which of your creatures to keep (total power ${k.limit} or less); every creature you control that you don't keep is sacrificed.`];
  if (mine.length) {
    lines.push(`Your creatures: ${mine.map(c => `${c.id} ${c.name} power ${numberOf(c.power)}`).join('; ')}. Together: total power ${total}${total <= k.limit
      ? `, within ${k.limit}: you can keep all ${mine.length}.` : `, ${total - k.limit} over ${k.limit}: you can't keep all of them.`}`);
  }
  if (picked.length) lines.push(`Kept so far: ${picked.join(', ')} (total power ${k.selected}). Name ${picked.length === 1 ? 'it' : 'them'} again to keep only ${picked.length === 1 ? 'that one' : 'those'} and finish.`);
  else if (k.selected === 0 && mine.length) lines.push(`Nothing is kept yet: "no" now sacrifices all ${mine.length} of your creatures.`);
  lines.push(`Answer once with every creature to keep: {"keep": ["pA", "pB"], "why": "..."}. The table picks them for you one at a time and then ends the selection. {"keep": []} keeps none.`);
  return lines;
}

/** "Choose a number" for a sweep by power, toughness or mana value (Expel the Interlopers). At 2026-12-22_04-07-27
 * #397 he chose 9 "to keep my board intact" and destroyed only his own 733/804 Tree of Redemption. */
const NUMBER_SWEEP = /destroy all creatures with (power|toughness|mana value) (greater than or equal to|less than or equal to) the chosen number/iu;
export function numberSweepLines(p) {
  const source = /\(source: (.+?)\)\s*$/u.exec(String(p?.message ?? ''))?.[1];
  if (!source || !/^Choose a number/iu.test(String(p.message))) return [];
  const m = NUMBER_SWEEP.exec(catalogCard(source)?.text ?? '');
  if (!m) return [];
  const lo = Number.isFinite(Number(p.min)) ? Number(p.min) : 0;
  const hi = Number.isFinite(Number(p.max)) ? Number(p.max) : 10;
  if (hi < lo || hi - lo > 40) return [];
  const value = c => (m[1].toLowerCase() === 'mana value' ? numberOf(cardManaValue(c)) : numberOf(c[m[1].toLowerCase()]));
  const hit = (c, n) => (/greater/iu.test(m[2]) ? value(c) >= n : value(c) <= n);
  const seats = liveSeats(p.board).sort((a, b) => Number(Boolean(b.is_you)) - Number(Boolean(a.is_you)));
  const ranges = [];
  for (let n = lo; n <= hi; n++) {
    const per = seats.map(s => (s.battlefield ?? []).filter(c => creatureOf(c) && hit(c, n)));
    const key = per.map(list => list.map(c => c.id).join(',')).join('|');
    if (ranges.at(-1)?.key === key) ranges.at(-1).to = n;
    else ranges.push({ from: n, to: n, key, per });
  }
  const text = r => seats.map((s, i) => {
    const list = r.per[i];
    const names = list.length && list.length <= 3 ? ` (${list.map(c => `${c.name} ${c.power}/${c.toughness}`).join(', ')})` : '';
    return `${list.length} of ${s.is_you ? 'yours' : `${s.name}'s`}${names}`;
  }).join(', ');
  return [`${source} destroys every creature with ${m[1].toLowerCase()} ${/greater/iu.test(m[2]) ? 'at or above' : 'at or below'} the number you choose, yours included:`,
    ...ranges.map(r => `  ${r.from === r.to ? r.from : `${r.from}–${r.to}`} → ${text(r)}`)];
}

/** "Move X to the command zone or leave it in current zone (GRAVEYARD)?" At 2026-12-22_02-04-10 #155 he said no
 * ("it cannot be moved to the command zone unless it is being cast") and at 2026-12-22_01-39-31 #246 no again
 * ("moving it increases its casting cost"); both times Felothar stayed in the graveyard for the rest of the game. */
export function commandZoneMeaning(p) {
  const m = /^Move (.+?) to the command zone or leave it in current zone \((\w+)\)\??$/iu.exec(String(p?.message ?? '').trim());
  if (!m) return null;
  const me = (p.board ?? []).find(s => s?.is_you);
  const casts = Number.isInteger(me?.commander_tax) ? me.commander_tax : null;
  const cost = catalogCard(m[1])?.cost;
  const zone = m[2].toLowerCase();
  const tax = casts == null ? 'plus {2} commander tax for each earlier cast from the command zone'
    : casts ? `plus {${casts * 2}} commander tax (cast ${casts} time${casts === 1 ? '' : 's'} from the command zone so far)` : 'with no commander tax yet';
  const stay = /graveyard|exile/u.test(zone) ? `, where it can't be cast` : '';
  return `"yes" = ${m[1]} goes to the command zone, where you can cast it again for ${cost ?? 'its mana cost'} ${tax}. "no" = it stays in your ${zone}${stay}.`;
}

/** A spell whose colored cost needs a filter land's "{1}, {T}: Add {G}{W}". The harness can't pay through that
 * ability: at 2026-12-22_03-44-54 #121 and #160 he cast Indomitable Ancients ({2}{W}{W}) with Sungrass Prairie as
 * the second {W}, both casts died at the payment step, and he died with it in hand on 7 lands. */
const FILTER = /^\{1\},\s*\{T\}:\s*Add ((?:\{[WUBRGC]\}){2,})\.?$/u;
const DIRECT = /^\{T\}:\s*Add \{([WUBRGC])\}(?:(?:,| or|, or) \{([WUBRGC])\})?(?:(?:,| or|, or) \{([WUBRGC])\})?\.?$/u;
export function filterOnlyLines(p) {
  const me = (p?.board ?? []).find(s => s?.is_you);
  if (!me) return [];
  const untapped = (me.battlefield ?? []).filter(c => !c.tapped);
  const direct = [], filters = [];
  for (const c of untapped) {
    const rules = (c.rules ?? []).map(String);
    const f = rules.map(r => FILTER.exec(r)).find(Boolean);
    if (f && isLandCard(c)) { filters.push({ card: c, colors: [...f[1].matchAll(/\{(\w)\}/gu)].map(x => x[1]) }); continue; }
    const colors = new Set(rules.flatMap(r => { const d = DIRECT.exec(r); return d ? d.slice(1).filter(Boolean) : []; }));
    if (colors.size && isLandCard(c)) direct.push(colors);
    else if (rules.some(r => /:\s*Add\b/u.test(r))) return [];   // another mana source (any color, a dork, a rock): payment can't be judged here
  }
  if (!filters.length) return [];
  const out = [];
  for (const c of p.choices ?? []) {
    if (c.action !== 'cast' || !c.mana_cost || /[/X]|\{P\}/u.test(c.mana_cost)) continue;
    const syms = [...String(c.mana_cost).matchAll(/\{([^}]+)\}/gu)].map(x => x[1]);
    const pips = syms.filter(x => /^[WUBRG]$/u.test(x));
    const generic = syms.filter(x => /^\d+$/u.test(x)).reduce((n, x) => n + Number(x), 0) + syms.filter(x => x === 'C').length;
    if (!pips.length) continue;
    const payable = used => {
      const units = [...direct.map(set => ({ set, land: true })), ...filters.slice(0, used).flatMap(f => f.colors.map(col => ({ set: new Set([col]), land: false })))];
      const taken = new Array(units.length).fill(false);
      const fill = i => {
        if (i === pips.length) {
          const freeLands = units.filter((u, k) => !taken[k] && u.land).length;
          const free = units.filter((u, k) => !taken[k]).length;
          return freeLands >= used && free - used >= generic;
        }
        for (let k = 0; k < units.length; k++) {
          if (taken[k] || !units[k].set.has(pips[i])) continue;
          taken[k] = true; if (fill(i + 1)) return true; taken[k] = false;
        }
        return false;
      };
      return fill(0);
    };
    if (payable(0)) continue;
    const need = [1, 2, 3].find(n => n <= filters.length && payable(n));
    if (!need) continue;
    const via = filters.slice(0, need).map(f => `${f.card.name}'s "{1}, {T}: Add ${f.colors.map(x => `{${x}}`).join('')}"`).join(' and ');
    out.push(`${c.id} ${c.name} (${c.mana_cost}) can only be paid with ${via}; the harness can't pay through that ability yet, so casting it now fails at the payment step.`);
  }
  return out;
}

/** The lines for a cost being paid: what it is, that it is not a target, and what passing does. */
export function costPaymentLines(p) {
  const cost = costBeingPaid(p);
  if (!cost) return [];
  return [
    `You are paying a cost, not choosing a target: ${cost.source.id} ${cost.source.name} (now tapped) is activating "${cost.ability}"${cost.paying ? ` to pay for ${cost.paying}` : ''}. Pick which untapped creature to tap for it. The creature is only tapped; it isn't harmed or targeted.`,
    `Passing backs out of paying with ${cost.source.name}; XMage may ask again while ${cost.paying ?? 'the spell'} still needs that mana.`,
  ];
}

export function spellBeingTargeted(p) {
  if (!(p.choices || []).some((c) => c.target_type)) return null;
  const me = yourName(p.board);
  if (!me) return null;
  return (p.stack || []).find((s) => s.owner === me && !s.targets?.length) ?? null;
}

/** Steve picked himself as the target of his own spell or ability (for the review card's warning). */
export function targetsSelf(p, move) {
  if (!spellBeingTargeted(p)) return false;
  const key = move?.args?.choice == null ? null : String(move.args.choice);
  return (p.choices || []).some((c) => c.is_you && String(c.id ?? c.index) === key);
}

/** What "yes" and "no" do, for a plain yes/no question: "pay 2 life? (otherwise X becomes tapped)" reads
 * yes = pay 2 life, no = X becomes tapped. He answered "no" there while reasoning he'd pay. */
function yesNoMeaning(p) {
  if (p.response_type !== 'boolean' || isPriority(p)) return null;
  const q = String(p.message || '').trim();
  if (!q) return null;
  const zone = commandZoneMeaning(p);
  if (zone) return zone;
  // Environment 79: XMage's own buttons, when the bridge sends them ("Creature selection": yes = End the selection).
  if (p.yes_label || p.no_label) {
    return `"yes" = ${p.yes_label || 'yes'}. "no" = ${p.no_label || 'no'}.${p.detail ? ` (${String(p.detail).trim()})` : ''}`;
  }
  const m = q.match(/^(.*?)\s*\?\s*\(otherwise,?\s*(.*?)\)\s*$/i);
  if (m) return `"yes" = ${m[1]}. "no" = don't, and ${m[2]}.`;
  // Environment 47: Steven's task was "Cast Life from the Loam from the graveyard"; dredge only returns it to hand.
  const dredge = q.match(/^Dredge (.+?)\?\s*\((\d+) cards? (?:are|is) milled\)/iu);
  if (dredge) return `"yes" = mill ${dredge[2]} and return ${dredge[1]} from your graveyard to your hand instead of drawing; casting it is a separate play. "no" = draw normally.`;
  return `"yes" = ${q.replace(/\?\s*$/, '')}. "no" = don't.`;
}

/** Environment 65: his own side first, then each opponent in seat order (it was opponents first, his side last, which
 * in a four-player game put his creatures under three opponents' boards). */
function orderedBoard(board) {
  if (!Array.isArray(board)) return [];
  return [...board].sort((a, b) => Number(Boolean(b?.is_you)) - Number(Boolean(a?.is_you)));
}

/** The board on its own, as the decision shows it: for the planning call. */
export function renderBoard(board, { choices = null } = {}) {
  if (!board) return '';
  return decodeEntities(['Board:', ...orderedBoard(board).map(player => playerBlock(player, { board, choices }))].join('\n'));
}

/**
 * A choice the game has already cancelled twice or more this turn (2026-12-21): marked on its line so the next try is
 * a different line of play, not the same one. Facts only: the choice stays legal and can still be picked.
 */
function cancelledMark(cancelled, c) {
  const hit = c?.id != null ? cancelled?.get?.(String(c.id)) : null;
  if (!hit || hit.times < 2) return '';
  return `  [the game cancelled this ${hit.times} times this turn${hit.why ? ` (${hit.why})` : ''}; check what has changed before trying again]`;
}

/** The user message for one decision: what's being asked, the board, the legal choices. */
/** XMage's context counts rounds ("T6" is round 6, both players' turns), its history counts every player's turn
 * ("Turn 11"). Say "Round" so the two numbers don't read as the same clock. */
export function whenLine(context) {
  return String(context || '?').replace(/^T(\d+)\b/u, 'Round $1');
}
// recentNote moved to table-view.mjs (environment 65) so the planner reads the same note.
export { recentNote };
/** A seat that has lost or left: XMage keeps it on the board (has_left from the bridge, or no life left). */
export function seatOut(seat) {
  return Boolean(seat?.has_left) || Number(seat?.life) <= 0;
}

export function protectedManaGuidance(p, policyTrace) {
  if (!policyTrace?.entries?.length || p?.action_type !== 'GAME_SELECT') return null;
  const casts = (p.choices || []).filter(c => c?.action === 'cast');
  if (!casts.length) return null;
  const you = (p.board || []).find(s => s?.is_you);
  if (!you) return null;
  const bf = Array.isArray(you.battlefield) ? you.battlefield : [];
  const relevantPolicies = policyTrace.entries.filter(e =>
    e.kind === 'protect' && (e.outcome === 'MATCH' || (e.outcome === 'UNKNOWN' && (e.authority_tier ?? 2) <= 2)));
  if (!relevantPolicies.length) return null;

  const protectedMap = new Map();
  for (const pol of relevantPolicies) {
    for (const ref of pol.cards || []) {
      const card = bf.find(c => c.id === ref.id);
      if (card && !card.tapped && isManaPermanent(card)) {
        const prev = protectedMap.get(card.id) || { card, policies: [] };
        prev.policies.push(pol.ref || pol.id);
        protectedMap.set(card.id, prev);
      }
    }
  }
  if (!protectedMap.size) return null;

  const protectedList = [...protectedMap.values()].map(({ card, policies }) => `${card.id} ${card.name} (${policies.join(', ')})`).join('; ');
  const covered = [];
  const uncovered = [];
  for (const cast of casts) {
    // Environment 49: any source strict payment can use, except the protected ones.
    const found = planFromSources(cast.mana_cost, p.board, { exclude: [...protectedMap.keys()] });
    if (found) covered.push(`${cast.name} (${cast.id}) -> "mana_plan": "${found.plan.join(',')}", "auto_tap": false`);
    else uncovered.push(`${cast.name} (${cast.id})`);
  }
  const lines = [`Active policy protects untapped mana permanent ${protectedList}: XMage auto-tap may tap it unless you name the sources to pay with.`];
  if (covered.length) lines.push(`Payment preserving protected permanent(s): ${covered.join(' | ')}.`);
  if (uncovered.length) lines.push(`No strict plan without the protected permanent(s): ${uncovered.join(', ')}.`);
  return lines.join('\n');
}

/** "pay 2 life? (otherwise Hallowed Fountain becomes tapped)": the land and the life, or null for any other question. */
export function landEntryChoice(p) {
  const m = /^pay (\d+) life\? \(otherwise (.+?) becomes tapped\)/iu.exec(String(p?.message ?? ''));
  return m ? { life: Number(m[1]), land: m[2] } : null;
}

const TYPE_COLOR = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };

/**
 * Environment 36 (2026-12-18): the facts a "pay life or enter tapped" question depends on. XMage asks it outside
 * priority, so the prompt had no hand and no lands: he paid 34 of 38 times on 2026-12-18 and 16 of those lands were
 * never tapped before his next untap ("enables casting Tarmogoyf this turn" with one land). These are verified facts
 * from known costs and land mana, never a verdict: abilities, draws, land drops and bluffs are named as uncounted.
 */
export function landEntryLines(p) {
  const entry = landEntryChoice(p);
  const you = p?.board?.find(pl => pl.is_you);
  if (!entry || !you) return [];
  const catalog = catalogCard(entry.land);
  const colors = [...new Set(landTypes({ name: entry.land }, p.board).map(t => TYPE_COLOR[t]))];
  const rules = colors.length ? [`{T}: Add ${colors.map(c => `{${c}}`).join(' or ')}.`] : String(catalog?.text ?? '').split('\n').map(l => l.replace(/^\(|\)$/gu, ''));
  const entering = { id: 'entering', name: entry.land, is_land: true, tapped: false, rules };
  const bf = (you.battlefield ?? []).filter(c => !(c.name === entry.land && c.id === 'entering'));
  const without = landManaPool(bf).sources;
  const withIt = landManaPool([...bf, entering]).sources;
  const made = landMana(entering, bf);
  const lines = [`=== ${entry.land.toUpperCase()}: PAY ${entry.life} LIFE OR ENTER TAPPED ===`,
    `Untapped, ${entry.land}${colors.length ? ` (${landTypes({ name: entry.land }, p.board).join(' ')})` : ''} adds ${made ? made.colors.join(' or ') : 'mana its text names'}. Your other untapped lands now: ${without.length ? without.map(s => `${s.name} (${s.colors.join('/')})`).join(', ') : 'none'}.`];
  const ownTurn = Boolean(you.is_active);
  const opponent = p.board.find(pl => !pl.is_you)?.name ?? 'the opponent';
  const onlyWith = [], either = [], neither = [], uncounted = [];
  const warped = warpedCards(you);
  for (const c of [...(you.hand ?? []), ...warped]) {
    if (isLandCard(c)) continue;
    const cost = String(c.mana_cost ?? catalogCard(c.name)?.cost ?? '').toUpperCase();
    const label = `${c.name}${cost ? ` ${cost}` : ''}${warped.includes(c) ? ` (${WARPED})` : ''}`;
    if (!cost || !/^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(cost)) { uncounted.push(label); continue; }
    const type = String(catalogCard(c.name)?.type ?? '');
    const instant = /\bInstant\b/u.test(type) || (c.rules ?? []).some(r => /^Flash\b/u.test(String(r)));
    const castable = !landPaymentGap(cost, withIt).length;
    const already = !landPaymentGap(cost, without).length;
    const card = { label, instant };
    if (castable && !already) onlyWith.push(card); else if (already) either.push(card); else neither.push(card);
  }
  const speed = c => (c.instant ? ' (instant speed)' : ownTurn ? '' : ' (sorcery speed: not before your next turn)');
  lines.push(`Your ${warped.length ? '' : "hand's "}spells castable only if it enters untapped, from lands you have now: ${onlyWith.length ? onlyWith.map(c => c.label + speed(c)).join(', ') : 'none'}.`);
  if (either.length) lines.push(`Castable either way: ${either.map(c => c.label).join(', ')}.`);
  if (neither.length) lines.push(`Not castable from these lands either way: ${neither.map(c => c.label).join(', ')}.`);
  if (uncounted.length) lines.push(`Variable or alternative costs, not counted: ${uncounted.join(', ')}.`);
  const holdUp = onlyWith.filter(c => c.instant);
  if (holdUp.length) lines.push(`Instants you could hold up on ${opponent}'s turn only with it untapped: ${holdUp.map(c => c.label).join(', ')}.`);
  if (!onlyWith.length) lines.push('No additional currently known spells become castable by entering untapped.');
  lines.push('Counted: known spell costs and land mana. Not counted: activated abilities, cards you draw, another land drop, and bluffing.');
  return lines;
}

/**
 * Environment 47: an offered land play is a free action that a pass may give up. Steven passed six land drops in a
 * row with Mountain in hand (2026-12-18_20-36-40-1, turns 3 to 8), and no decision prompt said the drop was unused.
 * Facts only: the drop, its cost, whether this is the last main phase, and which of his own holds name the land.
 */
export function landDropLine(p, holds = []) {
  const lands = (p.choices ?? []).filter(c => c.action === 'land');
  if (!lands.length) return null;
  const last = /postcombat main|second main|main 2/iu.test(String(p.context ?? '')) ? ' This is your last main phase this turn.' : '';
  const held = holds.map(h => `${h.id} holds ${h.cards.map(c => `${c.id} ${c.name}`).join(', ')} from play_land`).join('; ');
  return `Land drop: unused this turn. Playing ${lands.map(c => `${c.id} ${c.name}`).join(' or ')} costs no mana.${last}${held ? ` (${held}.)` : ''}`;
}

export function renderDecision(position, { recent = '', feasibility = false, paymentGuidance = null, landHolds = [], cancelledChoices = null, hits = null, pressure = null, repeatPasses = 0, attackNow = null, declaredAttackers = null, attackWhy = null, intents = null, keepPicked = null } = {}) {
  const blockers = blockerChoices(position);
  const isBlocker = blockers.length > 0;
  // The bridge can list playable spells and abilities alongside blockers.
  // XMage's blocker callback only handles block selections and confirmation.
  const p = isBlocker ? { ...position, choices: blockers } : position;
  const msg = String(p.message || p.action_type || '').toLowerCase();
  // Environment 78: what is asked comes from XMage's request structure (request-kind.mjs), not the message alone. "mana"
  // in "a permanent with mana value 3 or greater" made a target pick a mana decision.
  const kind = requestKind(p).kind;
  const isMulligan = kind === 'mulligan';
  const isMana = kind === 'mana_choice';
  const isCombat = (p.choices || []).some((c) => c.choice_type === 'attacker' || c.choice_type === 'blocker');
  // Environment 65: choosing whom to attack ("Select a player, planeswalker, or battle to attack") is a combat
  // decision too. It had no history at all: 4 of 4 target picks in 2026-12-21_22-03-20 saw life totals only.
  const isAttackTarget = kind === 'attack_target';
  const fullContext = isPriority(p) || (isCombat && !isBlocker) || isAttackTarget;
  const players = p.board?.length ?? 2;
  const you = yourName(p.board);

  // Environment 80 (Brad, 2026-12-23): the question sits right above its legal choices, after the board, mana and hand
  // it is about. It opened the prompt, a third of the way down once goals, rules and matchup were put in front of it.
  // Its "Life:" line went: TABLE AT A GLANCE and each seat's BOARD line already say it (13 life mentions a prompt).
  const head = [
    '=== DECISION ===',
    `Decision: ${p.bill && !p.casting ? String(p.message ?? '').replace('(tapping to pay for a spell)', `(paying ${p.bill.cost} for ${p.bill.name})`) || p.action_type : p.message || p.action_type}`,
    ...[askedAbout(p)].filter(Boolean),
    `When: ${whenLine(p.context)}`,
  ];
  const out = [];
  // A target pick (GAME_TARGET: "Select a nonland permanent an opponent controls") is where "who is the threat"
  // decides the answer, so it gets the glance too (2026-12-21_22-33-51 #105 had none).
  const isTargetPick = p.action_type === 'GAME_TARGET' || (p.choices || []).some(c => c.target_type);
  if (!isMulligan && !isMana && hits && p.board?.length && (fullContext || isBlocker || isTargetPick)) out.push('', ...tableGlance(p.board, hits, { players }));
  // Environment 66: the pressure estimate, wherever the glance is shown.
  if (!isMulligan && !isMana && pressure && (fullContext || isBlocker || isTargetPick)) out.push('', ...pressureLines(pressure));
  if (recent && fullContext) out.push('', '=== RECENT TURNS ===', recentNote(players), readableHistory(recent, { you }));
  if (p.board) {
    const you = p.board.find((pl) => pl.is_you);
    if (!isMulligan && !isMana) {
      out.push('', '=== BOARD ===');
      for (const player of orderedBoard(p.board)) out.push(playerBlock(player, { includeHand: false, board: p.board, choices: p.choices }));
    }
    if (you && !isMulligan && ((fullContext && !isAttackTarget) || isMana)) {
      out.push('', '=== MANA AVAILABLE ===', manaBlock(you, p.board));
    }
    // Environment 96: what he already owes stands above anything he wants to do.
    const owed = isMulligan ? [] : obligationLines(p);
    if (owed.length) out.push('', '=== OBLIGATIONS ===', ...owed);
    if (you && isMulligan) {
      const commander = commanderLines(you);
      if (commander.length) out.push('', '=== YOUR COMMANDER ===', ...commander);
    }
    if (you && (isMulligan || isPriority(p))) {
      const economics = isMulligan ? mulliganLines(p.message, you.hand?.length) : [];
      if (economics.length) out.push('', '=== MULLIGAN ===', ...economics);
      const opening = feasibility && isMulligan ? openingHandFeasibility(you.hand, you.commanders ?? you.command_zone) : null;
      if (opening) {
        // Environment 76: the hand's mana by turn, guaranteed or conditional (opening-mana.mjs). The MDFC land faces the
        // older check reads stay; the planner doesn't play them yet.
        out.push('', '=== OPENING HAND MANA ===', ...openingManaLines(you.hand, you.commanders ?? you.command_zone),
          ...(opening.mdfcLands?.length
            ? [
              `MDFC land plays in hand (nonland cards outside the battlefield): ${opening.mdfcLands.length} (${opening.mdfcLands.map(m => `${m.name} // ${m.backName}: ${m.entryNote}${m.colors.length ? `, adds ${m.colors.map(c => `{${c}}`).join(' or ')}` : ''}`).join('; ')})`,
            ]
            : []));
      }
      out.push('', `=== YOUR HAND (${you.hand?.length ?? you.hand_size ?? 0}) ===`);
      if (you.hand?.length) {
        for (const c of you.hand) out.push(cardLine(c, { facts: handFacts(c, p.board) }));
      } else {
        out.push('  (empty)');
      }
    }
  }
  const landEntry = landEntryLines(p);
  if (landEntry.length) out.push('', ...landEntry);
  const hasStackOrCombat = p.stack?.length || p.combat?.length || p.incoming_attackers?.length;
  if (hasStackOrCombat) out.push('', '=== STACK & COMBAT ===');
  if (p.stack?.length) out.push(`Stack: ${compactDamageStack(p.stack, s => stackLine(s, p.board)).join(' | ')}`);
  const paying = costPaymentLines(p);
  const mine = paying.length ? null : spellBeingTargeted(p);
  if (paying.length) out.push(...paying);
  const revealed = revealedHandLine(p, name => catalogCard(name)?.text);
  if (revealed) out.push(revealed);
  for (const r of p.looked_at ?? []) if (r?.card) out.push(`Only you looked at this card this turn (${r.from}): ${r.card}.`);
  for (const r of p.revealed ?? []) if (r?.cards?.length) out.push(`Revealed (${r.from}): ${r.cards.join(', ')}.`);
  if (mine) out.push(`You are choosing the target for your own ${mine.name || 'spell'}.`, ...damageTargetLines(p, mine), ...pendingDamageLines(p, mine));
  if (p.combat?.length) out.push(`Combat: ${JSON.stringify(p.combat)}`);
  if (p.incoming_attackers?.length) out.push(`Attacking you: ${blockAttackers(p).map(a => `${a.id} ${a.name}${a.power != null ? ` ${a.power}/${a.toughness}` : ''}${[a.menace && 'menace', a.flying && 'flying', a.shadow && 'shadow'].filter(Boolean).map(k => ` (${k})`).join('')}`).join(', ')}`);
  out.push('', ...head);
  if (p.choices?.length) {
    out.push('', isBlocker ? '=== AVAILABLE BLOCKERS (use these IDs before the colon in each pair) ==='
      : '=== LEGAL CHOICES (answer with the quoted id after the arrow) ===');
    const owners = permanentOwners(p.board);
    const rulesById = new Map((p.board ?? []).flatMap(pl => ['battlefield', 'hand', 'graveyard', 'exile', 'command_zone']
      .flatMap(zone => (Array.isArray(pl[zone]) ? pl[zone] : []))).filter(card => card?.id != null)
      .map(card => [String(card.id), cleanRules(card.rules)]));
    const seat = p.board?.find(pl => pl.is_you);
    const myField = seat?.battlefield ?? [];
    const pay = Object.assign(paymentNote(myField, seat?.mana_pool, seat?.graveyard), { seat, battlefield: myField, pool: seat?.mana_pool ?? {}, mana: liveMana(seat), stack: p.stack ?? [], board: p.board });
    // Environment 50: a "choose one or more" spell's mode loop says what is chosen and what Done does.
    const modes = modeChoice(p, catalogCard(/^Choose mode .*?:\s*(.+)$/u.exec(String(p.message ?? ''))?.[1])?.text, { mvOf: cardManaValue });
    if (modes) {
      out.push(...modes.lines.map(line => `  ${line}`));
      for (const c of p.choices) out.push(`  ${modes.labels.get(c.index ?? c.id)} -> "${c.id ?? String(c.index)}"`);
    } else {
      // Environment 129: a creature with nothing it can block is named below the list, not offered in it.
      const stuck = isBlocker ? p.choices.filter(c => c.choice_type === 'blocker' && /^ — can't block(?: any attacker|$)/u.test(blockOptions(p, c))) : [];
      for (const c of p.choices.filter(x => !stuck.includes(x))) out.push(choiceLine(c, owners, exileCast(p, c), rulesById, pay, commandZoneCast(p, c), attackAll(p, c)).replace(/(?= -> "[^"]*"$)/u, () => noTargetNote(c, rulesById.get(String(c.id)), p.board)) + (isBlocker && c.choice_type === 'blocker' ? blockOptions(p, c) : '') + cancelledMark(cancelledChoices, c));
      if (stuck.length) out.push(`  Not choices: ${stuck.map(c => `${c.id} ${c.name}${blockOptions(p, c)}`).join('; ')}.`);
      if (stuck.length && stuck.length === blockers.length) out.push('  You have no legal block here: answer "choice": "no".');
    }
    out.push(...nameLines(p));
    const cannot = cannotAttackLine(p);
    if (cannot) out.push(cannot);
    const canAttack = p.choices.filter(c => c.choice_type === 'attacker' && c.id != null);
    if (canAttack.length > 1) out.push(`To attack with only some of them, list their ids: {"attackers": "${canAttack.slice(0, 2).map(c => c.id).join(',')}", "why": "..."}. "all" sends every one of them.`);
    // Environment 70 (Brad, 2026-12-22, from 2026-12-22_00-06-58 #48-#49): whom to attack names what is already
    // attacking, and both combat prompts carry his intents. He chose "All attack", then, asked whom, wrote "I am
    // choosing not to attack anyone yet" and had to pick LeinoreMage1: the prompt showed three players and nothing else.
    const isAttackerPick = (p.choices ?? []).some(c => c.choice_type === 'attacker');
    if (isAttackTarget && attackNow) {
      const named = id => `${id} ${(p.board ?? []).flatMap(s => s.battlefield ?? []).find(c => String(c.id) === id)?.name ?? ''}`.trim();
      out.push(`This asks whom ${named(attackNow.asking)} attacks. ${attackNow.then.map(named).join(', ')} ${attackNow.then.length === 1 ? 'follows' : 'follow'} next, and you choose for each. Not attacking is no longer an option here.`);
    } else if (isAttackTarget && declaredAttackers?.length) {
      out.push(`Your attack is already declared: ${declaredAttackers.map(c => `${c.id} ${c.name}`).join(', ')} ${declaredAttackers.length === 1 ? 'is' : 'are'} attacking. This only picks which player ${declaredAttackers.length === 1 ? 'it attacks' : 'they attack'}; not attacking is no longer an option here.`);
    }
    // Environment 113 (Brad, table bb07, 2026-12-30): GPT chose its attacker to hit Antigravity's empty board, then was asked
    // whom without that reason in front of it, and sent it into Claude's twelve blockers (#235-#236, and #178-#179).
    if (isAttackTarget && attackWhy) out.push(`Your reason when you chose the attack: "${String(attackWhy).replace(/\s+/gu, ' ').trim().slice(0, 400)}". If it names a player, that is who you meant to attack; change it only if something is different now.`);
    if (isAttackerPick && players > 2) out.push('You are asked whom they attack right after this. Say in "why" which player you mean, and whether that player can block.');
    if ((isAttackTarget || isAttackerPick) && intents && Object.keys(intents).length) {
      out.push(`Your intents from your table read: ${Object.entries(intents).map(([who, i]) => `${who} ${i}`).join(' · ')}.`);
    }
    const spend = blockerSpendLine(p, pressure, isCombat || isBlocker);
    if (spend) out.push(spend);
    out.push(...copyAbilityLines(p), ...sweepLines(p), ...keepPowerLines(p, { picked: keepPicked ?? [] }), ...filterOnlyLines(p));
    const ownTargets = paying.length ? null : ownTargetsLine(p);
    if (ownTargets) out.push(ownTargets);
    // Environment 69: he passed this exact prompt and it came straight back.
    if (repeatPasses >= 2) out.push(`You have passed this exact prompt ${repeatPasses} times in a row and it came straight back each time: passing is not ending it. If one of the options is acceptable, choose it.`);
    const landDrop = landDropLine(p, landHolds);
    if (landDrop) out.push(landDrop);
    const search = searchFit(p);
    if (search) {
      out.push(search.fits.length
        ? `Only these are ${search.filter} cards: ${search.fits.map(c => `${c.id ?? c.index} ${c.name}`).join(', ')}. XMage lists the others too, but picking one of them is refused.`
        : `None of these is a ${search.filter} card, so none can be picked.${passIsLegal(p) ? ' Answer "no" to choose nothing.' : ''}`);
      out.push(...fetchColorLines(p, search.fits, { isLand: isLandCard, landTypes, landMana, catalogCard }));
    }
    out.push(...landSacrificeLines(p, isLandCard), ...dividedLines(p));
    out.push(...pendingActivationLines(p), ...underwritingLines(p), ...threatLines(p), ...loopLines(p), ...untapLoopLines(p), ...lethalAttackLines(p));
  } else if (isNumericDecision(p)) {
    out.push('', p.response_type === 'multi_amount'
      ? 'Submit an amounts list for this decision.' : 'Submit a whole number in the JSON field "amount".');
    out.push(...xCostLines(p), ...numberSweepLines(p));
  } else {
    out.push('', '=== LEGAL CHOICES ===', 'None besides passing.');
  }
  if (!isBlocker && p.choices?.length) out.push('Choose only a key printed in LEGAL CHOICES for this exact step. Hand and battlefield IDs identify visible objects; they do not offer actions. To activate a permanent, choose its offered activation first, then select its target when the game asks. An effect may target only what its text permits.');
  if (p.min != null || p.max != null) out.push(`Limits: min ${p.min ?? '?'}, max ${p.max ?? '?'}`);
  if (p.response_type === 'multi_amount' && p.items?.length) {
    out.push('', `Split ${p.total_min === p.total_max ? `exactly ${p.total_max}` : `a total of ${p.total_min ?? '?'} to ${p.total_max ?? '?'}`} across these, in order:`);
    p.items.forEach((it, i) => out.push(`  ${i + 1}. ${it.description || `item ${i + 1}`} (${it.min ?? 0} to ${it.max ?? '?'})`));
    out.push(`Answer with "amounts": a list of ${p.items.length} numbers, like [${p.items.map((it) => it.default ?? it.min ?? 0).join(', ')}].`);
  }
  if (passIsLegal(p) && (isPriority(p) || p.response_type !== 'boolean')) out.push('You may pass with choice "no".');
  const meaning = yesNoMeaning(p);
  if (meaning) out.push(meaning);
  out.push(...lifePaymentLines(p), ...billLines(p), ...pickLines(p));
  if (isBlocker) {
    out.push('Assign each blocker ID once at most. Several different blockers may share an attacker ID. A blocker cannot cover two attackers in this assignment.');
    out.push('For blocks, use the JSON field "blockers" with a comma-separated list of blocker:attacker IDs. Use "choice" only for "no" (no blocks).');
    out.push('Menace requires two or more distinct blockers on that same attacker, or leave it unblocked. Repeat the attacker ID for each blocker.');
    const menace = blockAttackers(p).find(a => a.menace);
    if (menace && blockers.length >= 2) {
      const example = blockers.slice(0, 2).map(b => `${b.id ?? b.index}:${menace.id}`).join(',');
      out.push(`Double-block format: ${JSON.stringify({ blockers: example, why: 'Both creatures block the menace attacker.' })}`);
    }
  } else if (keepPick(p)) out.push('Answer format: {"keep": [ids to keep], "why": "..."}');
  else if ((p.choices ?? []).some(c => c.choice_type === 'attacker')) out.push(`Answer format: ${p.already_attacking?.length ? '"attackers": "p1,p2" to add more, or "choice": "no" when your attack is complete (the ones declared still attack)' : '"attackers": "p1,p2" or "all", or "choice": "no" for no attack'}`);
  else if (p.respond_with) out.push(`Answer format: ${p.respond_with}`);
  if (p.action_type === 'GAME_SELECT' && p.choices?.some(card => card.action === 'cast' || abilityChoice(p, card.id ?? card.index))) {
    out.push('Optional explicit payment for a fixed-cost spell or a single activated ability: include "mana_plan" as an ordered comma-separated list of the untapped mana sources to tap (lands, mana rocks, creatures that can tap) and "auto_tap": false. A source with several mana abilities takes its color, like "p12:R". Mana beyond the cost stays in your pool.');
    const extra = p.choices.filter(card => card.action === 'cast' && hasExtraCost(card, p.board)).map(card => card.name);
    if (extra.length) out.push(`${[...new Set(extra)].slice(0, 4).join(', ')}: to pay the kicker or other extra cost too, list its sources after the ones for the printed cost. Auto-tap pays whatever the plan leaves out.`);
    const byHand = handSources(p.board);
    if (byHand.length) out.push(`A plan can't use ${byHand.slice(0, 4).join(', ')}. To spend that mana, make it first: "choice": "tap:${byHand[0].split(' ')[0]}", and you are asked again with it floating. Mana you don't spend is lost when the phase ends.`);
    const guidance = typeof paymentGuidance === 'string' ? paymentGuidance : null;
    if (guidance) out.push(guidance);
  }
  while (out[0] === '') out.shift();
  return decodeEntities(out.join('\n'));
}

// ---- reading the reply ---------------------------------------------------------

/** Find the first balanced JSON object in a reply, tolerating fences and chatter. */
// Reply keys a model may write after a string it forgot to close ("why": "... depends_on": [...]).
const REPLY_KEYS = 'depends_on|serves|defer|choice|why|blockers|attackers|mana_plan|auto_tap|ops|investigate|say|intent';

/**
 * Two slips local models make, repaired only when the reply does not parse as written, and named in `repaired` so the
 * record shows it (harness audit 2026-12-20, Gemma 4 12B): backslash-escaped quotes it writes itself
 * ({"name\":\"Hearthhull"}), 25 planner replies in two games; and a "why" left open before the next key, which lost a
 * land drop at 2026-12-20_17-55-48 #181.
 */
export function repairJson(text) {
  const s = String(text || '');
  const fixes = [];
  if (s.includes('\\"')) fixes.push({ repaired: 'escaped_quotes', text: s.replace(/\\"/gu, '"') });
  const keys = new RegExp(`([^"\\s{,\\[])(\\s*)(${REPLY_KEYS})"\\s*:`, 'gu');
  if (keys.test(s)) {
    const closed = s.replace(keys, '$1", "$3":');
    // Environment 90: the same slip closes the object after depends_on, before the choice (… depends_on": ["p12"]} ,
    // "choice": "p12"}). Read alone, the first object has no choice (2026-12-24_14-04-39 #81, 14-08-42 #115).
    const joined = closed.replace(/\]\s*\}\s*,?\s*"(choice|attackers|blockers)"\s*:/u, '], "$1":');
    if (joined !== closed) fixes.push({ repaired: 'unclosed_string', text: joined });
    fixes.push({ repaired: 'unclosed_string', text: closed });
  }
  // Environment 82 (harness report, 2026-12-23): three slips from Gemma's environment-80 planning replies, each one
  // refused whole. A key that never closed its quote ("ops:[]}), two ops run together (…comeback.","},"op":"intend")
  // and a criterion kind written as a bare key ({"cast","name":…}).
  const slips = s.replace(/"(ops|think|why|choice):/gu, '"$1":')
    .replace(/","\},\s*"op"\s*:/gu, '"},{"op":')
    // Environment 89: {"cast", {"name": …}} is the kind and its fields with a comma for the colon.
    .replace(/\{\s*"(cast|control|life|zone_count|counters)"\s*,\s*\{/gu, '{"$1":{')
    .replace(/\{\s*"(cast|control|life|zone_count|counters)"\s*,/gu, '{"kind":"$1",');
  if (slips !== s) fixes.push({ repaired: 'shape_slips', text: slips });
  return fixes;
}

/**
 * Environment 109: marks around a right answer that aren't part of it. gpt-oss-20b wrote "choice": "\"0\"" 14 times in the
 * night bench and was refused each time; one refusal turned into the wrong mana and a lost game (2026-12-30_05-29-32 #91).
 * It also writes a land's color as its own entry ("p40,U,p68,U") or as "p10:pU". Only marks with one reading are taken off.
 */
function tidyReply(result) {
  if (!result.ok) return result;
  let tidied = null;
  const reply = { ...result.reply };
  for (const key of ['choice', 'attackers', 'blockers', 'mana_plan']) {
    if (typeof reply[key] !== 'string') continue;
    let value = reply[key].trim();
    for (let m; (m = /^(["'`])([^"'`]+)\1$/u.exec(value)); tidied = 'extra_quotes') value = m[2].trim();
    if (key === 'mana_plan') {
      const plan = value.replace(/(^|,)(\s*p\d+)\s*(?:,|:p)\s*([WUBRGC])(?=\s*(?:,|$))/gu, '$1$2:$3');
      if (plan !== value) { value = plan; tidied ??= 'plan_colors'; }
    }
    if (tidied) reply[key] = value;
  }
  return tidied ? { ...result, reply, repaired: result.repaired ?? tidied } : result;
}

export function parseReply(text) {
  return tidyReply(readReply(text));
}

function readReply(text) {
  const strict = parseStrict(text);
  if (strict.ok) return strict;
  for (const fix of repairJson(text)) {
    const again = parseStrict(fix.text);
    if (again.ok) return { ...again, repaired: fix.repaired };
  }
  return strict;
}

function parseStrict(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  if (start < 0) return { ok: false, error: 'no JSON object in the reply' };
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        const reply = JSON.parse(s.slice(start, i + 1));
        if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return { ok: false, error: 'the reply is not a JSON object' };
        return { ok: true, reply };
      } catch (e) {
        return { ok: false, error: `the JSON didn't parse: ${e.message}` };
      }
    }
  }
  return { ok: false, error: 'the JSON object never closed' };
}

/** Where the object opening at s[start] closes (the index after it), or -1. */
function objectEnd(s, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) { if (ch === '\\') i++; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Ops he wrote after closing the list one bracket early: {"ops":[A]} , B, C]}. Environment 93: his "play Urborg, cast
 * Thoughtseize" was dropped that way without a word, and 19 replies of the environment-90 batch lost ops after the end.
 * Only a direct continuation is read. Prose followed by a second draft is not: which draft he meant would be a guess.
 */
export function continuedOps(text) {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  let at = start < 0 ? -1 : objectEnd(s, start);
  const ops = [];
  while (at > 0) {
    const next = /^[\s\]}]*,\s*(?=\{\s*"op"\s*:)/u.exec(s.slice(at));
    if (!next) break;
    const from = at + next[0].length;
    at = objectEnd(s, from);
    if (at < 0) break;
    try { ops.push(JSON.parse(s.slice(from, at))); } catch { break; }
  }
  return ops;
}

// ---- legality -------------------------------------------------------------------

function isSingleAmount(p) {
  return p.response_type === 'amount' || p.response_type === 'number' || p.action_type === 'GAME_GET_AMOUNT';
}

export function isNumericDecision(p) {
  return isSingleAmount(p) || p.response_type === 'multi_amount';
}

/** "Choose which mana to produce from Thundering Falls (tapping to pay for a spell)". */
const whichMana = p => p.action_type === 'GAME_CHOOSE_ABILITY' && /^Choose which mana to produce\b/iu.test(String(p.message ?? ''));

/** XMage's numeric actions accept numbers. Optionality flags on them do not authorize a pass. */
export function passIsLegal(p) {
  if (isNumericDecision(p)) return false;
  // 2026-12-23 (harness report): the bridge answers a GAME_CHOOSE_CHOICE only with an index or text, never a pass. On
  // Ragavan's "You may choose an alternative cost" the harness offered "no", and every pass came back "Integer 'index'
  // or string 'text' required" (13 decisions, 26 refusals, game 2026-12-23_22-39-11). An unpayable pick is cancelled
  // by XMage at payment, so picking is always safe.
  if (p.action_type === 'GAME_CHOOSE_CHOICE') return false;
  // Environment 107: "no" to which mana a tapped land makes never cancels anything. XMage taps the land again and asks
  // again until the bridge's loop guard picks the first ability (2026-12-29_16-28-34 #103-110: Song of Creation lost).
  if (whichMana(p)) return false;
  return p.required !== true || p.can_cancel === true;
}

/** A priority stop: "Play spells and abilities" / "Play instants...". The bridge sends these as
 * GAME_SELECT, as response_type "select" when something is playable and "boolean" when nothing is.
 * Answering "no" here is passing priority, not answering a yes/no question. */
export function isPriority(p) {
  return p.action_type === 'GAME_SELECT';
}

function choiceKeys(p) {
  const keys = new Set();
  for (const c of p.choices || []) {
    if (c.id != null) keys.add(String(c.id));
    if (c.index != null) keys.add(String(c.index));
  }
  return keys;
}

/** The keys to show Steve: ids where choices have them, indexes otherwise. */
function preferredKeys(p) {
  return (p.choices || []).map((c) => String(c.id ?? c.index));
}

const PASS_WORDS = new Set(['no', 'pass', 'none', 'skip']);

/**
 * Check a parsed reply against the pending decision. Returns
 *   { ok: true, verb, args, passed }   a move the Warden can be asked about
 *   { ok: false, error }               Steve's answer isn't legal here
 * `passed` marks a deliberate decline, as opposed to answering "no" to a yes/no question.
 */
export function validateReply(reply, p) {
  // Environment 88: the answer written as JSON inside "choice" ("choice": "{\"amounts\": [2]}") is read as those
  // fields. Game 2026-12-24_02-30-28 #47 and #73: the right trample assignment refused twice, then forced.
  if (typeof reply.choice === 'string' && /^\s*\{[\s\S]*\}\s*$/u.test(reply.choice)) {
    let inner = null;
    try { inner = JSON.parse(reply.choice); } catch { /* not JSON: judged as written */ }
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const { choice: _, ...rest } = reply;
      return validateReply({ ...rest, ...inner, why: reply.why ?? inner.why }, p);
    }
  }
  const why = typeof reply.why === 'string' ? reply.why : '';
  const choice = reply.choice == null ? null : String(reply.choice).trim();
  const lower = choice?.toLowerCase() ?? null;
  const keys = choiceKeys(p);
  // Environment 79: a keep-pick answered with the whole list. The first id goes now; play.mjs sends the rest one at a
  // time, then ends the selection.
  const keepAsk = keepPick(p);
  // Environment 130: XMage un-picks a creature picked twice, so naming one that is already kept means he is done.
  const held = keepAsk ? (p.kept_picks ?? []).map(String) : [];
  const done = () => ({ ok: true, verb: 'mtg_pass', args: {}, passed: false, why, keep: [], kept: held });
  if (choice != null && held.includes(choice)) return done();
  if (keepAsk && reply.keep != null && reply.choice == null) {
    const ids = (Array.isArray(reply.keep) ? reply.keep : String(reply.keep).split(',')).map(x => String(x).trim()).filter(Boolean);
    const unique = [...new Set(ids)];
    const offered = new Map((p.choices ?? []).map(c => [String(c.id ?? c.index), c]));
    // XMage stops offering what no longer fits beside the kept ones, and he may still want it in their place.
    if (held.length) for (const c of (p.board ?? []).find(s => s?.is_you)?.battlefield ?? []) if (creatureOf(c) && !offered.has(String(c.id))) offered.set(String(c.id), c);
    const missing = unique.filter(x => !offered.has(x));
    if (missing.length) return { ok: false, error: `"keep" lists ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not among your creatures here. Use ids from LEGAL CHOICES.` };
    if (held.length) {
      // What he lists joins what is kept when it all fits. When it doesn't, the list is the whole answer and takes its place.
      const total = ids => ids.reduce((n, x) => n + numberOf(offered.get(x)?.power), 0), fresh = unique.filter(x => !held.includes(x));
      if (!fresh.length) return done();
      const drop = keepAsk.selected + total(fresh) > keepAsk.limit ? held.filter(x => !unique.includes(x)) : [];
      if (keepAsk.selected - total(drop) + total(fresh) > keepAsk.limit) return { ok: false, error: `"keep" adds up to total power ${keepAsk.selected - total(drop) + total(fresh)}, over ${keepAsk.limit}. Drop creatures until the total is ${keepAsk.limit} or less. ${held.join(', ')} ${held.length === 1 ? 'is' : 'are'} kept already: answer "keep": ${JSON.stringify(held)} to keep only ${held.length === 1 ? 'that one' : 'those'}.` };
      const steps = [...drop, ...fresh];
      return { ok: true, verb: 'mtg_choose', args: { choice: steps[0] }, passed: false, why, keep: steps, kept: held };
    }
    const power = unique.reduce((n, x) => n + numberOf(offered.get(x).power), 0);
    if (power + keepAsk.selected > keepAsk.limit) return { ok: false, error: `"keep" adds up to total power ${power + keepAsk.selected}, over ${keepAsk.limit}. Drop creatures until the total is ${keepAsk.limit} or less.` };
    if (!unique.length) return validateReply({ why, choice: 'no' }, p);
    return { ok: true, verb: 'mtg_choose', args: { choice: unique[0] }, passed: false, why, keep: unique };
  }
  // Environment 83: a choice XMage lets him name ("Choose a creature type": the bridge lists the deck's types, any type
  // is legal) takes "text": "Eldrazi", "choice": "text=Eldrazi", or the name itself. A name in the list goes by index.
  if (p.action_type === 'GAME_CHOOSE_CHOICE') {
    const written = keys.has(choice) ? null : namedChoice(p, reply.text ?? choice);
    if (written != null) return { ok: true, verb: 'mtg_choose', args: { choice: written }, passed: false, why };
    const named = reply.text != null ? String(reply.text) : /^text\s*=\s*(.+)$/iu.exec(choice ?? '')?.[1]
      ?? (choice && !keys.has(choice) && !PASS_WORDS.has(lower) && /^[A-Za-z][A-Za-z' -]{1,30}$/u.test(choice) ? choice : null);
    if (named != null) {
      const name = named.trim().replace(/^["']+|["']+$/gu, '');
      const listed = (p.choices ?? []).find(c => String(c.description ?? '').replace(/\s*\(.*\)$/u, '').toLowerCase() === name.toLowerCase());
      if (listed) return { ok: true, verb: 'mtg_choose', args: { choice: String(listed.index ?? listed.id) }, passed: false, why };
      if (/text=Name/u.test(String(p.respond_with ?? '')) || /^Choose a creature type\b/iu.test(String(p.message ?? ''))) {
        if (!/^[A-Za-z][A-Za-z' -]{1,30}$/u.test(name)) return { ok: false, error: `"${name}" isn't a name the game can take; give one word like "Eldrazi".` };
        return { ok: true, verb: 'mtg_choose', args: { text: name }, passed: false, why };
      }
    }
  }
  // "blockers": "no" (or "attackers": "none") says "no blocks" in the combat field itself. It was refused as an invalid
  // assignment, and the retry in 2026-12-20_20-18-24 #59 blocked with the creature his reason said to keep home.
  for (const field of ['blockers', 'attackers']) {
    const said = reply[field];
    // Environment 88: "blockers": "no" with "choice": "no" says no blocks twice (2026-12-24_02-24-49 #109, refused twice).
    if (said == null || (reply.choice != null && !PASS_WORDS.has(String(reply.choice).trim().toLowerCase()))) continue;
    const text = Array.isArray(said) ? said.join(',').trim() : String(said).trim();
    if (text === '' || PASS_WORDS.has(text.toLowerCase())) {
      const { [field]: _, ...rest } = reply;
      return validateReply({ ...rest, choice: 'no' }, p);
    }
  }

  reply = withoutLoneAutoTap(reply);
  if (hasPayment(reply)) {
    if (reply.attackers != null || reply.blockers != null || reply.amount != null || reply.amounts != null) {
      return { ok: false, error: 'A payment cannot be combined with another action.' };
    }
    // Environment 112: payment named on something that costs no mana is dropped, not refused. Two such refusals passed a main phase.
    if (isPriority(p) && !paidChoice(p, choice)) {
      const { mana_plan: plan, auto_tap: __, ...rest } = reply;
      const move = validateReply(rest, p);
      const named = (p.choices ?? []).find(c => [c.id, c.index].some(k => k != null && String(k) === choice));
      return move.ok && plan && named && !move.passed ? { ...move, plan_set_aside: { plan, name: named.name, kind: 'unsupported', reason: 'the game takes no named mana sources for this choice' } } : move;
    }
    const error = paymentError({ ...reply, choice }, p);
    if (error) {
      // Environment 104: a cast he can pay isn't lost to a plan strict payment can't carry. The rest of the checks run as if
      // he had left the plan out, the move says what was set aside, and play.mjs tells him.
      const aside = setAsidePlan({ ...reply, choice }, p, castPayState(p, choice));
      if (!aside) return { ok: false, error };
      const { mana_plan: _, auto_tap: __, ...rest } = reply;
      const move = validateReply(rest, p);
      return move.ok ? { ...move, plan_set_aside: aside } : move;
    }
    return { ok: true, verb: 'mtg_choose', args: { choice, ...paymentFields(reply) }, passed: false, why };
  }

  if (p.response_type === 'boolean' && !isPriority(p)) {
    if (lower === 'yes') {
      const fatal = fatalLife(p);
      if (fatal) return { ok: false, error: fatal };
      // Environment 83: an additional cost that leaves the spell unpayable is refused, with the total that would be owed.
      const addition = additionalCostLines(p);
      if (addition?.yes.state === 'short' && addition.no.state !== 'short') {
        return { ok: false, error: `${addition.add.label} ${addition.add.cost} would make ${p.casting?.name ?? 'the spell'} cost ${addition.total}, and your mana can't pay that (missing ${addition.yes.missing}); answer "no" to cast it without.` };
      }
      // Environment 103: never on a bill that loses the game unpaid. "no" loses anyway, so refusing "yes" could only turn a
      // mana count we got wrong into a loss.
      const pay = addition || fatalBill(p) ? null : optionalPayment(p);
      if (pay && !pay.payable && !pay.mana.unknown) return { ok: false, error: `Visible mana cannot pay ${pay.cost}.` };
    }
    const unpaid = lower === 'no' ? defaultRefusal(p) : lower === 'yes' ? starvingRefusal(p) : null;
    if (unpaid) return { ok: false, error: unpaid };
    if (lower === 'yes' || lower === 'no') return { ok: true, verb: 'mtg_choose', args: { choice: lower }, passed: false, why };
    return { ok: false, error: `this is a yes/no question; answer "yes" or "no", not ${JSON.stringify(reply.choice ?? null)}` };
  }

  // Environment 90: "choice": "p16,p42" at the attack is those two attacking (2026-12-24_13-57-58 #76: refused, and the
  // retry sent everyone because "I can only select one ID").
  if (reply.attackers == null && choice?.includes(',')) {
    const offered = new Set((p.choices ?? []).filter(c => c.choice_type === 'attacker').map(c => String(c.id)));
    const ids = choice.split(',').map(x => x.trim()).filter(Boolean);
    if (offered.size && ids.length > 1 && ids.every(id => offered.has(id))) return validateReply({ ...reply, choice: null, attackers: [...new Set(ids)].join(',') }, p);
  }

  // Environment 107: the bridge offered "yes (confirm)" here and it was refused; with attackers declared it can only mean done.
  if (reply.attackers == null && lower === 'yes' && p.already_attacking?.length && (p.choices ?? []).some(c => c.choice_type === 'attacker')) {
    return validateReply({ ...reply, choice: 'no' }, p);
  }

  if (reply.attackers != null) {
    const list = String(reply.attackers).trim();
    if (list.toLowerCase() === 'all') return { ok: true, verb: 'mtg_choose', args: { attackers: 'all' }, passed: false, why };
    const ids = list.split(',').map((x) => x.trim()).filter(Boolean);
    const bad = ids.filter((id) => !keys.has(id));
    if (!ids.length || bad.length) return { ok: false, error: `attackers must be ids from the legal choices; ${bad.join(', ') || 'none given'} ${bad.length === 1 ? 'is' : 'are'} not` };
    return { ok: true, verb: 'mtg_choose', args: { attackers: ids.join(',') }, passed: false, why };
  }

  // Environment 97: a complete block in the wrong field is still that block (block-assignment.mjs).
  if (blockerChoices(p).length) {
    const blocks = writtenBlocks(reply, p);
    if (blocks) reply = { ...reply, blockers: blocks };
  }
  if (reply.blockers != null) {
    const pairs = String(reply.blockers).split(',').map((x) => x.trim()).filter(Boolean);
    const error = blockError(p, pairs);
    if (error) return { ok: false, error };
    return { ok: true, verb: 'mtg_choose', args: { blockers: pairs.join(',') }, passed: false, why };
  }
  if (blockerChoices(p).length && !PASS_WORDS.has(lower)) {
    return { ok: false, error: 'Declare blocks together with "blockers" using blocker:attacker pairs, or choose "no".' };
  }

  if (p.response_type === 'multi_amount') {
    const items = p.items || [];
    const list = Array.isArray(reply.amounts) ? reply.amounts : null;
    if (!list || list.length !== items.length || !list.every(Number.isInteger)) {
      return { ok: false, error: `this needs "amounts": a list of ${items.length} whole numbers, one per item` };
    }
    const bad = list.findIndex((n, i) => n < (items[i].min ?? 0) || (items[i].max != null && n > items[i].max));
    if (bad >= 0) return { ok: false, error: `amount ${list[bad]} for item ${bad + 1} is outside ${items[bad].min ?? 0}..${items[bad].max ?? '?'}` };
    const sum = list.reduce((a, b) => a + b, 0);
    if ((p.total_min != null && sum < p.total_min) || (p.total_max != null && sum > p.total_max)) {
      return { ok: false, error: `the amounts add up to ${sum}, but the total must be ${p.total_min ?? '?'}..${p.total_max ?? '?'}` };
    }
    return { ok: true, verb: 'mtg_choose', args: { amounts: list.join(',') }, passed: false, why };
  }

  if (isSingleAmount(p)) {
    let n = reply.amount;
    let normalized = null;
    if (n == null && reply.choice != null) {
      if (typeof reply.choice === 'number' && Number.isSafeInteger(reply.choice)) {
        n = reply.choice;
        normalized = 'choice read as amount';
      } else if (typeof reply.choice === 'string' && /^\d+$/.test(reply.choice.trim())) {
        n = Number(reply.choice.trim());
        normalized = 'choice read as amount';
      }
    }
    if (!Number.isSafeInteger(n) || n < 0 || n > 2 ** 31 - 1) return { ok: false, error: 'this needs "amount" as a nonnegative whole number' };
    if ((p.min != null && n < p.min) || (p.max != null && n > p.max)) return { ok: false, error: `amount ${n} is outside ${p.min ?? '?'}..${p.max ?? '?'}` };
    const error = livePaymentError({ amount: n }, p);
    if (error) return { ok: false, error };
    return normalized
      ? { ok: true, verb: 'mtg_choose', args: { amount: n }, passed: false, why, normalized }
      : { ok: true, verb: 'mtg_choose', args: { amount: n }, passed: false, why };
  }

  if (reply.amount != null || reply.amounts != null) return { ok: false, error: 'This decision does not take a numeric amount.' };
  if (choice == null || choice === '') return { ok: false, error: 'the reply has no "choice"' };

  if (PASS_WORDS.has(lower)) {
    if (!passIsLegal(p)) return { ok: false, error: 'passing is not allowed at this decision; pick one of the legal choices' };
    const empty = pickRefusal(p, 'no');
    if (empty) return { ok: false, error: empty, obligation: true };
    return { ok: true, verb: 'mtg_pass', args: {}, passed: true, why };
  }

  // Environment 129: mana made by hand, before the spell it is for.
  const tap = isPriority(p) && !keys.has(choice) ? TAP.exec(choice)?.[1] : null;
  if (tap) {
    if ((p.choices ?? []).some(c => ['attacker', 'blocker'].includes(c.choice_type))) return { ok: false, error: 'You can make mana by hand only when you could play something.' };
    const { error } = tapSource(p.board, tap);
    return error ? { ok: false, error } : { ok: true, verb: 'mtg_choose', args: { choice }, passed: false, why };
  }

  if (!keys.has(choice)) {
    // A whole copied line ("p13: land Mountain") is still a miss, but say exactly why.
    const lead = /^[A-Za-z0-9_-]+/.exec(choice)?.[0];
    if (lead && keys.has(lead)) {
      return { ok: false, error: `"${choice}" is a whole line; the choice must be only the id, like "${lead}"` };
    }
    // Environment 82 (harness report): say what the miss was. Game 2026-12-23_22-39-11 answered with plan task ids
    // ("task9", "task_9_or_10_logic_selection_p23") and with Boseiju's card id while XMage offered nothing for it
    // (Blood Moon left no green); the bare list didn't tell him which mistake he'd made, and #220 ended in a fallback.
    const legal = preferredKeys(p).join(', ') || 'only passing';
    const planId = /^(?:task|plan|objective|policy|strategy)[\w-]*$/iu.test(choice);
    const ids = [...new Set(String(choice).match(/(?<![a-z0-9])p\d+(?!\d)/giu) ?? [])];
    const legalInside = ids.filter(id => keys.has(id));
    const card = (p.board ?? []).flatMap(pl => (pl.is_you ? ['hand', 'battlefield', 'graveyard', 'exile', 'command_zone'] : ['battlefield'])
      .flatMap(zone => (Array.isArray(pl[zone]) ? pl[zone] : []).map(c => ({ ...c, zone, mine: pl.is_you }))))
      .find(c => c?.id != null && String(c.id) === String(choice));
    const why = legalInside.length === 1 ? ` It contains "${legalInside[0]}", which is legal: answer with that id alone.`
      : planId ? ' That is an entry in your plan, not a choice: answer with the id of the choice that carries it out.'
        : card ? ` ${card.id} ${card.name ?? ''} is ${card.mine ? `in your ${card.zone.replace('_', ' ')}` : "on an opponent's battlefield"}, ${(p.choices ?? []).some(c => c.target_type)
          ? `but it is not a target here: the game asks "${p.message}".` : "but nothing is offered for it right now: it can't be played or paid at this point."}`
          : '';
    return { ok: false, error: `"${choice}" is not one of the legal choices (${legal}).${why}` };
  }
  // Environment 98: a lap that only drains him, or a sacrifice that ends a win he has, is asked about first (loops.mjs).
  const lap = loopRefusal(p, { ...reply, choice });
  if (lap?.error) return { ok: false, error: lap.error, loop: lap.loop };
  const piece = pieceWarning(p, { ...reply, choice });
  if (piece) return { ok: false, ...piece };
  const owes = obligationRefusal(p, choice) ?? pickRefusal(p, choice);
  if (owes) return { ok: false, error: owes, obligation: true };
  const dead = deadActivation(p, (p.choices ?? []).find(c => String(c.id ?? c.index) === choice));
  if (dead) return { ok: false, error: `${choice} does nothing now: ${dead}.${passIsLegal(p) ? ' Pick another choice, or answer "no" to pass.' : ''}` };
  const idle = uselessUntap(p, choice);
  if (idle) return { ok: false, error: idle };
  const error = livePaymentError({ choice }, p);
  if (error) return { ok: false, error };
  const search = searchFit(p);
  if (search && !search.fits.some(c => String(c.id ?? c.index) === choice)) {
    const picked = (p.choices ?? []).find(c => String(c.id ?? c.index) === choice);
    const pass = passIsLegal(p) ? 'answer "no" to choose nothing' : null;
    return { ok: false, error: `${choice} ${picked?.name ?? ''} is not a ${search.filter} card; ${search.fits.length
      ? `pick one of ${search.fits.map(c => c.id ?? c.index).join(', ')}${pass ? `, or ${pass}` : ''}`
      : `none of the cards offered is one${pass ? `, so ${pass}` : ''}`}.` };
  }
  return { ok: true, verb: 'mtg_choose', args: { choice }, passed: false, why };
}

/**
 * What the runtime does after Steve fails twice. A pass where passing is legal
 * (label invalid_fallback); otherwise the first legal option (runtime_forced).
 */
export function fallbackMove(p) {
  if (p.response_type === 'boolean' && !isPriority(p)) {
    // A fatal bill he could still pay: "no" would be the runtime losing his game for him (environment 96).
    if (defaultRefusal(p)) return { verb: 'mtg_choose', args: { choice: 'yes' }, label: 'runtime_forced' };
    // "no" keeps a hand / declines an optional effect, the least committal answer.
    return { verb: 'mtg_choose', args: { choice: 'no' }, label: passIsLegal(p) ? 'invalid_fallback' : 'runtime_forced' };
  }
  if (isNumericDecision(p)) {
    const storage = storagePayment(p, p.casting);
    const minimum = storage && Number.isSafeInteger(p.min) && Number.isSafeInteger(p.max)
      ? smallestStoragePayment(storage, p.min, p.max) : p.min;
    const reply = isSingleAmount(p)
      ? (Number.isSafeInteger(minimum) && Number.isSafeInteger(p.max) ? { amount: minimum } : null)
      : (p.items?.length ? { amounts: defaultSplit(p) } : null);
    const move = reply && validateReply(reply, p);
    return move?.ok ? { verb: move.verb, args: move.args, label: 'runtime_forced' } : null;
  }
  const choiceForPayment = requiredManaPickerChoice(p);
  if (choiceForPayment != null) return { verb: 'mtg_choose', args: { choice: choiceForPayment }, label: 'runtime_forced' };
  const pending = pendingMana(p);
  // Two bad answers at a search that decides whether he can pay a fatal debt: take a card that can (environment 99).
  if (pickRefusal(p, 'no')) {
    const saves = (p.choices ?? []).map(c => String(c.id ?? c.index)).find(id => !pickRefusal(p, id));
    if (saves) return { verb: 'mtg_choose', args: { choice: saves }, label: 'runtime_forced' };
  }
  if (passIsLegal(p)) return { verb: 'mtg_pass', args: {}, label: 'invalid_fallback' };
  if (pending) {
    const choice = preferredKeys(p).find(key => !livePaymentError({ choice: key }, p));
    return choice != null ? { verb: 'mtg_choose', args: { choice }, label: 'runtime_forced' } : null;
  }
  const first = (p.choices || [])[0];
  const choice = first ? String(first.id ?? first.index) : '0';
  return { verb: 'mtg_choose', args: { choice }, label: 'runtime_forced' };
}

function smallestStoragePayment(storage, min, max) {
  let low = Math.max(0, min);
  let high = Math.min(max, storage.ability.storage);
  if (low > high || storage.verdict(high) === 'short') return null;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (storage.verdict(mid) === 'short') low = mid + 1;
    else high = mid;
  }
  return low;
}

/** A legal split for the runtime: XMage's defaults when they fit, else each item's minimum
 * topped up in order until the total reaches its minimum. */
export function defaultSplit(p) {
  const items = p.items || [];
  const fits = (list) => {
    const sum = list.reduce((a, b) => a + b, 0);
    return list.every((n, i) => n >= (items[i].min ?? 0) && (items[i].max == null || n <= items[i].max))
      && (p.total_min == null || sum >= p.total_min) && (p.total_max == null || sum <= p.total_max);
  };
  const defaults = items.map((it) => Number(it.default ?? it.min ?? 0));
  if (fits(defaults)) return defaults;
  const split = items.map((it) => Number(it.min ?? 0));
  let need = (p.total_min ?? 0) - split.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length && need > 0; i++) {
    const room = (items[i].max ?? need) - split[i];
    const add = Math.min(room, need);
    split[i] += add;
    need -= add;
  }
  return split;
}

/** True when the only thing Steve could do is pass, so nobody needs to ask him. */
export function onlyPass(p) {
  return isPriority(p) && passIsLegal(p) && (p.choices || []).every(c => deadActivation(p, c));
}
