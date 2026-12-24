// Builds the Laboratory's harness report off the main thread: a few seconds of reading game folders would otherwise
// hold up a live game's bridge calls (2026-12-23, step C).
import { parentPort, workerData } from 'node:worker_threads';
import { labReport } from './harness-lab.mjs';

try {
  parentPort.postMessage({ ok: true, report: labReport(workerData.query ?? {}) });
} catch (error) {
  parentPort.postMessage({ ok: false, error: error.message });
}
