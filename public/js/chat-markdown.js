// Steve's chat replies as light markdown (2026-12-14): headings, bullet and numbered lists (nested by indent),
// paragraphs, **bold**, *italic*, `code` and rules. It builds elements and sets only textContent, so nothing he
// writes is ever read as HTML. Anything it doesn't recognise stays plain text. With a card matcher and a chip maker
// (options.cards), names of known cards in plain text become chips (2026-12-14); code spans stay as written.

const HEADING = /^(#{1,6})\s+(.*)$/u;
const BULLET = /^(\s*)[-*•+]\s+(.*)$/u;
const NUMBERED = /^(\s*)(\d{1,3})[.)]\s+(.*)$/u;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u;
const INLINE = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|`[^`\n]+?`|\*[^*\s][^*\n]*?\*|_[^_\s][^_\n]*?_)/u;

/** Plain text, with any known card names turned into chips when options.cards is given. */
function appendText(document, parent, text, options) {
  const cards = options?.cards;
  const found = cards ? cards.matcher.find(text) : [];
  let at = 0;
  for (const mention of found) {
    if (mention.start > at) parent.append(document.createTextNode(text.slice(at, mention.start)));
    parent.append(cards.chip(mention.name, mention.text));
    at = mention.end;
  }
  if (at < text.length) parent.append(document.createTextNode(text.slice(at)));
}

/** Text with **bold**, *italic* and `code`, appended to a node. */
export function appendInline(document, parent, text, options = {}) {
  let rest = String(text ?? '');
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { appendText(document, parent, rest, options); break; }
    if (m.index) appendText(document, parent, rest.slice(0, m.index), options);
    const token = m[0];
    let node;
    if (token.startsWith('**') || token.startsWith('__')) {
      node = document.createElement('strong');
      appendInline(document, node, token.slice(2, -2), options);
    } else if (token.startsWith('`')) {
      node = document.createElement('code');
      node.textContent = token.slice(1, -1);
    } else {
      node = document.createElement('em');
      appendInline(document, node, token.slice(1, -1), options);
    }
    parent.append(node);
    rest = rest.slice(m.index + token.length);
  }
  return parent;
}

/** Replace common LaTeX arrows/symbols (including JSON-mangled `\r` in `\rightarrow`) with Unicode before splitting lines. */
function normalizeInlineMath(text) {
  return String(text ?? '')
    .replace(/\$(?:\\rightarrow|(?:[\r\n]+)?r?ightarrow)\$/giu, '→')
    .replace(/\$(?:\\)?to\$/gu, '→')
    .replace(/\$(?:\\)?leftarrow\$/giu, '←')
    .replace(/\$(?:\\)?(?:implies|Rightarrow)\$/gu, '⇒')
    .replace(/\$(?:\\)?times\$/giu, '×')
    .replace(/\$(?:\\)?approx\$/giu, '≈')
    .replace(/\$([+-]\d+\/[+-]\d+)\$/gu, '$1');
}

/** A reply as a <div class="chat-md"> of headings, lists and paragraphs. */
export function renderChatMarkdown(document, text, className = 'chat-md', options = {}) {
  const root = document.createElement('div');
  root.className = className;
  let paragraph = null;
  const lists = [];   // open lists, outermost first: { indent, kind, node }

  const closeParagraph = () => { paragraph = null; };
  const closeLists = () => { lists.length = 0; };
  const listFor = (indent, kind) => {
    while (lists.length && (indent < lists.at(-1).indent || (indent === lists.at(-1).indent && lists.at(-1).kind !== kind))) lists.pop();
    const top = lists.at(-1);
    if (top && top.indent === indent && top.kind === kind) return top.node;
    const node = document.createElement(kind);
    const holder = top?.node.lastChild ?? root;
    holder.append(node);
    lists.push({ indent, kind, node });
    return node;
  };

  for (const raw of normalizeInlineMath(text).replace(/\r\n?/gu, '\n').split('\n')) {
    if (!raw.trim()) { closeParagraph(); continue; }
    if (RULE.test(raw)) { closeParagraph(); closeLists(); root.append(document.createElement('hr')); continue; }
    const heading = HEADING.exec(raw.trim());
    if (heading) {
      closeParagraph(); closeLists();
      const node = document.createElement(heading[1].length <= 2 ? 'h4' : 'h5');
      appendInline(document, node, heading[2], options);
      root.append(node);
      continue;
    }
    const bullet = BULLET.exec(raw);
    const numbered = bullet ? null : NUMBERED.exec(raw);
    if (bullet || numbered) {
      closeParagraph();
      const indent = (bullet ?? numbered)[1].replace(/\t/gu, '    ').length;
      const list = listFor(indent, bullet ? 'ul' : 'ol');
      if (numbered && !list.children?.length && numbered[2] !== '1') list.setAttribute?.('start', numbered[2]);
      const item = document.createElement('li');
      appendInline(document, item, bullet ? bullet[2] : numbered[3], options);
      list.append(item);
      continue;
    }
    // A line indented under a list item continues that item.
    if (lists.length && /^\s+\S/u.test(raw) && !paragraph) {
      const item = lists.at(-1).node.lastChild;
      if (item) { item.append(document.createElement('br')); appendInline(document, item, raw.trim(), options); continue; }
    }
    closeLists();
    if (paragraph) paragraph.append(document.createElement('br'));
    else { paragraph = document.createElement('p'); root.append(paragraph); }
    appendInline(document, paragraph, raw.trim(), options);
  }
  return root;
}
