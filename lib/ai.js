import Anthropic from '@anthropic-ai/sdk';
import * as homeassistant from './homeassistant.js';
import { extractJson, matches } from './json.js';
import { LENGTHS, CHUNKS } from '../public/shared.js';
import { tokenize, countWords, reconcile, align, mergeFix, norm } from './marking.js';

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const MODEL = process.env.MODEL || 'claude-opus-5-6';

export const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'];
// Each tense, with the lowest level at which "Mix" may choose it.
export const TENSES = {
  'présent': 'A1', 'futur proche': 'A1', 'passé composé': 'A2', 'imparfait': 'A2',
  'futur simple': 'A2', 'conditionnel': 'B1', 'subjonctif présent': 'B1',
  'plus-que-parfait': 'B1', 'passé simple': 'B2',
};
// Topic is a Phase 2 setting, so everything is "daily life" for now. A random
// angle keeps sentences from repeating.
const ANGLES = [
  'getting up', 'breakfast', 'cooking dinner', 'the neighbours', 'a phone call', 'shopping',
  'the weather', 'children and school', 'housework', 'a pet', 'an evening with friends',
  'the weekend', 'a lost object', 'public transport', 'clothes', 'the garden', 'a birthday',
  'being late', 'reading', 'sleep', 'a letter or parcel', 'the baker', 'music', 'family',
];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

let client;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new UserError('Claude needs an API key. Add it to .env and restart.', 503);
  }
  client ??= new Anthropic({ timeout: 120_000 });
  return client;
}

/** One structured request to the chosen AI: 'claude' or a Home Assistant AI Task entity. */
const ask = ({ ai, ...request }) => (ai === 'claude' ? askClaude(request) : askHomeAssistant(ai, request));

async function askHomeAssistant(id, { system, text, image, schema }) {
  const instructions = `${system}\n\n${text}\n\nReply with one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(schema)}`;
  for (let attempt = 1; ; attempt++) {
    let reply;
    try {
      reply = await homeassistant.generate({ id, instructions, image });
    } catch (err) {
      throw new UserError(`Home Assistant’s AI (${id}) didn’t answer: ${err.message.replace(/\.?$/, '.')}`, 502);
    }
    try {
      const value = extractJson(reply);
      if (matches(schema, value)) return value;
    } catch { /* not JSON */ }
    console.warn(`${id} gave an unusable reply, attempt ${attempt}`);
    if (attempt === 2) throw new UserError('This AI didn’t return a usable answer. Try again, or choose another AI in Settings.', 502);
  }
}

/** Resends once if the reply never matched the schema. */
async function askClaude({ system, text, image, schema, effort }) {
  const anthropic = getClient();
  const content = !image ? text : [
    {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: image },
      // The page sizes the image to fit; a silent resize would shift every box.
      transformations: { oversized_image: 'error' },
    },
    { type: 'text', text },
  ];
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await anthropic.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        // If a safety filter wrongly declines, retry on another model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system,
        messages: [{ role: 'user', content }],
        output_config: { effort, format: { type: 'json_schema', schema } },
      });
    } catch (err) {
      throw explain(err);
    }
    if (res.stop_reason === 'end_turn') {
      const reply = res.content.filter((b) => b.type === 'text').at(-1)?.text;
      try {
        return JSON.parse(reply);
      } catch { /* fall through to the retry */ }
    }
    console.warn(`AI reply unusable (stop_reason ${res.stop_reason}), attempt ${attempt}`);
    if (attempt === 2 || res.stop_reason === 'refusal') {
      throw new UserError('The AI didn’t return a usable answer. Please try again.', 502);
    }
  }
}

function explain(err) {
  if (err instanceof Anthropic.AuthenticationError) {
    return new UserError('Anthropic rejected the API key. Check the key in .env.', 502);
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new UserError('Rate limited by Anthropic. Wait a moment and try again.', 503);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new UserError('The server couldn’t reach Anthropic. Check its internet connection.', 502);
  }
  if (err instanceof Anthropic.APIError) {
    return new UserError(`Anthropic returned an error: ${err.message}`, 502);
  }
  return err;
}

// ---------------------------------------------------------------- passage

const PASSAGE_SYSTEM = `You write sentences for French dictée practice. A learner hears the sentence read by a text-to-speech voice and writes it by hand.

Write one natural sentence that a native speaker would really say or write, in standard French with flawless spelling, accents, agreement and punctuation. Match the vocabulary and structure to the requested CEFR level. Avoid digits, abbreviations, foreign words, rare proper names, and anything whose spelling can't be settled by ear plus grammar (for example an "il/ils" ambiguity with no other clue).

Return the sentence as consecutive chunks for dictation. Break at natural pauses, never between an article and its noun or a pronoun and its verb. Within that, keep to the requested chunk size: the learner has chosen how many words to hold in memory at once. Only the last chunk may be shorter. If the whole sentence fits in one chunk, return one chunk. Punctuation stays with the chunk it follows. Joining the chunks with single spaces must give the exact sentence.`;

const PASSAGE_SCHEMA = {
  type: 'object',
  properties: { chunks: { type: 'array', items: { type: 'string' } } },
  required: ['chunks'],
  additionalProperties: false,
};

export async function generatePassage(body, ai) {
  const level = body.level === 'Mix' ? pick(LEVELS) : body.level;
  if (!LEVELS.includes(level)) throw new UserError('Unknown level.');

  if (!Array.isArray(body.tenses)) throw new UserError('Choose at least one tense.');
  let tenses = body.tenses.filter((t) => Object.hasOwn(TENSES, t));
  if (body.tenses.includes('Mix')) {
    tenses = Object.keys(TENSES).filter((t) => LEVELS.indexOf(TENSES[t]) <= LEVELS.indexOf(level));
  }
  if (!tenses.length) throw new UserError('Choose at least one tense.');
  // One main verb, so one tense at a time.
  const tense = pick(tenses);
  // Pages loaded before these settings existed don't send them.
  const { length = 'short', chunkSize = 'medium' } = body;
  if (!Object.hasOwn(LENGTHS, length)) throw new UserError('Unknown sentence length.');
  if (!Object.hasOwn(CHUNKS, chunkSize)) throw new UserError('Unknown chunk size.');
  const [minWords, maxWords] = LENGTHS[length];
  const [minChunk, maxChunk] = CHUNKS[chunkSize];

  const recent = (Array.isArray(body.recent) ? body.recent : [])
    .filter((s) => typeof s === 'string').slice(-10).map((s) => s.slice(0, 200));

  let request = `Level: ${level}
Tense of the main verb: ${tense}
Length: ${minWords} to ${maxWords} words, counting space-separated words (so "l'école" is one word)
Chunk size: ${minChunk} to ${maxChunk} words, counted the same way
Topic: daily life, for example ${pick(ANGLES)}`;
  if (recent.length) request += `\n\nMake it clearly different from these recent ones:\n${recent.join('\n')}`;

  let best;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reply = await ask({ ai, system: PASSAGE_SYSTEM, text: request, schema: PASSAGE_SCHEMA, effort: 'low' });
    let chunks = reply.chunks.map(norm).filter(Boolean);
    const text = chunks.join(' ');
    const words = countWords(text);
    if (!words) continue;
    if (words <= maxChunk) chunks = [text];
    const rightLength = words >= minWords && words <= maxWords;
    const rightChunks = chunksFit(chunks.map(countWords), chunkSize);
    // After two tries, a slightly wrong size beats failing. Length matters more.
    const score = 2 * rightLength + rightChunks;
    if (!best || score > best.score) best = { score, passage: { text, chunks, level, tense, chunkSize } };
    if (score === 3) break;
  }
  if (!best) throw new UserError('Couldn’t write a sentence. Please try again.', 502);
  return best.passage;
}

/** Allows one word over, since a natural pause matters more than an exact count. */
export function chunksFit(sizes, chunkSize) {
  const [min, max] = CHUNKS[chunkSize];
  const words = sizes.reduce((a, b) => a + b, 0);
  return sizes.every((n) => n <= max + 1) && sizes.length <= Math.ceil(words / min);
}

// ---------------------------------------------------------------- marking

const MEANINGS_PROMPT = `Then, to help the learner with words they may not know, translate the passage itself (not what they wrote):
- meanings: one entry for every passage token that is a word, whether or not it was written correctly. Skip punctuation.
  meaning: a short English translation of the word as it is used in this sentence, for example "were taking" for "prenaient". For a word with no direct English equivalent here, say briefly what it does, for example "marks the past tense, with mangé".
  base: the dictionary form in French if it differs from the token, such as the infinitive of a verb or the masculine singular of an adjective; otherwise "". Ignore elision, so "l'école" has base "".
  base_meaning: English for the base form, such as "to take"; "" when base is "".
- translation: a natural English translation of the whole passage.`;

const MEANINGS_SCHEMA = {
  meanings: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        index: { type: 'integer' },
        meaning: { type: 'string' },
        base: { type: 'string' },
        base_meaning: { type: 'string' },
      },
      required: ['index', 'meaning', 'base', 'base_meaning'],
      additionalProperties: false,
    },
  },
  translation: { type: 'string' },
};

const READ_SYSTEM = `You read a learner's handwritten French dictée and report exactly what is on the page. The learner relies on you to catch their mistakes, so a silently corrected word is the worst error you can make.

Reading
- Transcribe letter by letter from the ink. The passage tells you which word was being attempted; it is not evidence of what was written. If the ink says "ecole", report "ecole".
- Look at every accent separately: is there a mark, and does it lean like é, lean like è, or form a peak like ê? Do the same for the cedilla, ë/ï, ù, œ and æ. Report no accent where there is no mark.
- Check endings with care: -e, -es, -é, -ée, -és, -ées, -er, -ez, -ait, -ais, -aient, silent final letters.
- Keep apostrophes, hyphens and punctuation as written. Print and cursive are both fine. Ignore text the learner crossed out.
- If you can't tell what a word says, or an accent can't be made out, use type "unclear" with your partial reading in "written". Never guess in the learner's favour or against them.

Output
Return one item per numbered passage token, in order, plus one item with index null for each written word that isn't in the passage, placed where it occurs.
- written: exactly what is on the page for that token; "" if it was left out. A word wrongly split or joined stays with the token it belongs to.
- type: correct, accent, agreement, homophone, verb, spelling, missing, extra, punctuation or unclear.
  accent: only accents or the cedilla differ. agreement: gender or number of an adjective, noun or participle. homophone: a different word that sounds the same (a/à, et/est, ces/ses). verb: wrong verb form or ending. spelling: anything else. Prefer the most instructive of these: "a" for "à" is homophone, "mangé" for "mangées" is agreement. Use punctuation for a wrong mark, and missing for a mark left out.
- reason: one short line in English saying why the correct form is right, naming the rule and the word that triggers it, for example "Past participle agrees with les pommes (feminine plural)". "" when correct.
- box: the tight bounding box of the ink, accents included, in absolute pixels of the image with the origin at the top left. null when nothing was written.`;

const READ_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
          written: { type: 'string' },
          type: {
            type: 'string',
            enum: ['correct', 'accent', 'agreement', 'homophone', 'verb', 'spelling', 'missing', 'extra', 'punctuation', 'unclear'],
          },
          reason: { type: 'string' },
          box: {
            anyOf: [
              {
                type: 'object',
                properties: { x1: { type: 'integer' }, y1: { type: 'integer' }, x2: { type: 'integer' }, y2: { type: 'integer' } },
                required: ['x1', 'y1', 'x2', 'y2'],
                additionalProperties: false,
              },
              { type: 'null' },
            ],
          },
        },
        required: ['index', 'written', 'type', 'reason', 'box'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

function pngSize(base64) {
  const head = Buffer.from(base64.slice(0, 64), 'base64');
  if (head.length < 24 || head.toString('latin1', 1, 4) !== 'PNG') throw new UserError('Expected a PNG image.');
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

// Other AIs may resize the image, so they give positions as a share of it.
const PIXELS = 'in absolute pixels of the image with the origin at the top left';
const SHARES = 'as numbers from 0 to 1000, where 0,0 is the top left corner of the image and 1000,1000 the bottom right (x runs across, y runs down)';

/**
 * Whether the boxes sit on the ink. Some AIs read well but place words badly,
 * and marks in the wrong place are worse than none.
 */
export function boxesFit(items, strokes, shot) {
  const boxes = items.map((i) => i.box).filter(Boolean);
  const centres = strokes.map(({ pts }) => {
    const middle = (axis, from) => {
      const values = pts.map((p) => p[axis]);
      return ((Math.min(...values) + Math.max(...values)) / 2 - from) * shot.scale;
    };
    return [middle(0, shot.x), middle(1, shot.y)];
  });
  const slack = 12 * shot.scale;
  const inside = ([x, y], b) => x > b.x1 - slack && x < b.x2 + slack && y > b.y1 - slack && y < b.y2 + slack;
  const share = (list, test) => list.filter(test).length / (list.length || 1);
  return share(centres, (c) => boxes.some((b) => inside(c, b))) >= 0.7
    && share(boxes, (b) => centres.some((c) => inside(c, b))) >= 0.7;
}

/** Sends the page to the AI and returns its reply, with boxes in image pixels. */
async function readPage({ image, strokes, shot }, tokens, { ai, effort, note = '', extraPrompt = '', extraSchema = {} }) {
  if (typeof image !== 'string' || !image) throw new UserError('Missing image.');
  const size = pngSize(image);
  const claude = ai === 'claude';
  const reply = await ask({
    ai,
    system: (claude ? READ_SYSTEM : READ_SYSTEM.replace(PIXELS, SHARES)) + extraPrompt,
    effort,
    schema: {
      ...READ_SCHEMA,
      properties: { ...READ_SCHEMA.properties, ...extraSchema },
      required: [...READ_SCHEMA.required, ...Object.keys(extraSchema)],
    },
    image,
    text: `${claude ? `The image is ${size.width} x ${size.height} pixels.\n\n` : ''}${note}Passage tokens:\n${
      tokens.map((t) => `${t.index}: ${t.text}`).join('\n')}`,
  });
  if (!claude) {
    for (const { box } of reply.items) {
      if (!box) continue;
      for (const k of ['x1', 'x2']) box[k] *= size.width / 1000;
      for (const k of ['y1', 'y2']) box[k] *= size.height / 1000;
    }
    if (!boxesFit(reply.items, strokes, shot)) {
      console.warn(`${ai} placed the words badly, so the marks aren't drawn on the handwriting`);
      for (const item of reply.items) item.box = null;
    }
  }
  return { reply, size };
}

export async function markHandwriting(body, ai, effort) {
  const { passage } = body;
  if (typeof passage !== 'string' || !passage.trim() || passage.length > 600) throw new UserError('Missing passage.');
  const tokens = tokenize(passage);
  const { reply, size } = await readPage(body, tokens, {
    ai, effort, extraPrompt: `\n\n${MEANINGS_PROMPT}`, extraSchema: MEANINGS_SCHEMA,
  });
  return {
    ...reconcile(tokens, reply.items, size, reply.meanings),
    translation: norm(reply.translation),
  };
}

// ---------------------------------------------------------------- Fix step

/** Marks a second attempt at just the missed words. Typed attempts need no AI. */
export async function markFix(originals, sentence, body, ai, effort) {
  const tokens = originals.map((m, index) => ({ index, text: m.expected, punct: false }));
  if (body.typed !== undefined) {
    checkTyped(body.typed);
    return mergeFix(originals, reconcile(tokens, align(tokens, body.typed), {}).marks);
  }
  const { reply, size } = await readPage(body, tokens, {
    ai, effort, note: `The learner is rewriting only the words they missed in this sentence: ${sentence}\n\n`,
  });
  return mergeFix(originals, reconcile(tokens, reply.items, size).marks);
}

// ---------------------------------------------------------------- typed answers
// Typed text needs no reading, so the server finds the mistakes itself and the
// model only names and explains them.

const MAX_TYPED = 600;

const TYPED_SYSTEM = `A learner typed a French dictée. You get the passage as numbered tokens and the list of their mistakes, already found by comparing the text exactly. Don't add to the list or question it.

- mistakes: one entry for each listed mistake, with the same index.
  type: accent, agreement, homophone, verb, spelling, missing or punctuation.
  accent: only accents or the cedilla differ. agreement: gender or number of an adjective, noun or participle. homophone: a different word that sounds the same (a/à, et/est, ces/ses). verb: wrong verb form or ending. spelling: anything else. Prefer the most instructive of these: "a" for "à" is homophone, "mangé" for "mangées" is agreement. Use punctuation for a wrong mark, and missing for a word or mark left out.
  reason: one short line in English saying why the correct form is right, naming the rule and the word that triggers it, for example "Past participle agrees with les pommes (feminine plural)".

${MEANINGS_PROMPT}`;

const TYPED_SCHEMA = {
  type: 'object',
  properties: {
    mistakes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          type: { type: 'string', enum: ['accent', 'agreement', 'homophone', 'verb', 'spelling', 'missing', 'punctuation'] },
          reason: { type: 'string' },
        },
        required: ['index', 'type', 'reason'],
        additionalProperties: false,
      },
    },
    ...MEANINGS_SCHEMA,
  },
  required: ['mistakes', 'meanings', 'translation'],
  additionalProperties: false,
};

function checkTyped(typed) {
  if (typeof typed !== 'string' || !typed.trim()) throw new UserError('Type your answer first.');
  if (typed.length > MAX_TYPED) throw new UserError('That answer is too long.');
}

export async function markTyped({ passage, typed }, ai) {
  if (typeof passage !== 'string' || !passage.trim() || passage.length > 600) throw new UserError('Missing passage.');
  checkTyped(typed);
  const tokens = tokenize(passage);
  const items = align(tokens, typed);
  const { marks: found } = reconcile(tokens, items, {});
  const wrong = items.filter((item, i) => item.index !== null && found[i].type !== 'correct');

  const reply = await ask({
    ai,
    system: TYPED_SYSTEM,
    effort: 'low',
    schema: TYPED_SCHEMA,
    text: `Passage tokens:\n${tokens.map((t) => `${t.index}: ${t.text}`).join('\n')}\n\nMistakes:\n${
      wrong.map((w) => `${w.index}: ${w.written ? `typed "${w.written}"` : 'left out'} for "${tokens[w.index].text}"`).join('\n') || 'none'}`,
  });
  for (const { index, type, reason } of reply.mistakes) {
    const item = wrong.find((w) => w.index === index);
    if (item) Object.assign(item, { type: item.written ? type : 'missing', reason: norm(reason) });
  }
  return {
    ...reconcile(tokens, items, {}, reply.meanings),
    translation: norm(reply.translation),
  };
}
