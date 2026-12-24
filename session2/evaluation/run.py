"""Run from session2: python -m evaluation.run. Makes real, billable calls."""
import json
import argparse
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from statistics import mean
from bridge.engine import generate
from bridge.config import load_config

ROOT = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description='Benchmark configured model IDs through the production pipeline.')
    parser.add_argument('--models', nargs='+', help='Model IDs from models.json / models.local.json (default: first two)')
    parser.add_argument('--output-dir', type=Path, help='Results destination; defaults to a new timestamped evaluation/runs folder')
    args = parser.parse_args()
    config = load_config()
    models = args.models or [m.id for m in config.models[:2]]
    if len(set(models)) != len(models) or any(model not in {m.id for m in config.models} for model in models):
        parser.error('Select distinct IDs from your configured model list')
    run_at = datetime.now(ZoneInfo('Asia/Kolkata'))
    destination = args.output_dir or ROOT / 'runs' / run_at.strftime('%Y%m%d-%H%M%S')
    destination.mkdir(parents=True, exist_ok=True)
    tasks = json.loads((ROOT/'tasks.json').read_text(encoding='utf-8'))
    records = []
    for task in tasks:
        for model in models:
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
            (destination/'results.json').write_text(json.dumps({'run_at':datetime.now(ZoneInfo('Asia/Kolkata')).isoformat(),'records':records},indent=2,ensure_ascii=False),encoding='utf-8')
    write_report(records, destination, run_at.isoformat())
    print(f"Saved results: {destination.resolve()}", flush=True)


def write_report(records, destination=None, run_at=None):
    destination = destination or ROOT
    models = list(dict.fromkeys(r['model'] for r in records))
    lines = ['# Two-model baseline results','',
        'Live requests made through the same streaming, validation and retry pipeline used by the extension. No fixture outputs are included.', '',
        '| Model | Success | First-pass valid JSON + schema | Final valid | Mean latency | Mean first token | Estimated total USD |',
        '|---|---:|---:|---:|---:|---:|---:|']
    for model in models:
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
        lines += ['', '**No validated replies were measured. See results.json for the actual errors. Check provider credentials, model IDs, endpoint and quota before rerunning. Infrastructure failures are not model-quality scores.**']
    else:
        lines += ['', '## Observed failures and repairs', '']
        for r in records:
            if r['completed'] and not r['concept_coverage']:
                lines.append(f"- `{r['model']}` / `{r['task']}`: final output passed validation but missed at least one predeclared concept keyword. Recorded as a task failure, not a JSON failure.")
            for a in r['metrics'].get('attempts', []):
                if a['error']:
                    lines.append(f"- `{r['model']}` / `{r['task']}` attempt {a['attempt']}: {a['error']}. Final validation {'passed' if r['final_valid'] else 'failed'}.")
    lines += ['', '## Method and limits', '',
        '- Eight fixed passages per model, one run per passage, alternating models by task. Generation settings and native JSON mode come from the selected local model configuration. No artificial validation failures are introduced.',
        '- Success means final schema/grounding/card-count validation AND all predeclared concept keywords present in the generated questions/answers. This is a reproducible heuristic, not an expert factual assessment. Review the raw cards in results.json.',
        '- The valid-JSON columns require JSON parsing plus full schema and application validation. Denominator includes all eight requests, including transport/auth failures. No response is not evidence of malformed JSON.',
        '- Latency is elapsed wall time through final validation, including retry and cold authentication where applicable. First token is first nonempty streamed text delta. Failed requests without metrics are excluded from latency averages.',
        '- Cost uses provider-reported tokens for all attempts and the model prices configured for this run (also recorded in metrics). Missing pricing, missing usage or unpriced cache usage produces N/A, never an invented zero. Estimates exclude taxes, discounts and unrelated calls.',
        '- Check your provider pricing before a new run. Bundled prices are historical estimates from the original Gemini benchmark, not a guarantee of current billing. This small baseline does not establish model superiority.',
        '- A validation failure retries exactly once with the actual error and prior output. Transport/auth errors are not retried. Forced retry tests are in tests/test_engine.py, separate from these live results.',
        '', 'Report timestamp: '+(run_at or datetime.now(ZoneInfo('Asia/Kolkata')).isoformat())]
    (destination/'RESULTS.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')


if __name__ == '__main__':
    main()
