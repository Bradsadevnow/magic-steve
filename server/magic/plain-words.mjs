/**
 * Reading what a model wrote about the other players, in its own words (2027-01-01, Brad: nobody should have to adhere to a
 * specific format, and that goes for Craig too). Close is good enough, but only when it can mean one thing. Whatever could mean
 * two things is handed back with the reason, so nothing here ever guesses.
 *
 * Only the "deal" and "beef" fields of a reply come here. What is said out loud stays table talk, whatever it says.
 */
const words = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'").replace(/[^\p{L}\p{N}']+/gu, ' ').trim();
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const spot = name => new RegExp(`(?<![\\p{L}\\p{N}])@?${esc(name)}(?![\\p{L}\\p{N}])`, 'iu');

/** The names this text mentions. A longer name hides a shorter one inside it ("Claude Web" is not also "Claude"). */
export function mentioned(text, names) {
  let rest = String(text ?? ''); const found = [];
  for (const n of [...names].sort((a, b) => b.length - a.length)) if (spot(n).test(rest)) { found.push(n); rest = rest.replace(new RegExp(spot(n).source, 'giu'), ' '); }
  return names.filter(n => found.includes(n));
}
/** Whom a name field means: the exact name, or the only one in it. Null when it could be nobody or several. */
export function whoIs(text, names) {
  const plain = words(text), exact = names.find(n => words(n) === plain);
  if (!plain || exact) return exact ?? null;
  const all = mentioned(text, names);
  return all.length === 1 ? all[0] : null;
}

const YES = /^(?:yes|y|yep|yeah|yup|sure|ok|okay|deal|agreed?|accept(?:ed)?|i accept|i agree|shake(?: on it)?|i(?:'ll| will) take it|you(?:'ve| have) got a deal|yes please|yes deal|sure deal|ok deal|okay deal)$/u;
const NO = /^(?:no|n|nope|nah|no deal|no thanks|no thank you|declined?|i decline|reject(?:ed)?|refused?|i refuse|pass|not a chance)$/u;
const NOTHING = /^(?:|none|null|nothing|n a|na|undefined|false|no change|unchanged)$/u;
/** 'yes', 'no', or null for anything with terms, conditions or doubts in it. */
export const answerIn = text => (YES.test(words(text)) ? 'yes' : NO.test(words(text)) ? 'no' : null);
export const isNothing = value => value == null || value === false || (typeof value === 'string' && NOTHING.test(words(value))) || (typeof value === 'object' && Object.values(value).every(isNothing));

/** { who, answer, terms } from a deal field. Throws why it can't be read. */
export function readDeal(input, names) {
  const list = names.join(', ');
  if (input === true) return { who: null, answer: 'yes', terms: '' };
  if (Array.isArray(input)) { if (input.length !== 1) throw new Error('One deal at a time. Say which one.'); return readDeal(input[0], names); }
  if (typeof input === 'object') {
    const to = input.with ?? input.player ?? null, terms = [input.terms ?? input.answer ?? ''].flat().join('; ');
    if (isNothing(to)) return readDeal(terms, names);
    const who = whoIs(to, names);
    if (!who) throw new Error(`Say whom it is with: ${list}.`);
    return { who, answer: answerIn(terms) ?? (terms.trim() ? null : 'yes'), terms };
  }
  const text = String(input).trim(), found = mentioned(text, names), plain = answerIn(text);
  if (plain) return { who: null, answer: plain, terms: '' };
  // "yes, Brad" and "Brad: no" are answers. Everything else has to start with one name, like a line said to somebody.
  if (found.length === 1) {
    const answer = answerIn(text.replace(spot(found[0]), ' ').replace(/\b(?:to|with|from|for)\s*(?=[\s,.!:]*$)/iu, ' '));
    if (answer) return { who: found[0], answer, terms: '' };
  }
  const first = found.find(n => new RegExp(`^@?${esc(n)}\\s*[:,–—-]\\s*\\S`, 'iu').test(text));
  if (!first) throw new Error(`It wasn't clear. Answer an offer with "yes" or "no", or make one as "name: what each of you does". You can name ${list}.`);
  return { who: first, answer: null, terms: text.replace(new RegExp(`^@?${esc(first)}\\s*[:,–—-]\\s*`, 'iu'), '') };
}

const FEELS = {
  they_owe_me: /\b(?:owes? me|in my debt)\b/u,
  i_owe_them: /\b(?:i owe|you owe|we owe|owe (?:them|him|her)|in their debt)\b/u,
  squashed: /\b(?:squash(?:ed)?|forg[ia]ven?|over it|let (?:it|that) go|made up|buried the hatchet)\b/u,
  allies: /\b(?:all(?:y|ies|ied)|friends?|friendly|teammates?|partners?|trust)\b/u,
  beef: /\b(?:beef|pissed|mad|angry|furious|hates?|grudge|enem(?:y|ies)|hostile|revenge|payback|salty|annoyed|snake)\b/u,
  even: /\b(?:even|neutral|cool|fine|indifferent)\b/u,
};
/** Which stand these words mean, or null when they fit none, or more than one, or say what it is not. */
export function feelingIn(text) {
  const plain = words(String(text ?? '').replace(/_/gu, ' '));
  if (/\b(?:not|no|never|isn't|don't|without)\b/u.test(plain)) return null;
  const hits = Object.keys(FEELS).filter(k => FEELS[k].test(plain));
  return hits.length === 1 ? hits[0] : null;
}
/** A ledger field as entries: a list, one entry, or a line such as "Pissed at Codex: he hit me after our deal". */
export function readBeef(input, people) {
  return [input].flat().filter(e => !isNothing(e)).map(e => {
    if (typeof e !== 'string') return e;
    const cut = /^(.*?)(?::|,?\s+because\b|\s[–—-]\s)\s*(.+)$/su.exec(e), about = mentioned(cut ? cut[1] : e, people);
    return { player: about.length === 1 ? about[0] : '', stands: feelingIn(about.reduce((s, n) => s.replace(spot(n), ' '), cut ? cut[1] : e)) ?? '', why: cut ? cut[2] : e };
  });
}
