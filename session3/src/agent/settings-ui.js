// AI provider settings, shown in the workspace Settings page and inside the side panel.
import { el, field, select, toast } from '../shared/ui.js';
import { getSettings, setSettings, getApiKey, setApiKey } from '../shared/settings.js';
import { CLAUDE_MODELS, ChromeAIProvider, bridgeModels } from './providers.js';

export async function renderAiSettings(root, onSaved) {
  const s = await getSettings(), ai = { ...s.ai }, key = await getApiKey();
  const provider = select([['claude', 'Claude (Anthropic API key)'], ['bridge', 'Gemini / Vertex AI / your own model (local helper)'], ['chrome', 'Chrome built-in AI (on-device, free)'], ['ollama', 'Ollama (local model)']], ai.provider);
  const panes = el('div', {});
  const keyIn = el('input', { type: 'password', placeholder: key ? '•••••••• saved — paste to replace' : 'sk-ant-…', autocomplete: 'off' });
  const model = select(CLAUDE_MODELS, ai.claudeModel);
  const effort = select([['low', 'Low (fast, cheap)'], ['medium', 'Medium'], ['high', 'High (most thorough)']], ai.effort);
  const ourl = el('input', { value: ai.ollamaUrl }), omodel = el('input', { value: ai.ollamaModel, placeholder: 'qwen3:8b' });
  const bmodel = select([[ai.bridgeModel, ai.bridgeLabel || 'Helper default']], ai.bridgeModel), bstate = el('p', { class: 'muted small' }, 'Checking the helper…');
  const loadBridge = async () => {
    bstate.textContent = 'Checking the helper…';
    try {
      const { models, default_model } = await bridgeModels();
      const wanted = models.some(m => m.id === bmodel.value) ? bmodel.value : default_model;
      bmodel.replaceChildren(...select(models.map(m => [m.id, m.label]), wanted).children); bmodel.value = wanted;
      bstate.textContent = '✓ Helper is ready.';
    } catch (e) { bstate.textContent = e.message; }
  };
  const auto = el('input', { type: 'checkbox', checked: !!ai.autoApproveActions });
  const budget = select([['500000', '500,000 tokens'], ['1000000', '1 million tokens'], ['3000000', '3 million tokens'], ['0', 'No limit']], String(ai.tokenBudget));
  const nanoState = el('span', { class: 'muted' }, 'Checking…');
  ChromeAIProvider.availability().then(a => { nanoState.textContent = { available: '✓ Ready on this device', downloadable: 'Available — the model downloads on first use (~2 GB)', downloading: 'Downloading the model…', unavailable: 'Not available in this Chrome. Needs Chrome 138+ on a supported desktop.' }[a] || a; });
  const show = () => panes.replaceChildren(provider.value === 'claude'
    ? el('div', { class: 'stack' }, field('API key', keyIn, 'Stored only in this browser profile. Create one at console.anthropic.com.'), el('div', { class: 'grid2' }, field('Model', model), field('Effort', effort)),
        el('p', { class: 'muted small' }, 'Claude Opus 5.6 requires your organization to allow 30-day data retention. Messages, page text the agent reads and screenshots are sent to Anthropic with your key.'),
        key ? el('button', { class: 'btn small', onclick: async () => { await setApiKey(''); toast('API key removed'); root.replaceChildren(); renderAiSettings(root, onSaved); } }, 'Remove saved key') : null)
    : provider.value === 'bridge'
      ? el('div', { class: 'stack' }, field('Model', bmodel, 'Change this list in bridge/models.local.json'), el('div', { class: 'row' }, bstate, el('button', { class: 'btn small', onclick: loadBridge }, 'Check again')),
          el('p', { class: 'muted small' }, 'A small program on your computer connects to the model with your API key or Google sign-in, so neither is stored in the browser. Messages, page text the agent reads and screenshots are sent to the model you choose.'))
    : provider.value === 'ollama'
      ? el('div', { class: 'stack' }, el('div', { class: 'grid2' }, field('Ollama URL', ourl), field('Model', omodel, 'A model with tool support, e.g. qwen3, llama3.1')), el('p', { class: 'muted small' }, 'Start Ollama with OLLAMA_ORIGINS="chrome-extension://*" so the extension may connect. Everything stays on your computer.'))
      : el('div', { class: 'stack' }, el('p', {}, nanoState), el('p', { class: 'muted small' }, 'Runs Gemini Nano inside Chrome. Free and private, but smaller: best for short tasks such as summarizing a page or running a single tool.')));
  const refresh = () => { show(); if (provider.value === 'bridge') loadBridge(); };
  provider.addEventListener('change', refresh); refresh();
  const save = el('button', { class: 'btn primary', onclick: async () => {
    if (keyIn.value.trim()) await setApiKey(keyIn.value.trim());
    const next = { ...ai, provider: provider.value, claudeModel: model.value, effort: effort.value, ollamaUrl: ourl.value.trim(), ollamaModel: omodel.value.trim(), bridgeModel: bmodel.value, bridgeLabel: bmodel.value ? bmodel.selectedOptions[0].textContent : '', autoApproveActions: auto.checked, tokenBudget: +budget.value };
    await setSettings({ ai: next }); keyIn.value = ''; toast('AI settings saved'); onSaved?.(next);
  } }, 'Save');
  root.append(el('div', { class: 'stack' }, field('Model provider', provider), panes,
    field('Pause a request after', budget, 'A safety stop for very long tasks. You can resume it. Most requests use under 100,000 tokens. Cached tokens cost about a tenth, so they count as a tenth.'),
    el('label', { class: 'field check' }, auto, el('span', {}, 'Let the agent click, type, open tabs and download files without asking each time')), el('div', { class: 'row' }, save)));
}
