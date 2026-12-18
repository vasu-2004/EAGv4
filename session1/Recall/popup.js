const $ = id => document.getElementById(id);
const tell = message => $('status').textContent = message;
let deck = [], draft, queue = [], busy = false;
function add(parent, tag, text, click) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (click) node.onclick = click;
  parent.append(node);
  return node;
}
function source(parent, card) {
  const link = add(parent, 'a', new URL(card.url).hostname + ' ↗');
  link.href = sourceLink(card.url, card.answer);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = card.title;
}
function render() {
  $('count').textContent = deck.length + (deck.length === 1 ? ' CARD' : ' CARDS');
  $('export').hidden = !deck.length;
  const list = $('list');
  list.replaceChildren();
  for (const card of deck.filter(c => matches(c, $('search').value))) {
    const box = add(list, 'article', '');
    add(box,'h2',card.question);
    add(box,'blockquote',card.answer);
    source(box,card);
    const remove = add(box,'button','Delete', () => {
      remove.textContent = 'Confirm delete';
      remove.onclick = () => save(deck.filter(c => c.id !== card.id),'Card deleted.');
    });
  }
  if (!list.children.length) add(list,'p',deck.length ? 'No matching cards.' :
    'Select a passage on a webpage and open Recall to make your first card.');
}
async function save(next, message) {
  if (busy) return false;
  busy = true;
  try {
    await chrome.storage.local.set({deck:next});
    deck = next;
    render();
    tell(message);
    return true;
  } catch { tell('Could not save changes. Check available extension storage.'); return false; }
  finally { busy = false; }
}
$('capture').onsubmit = async e => {
  e.preventDefault();
  const question = $('question').value.trim();
  if (!question) return tell('Type a question first.');
  if (deck.some(c => c.question === question && c.answer === draft.answer))
    return tell('That card is already saved.');
  if (await save([{...draft,question,id:crypto.randomUUID()},...deck],'Card saved on this device.')) {
    $('capture').hidden = true;
    $('search').value = '';
    render();
  }
};
function review() {
  const panel = $('quiz');
  panel.replaceChildren();
  if (!queue.length) {
    add(panel,'h2',deck.length ? 'Session complete!' : 'Save a card to start studying.');
    if (deck.length) add(panel,'button','Study again', () => switchView(true));
    return;
  }
  const card = queue[0], box = add(panel,'article','');
  add(box,'label',queue.length + ' LEFT');
  add(box,'h2',card.question);
  const show = add(box,'button','Reveal answer', () => {
    show.remove();
    add(box,'blockquote',card.answer);
    source(box,card);
    const row = add(box,'div','');
    row.className = 'row';
    for (const again of [true,false]) {
      const button = add(row,'button',again ? 'Again' : 'Got it', () => {
        queue = advance(queue,again);
        review();
      });
      if (!again) button.className = 'primary';
    }
  });
  show.className = 'primary';
}
function switchView(study) {
  tell('');
  $('cards').setAttribute('aria-pressed',String(!study));
  $('study').setAttribute('aria-pressed',String(study));
  $('library').hidden = study;
  $('quiz').hidden = !study;
  if (study) {queue = [...deck]; review();}
}
$('cards').onclick = () => switchView(false);
$('study').onclick = () => { if ($('quiz').hidden) switchView(true); };
$('search').oninput = render;
$('export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([markdown(deck)],{type:'text/markdown'}));
  a.download = 'Recall.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),10000);
};
async function init() {
  switchView(false);
  try { deck = (await chrome.storage.local.get({deck:[]})).deck; }
  catch { return tell('Could not load saved cards. Reopen Recall.'); }
  render();
  try {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (!/^https?:\/\//.test(tab.url)) throw Error();
    const [{result:answer}] = await chrome.scripting.executeScript({
      target:{tabId:tab.id},func:() => window.getSelection().toString().trim().slice(0,1001)
    });
    if (!answer) return;
    if (answer.length > 1000) return tell('Select a shorter passage (up to 1,000 characters).');
    draft = {answer,url:tab.url,title:tab.title || tab.url};
    $('selection').textContent = answer;
    $('capture').hidden = false;
    $('question').focus();
  } catch { tell('Open a regular webpage to capture text. Saved cards are still available.'); }
}
init();
