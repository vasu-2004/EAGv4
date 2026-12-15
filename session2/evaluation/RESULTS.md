# Two-model baseline results

Live requests made through the same streaming, validation and retry pipeline used by the extension. No fixture outputs are included.

| Model | Success | First-pass valid JSON + schema | Final valid | Mean latency | Mean first token | Estimated total USD |
|---|---:|---:|---:|---:|---:|---:|
| gemini-2.5-flash | 7/8 | 8/8 | 8/8 | 1.99s | 1.42s | $0.003429 |
| gemini-2.5-flash-lite | 7/8 | 7/8 | 8/8 | 1.40s | 0.83s | $0.000805 |

## Observed failures and repairs

- `gemini-2.5-flash` / `biology`: final output passed validation but missed at least one predeclared concept keyword. Recorded as a task failure, not a JSON failure.
- `gemini-2.5-flash-lite` / `history`: final output passed validation but missed at least one predeclared concept keyword. Recorded as a task failure, not a JSON failure.
- `gemini-2.5-flash-lite` / `history` attempt 1: cards.1.evidence: must be an exact quote from the passage. Final validation passed.

## Method and limits

- Eight fixed passages per model, one run per passage, alternating models by task. Temperature 0; thinking disabled; output cap 2,400 tokens; 1–2 cards per task.
- Success means final schema/grounding/card-count validation AND all predeclared concept keywords present in the generated questions/answers. This is a reproducible heuristic, not an expert factual assessment. Review the raw cards in results.json.
- The valid-JSON columns require JSON parsing plus full schema and application validation. Denominator includes all eight requests, including transport/auth failures. No response is not evidence of malformed JSON.
- Latency is elapsed wall time through final validation, including retry and cold authentication where applicable. First token is first nonempty streamed text delta. Failed requests without metrics are excluded from latency averages.
- Cost is an estimate from provider-reported input and output (including thinking) tokens for all validation attempts, using USD per million: Flash $0.30/$2.50; Flash-Lite $0.10/$0.40. Missing usage is N/A, never zero. It excludes taxes, discounts and unrelated testing calls.
- Rates checked against https://cloud.google.com/model-garden/pricing on 2026-12-14. Recheck before future runs. This small baseline does not establish model superiority.
- A validation failure retries exactly once with the actual error and prior output. Transport/auth errors are not retried. Forced retry tests are in tests/test_engine.py, separate from these live results.

Run timestamp: 2026-12-15T12:03:21.358231+05:30
