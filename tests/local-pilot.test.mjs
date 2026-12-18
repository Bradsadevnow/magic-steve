// Setup's pilot is just Local or OpenAI (2026-12-18); the local model is picked on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultLocalModel } from '../server/llm.mjs';

test('the local pilot is the configured model, else the only model, else the only Gemma', () => {
  const g12 = 'lmstudio-community/gemma-4-12B-it-GGUF';
  assert.equal(defaultLocalModel([g12, 'x/gemma-4-E4B-it-GGUF'], 'gemma-4-E4B-it-GGUF'), 'x/gemma-4-E4B-it-GGUF');
  assert.equal(defaultLocalModel([g12], 'gemma-4-E4B-it-GGUF'), g12);
  assert.equal(defaultLocalModel([g12, 'qwen/qwen3-8b'], 'gemma-4-E4B-it-GGUF'), g12);
  assert.equal(defaultLocalModel([g12, 'x/gemma-3-4b'], 'gemma-4-E4B-it-GGUF'), null, 'two Gemmas and neither configured: no guess');
  assert.equal(defaultLocalModel([], 'anything'), null);
});
