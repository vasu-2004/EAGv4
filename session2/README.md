# Recall — turn web highlights into AI flashcards

Session 2 upgrades the original Session 1 Recall extension with two Gemini models, real streaming, strict JSON schema validation and a single error-aware retry. No video or YouTube work is included, as requested.

**Current verification:** the unpacked extension runs in real Chromium with live Gemini Flash and Flash-Lite. Both streamed visible partial output, produced validated previews, saved cards and supported study with reload persistence. The live baseline completed: both models passed 7/8 task-coverage checks and 8/8 final validation checks. Fixture screenshots remain separately labeled. See [testing](TESTING.md) and [baseline results](evaluation/RESULTS.md).

## Install and run (Windows)

Prerequisites: Chrome/Chromium, Python 3.11+, Google Cloud CLI, and a Google Cloud project with Vertex AI enabled, access to the chosen models, and billing. Model calls may incur token charges; the extension itself has no subscription.

1. Extract the full source ZIP, or use this `session2` folder. Do not move it after loading the extension without reloading its new location.
2. Authenticate in a terminal: `gcloud auth application-default login`. Complete Google's browser sign-in; never put passwords, access tokens or service-account keys in the source code.
3. If ADC cannot detect your project, set `$env:MODEL_PROJECT_ID = 'your-project-id'` in that terminal.
4. Run `powershell -ExecutionPolicy Bypass -File .\start.ps1`. This creates a local Python environment, installs the bridge requirements and starts the server on `127.0.0.1:8765`. Leave the terminal running. Alternatively install requirements yourself and run `python -m uvicorn bridge.server:app --host 127.0.0.1 --port 8765`.
5. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the `extension` folder containing `manifest.json`. For the extension-only ZIP, extract it and select its root folder. Chrome's Load unpacked does not accept the ZIP itself.
6. Open Recall → **Connection**. Copy the value from `.local/bridge-token.txt` into the token field and click **Save & check connection**. This checks the local bridge; a generation request also tests Google authentication.
7. Highlight a passage on a regular webpage and open Recall. Choose a model and card count, then **Generate flashcards**. Or right-click the highlight → **Make flashcards with Recall** to open a persistent tab. The tab is recommended for longer sessions.
8. Watch JSON arrive, inspect the validated preview and source quotations, then save. Library supports search, JSON backups and Markdown export. Study supports answer reveal, Again, and Got it scheduling.

Only the selected/pasted passage goes to Google when you press Generate. Full webpages, browsing history, existing cards and source URLs are not sent. Manual cards, search and study work offline. Keep the popup open during generation: closing it ends the UI request; use the tab option before starting. Cancellation stops receiving output but a provider request already underway may still finish and be billed.

## What changed from Session 1

- Retained the original icons, Manifest V3 architecture, local `deck` storage format, activeTab capture approach and source-text fragment helper. The original ZIP is untouched in `../session1`; extracted originals are in `original/Recall`.
- Added Gemini 2.5 Flash and Flash-Lite through a credential-protecting local Vertex AI bridge.
- Streamed newline-delimited JSON events; live raw JSON is visible before final validation. Pending text is never saved as a card.
- Added a shared JSON Schema, independent server/client validation, quote grounding, exact card count, duplicate-question rejection and precisely one validation retry with the error message.
- Added a clean interface, dark mode, preview-before-save, right-click capture, subjects/tags, due-card dashboard, simple spaced repetition, local review counts, JSON import/export and editable manual answers.
- Fixed source navigation for paraphrased AI answers by using exact evidence, and prevented unsupported URLs from becoming links. Imported data is validated before any cards are saved; rendering uses text nodes rather than model HTML.

Study scheduling is deliberately simple: Got it advances to 1, 3, 7 and 14 days; Again resets the interval and requeues the card. It is not FSRS or SM-2. Import deduplicates by question + answer and resets schedules for newly imported cards.

## Run the evaluation

From this folder, with valid ADC:

```powershell
.venv/Scripts/python.exe -m evaluation.run
```

This makes 16 baseline tasks (8 per model), with at most one additional model call for each validation failure. Read `evaluation/RESULTS.md` for the short table and definitions; `evaluation/results.json` records outputs, usage, errors and attempt histories. `evaluation/tasks.json` contains the fixed inputs and coverage criteria. The benchmark uses exactly the same `bridge.engine.generate` function as the extension.

Two different Gemini models satisfy the two-model comparison; a Claude account is not required. Model availability can change. If either is unavailable on your project, update the allowlist, UI and pricing together and rerun the entire baseline before making a comparison claim.

## Tests

```powershell
python -m unittest discover -s tests -v
node --test tests/validation.test.mjs
python -m pip install playwright
python -m playwright install chromium
python tests/browser_test.py
```

`browser_test.py` needs the production bridge running. `streaming_browser_test.py` needs it stopped because the test temporarily owns port 8765 with an explicitly fake model stream. Browser tests use `RECALL_CHROMIUM_PATH` if set; otherwise Playwright's installed Chromium. Node 22+ is used only for tests, not the extension. Tested dependency versions are in `requirements-tested.txt`.

For an actual provider integration check, run `python tests/live_browser_test.py` with the production bridge running and valid ADC. It makes two billable tasks, one per model, verifies visible intermediate output, saves generated cards, reviews one and checks persistence. Evidence is in `artifacts/live-browser-results.json` and `artifacts/live-gemini-*.png`.

## Permissions and data

- `activeTab` + `scripting`: read selected text only after opening Recall on that tab. Restricted Chrome pages and the Chrome Web Store may reject capture; paste text instead.
- `storage`: local cards/theme/token and short-lived capture handoff.
- `contextMenus`: selection → Recall action.
- Host access to `http://127.0.0.1/*`: the local bridge; the extension CSP restricts connections to port 8765. Chrome host permission patterns cannot constrain ports.
- No broad website access, telemetry, externally hosted scripts, API key in the extension or cloud sync.

The bridge binds only to loopback, requires a random bearer token, checks Host and Origin, allows only extension CORS origins and validates input limits. Its local pairing token is not a Google credential, but should still stay private. `.local`, `.venv` and credentials are excluded from the source package. To rotate pairing, stop the bridge, delete only `.local/bridge-token.txt`, restart and reconnect Recall. This is a personal desktop helper, not a multi-user hosted API.

Use one Recall workspace at a time when editing a deck: concurrent storage writes across multiple tabs are not transactionally merged. Export JSON regularly. A different unpacked extension path may produce a different Chrome extension ID/storage area; preserve your old installation and export before migrating. Existing Session 1 cards under the same extension ID are readable with default study metadata.

## Files to submit

- `Recall-session2-extension.zip`: installable unpacked extension archive.
- `Recall-session2-source.zip`: extension, bridge, tests, evaluation, docs and browser evidence, excluding secrets and runtime dependencies.
- [Submission write-up](SUBMISSION.md), [code explanation](HOW_IT_WORKS.md), [testing report](TESTING.md), and [results table](evaluation/RESULTS.md).

The live model comparison is complete. Google credentials may require periodic reauthentication on future runs. No YouTube link is claimed.
