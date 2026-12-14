import test from 'node:test';
import assert from 'node:assert/strict';
import { renderChatMarkdown } from '../public/js/chat-markdown.js';

// A tiny page: elements with tag, children and text, and no innerHTML at all.
class Node {
  constructor(tag, text = '') { this.tag = tag; this.children = []; this.text = text; this.attrs = {}; this.className = ''; }
  append(...nodes) { this.children.push(...nodes); }
  get lastChild() { return this.children.at(-1) ?? null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  set textContent(v) { this.children = [new Node('#text', String(v))]; }
  get textContent() { return this.tag === '#text' ? this.text : this.children.map(c => c.textContent).join(''); }
}
const document = { createElement: tag => new Node(tag), createTextNode: text => new Node('#text', text) };
const shape = n => n.tag === '#text' ? n.text : { [n.tag]: n.children.map(shape) };

test('a Brew reply renders headings, nested lists, bold and code as elements', () => {
  const reply = [
    '## Mulligans',
    'Keep **two lands** and a *mana Elf*.',
    '',
    '1.  **Turn 1:** Play `Elvish Mystic`.',
    '    *   Hold **Lathril** for turn 4.',
    '2.  **Turn 2:** Add a lord.',
    '---',
    'Last line.',
  ].join('\n');
  const root = renderChatMarkdown(document, reply, 'workshop-line--steve chat-md');
  assert.equal(root.className, 'workshop-line--steve chat-md');
  assert.deepEqual(root.children.map(shape), [
    { h4: ['Mulligans'] },
    { p: ['Keep ', { strong: ['two lands'] }, ' and a ', { em: ['mana Elf'] }, '.'] },
    { ol: [
      { li: [{ strong: ['Turn 1:'] }, ' Play ', { code: ['Elvish Mystic'] }, '.', { ul: [{ li: ['Hold ', { strong: ['Lathril'] }, ' for turn 4.'] }] }] },
      { li: [{ strong: ['Turn 2:'] }, ' Add a lord.'] },
    ] },
    { hr: [] },
    { p: ['Last line.'] },
  ]);
});

test('markup in a reply is text, never HTML, and unmatched markers stay as written', () => {
  const root = renderChatMarkdown(document, 'Try <img src=x onerror=alert(1)> and 2 * 3 * 4, or a lone ** here.');
  assert.deepEqual(root.children.map(shape), [{ p: ['Try <img src=x onerror=alert(1)> and 2 * 3 * 4, or a lone ** here.'] }]);
  assert.equal(renderChatMarkdown(document, '').children.length, 0);
});
