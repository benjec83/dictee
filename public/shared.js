// Used by both the page and the server, so they always agree.

// [fewest, most] words, counting space-separated words.
export const LENGTHS = { short: [5, 8], medium: [9, 12], long: [13, 20] };
/** How much is read out at a time: more words are harder to hold in your head. */
export const CHUNKS = { small: [2, 3], medium: [4, 6], large: [7, 10] };

/**
 * How a mark counts after your own corrections. `override` means "the app
 * misread this": the word becomes correct, or an extra word is ignored.
 */
export const typeOf = (m) => (!m.override ? m.type : m.type === 'extra' ? 'ignored' : 'correct');

/** Positions of the words to rewrite in the Fix step: missed or unreadable, and not fixed yet. */
export const toFix = (marks) => marks.flatMap((m, i) =>
  (m.expected && !m.punct && !m.fixed && typeOf(m) !== 'correct' ? [i] : []));
