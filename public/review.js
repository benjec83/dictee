// Draws the marks on the handwriting.
import { bounds } from './ink.js';
import { typeOf } from './shared.js';

export const TYPES = {
  correct: { label: 'Correct', color: '#2e8b45' },
  accent: { label: 'Accent', color: '#e09a00' },
  agreement: { label: 'Agreement', color: '#8544b5' },
  homophone: { label: 'Homophone', color: '#2869d8' },
  verb: { label: 'Verb form', color: '#0f9090' },
  spelling: { label: 'Spelling', color: '#d0342c' },
  missing: { label: 'Missing word', color: '#d0342c' },
  extra: { label: 'Extra word', color: '#6b4a3a' },
  punctuation: { label: 'Punctuation', color: '#80868f' },
  unclear: { label: 'Unclear', color: '#4a4f57' },
  ignored: { label: 'Ignored', color: '#b4b8be' },
};

/**
 * The model's boxes are approximate. Give each stroke to the word box that best
 * contains it, then shrink each box to its own strokes so marks sit on the ink.
 */
export function attachStrokes(marks, strokes) {
  const owned = marks.map(() => []);
  for (const s of strokes) {
    const b = bounds([s]);
    const cx = (b.x1 + b.x2) / 2, cy = (b.y1 + b.y2) / 2;
    let best = -1, bestDistance = 25; // ignore strokes further than this from any word
    marks.forEach(({ box }, i) => {
      if (!box) return;
      const out = Math.hypot(Math.max(box.x1 - cx, 0, cx - box.x2), Math.max(box.y1 - cy, 0, cy - box.y2));
      // Inside several boxes: prefer the one whose centre is relatively nearest.
      const inner = Math.abs(cx - (box.x1 + box.x2) / 2) / (box.x2 - box.x1 + 1);
      const d = out + Math.min(inner, 1);
      if (d < bestDistance) { best = i; bestDistance = d; }
    });
    if (best >= 0) owned[best].push(s);
  }
  return marks.map((m, i) => (owned[i].length ? { ...m, box: bounds(owned[i]) } : m));
}

/** Where to put the caret for a missing word: between its neighbours. */
function caretFor(marks, i) {
  let run = 0; // several missing words in a row sit side by side
  let prev = i - 1;
  while (prev >= 0 && !marks[prev].box) { if (typeOf(marks[prev]) === 'missing') run++; prev--; }
  const before = marks[prev]?.box;
  const after = marks.slice(i + 1).find((m) => m.box)?.box;
  const shift = run * 16;
  if (before) {
    const sameLine = after && after.x1 > before.x2 - 5 && after.y1 < before.y2;
    const gap = sameLine ? (after.x1 - before.x2) / 2 : 14;
    return { x: before.x2 + gap + shift, y: before.y2 };
  }
  return after ? { x: after.x1 - 14 + shift, y: after.y2 } : null;
}

export function drawMarks(ctx, marks, selected, styleKey) {
  ctx.lineCap = ctx.lineJoin = 'round';
  marks.forEach((m, i) => {
    const { color } = TYPES[styleKey(m)];
    const type = typeOf(m);
    m.caret = null;
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 4;
    if (type === 'missing') {
      const c = m.caret = caretFor(marks, i);
      if (!c) return;
      ctx.lineWidth = i === selected ? 6 : 4;
      ctx.beginPath();
      ctx.moveTo(c.x - 9, c.y + 20);
      ctx.lineTo(c.x, c.y + 4);
      ctx.lineTo(c.x + 9, c.y + 20);
      ctx.stroke();
      return;
    }
    if (!m.box) return;
    const { x1, y1, x2, y2 } = m.box;
    if (i === selected) {
      ctx.globalAlpha = 0.14;
      ctx.fillRect(x1 - 6, y1 - 6, x2 - x1 + 12, y2 - y1 + 18);
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    if (type === 'unclear') {
      ctx.lineWidth = 2.5;
      ctx.setLineDash([1, 7]);
      ctx.strokeRect(x1 - 6, y1 - 6, x2 - x1 + 12, y2 - y1 + 12);
      ctx.setLineDash([]);
    } else if (type === 'extra' || type === 'ignored') {
      ctx.moveTo(x1 - 4, (y1 + y2) / 2);
      ctx.lineTo(x2 + 4, (y1 + y2) / 2);
      ctx.stroke();
    } else {
      ctx.moveTo(x1, y2 + 8);
      ctx.lineTo(Math.max(x2, x1 + 6), y2 + 8);
      ctx.stroke();
    }
  });
}

export function markAt(marks, { x, y }) {
  let best = -1, bestDistance = 28;
  marks.forEach((m, i) => {
    const b = m.box || (m.caret && { x1: m.caret.x - 9, x2: m.caret.x + 9, y1: m.caret.y, y2: m.caret.y + 20 });
    if (!b) return;
    const d = Math.hypot(Math.max(b.x1 - x, 0, x - b.x2), Math.max(b.y1 - y, 0, y - b.y2));
    if (d < bestDistance) { best = i; bestDistance = d; }
  });
  return best;
}
