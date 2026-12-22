import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './memory.mjs';

const MODEL = 'Xenova/all-MiniLM-L6-v2';
const CACHE = path.join(DATA_DIR, 'embedding-model');
export const EMBEDDING_VERSION = `${MODEL}:q8:mean:v1`;
/** Whether the model is on disk (data/embedding-model). Without it every embedding is null and recall matches words only. */
export const embeddingModelPresent = () => fs.existsSync(CACHE);
let extractor;

export async function embedMemoryText(text, { download = false } = {}) {
  if (!download && !fs.existsSync(CACHE)) return null;
  extractor ??= (async () => {
    const { env, pipeline } = await import('@huggingface/transformers');
    env.cacheDir = CACHE;
    env.allowRemoteModels = download;
    const result = await pipeline('feature-extraction', MODEL, {
      dtype: 'q8',
      device: 'cpu',
      session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
    });
    env.allowRemoteModels = false;
    return result;
  })().catch(error => {
    extractor = null;
    throw error;
  });
  try {
    const model = await extractor;
    const result = await model(text, { pooling: 'mean', normalize: true });
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
  } catch (error) {
    if (download) throw error;
    return null;
  }
}
