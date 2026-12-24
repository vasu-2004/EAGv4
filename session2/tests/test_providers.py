"""Protocol fixtures: no paid calls and no real keys in these tests."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace as NS
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from google.genai import types

from bridge.config import Configuration, ConfigurationError, Model, load_config, public_config
from bridge.engine import generate, SCHEMA, SYSTEM
from bridge import providers
from bridge.server import app

PASSAGE = 'ATP supplies energy for cellular processes.'
GOOD = {'cards': [{'question': 'What does ATP supply?', 'answer': 'Energy for cellular processes.',
                  'evidence': PASSAGE, 'subject': 'Biology', 'tags': ['ATP']}]}
CONTENTS = [types.Content(role='user', parts=[types.Part(text=PASSAGE)])]
ORIGIN = {'Origin': 'chrome-extension://' + 'a' * 32, 'X-Recall-Client': 'recall-extension'}


def event_stream(events):
    return ''.join('data: ' + json.dumps(e) + '\r\n\r\n' for e in events).encode()


def chat_events(raw):
    return [
        {'choices': [{'delta': {'content': raw[:10]}, 'finish_reason': None}]},
        {'choices': [{'delta': {'content': raw[10:]}, 'finish_reason': None}]},
        {'choices': [{'delta': {}, 'finish_reason': 'stop'}]},
        {'choices': [], 'usage': {'prompt_tokens': 100, 'completion_tokens': 50}},
    ]


class ProviderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'models.json'
        self.env = patch.dict(os.environ, {'RECALL_CONFIG': str(self.path), 'TEST_CREDENTIAL': 'fixture-secret'}, clear=True)
        self.env.start()

    def tearDown(self):
        self.env.stop(); self.temp.cleanup(); providers.google_client.cache_clear()

    def configure(self, **kwargs):
        item = {'id': 'custom-model', 'label': 'Instructor choice', 'provider': 'openai_compatible',
                'model': 'vendor/arbitrary-model', 'base_url': 'https://fixture.example/v1',
                'api_key_env': 'TEST_CREDENTIAL', **kwargs}
        self.path.write_text(json.dumps({'default_model': item['id'], 'models': [item]}))
        return load_config().models[0]

    def test_custom_models_public_list_and_validation(self):
        self.configure()
        public = TestClient(app).get('/models').json()
        self.assertEqual(public['default_model'], 'custom-model')
        self.assertEqual(public['models'][0]['model'], 'vendor/arbitrary-model')
        self.assertNotIn('fixture-secret', json.dumps(public))
        self.assertNotIn('TEST_CREDENTIAL', json.dumps(public))
        self.assertNotIn('base_url', json.dumps(public))
        self.assertEqual(TestClient(app).post('/generate', headers=ORIGIN,
            json={'model': 'not-configured', 'passage': PASSAGE}).status_code, 400)

    def test_config_examples_are_valid(self):
        root = Path(__file__).resolve().parents[1]
        for name in ('models.json', 'models.example.json'):
            Configuration.model_validate(json.loads((root / name).read_text()))

    def test_config_rejects_secret_fields_duplicate_ids_and_bad_endpoint(self):
        self.configure()
        value = json.loads(self.path.read_text())
        value['models'][0]['api_key'] = 'fixture-secret'
        self.path.write_text(json.dumps(value))
        with self.assertRaises(ConfigurationError) as ctx:
            load_config()
        self.assertNotIn('fixture-secret', str(ctx.exception))
        for endpoint in ('http://remote.example/v1', 'https://user:password@fixture.example/v1',
                         'https://fixture.example/v1?key=secret'):
            with self.assertRaises(ValueError):
                Model(id='a', label='A', provider='openai_compatible', model='a', base_url=endpoint)
        with self.assertRaises(ValueError):
            self.configure(request_options={'stream': False})
        item = {'id': 'a', 'label': 'A', 'provider': 'gemini', 'model': 'any-id'}
        with self.assertRaises(ValueError):
            Configuration(default_model='a', models=[item, item])

    def test_gemini_key_never_uses_adc(self):
        model = Model(id='gemini', label='Gemini', provider='gemini', model='arbitrary-gemini',
                      auth='api_key', api_key_env='TEST_CREDENTIAL')
        fake = NS(models=NS(generate_content_stream=lambda **_: iter([providers.chunk(json.dumps(GOOD), 100, 50, 'STOP')])))
        with patch.object(providers.genai, 'Client', return_value=fake) as constructor, \
             patch.object(providers.google.auth, 'default', side_effect=AssertionError('ADC must not be called')):
            chunks = list(providers.stream(model, CONTENTS, SYSTEM, SCHEMA))
            self.assertTrue(chunks[0].text)
            self.assertEqual(constructor.call_args.kwargs['api_key'], 'fixture-secret')
            self.assertFalse(constructor.call_args.kwargs['vertexai'])

    def test_auto_preserves_adc_and_vertex_ignores_api_key(self):
        for provider in ('gemini', 'vertex'):
            providers.google_client.cache_clear()
            model = Model(id='g', label='G', provider=provider, model='arbitrary-model')
            fake = NS(models=NS(generate_content_stream=lambda **_: iter([])))
            with patch.object(providers.google.auth, 'default', return_value=(NS(), 'fixture-project')) as adc, \
                 patch.object(providers.genai, 'Client', return_value=fake) as constructor:
                list(providers.stream(model, CONTENTS, SYSTEM, SCHEMA))
                self.assertEqual(adc.call_count, 1)
                self.assertTrue(constructor.call_args.kwargs['vertexai'])

    def test_missing_api_key_fails_without_adc_or_secret_leak(self):
        self.configure(provider='gemini', auth='api_key', api_key_env='ABSENT_KEY', base_url=None)
        with patch.object(providers.google.auth, 'default', side_effect=AssertionError('No fallback')):
            events = list(generate(PASSAGE, 1, 'custom-model'))
        self.assertEqual(events[-1]['type'], 'error')
        self.assertIn('ABSENT_KEY', events[-1]['message'])
        self.assertEqual(sum(e['type'] == 'attempt' for e in events), 1)

    def test_chat_schema_stream_usage_and_configured_cost(self):
        self.configure(prices={'input_per_million': 1, 'output_per_million': 2}, temperature=None,
                       request_options={'max_completion_tokens': 2048})
        def handler(request):
            self.assertEqual(request.headers['authorization'], 'Bearer fixture-secret')
            self.assertEqual(request.url.path, '/v1/chat/completions')
            body = json.loads(request.content)
            self.assertEqual(body['model'], 'vendor/arbitrary-model')
            self.assertTrue(body['stream'])
            self.assertNotIn('temperature', body)
            self.assertNotIn('max_tokens', body)
            self.assertEqual(body['response_format']['type'], 'json_schema')
            return httpx.Response(200, content=event_stream(chat_events(json.dumps(GOOD))))
        with patch.object(providers, 'http_client', side_effect=lambda _: httpx.Client(transport=httpx.MockTransport(handler))):
            events = list(generate(PASSAGE, 1, 'custom-model'))
        self.assertEqual(events[-1]['type'], 'complete')
        self.assertEqual(sum(e['type'] == 'delta' for e in events), 2)
        self.assertAlmostEqual(events[-1]['metrics']['estimated_cost_usd'], .0002)

    def test_real_retry_prompt_and_no_more_than_one_retry_over_chat_protocol(self):
        for repaired in (True, False):
            self.configure(structured_output='prompt')
            requests = []
            def handler(request):
                body = json.loads(request.content); requests.append(body)
                self.assertNotIn('response_format', body)
                if len(requests) == 2:
                    self.assertIn('Validation failed:', body['messages'][-1]['content'])
                    self.assertEqual(body['messages'][-2]['content'], '{}')
                raw = json.dumps(GOOD) if len(requests) == 2 and repaired else '{}'
                return httpx.Response(200, content=event_stream(chat_events(raw)))
            with patch.object(providers, 'http_client', side_effect=lambda _: httpx.Client(transport=httpx.MockTransport(handler))):
                events = list(generate(PASSAGE, 1, 'custom-model'))
            self.assertEqual(len(requests), 2)
            self.assertEqual(events[-1]['type'], 'complete' if repaired else 'error')

    def test_anthropic_native_schema_stream_and_usage(self):
        self.configure(provider='anthropic', model='any-claude-id', base_url='https://fixture.example/v1')
        raw = json.dumps(GOOD)
        def handler(request):
            self.assertEqual(request.url.path, '/v1/messages')
            self.assertEqual(request.headers['x-api-key'], 'fixture-secret')
            body = json.loads(request.content)
            self.assertEqual(body['output_config']['format']['type'], 'json_schema')
            self.assertNotIn('minLength', json.dumps(body['output_config']))
            self.assertNotIn('maxItems', json.dumps(body['output_config']))
            self.assertIn('minLength', body['system'])  # full schema retained in prompt
            return httpx.Response(200, content=event_stream([
                {'type': 'message_start', 'message': {'usage': {'input_tokens': 120, 'output_tokens': 0}}},
                {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': raw[:15]}},
                {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': raw[15:]}},
                {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 60}},
                {'type': 'message_stop'}]))
        with patch.object(providers, 'http_client', side_effect=lambda _: httpx.Client(transport=httpx.MockTransport(handler))):
            events = list(generate(PASSAGE, 1, 'custom-model'))
        self.assertEqual(events[-1]['type'], 'complete')
        self.assertEqual(events[-1]['metrics']['input_tokens'], 120)
        self.assertEqual(events[-1]['metrics']['output_tokens'], 60)
        self.assertIsNone(events[-1]['metrics']['estimated_cost_usd'])  # no guessed price

    def test_keyless_local_endpoint_and_missing_usage(self):
        self.configure(base_url='http://127.0.0.1:1234/v1', api_key_env=None, structured_output='json_object', include_usage=False)
        def handler(request):
            self.assertNotIn('authorization', request.headers)
            body = json.loads(request.content)
            self.assertNotIn('stream_options', body)
            self.assertEqual(body['response_format']['type'], 'json_object')
            return httpx.Response(200, content=event_stream(chat_events(json.dumps(GOOD))[:-1]))
        with patch.object(providers, 'http_client', side_effect=lambda _: httpx.Client(transport=httpx.MockTransport(handler))):
            events = list(generate(PASSAGE, 1, 'custom-model'))
        self.assertEqual(events[-1]['type'], 'complete')
        self.assertIsNone(events[-1]['metrics']['estimated_cost_usd'])
        self.assertIsNone(events[-1]['metrics']['input_tokens'])

    def test_http_error_does_not_retry_or_expose_response_body(self):
        self.configure()
        def handler(request):
            return httpx.Response(401, json={'error': 'fixture-secret'})
        with patch.object(providers, 'http_client', side_effect=lambda _: httpx.Client(transport=httpx.MockTransport(handler))):
            events = list(generate(PASSAGE, 1, 'custom-model'))
        self.assertEqual(events[-1]['type'], 'error')
        self.assertIn('401', events[-1]['message'])
        self.assertNotIn('fixture-secret', json.dumps(events))
        self.assertEqual(sum(e['type'] == 'attempt' for e in events), 1)

    def test_missing_finish_does_not_accept_truncated_stream(self):
        self.configure()
        def handler(request):
            return httpx.Response(200, content=event_stream(chat_events(json.dumps(GOOD))[:2]))
        with patch.object(providers, 'http_client', side_effect=lambda _: httpx.Client(transport=httpx.MockTransport(handler))):
            events = list(generate(PASSAGE, 1, 'custom-model'))
        self.assertEqual(events[-1]['type'], 'error')
        self.assertEqual(sum(e['type'] == 'attempt' for e in events), 2)


if __name__ == '__main__':
    unittest.main()
