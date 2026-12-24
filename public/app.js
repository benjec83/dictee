import { InkPad, drawInk, fitView } from './ink.js';
import * as speech from './speech.js';
import { attachStrokes, drawMarks, markAt, TYPES } from './review.js';
import { typeOf, toFix, LENGTHS, CHUNKS } from './shared.js';
import { renderHistory } from './history.js';

const $ = (id) => document.getElementById(id);
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'Mix'];
const TENSES = ['présent', 'passé composé', 'imparfait', 'futur simple', 'futur proche', 'conditionnel',
  'subjonctif présent', 'plus-que-parfait', 'passé simple', 'Mix'];
const SPEEDS = [0.75, 1, 1.25];
const PAUSE_BETWEEN_READS = 1500;

// ---------------------------------------------------------------- this device's settings

// Without a touchscreen there's no Pencil, so start with typing.
const settings = { input: navigator.maxTouchPoints > 0 ? 'pen' : 'keyboard', level: 'A2', tenses: ['présent'], length: 'short', chunkSize: 'medium', voice: '', speed: 1, spacing: 95 };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem('dictee-settings')));
} catch { /* first run, or storage unavailable */ }
function save() {
  try { localStorage.setItem('dictee-settings', JSON.stringify(settings)); } catch { /* not essential */ }
}

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

// Relative URLs, so the page also works under a Home Assistant ingress path.
async function request(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error('Can’t reach the server. Is it running, and is the iPad on the same Wi-Fi?');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || 'Something went wrong. Please try again.');
  return data;
}

const post = (url, body) => request(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

// ---------------------------------------------------------------- setup screen

function toggles(parent, values, isOn, onTap, label = (v) => v) {
  const buttons = values.map((value) => {
    const b = document.createElement('button');
    b.textContent = label(value);
    b.onclick = () => { onTap(value); refresh(); save(); };
    parent.append(b);
    return b;
  });
  const refresh = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', isOn(values[i])));
  refresh();
  return refresh;
}

toggles($('levels'), LEVELS, (v) => settings.level === v, (v) => { settings.level = v; });
toggles($('tenses'), TENSES, (v) => settings.tenses.includes(v), (v) => {
  if (v === 'Mix') settings.tenses = ['Mix'];
  else {
    const set = new Set(settings.tenses.filter((t) => t !== 'Mix'));
    if (!set.delete(v)) set.add(v);
    settings.tenses = set.size ? [...set] : [v]; // always keep at least one
  }
});
toggles($('lengths'), Object.keys(LENGTHS), (v) => settings.length === v, (v) => { settings.length = v; },
  (v) => `${v[0].toUpperCase()}${v.slice(1)} (${LENGTHS[v].join('–')} words)`);
toggles($('chunk-sizes'), Object.keys(CHUNKS), (v) => settings.chunkSize === v, (v) => { settings.chunkSize = v; },
  (v) => CHUNKS[v].join('–'));
// The same speed setting appears on the writing and review screens.
const speedToggles = ['speeds', 'review-speeds'].map((id) => toggles($(id), SPEEDS,
  (v) => settings.speed === v,
  (v) => { settings.speed = v; speedToggles.forEach((refresh) => refresh()); },
  (v) => `${v}×`));

function fillVoices() {
  const voices = speech.frenchVoices();
  const select = $('voice');
  select.replaceChildren();
  for (const [region, name] of [['FR', 'France'], ['CA', 'Québec'], ['', 'Other']]) {
    const list = voices.filter((v) => v.region === region);
    if (!list.length) continue;
    const group = document.createElement('optgroup');
    group.label = name;
    for (const v of list) group.append(new Option(v.name, v.uri));
    select.append(group);
  }
  select.disabled = !voices.length;
  if (voices.some((v) => v.uri === settings.voice)) select.value = settings.voice;
  else if (voices.length) select.value = voices[0].uri;
  $('voice-note').textContent = voices.length
    ? 'For a more natural voice on iPad: Settings › Accessibility › Read & Speak (or Spoken Content) › Voices › French.'
    : 'No French voice found yet. Add one in your device’s settings. On iPad: Settings › Accessibility › Read & Speak (or Spoken Content) › Voices › French.';
}
speech.onVoicesChanged(fillVoices);
fillVoices();
$('voice').onchange = () => { settings.voice = $('voice').value; save(); };
$('test-voice').onclick = () => say('Bonjour ! Prenez votre stylo, nous allons commencer.');

const say = (text) => speech.say(text, { uri: $('voice').value, rate: settings.speed });

// ---------------------------------------------------------------- settings screen
// Saved on the server, so they apply on every device.

const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum' };
const CHOICES = { sentences: $('ai-sentences'), marking: $('ai-marking'), effort: $('ai-effort') };
const RECHECK = 10_000;
let recheck;

async function loadSettings() {
  clearTimeout(recheck);
  $('ai-retry').disabled = true;
  try {
    const data = await request('api/settings');
    for (const key of ['sentences', 'marking']) {
      CHOICES[key].replaceChildren(...data.options.map((o) => {
        const limit = key === 'marking' && !o.images ? ' (typed answers only)' : '';
        return new Option(o.name + limit, o.id);
      }));
      if (!data.options.some((o) => o.id === data[key])) {
        CHOICES[key].append(new Option(!data[key] ? 'None available' : `${data[key]} (not available)`, data[key]));
      }
    }
    CHOICES.effort.replaceChildren(...Object.entries(EFFORTS).map(([id, name]) => new Option(name, id)));
    for (const key in CHOICES) CHOICES[key].value = data[key];
    $('effort').hidden = !data.options.some((o) => o.id === 'claude');
    $('version').textContent = `Version ${data.version}`;
    $('ai-problem').textContent = data.problem;
    $('ai-retry').hidden = !data.problem;
    // Home Assistant can take minutes to start, so keep looking while this screen is open.
    if (data.starting && !$('settings').hidden) recheck = setTimeout(loadSettings, RECHECK);
  } catch (err) {
    $('settings-error').textContent = err.message;
  } finally {
    $('ai-retry').disabled = false;
  }
}
for (const key in CHOICES) {
  CHOICES[key].onchange = async () => {
    $('settings-error').textContent = '';
    try {
      await post('api/settings', { [key]: CHOICES[key].value });
    } catch (err) {
      await loadSettings(); // show what's really in use
      $('settings-error').textContent = err.message;
    }
  };
}
$('ai-retry').onclick = loadSettings;
$('open-settings').onclick = () => {
  $('settings-error').textContent = '';
  show('settings');
  loadSettings();
};
$('close-settings').onclick = () => { clearTimeout(recheck); show('setup'); };

// ---------------------------------------------------------------- session

let session = null; // { text, chunks, level, tense }
let fixing = null; // in the Fix step: the review whose missed words are being rewritten
const recent = []; // this visit only, so sentences don't repeat

async function create(errorBox, button) {
  stop();
  errorBox.textContent = '';
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Writing a sentence…';
  try {
    session = await post('api/passage', {
      level: settings.level, tenses: settings.tenses, length: settings.length, chunkSize: settings.chunkSize, recent,
    });
    recent.push(session.text);
    if (recent.length > 10) recent.shift();
    startWriting();
  } catch (err) {
    errorBox.textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}
$('create').onclick = () => create($('setup-error'), $('create'));
$('again').onclick = () => create($('review-error'), $('again'));
$('change').onclick = () => {
  stop();
  if (review.parent) openReview(review.parent);
  else if (review.fromHistory) openHistory();
  else show('setup');
};
$('quit').onclick = () => {
  if ((pad.strokes.length || $('typed').value.trim()) && !confirm('Leave this dictée? Your answer will be lost.')) return;
  stop();
  if (fixing) openReview(fixing); else show('setup');
};

// ---------------------------------------------------------------- playback
// Steps: full read, each chunk (read twice), final read.

let steps = [];
let pos = -1;
let playing = 0; // id of the current playback, 0 when silent
let playId = 0;

function stop() {
  playing = 0;
  $('hear').textContent = 'Hear it again';
  speech.cancel();
}

async function play(i) {
  stop();
  pos = i;
  const id = playing = ++playId;
  const step = steps[i];
  updatePlayer();
  let ok = await say(step.text);
  if (ok && step.kind === 'chunk' && playing === id) {
    await new Promise((r) => setTimeout(r, PAUSE_BETWEEN_READS));
    if (playing === id) ok = await say(step.text);
  }
  if (playing !== id) return; // replaced or stopped
  playing = 0;
  updatePlayer(ok ? '' : 'The voice didn’t play. Check the volume, then tap Replay.');
}

function updatePlayer(problem) {
  const step = steps[pos];
  const next = steps[pos + 1];
  const chunks = steps.length - 2;
  const part = fixing ? 'word' : 'chunk';
  $('play').textContent = playing ? 'Stop'
    : !next ? 'Final read again'
    : next.kind === 'full' ? 'Listen'
    : next.kind === 'final' ? 'Final read'
    : pos === 0 && !fixing ? 'Start dictation' : `Next ${part} (${next.n} of ${chunks})`;
  $('replay').disabled = pos < 0;
  $('back').disabled = !(pos > 0 && steps[pos - 1].kind === 'chunk');
  $('back').textContent = `Back a ${part}`;
  $('hint').textContent = problem
    || (fixing && step?.kind !== 'chunk' ? `${settings.input === 'keyboard' ? 'Type' : 'Write'} only the missing words, in order.` : '')
    || (!step ? 'First you hear the whole sentence. Just listen.'
      : step.kind === 'full' ? (playing ? 'Just listen.' : `Now it’s read in chunks, twice each. ${settings.input === 'keyboard' ? 'Type' : 'Write'} as you hear it.`)
      : step.kind === 'chunk' ? `${fixing ? 'Word' : 'Chunk'} ${step.n} of ${chunks}. Take your time.`
      : 'Check your work, then tap Done.');
}

$('play').onclick = () => {
  if (playing) { stop(); updatePlayer(); } else play(Math.min(pos + 1, steps.length - 1));
};
$('replay').onclick = () => play(pos);
$('back').onclick = () => play(pos - 1);

// Replay on the review screen: the whole sentence, once per tap.
$('hear').onclick = async () => {
  if (playing) return stop();
  $('review-error').textContent = '';
  const id = playing = ++playId;
  $('hear').textContent = 'Stop';
  const ok = await say(review.text);
  if (playing !== id) return; // stopped, or left the screen
  stop();
  if (!ok) $('review-error').textContent = 'The voice didn’t play. Check the volume, then try again.';
};

// ---------------------------------------------------------------- writing

const pad = new InkPad($('ink'), { spacing: settings.spacing, onChange: updateTools });

function updateTools() {
  $('undo').disabled = !pad.canUndo;
  $('done').disabled = settings.input === 'keyboard' ? !$('typed').value.trim() : !pad.strokes.length;
}
/** 'pen', 'eraser' or 'keyboard'. Switching keeps what's already written or typed. */
function setTool(tool) {
  const typing = tool === 'keyboard';
  if (!typing) pad.tool = tool;
  settings.input = typing ? 'keyboard' : 'pen';
  save();
  for (const id of ['pen', 'eraser', 'keyboard']) $(id).setAttribute('aria-pressed', tool === id);
  for (const id of ['ink', 'eraser', 'undo', 'lines']) $(id).hidden = typing;
  for (const id of ['typed', 'accents']) $(id).hidden = !typing;
  if (typing) $('typed').focus(); else pad.resize(); // it can't be measured while hidden
  updateTools();
}
$('keyboard').onclick = () => { setTool('keyboard'); updatePlayer(); };
$('typed').oninput = updateTools;
for (const letter of 'éèêëàâîïôùûüçœæ') {
  const b = document.createElement('button');
  b.className = 'quiet';
  b.textContent = letter;
  b.onpointerdown = (e) => e.preventDefault(); // keep the cursor in the text
  b.onclick = () => {
    const box = $('typed');
    box.focus();
    // execCommand keeps the browser's own undo working.
    if (!document.execCommand('insertText', false, letter)) {
      box.setRangeText(letter, box.selectionStart, box.selectionEnd, 'end');
      updateTools();
    }
  };
  $('accents').append(b);
}
$('pen').onclick = () => { setTool('pen'); updatePlayer(); };
$('eraser').onclick = () => setTool('eraser');
$('undo').onclick = () => pad.undo();
$('spacing').value = settings.spacing;
$('spacing').oninput = (e) => { settings.spacing = pad.spacing = Number(e.target.value); pad.draw(); save(); };

/** A new dictée, or the Fix step for `target`: only its missed words. */
function startWriting(target = null) {
  fixing = target;
  const text = fixing ? fixing.text : session.text;
  const parts = fixing ? toFix(fixing.marks).map((i) => fixing.marks[i].expected) : session.chunks;
  steps = [
    { kind: 'full', text },
    ...parts.map((part, i) => ({ kind: 'chunk', text: part, n: i + 1 })),
    { kind: 'final', text },
  ];
  pos = -1;
  $('gaps').hidden = !fixing;
  if (fixing) showGaps(fixing.marks);
  $('write-error').textContent = '';
  show('write');
  pad.clear();
  $('typed').value = '';
  setTool(settings.input);
  updatePlayer();
}

/** The sentence with a numbered gap for each word to rewrite. */
function showGaps(marks) {
  const missed = toFix(marks);
  $('gaps').replaceChildren(...marks.flatMap((m, i) => {
    if (!m.expected) return [];
    if (!missed.includes(i)) return [m.expected, ' '];
    const gap = document.createElement('b');
    gap.textContent = `${missed.indexOf(i) + 1}. ______`;
    return [gap, ' '];
  }));
}
$('fix').onclick = () => { stop(); startWriting(review.parent || review); };

$('done').onclick = async () => {
  stop();
  updatePlayer();
  $('write-error').textContent = '';
  const typing = settings.input === 'keyboard';
  $('marking-text').textContent = typing ? 'Checking your answer…' : 'Reading your handwriting…';
  $('marking').hidden = false;
  try {
    let saved, answer;
    if (typing) {
      saved = { input: 'keyboard' };
      answer = { typed: $('typed').value };
    } else {
      const { data: image, ...place } = pad.snapshot();
      saved = { page: pad.page, shot: place, strokes: pad.strokes };
      answer = { image, ...saved };
    }
    if (fixing) {
      const { fixed, ...result } = await post('api/fix', { id: fixing.id, ...answer });
      for (const i of fixed) fixing.marks[i].fixed = true;
      startReview({ text: fixing.text, ...saved, ...result }, { parent: fixing });
      return;
    }
    const { text, level, tense, chunkSize } = session;
    const result = await post('api/mark', { passage: text, level, tense, chunkSize, ...answer });
    startReview({ text, ...saved, ...result });
    if (!result.id) $('review-error').textContent = 'This session couldn’t be saved to your history.';
  } catch (err) {
    $('write-error').textContent = `${err.message} Your answer is still here.`;
  } finally {
    $('marking').hidden = true;
  }
};

// ---------------------------------------------------------------- review

let review = null; // { id, text, translation, score, marks, typed, strokes, page, fromHistory, parent }
let selected = -1;

function startReview({ id, text, translation, input, page, shot, strokes, marks, score }, { fromHistory = false, parent = null } = {}) {
  // Image pixels -> page units.
  for (const m of marks) {
    if (m.box) {
      m.box = {
        x1: shot.x + m.box.x1 / shot.scale, y1: shot.y + m.box.y1 / shot.scale,
        x2: shot.x + m.box.x2 / shot.scale, y2: shot.y + m.box.y2 / shot.scale,
      };
    }
  }
  const typed = input === 'keyboard';
  openReview({
    id, text, translation, score, typed, strokes, page, fromHistory, parent,
    marks: typed ? marks : attachStrokes(marks, strokes),
  });
}

/** Shows a review. A Fix step result has a `parent`: the review it came from. */
function openReview(target) {
  review = target;
  fixing = null;
  const { marks, typed, translation, score, parent } = review;
  const fromHistory = parent ? parent.fromHistory : review.fromHistory;
  $('marked').hidden = typed;
  $('typed-marks').hidden = !typed;
  selected = marks.findIndex((m) => typeOf(m) !== 'correct');
  $('change').textContent = parent ? 'Back to corrections' : fromHistory ? 'Back to history' : 'Change settings';
  $('again').hidden = fromHistory;
  $('review-error').textContent = '';
  $('translation').textContent = translation || '';
  $('show-translation').hidden = !translation; // sessions saved before translations existed
  showTranslation(false);
  showScore(score);
  show('review');
  renderReview();
}

function showTranslation(on) {
  $('translation').hidden = !on;
  $('show-translation').textContent = on ? 'Hide translation' : 'Show translation';
  $('show-translation').setAttribute('aria-expanded', on);
}
$('show-translation').onclick = () => showTranslation($('translation').hidden);

function showScore(score) {
  review.score = score;
  $('score').textContent = review.parent ? `Fixed ${score.correct} of ${score.total + score.unclear}`
    : score.total ? `${score.percent}% · ${score.correct} of ${score.total} words` : 'Not scored';
  $('score-note').textContent = score.unclear
    ? `${score.unclear} unclear ${score.unclear === 1 ? 'word' : 'words'} not counted` : '';
}

const styleKey = (m) => {
  const type = typeOf(m);
  return m.punct && type === 'missing' ? 'punctuation' : type;
};

function renderReview() {
  const { marks } = review;
  // Needs the saved session, which holds the words to check against.
  const source = review.parent || review;
  const left = source.id ? toFix(source.marks).length : 0;
  $('fix').hidden = !left;
  $('fix').textContent = review.parent ? `Try ${left} again` : `Fix ${left} ${left === 1 ? 'word' : 'words'}`;
  $('again').className = left ? 'quiet' : 'primary';
  const used = [...new Set(marks.map(styleKey))];
  $('legend').replaceChildren(...used.map((key) => {
    const s = document.createElement('span');
    s.textContent = TYPES[key].label;
    s.style.setProperty('--c', TYPES[key].color);
    return s;
  }));
  $('answer').replaceChildren(...marks.flatMap((m, i) => {
    const b = document.createElement('button');
    b.textContent = m.expected || m.written || '?';
    b.className = `${typeOf(m)}${i === selected ? ' selected' : ''}`;
    b.style.setProperty('--c', TYPES[styleKey(m)].color);
    b.onclick = () => select(i);
    return [b, ' '];
  }));

  const detail = $('detail');
  detail.replaceChildren();
  const m = marks[selected];
  const line = (text, cls) => {
    const p = document.createElement('p');
    p.textContent = text;
    if (cls) p.className = cls;
    detail.append(p);
  };
  if (m) {
    line(m.type === 'correct' ? m.written : `${m.written || '—'} → ${m.expected || '—'}`, 'pair');
    line(m.fixed ? `${TYPES[styleKey(m)].label}: ${m.reason}. You fixed this.`.replace('..', '.') : m.type === 'correct' ? 'Correct'
      : m.override ? 'You corrected this. It isn’t counted as a mistake.'
      : `${TYPES[styleKey(m)].label}: ${m.reason}`);
    if (m.meaning) {
      const base = m.base ? `, from ${m.base}${m.baseMeaning ? ` (${m.baseMeaning})` : ''}` : '';
      line(`${m.expected}: “${m.meaning}”${base}`, 'meaning');
    }
    // Typed answers can't be misread, so there's nothing to correct.
    if (m.type !== 'correct' && review.id && !review.typed) {
      const b = document.createElement('button');
      b.textContent = m.override ? 'Undo my correction'
        : m.type === 'extra' ? 'I didn’t write this'
        : m.type === 'missing' ? 'I did write this'
        : 'I wrote this correctly';
      b.onclick = () => correct(selected, !m.override, b);
      detail.append(b);
    }
  } else {
    line(review.parent ? 'All fixed. Well done!' : 'Everything is correct. Tap a word to see how it was read.');
  }
  if (review.typed) showTyped(); else drawReview();
}

/** The typed answer with its marks, in place of the handwriting. */
function showTyped() {
  $('typed-marks').replaceChildren(...review.marks.flatMap((m, i) => {
    const b = document.createElement('button');
    b.textContent = m.type === 'missing' ? '‸' : m.written;
    if (m.type === 'missing') b.setAttribute('aria-label', `Missing: ${m.expected}`);
    b.className = `${m.type}${i === selected ? ' selected' : ''}`;
    b.style.setProperty('--c', TYPES[styleKey(m)].color);
    b.onclick = () => select(i);
    return [b, ' '];
  }));
}

/** Tells the server the app misread a word (or takes that back). */
async function correct(index, on, button) {
  const current = review;
  button.disabled = true;
  $('review-error').textContent = '';
  try {
    const { score } = await post('api/override', { id: current.id, index, on });
    if (review !== current) return; // moved on to another session meanwhile
    current.marks[index].override = on;
    showScore(score);
    renderReview();
  } catch (err) {
    button.disabled = false;
    $('review-error').textContent = err.message;
  }
}

function drawReview() {
  if (!review || review.typed || $('review').hidden) return;
  const ctx = fitView($('marked'), review.page);
  drawInk(ctx, review.strokes);
  drawMarks(ctx, review.marks, selected, styleKey);
}

function select(i) {
  selected = i;
  renderReview();
}

$('marked').onclick = (e) => {
  const p = fitView.toPage($('marked'), review.page, e);
  const i = markAt(review.marks, p);
  if (i >= 0) select(i);
};

// ---------------------------------------------------------------- history

async function openHistory() {
  $('setup-error').textContent = '';
  try {
    renderHistory($('history-body'), await request('api/history'), openSession);
    show('history');
  } catch (err) {
    $('setup-error').textContent = err.message;
    show('setup');
  }
}
$('open-history').onclick = openHistory;
$('close-history').onclick = () => show('setup');

async function openSession(id, errorBox) {
  errorBox.textContent = '';
  try {
    startReview(await request(`api/session?id=${encodeURIComponent(id)}`), { fromHistory: true });
  } catch (err) {
    errorBox.textContent = err.message;
  }
}

new ResizeObserver(() => pad.resize()).observe($('paper'));
new ResizeObserver(drawReview).observe($('review-paper'));
updateTools();
