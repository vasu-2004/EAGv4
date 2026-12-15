function sourceLink(url, answer) {
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol)) throw Error('Unsupported source');
  u.hash = u.hash.split(':~:')[0] + ':~:text=' +
    encodeURIComponent(answer.replace(/\s+/g, ' ')).replaceAll('-', '%2D');
  return u.href;
}
function matches(card, query) {
  return [card.question, card.answer, card.title, card.url].join(' ').toLowerCase()
    .includes(query.trim().toLowerCase());
}
function markdown(deck) {
  const escape = s => s.replace(/[\\`*_{}\[\]()<>#+.!|~-]/g, '\\$&');
  return '# Recall\n\n' + deck.map(c =>
    '## ' + escape(c.question.replace(/\s+/g,' ')) + '\n\n> ' +
    escape(c.answer).replaceAll('\n','\n> ') + '\n\n[Source](<' +
    sourceLink(c.url,c.answer) + '>)\n').join('\n');
}
function advance(queue, again) {
  const [first, ...rest] = queue;
  return again ? [...rest, first] : rest;
}
