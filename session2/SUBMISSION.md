# Recall — grounded flashcards with streaming AI

**Problem:** Students often highlight useful information but never revisit it. Turning those highlights into focused revision questions manually takes time, while unchecked AI output can introduce unreliable facts or break an application's expected format.

**Solution:** Recall is a Manifest V3 Chrome extension that turns selected passages into reviewable flashcards. It builds on the original Session 1 capture, local storage, search, study and source-navigation features. Session 2 adds a choice of Gemini Flash and Flash-Lite, incremental response display, schema-constrained JSON, independent validation and one corrective retry containing the validation error.

**Practical features:** Exact source quotations, preview before saving, source links, editable manual cards, local library search, categories and tags, simple spaced repetition, due-card/review counters, dark mode, right-click capture, and JSON/Markdown exports. No browsing-history collection or automatic page scanning.

**Technology:** HTML, CSS and vanilla JavaScript; Chrome Manifest V3, `chrome.storage.local`, `activeTab`, scripting and context-menu APIs; Python, FastAPI and Google Gen AI SDK; Vertex AI ADC authentication; JSON Schema validation; streamed NDJSON over a local extension-restricted connection. No frontend framework or remotely loaded extension code.

**Distinctive value:** Each AI card carries an exact supporting quote from the selected passage. Incomplete or invalid model output cannot become a saved card. The user sees the response arrive and can verify the final result before adding it to a personal revision library.

**Evaluation:** The repository includes a fixed eight-task baseline covering science, computing, history, mathematics, Spanish text, numbers, short passages and an embedded instruction attack. Both Gemini models use identical prompts, schema and generation settings. The [results table](evaluation/RESULTS.md) reports success, validation, latency and estimated cost with explicit metric definitions and raw attempt data.

**Results:** Both models passed 7/8 predefined task-coverage checks and 8/8 final validation checks. Flash passed 8/8 first-pass validations, averaging 1.99 seconds and an estimated $0.003429 for its eight tasks. Flash-Lite passed 7/8 first-pass validations, repaired the remaining response with one retry, averaged 1.40 seconds and cost an estimated $0.000805 for its eight tasks. Each model omitted a required concept in one otherwise valid output; these remain recorded as task failures. This small sample measures this task set, not general model quality.

**Current completion status:** Implementation, local automated tests, the live two-model benchmark and end-to-end live Chromium generation are complete. Both models visibly streamed responses, validated previews and saved usable flashcards; study progress persisted after reload. Raw outputs and usage evidence are included. Video/YouTube and social posting are excluded at the user's request.

**Usefulness:** Recall makes active recall a natural next step after reading, keeps the original context available and stores the study library on the learner's device. Manual study remains available without the AI service.

**Instructor reproduction (v2.1):** A Gemini API key in local `.env` is sufficient, without gcloud setup. Alternatively choose Claude or an OpenAI-compatible endpoint and any available model ID through `models.local.json`. Keys never enter Chrome storage or the repository. The model dropdown and benchmark accept configured aliases, and missing pricing is reported as N/A. Provider adapters have controlled protocol and Chromium integration tests; the historical live Gemini/Vertex benchmark remains unchanged. See PROVIDERS.md.
