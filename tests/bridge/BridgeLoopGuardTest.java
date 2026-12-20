import mage.client.bridge.processor.BridgeLoopFingerprint;
import mage.client.bridge.processor.BridgeLoopGuard;
import mage.client.bridge.processor.BridgeLoopGuard.Kind;
import mage.client.bridge.processor.BridgeLoopGuard.Observation;
import mage.client.bridge.processor.BridgeLoopGuard.Verdict;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Regression tests for Magic Steve's bridge loop guard (2026-12-19), run by tests/bridge-loop-guard.test.mjs.
 * Plain Java with no test framework, so it needs only a JDK. Prints "PASS name" per test and exits 1 on a failure.
 * Argument: the Eldrazi busy-turn trace as tab-separated lines (written from tests/fixtures/eldrazi-busy-turns.json).
 */
public class BridgeLoopGuardTest {

    private static int seq = 0;
    private static int failures = 0;

    public static void main(String[] args) throws Exception {
        run("150 legitimate interactions in one turn never intervene", BridgeLoopGuardTest::volumeIsDiagnosticOnly);
        run("an alternating two-prompt loop is caught", BridgeLoopGuardTest::alternatingLoop);
        run("repeated prompts with real mana pool progress are not a loop", BridgeLoopGuardTest::manaProgress);
        run("identical-looking prompts with different targets differ", BridgeLoopGuardTest::targetIdentities);
        run("an intervention followed by normal combat", BridgeLoopGuardTest::interventionThenCombat);
        run("a default answer that doesn't end the loop runs out of recovery and stalls", BridgeLoopGuardTest::recoveryBudget);
        run("several interventions between results are all delivered", BridgeLoopGuardTest::multipleBetweenDrains);
        run("the game ending right after an intervention closes its outcome", BridgeLoopGuardTest::gameOverAfterIntervention);
        run("a record is delivered once, and again only when its outcome changes", BridgeLoopGuardTest::noDuplicates);
        run("the same prompt seen by the pass loop and then choose_action counts once", BridgeLoopGuardTest::sameSeqOnce);
        run("a plain repeat is caught at the repeat limit", BridgeLoopGuardTest::plainRepeat);
        run("a new step resets the loop evidence", BridgeLoopGuardTest::stepResets);
        if (args.length > 0) {
            run("the Eldrazi busy turns (game 2026-12-19_23-42-03) pass without intervention", () -> eldraziTrace(Path.of(args[0])));
        }
        if (failures > 0) {
            System.out.println("FAILED " + failures);
            System.exit(1);
        }
        System.out.println("ALL PASS");
    }

    interface Body { void run() throws Exception; }

    private static void run(String name, Body body) {
        try {
            body.run();
            System.out.println("PASS " + name);
        } catch (Throwable t) {
            failures++;
            System.out.println("FAIL " + name + ": " + t);
        }
    }

    private static void check(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    private static Observation obs(int turn, String step, String fingerprint) {
        return new Observation(++seq, turn, step, "GAME_SELECT", "Play spells and abilities", fingerprint, fingerprint);
    }

    private static Verdict see(BridgeLoopGuard g, int turn, String step, String fingerprint) {
        return g.observe(obs(turn, step, fingerprint));
    }

    /** What the bridge does on INTERVENE: record it (the adapter then sends the default answer). */
    private static Verdict seeAndAct(BridgeLoopGuard g, int turn, String step, String fingerprint) {
        Observation o = obs(turn, step, fingerprint);
        Verdict v = g.observe(o);
        if (v.kind == Kind.INTERVENE) {
            g.recordIntervention(o, v.reason, "passed priority", v.evidence);
        } else if (v.kind == Kind.STALLED) {
            g.recordStall(o, v.evidence);
        }
        return v;
    }

    static void volumeIsDiagnosticOnly() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        for (int i = 0; i < 150; i++) {
            check(see(g, 11, "PRECOMBAT_MAIN", "state-" + i).kind == Kind.NONE, "intervened at interaction " + i);
        }
        check(g.drainInterventions() == null, "volume produced an intervention");
        List<Map<String, Object>> diagnostics = g.drainDiagnostics();
        check(diagnostics != null && diagnostics.size() == 3, "expected 3 volume diagnostics, got " + diagnostics);
        check("interaction_volume".equals(diagnostics.get(0).get("kind")), "diagnostic kind");
    }

    static void alternatingLoop() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        Verdict hit = null;
        int at = 0;
        for (int i = 0; i < 40 && hit == null; i++) {
            Verdict v = see(g, 11, "PRECOMBAT_MAIN", i % 2 == 0 ? "A" : "B");
            if (v.kind != Kind.NONE) {
                hit = v;
                at = i + 1;
            }
        }
        check(hit != null && hit.kind == Kind.INTERVENE, "A/B loop never caught");
        check(at <= 16, "caught too late: " + at);
        check("loop_cycle".equals(hit.reason), "reason " + hit.reason);
        check(Integer.valueOf(2).equals(hit.evidence.get("cycle_length")), "cycle length " + hit.evidence);
    }

    private static String manaPrompt(int red, String choices) {
        return new BridgeLoopFingerprint()
            .prompt("GAME_PLAY_MANA", "Pay {4}{R}")
            .where(11, "PRECOMBAT_MAIN", "Steve", "Steve")
            .choices(Arrays.asList(choices.split(",")))
            .player("Steve", 20, "0,0,0," + red + ",0,0", 5, 40, 3, 0, "")
            .hash();
    }

    static void manaProgress() {
        Set<String> seen = new HashSet<>();
        BridgeLoopGuard g = new BridgeLoopGuard();
        for (int red = 0; red < 20; red++) {
            String fp = manaPrompt(red, "p1,p2,p3");
            seen.add(fp);
            check(see(g, 11, "PRECOMBAT_MAIN", fp).kind == Kind.NONE, "mana progress read as a loop at " + red);
        }
        check(seen.size() == 20, "pool changes didn't change the fingerprint");
        check(manaPrompt(3, "p1,p2,p3").equals(manaPrompt(3, "p3,p2,p1")), "choice order changed the fingerprint");
    }

    static void targetIdentities() {
        BridgeLoopFingerprint a = new BridgeLoopFingerprint().prompt("GAME_TARGET", "Select target creature").choices(List.of("p10", "p11"));
        BridgeLoopFingerprint b = new BridgeLoopFingerprint().prompt("GAME_TARGET", "Select target creature").choices(List.of("p10", "p12"));
        check(!a.hash().equals(b.hash()), "different targets, same fingerprint");
        BridgeLoopFingerprint c = new BridgeLoopFingerprint().prompt("GAME_TARGET", "<font>Select  target creature</font>").choices(List.of("p11", "p10"));
        check(a.hash().equals(c.hash()), "markup or order made the same prompt look different");
        BridgeLoopFingerprint tapped = new BridgeLoopFingerprint().prompt("GAME_SELECT", "x").permanent("p5", true, 0, List.of(), List.of(), null);
        BridgeLoopFingerprint untapped = new BridgeLoopFingerprint().prompt("GAME_SELECT", "x").permanent("p5", false, 0, List.of(), List.of(), null);
        BridgeLoopFingerprint countered = new BridgeLoopFingerprint().prompt("GAME_SELECT", "x").permanent("p5", true, 0, List.of("+1/+1:1"), List.of(), null);
        BridgeLoopFingerprint attached = new BridgeLoopFingerprint().prompt("GAME_SELECT", "x").permanent("p5", true, 0, List.of(), List.of("p9"), null);
        Set<String> all = new HashSet<>(List.of(tapped.hash(), untapped.hash(), countered.hash(), attached.hash()));
        check(all.size() == 4, "tapped, counters or attachments didn't change the fingerprint");
        BridgeLoopFingerprint stack1 = new BridgeLoopFingerprint().prompt("GAME_SELECT", "x").stack(List.of("s1"));
        BridgeLoopFingerprint stack2 = new BridgeLoopFingerprint().prompt("GAME_SELECT", "x").stack(List.of("s2"));
        check(!stack1.hash().equals(stack2.hash()), "stack identity ignored");
    }

    static void interventionThenCombat() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        Verdict v = null;
        for (int i = 0; i < 8; i++) {
            v = seeAndAct(g, 11, "PRECOMBAT_MAIN", "stuck");
        }
        check(v.kind == Kind.INTERVENE, "no intervention after 8 repeats");
        Verdict combat = g.observe(new Observation(++seq, 11, "DECLARE_ATTACKERS", "GAME_SELECT", "Select attackers", "attack-prompt", "attack"));
        check(combat.kind == Kind.NONE, "combat after the intervention was interfered with");
        List<Map<String, Object>> records = g.drainInterventions();
        check(records.size() == 1, "records " + records);
        check("advanced".equals(records.get(0).get("outcome")), "outcome " + records.get(0).get("outcome"));
        check("bridge".equals(records.get(0).get("actor")), "actor must be the bridge");
        for (int i = 0; i < 30; i++) {
            check(see(g, 11, "DECLARE_ATTACKERS", "attack-" + i).kind == Kind.NONE, "normal play after recovery intervened");
        }
    }

    static void recoveryBudget() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        List<Kind> kinds = new ArrayList<>();
        for (int i = 0; i < 12; i++) {
            Verdict v = seeAndAct(g, 11, "PRECOMBAT_MAIN", "stuck");
            if (v.kind != Kind.NONE) {
                kinds.add(v.kind);
            }
            if (v.kind == Kind.STALLED) {
                break;
            }
        }
        check(kinds.equals(List.of(Kind.INTERVENE, Kind.INTERVENE, Kind.INTERVENE, Kind.STALLED)), "kinds " + kinds);
        check(g.stalled(), "not stalled");
        check(see(g, 12, "UPKEEP", "anything").kind == Kind.STALLED, "kept answering after stalling");
        List<Map<String, Object>> records = g.drainInterventions();
        check(records.size() == 4, "records " + records.size());
        check("no_progress".equals(records.get(0).get("outcome")), "first outcome " + records.get(0).get("outcome"));
        check("stalled".equals(records.get(3).get("outcome")) && "loop_unresolved".equals(records.get(3).get("reason_code")), "stall record " + records.get(3));
    }

    static void multipleBetweenDrains() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        for (int i = 0; i < 8; i++) {
            seeAndAct(g, 11, "PRECOMBAT_MAIN", "first");
        }
        for (int i = 0; i < 8; i++) {
            seeAndAct(g, 11, "POSTCOMBAT_MAIN", "second");
        }
        g.recordIntervention(obs(11, "POSTCOMBAT_MAIN", "mana"), "mana_no_source", "cancelled the spell", Map.of());
        List<Map<String, Object>> records = g.drainInterventions();
        check(records.size() == 3, "expected 3 records, got " + records.size());
        Set<Object> ids = new HashSet<>();
        for (Map<String, Object> r : records) {
            ids.add(r.get("id"));
        }
        check(ids.size() == 3, "ids not unique");
    }

    static void gameOverAfterIntervention() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        List<Map<String, Object>> logged = new ArrayList<>();
        g.setListener(logged::add);
        for (int i = 0; i < 8; i++) {
            seeAndAct(g, 11, "PRECOMBAT_MAIN", "stuck");
        }
        g.gameOver();
        List<Map<String, Object>> records = g.drainInterventions();
        check(records.size() == 1 && "game_over".equals(records.get(0).get("outcome")), "records " + records);
        check(!logged.isEmpty() && "game_over".equals(logged.get(logged.size() - 1).get("outcome")), "the log listener missed the final outcome");
    }

    static void noDuplicates() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        for (int i = 0; i < 8; i++) {
            seeAndAct(g, 11, "PRECOMBAT_MAIN", "stuck");
        }
        List<Map<String, Object>> first = g.drainInterventions();
        check(first.size() == 1 && "pending".equals(first.get(0).get("outcome")), "first " + first);
        check(g.drainInterventions() == null, "redelivered without a change");
        see(g, 11, "DECLARE_ATTACKERS", "fresh");
        List<Map<String, Object>> update = g.drainInterventions();
        check(update.size() == 1 && update.get(0).get("id").equals(first.get(0).get("id")), "update " + update);
        check("advanced".equals(update.get(0).get("outcome")), "update outcome");
        check(g.drainInterventions() == null, "redelivered after the update");
    }

    static void sameSeqOnce() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        Observation o = obs(11, "PRECOMBAT_MAIN", "x");
        g.observe(o);
        g.observe(o);
        check(g.interactionsThisTurn() == 1, "counted twice: " + g.interactionsThisTurn());
    }

    static void plainRepeat() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        for (int i = 1; i <= 7; i++) {
            check(see(g, 11, "PRECOMBAT_MAIN", "same").kind == Kind.NONE, "caught early at " + i);
        }
        Verdict v = see(g, 11, "PRECOMBAT_MAIN", "same");
        check(v.kind == Kind.INTERVENE && "loop_repeat".equals(v.reason), "8th repeat: " + v.kind + " " + v.reason);
    }

    static void stepResets() {
        BridgeLoopGuard g = new BridgeLoopGuard();
        for (int round = 0; round < 6; round++) {
            for (String step : List.of("UPKEEP", "DRAW", "PRECOMBAT_MAIN", "BEGIN_COMBAT", "END_TURN")) {
                for (int i = 0; i < 5; i++) {
                    check(see(g, round, step, "pass").kind == Kind.NONE, "repeats across steps read as a loop");
                }
            }
        }
    }

    /** The busy turns, fingerprinted from what Steve's record kept of each prompt. */
    static void eldraziTrace(Path tsv) throws Exception {
        BridgeLoopGuard g = new BridgeLoopGuard();
        Map<Integer, Integer> perTurn = new HashMap<>();
        int prompts = 0;
        for (String line : Files.readAllLines(tsv, StandardCharsets.UTF_8)) {
            if (line.isBlank()) {
                continue;
            }
            String[] f = line.split("\t", -1);
            int n = Integer.parseInt(f[0]);
            int turn = Integer.parseInt(f[1]);
            String step = f[2] + "|" + f[3];
            BridgeLoopFingerprint fp = new BridgeLoopFingerprint()
                .prompt(f[4], f[5])
                .where(turn, f[2], f[3], "")
                .choices(f[6].isEmpty() ? List.of() : Arrays.asList(f[6].split(",")))
                .stack(f[7].isEmpty() ? List.of() : Arrays.asList(f[7].split("\u0001")));
            for (String player : f[8].isEmpty() ? new String[0] : f[8].split("\u0001")) {
                String[] p = player.split("\u0002", -1);
                fp.player(p[0], Integer.parseInt(p[1]), p[2], Integer.parseInt(p[3]), Integer.parseInt(p[4]), Integer.parseInt(p[5]), 0, "");
            }
            for (String permanent : f[9].isEmpty() ? new String[0] : f[9].split("\u0001")) {
                String[] p = permanent.split("\u0002", -1);
                fp.permanent(p[0], "1".equals(p[1]), 0, p[2].isEmpty() ? List.of() : Arrays.asList(p[2].split(",")), List.of(), null);
            }
            Verdict v = g.observe(new Observation(n, turn, step, f[4], f[5], fp.hash(), fp.summary()));
            check(v.kind == Kind.NONE, "intervened at decision " + n + " (" + f[5] + "): " + v.reason + " " + v.evidence);
            perTurn.merge(turn, 1, Integer::sum);
            prompts++;
        }
        check(prompts > 100, "trace too short: " + prompts);
        int busiest = perTurn.values().stream().max(Integer::compare).orElse(0);
        check(busiest > 25, "no turn had more than 25 interactions, so this trace wouldn't have tripped the old cap: " + perTurn);
    }
}
