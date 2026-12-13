/**
 * Card art for the Table, fetched from Scryfall the first time a card shows up and kept under
 * data/magic/art/ (Brad, 2026-12-13). Only the card's name is sent. Requests go one at a time with a
 * pause between them, as Scryfall asks, and a card Scryfall can't find is not asked about again until
 * the server restarts. Art is a UI concern only: Steve never sees it.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../memory.mjs';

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
      const res = await fetchImpl(url, { headers: { 'User-Agent': 'MagicSteve/1.0', Accept: 'image/*' }, signal: AbortSignal.timeout(15000) });
      if (!res.ok || !String(res.headers.get('content-type') || '').startsWith('image/')) { misses.add(clean.toLowerCase()); return null; }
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
