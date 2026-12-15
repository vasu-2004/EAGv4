chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({id: 'recall', title: 'Make flashcards with Recall', contexts: ['selection']});
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'recall') return;
  await chrome.storage.session.set({capture: {passage: info.selectionText.slice(0, 6000), url: info.pageUrl, title: tab.title}});
  await chrome.tabs.create({url: chrome.runtime.getURL('popup.html?workspace=1')});
});
