// Minimal server: serves public/ and proxies two AI calls.
//
// Kept add-on friendly: all config comes from environment variables, history is
// written only to DATA_DIR, logs go to stdout, SIGTERM exits cleanly, and the
// page uses only relative URLs so it works under a Home Assistant ingress path.
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE = path.join(ROOT, '.env');
// Real environment variables win over .env.
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
// Set in the Dockerfile. As an add-on, the AIs are the ones set up in Home
// Assistant; run on a computer, it's Claude with your own key.
const IS_ADDON = Boolean(process.env.HOME_ASSISTANT);

const { generatePassage, markHandwriting, markTyped, markFix, UserError, LEVELS, TENSES } = await import('./lib/ai.js');
const { History } = await import('./lib/history.js');
const { scoreOf } = await import('./lib/marking.js');
const { summarize } = await import('./lib/stats.js');
const { toFix, CHUNKS } = await import('./public/shared.js');
const homeassistant = await import('./lib/homeassistant.js');

const PORT = Number(process.env.PORT) || 8099;
const PUBLIC = path.join(ROOT, 'public');
// As an add-on, only Home Assistant's proxy may connect. Unset, anyone on the network can.
const ALLOW_FROM = process.env.ALLOW_FROM;
const VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const MAX_BODY = 8 * 1024 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};
const DATA = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const history = new History(path.join(DATA, 'sessions'));

const API = {
  'POST /api/passage': async (body) => generatePassage(body, await aiFor('sentences')),
  'POST /api/mark': markAndSave,
  'POST /api/override': override,
  'POST /api/fix': fix,
  'GET /api/settings': async () => {
    const list = await listAIs();
    return { ...list, ...inUse(list.options), version: VERSION };
  },
  'POST /api/settings': changeSettings,
  'GET /api/history': () => summarize(history.list()),
  'GET /api/session': async (query) => {
    const session = await history.get(query.get('id'));
    if (!session) throw new UserError('That session wasn’t found.', 404);
    return { ...session, score: scoreOf(session.marks) };
  },
};

// Shared by all devices. `sentences` and `marking` are 'claude' or a Home
// Assistant AI Task entity; `effort` is how hard Claude works on handwriting.
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const SETTINGS_FILE = path.join(DATA, 'ai.json');
const choice = { sentences: 'claude', marking: 'claude', effort: process.env.MARK_EFFORT || 'medium' };
try {
  Object.assign(choice, JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')));
} catch { /* not chosen yet */ }

/**
 * The AIs to choose from. `problem` says why Home Assistant's are missing, and
 * `starting` means that should clear by itself.
 */
async function listAIs() {
  if (!IS_ADDON) return { options: [{ id: 'claude', name: 'Claude', images: true }], problem: '', starting: false };
  let options = [], problem = '', starting = false;
  try {
    if (!homeassistant.available()) throw new Error('it hasn’t given this app access. Try restarting the app');
    options = await homeassistant.listAIs();
    if (!options.length) {
      problem = 'Home Assistant has no AI Task that can write text. In Settings › Devices & services, open your AI (such as Google Gemini) and add an AI Task to it.';
    }
  } catch (err) {
    starting = Boolean(err.starting);
    problem = starting ? `${err.message}. Your AIs will appear here when it’s ready.`
      : `Couldn’t get the list of AIs from Home Assistant: ${err.message}.`;
  }
  if (problem) console.warn(problem);
  return { options, problem, starting };
}

/** The choices, using the first suitable AI until one is chosen. */
function inUse(options) {
  const use = (id, suits) => (IS_ADDON && id === 'claude' ? options.find(suits)?.id ?? '' : id);
  return {
    ...choice,
    sentences: use(choice.sentences, () => true),
    marking: use(choice.marking, (o) => o.images),
  };
}

/** The AI for a job: 'sentences' or 'marking'. */
async function aiFor(job) {
  if (!IS_ADDON || choice[job] !== 'claude') return choice[job];
  const { options, problem } = await listAIs();
  const id = inUse(options)[job];
  if (!id) throw new UserError(problem || 'None of your AIs can read images. Choose one in Settings.', 503);
  return id;
}

/** Changes any of the settings; the rest stay as they are. */
async function changeSettings({ sentences, marking, effort }) {
  const { options } = await listAIs();
  const change = {};
  for (const [key, id] of [['sentences', sentences], ['marking', marking]]) {
    if (id === undefined) continue;
    if (!options.some((o) => o.id === id)) throw new UserError('That AI isn’t available.');
    change[key] = id;
  }
  if (effort !== undefined) {
    if (!EFFORTS.includes(effort)) throw new UserError('Unknown effort.');
    change.effort = effort;
  }
  await writeFile(SETTINGS_FILE, JSON.stringify({ ...choice, ...change }));
  return Object.assign(choice, change);
}

/** The parts of a session the page supplies. Checked before paying for an AI call. */
function readSession({ passage, level, tense, chunkSize, page, shot, strokes, typed }) {
  const nums = (...list) => list.every(Number.isFinite);
  const known = LEVELS.includes(level) && Object.hasOwn(TENSES, tense);
  if (!Object.hasOwn(CHUNKS, chunkSize)) chunkSize = undefined; // left out of the saved file
  if (known && typed !== undefined) return { text: passage, level, tense, chunkSize, input: 'keyboard' };
  const ok = known
    && nums(page?.w, page?.h) && nums(shot?.x, shot?.y, shot?.scale) && shot.scale > 0
    && Array.isArray(strokes) && strokes.length > 0
    && strokes.every((s) => Array.isArray(s?.pts) && s.pts.length > 0
      && s.pts.every((p) => Array.isArray(p) && p.length === 3 && nums(...p)));
  if (!ok) throw new UserError('The session details are incomplete. Reload the page and try again.');
  return {
    text: passage, level, tense, chunkSize,
    page: { w: page.w, h: page.h }, shot: { x: shot.x, y: shot.y, scale: shot.scale },
    strokes: strokes.map((s) => ({ pts: s.pts })),
  };
}

async function markAndSave(body) {
  const session = readSession(body);
  const ai = await aiFor('marking');
  const result = await (session.input === 'keyboard' ? markTyped(body, ai) : markHandwriting(body, ai, choice.effort));
  const name = ai === 'claude' ? 'Claude' : (await listAIs()).options.find((o) => o.id === ai)?.name || ai;
  let id = null;
  try {
    id = await history.add({ ...session, ai: name, translation: result.translation, marks: result.marks });
  } catch (err) {
    // Still show the marks; the page says the session wasn't saved.
    console.error(`Couldn't save the session: ${err.message}`);
  }
  return { ...result, id };
}

async function override({ id, index, on }) {
  const session = await history.setOverride(id, index, on === true);
  if (!session) throw new UserError('That word wasn’t found.', 404);
  return { score: scoreOf(session.marks) };
}

/** Marks a second attempt at the words missed in a saved session. */
async function fix(body) {
  const session = await history.get(body.id);
  if (!session) throw new UserError('That session wasn’t found.', 404);
  if (body.typed === undefined) readSession({ ...session, ...body });
  const targets = toFix(session.marks);
  if (!targets.length) throw new UserError('There’s nothing left to fix.');
  const marks = await markFix(targets.map((i) => session.marks[i]), session.text, body, body.typed === undefined ? await aiFor('marking') : null, choice.effort);
  const words = marks.filter((m) => m.expected);
  const fixed = targets.filter((_, k) => words[k].type === 'correct');
  try {
    if (fixed.length) await history.setFixed(body.id, fixed);
  } catch (err) {
    console.error(`Couldn't save the fixed words: ${err.message}`);
  }
  return { marks, fixed, score: scoreOf(marks) };
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  // Requiring JSON makes browsers preflight cross-site calls, which we never
  // approve, so other websites can't spend the API key through your browser.
  if (!(req.headers['content-type'] || '').startsWith('application/json')) {
    throw new UserError('Expected application/json.', 415);
  }
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new UserError('Request is too large.', 413);
    parts.push(part);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new UserError('Invalid JSON.');
  }
  if (!body || typeof body !== 'object') throw new UserError('Invalid JSON.');
  return body;
}

async function serveStatic(pathname, res) {
  const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
  const type = TYPES[path.extname(file)];
  if (!file.startsWith(PUBLIC + path.sep) || !type) return sendJson(res, 404, { error: 'Not found.' });
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'Not found.' });
  }
}

const server = http.createServer(async (req, res) => {
  if (ALLOW_FROM && req.socket.remoteAddress !== ALLOW_FROM) return sendJson(res, 403, { error: 'Open this from Home Assistant.' });
  const started = Date.now();
  let pathname = '';
  try {
    pathname = decodeURIComponent(req.url.split('?')[0]);
    if (pathname === '/health') return sendJson(res, 200, { ok: true });
    const route = `${req.method} ${pathname}`;
    const handler = Object.hasOwn(API, route) ? API[route] : null;
    if (!handler) {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
      return await serveStatic(pathname, res);
    }
    const input = req.method === 'POST' ? await readJson(req) : new URL(req.url, 'http://localhost').searchParams;
    sendJson(res, 200, await handler(input));
    console.log(`${pathname} ok ${Date.now() - started}ms`);
  } catch (err) {
    const known = err instanceof UserError;
    console.error(`${pathname} failed ${Date.now() - started}ms: ${known ? err.message : err.stack}`);
    if (!res.headersSent) {
      sendJson(res, known ? err.status : 500, { error: known ? err.message : 'Something went wrong on the server.' });
    }
  }
});

console.log(`Dictée ${VERSION}. ${await history.load()} saved sessions loaded.`);
await listAIs(); // puts any problem in the log at startup

server.listen(PORT, '0.0.0.0', () => {
  if (ALLOW_FROM) console.log('Dictée is running. Open it from the Home Assistant sidebar.');
  else console.log('Dictée server running. Open one of these on the iPad:');
  for (const list of ALLOW_FROM ? [] : Object.values(os.networkInterfaces())) {
    for (const a of list) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  http://${a.address}:${PORT}`);
    }
  }
  if (!IS_ADDON && !process.env.ANTHROPIC_API_KEY) {
    console.warn('WARNING: ANTHROPIC_API_KEY is not set. Add it to .env and restart.');
  }
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
