# Toolnest: local tools and an AI agent for Chrome

Toolnest is a Chrome extension (Manifest V3) with 76 everyday tools for images, PDFs, data, text and web pages. Every tool runs inside the extension, on your own computer, and nothing is uploaded. A built-in AI agent in the side panel can use those tools and your open tabs for you.

## Install (developer mode)

1. `npm install`
2. `npm run release` (or `npm run build` for readable output). This writes the extension to `dist/`.
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose `dist/`.

Chrome 120 or later is required. To load a prebuilt copy, unzip `toolnest-1.0.0.zip` (in this folder) and load that folder.

## Where things are

| Place | How to open | What it does |
|---|---|---|
| Popup | Toolbar icon, or **Alt+T** | Search tools, run quick actions on the current page (screenshot, QR code, links to CSV, copy text, SEO check), open the agent |
| Workspace | "Open all tools" in the popup | All tools, pipelines, favorites, recent tools and settings. Drop any file on the home page and it suggests the right tool. **Ctrl+K** searches. |
| Agent | "Ask the agent" in the popup, or **Alt+A** | Chat that reads pages, clicks and types (after you approve), and runs tools on files you attach |
| Right-click menu | Select text, or right-click a page or link | Send a selection to a tool or to the agent, summarize the page, or make a QR code for a link |

## Tools

**Images (18):** Image Compressor (with a target size in KB), Image Converter, HEIC to JPG, Image Resizer, Image Cropper, Rotate & Flip, Photo Filters & Adjust, Watermark Image, Remove Photo Metadata, Passport Photo Sheet (4×6 print with 2×2 in, 35×45 mm and other sizes), Favicon Generator (.ico and PNGs), Image Color Palette, Shorts/Reels Safe Zone, Image to Base64, SVG to PNG, QR Code Reader, QR Code Generator (including Wi-Fi), Screen Color Picker.

**PDF (12):** Merge PDF (images too), Split PDF, Extract or Reorder Pages, Delete Pages, Rotate PDF, Compress PDF (with a target size in MB), PDF to JPG/PNG, Images to PDF, Add Page Numbers, Watermark PDF, PDF to Text, PDF Metadata Editor.

**Data (9):** JSON Formatter, JSON Minify, JSON Validator, JSON ↔ CSV, YAML ↔ JSON, JSON Path Lookup, Query String ↔ JSON.

**Developer (15):** MCP Config Validator, JWT Decoder, Base64 Encode and Decode, URL Encode/Decode, HTML Escape, Hash Generator (MD5, SHA-1, SHA-256, SHA-512), UUID Generator, Timestamp Converter, Regex Tester, Number Base Converter, Color Converter, Cron Explainer, Password Generator, AI Token Estimator.

**Text (13):** Word & Character Counter, Case Converter, Slug Generator, Remove Duplicate Lines, Sort Lines, Clean Up Whitespace, Find & Replace, Extract Emails/URLs/Numbers, Markdown to HTML, HTML to Plain Text, Lorem Ipsum, Line Tools, Text Diff Checker.

**Calculators (4):** Proportion Solver (A : B = C : x), Percentage Calculator, Unit Converter, Date Difference.

**Page tools (5):** Screenshot Tab, Extract Page Links, Extract Page Images, Page SEO & Meta Check, Page to Clean Text.

**Pipelines** chain tools in one click: web-ready photos, scans to an email-ready PDF, clean a messy list, CSV to a YAML config. After any tool runs, its output can be sent to another tool ("Send output to…" or "Continue with…").

Compress PDF works by turning pages into images, so its text can no longer be selected. The tool says so on its page.

## The AI agent

Pick a model provider in the agent's settings (⚙):

- **Claude (Anthropic API):** paste an API key from console.anthropic.com. The default model is Claude Opus 5.6, which requires your organization to allow 30-day data retention; Sonnet 5.6 and Haiku 5.5 are also offered. Requests use adaptive thinking and stream the reply. Server-side refusal fallbacks are turned on for Opus and Sonnet, so a declined request can be retried on a fallback model. The key is stored only in this browser profile (`chrome.storage.local`).
- **Chrome built-in AI:** Gemini Nano, running on your device for free. It needs Chrome 138 or later on supported hardware and downloads about 2 GB on first use. It is best for short tasks.
- **Ollama:** a local model on your computer. Start Ollama with `OLLAMA_ORIGINS="chrome-extension://*" ollama serve` and choose a model that supports tools, such as `qwen3:8b` or `llama3.1`.

What the agent can do: search and run any text or file tool, read pages, find text in a page, list links, check page metadata, take screenshots, number the buttons and fields on a page and then click, type or choose options, scroll, highlight text, open and switch tabs, and save results as files you can download.

Safety:
- Clicking, typing and opening tabs each need your approval. You can turn approval off in settings.
- The agent is told that content from web pages and files is untrusted and must never be followed as instructions.
- The agent is told never to enter passwords or payment details, and not to submit, buy or post anything unless you asked for that exact action.
- At first the agent can read only the tab you opened Toolnest on. To let it read other tabs, choose **Allow on all sites** in Settings, or in the agent when it asks.

## Privacy

- Tools run locally and work offline.
- The agent sends data only when you send it a message.
  - With Claude, your messages, the page text the agent reads and any screenshots it takes go to Anthropic's API with your key.
  - With Chrome built-in AI or Ollama, nothing leaves your computer.
- Toolnest has no analytics and no server.

Permissions:

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Read the tab you open Toolnest on, only when you use a page tool or the agent |
| `tabs` | Show the agent the titles and URLs of your tabs |
| `storage` | Keep settings, favorites and your API key |
| `contextMenus`, `sidePanel` | Right-click actions and the agent panel |
| Hosts | `api.anthropic.com` is used for Claude. `localhost` is used for Ollama. Access to all sites is optional and off until you allow it. |

## Development

```
npm run build     # bundle src/ → dist/ with esbuild
npm test          # unit tests (node --test)
npm run e2e       # build, then load dist/ in Chromium with Playwright and drive every page
```

The browser test needs Playwright. It runs the agent against a mocked Claude API, so it needs no API key. It writes screenshots to `artifacts/screenshots/`.

Layout: `src/core` holds the image and PDF engines, `src/tools` holds tool definitions and the registry, `src/agent` holds the agent's tools, model providers and settings, and `src/app`, `src/popup` and `src/sidepanel` hold the three pages. `src/background.js` is the service worker. To add a tool, add an object to the list in `src/tools/text.js` or `src/tools/files.js`. It then appears in search, its category and the agent's `find_tools` automatically.

Libraries used: pdf-lib, pdf.js, jsQR, qrcode, js-yaml, marked, heic2any and @anthropic-ai/sdk.
