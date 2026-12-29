# Toolnest: local tools and an AI agent for Chrome

Toolnest is a Chrome extension (Manifest V3) with 76 everyday tools for images, PDFs, data, text and web pages. Every tool runs inside the extension, on your own computer, and nothing is uploaded. A built-in AI agent in the side panel can use those tools and your open tabs for you.

**Contents:** [Set it up](#set-it-up) · [Where things are](#where-things-are) · [Tools](#tools) · [What the agent can do](#what-you-can-ask-the-agent-to-do) · [Examples](#examples-and-the-tools-the-agent-used) · [Logs and tokens](#save-a-log-of-any-request) · [The AI agent](#the-ai-agent) · [Pages as Markdown](#save-pages-as-markdown) · [Programs](#programs-for-repetitive-work) · [Durability](#durability) · [Long tasks](#long-tasks) · [Context compression](#long-chats-context-compression) · [Privacy](#privacy) · [Development](#development)

## Set it up

You need Google Chrome, [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22.13 or later. For Gemini, Vertex AI or another model through the local helper, you also need Python 3.11 or later.

### 1. Get the code and build it

```
git clone https://github.com/vasu-2004/EAGv4.git
cd EAGv4/session3
npm install
npm run build
```

This creates the `dist` folder that Chrome loads.

### 2. Load it in Chrome

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `session3/dist` folder.
3. Pin Toolnest from the puzzle-piece menu.

All 76 tools work now. The agent needs one more step.

### 3. Connect the agent to a model

Pick one. You bring your own key or sign-in.

| Option | What to do |
|---|---|
| **Gemini API key** | Copy `bridge/.env.example` to `bridge/.env`, set `GEMINI_API_KEY`, then run `python bridge/install.py` |
| **Vertex AI** | Run `gcloud auth application-default login`, then `python bridge/install.py` |
| **OpenAI-compatible API or local model server** | Copy `bridge/models.example.json` to `bridge/models.local.json` and edit it, then run `python bridge/install.py` |
| **Claude** | Paste an Anthropic API key in the agent's settings. No helper needed |
| **Ollama** | Start Ollama as described [below](#the-ai-agent). No helper needed |
| **Chrome built-in AI** | Nothing to install, if your computer supports it |

Then open the agent with **Alt+A**, click ⚙, choose the provider and model, and click **Save**. More detail is in [The AI agent](#the-ai-agent).

### 4. Try it

Open any article, press **Alt+A** and ask: "Summarize this page in 5 bullet points."

### Update to a newer version

Run `git pull`, `npm install` and `npm run build`, then click **Reload** on Toolnest in `chrome://extensions`. If `bridge/requirements.txt` changed, run `python bridge/install.py` again.

### If something doesn't work

| Problem | Fix |
|---|---|
| "The Toolnest helper is not set up" | Run `python bridge/install.py` in `session3`, then reopen the agent |
| "Google sign-in is missing or has expired" | Run `gcloud auth application-default login` |
| The agent can't read a page | Open Toolnest on that tab, or choose **Allow on all sites** in Settings |
| Chrome still shows the old version | Run `npm run build`, then click **Reload** in `chrome://extensions` |
| The agent gets facts wrong or skips steps | Use a stronger model. In our tests Gemini 3.5 Flash was clearly more accurate than 2.5 Flash |

## Where things are

| Place | How to open | What it does |
|---|---|---|
| Popup | Toolbar icon, or **Alt+T** | Search tools, run quick actions on the current page (screenshot, QR code, links to CSV, copy text, SEO check), open the agent |
| Workspace | "Open all tools" in the popup | All tools, pipelines, favorites, recent tools and settings. Drop any file on the home page and it suggests the right tool. **Ctrl+K** searches. |
| Agent | "Ask the agent" in the popup, or **Alt+A** | Chat that reads pages, clicks and types (after you approve), and runs tools on files you attach |
| Right-click menu | Select text, or right-click a page or link | Send a selection to a tool or to the agent, summarize the page, or make a QR code for a link |

## Tools

Open a group to see its tools. The agent can use all of them except **Screen Color Picker** and **Extract Page Images**, which need you to click.

<details><summary><b>Images (18)</b></summary>

| Tool | What it does |
|---|---|
| Image Compressor | Shrink JPG, PNG, WebP or HEIC photos, optionally to a target size in KB. |
| Image Converter | Convert between JPG, PNG and WebP. Also opens HEIC and SVG. |
| HEIC to JPG | Convert iPhone HEIC/HEIF photos to JPG or PNG. |
| Image Resizer | Resize by pixels or percentage, keeping the aspect ratio. |
| Image Cropper | Center-crop to an aspect ratio (1:1, 16:9, 9:16, 4:5…) or exact pixel box. |
| Rotate & Flip Image | Rotate by 90° steps and mirror horizontally or vertically. |
| Photo Filters & Adjust | Grayscale, sepia, invert, brightness, contrast, saturation and blur. |
| Watermark Image | Stamp text on photos in a corner, the center, or tiled across. |
| Remove Photo Metadata | Re-encode images to drop EXIF data such as GPS location and camera details. |
| Passport Photo Sheet | Tile an ID photo onto a printable 4×6 in, 5×7 in or A4 sheet at 300 dpi. |
| Favicon Generator | Make favicon.ico plus PNG icons (16 to 512 px) from one image. |
| Image Color Palette | Extract the dominant colors from an image as HEX codes. |
| Shorts/Reels Safe Zone | Preview a 9:16 frame with the areas covered by vertical-video app buttons and captions. |
| Image to Base64 | Turn an image into a data URL you can paste into HTML or CSS. |
| SVG to PNG | Rasterize an SVG at any width. |
| QR Code Reader | Read a QR code from a screenshot or photo. |
| QR Code Generator | Create QR codes for links, text or Wi-Fi logins as PNG or SVG. |
| Screen Color Picker | Grab any color from your screen with an eyedropper. |

</details>

<details><summary><b>PDF (12)</b></summary>

| Tool | What it does |
|---|---|
| Merge PDF | Combine PDFs (and images) into one document. Reorder with the arrows. |
| Split PDF | Split into single pages, chunks of N pages, or custom groups. |
| Extract or Reorder Pages | Keep only the pages you list, in that order (e.g. "3, 1-2, last"). |
| Delete PDF Pages | Remove the pages you list. |
| Rotate PDF | Rotate all or some pages by 90°, 180° or 270°. |
| Compress PDF | Shrink a PDF by re-rendering pages as optimized images. Best for scans; text becomes non-selectable. |
| PDF to JPG / PNG | Render PDF pages as images. |
| Images to PDF | Turn photos or scans into a single PDF. Reorder with the arrows. |
| Add Page Numbers | Stamp page numbers in any corner or the center. |
| Watermark PDF | Add a diagonal text watermark to every page. |
| PDF to Text | Extract the text layer from a PDF (scanned pages without text return nothing). |
| PDF Metadata Editor | View and change title, author, subject and keywords, or strip creator info. |

</details>

<details><summary><b>Data (9)</b></summary>

| Tool | What it does |
|---|---|
| JSON Formatter | Pretty-print and validate JSON with your choice of indentation. |
| JSON Minify | Strip whitespace from JSON to make it compact. |
| JSON Validator | Check whether text is valid JSON and pinpoint the error line and column. |
| JSON to CSV | Convert an array of JSON objects into CSV, flattening nested fields. |
| CSV to JSON | Turn CSV with a header row into a JSON array of objects. |
| YAML to JSON | Convert YAML documents to JSON. |
| JSON to YAML | Convert JSON to readable YAML. |
| JSON Path Lookup | Pull a value out of JSON with a dot path such as users.0.name. |
| Query String ↔ JSON | Convert a URL query string to JSON, or a flat JSON object back to a query string. |

</details>

<details><summary><b>Developer (15)</b></summary>

| Tool | What it does |
|---|---|
| MCP Config Validator | Check an MCP client config (mcpServers) for missing commands, bad URLs and wrong field types. |
| JWT Decoder | Decode a JSON Web Token header and payload and show when it expires. Nothing is verified or sent anywhere. |
| Base64 Encode | Encode text (UTF-8) as Base64. |
| Base64 Decode | Decode Base64 or Base64URL back to text. |
| URL Encode / Decode | Percent-encode text for URLs, or decode it. |
| HTML Escape / Unescape | Escape &lt;, &gt;, & and quotes for HTML, or turn entities back into characters. |
| Hash Generator | Compute MD5, SHA-1, SHA-256 or SHA-512 of text. |
| UUID Generator | Generate random version-4 UUIDs. |
| Timestamp Converter | Convert Unix seconds or milliseconds to dates, or a date to a Unix timestamp. Leave empty for now. |
| Regex Tester | Test a regular expression against text and list every match with its groups. |
| Number Base Converter | Convert numbers between binary, octal, decimal and hex (0x, 0b, 0o prefixes understood). |
| Color Converter | Convert between HEX, RGB and HSL color formats. |
| Cron Explainer | Describe a 5-field cron expression in plain English. |
| Password Generator | Generate strong random passwords using the browser’s secure random source. |
| AI Token Estimator | Estimate how many LLM tokens a prompt uses (heuristic, about ±15% for English). |

</details>

<details><summary><b>Text (13)</b></summary>

| Tool | What it does |
|---|---|
| Word & Character Counter | Count words, characters, sentences and paragraphs, with reading time. |
| Case Converter | Convert text to UPPER, lower, Title, Sentence, camelCase, snake_case, kebab-case and more. |
| Slug Generator | Make a clean URL slug from a title. |
| Remove Duplicate Lines | Delete repeated lines, keeping the first occurrence. |
| Sort Lines | Sort lines alphabetically, numerically, by length, reverse or shuffle. |
| Clean Up Whitespace | Trim lines, collapse repeated spaces, remove blank lines and fix smart quotes. |
| Find & Replace | Replace every occurrence of text or a regular expression. |
| Extract Emails, URLs & Numbers | Pull every email address, link, phone number or number out of a block of text. |
| Markdown to HTML | Convert Markdown to HTML markup. |
| HTML to Plain Text | Strip tags from HTML and keep readable text. |
| Lorem Ipsum Generator | Generate placeholder paragraphs. |
| Line Tools | Add line numbers, prefixes or suffixes, or join lines with a separator. |
| Text Diff Checker | Compare two texts line by line and show what was added and removed. |

</details>

<details><summary><b>Calculators (4)</b></summary>

| Tool | What it does |
|---|---|
| Proportion Solver | Solve A : B = C : X (rule of three). Enter three numbers, e.g. "4 : 10 = 6 : x". |
| Percentage Calculator | Work out X% of Y, what percent X is of Y, and percentage change. |
| Unit Converter | Convert length, mass, temperature, data size and time. Example: "5.5 ft to cm". |
| Date Difference | Days, weeks and months between two dates (one per line). |

</details>

<details><summary><b>Page tools (5)</b></summary>

| Tool | What it does |
|---|---|
| Screenshot Tab | Capture the visible part of an open tab as PNG. |
| Extract Page Links | List every link on a page, with text, and export as CSV. |
| Extract Page Images | See every image on a page with its caption, and download them all as one ZIP. |
| Page SEO & Meta Check | Title, description, headings, Open Graph tags, missing alt text and word count. |
| Page to Clean Text | Pull readable text from a page (main article first) to copy or count. |

</details>

**Pipelines** chain tools in one click: web-ready photos, scans to an email-ready PDF, clean a messy list, CSV to a YAML config. After any tool runs, its output can be sent to another tool ("Send output to…" or "Continue with…").

Compress PDF works by turning pages into images, so its text can no longer be selected. The tool says so on its page.

## What you can ask the agent to do

The agent has 25 tools of its own. Two of them, `run_text_tool` and `run_file_tool`, let it run the everyday tools above.

| You want to | Agent tools |
|---|---|
| Keep a task list for each request | `update_tasks` |
| Save the full content of a page as Markdown | `save_page_as_markdown` |
| Do the same steps on many pages, files or items | `run_program` |
| Look at an earlier text again in a long chat | `read_earlier_result` |
| Find and run an everyday tool | `find_tools`, `run_text_tool`, `run_file_tool` |
| Read a page or compare tabs | `read_page`, `find_in_page`, `page_links`, `page_metadata`, `screenshot_page`, `list_tabs`, `switch_tab`, `open_tab` |
| Act on a page | `list_page_elements`, `page_action`, `scroll_page`, `highlight_in_page` |
| Get files from a site | `page_action` (catches the download), `download_files` |
| Save a page's images with their captions | `capture_page_images` (one ZIP named after the page, with `captions.csv`) |
| Make and save files | `save_text_file`, `make_qr_code`, `list_files`, `save_to_downloads` |

They are defined in [src/agent/tools.js](src/agent/tools.js). Each has a name, a description, an input schema and error messages that tell the model what to do next. The loop that calls the model again and again is `loop()` in [src/agent/runner.js](src/agent/runner.js).

More things to try:

- **Study pack:** "Download every PDF linked on this page, merge them, add page numbers and save it to my Downloads."
- **Save an online manual:** "Save the full content of each chapter of this tutorial as its own .md file."
- **Images with captions:** "Capture all the images on this page with their captions and save the ZIP to my Downloads."
- **Clean up data:** "Extract all the email addresses on this page, remove duplicates, sort them and save them as a CSV."
- **Photos for the web:** attach photos and ask "Remove the metadata, resize to 1600 px wide and compress each one under 200 KB as WebP."
- **Website check:** "Check this page's SEO, list what to fix in order of importance, and save it as a Markdown file."
- **Form filling:** "Fill in this form with name Asha Rao and city Pune, but don't submit it."

## Examples and the tools the agent used

These are real runs with Gemini 3.5 Flash. Each log is what the **Save log** button produced, with every tool input, result (each cut at 30,000 characters) and token count.

| # | Request | Agent tools used, in order | Tokens | Log |
|---|---|---|---:|---|
| 1 | I want the Murlis of the last 10 days from this page, oldest first. After each Murli, add an A4 page with the QR code of this website. Merge all the Murlis and QR code pages into one PDF and save it to my Downloads. | `read_page` → `list_page_elements` → `page_action` → `download_files` → `make_qr_code` → `find_tools` → `run_file_tool` → `save_to_downloads` | 64,749 | [log](logs/1-murlis-with-qr-codes.md) |
| 2 | Compare the three GitHub projects I have open: name, stars, licence, latest release and what each is best for. Show a table and save it to my Downloads as frameworks.csv. | `list_tabs` → `read_page` → `switch_tab` → `read_page` → `switch_tab` → `read_page` → `find_tools` → `run_text_tool` → `save_text_file` → `save_to_downloads` | 89,080 | [log](logs/2-compare-github-projects.md) |
| 3 | Merge these two PDFs, add a DRAFT watermark and page numbers to every page, and save it to my Downloads as report.pdf. | `find_tools` ×3 → `list_files` → `run_file_tool` ×3 → `save_to_downloads` | 32,999 | [log](logs/3-build-a-pdf-report.md) |
| 4 | Highlight the title line that starts with “मीठे बच्चे” and the full answer (उत्तर) on this page, then explain the answer in simple English in 3 points. | `read_page` → `highlight_in_page` ×2 | 20,852 | [log](logs/4-highlight-and-explain-hindi.md) |
| 5 | Get the SHA-256 of 'EAG v4 Session 3' and the number of days from 2026-01-26 to 2026-12-25. Save both to results.txt. | `find_tools` → `run_text_tool` → `find_tools` → `run_text_tool` → `save_text_file` | 16,220 | [log](logs/5-exact-hash-and-dates.md) |

**Why an LLM can't do these alone:** it can't download files or edit PDFs, it can't see your tabs, and it can't calculate a hash reliably. In example 1 the site's download button has no link. The agent clicks it once, learns the file's real address, works out the addresses for the other days and puts 20 pieces in the right order.

![The agent finishing example 1](artifacts/screenshots/13-agent-save-log.png)

## Save a log of any request

When a request finishes, the agent shows the number of model calls, tool calls and tokens, the time taken, and a **Save log** button. The log is a Markdown file with:

- your request, the exact message sent to the model and the system prompt
- every model call, with what the agent said and its input, cached, output and thinking tokens
- every tool call, with its input, result, status and whether you approved it. Inputs and results over 30,000 characters are cut, and the log says how much was left out; the saved chat keeps them whole
- for bigger requests, the task list at the end and the result of the final check
- the final answer and the files it made

Requests that fail or that you stop have a log too. Logs never contain API keys, but they do contain the page text the agent read and the titles of tabs it listed, so check a log before you share it. Chrome built-in AI doesn't report tokens.

## The AI agent

Pick a model provider in the agent's settings (⚙):

- **Claude (Anthropic API):** paste an API key from console.anthropic.com. The default model is Claude Opus 5.6, which requires your organization to allow 30-day data retention; Sonnet 5.6 and Haiku 5.5 are also offered. Requests use adaptive thinking and stream the reply. Server-side refusal fallbacks are turned on for Opus and Sonnet, so a declined request can be retried on a fallback model. The key is stored only in this browser profile (`chrome.storage.local`).
- **Gemini, Vertex AI or your own model:** connects through a small helper program on your computer. See [Use Gemini, Vertex AI or your own model](#use-gemini-vertex-ai-or-your-own-model).
- **Chrome built-in AI:** Gemini Nano, running on your device for free. It needs Chrome 138 or later on supported hardware and downloads about 2 GB on first use. It is best for short tasks.
- **Ollama:** a local model on your computer. Start Ollama with `OLLAMA_ORIGINS="chrome-extension://*" ollama serve` and choose a model that supports tools, such as `qwen3:8b` or `llama3.1`.

### Use Gemini, Vertex AI or your own model

A small helper in `bridge/` holds your API key or Google sign-in, so neither is stored in the browser. You set it up once. After that, Chrome starts it when the agent needs it and stops it after a few minutes without use. You need Python 3.11 or later.

1. Choose how to connect:
   - **Gemini API key (no Google Cloud needed):** copy `bridge/.env.example` to `bridge/.env` and set `GEMINI_API_KEY`. Get a key from [Google AI Studio](https://aistudio.google.com/apikey).
   - **Vertex AI:** leave `GEMINI_API_KEY` empty and run `gcloud auth application-default login`. If your project isn't detected, set `MODEL_PROJECT_ID` in `bridge/.env`. When the sign-in expires, the agent tells you to run the command again.
   - **Any OpenAI-compatible API, or a local model server:** copy `bridge/models.example.json` to `bridge/models.local.json`, edit the entry you want, remove the others and set `default_model` to its `id`. Put its key in `bridge/.env` under the name in `api_key_env`. The model must support tool calling.
2. Run the setup once from `session3`: `python bridge/install.py` (`python3` on macOS and Linux). Run it again only if you move the folder.
3. In the agent, open ⚙, choose **Gemini / Vertex AI / your own model**, pick a model and click **Save**.

To use other models, create `bridge/models.local.json` (start from `bridge/models.example.json`). It replaces the built-in list in `bridge/models.json`. `model` is the provider's exact model id, and you can also set `temperature`, `max_output_tokens`, `thinking_budget` (Gemini), `context_window` (the model's or server's limit in tokens; set it if it is below about 70,000, so that long chats are compressed in time), `vision` (set it to `false` if the model can't see images) and `request_options`. If your server rejects `stream_options`, set it to `null` inside `request_options`; the log then won't show tokens. After changing the list or `.env`, open ⚙ in the agent and click **Save**.

The setup registers the helper with Google Chrome for your user account only, and only Toolnest can start it. To undo it, run `python bridge/install.py --remove`. `.env` and `models.local.json` are ignored by Git.

What the agent can do: search and run any text or file tool, read pages, save whole pages as Markdown, write short programs for repetitive work, find text in a page, list links, check page metadata, take screenshots, number the buttons and fields on a page and then click, type or choose options, scroll, highlight text, open and switch tabs, download files from a site (including a series, such as one PDF per day), look at images you attach, and save results to your Downloads folder.

Attach files with 📎, by dropping them on the panel, or by pasting an image with Ctrl+V. Claude and Gemini can see attached images. An Ollama model must support images. Chrome built-in AI can't see them, but tools can still edit them.

Safety:
- Clicking, typing and opening tabs each need your approval, and so does each batch of downloads. A program is approved once, with its code, websites and limits. You can turn approval off in settings.
- The agent is told that content from web pages and files is untrusted and must never be followed as instructions.
- The agent is told never to enter passwords or payment details, and not to submit, buy or post anything unless you asked for that exact action.
- At first the agent can read only the tab you opened Toolnest on. To let it read other tabs, choose **Allow on all sites** in Settings, or in the agent when it asks.

### Save pages as Markdown

`save_page_as_markdown` turns a whole page into a `.md` file. It is plain code: the text goes from the page into the file and never through the model, so nothing is shortened or reworded, and a long page costs no more tokens than a short one.

- **Kept:** headings, bold, italic, links with full addresses, lists, quotes, code blocks, tables, images with captions, footnotes and formulas (as TeX where the page provides it). Tables with merged cells are written as HTML inside the file.
- **Left out:** menus, hidden parts, colours, fonts and page layout. Images stay as links to the website.
- **Checked by code:** the result says what percentage of the page's visible text is in the file, and what is missing.

Text that a page draws as a picture can't be converted, and content that appears only after a click or endless scrolling is saved only if it has loaded.

### Programs for repetitive work

When the same steps are needed for many items, the agent does one by hand and then writes a short JavaScript program for the rest. The program calls the agent's own tools in a loop, so 16 pages take one or two model calls instead of dozens. Code notices the chance, for example when addresses on a page differ only by a number or when the same steps were done twice, and tells the agent.

- You approve each program once. The card shows what it does, its code, the websites it may use, and the most pages and downloads. Code enforces these limits, also when a site redirects.
- It runs in a sandbox without internet or browser access. All it can do is call the agent's tools. Each click or text it types still needs its own approval.
- It ends after 10 minutes, when it hangs, or when you press **Stop**. If Chrome stops in the middle, it is not run again by itself: the agent gets the list of what was already done.

![A program waiting for approval](artifacts/screenshots/17-agent-program.png)

## Durability

The agent runs in the extension's background worker, not in the side panel, and saves every step before it starts the next one.

| If this happens | The agent |
|---|---|
| You close the side panel | Keeps working. A notification tells you when it needs your approval (with **Approve** and **Decline** buttons) or has finished. Open the panel again to see the whole chat. |
| The network drops, or the model is overloaded or rate limited | Tries again up to 5 times with growing waits (2 times for Ollama or a stopped helper), then pauses with a **Resume** button |
| Your sign-in expires or your key is rejected | Pauses at once and says why. Fix it, then click **Resume**. |
| Chrome crashes or restarts, or you reload the extension | Shows where it was interrupted, with **Resume** and **Discard**. It uses no tokens until you choose. |
| Chrome stops the background worker | Carries on by itself from the last saved step |

![The agent after a crash, offering Resume and Discard](artifacts/screenshots/15-agent-interrupted.png)

An action that was cut off halfway, such as a click, is never repeated by itself, because it may already have happened. The step is marked **Unclear**, the model is told to check the page first, and doing it again needs your approval even if you turned approvals off.

Things to know:
- Nothing runs while Chrome is closed.
- Each task works on the tab it started on, so you can use other tabs meanwhile. Keep the task's tab open.
- All Chrome windows share one chat, and one task runs at a time.
- There is no limit on the number of steps. A task runs until it is done or you press **Stop**, or until one of the safety stops in [Long tasks](#long-tasks) pauses it.

## Long tasks

Three things keep the agent on track.

- **Task list.** For every message that needs work, the agent writes a short list before it uses any other tool, and ticks it off as it works. When you answer a question of the agent or ask for more, the list goes on: finished tasks stay ticked, open ones are changed and new ones are added. Another task starts a fresh list, and a message such as "thanks" gets none. For each new message, code tells the agent what is done, what failed and what it last asked you. The list is saved with the chat, so the agent can't lose a part.
- **Check before finishing.** If there were at least 2 tasks or 5 tool calls, the agent compares its work with everything you asked for in this chat before it stops. It also sees which results showed only a part, so that "not in the first 150 links" is not taken as "does not exist". If something is missing, it does it. This costs one extra model call. The same model does the check, so it finds forgotten parts better than wrong facts.
- **Safety stops.** If 6 steps in a row repeat earlier ones and bring nothing new, the agent is told to try another way. After 12, the task pauses. It also pauses when one request has used 1 million tokens. Cached tokens cost about a tenth, so they count as a tenth here. **Resume** carries on, with the same number of tokens again. You can change or turn off the token budget in the agent's settings (⚙).

![The agent working through a task list](artifacts/screenshots/16-agent-tasks.png)

Chrome built-in AI skips the final check, and the token budget doesn't work with it because it doesn't report tokens.

## Long chats: context compression

The model gets the whole conversation again on every step, so long tasks would get slower, cost more and in the end not fit. Two things keep it small.

**Long texts are truncated after they were used.** A text of more than 2,000 characters stays whole for the next 4 rounds. After that, only its first words are sent, with a note on how to get it back. This applies to tool results, to long texts the agent wrote into a tool, and to long messages. The agent can't copy a truncated text into a file by mistake, because code refuses such a call.

**Long chats are compressed.** When a request would still be over about 50,000 tokens (or 70% of the limit of a smaller model), the agent compresses it first:

1. **Shortens old results.** Long tool results older than the last 3 rounds become a short note with their step number and first words. This needs no model call.
2. **Summarizes, if that is not enough.** The same model writes notes about the older part, and the newest part stays word for word. Your own requests, the file list and the task's tab are added by code, so the notes cannot lose them.
3. **Tells the agent.** It gets a message saying what was compressed and that nothing was undone. The timeline shows a line with the tokens before and after.

Only what is sent to the model gets smaller. The chat on your disk keeps every result in full. (**Save log** cuts each result at 30,000 characters.) When the agent needs an exact earlier text, it calls `read_earlier_result`, which reads it from that saved chat without opening the page again. The exception is screenshots the agent took: once an old one is dropped, it has to take a new one.

Token counts are estimates, corrected with what the model reports. For Ollama, the limit is the context size it loaded the model with; if that is small (4,096 is common), raise it with `OLLAMA_CONTEXT_LENGTH`, because the agent's instructions and tools alone need a few thousand tokens. Chrome built-in AI has little room, so it starts again from a short retelling of the chat.

## Privacy

- Tools run locally and work offline.
- The current chat is stored on your computer, in this browser profile, so that it survives a restart. It includes the page text the agent read, your attachments and the files it made. **New chat** (＋) deletes all of it. API keys are not part of it.
- The agent sends data only when you send it a message.
  - With Claude, your messages, images you attach, the page text the agent reads and any screenshots it takes go to Anthropic's API with your key.
  - With the local helper, the same data goes to the model you set up there, such as Gemini or Vertex AI.
  - With Chrome built-in AI or Ollama, nothing leaves your computer.
- Toolnest has no analytics and no server.

Permissions:

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Read the tab you open Toolnest on, only when you use a page tool or the agent |
| `tabs` | Show the agent the titles and URLs of your tabs |
| `storage` | Keep settings, favorites and your API key |
| `offscreen` | Run the PDF, image and text tools and the agent's programs while the panel is closed |
| `alarms` | Continue a running task if Chrome stops the background worker |
| `notifications` | Tell you when the agent needs approval or has finished while the panel is closed |
| `contextMenus`, `sidePanel` | Right-click actions and the agent panel |
| `downloads` | Save the agent's files to your Downloads folder, and notice files a page downloads when the agent clicks |
| `nativeMessaging` | Let Chrome start the optional local helper |
| Hosts | `api.anthropic.com` is used for Claude. `localhost` and `127.0.0.1` are used for Ollama. Access to all sites is optional and off until you allow it. |

## Development

```
npm run build     # bundle src/ → dist/ with esbuild
npm test          # unit tests (node --test)
python -m unittest discover -s test -p "*_test.py"   # helper tests; needs bridge/requirements.txt
npm run e2e       # build, then load dist/ in Chromium with Playwright and drive every page
node test/markdown.mjs  # page to Markdown tests in Chromium
node test/durable.mjs   # crash, reload and closed-panel tests in Chromium (after a build)
```

The browser tests need Playwright. They run the agent against mocked models, so they need no API key. They write screenshots to `artifacts/screenshots/`.

Layout: `src/core` holds the image and PDF engines, `src/tools` holds tool definitions and the registry, `src/agent` holds the agent's loop, tools, model providers and saved state, `src/offscreen` is the hidden page that runs tools for it, `src/sandbox` runs the agent's programs, and `src/app`, `src/popup` and `src/sidepanel` hold the three pages. `src/background.js` is the service worker. `bridge` holds the optional local helper. To add a tool, add an object to the list in `src/tools/text.js` or `src/tools/files.js`. It then appears in search, its category and the agent's `find_tools` automatically.

Libraries used: pdf-lib, pdf.js, jsQR, qrcode, js-yaml, marked, heic2any and @anthropic-ai/sdk.
