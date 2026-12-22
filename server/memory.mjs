import { normalizeApplicability } from './memory-applicability.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { migrateActivitySchema, sourceLineage, withLineage } from './provenance.mjs';
// Circular with affect.mjs, which is safe: these are only read inside functions, never at load time.
import { AFFECT_BASELINE, MIND_KEYS } from './affect.mjs';
import { commitDeckMemoryRevision } from './deck-memory.mjs';
import { currentReactionId } from './feelings.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.STEVE_REPLAY_STATE_DIR?.trim() || path.join(ROOT_DIR, 'data');
export const DREAMS_DIR = path.join(DATA_DIR, 'dreams');
// STEVE_DB_FILE points a tool at a copy (tools/replay-decisions.mjs), so it never opens Steve's real database.
const DB_PATH = process.env.STEVE_DB_FILE?.trim() || path.join(DATA_DIR, 'steve.db');
const ANCHORS_PATH = path.join(DATA_DIR, 'identity_anchors.json');
const IDENTITY_CONTEXT_PATH = path.join(DATA_DIR, 'identity_context_v2.md');
const LLM_CONFIG_PATH = path.join(DATA_DIR, 'llm_config.json');
const RECEIPTS_PATH = path.join(DATA_DIR, 'receipts.jsonl');

const DEFAULT_ANCHORS = {
  name: 'Steve',
  version: 7,
  immutable_charter: [],
};

const DEFAULT_IDENTITY_CONTEXT = `# Notes

- No sleep-cycle notes yet.
`;

const DEFAULT_LLM_CONFIG = {
  baseUrl: 'http://127.0.0.1:8888/v1',
  apiKey: process.env.UNSLOTH_API_KEY || '',
  model: '',
  thinkingEnabled: false,
  thinkingEffort: 'none',
  temperature: 0.7,
  maxTokens: 1536,
  sleepThresholdTokens: 10_000,
  autoSleep: false,
  // The chat's brain (2026-12-20): 'table' follows the Table's Local/OpenAI button; 'local' or 'openai' stays put
  // whatever the Table plays on. Brew chat in the Workshop follows it too.
  chatBrain: 'table',
};
export const CHAT_BRAINS = Object.freeze(['table', 'local', 'openai']);
export const THINKING_EFFORTS = Object.freeze(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
export const DEFAULT_MAGIC_RECALL_CONFIG = Object.freeze({
  algorithm: 'situated',
  promptMode: 'modular',
  retrievalMode: 'hybrid',
  policyMode: 'filtered',   // always filtered since 2026-12-20; the setting is gone from the cockpit
  knowledgeRouting: 'both',
  weights: {
    semantic: 1.0,
    card: 1.0,
    decision: 1.0,
    objective: 1.0,
    confidence: 1.0,
    provenance: 1.0,
    trackRecord: 1.0,
  },
  // Situated knowledge recall's factors (M-17, 2026-12-15): the same 0–5 range as memory's.
  knowledgeWeights: {
    semantic: 1.0,
    decision: 1.0,
    objective: 1.0,
    conditions: 1.0,
    archetype: 1.0,
    standing: 1.0,
    evidence: 1.0,
  },
  // How much context each prompt gets (2026-12-15). The old numbers kept Gemma E4B's prompts small (1 memory per
  // decision and 2 per plan in knowledge mode, 4 principles, 700 and 1,500 characters of recent turns); GPT can use more.
  context: {
    decisionMemories: 20,
    planningMemories: 20,
    knowledgeNodes: 20,
    decisionRecentChars: 2500,
    planningRecentChars: 4000,
  },
});

/** Each context cap's allowed range. */
export const MAGIC_CONTEXT_LIMITS = Object.freeze({
  decisionMemories: [0, 20], planningMemories: [0, 20], knowledgeNodes: [0, 20],
  decisionRecentChars: [0, 12000], planningRecentChars: [0, 12000],
});

function contextCaps(raw = {}, fallback = DEFAULT_MAGIC_RECALL_CONFIG.context, strict = false) {
  const out = {};
  for (const [key, [lo, hi]] of Object.entries(MAGIC_CONTEXT_LIMITS)) {
    if (raw?.[key] === undefined) { out[key] = fallback[key]; continue; }
    const val = Number(raw[key]);
    if (!Number.isInteger(val) || val < lo || val > hi) {
      if (strict) throw new Error(`Invalid ${key} (${lo}–${hi}).`);
      out[key] = fallback[key];
    } else out[key] = val;
  }
  return out;
}

export function defaultEvidenceStatus(provenance = 'user_stated') {
  const p = String(provenance || '').toLowerCase();
  if (p === 'authoritative') return 'verified';
  if (p === 'operator' || p === 'user_stated') return 'untested_instruction';
  if (p === 'experience') return 'supported';
  return 'untested_hypothesis';
}

let db = null;
let vectorSearchAvailable = false;
export const hasVectorSearch = () => vectorSearchAvailable;

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

export function initMemoryStore() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(DREAMS_DIR, { recursive: true });

  if (!fs.existsSync(ANCHORS_PATH)) {
    fs.writeFileSync(ANCHORS_PATH, JSON.stringify(DEFAULT_ANCHORS, null, 2), 'utf8');
  }
  if (!fs.existsSync(IDENTITY_CONTEXT_PATH)) {
    fs.writeFileSync(IDENTITY_CONTEXT_PATH, DEFAULT_IDENTITY_CONTEXT, 'utf8');
  }
  if (!fs.existsSync(LLM_CONFIG_PATH)) {
    fs.writeFileSync(LLM_CONFIG_PATH, JSON.stringify(DEFAULT_LLM_CONFIG, null, 2), 'utf8');
  }

  db = new DatabaseSync(DB_PATH, { allowExtension: true });
  try {
    createRequire(import.meta.url)('sqlite-vec').load(db);
    vectorSearchAvailable = true;
  } catch {
    // The same library still supports keyword recall if the extension is unavailable.
  } finally {
    db.enableLoadExtension(false);
  }
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS premise_deck_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL,
      cards_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS starter_deck_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL,
      cards_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS training_exchanges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      source_turn_ids TEXT NOT NULL,
      activity_refs_json TEXT NOT NULL,
      turns_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stm_turns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      pose TEXT DEFAULT 'neutral',
      mode TEXT NOT NULL DEFAULT 'stream',
      raw_output TEXT DEFAULT '',
      token_est INTEGER NOT NULL DEFAULT 1,
      consolidated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memory_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      proposed_key TEXT NOT NULL,
      fact TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      provenance TEXT NOT NULL DEFAULT 'inferred',
      confidence REAL NOT NULL DEFAULT 0.7,
      rationale TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      source_turn_ids TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ltm_facts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL,
      fact TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      provenance TEXT NOT NULL DEFAULT 'user_stated',
      confidence REAL NOT NULL DEFAULT 0.85,
      status TEXT NOT NULL DEFAULT 'active',
      superseded_by INTEGER,
      proposal_id INTEGER,
      source_turn_ids TEXT DEFAULT '[]',
      digest TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_extractions (
      exchange_id INTEGER PRIMARY KEY REFERENCES training_exchanges(id),
      run_token TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at TEXT,
      model TEXT,
      diagnostics_json TEXT
    );
    CREATE TABLE IF NOT EXISTS memory_evidence (
      proposal_id INTEGER NOT NULL REFERENCES memory_proposals(id),
      memory_id INTEGER REFERENCES ltm_facts(id),
      turn_id INTEGER NOT NULL REFERENCES stm_turns(id),
      quote TEXT NOT NULL,
      quote_start INTEGER NOT NULL,
      turn_at TEXT NOT NULL,
      activity_id TEXT NOT NULL,
      activity_run_id TEXT,
      activity_context_id TEXT,
      PRIMARY KEY (proposal_id, turn_id, quote_start, quote)
    );
    CREATE INDEX IF NOT EXISTS memory_evidence_memory ON memory_evidence(memory_id);

    CREATE TABLE IF NOT EXISTS affect_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      cause TEXT NOT NULL,
      delta_json TEXT NOT NULL,
      resulting_state_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dreams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      summary TEXT NOT NULL,
      motifs_json TEXT NOT NULL DEFAULT '[]',
      tags_json TEXT NOT NULL DEFAULT '[]',
      dream_file TEXT NOT NULL,
      turn_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS behavior_turns (
      number INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      session_id TEXT NOT NULL,
      activity_id TEXT NOT NULL,
      activity_run_id TEXT NOT NULL,
      activity_context_id TEXT NOT NULL,
      activity_label TEXT NOT NULL,
      trigger TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt_id TEXT NOT NULL,
      stimulus_id INTEGER,
      reply_id INTEGER,
      started_at TEXT NOT NULL,
      summary_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE UNIQUE INDEX IF NOT EXISTS behavior_reply ON behavior_turns(reply_id);
    CREATE INDEX IF NOT EXISTS behavior_stimulus ON behavior_turns(stimulus_id);
    CREATE TABLE IF NOT EXISTS behavior_events (
      id INTEGER PRIMARY KEY,
      turn_id TEXT NOT NULL REFERENCES behavior_turns(id),
      attempt_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS behavior_event_turn ON behavior_events(turn_id, kind, id);
    CREATE TABLE IF NOT EXISTS behavior_feedback (
      id INTEGER PRIMARY KEY,
      turn_id TEXT NOT NULL REFERENCES behavior_turns(id),
      source TEXT NOT NULL,
      note TEXT NOT NULL,
      ratings_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS behavior_feedback_turn ON behavior_feedback(turn_id, id);
  `);

  const stmCols = db.prepare(`PRAGMA table_info(stm_turns)`).all();
  if (!stmCols.some((c) => c.name === 'mode')) {
    db.exec(`ALTER TABLE stm_turns ADD COLUMN mode TEXT NOT NULL DEFAULT 'stream'`);
  }
  if (!stmCols.some(c => c.name === 'clear_disposition')) {
    db.exec('ALTER TABLE stm_turns ADD COLUMN clear_disposition TEXT');
  }
  // The name Steve gave the conversation in this reply, when he named or renamed it.
  if (!stmCols.some(c => c.name === 'conversation_title')) {
    db.exec('ALTER TABLE stm_turns ADD COLUMN conversation_title TEXT');
  }

  migrateActivitySchema(db);
  const dreamColumns = db.prepare('PRAGMA table_info(dreams)').all();
  for (const [name, type] of [['title', 'TEXT'], ['source_exchange_id', 'INTEGER'], ['model', 'TEXT'], ['consolidation_run_id', 'INTEGER'],
    // The memories a dream was made from, when it was made from memories alone, so its moon hangs among them.
    ['memory_ids_json', 'TEXT']]) {
    if (!dreamColumns.some(column => column.name === name)) db.exec(`ALTER TABLE dreams ADD COLUMN ${name} ${type}`);
  }
  db.exec(`
    -- A dream performed as a four-scene show. Not a memory: deleting one never touches its dream.
    CREATE TABLE IF NOT EXISTS dream_shows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dream_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      trigger TEXT NOT NULL DEFAULT 'manual',
      script_json TEXT,
      chat_model TEXT,
      image_model TEXT,
      error TEXT,
      created_at TEXT NOT NULL
    );
  `);
  db.exec(`
    -- One consolidation run: links for new memories, a dream, and an identity proposal.
    CREATE TABLE IF NOT EXISTS consolidation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('running', 'complete', 'failed')),
      error TEXT,
      exchange_ids_json TEXT NOT NULL DEFAULT '[]',
      memory_ids_json TEXT NOT NULL DEFAULT '[]',
      steps_json TEXT NOT NULL DEFAULT '{}'
    );
    -- Identity changes only through a reviewed proposal.
    CREATE TABLE IF NOT EXISTS identity_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER REFERENCES consolidation_runs(id),
      content TEXT NOT NULL,
      changes_json TEXT NOT NULL DEFAULT '[]',
      based_on_revision_id INTEGER,
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'replaced')),
      model TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );
    -- Saved conversations already searched for memories about Steve himself.
    CREATE TABLE IF NOT EXISTS self_extractions (
      exchange_id INTEGER PRIMARY KEY REFERENCES training_exchanges(id),
      finished_at TEXT NOT NULL,
      model TEXT,
      proposal_count INTEGER NOT NULL DEFAULT 0
    );
  `);
  // Legacy rows keep their IDs for old receipts and remain outside the new library.
  for (const table of ['ltm_facts', 'memory_proposals', 'identity_revisions']) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'generation')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN generation INTEGER NOT NULL DEFAULT 1`);
    }
  }
  const factColumns = db.prepare('PRAGMA table_info(ltm_facts)').all();
  if (!factColumns.some(column => column.name === 'kind')) {
    db.exec("ALTER TABLE ltm_facts ADD COLUMN kind TEXT NOT NULL DEFAULT 'fact'");
  }
  if (!factColumns.some(column => column.name === 'affect_json')) {
    db.exec('ALTER TABLE ltm_facts ADD COLUMN affect_json TEXT DEFAULT NULL');
  }
  // A merged memory keeps every original mood stamp: affect_json holds the strongest, moods_json the rest.
  if (!factColumns.some(column => column.name === 'moods_json')) {
    db.exec('ALTER TABLE ltm_facts ADD COLUMN moods_json TEXT DEFAULT NULL');
  }
  // Suggested merges of memories that say the same thing. One row per group of memories, whatever
  // its status, so a dismissed group is never suggested again.
  db.exec(`CREATE TABLE IF NOT EXISTS memory_merges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_key TEXT NOT NULL,
      ids_json TEXT NOT NULL,
      fact TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'dismissed')),
      merged_id INTEGER REFERENCES ltm_facts(id),
      model TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS memory_merge_group ON memory_merges(group_key);`);
  // Receipts for what Steve's sleep changed in his memory (memory-sleep.mjs): one row per merge, rewording,
  // retirement, link or unlink a night applied, with the wording before and after, so every change can be traced.
  db.exec(`CREATE TABLE IF NOT EXISTS memory_sleep_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER,
      op TEXT NOT NULL,
      memory_ids_json TEXT NOT NULL,
      result_id INTEGER,
      before_json TEXT NOT NULL DEFAULT '[]',
      after_text TEXT,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS memory_sleep_changes_run ON memory_sleep_changes(run_id);`);
  const proposalColumns = db.prepare('PRAGMA table_info(memory_proposals)').all();
  if (!db.prepare('PRAGMA table_info(memory_extractions)').all().some(column => column.name === 'diagnostics_json')) {
    db.exec('ALTER TABLE memory_extractions ADD COLUMN diagnostics_json TEXT');
  }
  if (!db.prepare('PRAGMA table_info(memory_sleep_changes)').all().some(column => column.name === 'evidence_json')) {
    db.exec('ALTER TABLE memory_sleep_changes ADD COLUMN evidence_json TEXT');
  }
  for (const [name, type] of [
    ['extraction_id', 'INTEGER REFERENCES memory_extractions(exchange_id)'],
    ['memory_action', 'TEXT'], ['target_memory_id', 'INTEGER REFERENCES ltm_facts(id)'],
    // The deck cards a Brew suggestion names (2026-12-14), carried onto the memory when Brad approves it.
    ['card_names_json', "TEXT DEFAULT '[]'"],
  ]) {
    if (!proposalColumns.some(column => column.name === name)) db.exec(`ALTER TABLE memory_proposals ADD COLUMN ${name} ${type}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS proposals_extraction ON memory_proposals(extraction_id, status)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_vectors (
      memory_id INTEGER PRIMARY KEY REFERENCES ltm_facts(id),
      model TEXT NOT NULL,
      embedding BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS memory_library ON ltm_facts(generation, status, kind);
    -- How two memories relate. One row per pair, whatever its direction or status, so a
    -- dismissed suggestion is never suggested again.
    CREATE TABLE IF NOT EXISTS memory_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_id INTEGER NOT NULL REFERENCES ltm_facts(id),
      to_id INTEGER NOT NULL REFERENCES ltm_facts(id),
      relation TEXT NOT NULL CHECK (relation IN ('explains', 'context_for', 'related')),
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'dismissed')),
      source TEXT NOT NULL CHECK (source IN ('suggested', 'operator')),
      model TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT,
      CHECK (from_id <> to_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS memory_link_pair ON memory_links(min(from_id, to_id), max(from_id, to_id));
    -- Memories the link finder has already looked at, so consolidation only catches what was missed.
    CREATE TABLE IF NOT EXISTS memory_link_passes (
      memory_id INTEGER PRIMARY KEY REFERENCES ltm_facts(id),
      source TEXT NOT NULL,
      checked_at TEXT NOT NULL
    );
    -- Domain knowledge (semantic store): registered domains, maintained knowledge nodes,
    -- append-only revision ledger, and revision-specific application tracking.
    CREATE TABLE IF NOT EXISTS knowledge_domains (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      buckets_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS knowledge_nodes (
      id TEXT PRIMARY KEY,
      domain TEXT NOT NULL REFERENCES knowledge_domains(id),
      buckets_json TEXT NOT NULL DEFAULT '[]',
      topic TEXT NOT NULL,
      title TEXT NOT NULL,
      principle TEXT NOT NULL,
      reasoning TEXT NOT NULL DEFAULT '',
      conditions TEXT NOT NULL DEFAULT '',
      exceptions_json TEXT NOT NULL DEFAULT '[]',
      standing TEXT NOT NULL DEFAULT 'hypothesis' CHECK (standing IN ('hypothesis', 'supported', 'contested', 'gap', 'superseded')),
      superseded_by TEXT,
      merged_into TEXT,
      evidence_refs_json TEXT NOT NULL DEFAULT '[]',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS knowledge_nodes_domain_idx ON knowledge_nodes(domain, standing, topic);
    CREATE TABLE IF NOT EXISTS knowledge_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
      revision INTEGER NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('establish', 'reinforce', 'refine', 'add_exception', 'contest', 'merge', 'supersede', 'identify_gap', 'revert', 'attach', 'promote')),
      reason TEXT NOT NULL,
      evidence_refs_json TEXT NOT NULL DEFAULT '[]',
      before_json TEXT,
      after_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS knowledge_revisions_node_idx ON knowledge_revisions(node_id, revision);
    CREATE TABLE IF NOT EXISTS knowledge_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
      revision INTEGER NOT NULL,
      domain TEXT NOT NULL,
      ref_id TEXT NOT NULL DEFAULT '',
      retrieved INTEGER NOT NULL DEFAULT 1,
      applied INTEGER,
      adhered INTEGER,
      outcome TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS knowledge_applications_node_idx ON knowledge_applications(node_id, revision);
    CREATE TABLE IF NOT EXISTS knowledge_processed_evidence (
      domain TEXT NOT NULL,
      ref TEXT NOT NULL,
      run_id INTEGER,
      processed_at TEXT NOT NULL,
      PRIMARY KEY (domain, ref)
    );
    CREATE TABLE IF NOT EXISTS deck_memory_branches (
      deck_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      parent_branch TEXT,
      parent_revision INTEGER,
      current_revision INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (deck_id, branch)
    );
    CREATE TABLE IF NOT EXISTS deck_memory_revisions (
      deck_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      revision INTEGER NOT NULL,
      parent_branch TEXT,
      parent_revision INTEGER,
      reason TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (deck_id, branch, revision)
    );
    CREATE TABLE IF NOT EXISTS deck_memory_revision_items (
      deck_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      revision INTEGER NOT NULL,
      fact_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      fact TEXT NOT NULL,
      category TEXT NOT NULL,
      provenance TEXT NOT NULL,
      confidence REAL NOT NULL,
      source_turn_ids TEXT NOT NULL,
      activity_refs_json TEXT NOT NULL,
      source_scope TEXT NOT NULL,
      kind TEXT NOT NULL,
      affect_json TEXT,
      moods_json TEXT,
      deck_version INTEGER,
      card_names_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      PRIMARY KEY (deck_id, branch, revision, fact_id)
    );
  `);
  const ensureCols = (table, cols) => {
    const existing = db.prepare(`PRAGMA table_info(${table})`).all();
    for (const [name, type] of cols) {
      if (!existing.some(col => col.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  };
  // Where a lesson applies (environment 24, knowledge-scope.mjs): format, own and opponent archetypes and themes, deck,
  // phases, decision types. One JSON column so a new dimension needs no migration; '{}' means unscoped (older lessons).
  ensureCols('knowledge_nodes', [['scope_json', "TEXT NOT NULL DEFAULT '{}'"]]);
  // When a memory may come up (memory-applicability.mjs, 2026-12-22): written at extraction, reviewed, kept on approval.
  ensureCols('memory_proposals', [['applicability_json', 'TEXT']]);
  ensureCols('ltm_facts', [['applicability_json', 'TEXT']]);
  ensureCols('deck_memory_revision_items', [['applicability_json', 'TEXT']]);
  // Evidence attaching and a reviewed promotion are revisions too (2026-12-22): widen an older table's op list, rows kept.
  const revisionsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_revisions'").get()?.sql ?? '';
  if (!revisionsSql.includes("'attach'")) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`ALTER TABLE knowledge_revisions RENAME TO knowledge_revisions_old;
        ${revisionsSql.replace("'identify_gap', 'revert')", "'identify_gap', 'revert', 'attach', 'promote')")};
        INSERT INTO knowledge_revisions SELECT * FROM knowledge_revisions_old;
        DROP TABLE knowledge_revisions_old;
        CREATE INDEX IF NOT EXISTS knowledge_revisions_node_idx ON knowledge_revisions(node_id, revision);`);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  ensureCols('ltm_facts', [
    ['deck_id', 'TEXT'],
    ['memory_branch', 'TEXT'],
    ['deck_version', 'INTEGER'],
    ['card_names_json', "TEXT DEFAULT '[]'"],
    ['evidence_status', "TEXT DEFAULT 'untested_hypothesis'"],
    ['catalog_check_json', 'TEXT DEFAULT NULL'],
  ]);
  ensureCols('memory_proposals', [
    ['deck_id', 'TEXT'],
    ['memory_branch', 'TEXT'],
    ['deck_version', 'INTEGER'],
    ['evidence_status', "TEXT DEFAULT 'untested_hypothesis'"],
    ['catalog_check_json', 'TEXT DEFAULT NULL'],
  ]);
  ensureCols('training_exchanges', [
    ['deck_id', 'TEXT'],
    ['memory_branch', 'TEXT'],
    ['deck_version', 'INTEGER'],
    ['source_key', 'TEXT'],
  ]);
  ensureCols('deck_memory_revision_items', [
    ['evidence_status', "TEXT DEFAULT 'untested_hypothesis'"],
    ['catalog_check_json', 'TEXT DEFAULT NULL'],
  ]);
  db.exec(`
    CREATE INDEX IF NOT EXISTS ltm_facts_deck_branch_idx ON ltm_facts(deck_id, memory_branch, status);
    CREATE UNIQUE INDEX IF NOT EXISTS training_exchanges_source_key ON training_exchanges(source_key) WHERE source_key IS NOT NULL;
  `);
  if (!db.prepare('SELECT id FROM identity_revisions WHERE generation = 2 LIMIT 1').get()) {
    db.prepare('INSERT INTO identity_revisions (content, created_at, generation) VALUES (?, ?, 2)').run(getIdentityContext(), new Date().toISOString());
  }
  return db;
}

/** Closes steve.db so its file can be replaced (a snapshot restore). The next getDb() reopens it. */
export function closeMemoryStore() {
  if (!db) return;
  db.close();
  db = null;
}

export function getDb() {
  if (!db) initMemoryStore();
  return db;
}

export function getIdentityAnchors() {
  try {
    return JSON.parse(fs.readFileSync(ANCHORS_PATH, 'utf8'));
  } catch {
    return DEFAULT_ANCHORS;
  }
}

export function getIdentityContext() {
  try {
    return fs.readFileSync(IDENTITY_CONTEXT_PATH, 'utf8');
  } catch {
    return DEFAULT_IDENTITY_CONTEXT;
  }
}

export function writeIdentityContext(markdownText, sourceTurnIds = []) {
  const previous = getLatestIdentityRevision();
  const lineage = sourceLineage(getDb(), [...JSON.parse(previous?.source_turn_ids || '[]'), ...sourceTurnIds], 'cumulative_consolidation');
  getDb().prepare(`INSERT INTO identity_revisions (content, created_at, source_turn_ids, activity_refs_json, source_scope, generation) VALUES (?, ?, ?, ?, ?, 2)`)
    .run(String(markdownText), new Date().toISOString(), JSON.stringify(lineage.source_turn_ids), JSON.stringify(lineage.activity_refs), lineage.source_scope);
  fs.writeFileSync(IDENTITY_CONTEXT_PATH, String(markdownText || '').trim() + '\n', 'utf8');
}

export function getLatestIdentityRevision() {
  return withLineage(getDb().prepare('SELECT * FROM identity_revisions WHERE generation = 2 ORDER BY id DESC LIMIT 1').get());
}

export function getMagicRecallConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(LLM_CONFIG_PATH, 'utf8'));
    const raw = saved?.magicRecall || {};
    const algorithm = raw.algorithm === 'semantic' ? 'semantic' : 'situated';
    const promptMode = raw.promptMode === 'monolithic' ? 'monolithic' : 'modular';
    const retrievalMode = ['automatic', 'active', 'hybrid'].includes(raw.retrievalMode) ? raw.retrievalMode : 'hybrid';
    const policyMode = 'filtered';
    const knowledgeRouting = ['both', 'planner_only'].includes(raw.knowledgeRouting) ? raw.knowledgeRouting : 'both';
    const weights = {};
    for (const [k, def] of Object.entries(DEFAULT_MAGIC_RECALL_CONFIG.weights)) {
      const val = Number(raw.weights?.[k]);
      weights[k] = Number.isFinite(val) && val >= 0 && val <= 5 ? val : def;
    }
    const knowledgeWeights = {};
    for (const [k, def] of Object.entries(DEFAULT_MAGIC_RECALL_CONFIG.knowledgeWeights)) {
      const val = Number(raw.knowledgeWeights?.[k]);
      knowledgeWeights[k] = Number.isFinite(val) && val >= 0 && val <= 5 ? val : def;
    }
    return { algorithm, promptMode, retrievalMode, policyMode, knowledgeRouting, weights, knowledgeWeights, context: contextCaps(raw.context) };
  } catch {
    return {
      algorithm: DEFAULT_MAGIC_RECALL_CONFIG.algorithm,
      promptMode: DEFAULT_MAGIC_RECALL_CONFIG.promptMode,
      retrievalMode: DEFAULT_MAGIC_RECALL_CONFIG.retrievalMode,
      policyMode: DEFAULT_MAGIC_RECALL_CONFIG.policyMode,
      knowledgeRouting: DEFAULT_MAGIC_RECALL_CONFIG.knowledgeRouting,
      weights: { ...DEFAULT_MAGIC_RECALL_CONFIG.weights },
      knowledgeWeights: { ...DEFAULT_MAGIC_RECALL_CONFIG.knowledgeWeights },
      context: { ...DEFAULT_MAGIC_RECALL_CONFIG.context },
    };
  }
}

export function saveMagicRecallConfig(patch = {}) {
  const current = getMagicRecallConfig();
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(LLM_CONFIG_PATH, 'utf8')); } catch { saved = {}; }
  const algorithm = patch.algorithm === 'semantic' ? 'semantic'
    : patch.algorithm === 'situated' ? 'situated'
      : current.algorithm;
  const promptMode = patch.promptMode === 'monolithic' ? 'monolithic'
    : patch.promptMode === 'modular' ? 'modular'
      : current.promptMode;
  const retrievalMode = ['automatic', 'active', 'hybrid'].includes(patch.retrievalMode)
    ? patch.retrievalMode
    : current.retrievalMode;
  const policyMode = 'filtered';
  const knowledgeRouting = ['both', 'planner_only'].includes(patch.knowledgeRouting)
    ? patch.knowledgeRouting
    : current.knowledgeRouting;
  const weights = { ...current.weights };
  if (patch.weights && typeof patch.weights === 'object') {
    for (const key of Object.keys(DEFAULT_MAGIC_RECALL_CONFIG.weights)) {
      if (patch.weights[key] === undefined) continue;
      const val = Number(patch.weights[key]);
      if (!Number.isFinite(val) || val < 0 || val > 5) throw new Error(`Invalid weight for ${key} (0–5).`);
      weights[key] = Math.round(val * 100) / 100;
    }
  }
  const knowledgeWeights = { ...current.knowledgeWeights };
  if (patch.knowledgeWeights && typeof patch.knowledgeWeights === 'object') {
    for (const key of Object.keys(DEFAULT_MAGIC_RECALL_CONFIG.knowledgeWeights)) {
      if (patch.knowledgeWeights[key] === undefined) continue;
      const val = Number(patch.knowledgeWeights[key]);
      if (!Number.isFinite(val) || val < 0 || val > 5) throw new Error(`Invalid knowledge weight for ${key} (0–5).`);
      knowledgeWeights[key] = Math.round(val * 100) / 100;
    }
  }
  const context = patch.context && typeof patch.context === 'object' ? contextCaps(patch.context, current.context, true) : current.context;
  const magicRecall = { algorithm, promptMode, retrievalMode, policyMode, knowledgeRouting, weights, knowledgeWeights, context };
  fs.mkdirSync(path.dirname(LLM_CONFIG_PATH), { recursive: true });
  fs.writeFileSync(LLM_CONFIG_PATH, JSON.stringify({ ...saved, magicRecall }, null, 2));
  return magicRecall;
}

export function getLlmConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(LLM_CONFIG_PATH, 'utf8'));
    const { chatMode, collabThinking, ...current } = saved;
    const thinkingEffort = THINKING_EFFORTS.includes(current.thinkingEffort)
      ? current.thinkingEffort : current.thinkingEnabled === true ? 'low' : 'none';
    // A key saved empty (the first boot saves one) must not hide UNSLOTH_API_KEY from .env.local.
    return { ...DEFAULT_LLM_CONFIG, ...current, apiKey: current.apiKey || DEFAULT_LLM_CONFIG.apiKey,
      thinkingEffort, thinkingEnabled: thinkingEffort !== 'none' };
  } catch {
    return { ...DEFAULT_LLM_CONFIG };
  }
}

export function saveLlmConfig(patch = {}) {
  const current = getLlmConfig();
  if (patch.thinkingEffort !== undefined && !THINKING_EFFORTS.includes(patch.thinkingEffort)) throw new Error('Choose a valid Thinking level.');
  const thinkingEffort = patch.thinkingEffort
    ?? (typeof patch.thinkingEnabled === 'boolean' ? patch.thinkingEnabled ? 'low' : 'none' : current.thinkingEffort);
  const next = {
    ...current,
    ...(typeof patch.baseUrl === 'string' ? { baseUrl: patch.baseUrl.trim().replace(/\/+$/, '') } : {}),
    ...(typeof patch.apiKey === 'string' ? { apiKey: patch.apiKey.trim() } : {}),
    ...(typeof patch.model === 'string' ? { model: patch.model.trim() } : {}),
    thinkingEffort,
    thinkingEnabled: thinkingEffort !== 'none',
    ...(Number.isFinite(Number(patch.temperature))
      ? { temperature: Math.max(0, Math.min(1.5, Number(patch.temperature))) }
      : {}),
    ...(Number.isFinite(Number(patch.maxTokens))
      ? { maxTokens: Math.max(64, Math.min(4096, Math.round(Number(patch.maxTokens)))) }
      : {}),
    ...(Number.isFinite(Number(patch.sleepThresholdTokens))
      ? { sleepThresholdTokens: Math.max(400, Math.min(32000, Math.round(Number(patch.sleepThresholdTokens)))) }
      : {}),
    ...(typeof patch.autoSleep === 'boolean' ? { autoSleep: patch.autoSleep } : {}),
    ...(CHAT_BRAINS.includes(patch.chatBrain) ? { chatBrain: patch.chatBrain } : {}),
  };
  fs.writeFileSync(LLM_CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function getPublicLlmConfig() {
  const cfg = getLlmConfig();
  return {
    baseUrl: cfg.baseUrl,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyMasked: cfg.apiKey ? `${cfg.apiKey.slice(0, 4)}…${cfg.apiKey.slice(-4)}` : '',
    model: cfg.model,
    thinkingEnabled: cfg.thinkingEnabled === true,
    thinkingEffort: cfg.thinkingEffort,
    temperature: cfg.temperature,
    maxTokens: cfg.maxTokens,
    sleepThresholdTokens: cfg.sleepThresholdTokens,
    autoSleep: cfg.autoSleep,
    chatBrain: CHAT_BRAINS.includes(cfg.chatBrain) ? cfg.chatBrain : 'table',
  };
}

export function appendStmTurn({ sessionId = 'main', role, content, pose = 'neutral', rawOutput = '', activity = null, conversationTitle = null }) {
  const d = getDb();
  const now = new Date().toISOString();
  const tokenEst = estimateTokens(content);
  const stmt = d.prepare(`
    INSERT INTO stm_turns (session_id, role, content, pose, raw_output, token_est, consolidated, created_at, activity_id, activity_run_id, activity_context_id, conversation_title)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
  `);
  const info = stmt.run(sessionId, role, String(content || ''), pose, String(rawOutput || ''), tokenEst, now,
    activity?.activity_id || 'legacy_unknown', activity?.activity_run_id || null, activity?.activity_context_id || null, conversationTitle);
  return {
    id: Number(info.lastInsertRowid),
    sessionId,
    role,
    content,
    pose,
    activity,
    activity_id: activity?.activity_id || 'legacy_unknown',
    activity_run_id: activity?.activity_run_id || null,
    activity_context_id: activity?.activity_context_id || null,
    tokenEst,
    createdAt: now,
  };
}

export function getActiveStmTurns(sessionId = 'main', limit = 40, { tokenBudget = Infinity, excludeTurnId, minTurns = 0 } = {}) {
  const d = getDb();
  const recent = d
    .prepare(
      `SELECT t.id, t.session_id, t.role, t.content, t.pose, t.token_est, t.created_at, t.conversation_title,
              t.activity_id, t.activity_run_id, t.activity_context_id, c.context_json,
              b.id AS trace_id, b.number AS trace_number, json_extract(b.summary_json, '$.reaction') AS trace_reaction,
              json_extract(b.summary_json, '$.intensity') AS trace_intensity,
              json_extract(b.summary_json, '$.thinkingEffort') AS trace_thinking_effort
       FROM stm_turns t
       LEFT JOIN activity_contexts c ON c.id = t.activity_context_id
       LEFT JOIN behavior_turns b ON b.reply_id = t.id
       WHERE t.session_id = ? AND t.consolidated = 0
       ORDER BY t.id DESC
       LIMIT ?`,
    )
    .iterate(sessionId, limit);
  const turns = [];
  let tokens = 0;
  for (const { context_json, ...row } of recent) {
    if (row.id === excludeTurnId) continue;
    tokens += row.token_est;
    if (turns.length >= minTurns && tokens > tokenBudget) break;
    turns.push({ ...row, trace_reaction: currentReactionId(row.trace_reaction), activity: context_json ? { activity_id: row.activity_id, activity_run_id: row.activity_run_id,
      activity_context_id: row.activity_context_id, ...JSON.parse(context_json) } : null });
  }
  return turns.reverse();
}

export function getContextPressure(sessionId = 'main') {
  const d = getDb();
  const row = d
    .prepare(
      `SELECT COUNT(*) AS turn_count, COALESCE(SUM(token_est), 0) AS total_tokens
       FROM stm_turns
       WHERE session_id = ? AND consolidated = 0`,
    )
    .get(sessionId);
  const cfg = getLlmConfig();
  const threshold = cfg.sleepThresholdTokens || DEFAULT_LLM_CONFIG.sleepThresholdTokens;
  const totalTokens = Number(row?.total_tokens || 0);
  const ratio = Math.min(1.5, totalTokens / threshold);
  return {
    turnCount: Number(row?.turn_count || 0),
    totalTokens,
    thresholdTokens: threshold,
    ratio: Number(ratio.toFixed(3)),
    percent: Math.min(100, Math.round(ratio * 100)),
    sleepRecommended: ratio >= 0.8,
  };
}

export function markStmConsolidated(turnIds = []) {
  if (!turnIds.length) return 0;
  const d = getDb();
  const placeholders = turnIds.map(() => '?').join(', ');
  const info = d.prepare(`UPDATE stm_turns SET consolidated = 1 WHERE id IN (${placeholders})`).run(...turnIds);
  return Number(info.changes || 0);
}

/** The live chat's current name: the latest one Steve gave since the chat was last cleared. */
export function getConversationTitle(sessionId = 'main') {
  return getDb().prepare(`SELECT conversation_title FROM stm_turns WHERE session_id = ? AND consolidated = 0
    AND conversation_title IS NOT NULL ORDER BY id DESC LIMIT 1`).get(sessionId)?.conversation_title ?? null;
}

export function clearActiveExchange({ disposition, expectedTurnId, sessionId = 'main' }) {
  if (disposition !== 'saved_for_training' && disposition !== 'binned') {
    return { ok: false, error: 'Choose whether to save the exchange for training or bin it.' };
  }
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const turns = getActiveStmTurns(sessionId, -1);
    const latestTurnId = turns.at(-1)?.id ?? null;
    if (expectedTurnId !== undefined && expectedTurnId !== latestTurnId) {
      d.exec('ROLLBACK');
      return { ok: false, conflict: true, error: 'The chat changed. Check the latest exchange before clearing it.' };
    }
    let archiveId = null;
    if (turns.length && disposition === 'saved_for_training') {
      const lineage = sourceLineage(d, turns.map(turn => turn.id));
      const turnIds = new Set(lineage.source_turn_ids);
      const receipts = new Map();
      for (const receipt of getRecentReceipts(Number.MAX_SAFE_INTEGER)) {
        const assistantId = receipt.turnIds?.[1];
        if (receipt.kind !== 'chat_turn' || !turnIds.has(assistantId)) continue;
        receipts.set(assistantId, {
          model: receipt.model,
          promptVersion: receipt.promptVersion,
          gateDecision: receipt.gateDecision,
        });
      }
      const archiveTurns = turns.map(turn => ({ ...turn, generation: receipts.get(turn.id) }));
      const saved = d.prepare(`INSERT INTO training_exchanges
        (session_id, source_turn_ids, activity_refs_json, turns_json, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(sessionId, JSON.stringify(lineage.source_turn_ids), JSON.stringify(lineage.activity_refs),
          JSON.stringify(archiveTurns), new Date().toISOString());
      archiveId = Number(saved.lastInsertRowid);
    }
    // Keep source rows addressable by existing receipts and approved memories.
    // Cleared rows cannot enter the live prompt or a future sleep batch.
    d.prepare('UPDATE stm_turns SET consolidated = 1, clear_disposition = ? WHERE session_id = ? AND consolidated = 0')
      .run(disposition, sessionId);
    d.exec('COMMIT');
    return { ok: true, archiveId, clearedTurns: turns.length };
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
}

export function listTrainingExchanges(limit = 20) {
  return getDb().prepare(`SELECT id, session_id, source_turn_ids, activity_refs_json, turns_json, created_at
    FROM training_exchanges ORDER BY id DESC LIMIT ?`).all(limit).map(row => ({
    id: row.id,
    session_id: row.session_id,
    source_turn_ids: JSON.parse(row.source_turn_ids),
    activity_refs: JSON.parse(row.activity_refs_json),
    turns: JSON.parse(row.turns_json),
    created_at: row.created_at,
  }));
}

export function normalizedMemory(text) {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

export function memoryEvidence(owner, id) {
  const column = owner === 'proposal' ? 'proposal_id' : 'memory_id';
  return getDb().prepare(`SELECT DISTINCT turn_id, quote, quote_start, turn_at, activity_id, activity_run_id, activity_context_id
    FROM memory_evidence WHERE ${column} = ? ORDER BY turn_id, quote_start`).all(id);
}

export function stageMemoryProposal({
  key,
  fact,
  category = 'general',
  provenance = 'user_stated',
  confidence = 0.75,
  rationale = '',
  sourceTurnIds = [],
  sourceScope = 'turns',
  extractionId = null,
  memoryAction = null,
  targetMemoryId = null,
  deckId = null,
  memoryBranch = null,
  deckVersion = null,
  cardNames = [],
  evidenceStatus = null,
  catalogCheck = null,
  applicability = null,
}) {
  const cleanKey = String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_')
    .slice(0, 64);
  const cleanFact = String(fact || '').trim();
  if (!cleanKey || !cleanFact) return null;

  // Epistemic rule: assistant's unverified self-claims cannot become durable memory proposals
  if (provenance === 'assistant_claim') {
    return null;
  }

  const d = getDb();
  const scopeDeck = deckId ? String(deckId) : null;
  const scopeBranch = scopeDeck ? String(memoryBranch || 'main') : null;
  const categoryName = String(category || 'general');
  const normalized = normalizedMemory(cleanFact);
  const existing = extractionId === null && d
    .prepare(
      `SELECT * FROM memory_proposals WHERE generation = 2 AND status = 'pending' AND extraction_id IS NULL
         AND deck_id IS ? AND (deck_id IS NULL OR memory_branch = ?)
         AND (proposed_key = ? OR category = ?)
       ORDER BY (proposed_key = ?) DESC, id`,
    )
    .all(scopeDeck, scopeBranch, cleanKey, categoryName, cleanKey)
    .find(row => normalizedMemory(row.fact) === normalized);
  if (existing) {
    saveLineage('memory_proposals', existing.id, [...JSON.parse(existing.source_turn_ids || '[]'), ...sourceTurnIds],
      existing.source_scope === sourceScope ? sourceScope : 'mixed_sources');
    return withLineage(d.prepare('SELECT * FROM memory_proposals WHERE id = ?').get(existing.id));
  }

  const now = new Date().toISOString();
  const lineage = sourceLineage(d, sourceTurnIds, sourceScope);
  const resolvedStatus = String(evidenceStatus || defaultEvidenceStatus(provenance));
  const catalogJson = catalogCheck && typeof catalogCheck === 'object' ? JSON.stringify(catalogCheck) : null;
  const info = d
    .prepare(
      `INSERT INTO memory_proposals (proposed_key, fact, category, provenance, confidence, rationale, status, created_at, source_turn_ids, activity_refs_json, source_scope, generation,
         extraction_id, memory_action, target_memory_id, deck_id, memory_branch, deck_version, card_names_json, evidence_status, catalog_check_json)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, 2, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      cleanKey,
      cleanFact,
      categoryName,
      String(provenance || 'user_stated'),
      Math.max(0, Math.min(1, Number(confidence) || 0.75)),
      String(rationale || ''),
      now,
      ...lineageValues(lineage),
      extractionId,
      memoryAction,
      targetMemoryId,
      scopeDeck,
      scopeBranch,
      deckVersion ?? null,
      JSON.stringify([...new Set((Array.isArray(cardNames) ? cardNames : []).map(c => String(c || '').trim()).filter(Boolean))]),
      resolvedStatus,
      catalogJson,
    );
  const conditions = normalizeApplicability(applicability);
  if (conditions) d.prepare('UPDATE memory_proposals SET applicability_json = ? WHERE id = ?').run(JSON.stringify(conditions), Number(info.lastInsertRowid));

  return {
    ...lineage,
    id: Number(info.lastInsertRowid),
    applicability: conditions,
    proposedKey: cleanKey,
    fact: cleanFact,
    category,
    provenance,
    status: 'pending',
    createdAt: now,
  };
}

export function listProposals(status = 'pending', limit = 30, { deckId = null, memoryBranch = 'main' } = {}) {
  const d = getDb();
  const scopeDeck = deckId ? String(deckId) : null;
  const scopeBranch = scopeDeck ? String(memoryBranch || 'main') : null;
  if (status === 'all') {
    return d.prepare(`SELECT * FROM memory_proposals WHERE generation = 2
      AND deck_id IS ? AND (deck_id IS NULL OR memory_branch = ?)
      ORDER BY id DESC LIMIT ?`).all(scopeDeck, scopeBranch, limit).map(withLineage);
  }
  return d
    .prepare(`SELECT * FROM memory_proposals WHERE generation = 2 AND status = ?
      AND deck_id IS ? AND (deck_id IS NULL OR memory_branch = ?)
      ORDER BY id DESC LIMIT ?`)
    .all(status, scopeDeck, scopeBranch, limit).map(withLineage);
}

export function reviewProposal(proposalId, decision, { allowExtraction = true } = {}) {
  if (!['approved', 'rejected'].includes(decision)) {
    return { ok: false, error: 'Decision must be approved or rejected.' };
  }
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const result = applyProposalDecision(d, proposalId, decision, allowExtraction);
    d.exec('COMMIT');
    return result;
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
}

function applyProposalDecision(d, proposalId, decision, allowExtraction) {
  const proposal = d.prepare(`SELECT * FROM memory_proposals WHERE generation = 2 AND id = ?`).get(Number(proposalId));
  if (!proposal) {
    return { ok: false, error: `Proposal ${proposalId} not found.` };
  }
  if (proposal.extraction_id && !allowExtraction) {
    return { ok: false, forbidden: true, error: 'Conversation memory controls are available locally.' };
  }
  if (proposal.status !== 'pending') {
    if (proposal.extraction_id && proposal.status === decision) return { ok: true, proposalId: proposal.id, decision, replayed: true };
    return { ok: false, error: `Proposal ${proposalId} is already ${proposal.status}.` };
  }

  const now = new Date().toISOString();
  let admittedFact = null;

  if (decision === 'approved') {
    if (proposal.extraction_id && proposal.category !== 'instruction') {
      const archive = d.prepare('SELECT session_id FROM training_exchanges WHERE id = ?').get(proposal.extraction_id);
      if (archive?.session_id.startsWith('workshop_game:')) {
        let check = null;
        try { check = JSON.parse(proposal.catalog_check_json); } catch { /* legacy proposal */ }
        if (check?.kind !== 'game_premises' || !check.review?.reason) {
          return { ok: false, error: 'Run this game extraction again so its lessons can be checked against the recorded decisions.' };
        }
      }
    }
    const options = {
      key: proposal.proposed_key,
      fact: proposal.fact,
      category: proposal.category,
      provenance: proposal.provenance,
      confidence: proposal.confidence,
      proposalId: proposal.id,
      sourceTurnIds: JSON.parse(proposal.source_turn_ids || '[]'),
      sourceScope: proposal.source_scope,
      deckId: proposal.deck_id ?? null,
      memoryBranch: proposal.memory_branch ?? null,
      deckVersion: proposal.deck_version ?? null,
      cardNames: (() => { try { return JSON.parse(proposal.card_names_json || '[]'); } catch { return []; } })(),
    };
    if (proposal.extraction_id) {
      admittedFact = approveExtractedMemory(d, proposal, options);
      if (!admittedFact) return { ok: false, error: 'The original memory has changed. Dismiss this proposal if it no longer applies.' };
      d.prepare('UPDATE memory_evidence SET memory_id = ? WHERE proposal_id = ?').run(admittedFact.id, proposal.id);
    } else {
      admittedFact = admitFact(options);
    }
  }

  d.prepare(`UPDATE memory_proposals SET status = ?, reviewed_at = ? WHERE id = ?`).run(
    decision,
    now,
    proposal.id,
  );

  return { ok: true, proposalId: proposal.id, decision, admittedFact };
}

function approveExtractedMemory(d, proposal, options) {
  const scopeDeck = options.deckId ? String(options.deckId) : null;
  const scopeBranch = scopeDeck ? String(options.memoryBranch || 'main') : null;
  if (proposal.memory_action === 'conditions') return approveConditions(d, proposal, scopeDeck, scopeBranch);
  const active = d.prepare(`SELECT * FROM ltm_facts WHERE generation = 2 AND kind = 'fact' AND status = 'active'
    AND deck_id IS ? AND (deck_id IS NULL OR memory_branch = ?) ORDER BY id`).all(scopeDeck, scopeBranch).map(withLineage);
  const target = active.find(row => row.id === proposal.target_memory_id);
  if (proposal.memory_action !== 'new' && !target) return null;
  const same = proposal.memory_action === 'support' ? target
    : active.find(row => normalizedMemory(row.fact) === normalizedMemory(options.fact));
  if (same) {
    saveLineage('ltm_facts', same.id, [...JSON.parse(same.source_turn_ids || '[]'), ...options.sourceTurnIds],
      same.source_scope === options.sourceScope ? same.source_scope : 'mixed_sources');
    if (proposal.memory_action === 'correction' && target.id !== same.id) {
      d.prepare("UPDATE ltm_facts SET status = 'superseded', superseded_by = ? WHERE id = ?").run(same.id, target.id);
    }
    if (scopeDeck) commitDeckMemoryRevision(d, scopeDeck, scopeBranch, `proposal:${proposal.id}:${proposal.memory_action}`);
    return withLineage(d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(same.id));
  }
  if (proposal.memory_action === 'correction') options.key = target.key;
  else if (active.some(row => row.key === options.key)) {
    // An unrelated proposal with a colliding key must not replace an existing fact.
    let counter = 0;
    do {
      const suffix = `_${proposal.id}${counter ? `_${counter}` : ''}`;
      options.key = proposal.proposed_key.slice(0, 64 - suffix.length) + suffix;
      counter++;
    } while (active.some(row => row.key === options.key));
  }
  return admitFact({
    ...options,
    evidenceStatus: proposal.evidence_status ?? options.evidenceStatus ?? null,
    catalogCheck: proposal.catalog_check_json ? (() => { try { return JSON.parse(proposal.catalog_check_json); } catch { return null; } })() : (options.catalogCheck ?? null),
    // A correction rewords a belief and keeps when it comes up; a change to that is its own "conditions" suggestion.
    applicability: (proposal.memory_action === 'correction' ? target?.applicability_json : proposal.applicability_json) ?? options.applicability ?? null,
  });
}

/**
 * A reviewed change to when a memory comes up (2026-12-22): its own suggestion, never a side effect of support. It
 * follows a replaced memory to the one that replaced it, and is refused when the conditions changed since it was made.
 */
function approveConditions(d, proposal, scopeDeck, scopeBranch) {
  let row = d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(proposal.target_memory_id);
  for (let hops = 0; row && row.status === 'superseded' && row.superseded_by && hops < 20; hops++) {
    row = d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(row.superseded_by);
  }
  if (!row || row.status !== 'active') return null;
  let expected = null;
  try { expected = JSON.parse(proposal.catalog_check_json || '{}').conditionsFrom ?? null; } catch { /* treated as none */ }
  if (JSON.stringify(normalizeApplicability(row.applicability_json)) !== JSON.stringify(normalizeApplicability(expected))) return null;
  const conditions = normalizeApplicability(proposal.applicability_json);
  d.prepare('UPDATE ltm_facts SET applicability_json = ? WHERE id = ?').run(conditions ? JSON.stringify(conditions) : null, row.id);
  if (scopeDeck) commitDeckMemoryRevision(d, scopeDeck, scopeBranch, `proposal:${proposal.id}:conditions`);
  return withLineage(d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(row.id));
}

/**
 * Single authoritative writer for ltm_facts.
 * Preserves lineage by superseding prior active facts with the same key instead of overwriting.
 */
export function admitFact({
  key,
  fact,
  category = 'general',
  provenance = 'user_stated',
  confidence = 0.85,
  proposalId = null,
  sourceTurnIds = [],
  sourceScope = 'operator',
  kind = 'fact',
  affect = undefined,
  deckId = null,
  memoryBranch = null,
  deckVersion = null,
  cardNames = [],
  evidenceStatus = null,
  catalogCheck = null,
  applicability = null,
}) {
  const d = getDb();
  const cleanKey = String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_')
    .slice(0, 64);
  const cleanFact = String(fact || '').trim();
  if (!cleanKey || !cleanFact) return null;

  const scopeDeck = deckId ? String(deckId) : null;
  const scopeBranch = scopeDeck ? String(memoryBranch || 'main') : null;
  const cleanCards = JSON.stringify([...new Set((Array.isArray(cardNames) ? cardNames : []).map(c => String(c || '').trim()).filter(Boolean))]);
  const categoryName = String(category || 'general');

  d.exec('SAVEPOINT admit_fact_sp');
  try {
    const active = d.prepare(`SELECT * FROM ltm_facts WHERE generation = 2 AND kind = ? AND status = 'active'
      AND deck_id IS ? AND (deck_id IS NULL OR memory_branch = ?) ORDER BY id`).all(kind, scopeDeck, scopeBranch);
    const priorActive = active.filter(row => row.key === cleanKey);
    const normalized = normalizedMemory(cleanFact);
    const duplicate = (priorActive.length ? priorActive : active).find(row => normalizedMemory(row.fact) === normalized);
    if (duplicate) {
      saveLineage('ltm_facts', duplicate.id, [...JSON.parse(duplicate.source_turn_ids || '[]'), ...sourceTurnIds],
        duplicate.source_scope === sourceScope ? sourceScope : 'mixed_sources');
      const rev = scopeDeck ? commitDeckMemoryRevision(d, scopeDeck, scopeBranch, `support:${cleanKey}`) : null;
      const saved = withLineage(d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(duplicate.id));
      d.exec('RELEASE SAVEPOINT admit_fact_sp');
      return {
        id: saved.id, key: saved.key, fact: saved.fact, category: saved.category, provenance: saved.provenance,
        confidence: saved.confidence, digest: saved.digest, createdAt: saved.created_at, supersededIds: [],
        source_turn_ids: JSON.parse(saved.source_turn_ids), activity_refs: saved.activity_refs, source_scope: saved.source_scope,
        deckId: scopeDeck, memoryBranch: scopeBranch, deckVersion: saved.deck_version ?? null, memoryRevision: rev,
      };
    }

    const now = new Date().toISOString();
    const digest = sha256(`${scopeDeck || 'global'}:${scopeBranch || ''}:${cleanKey}:${cleanFact}:${provenance}`);
    const lineage = sourceLineage(d, sourceTurnIds, sourceScope);
    const affectSnapshot = affect === undefined ? getAffectStateForTurns(sourceTurnIds) : affect;
    const affectJson = affectSnapshot && typeof affectSnapshot === 'object' ? JSON.stringify(affectSnapshot) : null;
    const resolvedStatus = String(evidenceStatus || defaultEvidenceStatus(provenance));
    const catalogJson = catalogCheck && typeof catalogCheck === 'object' ? JSON.stringify(catalogCheck) : null;

    const info = d
      .prepare(
        `INSERT INTO ltm_facts (key, fact, category, provenance, confidence, status, proposal_id, digest, created_at, source_turn_ids, activity_refs_json, source_scope, kind, affect_json, generation, deck_id, memory_branch, deck_version, card_names_json, evidence_status, catalog_check_json)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, 2, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cleanKey,
        cleanFact,
        categoryName,
        String(provenance || 'user_stated'),
        Math.max(0, Math.min(1, Number(confidence) || 0.85)),
        proposalId,
        digest,
        now,
        ...lineageValues(lineage),
        kind,
        affectJson,
        scopeDeck,
        scopeBranch,
        deckVersion ?? null,
        cleanCards,
        resolvedStatus,
        catalogJson,
      );

    const newId = Number(info.lastInsertRowid);
    const conditions = normalizeApplicability(applicability);
    if (conditions) d.prepare('UPDATE ltm_facts SET applicability_json = ? WHERE id = ?').run(JSON.stringify(conditions), newId);
    if (priorActive.length > 0) {
      const upd = d.prepare(`UPDATE ltm_facts SET status = 'superseded', superseded_by = ? WHERE id = ?`);
      for (const row of priorActive) {
        upd.run(newId, row.id);
      }
    }
    const rev = scopeDeck ? commitDeckMemoryRevision(d, scopeDeck, scopeBranch, `admit:${cleanKey}`) : null;
    d.exec('RELEASE SAVEPOINT admit_fact_sp');

    return {
      id: newId,
      ...lineage,
      key: cleanKey,
      fact: cleanFact,
      category,
      provenance,
      confidence,
      digest,
      supersededIds: priorActive.map((r) => r.id),
      createdAt: now,
      deckId: scopeDeck,
      memoryBranch: scopeBranch,
      deckVersion: deckVersion ?? null,
      memoryRevision: rev,
    };
  } catch (err) {
    try { d.exec('ROLLBACK TO SAVEPOINT admit_fact_sp; RELEASE SAVEPOINT admit_fact_sp'); } catch { /* ignore */ }
    throw err;
  }
}

function parseMood(text) {
  try {
    const mood = typeof text === 'string' ? JSON.parse(text) : text;
    return mood && typeof mood === 'object' && MIND_KEYS.every(key => Number.isFinite(mood[key])) ? mood : null;
  } catch {
    return null;
  }
}
const moodStrength = mood => MIND_KEYS.reduce((sum, key) => sum + Math.abs(mood[key] - AFFECT_BASELINE[key]), 0);

/** Every mood stamp a memory carries, strongest first: its own, plus those of memories merged into it. */
export function memoryMoods(row) {
  let extra = [];
  try { extra = JSON.parse(row?.moods_json || '[]'); } catch { extra = []; }
  const seen = new Set();
  return [row?.affect_json, ...(Array.isArray(extra) ? extra : [])].map(parseMood).filter(mood => {
    if (!mood) return false;
    const key = JSON.stringify(MIND_KEYS.map(k => mood[k]));
    return !seen.has(key) && seen.add(key);
  }).sort((a, b) => moodStrength(b) - moodStrength(a));
}

/**
 * Merges two to four active memories that say the same thing into one, written by admitFact.
 * The merged memory keeps the earliest memory's key, every source turn (so every reaction tag),
 * every mood stamp, the evidence quotes and, through superseded_by, every link. The originals
 * stay in the database as replaced memories. Returns the merged memory's id and what it replaced.
 */
export function mergeMemories(ids, fact) {
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const result = mergeMemoryRows(d, ids, fact);
    d.exec('COMMIT');
    return result;
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
}

/**
 * The merge itself, inside a transaction the caller owns (mergeMemories, or a night's sleep in memory-sleep.mjs).
 * Throws when the memories changed, mix Steve and the user, or when saving would replace a memory outside the group.
 */
export function mergeMemoryRows(d, ids, fact) {
  const unique = [...new Set((ids || []).map(Number))];
  if (unique.length < 2 || unique.length > 4 || !unique.every(Number.isSafeInteger)) throw new Error('A merge needs two to four memories.');
  const text = String(fact || '').trim().replace(/\s+/gu, ' ');
  if (!text) throw new Error('A merge needs the merged memory’s wording.');
  const rows = unique.map(id => d.prepare("SELECT * FROM ltm_facts WHERE id = ? AND generation = 2 AND status = 'active'").get(id));
  if (rows.some(row => !row)) throw new Error('One of these memories has changed since this was suggested. Nothing was merged.');
  if (rows.some(row => row.kind !== 'fact')) throw new Error('Only facts can be merged.');
  if (new Set(rows.map(row => row.provenance === 'steve_self')).size > 1) throw new Error('A memory about Steve can’t merge with one about the user.');
  rows.sort((a, b) => a.id - b.id);
  const turnIds = [...new Set(rows.flatMap(row => JSON.parse(row.source_turn_ids || '[]')))];
  const categories = rows.map(row => row.category);
  const category = categories.reduce((best, item) => (categories.filter(c => c === item).length > categories.filter(c => c === best).length ? item : best), categories[0]);
  const same = values => (new Set(values).size === 1 ? values[0] : null);
  // A merge keeps what each source was (2026-12-22, Brad: sleep "shouldn't erase provenance, discard contradictory
  // evidence, or turn an untested hypothesis into established knowledge"): its deck and branch, its evidence status,
  // every source's grounding, and every card it names. Sources that differ in deck or evidence status never merge.
  if (new Set(rows.map(row => `${row.deck_id ?? ''}|${row.deck_id ? row.memory_branch || 'main' : ''}`)).size > 1) {
    throw new Error('Memories from different decks can’t merge.');
  }
  if (new Set(rows.map(row => row.evidence_status ?? null)).size > 1) throw new Error('Memories with different evidence status can’t merge: link them instead.');
  // Different conditions mean they come up at different times: a merge would widen or narrow one of them.
  if (new Set(rows.map(row => JSON.stringify(normalizeApplicability(row.applicability_json)))).size > 1) {
    throw new Error('Memories that apply in different situations can’t merge: link them instead.');
  }
  const groundings = rows.map(row => { try { return JSON.parse(row.catalog_check_json || 'null'); } catch { return null; } }).filter(Boolean);
  const catalogCheck = groundings.length ? { ...groundings[0], ...(groundings.length > 1 && { merged: groundings.slice(1) }) } : null;
  const cardNames = [...new Set(rows.flatMap(row => { try { return JSON.parse(row.card_names_json || '[]'); } catch { return []; } }))];
  {
    const lastId = d.prepare('SELECT max(id) AS id FROM ltm_facts').get().id;
    const saved = admitFact({
      key: rows[0].key, fact: text, category,
      provenance: same(rows.map(row => row.provenance)) || 'merged',
      confidence: Math.max(...rows.map(row => Number(row.confidence) || 0)),
      sourceTurnIds: turnIds, sourceScope: same(rows.map(row => row.source_scope)) || 'mixed_sources',
      affect: null,
      deckId: rows[0].deck_id ?? null,
      memoryBranch: rows[0].deck_id ? rows[0].memory_branch || 'main' : null,
      deckVersion: same(rows.map(row => row.deck_version ?? null)),
      evidenceStatus: rows[0].evidence_status ?? null,
      catalogCheck,
      cardNames,
      applicability: rows[0].applicability_json ?? null,
    });
    if (!saved) throw new Error('The merged memory could not be saved.');
    // admitFact replaces every active memory sharing the key, and reuses one that already says the same thing.
    // Either must stay inside the group, or the merge would quietly take a memory nobody chose.
    if (saved.supersededIds.some(id => !unique.includes(id))) {
      throw new Error('Saving the merged memory would replace a memory outside this merge. Nothing was merged.');
    }
    if (saved.id <= lastId && !unique.includes(saved.id)) throw new Error('The merged wording matches another memory. Nothing was merged.');
    const survivor = d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(saved.id);
    const moods = memoryMoods({ moods_json: JSON.stringify([...rows, survivor].flatMap(row => memoryMoods(row))) });
    d.prepare('UPDATE ltm_facts SET affect_json = ?, moods_json = ? WHERE id = ?')
      .run(moods[0] ? JSON.stringify(moods[0]) : null, moods.length > 1 ? JSON.stringify(moods.slice(1)) : null, survivor.id);
    const replaced = rows.filter(row => row.id !== survivor.id).map(row => row.id);
    const supersede = d.prepare("UPDATE ltm_facts SET status = 'superseded', superseded_by = ? WHERE id = ?");
    const evidence = d.prepare('UPDATE memory_evidence SET memory_id = ? WHERE memory_id = ?');
    for (const id of replaced) {
      supersede.run(survivor.id, id);
      evidence.run(survivor.id, id);
    }
    return { id: survivor.id, replaced, moods: moods.length };
  }
}

export function supersedeFactById(factId) {
  const d = getDb();
  d.exec('SAVEPOINT supersede_fact_sp');
  try {
    const row = d.prepare(`SELECT id, key, deck_id, memory_branch FROM ltm_facts WHERE generation = 2 AND id = ? AND status = 'active'`).get(Number(factId));
    if (!row) {
      d.exec('RELEASE SAVEPOINT supersede_fact_sp');
      return false;
    }
    const info = d.prepare(`UPDATE ltm_facts SET status = 'superseded' WHERE generation = 2 AND id = ? AND status = 'active'`).run(Number(factId));
    if (info.changes && row.deck_id) {
      commitDeckMemoryRevision(d, row.deck_id, row.memory_branch || 'main', `retire:${row.key}`);
    }
    d.exec('RELEASE SAVEPOINT supersede_fact_sp');
    return Number(info.changes || 0) > 0;
  } catch (err) {
    try { d.exec('ROLLBACK TO SAVEPOINT supersede_fact_sp; RELEASE SAVEPOINT supersede_fact_sp'); } catch { /* ignore */ }
    throw err;
  }
}

export function listActiveFacts(limit = 50, { deckId = null, memoryBranch = 'main' } = {}) {
  const d = getDb();
  const scopeDeck = deckId ? String(deckId) : null;
  const scopeBranch = scopeDeck ? String(memoryBranch || 'main') : null;
  return d.prepare(`SELECT * FROM ltm_facts WHERE generation = 2 AND status = 'active'
    AND deck_id IS ? AND (deck_id IS NULL OR memory_branch = ?)
    ORDER BY id DESC LIMIT ?`).all(scopeDeck, scopeBranch, limit).map(withLineage);
}

export function recordDream({
  summary, motifs = [], tags = [], markdownBody = '', turnCount = 0, sourceTurnIds = [],
  title = null, sourceExchangeId = null, model = null, consolidationRunId = null, memoryIds = null,
}) {
  const d = getDb();
  const now = new Date().toISOString();
  const stamp = now.replace(/[:.]/g, '-');
  const fileName = `dream_${stamp}.md`;
  const filePath = path.join(DREAMS_DIR, fileName);

  const content =
    markdownBody ||
    `# Dream Consolidation · ${now}\n\n## Summary\n${summary}\n\n## Motifs\n${motifs
      .map((m) => `- ${m}`)
      .join('\n')}\n\n## Tags\n${tags.join(', ')}\n`;

  const lineage = sourceLineage(d, sourceTurnIds, 'consolidation_batch');
  fs.writeFileSync(filePath, content + `\n## Source trail\n\n${JSON.stringify(lineage, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  let info;
  try {
    info = d.prepare(`INSERT INTO dreams (
        summary, motifs_json, tags_json, dream_file, turn_count, created_at,
        source_turn_ids, activity_refs_json, source_scope, title, source_exchange_id, model, consolidation_run_id, memory_ids_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(String(summary), JSON.stringify(motifs), JSON.stringify(tags), fileName, turnCount, now,
        ...lineageValues(lineage), title, sourceExchangeId, model, consolidationRunId, memoryIds ? JSON.stringify(memoryIds.map(Number)) : null);
  } catch (error) {
    fs.rmSync(filePath, { force: true });
    throw error;
  }

  return {
    id: Number(info.lastInsertRowid),
    summary,
    motifs,
    tags,
    dreamFile: fileName,
    title,
    sourceExchangeId,
    consolidationRunId,
    model,
    ...lineage,
    turnCount,
    createdAt: now,
  };
}

export function getRecentDreams(limit = 10) {
  const d = getDb();
  return d.prepare(`SELECT * FROM dreams ORDER BY id DESC LIMIT ?`).all(limit).map(withLineage);
}

export function recordAffectEvent({ kind, cause, delta, resultingState, sourceTurnIds = [], sourceScope = 'turns' }) {
  const d = getDb();
  const now = new Date().toISOString();
  const lineage = sourceLineage(d, sourceTurnIds, sourceScope);
  d.prepare(
    `INSERT INTO affect_events (kind, cause, delta_json, resulting_state_json, created_at, source_turn_ids, activity_refs_json, source_scope)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(kind, cause, JSON.stringify(delta), JSON.stringify(resultingState), now, ...lineageValues(lineage));
}

function lineageValues(lineage) {
  return [JSON.stringify(lineage.source_turn_ids), JSON.stringify(lineage.activity_refs), lineage.source_scope];
}

function saveLineage(table, id, sourceTurnIds, scope) {
  const lineage = sourceLineage(getDb(), sourceTurnIds, scope);
  getDb().prepare(`UPDATE ${table} SET source_turn_ids = ?, activity_refs_json = ?, source_scope = ? WHERE id = ?`)
    .run(...lineageValues(lineage), id);
}

// The mood a memory carries: Steve's strongest feeling across the turns it came from.
// Sleep's reset back to baseline is tied to every turn it consolidates, so it never counts;
// neither do pre-6-emotion records. No usable record for the cited turns means no stamp.
export function getAffectStateForTurns(turnIds = []) {
  const wanted = [...new Set((turnIds || []).map(Number).filter(Number.isSafeInteger))];
  if (!wanted.length) return getLatestAffectState();
  const rows = getDb().prepare(`SELECT e.resulting_state_json FROM affect_events e
    WHERE e.cause != 'sleep_consolidation_reset'
      AND EXISTS (SELECT 1 FROM json_each(e.source_turn_ids) j WHERE j.value IN (${wanted.map(() => '?').join(',')}))
    ORDER BY e.id`).all(...wanted);
  let peak = null;
  let peakStrength = -1;
  for (const row of rows) {
    let state;
    try { state = JSON.parse(row.resulting_state_json); } catch { continue; }
    if (!state || !MIND_KEYS.every(key => Number.isFinite(state[key]))) continue;
    const strength = MIND_KEYS.reduce((sum, key) => sum + Math.abs(state[key] - AFFECT_BASELINE[key]), 0);
    if (strength >= peakStrength) { peak = state; peakStrength = strength; }
  }
  return peak;
}

// Steve's mood over time, oldest first, for the cockpit's Emotional Universe. Read-only.
// One point per mood record in the 6-emotion shape; Sleep's resets come through marked so the
// chart can show where he slept. Each point carries a short clip of what was said on that turn.
export function listAffectHistory(limit = 240) {
  const d = getDb();
  const rows = d.prepare(`SELECT id, kind, cause, delta_json, resulting_state_json, created_at, source_turn_ids
    FROM affect_events ORDER BY id DESC LIMIT ?`).all(Math.max(1, Math.min(1000, Number(limit) || 240)));
  const turnText = d.prepare('SELECT role, content FROM stm_turns WHERE id = ?');
  const clip = text => {
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    return flat.length > 160 ? `${flat.slice(0, 159).trimEnd()}…` : flat;
  };
  const points = [];
  for (const row of rows.reverse()) {
    let state;
    let delta;
    let turnIds;
    try {
      state = JSON.parse(row.resulting_state_json);
      delta = JSON.parse(row.delta_json || '{}');
      turnIds = JSON.parse(row.source_turn_ids || '[]');
    } catch { continue; }
    if (!state || !MIND_KEYS.every(key => Number.isFinite(state[key]))) continue;
    const sleep = row.cause === 'sleep_consolidation_reset';
    let heard = '';
    let said = '';
    if (!sleep) {
      for (const id of Array.isArray(turnIds) ? turnIds : []) {
        const turn = turnText.get(Number(id));
        if (turn?.role === 'user') heard = clip(turn.content);
        if (turn?.role === 'assistant') said = clip(turn.content);
      }
    }
    points.push({
      id: row.id,
      at: row.created_at,
      sleep,
      state: Object.fromEntries(MIND_KEYS.map(key => [key, state[key]])),
      delta: Object.fromEntries(MIND_KEYS.map(key => [key, Number(delta?.[key]) || 0])),
      heard,
      said,
    });
  }
  return points;
}

export function getLatestAffectState() {
  const d = getDb();
  const row = d.prepare(`SELECT resulting_state_json FROM affect_events ORDER BY id DESC LIMIT 1`).get();
  if (!row) return null;
  try {
    return JSON.parse(row.resulting_state_json);
  } catch {
    return null;
  }
}

export async function appendReceipt(receipt) {
  const line = JSON.stringify({ ...receipt, timestamp: receipt.timestamp || new Date().toISOString() }) + '\n';
  await fsp.appendFile(RECEIPTS_PATH, line, 'utf8');
}

export function getRecentReceipts(limit = 20) {
  if (!fs.existsSync(RECEIPTS_PATH)) return [];
  const lines = fs
    .readFileSync(RECEIPTS_PATH, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines
    .slice(-limit)
    .reverse()
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}
