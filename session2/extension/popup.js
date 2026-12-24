import {validate, validateCards, readEvents} from './validation.js';
const $ = id => document.getElementById(id);
const tell = text => { $('status').textContent = text; };
const schema = await (await fetch('schema.json')).json();
const BRIDGE = 'http://127.0.0.1:8765';
let deck = [], source = {url: '', title: 'Pasted passage'}, pending = null, controller = null, queue = [], writing = false;
let modelsReady = false;
async function loadModels() {
  const response = await fetch(BRIDGE + '/models', {signal: AbortSignal.timeout(5000)});
  if (response.status === 404) throw Error('Your local helper is an older version. Restart it from the updated session2 folder.');
  if (!response.ok) throw Error('Could not load model configuration. Check models.local.json and restart the helper.');
  const config = await response.json();
  if (!Array.isArray(config.models) || !config.models.length || !config.models.some(m => m.id === config.default_model))
    throw Error('The local helper returned an invalid model list.');
  const select = $('model'), previous = select.value;
  const options = config.models.map(m => {
    if (typeof m.id !== 'string' || typeof m.label !== 'string') throw Error('Invalid model entry.');
    const option = document.createElement('option'); option.value = m.id; option.textContent = m.label;
    option.dataset.timeout = String(m.request_timeout_ms || 130000); return option;
  });
  select.replaceChildren(...options);
  select.value = modelsReady && config.models.some(m => m.id === previous) ? previous : config.default_model;
  modelsReady = true;
}
function add(parent, tag, text, click) {
  const node = document.createElement(tag); node.textContent = text;
  if (click) node.onclick = click;
  parent.append(node); return node;
}
function sourceNode(parent, card) {
  try {
    const href = sourceLink(card.url, card.evidence || card.answer);
    const a = add(parent, 'a', new URL(card.url).hostname + ' ↗');
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.className = 'meta';
  } catch { add(parent, 'span', 'Pasted passage · stored locally').className = 'meta'; }
}
function cardNode(parent, card) {
  const box = add(parent, 'article', '');
  add(box, 'span', card.subject || 'General').className = 'eyebrow';
  add(box, 'h2', card.question); add(box, 'p', card.answer);
  if (card.evidence) {
    const d = add(box, 'details', ''); add(d, 'summary', 'Check supporting passage');
    add(d, 'blockquote', card.evidence);
  }
  const tags = add(box, 'div', '');
  for (const t of card.tags || []) add(tags, 'span', t).className = 'tag';
  sourceNode(box, card); return box;
}
function render() {
  $('total').textContent = deck.length;
  $('due').textContent = deck.filter(c => !c.due || c.due <= Date.now()).length;
  $('reviewed').textContent = deck.reduce((s, c) => s + (c.reviews || 0), 0);
  $('list').replaceChildren();
  const q = $('search').value.trim().toLowerCase();
  for (const c of deck.filter(c => [c.question, c.answer, c.subject, ...(c.tags || []), c.url].join(' ').toLowerCase().includes(q))) {
    const box = cardNode($('list'), c);
    const button = add(box, 'button', 'Delete', () => {
      button.textContent = 'Confirm delete'; button.className = 'danger';
      button.onclick = () => saveDeck(deck.filter(x => x.id !== c.id), 'Card deleted.');
    });
  }
  if (!$('list').children.length) add($('list'), 'p', deck.length ? 'No matching cards.' : 'Your next discovery belongs here. Create a card to get started.').className = 'empty';
}
async function saveDeck(next, message) {
  if (writing) return false;
  writing = true;
  try { await chrome.storage.local.set({deck: next}); deck = next; render(); tell(message); return true; }
  catch { tell('Could not save. Export a backup and check extension storage.'); return false; }
  finally { writing = false; }
}
function show(view) {
  document.querySelectorAll('.view').forEach(n => n.hidden = n.id !== view);
  document.querySelectorAll('nav button').forEach(n => n.setAttribute('aria-pressed', String(n.dataset.view === view)));
  if (view === 'study') { queue = deck.filter(c => !c.due || c.due <= Date.now()); review(); }
}
document.querySelectorAll('nav button').forEach(n => n.onclick = () => show(n.dataset.view));
function review() {
  const panel = $('quiz'); panel.replaceChildren();
  if (!queue.length) { add(panel, 'p', deck.length ? 'All caught up. Come back when your cards are due.' : 'Create your first card to start studying.').className = 'empty'; return; }
  const card = queue[0], box = add(panel, 'article', '');
  add(box, 'span', `${queue.length} TO REVIEW`).className = 'eyebrow'; add(box, 'h2', card.question);
  const reveal = add(box, 'button', 'Reveal answer', () => {
    reveal.remove(); add(box, 'blockquote', card.answer); sourceNode(box, card);
    const row = add(box, 'div', ''); row.className = 'row actions';
    for (const again of [true, false]) add(row, 'button', again ? 'Again' : 'Got it', async () => {
      row.querySelectorAll('button').forEach(b => b.disabled = true);
      const level = again ? 0 : Math.min((card.level || 0) + 1, 4);
      const updated = {...card, level, reviews: (card.reviews || 0) + 1, due: Date.now() + (again ? 0 : [0,1,3,7,14][level] * 86400000)};
      if (await saveDeck(deck.map(c => c.id === card.id ? updated : c), again ? 'One more try — you’ve got this.' : 'Review saved.')) {
        queue = queue.slice(1); if (again) queue.push(updated); review();
      } else row.querySelectorAll('button').forEach(b => b.disabled = false);
    });
  }); reveal.className = 'primary';
}
$('search').oninput = render;
$('passage').oninput = () => { source = {url:'',title:'Pasted passage'}; $('sourceHint').textContent = 'Edited passage · only this text is sent to your selected provider.'; };
$('generate').onclick = async () => {
  const passage = $('passage').value.trim(), count = Number($('cardCount').value);
  if (passage.length < 20 || passage.length > 6000) return tell('Use a passage between 20 and 6,000 characters.');
  if (!modelsReady) {
    try { await loadModels(); }
    catch (error) { return tell(error instanceof TypeError ? 'Start the local helper with start.ps1 first. Manual cards and study still work.' : error.message); }
  }
  const model = $('model').value;
  pending = null; $('preview').replaceChildren(); $('saveGenerated').hidden = true;
  $('generation').hidden = false; $('stream').textContent = ''; $('timing').textContent = ''; $('retryNotice').textContent = '';
  $('phase').textContent = 'Connecting…'; $('generate').disabled = true; $('expand').disabled = true; $('cancel').hidden = false;
  const timeout = Math.max(10000, Math.min(250000, Number($('model').selectedOptions[0]?.dataset.timeout) || 130000));
  controller = new AbortController(); const timer = setTimeout(() => controller?.abort(), timeout);
  const capturedSource = {...source}; let complete = false;
  tell('Generating from your passage. Keep Recall open, or use ↗ to work in a tab before starting.');
  try {
    const response = await fetch(BRIDGE + '/generate', {method:'POST', headers:{'Content-Type':'application/json','X-Recall-Client':'recall-extension'},body:JSON.stringify({passage,count,model}),signal:controller.signal});
    await readEvents(response, event => {
      if (event.type === 'attempt') { $('phase').textContent = `Streaming · attempt ${event.attempt}/2`; $('stream').textContent = ''; }
      if (event.type === 'delta') { $('stream').textContent += event.text; $('stream').scrollTop = $('stream').scrollHeight; }
      if (event.type === 'retry') $('retryNotice').textContent = 'Validation failed. Retrying once with this error: ' + event.message;
      if (event.type === 'error') throw Error(event.message);
      if (event.type === 'complete') {
        validateCards(event.result, schema, passage, count);
        pending = event.result.cards.map(c => ({...c, ...capturedSource, id: crypto.randomUUID(), createdAt: Date.now(), due:0, level:0, reviews:0}));
        pending.forEach(c => cardNode($('preview'), c));
        $('saveGenerated').hidden = false; $('phase').textContent = '✓ Schema validated';
        const m = event.metrics;
        const tokens = m.input_tokens == null || m.output_tokens == null ? 'tokens unavailable' : `${m.input_tokens + m.output_tokens} tokens`;
        $('timing').textContent = `${(m.latency_ms/1000).toFixed(2)}s · ${tokens} · ${m.estimated_cost_usd == null ? 'cost unavailable' : '~$' + m.estimated_cost_usd.toFixed(6)}`;
        complete = true; tell('Validated cards are ready. Check the answers before saving.');
      }
    });
    if (!complete) throw Error('Stream ended before validation completed. Please try again.');
  } catch (error) {
    pending = null; $('preview').replaceChildren(); $('saveGenerated').hidden = true; $('phase').textContent = 'Not saved';
    tell(error.name === 'AbortError' ? 'Generation stopped or timed out. No cards were saved.' : (error instanceof TypeError ? 'Local helper is unavailable. Run session2/start.ps1 and keep it running.' : error.message) + ' No cards were saved.');
  } finally { clearTimeout(timer); controller = null; $('generate').disabled = false; $('expand').disabled = false; $('cancel').hidden = true; }
};
$('cancel').onclick = () => controller?.abort();
$('saveGenerated').onclick = async () => {
  if (!pending) return;
  const fresh = pending.filter(c => !deck.some(d => d.question === c.question && d.answer === c.answer));
  if (await saveDeck([...fresh, ...deck], `${fresh.length} new cards saved locally.`)) { pending = null; $('saveGenerated').hidden = true; show('library'); }
};
$('saveManual').onclick = async () => {
  const question = $('manualQuestion').value.trim(), answer = $('manualAnswer').value.trim() || $('passage').value.trim();
  if (question.length < 5 || !answer || answer.length > 1000) return tell('Use a question of at least 5 characters and an answer of 1–1,000 characters.');
  if (deck.some(c => c.question === question && c.answer === answer)) return tell('That card already exists.');
  const c = {question, answer, ...source, evidence:source.url ? $('passage').value.trim().slice(0,1500) : '', subject:'General', tags:[], id:crypto.randomUUID(), createdAt:Date.now(), due:0, level:0, reviews:0};
  if (await saveDeck([c,...deck], 'Manual card saved.')) { $('manualQuestion').value=''; $('manualAnswer').value=''; show('library'); }
};
function download(name, text, type) {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([text],{type}));
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}
$('exportJson').onclick = () => download('Recall-cards.json', JSON.stringify({version:2,cards:deck},null,2), 'application/json');
$('exportMd').onclick = () => {
  const escape = s => s.replace(/[\\`*_{}\[\]()<>#+.!|~-]/g, '\\$&');
  download('Recall.md','# Recall\n\n' + deck.map(c => `## ${escape(c.question)}\n\n${escape(c.answer)}\n\n` + (c.url ? `Source: ${c.url}\n\n` : '')).join(''), 'text/markdown');
};
$('importButton').onclick = () => $('importFile').click();
$('importFile').onchange = async () => {
  try {
    const file = $('importFile').files[0]; if (!file) return;
    if (file.size > 2_000_000) throw Error('Backup must be smaller than 2 MB');
    const value = JSON.parse(await file.text());
    if (value.version !== 2 || !Array.isArray(value.cards) || value.cards.length > 2000) throw Error('Expected a Recall version 2 backup (up to 2,000 cards)');
    const clean = value.cards.map(c => {
      validate({question:c.question,answer:c.answer,evidence:c.evidence || c.answer,subject:c.subject,tags:c.tags},schema.properties.cards.items);
      if (c.url && !/^https?:\/\//i.test(c.url)) throw Error('Unsupported source URL');
      if (c.url) new URL(c.url);
      return {question:c.question,answer:c.answer,evidence:c.evidence || '',subject:c.subject,tags:c.tags,url:typeof c.url === 'string' ? c.url : '',title:String(c.title || '').slice(0,500),id:crypto.randomUUID(),createdAt:Date.now(),due:0,level:0,reviews:0};
    });
    const next = [...deck];
    for (const c of clean) if (!next.some(d => d.question === c.question && d.answer === c.answer)) next.push(c);
    await saveDeck(next, `${next.length-deck.length} cards imported. Review schedules reset for imported cards.`);
  } catch (e) { tell('Import rejected: ' + e.message); }
  finally { $('importFile').value = ''; }
};
$('theme').onclick = async () => { const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = theme; await chrome.storage.local.set({theme}); };
$('expand').onclick = async () => { await chrome.storage.session.set({capture:{passage:$('passage').value,...source}}); await chrome.tabs.create({url:chrome.runtime.getURL('popup.html?workspace=1')}); };
async function init() {
  await chrome.storage.local.remove('bridgeToken');
  if (new URLSearchParams(location.search).has('workspace')) document.body.classList.add('workspace');
  const stored = await chrome.storage.local.get({deck:[],theme:'light'});
  deck = stored.deck; document.documentElement.dataset.theme=stored.theme; render();
  // A stopped helper must never prevent offline library and manual-card use.
  loadModels().catch(() => { modelsReady = false; });
  let capture = (await chrome.storage.session.get('capture')).capture;
  if (capture) await chrome.storage.session.remove('capture');
  else {
    try {
      const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
      if (/^https?:\/\//.test(tab.url)) {
        const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:() => window.getSelection().toString().trim().slice(0,6001)});
        if (result.length > 6000) tell('Selection is too long. Select up to 6,000 characters.');
        else if (result) capture = {passage:result,url:tab.url,title:tab.title};
      }
    } catch { /* Restricted browser pages: paste and library remain available. */ }
  }
  if (capture) { $('passage').value=capture.passage; source={url:capture.url || '',title:capture.title || 'Pasted passage'}; $('sourceHint').textContent=source.url ? 'Captured from ' + new URL(source.url).hostname + ' · sent only when you generate.' : 'Pasted passage · sent only when you generate.'; }
}
init().catch(e => tell('Could not load Recall: ' + e.message));
