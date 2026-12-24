"""Local model configuration. Secrets come only from environment / ignored .env."""
import json
import os
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from dotenv import load_dotenv
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / '.env', override=False)


class ConfigurationError(ValueError):
    pass


class Prices(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)
    input_per_million: float = Field(ge=0)
    output_per_million: float = Field(ge=0)


class Model(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)
    id: str = Field(min_length=1, max_length=120, pattern=r'^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$')
    label: str = Field(min_length=1, max_length=120)
    provider: Literal['gemini', 'vertex', 'anthropic', 'openai_compatible']
    model: str = Field(min_length=1, max_length=200)
    auth: Literal['auto', 'api_key'] = 'auto'
    api_key_env: str | None = Field(default=None, pattern=r'^[A-Za-z_][A-Za-z0-9_]*$')
    base_url: str | None = None
    project: str | None = None
    location: str = 'global'
    structured_output: Literal['json_schema', 'json_object', 'prompt'] = 'json_schema'
    temperature: float | None = Field(default=0, ge=0, le=2)
    max_output_tokens: int = Field(default=2400, ge=128, le=32768)
    thinking_budget: int | None = None
    timeout_seconds: float = Field(default=60, ge=1, le=120)
    include_usage: bool = True
    prices: Prices | None = None
    request_options: dict = Field(default_factory=dict)

    @model_validator(mode='after')
    def check_options(self):
        if not self.label.strip() or not self.model.strip():
            raise ValueError('Model and label must not be blank')
        if self.provider == 'anthropic' and self.structured_output == 'json_object':
            raise ValueError('Anthropic supports json_schema or prompt mode')
        if self.provider == 'openai_compatible' and not self.base_url:
            raise ValueError('Chat-compatible models require base_url ending in the API prefix, e.g. /v1')
        if self.base_url:
            u = urlsplit(self.base_url)
            if u.username or u.password or u.query or u.fragment or not u.hostname:
                raise ValueError('base_url must not contain credentials, query or fragment')
            if u.scheme != 'https' and not (u.scheme == 'http' and u.hostname in ('localhost', '127.0.0.1', '::1')):
                raise ValueError('Use HTTPS, or HTTP only for a local model server')
        reserved = {'model', 'messages', 'contents', 'system', 'stream', 'response_format',
                    'response_json_schema', 'response_schema', 'output_config', 'api_key', 'headers',
                    'authorization', 'base_url', 'stream_options', 'tools', 'tool_choice', 'n'}
        if reserved.intersection(self.request_options):
            raise ValueError('request_options cannot replace credentials, messages, schema or streaming')
        return self


class Configuration(BaseModel):
    model_config = ConfigDict(extra='forbid')
    default_model: str
    models: list[Model] = Field(min_length=1, max_length=50)

    @model_validator(mode='after')
    def check_ids(self):
        ids = [m.id for m in self.models]
        if len(set(ids)) != len(ids) or self.default_model not in ids:
            raise ValueError('Model IDs must be unique and include default_model')
        return self


def load_config():
    configured = os.getenv('RECALL_CONFIG')
    path = Path(configured) if configured else ROOT / 'models.local.json'
    if configured and not path.is_absolute():
        path = ROOT / path
    if not configured and not path.exists():
        path = ROOT / 'models.json'
    try:
        if path.stat().st_size > 1_000_000:
            raise ConfigurationError('Model configuration is too large')
        return Configuration.model_validate(json.loads(path.read_text(encoding='utf-8-sig')))
    except ValidationError as exc:
        # Do not echo input values: a user might accidentally paste a key into config.
        fields = ', '.join('.'.join(map(str, e['loc'])) or '$' for e in exc.errors())
        raise ConfigurationError(f'Invalid model configuration at {fields}. See PROVIDERS.md.') from None
    except (OSError, ValueError) as exc:
        if isinstance(exc, ConfigurationError):
            raise
        raise ConfigurationError('Cannot read model configuration. Check RECALL_CONFIG / models.local.json.') from None


def get_model(model_id):
    config = load_config()
    for model in config.models:
        if model.id == model_id:
            return model
    raise ConfigurationError('Unknown model. Choose one listed in models.json or models.local.json.')


def api_key(model):
    name = model.api_key_env or {'gemini': 'GEMINI_API_KEY', 'anthropic': 'ANTHROPIC_API_KEY'}.get(model.provider)
    value = os.getenv(name, '').strip() if name else ''
    if model.provider == 'gemini' and not model.api_key_env and not value:
        value = os.getenv('GOOGLE_API_KEY', '').strip()
    return value, name


def public_config():
    config = load_config()
    # Explicit allowlist: no keys, endpoints, environment values or request options.
    return {'default_model': config.default_model, 'models': [
        {'id': m.id, 'label': m.label, 'provider': m.provider, 'model': m.model,
         'request_timeout_ms': round(m.timeout_seconds * 2000 + 10000)} for m in config.models]}
