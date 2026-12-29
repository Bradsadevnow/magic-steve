// The chat box on the Play page: whose words are whose, what is new, and that nobody's words become page code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { talkHtml } from '../public/js/play-talk.js';

test('each line sits on its speaker’s side, with a divider for each game', () => {
  const html = talkHtml([{ n: 1, seat: 'guest', name: 'Codex', number: 1, text: 'glhf' }, { n: 2, seat: 'steve', name: 'Steve', number: 1, round: 4, text: 'nya' }, { n: 3, seat: 'guest', name: 'Codex', number: 2, text: 'again' }], 2);
  assert.equal(html.match(/gamecut/gu).length, 2);
  assert.match(html, /say guest"><p><small>Codex<\/small>glhf/u);
  assert.match(html, /say steve"><img[^>]*><p><small>Steve · round 4<\/small>nya/u);
  assert.match(html, /say guest new"><p><small>Codex<\/small>again/u);
});

test('words are shown, never run', () => {
  const html = talkHtml([{ n: 1, seat: 'guest', name: '<b>x', number: 1, text: '<img src=x onerror=alert(1)>' }]);
  assert.ok(!html.includes('<img src=x') && !html.includes('<b>x'));
  assert.match(html, /&lt;img src=x/u);
});
