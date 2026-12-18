// Small strict validator for the JSON Schema vocabulary used in schema.json.
export function validate(value, schema, path = '$') {
  const fail = message => { throw Error(`${path}: ${message}`); };
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected object');
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) fail(`missing ${key}`);
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, key)) { if (schema.additionalProperties === false) fail(`unexpected ${key}`); }
      else validate(value[key], schema.properties[key], `${path}.${key}`);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) fail('expected array');
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) fail('wrong array length');
    value.forEach((item, i) => validate(item, schema.items, `${path}.${i}`));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') fail('expected string');
    if ([...value].length < (schema.minLength ?? 0) || [...value].length > (schema.maxLength ?? Infinity)) fail('wrong string length');
  }
  return value;
}
export function validateCards(value, schema, passage, count) {
  validate(value, schema);
  if (value.cards.length !== count) throw Error('Incorrect card count');
  const questions = new Set();
  for (const card of value.cards) {
    if (['question','answer','evidence','subject'].some(k => !card[k].trim())) throw Error('Blank card field');
    if (!passage.includes(card.evidence)) throw Error('Evidence is not in the source');
    const q = card.question.trim().toLowerCase();
    if (questions.has(q)) throw Error('Duplicate question');
    questions.add(q);
  }
  return value;
}
export async function readEvents(response, onEvent) {
  if (!response.ok) throw Error(`Bridge returned ${response.status}. Check that the local helper is running.`);
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value, {stream: !done});
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        if (line.trim()) onEvent(JSON.parse(line));
      }
      if (done) break;
    }
    if (buffer.trim()) onEvent(JSON.parse(buffer));
  } finally { reader.releaseLock(); }
}
