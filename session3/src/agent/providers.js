// Model back-ends for the agent. Each keeps its own conversation history and exposes:
//   addUser(text), step({ onText, onThinking, signal }) → { toolCalls:[{id,name,input}], stop, note }, addToolResults(results)
import Anthropic from '@anthropic-ai/sdk';
import { AGENT_TOOLS, validateInput } from './tools.js';

export const CLAUDE_MODELS = [
  ['claude-opus-5-6', 'Claude Opus 5.6 (most capable)'],
  ['claude-sonnet-5-6', 'Claude Sonnet 5.6 (faster)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (cheapest)'],
];

// ---------------- Claude (Anthropic API, your own key) ----------------
export class ClaudeProvider {
  constructor({ apiKey, model = 'claude-opus-5-6', effort = 'medium', system }) {
    this.client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
    this.model = model; this.effort = effort; this.system = system; this.messages = [];
    // eager_input_streaming streams large tool inputs as they are written; inputs are validated before use.
    this.tools = AGENT_TOOLS.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema, eager_input_streaming: true }));
  }
  get label() { return CLAUDE_MODELS.find(m => m[0] === this.model)?.[1] || this.model; }
  addUser(text) { this.messages.push({ role: 'user', content: text }); }
  addToolResults(results) {
    this.messages.push({ role: 'user', content: results.map(r => ({
      type: 'tool_result', tool_use_id: r.id, is_error: !!r.isError,
      content: r.images?.length ? [{ type: 'text', text: r.text }, ...r.images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } }))] : r.text,
    })) });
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
    switch (msg.stop_reason) {
      case 'tool_use': return { stop: 'tool_use', toolCalls: msg.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input, invalid: validateInput(b.name, b.input) })) };
      case 'pause_turn': return { stop: 'pause', toolCalls: [] };
      case 'end_turn': case 'stop_sequence': return { stop: 'end', toolCalls: [] };
      case 'max_tokens': return { stop: 'end', toolCalls: [], note: 'The reply hit the length limit. Ask me to continue.' };
      case 'refusal': { this.messages.pop(); return { stop: 'end', toolCalls: [], note: `The model declined this request${msg.stop_details?.explanation ? ': ' + msg.stop_details.explanation : '.'}` }; }
      default: return { stop: 'end', toolCalls: [], note: `Stopped (${msg.stop_reason}).` };
    }
  }
}
function friendlyClaudeError(e) {
  if (e instanceof Anthropic.APIUserAbortError) return Object.assign(new Error('Stopped.'), { aborted: true });
  if (e instanceof Anthropic.AuthenticationError) return new Error('Your Claude API key was rejected. Check it in Settings → AI agent.');
  if (e instanceof Anthropic.PermissionDeniedError) return new Error('This API key cannot use that model. Pick another model in Settings.');
  if (e instanceof Anthropic.NotFoundError) return new Error('Model not found for this key. Pick another model in Settings.');
  if (e instanceof Anthropic.RateLimitError) return new Error('Rate limited by the Claude API. Wait a moment and try again.');
  if (e instanceof Anthropic.BadRequestError) return new Error('Claude rejected the request: ' + e.message);
  if (e instanceof Anthropic.APIConnectionError) return new Error('Could not reach the Claude API. Check your connection.');
  if (e instanceof Anthropic.APIError) return new Error(`Claude API error ${e.status ?? ''}: ${e.message}`);
  return e;
}

// ---------------- Ollama (local models on your computer) ----------------
export class OllamaProvider {
  constructor({ url = 'http://localhost:11434', model = 'qwen3:8b', system }) {
    this.url = url.replace(/\/+$/, ''); this.model = model;
    this.messages = [{ role: 'system', content: system }];
    this.tools = AGENT_TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  }
  get label() { return `Ollama · ${this.model}`; }
  addUser(text) { this.messages.push({ role: 'user', content: text }); }
  addToolResults(results) { for (const r of results) this.messages.push({ role: 'tool', tool_name: r.name, content: r.text.slice(0, 24000) }); }
  async step({ onText, signal }) {
    let res;
    try { res = await fetch(this.url + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: this.model, messages: this.messages, tools: this.tools, stream: true }), signal }); }
    catch (e) { if (e.name === 'AbortError') throw Object.assign(new Error('Stopped.'), { aborted: true }); throw new Error(`Could not reach Ollama at ${this.url}. Is it running? Start it with OLLAMA_ORIGINS="chrome-extension://*" so the extension may connect.`); }
    if (res.status === 403) throw new Error('Ollama refused the extension. Restart Ollama with OLLAMA_ORIGINS="chrome-extension://*".');
    if (!res.ok) throw new Error(`Ollama error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '', content = ''; const calls = [];
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        const ev = JSON.parse(line); if (ev.error) throw new Error('Ollama: ' + ev.error);
        if (ev.message?.content) { content += ev.message.content; onText?.(ev.message.content); }
        for (const c of ev.message?.tool_calls || []) calls.push(c);
      }
    }
    this.messages.push({ role: 'assistant', content, tool_calls: calls.length ? calls : undefined });
    const toolCalls = calls.map((c, n) => { const input = typeof c.function.arguments === 'string' ? safeJSON(c.function.arguments) : c.function.arguments; return { id: 'call_' + n, name: c.function.name, input, invalid: validateInput(c.function.name, input) }; });
    return { stop: toolCalls.length ? 'tool_use' : 'end', toolCalls };
  }
}

// ---------------- Chrome built-in AI (Gemini Nano, on-device) ----------------
// Uses the Prompt API with a JSON response constraint to pick one tool per step.
export class ChromeAIProvider {
  constructor({ system }) { this.system = system; this.session = null; this.pending = null; }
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
  addUser(text) { this.pending = text; }
  addToolResults(results) { this.pending = results.map(r => `Result of ${r.name}${r.isError ? ' (error)' : ''}:\n${r.text.slice(0, 3500)}`).join('\n\n') + '\n\nContinue: call another tool or reply to the user.'; }
  async step({ onText, signal }) {
    await this.ensure(signal);
    const schema = { type: 'object', properties: { tool: { type: 'string', enum: ['none', ...AGENT_TOOLS.map(t => t.name)] }, args: { type: 'object' }, reply: { type: 'string' } }, required: ['tool'] };
    let raw;
    try { raw = await this.session.prompt(this.pending, { responseConstraint: schema, signal }); }
    catch (e) { if (e.name === 'AbortError') throw Object.assign(new Error('Stopped.'), { aborted: true }); throw new Error('Chrome built-in AI failed: ' + e.message); }
    const r = safeJSON(raw) || { tool: 'none', reply: raw };
    if (r.tool && r.tool !== 'none') return { stop: 'tool_use', toolCalls: [{ id: 'nano_' + Date.now(), name: r.tool, input: r.args || {}, invalid: validateInput(r.tool, r.args || {}) }] };
    onText?.(r.reply || '(no reply)');
    return { stop: 'end', toolCalls: [] };
  }
}
function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }
