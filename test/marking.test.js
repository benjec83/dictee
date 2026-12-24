import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, countWords, reconcile, align, mergeFix } from '../lib/marking.js';
import { toFix } from '../public/shared.js';

const size = { width: 1000, height: 200 };
const box = { x1: 10, y1: 10, x2: 60, y2: 40 };
const item = (index, written, type = 'correct', reason = '') => ({ index, written, type, reason, box: written ? box : null });
const mark1 = (passage, it) => reconcile(tokenize(passage), [it], size).marks[0];

test('tokenize separates punctuation but keeps elisions and hyphens', () => {
  assert.deepEqual(tokenize('J’ai vu l’école, est-ce vrai ?').map((t) => t.text),
    ["J'ai", 'vu', "l'école", ',', 'est-ce', 'vrai', '?']);
  assert.equal(countWords('J’ai vu l’école, est-ce vrai ?'), 5);
});

test('a mistake the model calls correct is still caught', () => {
  assert.equal(mark1('école', item(0, 'ecole')).type, 'accent');
  assert.equal(mark1('appeler', item(0, 'apeller')).type, 'spelling');
});

test('a correct word the model calls wrong is correct', () => {
  const m = mark1('école', item(0, 'École', 'accent', 'nope'));
  assert.equal(m.type, 'correct');
  assert.equal(m.reason, '');
});

test('decomposed accents and curly apostrophes match', () => {
  assert.equal(mark1("l'été", item(0, 'l’e\u0301te\u0301')).type, 'correct');
});

test('grammar types are kept; accent/spelling are decided by comparison', () => {
  assert.equal(mark1('à', item(0, 'a', 'homophone', 'r')).type, 'homophone');
  assert.equal(mark1('mangées', item(0, 'mangé', 'agreement', 'r')).reason, 'r');
  assert.equal(mark1('mère', item(0, 'mére', 'spelling')).type, 'accent');
  assert.equal(mark1('maison', item(0, 'maizon', 'accent')).type, 'spelling');
});

test('missing, extra, duplicate and unclear', () => {
  const r = reconcile(tokenize('Il ne mange pas.'), [
    item(0, 'Il'), item(1, '', 'missing'), item(2, 'mange'), item(2, 'mange'), item(null, 'de', 'extra', 'r'),
    { ...item(3, 'p?s', 'unclear') }, item(4, ',', 'punctuation'),
  ], size);
  assert.deepEqual(r.marks.map((m) => m.type), ['correct', 'missing', 'correct', 'extra', 'extra', 'unclear', 'punctuation']);
  assert.deepEqual(r.score, { correct: 2, total: 3, unclear: 1, percent: 67 });
});

test('a token the model skipped is unclear, not the writer’s mistake', () => {
  const r = reconcile(tokenize('Il mange'), [item(0, 'Il')], size);
  assert.equal(r.marks[1].type, 'unclear');
});

test('boxes are clamped to the image', () => {
  const m = mark1('Il', { ...item(0, 'Il'), box: { x1: 990, y1: -5, x2: 1200, y2: 50 } });
  assert.deepEqual(m.box, { x1: 990, y1: 0, x2: 1000, y2: 50 });
});

test('meanings attach to words, and bad ones are ignored', () => {
  const tokens = tokenize('Ils prenaient le train.');
  const items = tokens.map((t) => ({ index: t.index, written: t.text, type: 'correct', reason: '', box: null }));
  const { marks } = reconcile(tokens, items, { width: 10, height: 10 }, [
    { index: 1, meaning: 'were taking', base: 'prendre', base_meaning: 'to take' },
    { index: 2, meaning: 'the', base: 'Le', base_meaning: 'the' },
    { index: 3, meaning: ' ', base: '', base_meaning: '' },
    { index: 4, meaning: 'full stop', base: '', base_meaning: '' },
    { index: 99, meaning: 'nothing', base: '', base_meaning: '' },
  ]);
  assert.equal(marks[1].meaning, 'were taking');
  assert.equal(marks[1].base, 'prendre');
  assert.equal(marks[1].baseMeaning, 'to take');
  assert.equal(marks[2].meaning, 'the');
  assert.equal('base' in marks[2], false);
  assert.deepEqual([0, 3, 4].map((i) => 'meaning' in marks[i]), [false, false, false]);
});

const typed = (passage, text) => {
  const tokens = tokenize(passage);
  return reconcile(tokens, align(tokens, text), {}).marks.map((m) => `${m.written}>${m.expected}:${m.type}`);
};

test('a typed answer lines up with the passage', () => {
  const p = "Les enfants ont mangé des pommes à l'école.";
  assert.ok(typed(p, "les enfants ont mangé des pommes à l’école .").every((m) => m.endsWith(':correct')));
  assert.deepEqual(typed(p, 'Les enfants on mangé pomme a lecole').slice(2), [
    'on>ont:spelling', 'mangé>mangé:correct', '>des:missing', 'pomme>pommes:spelling', 'a>à:accent',
    "lecole>l'école:spelling", '>.:missing',
  ]);
  assert.deepEqual(typed('Il dort.', 'Il ne dort pas.'), [
    'Il>Il:correct', 'ne>:extra', 'dort>dort:correct', 'pas>:extra', '.>.:correct',
  ]);
  assert.equal(typed('Il dort.', '').filter((m) => m.endsWith(':missing')).length, 3);
});

test('typed: a wrong word is one mistake, and a split word stays together', () => {
  assert.deepEqual(typed('Il a un chat', 'Il a ou chat')[2], 'ou>un:spelling');
  assert.deepEqual(typed("Aujourd'hui il dort", 'Aujourd hui il dort')[0], "Aujourd hui>Aujourd'hui:spelling");
  assert.deepEqual(typed('Attends…', 'attends...').map((m) => m.split(':')[1]), ['correct', 'correct']);
});

test('Fix step: keeps the first explanation, and notices a new mistake', () => {
  const words = [
    { expected: 'ont', written: 'on', type: 'homophone', reason: 'verb avoir', meaning: 'have', punct: false },
    { expected: 'des', written: '', type: 'missing', reason: 'left out', meaning: 'some', punct: false },
    { expected: 'pommes', written: 'pomme', type: 'agreement', reason: 'plural', punct: false },
  ];
  const fix = (text) => {
    const tokens = words.map((m, index) => ({ index, text: m.expected, punct: false }));
    return mergeFix(words, reconcile(tokens, align(tokens, text), {}).marks);
  };
  assert.deepEqual(fix('ont, des, pommes.').map((m) => m.type), ['correct', 'correct', 'correct']);
  const r = fix('on de pomes');
  assert.deepEqual(r.map((m) => m.type), ['homophone', 'spelling', 'spelling']);
  assert.deepEqual(r.map((m) => m.reason), ['verb avoir', 'Spelling error', 'plural']);
  assert.equal(r[0].meaning, 'have');
  assert.deepEqual(toFix([{ ...words[0] }, { ...words[1], fixed: true }, { ...words[2], override: true }, { expected: '.', punct: true, type: 'missing' }]), [0]);
});
