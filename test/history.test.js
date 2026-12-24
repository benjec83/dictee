import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { History } from '../lib/history.js';
import { summarize } from '../lib/stats.js';
import { scoreOf } from '../lib/marking.js';

const m = (expected, type = 'correct', more = {}) => ({ expected, written: 'x', type, punct: false, reason: '', ...more });
const s = (tense, marks) => ({ id: 'i', date: 'd', level: 'A2', tense, text: 't', marks });

test('sessions survive a restart, and corrections are saved', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dictee-'));
  t.after(() => rm(dir, { recursive: true }));
  const a = new History(dir);
  await a.load();
  const id = await a.add({ ...s('présent', [m('école', 'accent'), m('Il')]), id: undefined, date: undefined, strokes: [{ pts: [[1, 2, 0.5]] }] });
  assert.ok(id);
  await Promise.all([a.setOverride(id, 0, true), a.setOverride(id, 1, true)]);
  assert.equal(await a.setOverride('../../etc/passwd', 0, true), null);

  await writeFile(path.join(dir, 'broken.json'), '{');
  const b = new History(dir);
  assert.equal(await b.load(), 1);
  const full = await b.get(id);
  assert.equal(full.marks[0].override, true);
  assert.equal(full.marks[1].override, undefined); // already correct
  assert.equal(full.strokes.length, 1);
  assert.equal(b.list()[0].strokes, undefined);
  assert.equal(scoreOf(full.marks).percent, 100);
  assert.equal((await readdir(dir)).filter((n) => n.endsWith('.tmp')).length, 0);
});

test('stats count errors by type, tense and word, honouring corrections', () => {
  const r = summarize([
    s('présent', [m('École', 'accent'), m('à', 'homophone'), m('.', 'missing', { punct: true })]),
    s('présent', [m('école', 'accent'), m('à', 'homophone', { override: true }), m('', 'extra', { override: true })]),
    s('imparfait', [m('école'), m('mangeait', 'unclear'), m('', 'extra')]),
  ]);
  assert.deepEqual(r.types.map((t) => [t.type, t.all]), [['accent', 2], ['homophone', 1], ['punctuation', 1], ['extra', 1]]);
  assert.deepEqual(r.tenses, [
    { tense: 'présent', sessions: 2, words: 4, correct: 1 },
    { tense: 'imparfait', sessions: 1, words: 1, correct: 1 },
  ]);
  assert.deepEqual(r.words, [{ word: 'école', missed: 2, seen: 3, rightSince: 1 }]);
  assert.deepEqual(r.readers, [{ ai: 'Claude', misread: 2, words: 6 }]);
  assert.equal(r.sessions[0].tense, 'imparfait'); // newest first
});

test('recent counts cover the last 10 sessions only', () => {
  const r = summarize(Array.from({ length: 12 }, () => s('présent', [m('à', 'homophone')])));
  assert.deepEqual(r.types, [{ type: 'homophone', all: 12, recent: 10 }]);
});
