// Records one request (everything the agent did for it) and writes it as a readable Markdown log.
const n = x => Number(x || 0).toLocaleString('en-US');
const secs = ms => `${(ms / 1000).toFixed(1)}s`;
const pad = x => String(x).padStart(2, '0');
const day = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const time = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const plural = (c, w) => `${n(c)} ${w}${c === 1 ? '' : 's'}`;
const MAX_RESULT = 30000;
const STATE = { done: 'Done', failed: 'Failed', declined: 'Declined by the user', stopped: 'Stopped', unknown: 'Interrupted, outcome unknown', 'waiting for list': 'Held back until there was a task list' };

/** A code block whose fence is longer than any run of backticks inside it. */
function block(text, lang = '') {
  let t = String(text ?? '').trimEnd() || '(empty)';
  if (t.length > MAX_RESULT) t = t.slice(0, MAX_RESULT) + `\n… ${n(t.length - MAX_RESULT)} more characters left out of this log`;
  const fence = '`'.repeat(Math.max(3, ...(t.match(/`+/g) || []).map(x => x.length + 1)));
  return `${fence}${lang}\n${t}\n${fence}`;
}
const quoteLines = t => String(t).trim().split('\n').map(l => `> ${l}`).join('\n');
const cell = t => String(t).replace(/\|/g, '\\|').replace(/\s+/g, ' ');

export class RunLog {
  constructor({ version, model, request, sent, system, tools, files = [] }) {
    Object.assign(this, { version, model, request, sent, system, tools, files, id: crypto.randomUUID(), started: new Date(), calls: [], outcome: 'Finished', away: 0, breaks: [], retries: 0, compressions: [] });
  }
  /** A log that was saved or sent as plain data. */
  static from(o) { return Object.assign(Object.create(RunLog.prototype), o, { started: new Date(o.started) }); }
  /** Carry on after a break that began at `since`. That time does not count as time taken. */
  resumed(since, why) { this.away += Math.max(0, Date.now() - since); this.breaks.push({ why, call: this.calls.length, from: since, to: Date.now() }); }
  /** Start a model call. `messages` is how many messages of history it carries. */
  startCall(messages) { const c = { messages, at: Date.now(), ms: 0, text: '', thinking: '', tools: [], usage: null }; this.calls.push(c); return c; }
  end(outcome) { if (outcome) this.outcome = outcome; this.ms = Date.now() - this.started - this.away; }
  /** Token totals. `reported` is false when the model never said how many it used. */
  get totals() {
    const t = { input: 0, output: 0, cached: 0, thinking: 0, reported: 0, calls: this.calls.length, tools: 0 };
    for (const c of this.calls) { t.tools += c.tools.length; if (c.usage) { t.reported++; for (const k of ['input', 'output', 'cached', 'thinking']) t[k] += c.usage[k] || 0; } }
    return t;
  }
  get summary() {
    const t = this.totals;
    return [plural(t.calls, 'model call'), plural(t.tools, 'tool call'), t.reported ? `${n(t.input + t.output)} tokens (${n(t.input)} in, ${n(t.output)} out)` : 'tokens not reported', secs(this.ms || 0)].join(' · ');
  }
  get filename() {
    const slug = this.request.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'request';
    return `toolnest-log-${day(this.started)}-${time(this.started).replace(/:/g, '')}-${slug}.md`;
  }
  /** titleOf(tool call) → a short description of it. */
  toMarkdown(titleOf = k => k.name) {
    const t = this.totals, used = {}, out = [];
    for (const c of this.calls) for (const k of c.tools) used[k.name] = (used[k.name] || 0) + 1;
    out.push('# Toolnest agent log', `**Request:**\n\n${quoteLines(this.request)}`,
      ['| | |', '|---|---|', `| Outcome | ${cell(this.outcome)} |`, `| Model | ${cell(this.model)} |`, `| Started | ${day(this.started)} ${time(this.started)} |`, `| Time taken | ${secs(this.ms || 0)}, including waiting for approvals |`,
        `| Model calls | ${t.calls} |`, `| Tool calls | ${t.tools} |`, `| Tools used | ${Object.entries(used).map(([k, c]) => `\`${k}\`${c > 1 ? ` ×${c}` : ''}`).join(', ') || 'none'} |`,
        ...(this.retries ? [`| Retries | ${plural(this.retries, 'model call')} repeated after a temporary error |`] : []),
        ...(this.breaks.length ? [`| Resumed | ${this.breaks.map(b => `after model call ${b.call} (${b.why} for ${secs(b.to - b.from)})`).join(', ')} |`] : []),
        ...(this.tasks?.length ? [`| Task list | ${['done', 'skipped', 'doing', 'todo'].map(s => [s, this.tasks.filter(x => x.status === s).length]).filter(x => x[1]).map(([s, c]) => `${c} ${{ doing: 'in progress', todo: 'to do' }[s] || s}`).join(', ')} |`] : []),
        ...(this.check ? [`| Final check | ${cell(this.check)} |`] : []),
        ...(this.compressions?.length ? [`| Context compressed | ${this.compressions.map(c => `before model call ${c.call + 1} (about ${n(c.before)}${c.after ? ` → ${n(c.after)}` : ''} tokens)`).join(', ')} |`] : []),
        ...(this.shortened?.length ? [`| Long texts truncated | ${this.shortened.map(c => `${c.count} before model call ${c.call + 1} (${n(c.saved)} characters)`).join(', ')} |`] : []),
        `| Tokens | ${t.reported ? `**${n(t.input + t.output)}** (${n(t.input)} input, ${n(t.output)} output)` : 'Not reported by this model'} |`,
        ...(this.files.length ? [`| Files made | ${this.files.map(f => cell(f)).join(', ')} |`] : []), `| Toolnest | v${this.version} |`].join('\n'));
    out.push('## Token use per model call', 'Every call sends the whole conversation so far (requests, replies, tool calls and tool results), so the input grows with each step. Texts of more than 2,000 characters are truncated to their first words a few calls after they were used. A conversation that is still long is compressed: old results are shortened and, if needed, summarized by an extra model call. This log shows the results as the agent first got them (each one cut at 30,000 characters). Cached tokens are part of the input, and thinking tokens are part of the output.',
      ['| Call | Messages sent | Input | of which cached | Output | of which thinking | Time |', '|---:|---:|---:|---:|---:|---:|---:|',
        ...this.calls.map((c, i) => `| ${i + 1} | ${c.messages ?? '–'} | ${c.usage ? `${n(c.usage.input)} | ${n(c.usage.cached)} | ${n(c.usage.output)} | ${n(c.usage.thinking)}` : '– | – | – | –'} | ${secs(c.ms)} |`),
        ...(t.reported ? [`| **Total** | | **${n(t.input)}** | ${n(t.cached)} | **${n(t.output)}** | ${n(t.thinking)} | |`] : [])].join('\n'));
    out.push('## What the agent was given', '**Message sent to the model:**', block(this.sent),
      `<details><summary>System prompt and the ${this.tools.length} tools offered</summary>\n\n${block(this.system)}\n\nTools: ${this.tools.map(x => `\`${x}\``).join(', ')}\n\n</details>`);
    if (this.tasks?.length) out.push('## Task list at the end', this.tasks.map(x => `- [${x.status === 'done' ? 'x' : ' '}] ${cell(x.text)}${x.status === 'done' ? '' : ` (${{ doing: 'in progress', todo: 'to do' }[x.status] || x.status}${x.note ? `: ${cell(x.note)}` : ''})`}`).join('\n'));
    out.push('## Step by step');
    this.calls.forEach((c, i) => {
      out.push(`### Model call ${i + 1}${{ summary: ': notes that replace the earlier conversation', check: ': check before finishing' }[c.kind] || ''}`);
      if (c.thinking) out.push('**Reasoning summary:**', quoteLines(c.thinking));
      if (c.text.trim()) out.push(c.kind === 'summary' ? '**Notes:**' : c.tools.length ? '**Agent says:**' : '**Answer:**', quoteLines(c.text));
      if (c.note) out.push(`*${c.note}*`);
      c.tools.forEach((k, j) => {
        out.push(`#### Tool call ${i + 1}.${j + 1}: \`${k.name}\``, `${k.title ?? titleOf(k)} · **${STATE[k.state] || k.state}** · ${secs(k.ms)}${k.approval ? ` · ${k.approval}` : ''}`,
          '**Input:**', block(JSON.stringify(k.input ?? {}, null, 2), 'json'), '**Result:**', block(k.result));
        if (k.images) out.push(`*${plural(k.images, 'image')} also sent to the model.*`);
        if (k.files?.length) out.push(`Files: ${k.files.join(', ')}`);
      });
    });
    return out.join('\n\n') + '\n';
  }
}
