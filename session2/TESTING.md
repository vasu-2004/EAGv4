# Recall Session 2 — testing report

## Summary

| Layer | Actual execution | Result |
|---|---|---|
| Python pipeline/server/config/providers/benchmark | `python -m unittest discover -s tests -v` | 21 tests passed |
| JavaScript/schema/stream/source | `node --test tests/validation.test.mjs` | 4 tests passed |
| Real unpacked extension | Playwright with Chromium 151.0.7922.34, headless, actual MV3 extension APIs | 15 checks passed |
| Real delayed HTTP stream in Chromium | Controlled test server, fake model output, real network chunks | 4 checks passed |
| Live Gemini Flash baseline | 8 tasks, 8 model calls | 7/8 task coverage; 8/8 first-pass and final validation |
| Live Gemini Flash-Lite baseline | 8 tasks, 9 model calls including one retry | 7/8 task coverage; 7/8 first-pass, 8/8 final validation |
| Live extension integration | Actual Chromium → local bridge → Vertex AI, both models | Visible intermediate streams, two valid previews per model, save, study and reload passed |

The general UI/failure tests use explicitly labeled fixtures. A separate live browser test contacts Vertex AI with no mocks and verifies both models. The final live benchmark and live browser evidence were recorded after successful Google reauthentication; earlier authentication failures were infrastructure issues, not model-quality failures.

## What passed

Python tests cover output streaming, token accounting without double-counting per-chunk cumulative usage, malformed JSON repair, the exact validation error in the corrective prompt, no more than two attempts, schema/type/unknown-field rejection, missing evidence, blank content, requested counts, duplicate questions, no transport retries, input bounds, and bridge Host/Origin/custom-header checks.

JavaScript tests cover strict schema rejection, source grounding and count, split UTF-8 bytes and NDJSON event boundaries, final event without a trailing newline, and safe source-fragment creation with executable URL rejection.

The real Chromium extension test covers installation/loading, automatic operation without token pairing, manual-card save and reload persistence, search, reveal, Again, Got it, due counts, review totals, persistent dark mode, fixture-based generation preview and explicit save, JSON/Markdown downloads, duplicate-safe reimport, invalid import rejection with no partial writes, confirmed deletion, retry/error display, truncated stream rejection, short input validation, and capture handoff through session storage. There were no page JavaScript errors.

The separate streaming test sends NDJSON events over real HTTP with 800 ms delays. It checks that the browser displays incomplete JSON before the final event, hides Save during streaming, validates the final object, and cancels without saving. It does not contact Google and has no benchmark cost/latency significance.

## Evidence

- `artifacts/browser-test-results.json`: browser version, checked flows, JavaScript errors and explicit fixture labeling.
- `artifacts/streaming-test-results.json`: real transport test results, labeled non-live model.
- `artifacts/chromium-create.png`: actual extension UI in Chromium.
- `artifacts/chromium-validated-preview-fixture.png`: actual extension UI showing fixture-generated cards and **fixture timing/token values**. Not evidence of a model call or benchmark.
- `artifacts/chromium-streaming-fixture.png`: incomplete JSON visible before the fixture stream finishes.
- `artifacts/browser-export.json` and `.md`: files downloaded through the real extension.
- `evaluation/results.json`: 16 real model tasks with raw outputs, errors and usage for all 17 attempts, including a successful validation retry.
- `evaluation/RESULTS.md`: measured live baseline table, metric definitions and rerun instructions.
- `artifacts/live-browser-results.json`: live responses, UI metrics, stream mutation observations, saved-card counts and study/reload result.
- `artifacts/live-gemini-2.5-flash.png` and `artifacts/live-gemini-2.5-flash-lite.png`: actual validated previews from live Google responses in Chromium, without fixtures.

## Original-project findings addressed

1. No AI, streaming, schema validation, retry or benchmark existed. Added the complete shared pipeline and reproducible task set.
2. Original answers could only come from captured text. Added manual answer editing/pasting and generated previews.
3. Original study sessions had no persistent schedule or progress. Added due dates, levels and review counts.
4. Source links used answers directly. AI answers may paraphrase, so links now prefer exact supporting evidence.
5. Original UI had no categories, dark mode, JSON backup/import or context menu. Added these without frontend dependencies.
6. A model string could be unsafe if rendered as HTML. All model/backup text is inserted via `textContent`; source schemes are restricted.
7. Interrupted responses could be mistaken for complete data. Only a validated `complete` event enables Save; end-of-stream without completion is rejected.

## Remaining limits and manual checks

- Native provider schema support, live streaming and both model baselines are now verified in this account. Google sign-in may expire again; reruns require valid ADC. The preexisting workspace's older benchmark was not reused as evidence.
- The native Chrome toolbar action and native right-click menu click were not driven by the headless harness. Session-storage handoff was tested directly. Manually highlight text, open Recall from the toolbar, and repeat through the right-click menu on an ordinary HTTPS page.
- Source-link construction was tested; the browser's visual scroll-to-text behavior depends on the source page still containing the quotation and supporting text fragments. It was not verified across arbitrary websites.
- Multi-tab deck writes are not transactionally merged. Use one editing workspace. The extension is not a public hosted service and the bridge has no multi-user quota system.
- Exact-quote validation cannot prove semantic truth. Review AI answers. The baseline keyword rubric is intentionally transparent but limited.
- No videos or YouTube work were performed, by request.

## Repeat the live verification

1. Run `gcloud auth application-default login` and complete Google's browser sign-in.
2. Start the bridge, open Recall, select a passage and generate with each model. Check streamed text, valid preview, save, study and source navigation.
3. From `session2`, run `python -m evaluation.run` (or the `.venv` Python). Review generated cards and `evaluation/RESULTS.md`.
4. Run `python tests/live_browser_test.py` for the automated live extension check. Update this report using the actual outcomes, then run `python package.py` to refresh both ZIPs and SHA-256 sums.

## Version 2.0.2 token-removal correction

The current files were found to contain the older 2.0.0 token screen. Removed the Connection section, token gate and Authorization header, and removed bridge bearer-token authentication. Generation now requires an extension Origin plus a fixed custom header and uses Google ADC. Old stored pairing values are discarded without changing the deck. Python and JavaScript checks were rerun; the Chromium UI test verifies no Connection tab is present.

## Version 2.1 configurable API providers

- Added Gemini API-key mode with no ADC requirement, retained automatic existing gcloud fallback, and added Anthropic Messages and OpenAI-compatible Chat Completions adapters. Model IDs, endpoints, temperature, output limits, model-specific parameters and optional prices come from JSON configuration.
- The extension loads the model dropdown through `/models`. No key, environment variable value, endpoint or private request option is returned to the extension. There is still no Connection tab or pairing token.
- New tests check API-key routing without ADC, existing ADC routing, arbitrary configured model IDs, invalid config and reserved-option rejection, secret-free public metadata/errors, both HTTP authentication formats, SSE text deltas, native schema payloads, keyless local servers, unknown usage/pricing, exact error-aware repair, only one retry, HTTP errors without retry and truncated-stream rejection. A benchmark report test verifies custom aliases and preservation of the original baseline.
- `tests/provider_browser_test.py` runs actual Chromium through the production helper against local HTTP fixtures for Gemini's native API, Anthropic Messages, authenticated compatible chat and keyless compatible chat. All four model choices were loaded automatically, validated and saved, with no page errors. This uses real protocol/network/SDK code but explicitly **does not** verify real API-provider account access. Evidence: `artifacts/provider-browser-results.json`.
- The existing UI regression test passed its 15 checks. Both real Gemini models were also regenerated through the updated helper using the existing working gcloud setup: visible streaming, two-card previews, saving, study and reload passed. The original submitted two-model baseline was preserved; it was not replaced with fixture or new-provider results.
- No real Gemini API key, Anthropic key or compatible-provider key was supplied for this change. Those account paths are protocol-tested with fixtures; live use depends on the instructor's valid key, available model ID and quota. Do not claim arbitrary proprietary API compatibility.
- Reproduce provider integration testing with the normal helper stopped: `python tests/provider_browser_test.py`. See PROVIDERS.md for instructor setup and supported configuration formats.
