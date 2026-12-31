/**
 * Pins what a shared table needs before anybody sits down (2026-12-30): each chair's deck, brain and memory, fixed for the
 * whole game. Every chair is asked the same questions. A mix that can't be dealt says why.
 *
 *   { format, chairs: [{ name, deck, plays: 'model' | 'agent' | 'person' | 'bot', harness: 'direct' | 'reasoning' (agents), provider, model, thinking, memory: { deck, knowledge },
 *     player: { id, name, app, memory: 'off' | 'read' | 'write' } }] }
 *
 * `player` is who sits there and how it uses what it remembers about the others (player-memory.mjs). The page no longer asks for
 * the older `memory`, which is off unless a chair asks for it: `deck` reads that deck's own memory and `knowledge` the shared MTG knowledge.
 */
import path from 'node:path';
import { agentPilot } from './agent-pilot.mjs';
import { getDeckMemoryRevision } from '../deck-memory.mjs';
import { getMagicRecallConfig } from '../memory.mjs';
import { pinCommanderPrompts } from './decide.mjs';
import { playerCard } from './player-memory.mjs';
import { tableLaunch } from './launch.mjs';
import { loadRules } from './rules.mjs';
import { DEFAULT_TACTICAL_REVIEW } from './tactical-sequence.mjs';
import { workshopDeckFile } from './workshop.mjs';

export async function pinTable(input = {}, { workshop, pinPilot, snapshotKnowledge = () => [], directory, prepare = workshopDeckFile,
  readDeckMemory = getDeckMemoryRevision, recallConfig = getMagicRecallConfig, rules = loadRules } = {}) {
  const format = input.format === 'modern' ? 'modern' : 'commander';
  const asked = Array.isArray(input.chairs) ? input.chairs : [];
  if (asked.length < 2 || asked.length > 4) throw new Error('A table has 2 to 4 chairs.');
  if (asked.length > 2 && format !== 'commander') throw new Error('Three or four players play Commander. Modern is for two.');
  const temperature = Number(input.temperature ?? 0.2);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error('Temperature must be between 0 and 2.');
  const choices = workshop.deckChoices(format), chairs = [];
  for (const c of asked) {
    const name = String(c.name ?? '').trim(), bot = c.plays === 'bot';
    if (!['bot', 'model', 'agent', 'person'].includes(c.plays)) throw new Error(`${name || 'A chair'} needs a player: a person, a model, an agent or an XMage bot.`);
    if (c.plays === 'agent' && c.harness != null && !['direct', 'reasoning'].includes(c.harness)) throw new Error('An agent plays direct or through the reasoning.');
    if (c.plays === 'model' && !['local', 'openai'].includes(c.provider)) throw new Error(`${name || 'A chair'} needs a brain: a local model or GPT.`);
    const deck = workshop.resolveDeck(c.deck, choices, format);
    const player = bot ? null : playerCard(c.player);
    chairs.push({ name, bot, deck, ref: c.deck, asked: c, ...(player && { player: c.plays === 'person' ? { ...player, memory: 'off' } : player }) });
  }
  const ids = chairs.flatMap(c => (c.player ? [c.player.id] : []));
  if (new Set(ids).size < ids.length) throw new Error('One player can’t hold two chairs. Pick somebody else for one of them.');
  if (asked.filter(c => c.plays === 'person').length > 1) throw new Error('One person can sit at this table for now.');   // the page holds one hand
  // Names and seats are checked before any model is asked for.
  tableLaunch(chairs.map(c => ({ name: c.name, bot: c.bot, deckFile: 'pinned later' })), {});
  let local = null;
  for (const c of chairs) {
    c.deckFile = prepare(c.deck, path.join(directory(), 'workshop-lists'));
    if (c.bot) { c.plays = 'XMage'; delete c.asked; continue; }
    // A person plays by clicking: no brain, no memory, and no clock (tables.mjs).
    if (c.asked.plays === 'person') { Object.assign(c, { person: true, harness: 'direct', plays: 'a person', pilot: { provider: 'person', model: 'person', endpoint: null, maxTokens: 0 }, memory: { revision: 0, library: [] } }); delete c.asked; continue; }
    if (c.asked.plays === 'agent') { c.agent = true; c.harness = c.asked.harness ?? 'direct'; c.pilot = agentPilot(c.asked.model ?? 'agent'); }
    else c.pilot = await pinPilot(c.asked.provider, c.asked.model, c.asked.thinking);
    if (c.pilot.provider === 'local') {
      if (local && local !== c.pilot.model) throw new Error('Unsloth keeps one local model loaded at a time, so two different local models can’t share a table.');
      local = c.pilot.model;
    }
    c.plays = c.pilot.model;
    const memory = c.asked.memory ?? {};
    c.memory = { revision: memory.deck === true && c.deck.deckId ? readDeckMemory({ deckId: c.deck.deckId, branch: 'main' })?.revision ?? 0 : 0,
      library: memory.knowledge === true ? structuredClone(snapshotKnowledge()) : [] };
    delete c.asked;
  }
  const recall = structuredClone(recallConfig());
  const sequences = process.env.MAGIC_SEQUENCES !== 'off';
  return { format, chairs, setup: { temperature, sequences, talk: input.talk !== false, pinnedPrompts: pinCommanderPrompts({ sequences }), recallConfig: recall, promptMode: recall?.promptMode ?? 'modular', retrievalMode: recall?.retrievalMode ?? 'hybrid',
    knowledgeRouting: recall?.knowledgeRouting ?? 'both', rulesData: rules(), tactical: DEFAULT_TACTICAL_REVIEW } };
}
