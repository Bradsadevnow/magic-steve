/**
 * Card art for the Table, fetched from Scryfall the first time a card shows up and kept under
 * data/magic/art/ (Brad, 2026-12-13). Only the card's name is sent. Requests go one at a time with a
 * pause between them, as Scryfall asks; a "slow down" is waited out, and only a card Scryfall can't find is not
 * asked about again until the server restarts. Art is a UI concern only: Steve never sees it.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../memory.mjs';
import { cardByName, loadCatalog } from './catalog.mjs';

const ART_DIR = () => path.join(DATA_DIR, 'magic', 'art');
const misses = new Set();
let queue = Promise.resolve();

const fileFor = (name) => path.join(ART_DIR(), `${createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 20)}.jpg`);

/** Returns the art's file path, fetching it once if needed, or null when there is none. */
export async function cardArt(name, { fetchImpl = fetch } = {}) {
  const clean = String(name || '').trim().slice(0, 141);
  if (!clean || misses.has(clean.toLowerCase())) return null;
  const file = fileFor(clean);
  if (fs.existsSync(file)) return file;
  const job = queue.then(async () => {
    if (fs.existsSync(file)) return file;
    try {
      const url = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(clean)}&format=image&version=art_crop`;
      let res;
      // Scryfall says "slow down" with 429: wait as it asks (a second at most) and try again, twice at most.
      for (let tries = 0; ; tries++) {
        res = await fetchImpl(url, { headers: { 'User-Agent': 'MagicSteve/1.0', Accept: 'image/*' }, signal: AbortSignal.timeout(15000) });
        if (res.status !== 429 || tries === 2) break;
        const wait = Math.min(1000, Math.max(250, Number(res.headers.get('retry-after')) * 1000 || 500));
        await new Promise((r) => setTimeout(r, wait));
      }
      // Only "no such card" is remembered: a busy or failing Scryfall is asked again next time (the deck grid asks for
      // dozens of covers at once, and a remembered failure left them blank until a restart).
      if (res.status === 404) { misses.add(clean.toLowerCase()); return null; }
      if (!res.ok || !String(res.headers.get('content-type') || '').startsWith('image/')) return null;
      fs.mkdirSync(ART_DIR(), { recursive: true });
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      return file;
    } catch {
      return null;
    } finally {
      await new Promise((r) => setTimeout(r, 120));
    }
  });
  queue = job.catch(() => null);
  return job;
}

const infoMisses = new Set();
const infoFileFor = (name) => path.join(ART_DIR(), `${createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 20)}.json`);

function summarizeCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw.card_faces) && raw.card_faces.length) {
    const f0 = raw.card_faces[0];
    const f1 = raw.card_faces[1];
    return {
      name: raw.name || f0.name || '',
      mana_cost: f0.mana_cost || raw.mana_cost || '',
      type_line: raw.type_line || f0.type_line || '',
      oracle_text: [f0.oracle_text, f1?.oracle_text].filter(Boolean).join('\n—\n'),
      power: f0.power ?? raw.power ?? null,
      toughness: f0.toughness ?? raw.toughness ?? null,
    };
  }
  return {
    name: raw.name || '',
    mana_cost: raw.mana_cost || '',
    type_line: raw.type_line || '',
    oracle_text: raw.oracle_text || '',
    power: raw.power ?? null,
    toughness: raw.toughness ?? null,
  };
}

/** A catalog entry in the shape the Table's hover reads. */
function fromCatalog(c) {
  const [power, toughness] = c.pt ? c.pt.split('/') : [null, null];
  return { name: c.name, mana_cost: c.cost, type_line: c.type, oracle_text: c.text.replaceAll(' // ', '\n—\n'), power, toughness };
}

/** Card text for the hover: the local catalog when it's built (2026-12-13, D-023), else Scryfall, fetched once and kept. */
export async function cardInfo(name, { fetchImpl = fetch, catalog = loadCatalog } = {}) {
  const clean = String(name || '').trim().slice(0, 141);
  if (!clean) return null;
  const known = cardByName(catalog(), clean);
  if (known) return fromCatalog(known);
  if (infoMisses.has(clean.toLowerCase())) return null;
  const file = infoFileFor(clean);
  if (fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* re-fetch */ }
  }
  const job = queue.then(async () => {
    if (fs.existsSync(file)) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* re-fetch */ }
    }
    try {
      const url = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(clean)}`;
      const res = await fetchImpl(url, { headers: { 'User-Agent': 'MagicSteve/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) { infoMisses.add(clean.toLowerCase()); return null; }
      const raw = await res.json();
      const card = summarizeCard(raw);
      if (!card) { infoMisses.add(clean.toLowerCase()); return null; }
      fs.mkdirSync(ART_DIR(), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(card));
      return card;
    } catch {
      return null;
    } finally {
      await new Promise((r) => setTimeout(r, 120));
    }
  });
  queue = job.catch(() => null);
  return job;
}
