// Turns saved sessions into the numbers on the History screen.
import { scoreOf } from './marking.js';
import { typeOf } from '../public/shared.js';

const RECENT = 10;
const NOT_ERRORS = ['correct', 'ignored', 'unclear'];
const isWord = (m) => m.expected && !m.punct;

/** `sessions` is oldest first. */
export function summarize(sessions) {
  const types = {}; // type -> { all, recent }
  const tenses = {}; // tense -> { tense, sessions, words, correct }
  const words = new Map(); // word -> { word, missed, seen, rightSince }
  const readers = {}; // AI name -> { ai, misread, words }

  sessions.forEach((s, i) => {
    const isRecent = i >= sessions.length - RECENT;
    for (const m of s.marks) {
      // Typed answers aren't read from handwriting, so they say nothing about accuracy.
      const reader = s.input === 'keyboard' ? null
        : (readers[s.ai || 'Claude'] ??= { ai: s.ai || 'Claude', misread: 0, words: 0 });
      if (reader && isWord(m)) reader.words++;
      // An "unclear" the writer cleared up was a word the app admitted it couldn't read.
      if (reader && m.override && !m.punct && m.type !== 'unclear') reader.misread++;

      const type = typeOf(m);
      const wrong = !NOT_ERRORS.includes(type);
      if (wrong) {
        const key = m.punct ? 'punctuation' : type;
        types[key] ??= { type: key, all: 0, recent: 0 };
        types[key].all++;
        if (isRecent) types[key].recent++;
      }
      if (!isWord(m) || type === 'unclear') continue;
      const key = m.expected.toLocaleLowerCase('fr');
      if (!words.has(key)) words.set(key, { word: key, missed: 0, seen: 0, rightSince: 0 });
      const w = words.get(key);
      w.seen++;
      if (wrong) { w.missed++; w.rightSince = 0; } else if (w.missed) w.rightSince++;
    }
    const score = scoreOf(s.marks);
    const t = tenses[s.tense] ??= { tense: s.tense, sessions: 0, words: 0, correct: 0 };
    t.sessions++;
    t.words += score.total;
    t.correct += score.correct;
  });

  return {
    sessions: sessions.map((s) => ({
      id: s.id, date: s.date, level: s.level, tense: s.tense, text: s.text, input: s.input, score: scoreOf(s.marks),
    })).reverse(),
    recentCount: Math.min(RECENT, sessions.length),
    types: Object.values(types).sort((a, b) => b.all - a.all),
    tenses: Object.values(tenses).filter((t) => t.words)
      .sort((a, b) => a.correct / a.words - b.correct / b.words || b.words - a.words),
    words: [...words.values()].filter((w) => w.missed >= 2)
      .sort((a, b) => b.missed - a.missed || a.rightSince - b.rightSince).slice(0, 20),
    readers: Object.values(readers),
  };
}
