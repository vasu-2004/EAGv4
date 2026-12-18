RECALL  /  Study cards from the web

Unzip the package. On desktop Chrome, open chrome://extensions, turn on Developer mode,
click Load unpacked and select the Recall folder containing manifest.json.
Pin Recall using the Extensions menu.

1. On a normal web article, select a sentence (up to 1,000 characters).
2. Click Recall, type a question whose answer is the selection, and save.
3. Search My cards by question, answer, page title or URL. Click the domain to
   open the source. Chrome can highlight matching text if it is still present.
4. Study starts a session with all cards. Reveal, then choose Again to move
   the card to the end or Got it to retire it for this session. Closing the
   popup resets the session and discards unsaved drafts. Saved cards remain.
5. Export all as Markdown for portable notes. To remove one card click Delete
   and then Confirm delete.

Example
Select "A light-year is a unit of distance." Ask "What does a light-year measure?"

Privacy and limits
activeTab and scripting read selected text in the main frame when you open Recall.
storage keeps saved questions, quotes, titles and URLs in the local browser profile.
No account, analytics or remote server. Avoid sensitive selections and private URLs.
Source links include the quoted text as a browser text fragment. A changed page,
repeated phrase or dynamic site may prevent exact highlighting. Browser settings,
PDF viewers, embedded frames and restricted pages may not support capture.
Removing the extension deletes local data. Export first. Markdown is read-only
as a backup, with no import feature.

Code guide
manifest.json registers the popup. popup.html and style.css define its layout.
popup.js reads selections, stores cards and handles review. core.js provides
search, source links, export formatting and review order.
