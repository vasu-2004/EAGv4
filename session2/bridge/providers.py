"""Provider adapters. API-specific SSE becomes one common chunk format."""
import json
import os
from functools import lru_cache
from types import SimpleNamespace as NS
from urllib.parse import urlsplit

import google.auth
from google import genai
from google.genai import types
import httpx

from bridge.config import ConfigurationError, api_key


def chunk(text='', input_tokens=None, output_tokens=None, finish=None, cached_tokens=0):
    usage = None
    if input_tokens is not None and output_tokens is not None:
        usage = NS(prompt_token_count=input_tokens, candidates_token_count=output_tokens,
                   thoughts_token_count=0, cached_content_token_count=cached_tokens)
    return NS(text=text, usage_metadata=usage,
              candidates=[NS(finish_reason=finish)] if finish else [])


def native_schema(schema, provider):
    # Anthropic's native subset omits string lengths and maxItems. Keep the full
    # schema in the prompt AND local validator; never weaken local validation.
    omit = {'$schema'} | ({'minLength', 'maxLength', 'maxItems'} if provider == 'anthropic' else set())
    if isinstance(schema, dict):
        return {k: native_schema(v, provider) for k, v in schema.items() if k not in omit}
    if isinstance(schema, list):
        return [native_schema(v, provider) for v in schema]
    return schema


def conversation(contents):
    return [{'role': 'assistant' if c.role == 'model' else 'user',
             'content': ''.join(p.text or '' for p in c.parts)} for c in contents]


@lru_cache(maxsize=8)
def google_client(mode, key, project, location, base_url, timeout):
    options = types.HttpOptions(timeout=round(timeout * 1000),
        retry_options=types.HttpRetryOptions(attempts=1), **({'base_url': base_url} if base_url else {}))
    if mode == 'api_key':
        return genai.Client(vertexai=False, api_key=key, http_options=options)
    credentials, detected = google.auth.default(scopes=['https://www.googleapis.com/auth/cloud-platform'])
    project = project or os.getenv('MODEL_PROJECT_ID') or detected or getattr(credentials, 'quota_project_id', None)
    if not project:
        raise ConfigurationError('Set MODEL_PROJECT_ID for Vertex, or put GEMINI_API_KEY in .env for key-only setup.')
    return genai.Client(vertexai=True, project=project, location=location,
                        credentials=credentials, http_options=options)


def google_stream(model, contents, system, schema):
    key, name = api_key(model)
    use_key = model.provider != 'vertex' and bool(key)
    if model.provider != 'vertex' and model.auth == 'api_key' and not key:
        raise ConfigurationError(f'Missing {name}. Put your key in session2/.env and restart the helper.')
    mode = 'api_key' if use_key else 'adc'
    client = google_client(mode, key if use_key else '', model.project, model.location,
                           model.base_url, model.timeout_seconds)
    options = dict(model.request_options)
    options.update(system_instruction=system, temperature=model.temperature,
                   max_output_tokens=model.max_output_tokens)
    if model.thinking_budget is not None:
        options['thinking_config'] = types.ThinkingConfig(thinking_budget=model.thinking_budget)
    if model.structured_output != 'prompt':
        options['response_mime_type'] = 'application/json'
    if model.structured_output == 'json_schema':
        options['response_json_schema'] = native_schema(schema, 'gemini')
    yield from client.models.generate_content_stream(model=model.model, contents=contents,
                                                     config=types.GenerateContentConfig(**options))


def sse_events(response):
    """SSE records may contain multiple data lines and CRLF, or end at EOF."""
    data = []
    for line in response.iter_lines():
        if not line:
            if data:
                value = '\n'.join(data); data = []
                if value == '[DONE]':
                    return
                yield json.loads(value)
        elif line.startswith('data:'):
            data.append(line[5:].lstrip(' '))
    if data and '\n'.join(data) != '[DONE]':
        yield json.loads('\n'.join(data))


def http_client(model):
    return httpx.Client(timeout=httpx.Timeout(model.timeout_seconds), follow_redirects=False)


def compatible_stream(model, contents, system, schema):
    key, name = api_key(model)
    local = urlsplit(model.base_url).hostname in ('localhost', '127.0.0.1', '::1')
    if not key and (name or not local):
        raise ConfigurationError(f'Missing {name or "api_key_env configuration"}. Set your key in .env and restart the helper.')
    body = {'model': model.model, 'messages': [{'role': 'system', 'content': system}] + conversation(contents),
            'stream': True}
    if model.temperature is not None:
        body['temperature'] = model.temperature
    if model.include_usage:
        body['stream_options'] = {'include_usage': True}
    if model.structured_output == 'json_schema':
        body['response_format'] = {'type': 'json_schema', 'json_schema': {
            'name': 'recall_flashcards', 'strict': True, 'schema': native_schema(schema, 'openai_compatible')}}
    elif model.structured_output == 'json_object':
        body['response_format'] = {'type': 'json_object'}
    body.update(model.request_options)
    if not {'max_tokens', 'max_completion_tokens'}.intersection(body):
        body['max_tokens'] = model.max_output_tokens
    headers = {'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + key} if key else {})}
    with http_client(model) as client:
        with client.stream('POST', model.base_url.rstrip('/') + '/chat/completions', json=body, headers=headers) as response:
            response.raise_for_status()
            for event in sse_events(response):
                if 'error' in event:
                    raise RuntimeError('Provider sent an error event')
                usage = event.get('usage') or {}
                cached = (usage.get('prompt_tokens_details') or {}).get('cached_tokens', 0)
                # completion_tokens already includes reasoning; do not add it twice.
                if not event.get('choices'):
                    if usage:
                        yield chunk(input_tokens=usage.get('prompt_tokens'), output_tokens=usage.get('completion_tokens'), cached_tokens=cached)
                    continue
                choice = event['choices'][0]; delta = choice.get('delta') or {}
                if delta.get('refusal'):
                    raise RuntimeError('Model refused the request')
                finish = choice.get('finish_reason')
                yield chunk(text=delta.get('content') or '', input_tokens=usage.get('prompt_tokens'),
                            output_tokens=usage.get('completion_tokens'), cached_tokens=cached,
                            finish=('STOP' if finish == 'stop' else finish.upper()) if finish else None)


def anthropic_stream(model, contents, system, schema):
    key, name = api_key(model)
    if not key:
        raise ConfigurationError(f'Missing {name}. Put your key in session2/.env and restart the helper.')
    body = {'model': model.model, 'system': system, 'messages': conversation(contents),
            'max_tokens': model.max_output_tokens, 'stream': True}
    if model.temperature is not None:
        body['temperature'] = model.temperature
    if model.structured_output == 'json_schema':
        body['output_config'] = {'format': {'type': 'json_schema', 'schema': native_schema(schema, 'anthropic')}}
    body.update(model.request_options)
    headers = {'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json'}
    input_tokens = output_tokens = None
    cached = 0
    with http_client(model) as client:
        with client.stream('POST', (model.base_url or 'https://api.anthropic.com/v1').rstrip('/') + '/messages',
                           json=body, headers=headers) as response:
            response.raise_for_status()
            for event in sse_events(response):
                kind = event.get('type')
                if kind == 'error':
                    raise RuntimeError('Provider sent an error event')
                if kind == 'message_start':
                    usage = event['message'].get('usage') or {}
                    cached = usage.get('cache_read_input_tokens', 0) + usage.get('cache_creation_input_tokens', 0)
                    input_tokens = usage.get('input_tokens')
                    if input_tokens is not None:
                        input_tokens += cached
                    output_tokens = usage.get('output_tokens')
                if kind == 'content_block_delta' and event.get('delta', {}).get('type') == 'text_delta':
                    yield chunk(text=event['delta'].get('text', ''))
                if kind == 'message_delta':
                    usage = event.get('usage') or {}
                    output_tokens = usage.get('output_tokens', output_tokens)
                    reason = event.get('delta', {}).get('stop_reason')
                    yield chunk(input_tokens=input_tokens, output_tokens=output_tokens, cached_tokens=cached,
                                finish='STOP' if reason == 'end_turn' else reason.upper() if reason else None)


def stream(model, contents, system, schema):
    # Include the full contract for models that lack native structured-output support.
    system += '\nJSON schema (also independently validated):\n' + json.dumps(schema, ensure_ascii=False)
    if model.provider in ('gemini', 'vertex'):
        yield from google_stream(model, contents, system, schema)
    elif model.provider == 'anthropic':
        yield from anthropic_stream(model, contents, system, schema)
    else:
        yield from compatible_stream(model, contents, system, schema)
