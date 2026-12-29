// Keeps long tasks on track: the task list, the check before finishing, and noticing when nothing new happens.
export const TASKS = 'update_tasks', CHECKED = 'CHECKED';
export const HINT_AT = 6, PAUSE_AT = 12;   // steps in a row that brought nothing new
const REMIND_AFTER = 8, CHECK_FROM = 5;    // steps without a list update; tool calls that make a request worth checking
const MARK = { todo: 'to do', doing: 'doing', done: 'done', skipped: 'skipped' };

/** Check a list from the model. */
export function cleanTasks(list) {
  if (!Array.isArray(list) || !list.length) throw new Error('Send the whole list, with at least one task.');
  if (list.length > 30) throw new Error('Use at most 30 tasks. Put small ones together.');
  return list.map((t, i) => {
    const text = String(t?.text || '').trim().slice(0, 200), status = t?.status, note = String(t?.note || '').trim().slice(0, 300);
    if (!text) throw new Error(`Task ${i + 1} has no text.`);
    if (!MARK[status]) throw new Error(`Task ${i + 1}: status must be one of ${Object.keys(MARK).join(', ')}.`);
    if (status === 'skipped' && !note) throw new Error(`Task ${i + 1} is skipped: say why in note.`);
    return { text, status, note };
  });
}
export const openTasks = tasks => (tasks || []).filter(t => t.status === 'todo' || t.status === 'doing');
export const taskText = tasks => tasks.map((t, i) => `${i + 1}. [${MARK[t.status]}] ${t.text}${t.note ? ` (${t.note})` : ''}`).join('\n');

/** The steps of the newest request that have a result. */
export const stepsOf = items => items.slice(items.findLastIndex(i => i.type === 'user') + 1).filter(i => i.type === 'step' && i.result != null);

/** How many of the latest steps in a row repeated an earlier call and got the same result. Only steps after item `from` count. */
export function repeats(items, from = 0) {
  const seen = new Set(); let row = 0;
  for (const s of stepsOf(items)) {
    const key = JSON.stringify([s.name, s.input, s.result]);
    if (!seen.has(key)) { seen.add(key); if (s.name !== TASKS) row = 0; } // a changed list alone is not progress
    else if (s.id > from) row++;
  }
  return row;
}
/** Messages for the agent after its newest results. `chat` remembers what was already said. */
export function nudges(chat) {
  const out = [], steps = stepsOf(chat.items), row = repeats(chat.items, chat.loopFrom);
  if (!row) chat.loopTold = false;
  else if (row >= HINT_AT && !chat.loopTold) { chat.loopTold = true; out.push(`[Your last ${row} steps repeated earlier ones and brought nothing new. Do not repeat them again. Try a different way, or tell the user what blocks you.]`); }
  const last = Math.max(steps.findLastIndex(s => s.name === TASKS) + 1, chat.reminded || 0);
  if (openTasks(chat.tasks).length && steps.length - last >= REMIND_AFTER) { chat.reminded = steps.length; out.push(`[Your task list has not changed for ${REMIND_AFTER} steps. Bring it up to date with ${TASKS} in your next step, then go on:\n${taskText(chat.tasks)}]`); }
  return out.join('\n\n');
}

export const worthChecking = chat => !!chat.tasks?.length || stepsOf(chat.items).filter(s => s.name !== TASKS).length >= CHECK_FROM;
export const CHECK_START = '[Check before finishing.';
export const finalCheck = tasks => `${CHECK_START} This message is from the app, not from the user, who has already seen your reply above. Compare your work with every part of the user’s newest request. Count something as done only if a tool result or your reply above shows it.${tasks?.length ? `\nYour task list:\n${taskText(tasks)}` : ''}
- If everything is done, or you are waiting for the user’s answer, or the rest cannot be done and your reply says so: answer with the single word ${CHECKED} and nothing else.${openTasks(tasks).length ? ` First bring the task list up to date with ${TASKS}.` : ''}
- If a part is missing or wrong: do it now with tools, then give the complete final reply. Do not mention this check.]`;
/** 'yes' · 'no' · 'maybe' while the reply is still coming in */
export function saysChecked(text) {
  const t = text.replace(/^[\s*_`"'#]+/, ''); return t.startsWith(CHECKED) ? 'yes' : CHECKED.startsWith(t) ? 'maybe' : 'no';
}
