// The agent loop, without any interface. Every step is saved before the next one starts, so a task can continue
// after the panel closes, the worker restarts or Chrome crashes. Everything it needs comes in through `deps`.
import { RunLog } from './log.js';
import { LIMIT, estimate, shapeOf, shorten, cutResults, cutPoint, readable, summaryPrompt, opening, notice, rebuild, fade, isPlaceholder } from './compress.js';
import { TASKS, PAUSE_AT, CHECK_START, NO_LIST, nudges, repeats, worthChecking, finalCheck, saysChecked, taskText, mergeTasks, goesOn, planningFacts, listIsStale, listCheck } from './progress.js';
import { PROGRAM, SLOW } from './program.js';

export const MAX_RETRIES = 5, MAX_IMAGES = 8;
const MAX_PARTS = 10; // parts of one reply; stops a model that repeats itself without end
const CUT_OFF = '[Your reply was cut off by the length limit. Continue exactly where it stopped. Do not repeat anything or mention this.]';
const LIMIT_PROGRAM = 660000; // a program ends itself after 10 minutes
const UNKNOWN = 'Outcome unknown: the agent was interrupted while doing this, so it may or may not have happened. It was not repeated. Check first (for example with read_page, list_page_elements, screenshot_page or list_tabs), and only do it again if it clearly did not happen.';
/** What the agent hears about an action that was cut off. A program also says which of its calls had finished. */
const unclear = c => c.finished?.length ? `${UNKNOWN}\nThe program had already finished these calls. Do not do them again; continue with what is left:\n${c.finished.slice(-150).join('\n')}` : UNKNOWN;
const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const newChat = () => ({ v: 1, status: 'idle', reason: '', items: [], itemSeq: 0, files: [], fileSeq: 0, provider: null, inbox: null, pending: null, run: null, runs: [], step: 0, tab: null, cautious: false, restarts: 0, note: '', at: Date.now() });

/** The chat so far as text, for a model that has no history of its own (a different provider, or built-in AI after a restart). */
export function transcript(items, max = 60000) {
  const t = items.map(i => i.type === 'user' ? `User: ${i.text}` : i.type === 'text' ? `You: ${i.text}` : i.type === 'step' ? `You called ${i.name}(${JSON.stringify(i.input ?? {}).slice(0, 1000)})${i.result == null ? '' : ` and got:\n${i.result.slice(0, 3000)}`}` : '').filter(Boolean).join('\n\n');
  return t.length > max ? `[Earlier part left out]\n${t.slice(-max)}` : t;
}
export const retryDelay = (attempt, e = {}) => e.retryAfter ? Math.min(60000, e.retryAfter * 1000) : Math.min(30000, 2000 * 2 ** attempt) * (0.85 + Math.random() * 0.3);

/**
 * deps: { store: {loadChat, saveChat, clearAll, putFile}, makeProvider(saved) → provider, executeTool(name, input, ctx), autoApprove() → bool,
 *   modelImage(file) → {media_type, data}, findTab(tab|null) → {id, url, title}|null, emit(event), version, toolNames, sleep?, limits?, compressAt?, fadeAfter?, listFirst?, tokenBudget?() → tokens per request or 0 }
 */
export class Runner {
  constructor(deps) { this.deps = deps; this.chat = newChat(); this.provider = null; this.abort = null; this.waiter = null; this.driving = null; }

  // ---- Saved state ----
  /** Load the saved chat. `sameSession`: only the worker restarted, so carry on; otherwise Chrome or the extension did, so ask the user. */
  async boot(sameSession) {
    let saved; try { saved = await this.deps.store.loadChat(); } catch { /* storage unavailable: start empty */ }
    if (!saved || saved.v !== 1) return;
    this.chat = saved; if (saved.run) saved.run = RunLog.from(saved.run);
    if (!['running', 'waiting'].includes(saved.status)) return;
    saved.items = saved.items.filter(i => !i.draft);
    const lost = !sameSession || (saved.status === 'running' && ++saved.restarts > 3); // do not loop on a step that keeps killing the worker
    if (lost) {
      for (const c of saved.pending?.calls || []) if (!c.result) { // an old approval no longer counts: the page may be different now
        const i = saved.items.find(i => i.id === c.item); if (c.phase === 'begun') i.state = 'unknown'; else { i.state = 'stopped'; c.phase = 'new'; i.ask = null; }
      }
      this.setStatus('interrupted', `This task was interrupted at step ${Math.max(1, saved.step)}.`);
      await this.save();
    } else if (saved.status === 'running') this.drive();
  }
  async save(chat = this.chat) {
    if (chat !== this.chat) return;
    if (this.provider) chat.provider = this.provider.save();
    chat.at = Date.now();
    try { await this.deps.store.saveChat(chat); }
    catch (e) { if (!this.unsaved) { this.unsaved = true; this.add({ type: 'note', text: `This chat can’t be saved right now (${e?.message || e}), so it may be lost if Chrome closes.` }, chat); } }
  }
  view() {
    const { status, reason, items, files } = this.chat;
    return { status, reason, items, files };
  }
  emit(event, chat) { if (chat === this.chat) this.deps.emit(event); }
  add(item, chat = this.chat) { item.id = ++chat.itemSeq; chat.items.push(item); this.emit({ type: 'item', item }, chat); return item; }
  update(item, patch, chat = this.chat) { Object.assign(item, patch); this.emit({ type: 'item', item }, chat); }
  remove(test, chat = this.chat) { for (const i of chat.items.filter(test)) this.emit({ type: 'remove', id: i.id }, chat); chat.items = chat.items.filter(i => !test(i)); }
  setStatus(status, reason = '', chat = this.chat) { Object.assign(chat, { status, reason }); this.emit({ type: 'status', status, reason }, chat); }
  get busy() { return ['running', 'waiting'].includes(this.chat.status); }

  // ---- Commands ----
  async send(text, uploads = []) {
    text = String(text || '').trim(); if (!text || this.busy) return false;
    const chat = this.chat; this.setStatus('running', '', chat);
    if (chat.run) this.closeRun(chat, 'Discarded by the user');
    const files = uploads.map(u => this.register(u, 'user', chat));
    this.add({ type: 'user', text, files }, chat);
    chat.run = new RunLog({ version: this.deps.version, model: '', request: text, sent: '', system: '', tools: this.deps.toolNames });
    Object.assign(chat, { inbox: { text, files }, step: 0, summaryAfter: 0, cautious: false, restarts: 0, note: '', prior: chat.tasks || chat.prior || null, tasks: null, planned: false, unplanned: 0, autoList: false, programTold: false, taskItem: 0, check: null, pausedFor: '', budgetFrom: 0, loopFrom: 0, loopTold: false, reminded: 0, tab: await this.deps.findTab(null).catch(() => null) });
    await this.save(chat); this.drive(); return true;
  }
  /** Approve or decline the action that is waiting. */
  async answer(itemId, ok) {
    const item = this.chat.items.find(i => i.id === itemId);
    if (this.chat.status !== 'waiting' || !item?.ask || item.ask.answer != null) return;
    item.ask.answer = !!ok; await this.save();
    if (this.waiter) this.waiter(); else this.drive(); // no waiter: the worker slept while the question was open
  }
  async resume() {
    const chat = this.chat; if (!['paused', 'interrupted'].includes(chat.status) || !chat.run) return;
    const restarted = chat.status === 'interrupted';
    this.setStatus('running', '', chat); this.remove(i => i.type === 'foot', chat);
    chat.runs = chat.runs.filter(r => r.id !== chat.run.id);
    chat.run.resumed(chat.at, restarted ? 'interrupted' : { budget: 'paused at the token budget', loop: 'paused for repeating steps' }[chat.pausedFor] || 'paused after an error'); chat.restarts = 0;
    this.add({ type: 'note', text: 'Resumed.' }, chat);
    if (chat.pausedFor === 'budget') chat.budgetFrom = this.spent(chat);
    if (chat.pausedFor === 'loop') { chat.loopFrom = chat.itemSeq; chat.loopTold = false; chat.note = '[You were paused because your steps kept repeating without anything new. The user wants you to go on: use a different way this time, or say what blocks you.]'; }
    chat.pausedFor = '';
    if (restarted) {
      const tab = chat.tab = await this.deps.findTab(chat.tab).catch(() => null);
      chat.note = `[The task was interrupted and has now resumed. Chrome may have restarted, so old tab ids and element ids may be wrong: call list_tabs or list_page_elements again before using them. ${tab ? `This task’s tab is now tab_id ${tab.id}: "${tab.title}" — ${tab.url}` : 'No web page is open.'}${chat.tasks ? `\nYour task list:\n${taskText(chat.tasks)}` : ''}]`;
    }
    await this.save(chat); this.drive();
  }
  async discard() {
    if (!['paused', 'interrupted'].includes(this.chat.status)) return;
    this.closeRun(this.chat, 'Discarded by the user'); this.setStatus('idle'); await this.save();
  }
  stop() {
    if (!this.busy) return;
    if (this.abort) { this.abort.abort(); this.waiter?.(); } else this.drive(true); // nothing is running after a worker restart
  }
  async clear() {
    this.abort?.abort(); this.waiter?.();
    this.provider = this.driving = this.abort = this.waiter = null; this.unsaved = false; this.chat = newChat(); this.deps.emit({ type: 'reset' });
    await this.deps.store.clearAll().catch(() => {});
  }
  /** One request's log, as plain data. */
  log(id) { return [...this.chat.runs, this.chat.run].find(r => r?.id === id) || null; }

  // ---- The loop ----
  drive(stopped = false) {
    if (this.driving) return this.driving;
    const chat = this.chat, abort = this.abort = new AbortController(); if (stopped) abort.abort();
    const done = this.loop(chat, abort.signal).finally(() => { if (this.driving === done) { this.driving = null; this.abort = null; } });
    return this.driving = done;
  }
  async loop(chat, signal) {
    let outcome = '', failed = '', parts = 0, squeezed = false;
    if (chat.status !== 'running') this.setStatus('running', '', chat);
    try {
      const saved = chat.provider;
      const p = this.provider || await this.deps.makeProvider(saved);
      if (chat !== this.chat) return;
      this.provider = p;
      // A model that cannot continue the saved history gets the chat as text instead.
      let retell = !p.continued && (saved || chat.items.filter(i => i.type === 'user').length > 1 || !chat.inbox);
      p.continued = true;
      Object.assign(chat.run, { model: p.label, system: p.system }); this.emit({ type: 'model', label: p.label }, chat);
      if (chat.inbox) { await this.deliver(chat, p, retell); retell = false; }
      for (;;) {
        if (chat.pending) {
          const results = await this.finishPending(chat, signal);
          const extra = [chat.note, nudges(chat)].filter(Boolean).join('\n\n'); chat.note = '';
          if (extra) results.at(-1).text += `\n\n${extra}`;
          if (retell) p.addUser(this.retold(chat)); else p.addToolResults(results);
          retell = false; chat.pending = null; await this.save(chat);
        } else if (retell || chat.note) {
          p.addUser([retell ? this.retold(chat) : '', chat.note].filter(Boolean).join('\n\n')); retell = false; chat.note = ''; await this.save(chat);
        }
        if (signal.aborted) throw Object.assign(new Error('Stopped.'), { aborted: true });
        const checking = !!chat.check?.answer;
        if (checking && (repeats(chat.items, chat.loopFrom) >= PAUSE_AT || await this.overBudget(chat))) { this.dropCheck(chat, 'Ended early'); break; } // the answer is there already
        if (repeats(chat.items, chat.loopFrom) >= PAUSE_AT) throw Object.assign(new Error(`The last ${PAUSE_AT} steps repeated earlier ones and brought nothing new, so the task is paused.`), { pause: 'loop' });
        if (await this.overBudget(chat)) {
          throw Object.assign(new Error(`This request has used ${this.spent(chat).toLocaleString('en-US')} tokens (cached ones count as a tenth), so the task is paused. Resume allows the same amount again. You can change the budget in settings (⚙).`), { pause: 'budget' });
        }
        this.fade(chat, p); await this.compress(chat, p, signal); if (chat !== this.chat) return;
        let res;
        try { res = await this.ask(chat, p, signal, !!chat.check); squeezed = false; }
        catch (e) {
          if (!e?.overflow) throw e;
          if (!squeezed && await this.compress(chat, p, signal, true)) { squeezed = true; continue; }
          throw new Error(`This chat is too long for the model, even after compressing it. Start a new chat, or pick a model with a larger context in settings (⚙). (${e.message})`);
        }
        chat.step++; chat.restarts = 0;
        if (checking && res.stop !== 'pause' && !(res.toolCalls.length && res.toolCalls.every(c => c.name === TASKS))) { // only ticking off tasks is still part of the check
          chat.check = 'done'; chat.run.check = res.checked ? 'Everything was done' : res.toolCalls.length ? 'Something was missing, so the agent went on' : 'The agent corrected its answer';
        }
        if (res.note && !res.checked) this.add({ type: 'note', text: res.note }, chat);
        if (res.toolCalls.length) chat.pending = { calls: res.toolCalls.map(c => ({ ...c, phase: 'new', item: this.add({ type: 'step', call: c.id, name: c.name, input: c.input, state: 'queued' }, chat).id })) };
        parts = res.stop === 'length' ? parts + 1 : 0;
        if (parts >= MAX_PARTS) { this.add({ type: 'note', text: 'This reply is extremely long, so it was ended here.' }, chat); break; }
        if (parts) p.addUser(CUT_OFF);
        else if (res.stop !== 'pause' && !res.toolCalls.length) {
          const stale = listIsStale(chat, chat.items.slice(0, chat.items.findLastIndex(i => i.type === 'user')));
          if (chat.check || !res.said || res.note || !shapeOf(p.kind) || !(stale || worthChecking(chat)) || await this.overBudget(chat)) break; // the last reply is saved together with the end of the task
          chat.check = { answer: res.said }; p.addUser(stale ? listCheck(chat.prior) : finalCheck(chat));
        }
        await this.save(chat); // the reply and the calls it asks for are saved together
      }
    } catch (e) {
      const text = e?.message || String(e);
      if (chat.check?.answer && !e?.pause) { // only the check was cut off: the answer stands
        this.dropCheck(chat, e?.aborted ? 'Stopped by the user' : `Could not be done: ${text}`);
        this.add({ type: 'note', text: e?.aborted ? 'Stopped the final check. The answer above stands.' : `The final check could not be done (${text}). The answer above stands.` }, chat);
      } else if (e?.pause) { chat.pausedFor = e.pause; failed = text; outcome = text; }
      else if (e?.aborted) { outcome = 'Stopped by the user'; this.add({ type: 'note', text: 'Stopped.' }, chat); if (chat.inbox) this.forget(chat); }
      else { failed = text; outcome = `Error: ${text}`; this.add({ type: 'error', text }, chat); }
    }
    this.finishRun(chat, outcome);
    if (failed) this.setStatus('paused', chat.pausedFor ? failed : 'The task is paused. Nothing is lost.', chat); else { chat.run = null; this.setStatus('idle', '', chat); }
    await this.save(chat);
  }
  /** End the check without its answer, and take the question back out of the model's history. */
  dropCheck(chat, why) {
    const p = this.provider, last = p?.messages?.at(-1); chat.check = 'done'; chat.run.check = why;
    if (last?.role === 'user' && shapeOf(p.kind)?.said(last).text.startsWith(CHECK_START)) p.messages.pop();
  }
  /** Tokens for the budget. Cached input is what the provider had already read: it costs about a tenth. */
  spent(chat) { const t = chat.run.totals; return Math.round(t.input - t.cached * 0.9 + t.output); }
  async overBudget(chat) { const limit = await this.deps.tokenBudget?.() || 0; return limit > 0 && this.spent(chat) - (chat.budgetFrom || 0) >= limit; }
  retold(chat) { return `[This chat continues from an earlier session. What happened so far:]\n\n${transcript(chat.items)}${chat.tasks ? `\n\nYour task list:\n${taskText(chat.tasks)}` : ''}\n\n[Continue with the user’s last request.]`; }
  /** Hand the user's message to the model, with what is open and attached. */
  async deliver(chat, p, retell) {
    const { text, files } = chat.inbox, recs = files.map(id => chat.files.find(f => f.id === id)), tab = chat.tab;
    const pics = recs.filter(f => f.type.startsWith('image/')), images = []; let unseen = '';
    if (pics.length && !await p.canSeeImages()) unseen = `${p.label} can’t see images. It can still convert, resize or edit them with tools.`;
    else if (pics.length) {
      const failed = pics.slice(MAX_IMAGES).map(f => f.name);
      for (const f of pics.slice(0, MAX_IMAGES)) try { images.push({ ...await this.deps.modelImage(f), id: f.id }); } catch { failed.push(f.name); }
      if (failed.length) unseen = `The agent can’t see ${failed.join(', ')}. ${pics.length > MAX_IMAGES ? `It can look at ${MAX_IMAGES} images per message. ` : ''}Tools can still use ${failed.length === 1 ? 'it' : 'them'}.`;
    }
    if (unseen) this.add({ type: 'note', text: unseen }, chat);
    const last = chat.items.findLastIndex(i => i.type === 'user');
    const facts = planningFacts(chat, chat.items.slice(0, last)) || (this.deps.listFirst ? `[From the app: if this needs a tool, call ${TASKS} first, together with that tool.]` : '');
    const sent = [facts, tab ? `[Active tab: "${tab.title}" — ${tab.url} (tab_id ${tab.id})]` : '[No web page is open]',
      recs.length ? `[Files attached: ${recs.map(f => `${f.id} ${f.name} (${f.type || 'unknown'}, ${size(f.size)})`).join('; ')}]` : '',
      images.length ? `[Images shown to you, in order: ${images.map(i => i.id).join(', ')}]` : '', unseen ? `[${unseen}]` : ''].filter(Boolean).join('\n') + `\n\n${text}`;
    const before = retell ? transcript(chat.items.slice(0, last)) : '';
    chat.run.sent = before ? `[Earlier in this chat:]\n\n${before}\n\n[The user’s new message:]\n${sent}` : sent;
    p.addUser(chat.run.sent, images); chat.inbox = null; chat.note = ''; await this.save(chat);
  }
  /** One model call. `checking`: this is the final check, so a reply that only says all is well is not shown. */
  ask(chat, p, signal, checking = false) {
    return this.retrying(chat, p.messages?.length, signal, async call => {
      const draft = {}, size = p.messages ? this.rawSize(p) : 0;
      const show = (type, d) => { if (!draft[type]) draft[type] = this.add({ type, text: '', draft: true }, chat); this.update(draft[type], { text: draft[type].text + d }, chat); };
      let held = checking; if (checking) call.kind = 'check';
      const res = await p.step({ signal, onThinking: d => { call.thinking += d; show('thinking', d); }, onText: d => {
        call.text += d; if (!held) return show('text', d);
        if (saysChecked(call.text) === 'no') { held = false; show('text', call.text); }
      } });
      if (held) res.checked = !res.toolCalls.length;
      res.said = draft.text?.id;
      Object.assign(call, { ms: Date.now() - call.at, usage: res.usage, note: res.note });
      if (size && res.usage?.input) chat.ratio = Math.min(3, Math.max(0.7, res.usage.input / size)); // how far off the estimate was
      if (draft.thinking) this.update(draft.thinking, { draft: false }, chat);
      if (draft.text) this.update(draft.text, { draft: false, say: !!res.toolCalls.length }, chat); // text before a tool call is a progress note
      return res;
    });
  }
  /** Temporary failures are retried; a half-finished reply is thrown away first. */
  async retrying(chat, messages, signal, once) {
    for (let attempt = 0; ; attempt++) {
      const call = chat.run.startCall(messages);
      try { const res = await once(call); this.remove(i => i.type === 'retry', chat); return res; }
      catch (e) {
        call.ms = Date.now() - call.at;
        const again = !e.aborted && !signal.aborted && e.retryable && attempt < (e.maxRetries ?? MAX_RETRIES);
        this.remove(i => i.type === 'retry' || (again && i.draft), chat); for (const i of chat.items) delete i.draft;
        if (!again) throw signal.aborted ? Object.assign(new Error('Stopped.'), { aborted: true }) : e;
        const ms = retryDelay(attempt, e), of = e.maxRetries ?? MAX_RETRIES;
        call.note = `Failed: ${e.message} Tried again.`; chat.run.retries++;
        this.add({ type: 'retry', text: `${e.message} Trying again in ${Math.max(1, Math.round(ms / 1000))}s (${attempt + 1} of ${of}).` }, chat);
        await this.pause(ms, signal);
      }
    }
  }

  // ---- Context compression. It changes only the model's history; chat.items and the logs keep everything. ----
  rawSize(p, messages = p.messages) { return estimate(p.system) + estimate(p.tools || []) + estimate(messages); }
  /** Shorten long texts that were used some rounds ago. The saved chat keeps them, and read_earlier_result reads them. */
  fade(chat, p) {
    const age = this.deps.fadeAfter; if (age === 0 || !shapeOf(p.kind) || !p.messages) return;
    const steps = chat.items.filter(i => i.type === 'step'), byCall = new Map(steps.map((i, n) => [i.call, { step: n + 1, result: i.result }])), now = chat.items.findLast(i => i.type === 'user');
    const { messages, count, saved } = fade(p.kind, p.messages, {
      call: id => { const hit = id && byCall.get(id); return hit?.result == null ? null : hit; },
      message: (t, role) => { const hit = chat.items.findLast(i => i !== now && i.text?.trim().length > 500 && i.type === (role === 'assistant' ? 'text' : 'user') && t.includes(i.text.trim())); return hit ? { id: hit.id, text: hit.text.trim() } : null; },
    }, age);
    if (count) { p.messages = messages; (chat.run.shortened ??= []).push({ call: chat.run.calls.length, count, saved }); }
  }
  /** Make the history smaller when it is over the limit, or (`hard`) when the model refused it. → whether anything changed */
  async compress(chat, p, signal, hard = false) {
    if (p.refresh) return this.refresh(chat, p, hard);
    if (!shapeOf(p.kind) || p.messages.at(-1)?.role === 'assistant') return false;
    const ratio = chat.ratio || 1, tokens = v => Math.round(estimate(v) * ratio), size = m => Math.round(this.rawSize(p, m) * ratio), before = size(p.messages), base = size([]);
    const window = await p.window?.(); if (chat !== this.chat) return false;
    let limit = Math.min(this.deps.compressAt ?? LIMIT, window ? Math.max(window * 0.7, base + 1500) : Infinity);
    if (hard) limit = Math.min(limit, base + (before - base) / 2); else if (before <= limit) return false;
    const steps = chat.items.filter(i => i.type === 'step'), byCall = new Map(steps.map((i, n) => [i.call, { step: n + 1, name: i.name, result: i.result }]));
    const find = id => { const hit = id && byCall.get(id); return hit?.result == null ? null : hit; };
    const old = p.messages; let { messages, steps: shortened } = shorten(p.kind, old, find, hard ? 1 : undefined), summary = '', summarized = 0;
    if (size(messages) > limit * 0.6 && (hard || !(chat.step < chat.summaryAfter))) {
      const at = cutPoint(p.kind, messages, (limit - base) * 0.2, tokens), part = old.slice(0, at);
      if (tokens(part) - (old[0].role === 'system' ? tokens(old[0]) : 0) > Math.min(3000, (limit - base) * 0.2)) {
        const wait = this.add({ type: 'compress', text: 'Compressing the earlier conversation…', draft: true }, chat);
        try {
          const prompt = summaryPrompt(readable(p.kind, part, find, limit * 0.8, tokens));
          summary = await this.retrying(chat, 1, signal, async call => { call.kind = 'summary'; const r = await p.complete(prompt, { signal }); Object.assign(call, { ms: Date.now() - call.at, usage: r.usage, text: r.text }); if (!r.text.trim()) throw new Error('The model sent an empty summary.'); return r.text; });
        } catch (e) {
          if (e.aborted) throw e;
          chat.run.calls.at(-1).note = `The summary failed: ${e.message}`; chat.summaryAfter = chat.step + 5; // go on without it, and do not try on every step
        } finally { this.remove(i => i === wait || i.id === wait.id, chat); }
        if (chat !== this.chat) return false;
        if (summary) {
          const shape = shapeOf(p.kind); summarized = Math.max(0, ...part.flatMap(m => shape.results(m)).map(r => find(r.id)?.step || 0), chat.summarized || 0);
          messages = rebuild(p.kind, messages, at, opening({ requests: chat.items.filter(i => i.type === 'user').map(i => i.text), files: chat.files, tab: chat.tab, tasks: chat.tasks || chat.prior, summary }));
          shortened = shortened.filter(n => n > summarized);
        }
      }
    }
    for (const max of [40000, 20000, 10000, 5000, 2000, 1000]) { if (size(messages) <= limit) break; const cut = cutResults(p.kind, messages, find, max); messages = cut.messages; shortened = [...shortened, ...cut.steps]; }
    if (!shortened.length && !summary) return false;
    messages = [...messages]; messages.push(shapeOf(p.kind).append(messages.pop(), notice({ shortened, summarized })));
    p.messages = messages; if (summary) chat.summarized = summarized;
    await this.compressed(chat, before, size(messages), summary); return true;
  }
  /** A model that keeps its own history (Chrome built-in AI) starts again from a short retelling when it is nearly full. */
  async refresh(chat, p, hard) {
    const room = p.room(); if (!room || (!hard && room.used <= room.window * 0.7)) return false;
    const last = chat.items.findLast(i => i.type === 'user')?.text || '';
    p.refresh(); p.addUser(`${notice({})}

The user’s request: ${last.slice(0, 2000)}

What happened so far:
${transcript(chat.items, Math.max(1500, Math.round(room.window * 0.6)))}

[Continue with the user’s request.]`);
    await this.compressed(chat, room.used); return true;
  }
  async compressed(chat, before, after, summary = '') {
    const n = x => x.toLocaleString('en-US');
    (chat.run.compressions ??= []).push({ call: chat.run.calls.length, before, after, summary });
    this.add({ type: 'compress', text: `Compressed the earlier conversation to save tokens${after ? `: about ${n(before)} → ${n(after)}` : ''}. The full chat is still saved.` }, chat);
    await this.save(chat); // old history until here, new history from here
  }
  pause(ms, signal) {
    if (this.deps.sleep) return this.deps.sleep(ms);
    return new Promise(r => { const t = setTimeout(r, ms); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
  }

  // ---- Tool calls ----
  async finishPending(chat, signal) {
    for (const call of chat.pending.calls) {
      if (call.result) continue;
      const item = chat.items.find(i => i.id === call.item);
      if (call.phase === 'begun') { chat.cautious = true; this.settle(chat, call, item, { text: unclear(call), isError: true }, 'unknown', 0); await this.save(chat); continue; }
      if (signal.aborted) { this.settle(chat, call, item, { text: 'Not run: the user pressed Stop.', isError: true }, 'stopped', 0); continue; }
      await this.runCall(chat, call, item, signal); await this.save(chat);
    }
    return chat.pending.calls.map(c => ({ id: c.id, name: c.name, ...c.result }));
  }
  async runCall(chat, call, item, signal) {
    const at = Date.now(); let declined = false, over = false, timer, expire, out;
    const limit = this.deps.limits?.[call.name] ?? (call.name === PROGRAM ? LIMIT_PROGRAM : SLOW.has(call.name) ? 300000 : 60000);
    const late = new Promise((_, no) => { expire = () => { over = true; no(new Error(call.phase === 'begun' ? UNKNOWN.replace('the agent was interrupted while doing this', `this took longer than ${limit / 1000} seconds`) : `This took longer than ${limit / 1000} seconds, so it was given up. The page may be frozen or showing a dialog.`)); }; });
    late.catch(() => {});
    const clock = on => { clearTimeout(timer); if (on) timer = setTimeout(expire, limit); };
    const current = () => { if (over || chat !== this.chat) throw new Error('This task has ended.'); };
    const ctx = {
      files: new Map(chat.files.map(f => [f.id, f])), tab: chat.tab,
      autoApprove: await this.deps.autoApprove() && !chat.cautious, // after an unclear outcome, always ask
      setTab: tab => { chat.tab = tab; },
      setTasks: (list, plan) => { current(); return this.setTasks(chat, list, plan); },
      earlier: n => { const s = chat.items.filter(i => i.type === 'step')[n - 1]; return s?.result == null ? null : { name: s.name, input: s.input, result: s.result }; },
      message: id => chat.items.find(i => i.id === id && ['user', 'text'].includes(i.type)),
      step: chat.items.filter(i => i.type === 'step').indexOf(item) + 1, signal,
      ownTab: id => (chat.opened || []).includes(id), opened: id => { (chat.opened ??= []).push(id); },
      /** Keeps what a program has done so far, in case it is cut off. */
      record: async (line, progress) => { current(); if (line) (call.finished ??= []).push(line); this.update(item, { progress }, chat); await this.save(chat); },
      askAgain: async text => { const first = item.ask; item.ask = null; const ok = await ctx.confirm(text); item.ask = first; declined = false; return ok; }, // the answer belongs to one call of a program, not to the program
      addFile: async (blob, name, note, origin = 'tool') => { current(); return ctx.keepFile({ ...await this.deps.store.putFile(blob, name), note }, origin); },
      keepFile: (stored, origin = 'tool') => { current(); const id = this.register(stored, origin, chat), f = chat.files.find(x => x.id === id); ctx.files.set(id, f); return f; },
      confirm: async (text, more) => { clock(false); const ok = await this.approval(chat, item, text, signal, more); current(); declined = !ok; clock(true); return ok; },
      begin: async () => { current(); call.phase = 'begun'; await this.save(chat); }, // from here on it must not be repeated by itself
    };
    call.phase = 'started'; this.update(item, { state: 'running' }, chat); await this.save(chat);
    const waits = call.name !== TASKS && this.needsList(chat);
    if (call.invalid) out = { text: call.invalid, isError: true };
    else if (waits) out = { text: NO_LIST, isError: true };
    else if (call.name !== 'read_earlier_result' && isPlaceholder(JSON.stringify(call.input ?? {}).replace(/\\n/g, ' '))) out = { text: 'Not run: the input contains a text that was truncated in your context, not the full text. Get the full text with read_earlier_result first, or use a tool that works on the page or file itself.', isError: true };
    else {
      clock(true);
      try { out = await Promise.race([this.deps.executeTool(call.name, call.input, ctx), late]); }
      catch (e) { out = { text: `Error: ${e.message}`, isError: true }; }
      over = true; clock(false);
      if (out.isError && call.phase === 'begun' && /^Error: Outcome unknown/.test(out.text)) chat.cautious = true;
    }
    this.settle(chat, call, item, out, waits && !call.invalid ? 'waiting for list' : declined ? (signal.aborted ? 'stopped' : 'declined') : out.stopped ? 'stopped' : out.isError ? 'failed' : 'done', Date.now() - at);
  }
  settle(chat, call, item, out, state, ms) {
    call.result = { text: out.text, isError: !!out.isError, images: out.images };
    const files = (out.files || []).map(f => f.id);
    this.update(item, { state, result: out.full ?? out.text, files, ...(out.partial ? { partial: out.partial } : {}), perm: !!out.isError && /needs permission/i.test(out.text) }, chat);
    chat.run.calls.at(-1)?.tools.push({ name: call.name, input: call.input, result: out.text, state, approval: item.ask?.answer ? 'approved by the user' : '', ms, images: out.images?.length || 0, files: (out.files || []).map(f => `${f.name} (${size(f.size)})`) });
  }
  /** Save the model's list for this request: the old one changed, or a fresh one. → what to tell the model */
  setTasks(chat, list, plan) {
    const go = chat.planned || (plan ? plan !== 'new' : goesOn(list, chat.prior)), { tasks, text } = mergeTasks(list, chat.planned ? chat.tasks : go ? chat.prior || [] : []);
    if (!chat.planned && !go) chat.workFrom = chat.items.findLast(i => i.type === 'user')?.id || 0;
    Object.assign(chat, { tasks, planned: true, autoList: false }); const shown = chat.items.find(i => i.id === chat.taskItem);
    if (shown) this.update(shown, { tasks }, chat); else chat.taskItem = this.add({ type: 'tasks', tasks }, chat).id;
    return text;
  }
  /** No tool runs before there is a list. A model that ignores this twice gets a one-line list from the request. */
  needsList(chat) {
    if (!this.deps.listFirst || chat.planned || chat.pending?.calls.some(c => c.name === TASKS && !c.invalid && !c.result)) return false;
    if (chat.unplannedAt !== chat.step) { chat.unplannedAt = chat.step; chat.unplanned = (chat.unplanned || 0) + 1; }
    if (chat.unplanned <= 2) return true;
    const text = chat.items.findLast(i => i.type === 'user')?.text.replace(/\s+/g, ' ').slice(0, 150) || 'The request';
    this.setTasks(chat, [{ text, status: 'doing' }], chat.prior?.some(t => t.status === 'todo' || t.status === 'doing') ? 'extend' : 'new'); chat.autoList = true; return false;
  }
  /** Ask the user. The question and the answer are saved, so either may outlive this worker. */
  async approval(chat, item, text, signal, more) {
    if (item.ask?.text !== text || item.ask.answer == null) {
      this.update(item, { state: 'waiting', ask: { text, ...more, answer: null } }, chat); this.setStatus('waiting', '', chat); await this.save(chat);
      while (item.ask.answer == null && !signal.aborted) await new Promise(r => { this.waiter = r; });
      this.waiter = null;
      if (item.ask.answer == null) item.ask.answer = false;
      this.setStatus('running', '', chat);
    }
    this.update(item, { state: 'running' }, chat); return item.ask.answer && !signal.aborted;
  }
  register(stored, origin, chat) { const id = `f${++chat.fileSeq}`, f = { ...stored, id, origin }; chat.files.push(f); this.emit({ type: 'file', file: f }, chat); return id; }

  // ---- Ending a request ----
  finishRun(chat, outcome) {
    const run = chat.run; if (!run) return;
    if (chat.autoList && !outcome) { // the app wrote this list, so the app ticks it off
      const tasks = chat.tasks = chat.tasks.map(t => t.status === 'doing' ? { ...t, status: 'done' } : t), shown = chat.items.find(i => i.id === chat.taskItem); if (shown) this.update(shown, { tasks }, chat);
    }
    run.files = chat.items.slice(chat.items.findLastIndex(i => i.type === 'user')).flatMap(i => i.type === 'step' ? i.files || [] : []).map(id => chat.files.find(f => f.id === id)?.name).filter(Boolean);
    run.tasks = chat.tasks; run.end(outcome || 'Finished');
    this.remove(i => i.type === 'foot' && i.run === run.id, chat);
    chat.runs = [...chat.runs.filter(r => r.id !== run.id), run].slice(-50);
    this.add({ type: 'foot', run: run.id, text: run.summary }, chat);
  }
  /** Leave an unfinished request behind. The model hears about it as text next time. */
  closeRun(chat, outcome) {
    for (const i of chat.items) if (i.type === 'step' && i.result == null) {
      const begun = chat.pending?.calls.find(c => c.item === i.id)?.phase === 'begun';
      this.update(i, { state: begun ? 'unknown' : 'stopped', result: begun ? unclear(chat.pending.calls.find(c => c.item === i.id)) : 'Not run: the user ended the task.' }, chat);
    }
    this.finishRun(chat, outcome); chat.run = null; chat.note = '';
    if (chat.pending || chat.inbox) this.forget(chat);
  }
  forget(chat) { chat.pending = chat.inbox = chat.provider = null; if (chat === this.chat) this.provider = null; }
}
