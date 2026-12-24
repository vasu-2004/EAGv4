# Reproduce Recall with your own key and model

Recall 2.1 supports **Gemini API keys, Google Vertex ADC, Anthropic Messages, and OpenAI-compatible Chat Completions APIs**. You can change model IDs, keys, endpoints, generation options and pricing without editing extension code. The same streaming, complete-response validation, source-quote checks and one corrective retry apply to every adapter.

This does not promise compatibility with every proprietary API or every model. A service must speak one of the supported protocols and stream text. A model that refuses the task, lacks enough output budget or cannot produce the schema may fail validation even in prompt mode. Provider availability and billing depend on your account.

## Fastest setup: Gemini API key, no gcloud

1. Obtain your own [Gemini API key](https://aistudio.google.com/apikey).
2. Open a terminal in `session2`. Copy `.env.example` to `.env` and fill in this line locally:

   ```dotenv
   GEMINI_API_KEY=your-own-key
   ```

3. Run `powershell -ExecutionPolicy Bypass -File .\start.ps1` on Windows. Keep it running. It installs requirements, including updates to an existing environment.
4. Load `session2/extension` through Chrome/Edge's **Load unpacked**, or Reload your existing Recall installation. Version is **2.1.0**.
5. Choose a model and generate. No Connection tab, bridge token, Google Cloud CLI or ADC setup is needed for this API-key route.

The bundled model IDs are the two models used for the original assignment benchmark. If your account no longer offers them, use your account's current supported ID in `models.local.json` as shown below. No free tier or model access is assumed.

On macOS/Linux (or if you prefer an existing Python environment), install Python 3.11+, then run:

```sh
python -m pip install -r requirements.txt
python -m uvicorn bridge.server:app --host 127.0.0.1 --port 8765
```

## Use any available Gemini model ID

Create `session2/models.local.json` with this structure, replacing the model ID with one your key can access:

```json
{
  "default_model": "my-gemini",
  "models": [
    {
      "id": "my-gemini",
      "label": "My Gemini model",
      "provider": "gemini",
      "model": "YOUR_AVAILABLE_GEMINI_MODEL_ID",
      "auth": "api_key",
      "api_key_env": "GEMINI_API_KEY",
      "max_output_tokens": 2400
    }
  ]
}
```

`id` is a local alias used in the dropdown and benchmark; `model` is the exact ID sent to the provider. There is no hardcoded model allowlist. Omit `thinking_budget` for a new model unless its documented configuration supports it. For models that need more tokens for reasoning, raise `max_output_tokens` (maximum 32,768).

## Claude / Anthropic

Put `ANTHROPIC_API_KEY=your-own-key` in `.env`. Add this entry to your local configuration's `models` array and select a matching `default_model`:

```json
{
  "id": "my-claude",
  "label": "My Claude model",
  "provider": "anthropic",
  "model": "YOUR_AVAILABLE_CLAUDE_MODEL_ID",
  "api_key_env": "ANTHROPIC_API_KEY",
  "structured_output": "json_schema",
  "max_output_tokens": 2400
}
```

The adapter uses `/v1/messages`, `x-api-key`, `anthropic-version`, text-delta SSE events and `output_config.format` for native JSON schema. If the selected model does not support native JSON output, explicitly choose `"structured_output": "prompt"`. The complete JSON contract remains in the prompt and the full local validation still runs. Unsupported native options are reported, not silently retried with weaker settings.

## OpenAI-compatible services and local models

Use the same adapter for an account or gateway that exposes `/chat/completions` and streams SSE `choices[].delta.content` events. Put the provider's key in `.env`, using a name you choose, for example `CUSTOM_API_KEY=your-own-key`:

```json
{
  "id": "my-provider-model",
  "label": "My chosen provider / model",
  "provider": "openai_compatible",
  "model": "YOUR_PROVIDER_MODEL_ID",
  "base_url": "https://YOUR_PROVIDER_HOST/v1",
  "api_key_env": "CUSTOM_API_KEY",
  "structured_output": "json_schema",
  "temperature": null,
  "request_options": {"max_completion_tokens": 2400}
}
```

- `base_url` is the API prefix, **without** `/chat/completions`. The adapter adds that path. Use `https://api.openai.com/v1` for OpenAI's Chat Completions endpoint, or your provider's documented prefix for another service.
- Keys are sent as `Authorization: Bearer ...`. A provider requiring a different proprietary authentication or response protocol needs a new adapter.
- Pick `json_schema` for native schema support, `json_object` for JSON-only mode, or `prompt` for models without either. All three modes retain full local JSON/schema/quote validation and exactly one corrective retry.
- Set `temperature` to `null` to omit it for models that reject this parameter. `request_options` can set documented model-specific parameters, such as `reasoning_effort` or `max_completion_tokens`. If neither token-limit parameter is set, the adapter sends `max_tokens` from `max_output_tokens`.
- Set `include_usage` to `false` for gateways that reject `stream_options.include_usage`. Missing usage is displayed as unavailable rather than zero.
- For a keyless local server, use a loopback URL such as `http://127.0.0.1:1234/v1`, omit `api_key_env`, and choose the server's model ID. Plain HTTP is permitted only for loopback endpoints. Local servers must be started separately.
- Native Responses-only APIs, nonstreaming APIs, custom signing protocols and models that stream only tool calls are outside this adapter's contract.

`models.example.json` contains complete sample entries for each adapter. Copy it to `models.local.json`, keep the entries you intend to use, and replace placeholder IDs/endpoints. It is a template, not a claim that the placeholders are callable models.

## Keep using your existing gcloud setup

The bundled Gemini entries use `"auth": "auto"`: a nonempty Gemini key selects API-key mode; otherwise Recall uses your existing gcloud ADC. A key rejected by the API does **not** silently fall back to gcloud. With `"auth": "api_key"`, a missing key fails immediately with setup instructions and never attempts ADC.

For an explicitly Vertex-only entry use `"provider": "vertex"`, your model ID and optional `project` and `location`. It always uses ADC and ignores API keys. Run `gcloud auth application-default login` for ADC; CLI-only `gcloud auth login` is different. `MODEL_PROJECT_ID` is supported when project detection is unavailable.

## Configuration and secrets

- Config precedence: `RECALL_CONFIG` (absolute or relative to `session2`), then `models.local.json` if it exists, then the bundled `models.json`. A local file **replaces** the whole model list; it is not merged.
- Keys come from environment variables or `session2/.env`. Existing environment values take precedence over `.env`. Blank Gemini key values do not override a valid existing gcloud setup.
- Restart the helper after changing keys or environment variables. Reopen/reload Recall after changing the model list. `/models` returns only IDs, labels and provider names; it never returns keys, endpoints or private options.
- Keep actual keys in `.env` or environment variables, **not** JSON. `.env` and `models.local.json` are ignored by Git and excluded from ZIPs. `.env.example` contains only blank placeholders. Secrets do not go into Chrome storage.
- This is a local personal helper. An arbitrary endpoint configured in a trusted local JSON file is a deliberate destination for the selected passage; use a service you trust. Webpages cannot supply endpoints or keys through the generation API.

## Prices and a reproducible two-model benchmark

Optionally add current USD-per-million-token prices to each model:

```json
"prices": {"input_per_million": 0.30, "output_per_million": 2.50}
```

Those numbers illustrate the format and are the original Flash benchmark estimates; check your provider's actual current prices. If pricing, token usage or cache-specific pricing is unavailable, cost is reported as **unavailable / N/A**. Output counts include provider-reported reasoning where available; cached requests are not assigned a misleading full-price estimate.

Run the same baseline on any two configured aliases:

```sh
python -m evaluation.run --models my-gemini my-claude
```

Results go to a new `evaluation/runs/<timestamp>/` folder, preserving the original submitted benchmark. Use `--output-dir <folder>` to choose a destination. Each run includes `RESULTS.md` and `results.json`, with provider/model identity, raw outputs, validation attempts, usage, pricing and timing. Default invocation selects the first two configured models. No artificial failure is introduced into the real application or benchmark.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Model dropdown shows old entries | Restart an old running helper, then reopen Recall; check `/models` and `RECALL_CONFIG` precedence |
| Missing key error | Correct the configured environment variable in `.env`, then restart the helper |
| HTTP 401 / 403 | Key permissions, provider account access, API restrictions or billing |
| HTTP 400 | Model ID, structured-output support and model-specific request options |
| HTTP 404 | Provider API prefix and available model ID |
| HTTP 429 | Provider quota/rate limits; transport errors do not trigger the validation retry |
| Reauthentication error | Auto/Vertex is using ADC; refresh it, or configure an API key explicitly |
| Validation fails after retry | Actual output failed the schema, card-count, quote or finish checks; no invalid cards are saved |

## Validation evidence and protocol references

The original live Gemini/Vertex benchmark is retained. The new API-key/provider adapters are exercised with controlled protocol fixtures, including a real Chromium → production bridge → local fixture HTTP test. No live Anthropic, OpenAI or Gemini API-key account success is claimed without the corresponding real key and run.

Implementation follows the primary API references: [Gemini API keys](https://ai.google.dev/gemini-api/docs/api-key), [Gemini structured output](https://ai.google.dev/gemini-api/docs/structured-output), [Claude structured output](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [Claude streaming](https://platform.claude.com/docs/en/build-with-claude/streaming), and [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create). Parameter and model support can change; use your provider's current documentation when configuring a new model.
