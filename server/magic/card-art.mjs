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

const tokenBaseName = (name) => {
  const m = /^(.+?)\s+token$/iu.exec(String(name || '').trim());
  return m ? m[1].trim() : null;
};

// Token faces used to share a name-only cache entry with the first face returned by Scryfall.
const assetKey = name => tokenBaseName(name) ? `token-face-v2:${name}` : name;

async function fetchWithRetry(url, { fetchImpl, accept }) {
  // Scryfall says "slow down" with 429: wait as it asks (a second at most) and try again, twice at most.
  for (let tries = 0; ; tries++) {
    const res = await fetchImpl(url, { headers: { 'User-Agent': 'MagicSteve/1.0', Accept: accept }, signal: AbortSignal.timeout(15000) });
    if (res.status !== 429 || tries === 2) return res;
    const wait = Math.min(1000, Math.max(250, Number(res.headers.get('retry-after')) * 1000 || 500));
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function searchTokenCard(baseName, fetchImpl) {
  const query = `!"${baseName}" is:token`;
  const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(query)}&unique=art`;
  const res = await fetchWithRetry(url, { fetchImpl, accept: 'application/json' });
  if (res.status === 404) return { missing: true, card: null };
  if (!res.ok) return { missing: false, card: null };
  const body = await res.json();
  const list = Array.isArray(body?.data) ? body.data : [];
  // An exact name search can return a double-sided token with the matching face on its back.
  const name = baseName.toLowerCase();
  const faces = list.flatMap(c => c?.card_faces?.length ? c.card_faces : [c])
    .filter(face => String(face?.name ?? '').trim().toLowerCase() === name);
  const card = faces.find(face => face.image_uris?.art_crop) ?? faces[0] ?? null;
  return { missing: !card, card };
}

/** Returns the art's file path, fetching it once if needed, or null when there is none. */
export async function cardArt(name, { fetchImpl = fetch } = {}) {
  const clean = String(name || '').trim().slice(0, 141);
  if (!clean || misses.has(clean.toLowerCase())) return null;
  const file = fileFor(assetKey(clean));
  if (fs.existsSync(file)) return file;
  const job = queue.then(async () => {
    if (fs.existsSync(file)) return file;
    try {
      const token = tokenBaseName(clean);
      let res;
      if (token) {
        const found = await searchTokenCard(token, fetchImpl);
        if (found.missing) { misses.add(clean.toLowerCase()); return null; }
        const artUrl = found.card?.image_uris?.art_crop;
        if (!artUrl) { misses.add(clean.toLowerCase()); return null; }
        res = await fetchWithRetry(artUrl, { fetchImpl, accept: 'image/*' });
      } else {
        const url = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(clean)}&format=image&version=art_crop`;
        res = await fetchWithRetry(url, { fetchImpl, accept: 'image/*' });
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
  const file = infoFileFor(assetKey(clean));
  if (fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* re-fetch */ }
  }
  const job = queue.then(async () => {
    if (fs.existsSync(file)) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* re-fetch */ }
    }
    try {
      const token = tokenBaseName(clean);
      let raw;
      if (token) {
        const found = await searchTokenCard(token, fetchImpl);
        if (found.missing) { infoMisses.add(clean.toLowerCase()); return null; }
        raw = found.card;
      } else {
        const url = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(clean)}`;
        const res = await fetchWithRetry(url, { fetchImpl, accept: 'application/json' });
        if (!res.ok) { infoMisses.add(clean.toLowerCase()); return null; }
        raw = await res.json();
      }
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
