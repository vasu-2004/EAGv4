// Keeps long tasks on track: the to-do list of each request, the check before finishing, and noticing when nothing new happens or work repeats.
import { findSeries, describeSeries, repeatedWork } from './series.js';
export const TASKS = 'update_tasks', CHECKED = 'CHECKED';
export const HINT_AT = 6, PAUSE_AT = 12;   // steps in a row that brought nothing new
const REMIND_AFTER = 8, CHECK_FROM = 5, MAX_TASKS = 40; // steps without a list update; tool calls that make a request worth checking
const MARK = { todo: 'to do', doing: 'doing', done: 'done', skipped: 'skipped' };

/** Check a list from the model. */
export function cleanTasks(list) {
  if (!Array.isArray(list) || !list.length) throw new Error('Send the whole list, with at least one task.');
  if (list.length > MAX_TASKS) throw new Error(`Use at most ${MAX_TASKS} tasks. Put small ones together.`);
  return list.map((t, i) => {
    const text = String(t?.text || '').trim().slice(0, 200), status = t?.status, note = String(t?.note || '').trim().slice(0, 300);
    if (!text) throw new Error(`Task ${i + 1} has no text.`);
    if (!MARK[status]) throw new Error(`Task ${i + 1}: status must be one of ${Object.keys(MARK).join(', ')}.`);
    if (status === 'skipped' && !note) throw new Error(`Task ${i + 1} is skipped: say why in note.`);
    return { ...(t.id == null || t.id === '' ? {} : { id: String(t.id) }), text, status, note };
  });
}
const isOpen = t => t.status === 'todo' || t.status === 'doing';
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
/**
 * The model's list → the list to keep. `base` is the list it changes (empty for a new task).
 * Finished tasks that were left out come back ticked, open ones stay open, and every task keeps its id.
 */
export function mergeTasks(list, base = []) {
  const old = base.map((t, i) => ({ id: String(i + 1), ...t })), used = new Set(), n = { reopened: 0, added: 0 };
  let next = Math.max(0, ...old.map(t => +t.id || 0));
  const out = cleanTasks(list).map(t => {
    const free = old.filter(o => !used.has(o.id)), was = free.find(o => o.id === t.id) || free.find(o => same(o.text, t.text));
    if (was) { used.add(was.id); if (!isOpen(was) && isOpen(t)) n.reopened++; } else n.added++;
    return { ...t, id: was ? was.id : String(++next) };
  });
  const left = old.filter(o => !used.has(o.id)), kept = left.filter(isOpen), at = o => old.indexOf(o);
  for (const o of left) { const i = out.findIndex(t => { const b = old.find(x => x.id === t.id); return !b || at(b) > at(o); }); out.splice(i < 0 ? out.length : i, 0, o); }
  while (out.length > MAX_TASKS) { const i = out.findIndex(t => !isOpen(t)); if (i < 0) break; out.splice(i, 1); }
  const count = s => out.filter(t => t.status === s).length, open = out.filter(isOpen).length;
  const says = [`${count('done')} done`, count('skipped') && `${count('skipped')} skipped`, n.reopened && `${n.reopened} reopened`, base.length && n.added && `${n.added} added`, `${open} open`].filter(Boolean).join(', ');
  return { tasks: out, text: `Task list saved: ${open ? `${open} of ${out.length} still open` : 'nothing left open'} (${says}).\n${taskText(out)}${kept.length ? `\nYou left out open tasks (${kept.map(t => t.id).join(', ')}), so they were kept. If one is no longer needed, mark it skipped and say why.` : ''}` };
}
/** Does this list go on with `prior`? Used when the model does not say so. */
export const goesOn = (list, prior) => Array.isArray(list) && !!prior?.some((o, i) => list.some(t => (t?.id != null && String(t.id) === (o.id ?? String(i + 1))) || same(String(t?.text || ''), o.text)));
export const openTasks = tasks => (tasks || []).filter(t => t.status === 'todo' || t.status === 'doing');
export const taskText = tasks => tasks.map((t, i) => `${t.id ?? i + 1}. [${MARK[t.status]}] ${t.text}${t.note ? ` (${t.note})` : ''}`).join('\n');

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
  if (!chat.programTold && !steps.some(s => s.name === 'run_program')) {
    const round = repeatedWork(steps);
    if (round) {
      const series = findSeries(steps.filter(s => s.name === 'open_tab').map(s => s.input?.url || ''), 2); chat.programTold = true;
      out.push(`[You have now done the same steps for two items: ${round.join(' → ')}. ${series ? `${describeSeries(series)} ` : ''}If more items need these same steps, and you do not have to judge each one yourself, do all the others with one run_program.]`);
    }
  }
  return out.join('\n\n');
}

export const worthChecking = chat => (chat.tasks?.length || 0) >= 2 || stepsOf(chat.items).filter(s => s.name !== TASKS).length >= CHECK_FROM;
const cut = (t, n) => t.length > n ? `${t.slice(0, n)}…` : t;
/** Results since item `from` that did not hold everything, newest last. */
export const partials = (items, from = 0) => {
  let n = 0; const out = []; for (const i of items) if (i.type === 'step') { n++; if (i.id > from && i.partial) out.push(`step ${n}, ${i.name}: ${i.partial}`); }
  return out.slice(-12);
};
export const CHECK_START = '[Check before finishing.';
export function finalCheck(chat) {
  const asked = chat.items.filter(i => i.type === 'user').map(i => i.text), cutOff = partials(chat.items, chat.workFrom), tasks = chat.tasks;
  return `${CHECK_START} This message is from the app, not from the user, who has already seen your reply above. Compare what you delivered with everything the user asked for in this chat that still applies, not only the newest message:
${asked.slice(-20).map((t, i, all) => `${i + 1}. ${cut(t, i === all.length - 1 ? 4000 : 1000)}`).join('\n')}
Count something as done only if a tool result or your reply above shows it, in the form the user asked for: a summary is not the full content, and part of a list is not the whole list.${tasks?.length ? `\nYour task list:\n${taskText(tasks)}` : ''}${cutOff.length ? `\nThese results did not show everything. Something you did not see there may still exist:\n${cutOff.map(t => `- ${t}`).join('\n')}` : ''}
- If everything is done, or you are waiting for the user’s answer, or the rest cannot be done and your reply says so: answer with the single word ${CHECKED} and nothing else.${openTasks(tasks).length ? ` First bring the task list up to date with ${TASKS}.` : ''}
- If a part is missing or wrong: do it now with tools, then give the complete final reply. Do not mention this check.]`;
}

// ---- Planning: what the model gets with each message, so that its list starts from the true state ----
/** `before`: the items up to the new message. */
export function planningFacts(chat, before) {
  const last = chat.runs.at(-1); if (!last || !before.some(i => i.type === 'user')) return '';
  const said = before.findLast(i => i.type === 'text' && !i.say)?.text || '', prior = chat.tasks || chat.prior; let n = 0;
  const steps = before.filter(i => i.type === 'step').map(i => ({ ...i, n: ++n })).filter(i => i.id > (chat.workFrom || 0) && i.name !== TASKS), line = s => cut(String(s.result || '').replace(/\s+/g, ' ').trim(), 200);
  const done = steps.filter(s => s.state === 'done' && (s.files?.length || s.name === 'save_to_downloads')).slice(-30).map(s => `- step ${s.n}, ${s.name}: ${line(s)}`);
  const bad = steps.filter(s => ['failed', 'declined', 'stopped', 'unknown'].includes(s.state)).slice(-8).map(s => `- step ${s.n}, ${s.name}, ${s.state}${s.ask?.text ? ` (you asked: ${cut(s.ask.text, 200)})` : ''}: ${line(s)}`), part = partials(before, chat.workFrom).map(t => `- ${t}`);
  return `[Where things stand. From the app, not from the user.
How the last request ended: ${last.outcome}
What you last told the user: ${said ? `"${said.length > 2000 ? `…${said.slice(-2000)}` : said}"` : 'nothing'}
${prior?.length ? `Your task list so far:\n${taskText(prior)}` : 'There is no task list yet.'}${done.length ? `\nFiles made or saved:\n${done.join('\n')}` : ''}${bad.length ? `\nNot done:\n${bad.join('\n')}` : ''}${part.length ? `\nResults that did not show everything:\n${part.join('\n')}` : ''}
If the user’s new message below needs work, first call ${TASKS} with plan "continue" (it answers you or goes on with this work), "extend" (it also asks for something new) or "new" (another task). Correct the list where the facts or the user say otherwise. If the message asks for nothing, such as "thanks", only reply.]`;
}
export const NO_LIST = `Not run yet: first write your task list for the user’s newest message with ${TASKS}, then call this tool again. Both calls can be in the same reply.`;
const POLITE = /^[\s\p{P}\p{S}]*((many |much )?thanks?( you)?( so much| a lot)?|thx|ty|ok(ay)?|great|nice|cool|perfect|awesome|good( job| work)?|well done|got it|super|bye|👍)([\s\p{P}\p{S}]+((many |much )?thanks?( you)?( so much| a lot)?|great|nice|cool|perfect|awesome|good( job| work)?|well done|got it|bye))*[\s\p{P}\p{S}]*$/iu;
/** The user answered a question of the agent and the agent replied without touching a list that still has open tasks. */
export const listIsStale = (chat, before) => !chat.planned && openTasks(chat.prior).length > 0 && /\?/.test((before.findLast(i => i.type === 'text')?.text || '').slice(-600)) && !POLITE.test(chat.items.findLast(i => i.type === 'user')?.text || '');
export const listCheck = prior => `${CHECK_START} This message is from the app, not from the user, who has already seen your reply above. Your task list still has open tasks:
${taskText(prior)}
If the user’s newest message changes it (something is done, no longer wanted, or new), update it with ${TASKS} and plan "continue" or "extend". Then, or if nothing changes, answer with the single word ${CHECKED} and nothing else.]`;

/** 'yes' · 'no' · 'maybe' while the reply is still coming in */
export function saysChecked(text) {
  const t = text.replace(/^[\s*_`"'#]+/, ''); return t.startsWith(CHECKED) ? 'yes' : CHECKED.startsWith(t) ? 'maybe' : 'no';
}
