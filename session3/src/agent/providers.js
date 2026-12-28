// Model back-ends for the agent. Each keeps its own conversation history and exposes:
//   save() → plain data that the next `history` can continue from, continued: false until it has the chat's history,
//   errors carry retryable (and retryAfter in seconds, maxRetries) when trying again may help,
//   window() → the model's context limit in tokens, or null; complete(prompt, { signal }) → { text, usage }: one call outside the chat, without tools,
//   overflow is set on an error when the conversation is too long for the model,
//   addUser(text, images:[{media_type, data}]), canSeeImages(), step({ onText, onThinking, signal }) → { toolCalls:[{id,name,input}], stop ('length': cut off, the runner asks for the rest), note, usage: {input, output, cached, thinking} or null }, addToolResults(results)
import Anthropic from '@anthropic-ai/sdk';
import { AGENT_TOOLS, validateInput } from './tools.js';

export const CLAUDE_MODELS = [
  ['claude-opus-5-6', 'Claude Opus 5.6 (most capable)'],
  ['claude-sonnet-5-6', 'Claude Sonnet 5.6 (faster)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (cheapest)'],
];

const NO_ROOM = 'The model reached its length limit before it could answer. Try a smaller request, or pick another model.';
/** An error that is worth trying again. */
const temporary = (message, extra) => Object.assign(new Error(message), { retryable: true }, extra);
const TOO_LONG = /too long|context.{0,20}(length|window|size|limit)|(maximum|max).{0,20}tokens|input token count/i;
const dropped = e => e instanceof TypeError || /network|terminated|fetch/i.test(e?.message || ''); // the connection broke mid-reply
/** Continue a saved history when it came from the same kind of provider. */
function restore(p, saved) { p.continued = saved?.kind === p.kind; if (p.continued) p.messages = saved.messages; }

// ---------------- Claude (Anthropic API, your own key) ----------------
export class ClaudeProvider {
  constructor({ apiKey, model = 'claude-opus-5-6', effort = 'medium', system, saved }) {
    this.client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 0 }); // the runner retries, so the user can see it
    this.model = model; this.effort = effort; this.system = system; this.messages = [];
    // eager_input_streaming streams large tool inputs as they are written; inputs are validated before use.
    this.tools = AGENT_TOOLS.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema, eager_input_streaming: true }));
    this.kind = 'claude'; restore(this, saved);
  }
  save() { return { kind: this.kind, messages: this.messages }; }
  get label() { return CLAUDE_MODELS.find(m => m[0] === this.model)?.[1] || this.model; }
  async canSeeImages() { return true; }
  async window() { return 200000; } // every offered model has at least this
  addUser(text, images = []) {
    this.messages.push({ role: 'user', content: images.length ? [...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } })), { type: 'text', text }] : text });
  }
  addToolResults(results) {
    this.messages.push({ role: 'user', content: results.map(r => ({
      type: 'tool_result', tool_use_id: r.id, is_error: !!r.isError,
      content: r.images?.length ? [{ type: 'text', text: r.text }, ...r.images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } }))] : r.text,
    })) });
  }
  async complete(prompt, { signal }) {
    try {
      const msg = await this.client.messages.stream({ model: this.model, max_tokens: 8000, thinking: { type: 'adaptive' }, output_config: { effort: 'low' }, messages: [{ role: 'user', content: prompt }] }, { signal }).finalMessage();
      return { text: msg.stop_reason === 'refusal' ? '' : msg.content.filter(b => b.type === 'text').map(b => b.text).join(''), usage: this.usage(msg.usage) };
    } catch (e) { throw friendlyClaudeError(e); }
  }
  usage(u) { // Claude counts cached input separately; add it back
    const cached = u.cache_read_input_tokens || 0;
    return { input: u.input_tokens + cached + (u.cache_creation_input_tokens || 0), output: u.output_tokens, cached, thinking: u.output_tokens_details?.thinking_tokens || 0 };
  }
  async step({ onText, onThinking, signal }, retried = false) {
    const params = {
      model: this.model, max_tokens: 16000, system: this.system, tools: this.tools, messages: this.messages,
      thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: this.effort },
      cache_control: { type: 'ephemeral' }, // automatic prompt caching of the growing conversation
    };
    // Server-side refusal fallback (Haiku 5.5 has none).
    if (!this.model.startsWith('claude-haiku')) Object.assign(params, { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    let msg;
    try {
      const stream = this.client.beta.messages.stream(params, { signal });
      stream.on('text', d => onText?.(d));
      stream.on('thinking', d => onThinking?.(d));
      msg = await stream.finalMessage();
    } catch (e) {
      // A truncated streamed tool input surfaces as a JSON parse error from the stream helper: re-issue once.
      if (!retried && !(e instanceof Anthropic.APIError) && /JSON/i.test(e?.message || '')) return this.step({ onText, onThinking, signal }, true);
      throw friendlyClaudeError(e);
    }
    this.messages.push({ role: 'assistant', content: msg.content }); // keep thinking/fallback blocks unchanged
    return { ...this.outcome(msg), usage: this.usage(msg.usage) };
  }
  outcome(msg) {
    switch (msg.stop_reason) {
      case 'tool_use': return { stop: 'tool_use', toolCalls: msg.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input, invalid: validateInput(b.name, b.input) })) };
      case 'pause_turn': return { stop: 'pause', toolCalls: [] };
      case 'end_turn': case 'stop_sequence': return { stop: 'end', toolCalls: [] };
      case 'max_tokens': { // keep only the finished text: a half-written tool call would make the history invalid
        const content = msg.content.filter(b => b.type === 'text' && b.text.trim()); this.messages.pop();
        if (!content.length) return { stop: 'end', toolCalls: [], note: NO_ROOM };
        this.messages.push({ role: 'assistant', content }); return { stop: 'length', toolCalls: [] };
      }
      case 'refusal': { this.messages.pop(); return { stop: 'end', toolCalls: [], note: `The model declined this request${msg.stop_details?.explanation ? ': ' + msg.stop_details.explanation : '.'}` }; }
      case 'model_context_window_exceeded': this.messages.pop(); throw Object.assign(new Error('The conversation is too long for this model.'), { overflow: true });
      default: return { stop: 'end', toolCalls: [], note: `Stopped (${msg.stop_reason}).` };
    }
  }
}
function friendlyClaudeError(e) {
  if (e instanceof Anthropic.APIUserAbortError) return Object.assign(new Error('Stopped.'), { aborted: true });
  if (e instanceof Anthropic.AuthenticationError) return new Error('Your Claude API key was rejected. Check it in Settings → AI agent.');
  if (e instanceof Anthropic.PermissionDeniedError) return new Error('This API key cannot use that model. Pick another model in Settings.');
  if (e instanceof Anthropic.NotFoundError) return new Error('Model not found for this key. Pick another model in Settings.');
  if (e instanceof Anthropic.RateLimitError) return temporary('Rate limited by the Claude API.', { retryAfter: Number(e.headers?.get?.('retry-after')) || undefined });
  if (e instanceof Anthropic.APIError && (e.status === 413 || (e.status === 400 && TOO_LONG.test(e.message)))) return Object.assign(new Error('The conversation is too long for this model.'), { overflow: true });
  if (e instanceof Anthropic.BadRequestError) return new Error('Claude rejected the request: ' + e.message);
  if (e instanceof Anthropic.APIConnectionError) return temporary('Could not reach the Claude API. Check your connection.');
  if (e instanceof Anthropic.APIError) return Object.assign(new Error(`Claude API error ${e.status ?? ''}: ${e.message}`), { retryable: e.status == null || e.status >= 500 || e.status === 408 || e.status === 409 });
  return dropped(e) ? temporary('The connection to the Claude API dropped.') : e;
}

// ---------------- Ollama (local models on your computer) ----------------
export class OllamaProvider {
  constructor({ url = 'http://localhost:11434', model = 'qwen3:8b', system, saved }) {
    this.url = url.replace(/\/+$/, ''); this.model = model; this.system = system;
    this.messages = [{ role: 'system', content: system }];
    this.tools = AGENT_TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    this.kind = 'ollama'; restore(this, saved);
  }
  save() { return { kind: this.kind, messages: this.messages }; }
  get label() { return `Ollama · ${this.model}`; }
  async canSeeImages() {
    try { const r = await fetch(this.url + '/api/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: this.model }) }); return !!(await r.json()).capabilities?.includes('vision'); }
    catch { return false; }
  }
  addUser(text, images = []) { this.messages.push({ role: 'user', content: text, ...(images.length ? { images: images.map(i => i.data) } : {}) }); }
  addToolResults(results) { for (const r of results) this.messages.push({ role: 'tool', tool_name: r.name, tool_call_id: r.id, content: r.text.slice(0, 24000) }); }
  /** The size Ollama loaded the model with, which is often far below what the model could do. Known once it is loaded. */
  async window() {
    try { const { models } = await (await fetch(this.url + '/api/ps')).json(); return models.find(m => [m.name, m.model].some(n => n === this.model || n === `${this.model}:latest`))?.context_length || null; }
    catch { return null; }
  }
  async complete(prompt, { signal }) { const { content, usage } = await this.request([{ role: 'user', content: prompt }], undefined, { signal }); return { text: content.replace(/<think>[\s\S]*?<\/think>/g, ''), usage }; }
  async step({ onText, signal }) {
    const { content, calls, usage } = await this.request(this.messages, this.tools, { onText, signal });
    // ids are made here, because Ollama's replies may have none and results must find their call later
    const made = calls.map(c => ({ ...c, id: `call_${crypto.randomUUID()}` }));
    this.messages.push({ role: 'assistant', content, tool_calls: made.length ? made : undefined });
    const toolCalls = made.map(c => { const input = typeof c.function.arguments === 'string' ? safeJSON(c.function.arguments) : c.function.arguments; return { id: c.id, name: c.function.name, input, invalid: validateInput(c.function.name, input) }; });
    return { stop: toolCalls.length ? 'tool_use' : 'end', toolCalls, usage };
  }
  async request(messages, tools, { onText, signal }) {
    let res;
    try { res = await fetch(this.url + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: this.model, messages, tools, stream: true }), signal }); }
    catch (e) { if (e.name === 'AbortError') throw Object.assign(new Error('Stopped.'), { aborted: true }); throw new Error(`Could not reach Ollama at ${this.url}. Is it running? Start it with OLLAMA_ORIGINS="chrome-extension://*" so the extension may connect.`); }
    if (res.status === 403) throw new Error('Ollama refused the extension. Restart Ollama with OLLAMA_ORIGINS="chrome-extension://*".');
    if (!res.ok) { const why = (await res.text()).slice(0, 200); throw Object.assign(new Error(`Ollama error ${res.status}: ${why}`), { retryable: res.status >= 500, maxRetries: 2, overflow: res.status === 400 && TOO_LONG.test(why) }); }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '', content = '', usage = null; const calls = [];
    for (;;) {
      const { value, done } = await reader.read().catch(e => { throw e.name === 'AbortError' ? Object.assign(new Error('Stopped.'), { aborted: true }) : temporary('The connection to Ollama dropped.', { maxRetries: 2 }); }); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        const ev = JSON.parse(line); if (ev.error) throw new Error('Ollama: ' + ev.error);
        if (ev.message?.content) { content += ev.message.content; onText?.(ev.message.content); }
        for (const c of ev.message?.tool_calls || []) calls.push(c);
        if (ev.done && ev.eval_count != null) usage = { input: ev.prompt_eval_count || 0, output: ev.eval_count, cached: 0, thinking: 0 };
      }
    }
    return { content, calls, usage };
  }
}

// ---------------- Gemini, Vertex AI or your own model, through the local helper (bridge/) ----------------
// Chrome starts the helper on demand (native messaging). It holds the API key or Google sign-in, so the extension never sees them.
const HELPER = 'com.toolnest.helper';
let port = null, seq = 0; const pending = new Map(); // request number (rid) → { onMessage, reject }
function helperError(why = '') {
  if (/not found|forbidden/i.test(why)) return new Error('The Toolnest helper is not set up for this copy of Toolnest. Run "python bridge/install.py" once in the session3 folder, then try again.');
  return temporary(`The Toolnest helper stopped. If it keeps happening, run "python bridge/install.py" in the session3 folder.${why ? ` (${why})` : ''}`, { maxRetries: 2 });
}
/** Close the helper once nothing needs it. */
export function restHelper() { if (!pending.size) dropHelper(); }
function dropHelper(error) {
  port?.disconnect(); port = null;
  for (const p of [...pending.values()]) p.reject(error);
}
/** Send one request; onEvent sees each reply and the promise resolves with the last one ("models" or "done"). */
function callHelper(request, { onEvent, signal } = {}) {
  return new Promise((resolve, reject) => {
    const aborted = () => Object.assign(new Error('Stopped.'), { aborted: true });
    if (signal?.aborted) return reject(aborted());
    const rid = ++seq, stop = () => dropHelper(aborted());
    const settle = fn => v => { pending.delete(rid); signal?.removeEventListener('abort', stop); fn(v); };
    const ok = settle(resolve), fail = settle(reject);
    pending.set(rid, { reject: fail, onMessage: m => {
      if (m.type === 'error') return fail(Object.assign(new Error(m.message), { retryable: !!m.retryable, overflow: !!m.overflow }));
      onEvent?.(m);
      if (m.type === 'done' || m.type === 'models') ok(m);
    } });
    signal?.addEventListener('abort', stop, { once: true });
    try {
      if (!port) {
        const p = port = chrome.runtime.connectNative(HELPER);
        p.onMessage.addListener(m => pending.get(m.rid)?.onMessage(m));
        p.onDisconnect.addListener(() => { const e = helperError(chrome.runtime.lastError?.message); if (port === p) { port = null; dropHelper(e); } });
      }
      port.postMessage({ ...request, rid });
    } catch (e) { fail(helperError(e.message)); }
  });
}
export function bridgeModels() {
  if (!pending.size) dropHelper(); // a fresh start picks up changes to bridge/.env
  return callHelper({ type: 'models' });
}
export class BridgeProvider {
  constructor({ model, label, system, saved }) { this.model = model; this.label = label || model || 'Local helper'; this.system = system; this.messages = []; this.kind = 'bridge'; restore(this, saved); }
  save() { return { kind: this.kind, messages: this.messages }; }
  get tools() { return AGENT_TOOLS; }
  info() { return this.known ??= callHelper({ type: 'models' }).then(({ models, default_model }) => models.find(m => m.id === (this.model || default_model)) || {}).catch(e => { this.known = null; throw e; }); }
  async canSeeImages() { return (await this.info()).vision !== false; }
  async window() { return (await this.info().catch(() => ({}))).context_window || null; }
  async complete(prompt, { signal }) {
    let text = ''; const { usage = null } = await callHelper({ type: 'chat', model: this.model || null, system: 'You write short, exact notes.', messages: [{ role: 'user', text: prompt }], tools: [] }, { signal, onEvent: ev => { if (ev.type === 'text') text += ev.text; } });
    return { text, usage };
  }
  addUser(text, images = []) { this.messages.push({ role: 'user', text, images: images.map(({ media_type, data }) => ({ media_type, data })) }); }
  addToolResults(results) {
    // Models require one result per call, so calls skipped by Stop are answered too.
    const calls = this.messages.at(-1)?.tool_calls || [], byCall = new Map(results.map(r => [r.id, r]));
    this.messages.push({ role: 'tool', results: calls.map(c => {
      const r = byCall.get(c.id) || { text: 'Not run: the user pressed Stop.', isError: true };
      return { id: c.id, name: c.name, text: r.text, is_error: !!r.isError, images: r.images || [] };
    }) });
  }
  async step({ onText, signal }) {
    let text = ''; const calls = [], seen = new Set(this.messages.flatMap(m => (m.tool_calls || []).map(c => c.id))); // some servers repeat ids
    const { finish, usage = null } = await callHelper({ type: 'chat', model: this.model || null, system: this.system, messages: this.messages, tools: AGENT_TOOLS }, { signal, onEvent: ev => {
      if (ev.type === 'text') { text += ev.text; onText?.(ev.text); }
      if (ev.type === 'tool_call') calls.push({ id: seen.has(ev.id) ? `local_${crypto.randomUUID()}` : ev.id, name: ev.name, args: ev.args, signature: ev.signature });
    } });
    if (text || calls.length) this.messages.push({ role: 'assistant', text, tool_calls: calls });
    if (calls.length) return { stop: 'tool_use', usage, toolCalls: calls.map(c => ({ id: c.id, name: c.name, input: c.args, invalid: validateInput(c.name, c.args) })) };
    if (finish === 'length' && text) return { stop: 'length', toolCalls: [], usage };
    const note = finish === 'length' ? NO_ROOM : finish !== 'stop' ? `The model stopped early (${finish || 'no reason given'}). Try rephrasing, or pick another model.` : text ? undefined : 'The model sent an empty reply. Try again, or pick another model.';
    return { stop: 'end', toolCalls: [], note, usage };
  }
}

// ---------------- Chrome built-in AI (Gemini Nano, on-device) ----------------
// Uses the Prompt API with a JSON response constraint to pick one tool per step.
export class ChromeAIProvider {
  constructor({ system }) { this.kind = 'chrome'; this.continued = false; this.system = system; this.session = null; this.pending = null; }
  save() { return { kind: this.kind }; } // its history lives in the session, so a restart retells the chat as text
  get label() { return 'Chrome built-in AI (on-device)'; }
  static async availability() {
    if (typeof LanguageModel === 'undefined') return 'unavailable';
    try { return await LanguageModel.availability(); } catch { return 'unavailable'; }
  }
  async ensure(signal) {
    if (this.session) return;
    const list = AGENT_TOOLS.map(t => `- ${t.name}: ${t.description} Arguments: ${JSON.stringify(Object.fromEntries(Object.entries(t.input_schema.properties).map(([k, v]) => [k, v.type])))}${t.input_schema.required?.length ? ' required: ' + t.input_schema.required.join(', ') : ''}`).join('\n');
    this.session = await LanguageModel.create({ signal, initialPrompts: [{ role: 'system', content: `${this.system}\n\nYou can call one tool per step. Tools:\n${list}\n\nAlways answer with JSON: {"tool": "<tool name or none>", "args": {…}, "reply": "<message for the user when tool is none>"}.` }] });
  }
  async canSeeImages() { return false; }
  room() { const s = this.session, window = s?.contextWindow ?? s?.inputQuota; return window ? { window, used: s.contextUsage ?? s.inputUsage ?? 0 } : null; }
  refresh() { this.session?.destroy?.(); this.session = null; }
  addUser(text) { this.pending = text; }
  addToolResults(results) { this.pending = results.map(r => `Result of ${r.name}${r.isError ? ' (error)' : ''}:\n${r.text.slice(0, 3500)}`).join('\n\n') + '\n\nContinue: call another tool or reply to the user.'; }
  async step({ onText, signal }) {
    await this.ensure(signal);
    const schema = { type: 'object', properties: { tool: { type: 'string', enum: ['none', ...AGENT_TOOLS.map(t => t.name)] }, args: { type: 'object' }, reply: { type: 'string' } }, required: ['tool'] };
    let raw;
    try { raw = await this.session.prompt(this.pending, { responseConstraint: schema, signal }); }
    catch (e) { if (e.name === 'AbortError') throw Object.assign(new Error('Stopped.'), { aborted: true }); throw Object.assign(new Error('Chrome built-in AI failed: ' + e.message), { overflow: e.name === 'QuotaExceededError' }); }
    const r = safeJSON(raw) || { tool: 'none', reply: raw };
    if (r.tool && r.tool !== 'none') return { stop: 'tool_use', toolCalls: [{ id: 'nano_' + Date.now(), name: r.tool, input: r.args || {}, invalid: validateInput(r.tool, r.args || {}) }] };
    onText?.(r.reply || '(no reply)');
    return { stop: 'end', toolCalls: [] };
  }
}
function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }
