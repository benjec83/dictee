// Session history: one JSON file per session, so it's easy to back up or move.
// Everything except the pen strokes is also kept in memory for the stats.
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';

export class History {
  #dir;
  #sessions = new Map(); // id -> session without strokes
  #queue = Promise.resolve(); // corrections run one at a time

  constructor(dir) {
    this.#dir = dir;
  }

  #file(id) {
    return path.join(this.#dir, `${id}.json`);
  }

  #remember({ strokes, ...rest }) {
    this.#sessions.set(rest.id, rest);
  }

  async #write(session) {
    // Write then rename, so a crash can't leave a half-written session.
    const temp = `${this.#file(session.id)}.tmp`;
    await writeFile(temp, JSON.stringify(session));
    await rename(temp, this.#file(session.id));
    this.#remember(session);
  }

  async load() {
    await mkdir(this.#dir, { recursive: true });
    const names = (await readdir(this.#dir)).filter((n) => n.endsWith('.json')).sort();
    for (const name of names) {
      try {
        const session = JSON.parse(await readFile(path.join(this.#dir, name), 'utf8'));
        if (`${session.id}.json` !== name || !Array.isArray(session.marks)) throw new Error('not a session');
        this.#remember(session);
      } catch (err) {
        console.warn(`Skipped ${name}: ${err.message}`);
      }
    }
    return this.#sessions.size;
  }

  /** Oldest first. */
  list() {
    return [...this.#sessions.values()];
  }

  async add(session) {
    const date = new Date().toISOString();
    const id = `${date.replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
    await this.#write({ ...session, id, date });
    return id;
  }

  /** The full session with strokes, or null. Only known ids reach the disk. */
  async get(id) {
    if (!this.#sessions.has(id)) return null;
    return JSON.parse(await readFile(this.#file(id), 'utf8'));
  }

  /** Records or removes "the app misread this" on one mark. */
  setOverride(id, index, on) {
    return this.#update(id, ({ marks }) => {
      const mark = marks[index];
      if (!mark || mark.type === 'correct') return false;
      if (on) mark.override = true; else delete mark.override;
      return true;
    });
  }

  /** Records which missed words were written correctly in the Fix step. */
  setFixed(id, indexes) {
    return this.#update(id, ({ marks }) => {
      for (const i of indexes) marks[i].fixed = true;
      return true;
    });
  }

  /** Resolves to the saved session, or null if it isn't there or `change` returns false. */
  #update(id, change) {
    const job = this.#queue.then(async () => {
      const session = await this.get(id);
      if (!session || !change(session)) return null;
      await this.#write(session);
      return session;
    });
    this.#queue = job.catch(() => {});
    return job;
  }
}
