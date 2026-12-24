import test from 'node:test';
import assert from 'node:assert/strict';
import { actionLines, ActionVoice } from '../public/js/action-voice.js';

test('speech reads confirmed history and excludes draws, opponent moves and hidden cards', () => {
  assert.deepEqual(actionLines('Turn 1:\n    - Steve drew Secret Card\n    - Steve played Bloodstained Mire\n - Mage cast Lightning Bolt\n - Steve cast Ornithopter'), ['Playing Bloodstained Mire', 'Casting Ornithopter']);
  assert.deepEqual(actionLines('Steve taps Mountain\nSteve adds {R}\nSteve wins the game'), ['I won!']);
});
test('opening a game establishes a cursor, new history speaks once, muted and replay updates are skipped', () => {
  const voice = Object.create(ActionVoice.prototype), said = [];
  Object.assign(voice, {game:null,cursor:0,enabled:true,select:{ownerDocument:{hidden:false}},stop(){},say(s){said.push(s)}});
  const state = (n,text,id='a') => ({active:true,game:{id},speechHistory:[{n,text}]});
  voice.update(state(1,'Steve played Mountain'));
  assert.equal(said.length,0);
  voice.update(state(2,' - Steve cast Lightning Bolt'));
  voice.update(state(2,' - Steve cast Lightning Bolt'));
  assert.deepEqual(said,['Casting Lightning Bolt']);
  voice.update(state(3,'Steve played Island'),{replay:true});
  voice.enabled=false; voice.update(state(4,'Steve cast Ponder'));
  voice.enabled=true; voice.update(state(4,'Steve cast Ponder'));
  voice.update(state(1,'Steve played Swamp','b'));
  assert.equal(said.length,1);
});
test('each history update bounds narration to three short public actions', () => {
  assert.equal(actionLines(Array(20).fill('Steve played Mountain').join('\n')).length,3);
  assert.deepEqual(actionLines('Steve cast '+ 'x'.repeat(300)),[]);
});

test('the evidence callback publishes only new confirmed history', async () => {
  const { createEvidence } = await import('../server/magic/play.mjs');
  const seen = [];
  let cursor = 1;
  let history = 'Turn 1:\n - Steve played Mountain\n';
  const bridge = { async call(tool) { return tool === 'get_game_history' ? { history, cursor } : { log: '', cursor: 1 }; } };
  const evidence = createEvidence(bridge, { events(){}, appendLog(){} }, { onHistory: s => seen.push(s) });
  await evidence.pull(1);
  await evidence.pull(2);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /Steve played Mountain/);
  cursor = 2;
  history = ' - Steve cast Lightning Bolt\n';
  await evidence.pull(3);
  assert.equal(seen.length, 2);
});

test('speech queues stay bounded and mute cancels pending speech', () => {
  const voice = Object.create(ActionVoice.prototype);
  let cancelled = 0;
  const timers = new Map();
  const platform = { SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    setTimeout(fn) { const n=timers.size+1; timers.set(n,fn); return n; }, clearTimeout(n) { timers.delete(n); } };
  Object.assign(voice, { platform, voices:[{voiceURI:'windows'}], select:{value:'windows'}, volume:{value:'0.5'}, generation:0,queue:[],
    synth:{speak(){},cancel(){cancelled++;}} });
  for(let i=0;i<10;i++) voice.say('Playing Mountain');
  assert.equal(voice.queue.length,2);
  voice.stop();
  assert.equal(voice.queue.length,0);
  assert.equal(timers.size,0);
  assert.equal(cancelled,1);
});
