"""Run from session2: python -m evaluation.run. Makes real, billable calls."""
import json
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from statistics import mean
from bridge.engine import generate, MODELS

ROOT = Path(__file__).resolve().parent


def main():
    tasks = json.loads((ROOT/'tasks.json').read_text(encoding='utf-8'))
    records = []
    for task in tasks:
        for model in MODELS:
            events = list(generate(task['passage'], task['count'], model))
            end = events[-1]
            metrics = end.get('metrics', {})
            attempts = metrics.get('attempts', [])
            output = end.get('result')
            combined = ' '.join(c['question']+' '+c['answer'] for c in output['cards']).casefold() if output else ''
            # Predeclared factual keyword coverage, not a semantic correctness proof.
            coverage = all(word.casefold() in combined for word in task['concepts'])
            record = {'task':task['id'],'model':model,'completed':end['type']=='complete',
                      'success':end['type']=='complete' and coverage,'concept_coverage':coverage,
                      'first_pass_valid':bool(attempts and attempts[0]['valid']),
                      'final_valid':end['type']=='complete','metrics':metrics,'result':output,
                      'error':end.get('message'),'delta_events':sum(e['type']=='delta' for e in events)}
            records.append(record)
            print(model, task['id'], 'PASS' if record['success'] else record['error'] or 'COVERAGE FAIL', flush=True)
            (ROOT/'results.json').write_text(json.dumps({'run_at':datetime.now(ZoneInfo('Asia/Kolkata')).isoformat(),'records':records},indent=2,ensure_ascii=False),encoding='utf-8')
    write_report(records)


def write_report(records):
    lines = ['# Two-model baseline results','',
        'Live requests made through the same streaming, validation and retry pipeline used by the extension. No fixture outputs are included.', '',
        '| Model | Success | First-pass valid JSON + schema | Final valid | Mean latency | Mean first token | Estimated total USD |',
        '|---|---:|---:|---:|---:|---:|---:|']
    for model in MODELS:
        rows = [r for r in records if r['model']==model]
        measured = [r['metrics'] for r in rows if r['metrics']]
        n = len(rows)
        rate = lambda key: f"{sum(r[key] for r in rows)}/{n}"
        latency = f"{mean(m['latency_ms'] for m in measured)/1000:.2f}s" if measured else 'N/A'
        first = [m['first_token_ms'] for m in measured if m['first_token_ms'] is not None]
        first_text = f'{mean(first)/1000:.2f}s' if first else 'N/A'
        costs = [m['estimated_cost_usd'] for m in measured if m['estimated_cost_usd'] is not None]
        cost = f'${sum(costs):.6f}' if len(costs)==n else 'N/A (incomplete usage)'
        valid_first = rate('first_pass_valid') if measured else 'N/A (no replies)'
        valid_final = rate('final_valid') if measured else 'N/A (no replies)'
        lines.append(f"| {model} | {rate('success')} | {valid_first} | {valid_final} | {latency} | {first_text} | {cost} |")
    if not any(r['metrics'] for r in records):
        lines += ['', '**BLOCKED: all requests failed before a model reply (credential refresh errors). These are infrastructure failures, not model-quality scores. No measured model comparison is available yet. Run `gcloud auth application-default login`, then `python -m evaluation.run`.**']
    else:
        lines += ['', '## Observed failures and repairs', '']
        for r in records:
            if r['completed'] and not r['concept_coverage']:
                lines.append(f"- `{r['model']}` / `{r['task']}`: final output passed validation but missed at least one predeclared concept keyword. Recorded as a task failure, not a JSON failure.")
            for a in r['metrics'].get('attempts', []):
                if a['error']:
                    lines.append(f"- `{r['model']}` / `{r['task']}` attempt {a['attempt']}: {a['error']}. Final validation {'passed' if r['final_valid'] else 'failed'}.")
    lines += ['', '## Method and limits', '',
        '- Eight fixed passages per model, one run per passage, alternating models by task. Temperature 0; thinking disabled; output cap 2,400 tokens; 1–2 cards per task.',
        '- Success means final schema/grounding/card-count validation AND all predeclared concept keywords present in the generated questions/answers. This is a reproducible heuristic, not an expert factual assessment. Review the raw cards in results.json.',
        '- The valid-JSON columns require JSON parsing plus full schema and application validation. Denominator includes all eight requests, including transport/auth failures. No response is not evidence of malformed JSON.',
        '- Latency is elapsed wall time through final validation, including retry and cold authentication where applicable. First token is first nonempty streamed text delta. Failed requests without metrics are excluded from latency averages.',
        '- Cost is an estimate from provider-reported input and output (including thinking) tokens for all validation attempts, using USD per million: Flash $0.30/$2.50; Flash-Lite $0.10/$0.40. Missing usage is N/A, never zero. It excludes taxes, discounts and unrelated testing calls.',
        '- Rates checked against https://cloud.google.com/model-garden/pricing on 2026-12-14. Recheck before future runs. This small baseline does not establish model superiority.',
        '- A validation failure retries exactly once with the actual error and prior output. Transport/auth errors are not retried. Forced retry tests are in tests/test_engine.py, separate from these live results.',
        '', 'Run timestamp: '+datetime.now(ZoneInfo('Asia/Kolkata')).isoformat()]
    (ROOT/'RESULTS.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')


if __name__ == '__main__':
    main()
