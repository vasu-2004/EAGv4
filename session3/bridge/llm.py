"""Model configuration and provider adapters for the Toolnest helper.

Same approach as Session 2: keys come only from the environment or bridge/.env, and
Gemini uses GEMINI_API_KEY when set, otherwise your Google ADC sign-in (Vertex AI).
Every adapter takes the same neutral chat history and yields the same events:
  {type: text, text} | {type: tool_call, id, name, args, signature} | {type: done, finish, usage}
"""
import base64
import json
import os
import re
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

import google.auth
import google.auth.exceptions
import httpx
from dotenv import load_dotenv
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / '.env', override=False)
SIGN_IN = 'Google sign-in is missing or has expired. Run "gcloud auth application-default login" in a terminal, then try again.'


class ConfigurationError(ValueError):
    pass


class TemporaryError(RuntimeError):
    """Trying again in a moment may work."""


class TooLongError(RuntimeError):
    """The conversation does not fit in the model's context."""


RETRY = {408, 429, 500, 502, 503, 504, 529}
TOO_LONG = re.compile(r'too long|context.{0,20}(length|window|size|limit)|(maximum|max).{0,20}tokens|input token count', re.I)


# ---------------- Configuration ----------------
class Model(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: str = Field(min_length=1, max_length=120)
    label: str = Field(min_length=1, max_length=120)
    provider: Literal['gemini', 'vertex', 'openai_compatible']
    model: str = Field(min_length=1, max_length=200)
    api_key_env: str | None = None
    base_url: str | None = None
    project: str | None = None
    location: str = 'global'
    temperature: float | None = Field(default=0.2, ge=0, le=2)
    max_output_tokens: int = Field(default=8192, ge=128, le=65536)
    context_window: int | None = Field(default=None, ge=2048)  # tokens; long chats are compressed to fit
    thinking_budget: int | None = None
    timeout_seconds: float = Field(default=120, ge=1, le=600)
    vision: bool = True
    request_options: dict = Field(default_factory=dict)

    @model_validator(mode='after')
    def check(self):
        if self.provider == 'openai_compatible':
            u = urlsplit(self.base_url or '')
            if not u.hostname or u.username or u.password or u.query or u.fragment:
                raise ValueError('base_url must be the API prefix, e.g. https://host/v1')
            if u.scheme != 'https' and not (u.scheme == 'http' and u.hostname in ('localhost', '127.0.0.1', '::1')):
                raise ValueError('Use HTTPS, or HTTP only for a local model server')
        if {'model', 'messages', 'stream', 'tools'} & self.request_options.keys():
            raise ValueError('request_options cannot replace the model, messages, tools or streaming')
        return self


class Configuration(BaseModel):
    model_config = ConfigDict(extra='forbid')
    default_model: str
    models: list[Model] = Field(min_length=1, max_length=50)

    @model_validator(mode='after')
    def check(self):
        ids = [m.id for m in self.models]
        if len(set(ids)) != len(ids) or self.default_model not in ids:
            raise ValueError('Model ids must be unique and include default_model')
        return self


def load_config():
    path = ROOT / 'models.local.json'
    if not path.exists():
        path = ROOT / 'models.json'
    try:
        return Configuration.model_validate(json.loads(path.read_text(encoding='utf-8-sig')))
    except ValidationError as exc:
        # Name the bad fields only: a key could have been pasted here by mistake.
        fields = ', '.join('.'.join(map(str, e['loc'])) or 'top level' for e in exc.errors())
        raise ConfigurationError(f'Invalid model configuration in {path.name}: check {fields}.') from None
    except (OSError, ValueError):
        raise ConfigurationError(f'Cannot read {path.name}. Check that it is valid JSON.') from None


def get_model(model_id=None):
    config = load_config()
    for m in config.models:
        if m.id == (model_id or config.default_model):
            return m
    raise ConfigurationError('That model is no longer in the helper\'s model list. Pick another in AI settings.')


def public_config():
    config = load_config()  # ids, labels, image support and context size only: never keys, endpoints or options
    return {'default_model': config.default_model, 'models': [{'id': m.id, 'label': m.label, 'vision': m.vision, 'context_window': m.context_window} for m in config.models]}


def api_key(model):
    names = [model.api_key_env] if model.api_key_env else ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] if model.provider == 'gemini' else []
    return next((v for n in names if (v := os.getenv(n, '').strip())), '')


# ---------------- Chat history sent by the extension ----------------
class ToolCall(BaseModel):
    id: str
    name: str
    args: dict = Field(default_factory=dict)
    signature: str | None = None  # Gemini 3 thought signature, returned to the model unchanged


class Image(BaseModel):
    media_type: str
    data: str


class ToolResult(BaseModel):
    id: str
    name: str
    text: str
    is_error: bool = False
    images: list[Image] = Field(default_factory=list)


class Message(BaseModel):
    role: Literal['user', 'assistant', 'tool']
    text: str = ''
    images: list[Image] = Field(default_factory=list)  # attached by the user
    tool_calls: list[ToolCall] = Field(default_factory=list)
    results: list[ToolResult] = Field(default_factory=list)


class Tool(BaseModel):
    name: str
    description: str
    input_schema: dict


def usage(input_tokens, output_tokens, cached=0, thinking=0):
    """Token counts for one call. cached is part of input; thinking is part of output."""
    return {'input': input_tokens or 0, 'output': output_tokens or 0, 'cached': cached or 0, 'thinking': thinking or 0}


# ---------------- Gemini: API key, or Vertex AI through ADC ----------------
@lru_cache(maxsize=8)
def google_client(key, project, location, timeout):
    options = types.HttpOptions(timeout=round(timeout * 1000), retry_options=types.HttpRetryOptions(attempts=3))
    if key:
        return genai.Client(vertexai=False, api_key=key, http_options=options)
    credentials, detected = google.auth.default(scopes=['https://www.googleapis.com/auth/cloud-platform'])
    project = project or os.getenv('MODEL_PROJECT_ID') or detected or getattr(credentials, 'quota_project_id', None)
    if not project:
        raise ConfigurationError('Set MODEL_PROJECT_ID (Vertex) or GEMINI_API_KEY in bridge/.env, then close and reopen the agent.')
    return genai.Client(vertexai=True, project=project, location=location, credentials=credentials, http_options=options)


def gemini_image(image):
    return types.Part.from_bytes(data=base64.b64decode(image.data), mime_type=image.media_type)


def gemini_contents(messages):
    out = []
    for m in messages:
        parts = [gemini_image(i) for i in m.images]
        if m.text:
            parts.append(types.Part(text=m.text))
        for c in m.tool_calls:
            parts.append(types.Part(
                function_call=types.FunctionCall(name=c.name, args=c.args, id=None if c.id.startswith('local_') else c.id),
                thought_signature=base64.b64decode(c.signature) if c.signature else None))
        for r in m.results:
            parts.append(types.Part(function_response=types.FunctionResponse(
                name=r.name, id=None if r.id.startswith('local_') else r.id, response={'error' if r.is_error else 'output': r.text})))
        if parts:
            out.append(types.Content(role='model' if m.role == 'assistant' else 'user', parts=parts))
        # Screenshots need a message of their own: beside a function_response, Gemini 3 misreads whose turn it is.
        images = [gemini_image(i) for r in m.results for i in r.images]
        if images:
            out.append(types.Content(role='user', parts=[types.Part(text='Images from the tool results above:'), *images]))
    return out


def google_stream(model, system, messages, tools):
    key = '' if model.provider == 'vertex' else api_key(model)
    if model.provider == 'gemini' and model.api_key_env and not key:
        raise ConfigurationError(f'Set {model.api_key_env} in bridge/.env, then close and reopen the agent.')
    options = dict(model.request_options)
    options.update(system_instruction=system, temperature=model.temperature, max_output_tokens=model.max_output_tokens)
    if tools:
        options['tools'] = [types.Tool(function_declarations=[types.FunctionDeclaration(
            name=t.name, description=t.description, parameters_json_schema=t.input_schema) for t in tools])]
        options['automatic_function_calling'] = types.AutomaticFunctionCallingConfig(disable=True)
    if model.thinking_budget is not None:
        options['thinking_config'] = types.ThinkingConfig(thinking_budget=model.thinking_budget)
    finish = used = None
    try:
        client = google_client(key, model.project, model.location, model.timeout_seconds)
        for chunk in client.models.generate_content_stream(model=model.model, contents=gemini_contents(messages),
                                                           config=types.GenerateContentConfig(**options)):
            if u := chunk.usage_metadata:  # running totals: the last chunk has the final counts
                used = usage((u.prompt_token_count or 0) + (u.tool_use_prompt_token_count or 0),
                             (u.candidates_token_count or 0) + (u.thoughts_token_count or 0), u.cached_content_token_count, u.thoughts_token_count)
            if chunk.prompt_feedback and chunk.prompt_feedback.block_reason:
                finish = 'blocked'
            for candidate in (chunk.candidates or [])[:1]:
                for part in (candidate.content.parts if candidate.content else None) or []:
                    if part.function_call:
                        c = part.function_call
                        yield {'type': 'tool_call', 'id': c.id or f'local_{uuid.uuid4().hex}', 'name': c.name, 'args': c.args or {},
                               'signature': base64.b64encode(part.thought_signature).decode() if part.thought_signature else None}
                    elif part.text and not part.thought:
                        yield {'type': 'text', 'text': part.text}
                if candidate.finish_reason:
                    reason = candidate.finish_reason.name
                    finish = {'STOP': 'stop', 'MAX_TOKENS': 'length'}.get(reason, reason.lower())
    except google.auth.exceptions.TransportError:  # offline, not signed out
        raise TemporaryError('Could not reach Google to sign in. Check your connection.') from None
    except google.auth.exceptions.GoogleAuthError:
        google_client.cache_clear()  # so the next message picks up a new sign-in
        raise ConfigurationError(SIGN_IN) from None
    yield {'type': 'done', 'finish': finish, 'usage': used}


# ---------------- Any OpenAI-compatible chat API ----------------
def openai_images(images):
    return [{'type': 'image_url', 'image_url': {'url': f'data:{i.media_type};base64,{i.data}'}} for i in images]


def openai_messages(system, messages, vision):
    out = [{'role': 'system', 'content': system}]
    for m in messages:
        if m.role == 'user':
            images = openai_images(m.images) if vision else []
            out.append({'role': 'user', 'content': [*images, {'type': 'text', 'text': m.text}] if images else m.text})
        elif m.role == 'assistant':
            calls = [{'id': c.id, 'type': 'function', 'function': {'name': c.name, 'arguments': json.dumps(c.args)}} for c in m.tool_calls]
            out.append({'role': 'assistant', 'content': m.text or None, **({'tool_calls': calls} if calls else {})})
        else:
            out += [{'role': 'tool', 'tool_call_id': r.id, 'content': r.text} for r in m.results]
            images = [i for r in m.results for i in r.images] if vision else []
            if images:  # tool messages are text-only, so screenshots follow as a user message
                out.append({'role': 'user', 'content': [{'type': 'text', 'text': 'Images from the tool results above:'}, *openai_images(images)]})
    return out


def openai_stream(model, system, messages, tools):
    key = api_key(model)
    if model.api_key_env and not key:
        raise ConfigurationError(f'Set {model.api_key_env} in bridge/.env, then close and reopen the agent.')
    body = {'model': model.model, 'messages': openai_messages(system, messages, model.vision), 'stream': True,
            'stream_options': {'include_usage': True}}
    if tools:
        body['tools'] = [{'type': 'function', 'function': {'name': t.name, 'description': t.description, 'parameters': t.input_schema}} for t in tools]
    if model.temperature is not None:
        body['temperature'] = model.temperature
    body.update(model.request_options)
    if body['stream_options'] is None:  # for servers that reject it
        del body['stream_options']
    if not {'max_tokens', 'max_completion_tokens'} & body.keys():
        body['max_tokens'] = model.max_output_tokens
    headers = {'Authorization': f'Bearer {key}'} if key else {}
    calls, finish, used = {}, None, None
    with httpx.Client(timeout=model.timeout_seconds) as client:
        with client.stream('POST', model.base_url.rstrip('/') + '/chat/completions', json=body, headers=headers) as response:
            if response.is_error:
                response.read()
                if response.status_code in (400, 413) and TOO_LONG.search(response.text):
                    raise TooLongError(response.text[:300])
                error = TemporaryError if response.status_code in RETRY else RuntimeError
                raise error(f'HTTP {response.status_code}: {response.text[:300]}')
            for line in response.iter_lines():
                if not line.startswith('data:'):
                    continue
                data = line[5:].strip()
                if data == '[DONE]':
                    break
                event = json.loads(data)
                if event.get('error'):
                    raise RuntimeError(str(event['error'])[:300])
                if u := event.get('usage'):
                    used = usage(u.get('prompt_tokens'), u.get('completion_tokens'), (u.get('prompt_tokens_details') or {}).get('cached_tokens'),
                                 (u.get('completion_tokens_details') or {}).get('reasoning_tokens'))
                for choice in (event.get('choices') or [])[:1]:
                    delta = choice.get('delta') or {}
                    if delta.get('content'):
                        yield {'type': 'text', 'text': delta['content']}
                    for c in delta.get('tool_calls') or []:  # arguments arrive in pieces, keyed by index
                        slot = calls.setdefault(c.get('index', 0), {'id': '', 'name': '', 'args': ''})
                        f = c.get('function') or {}
                        slot['id'] = slot['id'] or c.get('id') or ''
                        slot['name'] = slot['name'] or f.get('name') or ''
                        slot['args'] += f.get('arguments') or ''
                    finish = choice.get('finish_reason') or finish
    for c in calls.values():
        try:
            args = json.loads(c['args'] or '{}')
        except ValueError:
            args = None
        if not isinstance(args, dict):
            raise RuntimeError(f'The model sent invalid arguments for {c["name"]}. Try again, or use a model with better tool support.')
        yield {'type': 'tool_call', 'id': c['id'] or f'local_{uuid.uuid4().hex}', 'name': c['name'], 'args': args, 'signature': None}
    yield {'type': 'done', 'finish': 'stop' if finish == 'tool_calls' else finish, 'usage': used}


def chat(model, system, messages, tools):
    """Stream events, turning any failure into one readable error event. `retryable` says whether trying again may help."""
    adapter = openai_stream if model.provider == 'openai_compatible' else google_stream
    try:
        yield from adapter(model, system, messages, tools)
    except ConfigurationError as exc:
        yield {'type': 'error', 'message': str(exc)}
    except TooLongError as exc:
        yield {'type': 'error', 'message': f'{model.label}: {exc}', 'overflow': True}
    except errors.APIError as exc:
        hint = {401: ' Check your key or Google sign-in.', 403: ' Your account or project may not have access to this model.',
                404: ' Check the model id and location.', 429: ' Rate limit or quota reached. Wait a moment.'}.get(exc.code, '')
        yield {'type': 'error', 'message': f'{model.label} error {exc.code}: {str(exc.message)[:300]}{hint}', 'retryable': exc.code in RETRY,
               'overflow': exc.code == 400 and bool(TOO_LONG.search(str(exc.message)))}
    except Exception as exc:
        yield {'type': 'error', 'message': f'{model.label} request failed: {str(exc)[:300] or type(exc).__name__}',
               'retryable': isinstance(exc, (TemporaryError, httpx.TransportError))}
