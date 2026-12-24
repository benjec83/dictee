import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, matches } from '../lib/json.js';
import { boxesFit, chunksFit } from '../lib/ai.js';

test('finds and checks JSON in a chatty reply', () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a": [1]}\n```\nDone.'), { a: [1] });
  assert.throws(() => extractJson('no'));
  const schema = { type: 'object', required: ['a'], properties: { a: { type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'null' }] } }, b: { type: 'string', enum: ['x'] } } };
  assert.ok(matches(schema, { a: [1, null], extra: true }));
  assert.ok(matches(schema, { a: [], b: 'x' }));
  for (const bad of [null, [], {}, { a: 'x' }, { a: ['1'] }, { a: [], b: 'y' }]) assert.equal(matches(schema, bad), false);
});

test('boxes are only used when they sit on the ink', () => {
  const strokes = [0, 100, 200].map((x) => ({ pts: [[x + 10, 10, 1], [x + 60, 30, 1]] }));
  const shot = { x: 0, y: 0, scale: 2 };
  const at = (dx) => [0, 100, 200].map((x) => ({ box: { x1: (x + 10 + dx) * 2, x2: (x + 60 + dx) * 2, y1: 20, y2: 60 } }));
  assert.equal(boxesFit(at(0), strokes, shot), true);
  assert.equal(boxesFit(at(300), strokes, shot), false);
  assert.equal(boxesFit([{ box: null }], strokes, shot), false);
});

test('chunks must be about the size asked for', () => {
  assert.ok(chunksFit([3, 2, 2], 'small'));
  assert.ok(chunksFit([4, 2], 'small')); // one over is fine
  assert.equal(chunksFit([5, 3], 'small'), false);
  assert.ok(chunksFit([7], 'large'));
  assert.ok(chunksFit([9, 8], 'large'));
  assert.equal(chunksFit([4, 4, 5, 4], 'large'), false);
});
