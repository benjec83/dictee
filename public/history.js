// The History screen: error patterns first, then past sessions.
import { TYPES } from './review.js';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function table(headings, rows) {
  return el('table', {},
    el('thead', {}, el('tr', {}, ...headings.map((h) => el('th', { textContent: h, scope: 'col' })))),
    el('tbody', {}, ...rows.map((cells) => el('tr', {},
      ...cells.map((c) => (c instanceof Node ? c : el('td', { textContent: c })))))));
}

const when = (iso) => new Date(iso).toLocaleString(undefined, {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});

export function renderHistory(root, data, onOpen) {
  root.replaceChildren();
  const add = (title, ...content) => root.append(el('h2', { textContent: title }), ...content);
  const note = (textContent) => el('p', { className: 'note', textContent });

  if (!data.sessions.length) {
    add('Nothing here yet', note('Finish a dictée and it will be saved here.'));
    return;
  }

  if (data.types.length) {
    add('Errors by type', table(['Type', 'All sessions', `Last ${data.recentCount}`], data.types.map((t) => {
      const name = el('td', { className: 'swatch', textContent: TYPES[t.type].label });
      name.style.setProperty('--c', TYPES[t.type].color);
      return [name, t.all, t.recent];
    })));
  }
  if (data.tenses.length) {
    add('Words correct by tense', table(['Tense', 'Sessions', 'Correct', ''], data.tenses.map((t) => [
      t.tense, t.sessions, `${t.correct} of ${t.words}`, `${Math.round((100 * t.correct) / t.words)}%`,
    ])));
  }
  add('Trouble words', data.words.length
    ? table(['Word', 'Missed', 'Seen', 'Right since'], data.words.map((w) => [w.word, w.missed, w.seen, w.rightSince]))
    : note('Words you miss two or more times will appear here.'));

  if (data.readers.length) {
    add('How well the app reads your writing',
      table(['AI', 'Words read', 'You corrected'], data.readers.map((r) => [r.ai, r.words, r.misread])),
      note('The goal is fewer than 1 correction in 20 words.'));
  }

  const error = el('p', { className: 'error' });
  error.setAttribute('role', 'alert');
  add('Sessions', error, ...data.sessions.map((s) => el('button', { className: 'session', onclick: () => onOpen(s.id, error) },
    el('span', { className: 'when', textContent: when(s.date) }),
    el('span', { className: 'text' }, el('span', { textContent: s.text, lang: 'fr' }),
      el('br'), el('span', { className: 'hint', textContent: `${s.level} · ${s.tense}${s.input === 'keyboard' ? ' · typed' : ''}` })),
    el('strong', { textContent: s.score.percent === null ? '–' : `${s.score.percent}%` }))));
}
