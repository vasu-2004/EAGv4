// Persistent preferences in chrome.storage.local (falls back to localStorage outside the extension).
const DEFAULTS = {
  theme: 'auto', favorites: ['image-compress', 'pdf-merge', 'json-format'], recent: [],
  ai: { provider: 'claude', claudeModel: 'claude-opus-5-6', effort: 'medium', ollamaUrl: 'http://localhost:11434', ollamaModel: 'qwen3:8b', bridgeModel: '', bridgeLabel: '', autoApproveActions: false, tokenBudget: 1000000 },
};
const hasChrome = () => typeof chrome !== 'undefined' && chrome.storage?.local;
export async function getSettings() {
  const raw = hasChrome() ? await chrome.storage.local.get(Object.keys(DEFAULTS)) : JSON.parse(localStorage.getItem('toolnest') || '{}');
  return { ...DEFAULTS, ...raw, ai: { ...DEFAULTS.ai, ...(raw.ai || {}) } };
}
export async function setSettings(patch) {
  if (hasChrome()) return chrome.storage.local.set(patch);
  localStorage.setItem('toolnest', JSON.stringify({ ...(JSON.parse(localStorage.getItem('toolnest') || '{}')), ...patch }));
}
// The Claude API key lives in its own key so it is never echoed into exports or the settings object.
export async function getApiKey() { return hasChrome() ? (await chrome.storage.local.get('claudeKey')).claudeKey || '' : ''; }
export async function setApiKey(k) { return hasChrome() ? (k ? chrome.storage.local.set({ claudeKey: k }) : chrome.storage.local.remove('claudeKey')) : undefined; }
export function applyTheme(theme) {
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
export async function pushRecent(id) {
  const s = await getSettings();
  await setSettings({ recent: [id, ...s.recent.filter(x => x !== id)].slice(0, 12) });
}
