// Pen canvas. Strokes are kept in "page" units (CSS pixels at the time writing
// starts); rotating the iPad scales the page to fit, so writing is never lost.
// A stroke is { pts: [[x, y, pressure], ...] }.

const INK = '#1b2a4a';
const ERASER_RADIUS = 12;

export const bounds = (strokes) => {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const s of strokes) {
    for (const [x, y] of s.pts) {
      x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y);
    }
  }
  return { x1, y1, x2, y2 };
};

const width = (p) => 1.4 + 2.6 * p;

/** Draws one stroke from point `from` onwards. Curves run between midpoints. */
function drawStroke(ctx, { pts }, from = 0) {
  if (pts.length === 1 && from === 0) {
    const [x, y, p] = pts[0];
    ctx.beginPath();
    ctx.arc(x, y, width(p) * 0.6, 0, 7);
    ctx.fill();
  }
  for (let i = Math.max(from, 1); i < pts.length; i++) {
    const [ax, ay] = pts[Math.max(i - 2, 0)], [bx, by, p] = pts[i - 1], [cx, cy] = pts[i];
    ctx.lineWidth = width(p);
    ctx.beginPath();
    if (i === 1) ctx.moveTo(bx, by); else ctx.moveTo((ax + bx) / 2, (ay + by) / 2);
    ctx.quadraticCurveTo(bx, by, (bx + cx) / 2, (by + cy) / 2);
    ctx.stroke();
  }
}

/** The curve stops at the last midpoint while writing; this adds the tip. */
function drawTip(ctx, { pts }) {
  if (pts.length < 2) return;
  const [ax, ay] = pts.at(-2), [bx, by, p] = pts.at(-1);
  ctx.lineWidth = width(p);
  ctx.beginPath();
  ctx.moveTo((ax + bx) / 2, (ay + by) / 2);
  ctx.lineTo(bx, by);
  ctx.stroke();
}

export function drawInk(ctx, strokes, color = INK) {
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const s of strokes) { drawStroke(ctx, s); drawTip(ctx, s); }
}

function viewOf(canvas, page) {
  const scale = Math.min(canvas.clientWidth / page.w, canvas.clientHeight / page.h) || 1;
  return { scale, dx: (canvas.clientWidth - page.w * scale) / 2 };
}

/** Clears the canvas and returns a context that draws in page units. */
export function fitView(canvas, page) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  const { scale, dx } = viewOf(canvas, page);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * dx, 0);
  return ctx;
}
fitView.toPage = (canvas, page, e) => {
  const { scale, dx } = viewOf(canvas, page);
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left - dx) / scale, y: (e.clientY - r.top) / scale };
};

function segmentDistance(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
const touches = (s, x, y, r) => s.pts.some((p, i) => segmentDistance(x, y, s.pts[Math.max(i - 1, 0)], p) <= r);

/**
 * Scratch-out: a single dense zigzag over existing writing. Returns the strokes
 * it deletes, or none if this is ordinary writing. It needs at least five long
 * back-and-forth sweeps, which cursive letters (small retraces) never have.
 */
export function scratched(stroke, others) {
  const b = bounds([stroke]);
  const w = b.x2 - b.x1;
  if (w < 30 || w < b.y2 - b.y1) return [];
  let sweeps = 0, dir = 0, extreme = stroke.pts[0][0];
  for (const [x] of stroke.pts) {
    if (dir >= 0 && x > extreme) { extreme = x; dir = 1; }
    else if (dir <= 0 && x < extreme) { extreme = x; dir = -1; }
    else if (Math.abs(x - extreme) > w * 0.45) { sweeps++; dir = -dir; extreme = x; }
  }
  if (sweeps < 5) return [];
  return others.filter((s) => {
    const inside = s.pts.filter(([x, y]) => x >= b.x1 - 6 && x <= b.x2 + 6 && y >= b.y1 - 12 && y <= b.y2 + 12);
    return inside.length >= s.pts.length * 0.6;
  });
}

// Largest size the vision model reads without shrinking the image. Shrinking
// would shift every word position. See Anthropic's vision coordinates guide.
const fitsModel = (w, h) => {
  const cols = Math.ceil(w / 28), rows = Math.ceil(h / 28);
  return cols * 28 <= 2576 && rows * 28 <= 2576 && cols * rows <= 4784;
};

export class InkPad {
  tool = 'pen';
  strokes = [];
  #history = [];
  #active = null; // { id, stroke } or { id, erased }

  constructor(canvas, { spacing, onChange }) {
    this.canvas = canvas;
    this.spacing = spacing;
    this.onChange = onChange;
    this.page = { w: 1, h: 1 };
    canvas.addEventListener('pointerdown', (e) => this.#down(e));
    canvas.addEventListener('pointermove', (e) => this.#move(e));
    canvas.addEventListener('pointerup', (e) => this.#up(e));
    canvas.addEventListener('pointercancel', (e) => this.#up(e));
    // Without this, iPadOS Scribble and scrolling can swallow quick strokes.
    for (const type of ['touchstart', 'touchmove']) {
      canvas.addEventListener(type, (e) => e.preventDefault(), { passive: false });
    }
  }

  get canUndo() { return this.#history.length > 0; }

  clear() {
    this.strokes = [];
    this.#history = [];
    this.#active = null;
    this.resize();
    this.onChange();
  }

  undo() {
    if (!this.canUndo || this.#active) return;
    this.strokes = this.#history.pop();
    this.#changed();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    if (!this.strokes.length && !this.#history.length && !this.#active) this.page = { w, h };
    this.draw();
  }

  draw() {
    const ctx = this.ctx = fitView(this.canvas, this.page);
    ctx.strokeStyle = '#c9d6e6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = this.spacing * 1.2; y < this.page.h; y += this.spacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(this.page.w, y);
    }
    ctx.stroke();
    drawInk(ctx, this.strokes);
    if (this.#active?.stroke) drawInk(ctx, [this.#active.stroke]);
  }

  /** Black-on-white PNG of the writing, cropped and sized for the model. */
  snapshot() {
    const b = bounds(this.strokes);
    const pad = 30;
    const x = b.x1 - pad, y = b.y1 - pad;
    const w = b.x2 - b.x1 + 2 * pad, h = b.y2 - b.y1 + 2 * pad;
    let scale = 2; // enlarge so small accents are clear
    while (!fitsModel(Math.round(w * scale), Math.round(h * scale))) scale *= 0.98;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
    drawInk(ctx, this.strokes, '#000');
    return { data: canvas.toDataURL('image/png').split(',')[1], x, y, scale };
  }

  #changed() {
    this.draw();
    this.onChange();
  }

  #point(e) {
    const { x, y } = fitView.toPage(this.canvas, this.page, e);
    return [x, y, e.pointerType === 'pen' ? e.pressure : 0.5];
  }

  #down(e) {
    // Pencil only: fingers and palms are ignored. Mouse is for testing on a computer.
    if (e.pointerType === 'touch' || e.button !== 0 || this.#active) return;
    e.preventDefault();
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    if (this.tool === 'eraser') {
      this.#active = { id: e.pointerId, erased: false };
      this.#erase(e);
    } else {
      const stroke = { pts: [this.#point(e)] };
      this.#active = { id: e.pointerId, stroke };
      drawInk(this.ctx, [stroke]);
    }
  }

  #move(e) {
    if (e.pointerId !== this.#active?.id) return;
    const { stroke } = this.#active;
    if (!stroke) return this.#erase(e);
    const from = stroke.pts.length;
    const events = e.getCoalescedEvents?.() ?? [];
    for (const c of events.length ? events : [e]) {
      const p = this.#point(c);
      const last = stroke.pts.at(-1);
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.4) stroke.pts.push(p);
    }
    if (stroke.pts.length > from) drawStroke(this.ctx, stroke, from);
  }

  #up(e) {
    if (e.pointerId !== this.#active?.id) return;
    const { stroke } = this.#active;
    this.#active = null;
    if (!stroke) return;
    this.#history.push(this.strokes);
    const hit = scratched(stroke, this.strokes);
    this.strokes = hit.length ? this.strokes.filter((s) => !hit.includes(s)) : [...this.strokes, stroke];
    if (hit.length) this.draw(); else drawTip(this.ctx, stroke);
    this.onChange();
  }

  #erase(e) {
    const [x, y] = this.#point(e);
    const kept = this.strokes.filter((s) => !touches(s, x, y, ERASER_RADIUS));
    if (kept.length === this.strokes.length) return;
    // One undo step per eraser drag.
    if (!this.#active.erased) this.#history.push(this.strokes);
    this.#active.erased = true;
    this.strokes = kept;
    this.#changed();
  }
}
