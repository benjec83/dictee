// Home Assistant's AI services return plain text, so the JSON in it has to be
// found and checked here. (Claude's replies are already held to the schema.)

/** The JSON object in a reply that may also have ``` fences or chat around it. */
export function extractJson(text) {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON in the reply');
  return JSON.parse(text.slice(start, end + 1));
}

/** Covers the parts of JSON Schema that lib/ai.js uses. Extra properties are fine. */
export function matches(schema, value) {
  if (schema.anyOf) return schema.anyOf.some((s) => matches(s, value));
  if (schema.enum && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case 'null': return value === null;
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isFinite(value);
    case 'array': return Array.isArray(value) && value.every((v) => matches(schema.items, v));
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        && (schema.required || []).every((k) => Object.hasOwn(value, k))
        && Object.entries(schema.properties).every(([k, s]) => !Object.hasOwn(value, k) || matches(s, value[k]));
    default: return false;
  }
}
