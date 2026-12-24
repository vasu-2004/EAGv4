# Explaining Recall to an instructor

## The one-minute explanation

Recall converts a selected webpage passage into study questions. The Chrome extension reads only the selection and sends it to a local Python bridge when the user clicks Generate. The bridge authenticates to Vertex AI with Google's Application Default Credentials and requests a streamed Gemini response constrained by a JSON Schema. Text chunks appear immediately in the extension. Once the response finishes, the bridge validates the JSON and checks that each supporting quotation appears in the original passage. A failed validation triggers exactly one retry containing the error message. The extension validates successful data again, previews it, and saves cards locally only after the user clicks Save.

## Code map

| File | Responsibility |
|---|---|
| `extension/manifest.json` | Manifest V3 entrypoints, minimal permissions, local-only connection policy |
| `extension/background.js` | Right-click menu and selection handoff to the workspace tab |
| `extension/popup.js` | Selection capture, UI, fetch stream, preview, storage, study, import/export |
| `extension/core.js` | Preserved Session 1 helpers, including safe source text-fragment links |
| `extension/validation.js` | Strict validator for the schema vocabulary in use; streaming NDJSON decoder |
| `extension/schema.json` | Shared contract for model output |
| `bridge/server.py` | Extension-restricted loopback HTTP endpoint; streams events without buffering the full reply |
| `bridge/engine.py` | Gemini request, JSON validation, grounding checks, one retry and usage measurements |
| `evaluation/run.py` | Same pipeline applied to fixed tasks for both models, then a Markdown table |

## Schema and validation

The response is an object with a `cards` array (1–3 items). Every card must have exactly five fields: `question`, `answer`, `evidence`, `subject`, and `tags`. String lengths and tag counts are bounded. Extra fields and incorrect types are rejected. Additional application checks require the requested number of cards, nonblank content, unique questions and exact evidence substrings.

Native Gemini structured output reduces malformed responses but does not replace validation. The Python side uses `jsonschema` (Draft 2020-12). The extension implements the limited schema vocabulary used by this file, not a general JSON Schema engine. Schema changes introducing other keywords must also update the client validator and tests.

Grounding checks prove that a quotation is present, not that the question and answer are factually entailed by it. The preview asks users to check answers; the baseline adds simple declared keyword-coverage checks. Neither is a substitute for an expert factual review.

## Why streaming needs two stages

Partial JSON is often incomplete and cannot yet pass schema validation. Recall therefore displays incoming text in a live preview without trying to save incomplete cards. Events are `attempt`, `delta`, `retry`, `complete`, and `error`. The browser uses `ReadableStream` and a streaming `TextDecoder`; the parser buffers incomplete event lines and handles multibyte characters split across chunks.

On the first validation failure, the original output and the exact validation error are appended to the conversation. The next generation is the only retry. A second invalid reply becomes an error, with no save action. Authentication, quota and network errors do not consume a validation retry. Unit tests force both repair and repeated failure paths, since a real model may not naturally violate its schema during a small baseline.

## Why a local bridge

The existing workspace uses Vertex AI with Google ADC. A browser extension cannot safely reuse those desktop credentials directly. The small Python bridge keeps Google credentials out of the extension and repository while allowing both selected Gemini models. The tradeoff is that AI generation needs the helper running. A standalone API-key edition would be a different setup, not a hidden fallback.

## Metrics you should be able to explain

- **Success:** valid final result, exact supporting quotes, expected card count and predeclared concept keyword coverage.
- **Valid JSON:** measured here as parsing plus schema and application checks, both first pass and after retry.
- **Latency:** wall time from request processing to validated result, including retry and any cold authentication. First-token latency is recorded separately.
- **Cost:** provider token usage multiplied by published rates, summed over both attempts when needed. It is an estimate, not a billing invoice.

The checked-in live run completed after Google reauthentication. Flash scored 7/8 on task coverage and 8/8 first-pass validation. Flash-Lite scored 7/8 on task coverage, 7/8 first-pass validation and 8/8 final validation after one repair. The separate live Chromium test confirms both models visibly stream, validate and save through the actual extension. Fixture tests still provide controlled coverage of failures and cancellation and are not counted as model benchmarks.

## Version 2.1 provider configuration

`bridge/config.py` loads the selected JSON model list and key-variable names. `.env` supplies private keys; no key is sent to the extension. `bridge/providers.py` converts Gemini, Anthropic and compatible Chat Completions streams into one common chunk format. The existing engine validates every completed reply, handles one corrective retry and measures provider usage. The extension loads the safe `/models` catalog rather than maintaining a model allowlist. Gemini auto mode uses a key when supplied, otherwise the existing ADC path. Arbitrary model IDs work within the supported API protocols; unsupported proprietary APIs need an adapter. See PROVIDERS.md.
