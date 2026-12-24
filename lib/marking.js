// Pure marking logic. The model reads the handwriting and explains errors, but
// right/wrong is decided here by comparing strings, so the model can't quietly
// pass a mistake or invent one.

import { typeOf } from '../public/shared.js';

const PUNCT = /^[.,;:!?…«»"()–—]+$/;

export const norm = (s) =>
  String(s ?? '').normalize('NFC').replace(/[’‘ʼ]/g, "'").replace(/[‐‑]/g, '-').replace(/\s+/g, ' ').trim();

const fold = (s) => norm(s).toLocaleLowerCase('fr');
const stripAccents = (s) =>
  fold(s).normalize('NFD').replace(/\p{M}/gu, '').replace(/œ/g, 'oe').replace(/æ/g, 'ae');

/** Split a passage into words and punctuation marks, in order. */
export function tokenize(passage) {
  const parts = norm(passage).match(/\.{3}|[.,;:!?…«»"()–—]|[^\s.,;:!?…«»"()–—]+/g) || [];
  return parts.map((text, index) => ({ index, text, punct: PUNCT.test(text) }));
}

export const countWords = (passage) => tokenize(passage).filter((t) => !t.punct).length;

function classify(token, item) {
  const written = norm(item.written);
  if (item.type === 'unclear') return 'unclear';
  if (!written) return 'missing';
  // Capitals aren't one of the marked error types, and C/c, S/s etc. look the
  // same by hand, so case is ignored.
  if (fold(written) === fold(token.text)) return 'correct';
  if (token.punct) return 'punctuation';
  if (['agreement', 'homophone', 'verb'].includes(item.type)) return item.type;
  return stripAccents(written) === stripAccents(token.text) ? 'accent' : 'spelling';
}

const FALLBACK_REASON = {
  accent: 'Check the accents',
  agreement: 'Check the agreement',
  homophone: 'Sounds the same, but a different word',
  verb: 'Check the verb ending',
  spelling: 'Spelling error',
  missing: 'Word left out',
  extra: 'Word not in the passage',
  punctuation: 'Different punctuation',
  unclear: 'Couldn’t read this word',
};

function cleanBox(box, size) {
  if (!box) return null;
  const x = [box.x1, box.x2].map((v) => Math.min(Math.max(Number(v) || 0, 0), size.width)).sort((a, b) => a - b);
  const y = [box.y1, box.y2].map((v) => Math.min(Math.max(Number(v) || 0, 0), size.height)).sort((a, b) => a - b);
  if (x[1] - x[0] < 1 || y[1] - y[0] < 1) return null;
  return { x1: x[0], y1: y[0], x2: x[1], y2: y[1] };
}

/** Words only. Unclear words are left out: they're the app's failure. */
export function scoreOf(marks) {
  const words = marks.filter((m) => m.expected && !m.punct);
  const scored = words.filter((m) => typeOf(m) !== 'unclear');
  const correct = scored.filter((m) => typeOf(m) === 'correct').length;
  return {
    correct, total: scored.length, unclear: words.length - scored.length,
    percent: scored.length ? Math.round((100 * correct) / scored.length) : null,
  };
}

/** Token index -> { meaning, base?, baseMeaning? } in English, for words only. */
function readMeanings(tokens, meanings) {
  const byIndex = new Map();
  for (const m of meanings) {
    const token = tokens[m.index];
    const meaning = norm(m.meaning);
    if (!token || token.punct || !meaning) continue;
    const base = norm(m.base);
    byIndex.set(m.index, base && fold(base) !== fold(token.text)
      ? { meaning, base, baseMeaning: norm(m.base_meaning) } : { meaning });
  }
  return byIndex;
}

/** Combine the model's reading with the passage into the final marks and score. */
export function reconcile(tokens, items, size, meanings = []) {
  const meaningOf = readMeanings(tokens, meanings);
  const byIndex = new Map();
  const extrasAfter = new Map(); // token index -> extra words that follow it
  let last = -1;

  for (const item of items) {
    const known = Number.isInteger(item.index) && item.index >= 0 && item.index < tokens.length;
    if (known && !byIndex.has(item.index)) {
      byIndex.set(item.index, item);
      last = item.index;
    } else if (norm(item.written) || item.type === 'unclear') {
      if (!extrasAfter.has(last)) extrasAfter.set(last, []);
      extrasAfter.get(last).push(item);
    }
  }

  const marks = [];
  const addExtras = (index) => {
    for (const item of extrasAfter.get(index) || []) {
      const type = item.type === 'unclear' ? 'unclear' : 'extra';
      const written = norm(item.written);
      marks.push({
        type, written, expected: '', punct: PUNCT.test(written),
        reason: (item.type === type && item.reason) || FALLBACK_REASON[type],
        box: cleanBox(item.box, size),
      });
    }
  };

  addExtras(-1);
  for (const token of tokens) {
    // If the model skipped a word entirely, say so rather than blame the writer.
    const item = byIndex.get(token.index) || { type: 'unclear', written: '', box: null };
    const type = classify(token, item);
    let reason = '';
    if (type === 'missing' && token.punct) reason = 'Punctuation left out';
    else if (type !== 'correct') reason = (item.type === type && item.reason) || FALLBACK_REASON[type];
    marks.push({
      type, written: norm(item.written), expected: token.text, punct: token.punct, reason,
      box: type === 'missing' ? null : cleanBox(item.box, size),
      ...meaningOf.get(token.index),
    });
    addExtras(token.index);
  }

  return { marks, score: scoreOf(marks) };
}
