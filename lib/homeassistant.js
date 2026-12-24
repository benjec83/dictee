// Uses the AI services set up in Home Assistant, through its AI Task feature.
// Only available as an add-on, where the Supervisor provides the token.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';

const API = process.env.HA_API || 'http://supervisor/core/api';
const MEDIA = process.env.MEDIA_DIR || '/media';
const GENERATE_DATA = 1, SUPPORT_ATTACHMENTS = 2; // Home Assistant's feature flags

export const available = () => Boolean(process.env.SUPERVISOR_TOKEN);

async function call(url, options = {}, timeout = 10_000) {
  const res = await fetch(`${API}/${url}`, {
    ...options,
    signal: AbortSignal.timeout(timeout),
    headers: { Authorization: `Bearer ${process.env.SUPERVISOR_TOKEN}`, 'Content-Type': 'application/json' },
  });
  const text = await res.text();
  if (res.status === 502) { // what the Supervisor says until Home Assistant is fully up
    throw Object.assign(new Error('Home Assistant is still starting up, which can take several minutes'), { starting: true });
  }
  if (!res.ok) {
    let message = text;
    try { message = JSON.parse(text).message || text; } catch { /* plain text */ }
    throw new Error(message.slice(0, 300) || `error ${res.status}`);
  }
  return JSON.parse(text);
}

/** AI Task entities that can write text: { id, name, images }. */
export async function listAIs() {
  const states = await call('states');
  return states
    .filter((s) => s.entity_id.startsWith('ai_task.') && (s.attributes.supported_features & GENERATE_DATA))
    .map((s) => ({
      id: s.entity_id,
      name: s.attributes.friendly_name || s.entity_id,
      images: Boolean(s.attributes.supported_features & SUPPORT_ATTACHMENTS),
    }));
}

/** Sends one request to an AI Task entity and returns its reply as text. */
export async function generate({ id, instructions, image }) {
  const data = { task_name: 'Dictée', entity_id: id, instructions };
  let file;
  try {
    if (image) {
      // Home Assistant only accepts attachments from its media folder, so the
      // page is put there for the length of the request.
      const name = `${randomUUID()}.png`;
      file = path.join(MEDIA, 'dictee', name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, Buffer.from(image, 'base64'));
      data.attachments = [{
        media_content_id: `media-source://media_source/local/dictee/${name}`, media_content_type: 'image/png',
      }];
    }
    const reply = await call('services/ai_task/generate_data?return_response',
      { method: 'POST', body: JSON.stringify(data) }, 120_000);
    const result = reply.service_response?.data;
    return typeof result === 'string' ? result : JSON.stringify(result ?? '');
  } finally {
    if (file) await unlink(file).catch(() => {});
  }
}
