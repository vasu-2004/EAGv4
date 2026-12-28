"""Helper tests (no network, no credentials): python -m unittest discover -s test -p "*_test.py" """
import base64
import json
import struct
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'bridge'))
import google.auth.exceptions
from google.genai import types

import llm
import native_host

CHAT = {'type': 'chat', 'system': 's', 'messages': [{'role': 'user', 'text': 'hi'}]}
TOOL = llm.Tool(name='read_page', description='Read', input_schema={'type': 'object', 'properties': {}})
HISTORY = [
    llm.Message(role='user', text='hi', images=[{'media_type': 'image/jpeg', 'data': 'AAAA'}]),
    llm.Message(role='assistant', tool_calls=[llm.ToolCall(id='local_1', name='read_page', signature=base64.b64encode(b'sig').decode())]),
    llm.Message(role='tool', results=[llm.ToolResult(id='local_1', name='read_page', text='page', images=[{'media_type': 'image/png', 'data': 'AAAA'}])]),
]


class Host(unittest.TestCase):
    def test_real_process_over_stdio(self):
        # Like google.auth, the reply starts a child process that reads stdin and prints: it must neither hang nor leak.
        code = ('import subprocess, sys, native_host as n\n'
                'def handle(r):\n'
                '    subprocess.run([sys.executable, "-c", "import sys; sys.stdin.read(); print(1)"], timeout=20)\n'
                '    yield {"type": "models", **n.public_config()}\n'
                'n.handle = handle\nn.main()')
        frames = native_host.encode({'rid': 1, 'type': 'models'})
        with subprocess.Popen([sys.executable, '-u', '-c', code], cwd=llm.ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
            p.stdin.write(frames); p.stdin.flush()
            reply = json.loads(p.stdout.read(struct.unpack('=I', p.stdout.read(4))[0]))
            p.stdin.close()  # Chrome disconnecting must stop the helper
            self.assertEqual(p.wait(timeout=10), 0)
        self.assertEqual((reply['rid'], reply['type']), (1, 'models'))
        self.assertEqual(set(reply['models'][0]), {'id', 'label', 'vision', 'context_window'})  # no private options

    def test_example_config_is_valid(self):
        llm.Configuration.model_validate(json.loads((llm.ROOT / 'models.example.json').read_text()))

    def test_bad_requests_are_explained(self):
        for request in ({**CHAT, 'model': 'nope'}, {**CHAT, 'messages': []}, {'type': 'other'}):
            self.assertEqual([r['type'] for r in native_host.handle(request)], ['error'])


class Gemini(unittest.TestCase):
    def test_history_conversion(self):
        user, call, result, images = llm.gemini_contents(HISTORY)
        self.assertEqual([c.role for c in (user, call, result, images)], ['user', 'model', 'user', 'user'])
        self.assertEqual((user.parts[0].inline_data.mime_type, user.parts[1].text), ('image/jpeg', 'hi'))
        self.assertEqual(len(result.parts), 1)
        self.assertEqual(call.parts[0].thought_signature, b'sig')
        self.assertIsNone(call.parts[0].function_call.id)
        self.assertEqual(result.parts[0].function_response.response, {'output': 'page'})
        self.assertEqual(images.parts[1].inline_data.mime_type, 'image/png')

    def test_stream(self):
        chunk = types.GenerateContentResponse(usage_metadata=types.GenerateContentResponseUsageMetadata(
            prompt_token_count=100, candidates_token_count=7, thoughts_token_count=3, cached_content_token_count=40), candidates=[types.Candidate(finish_reason='STOP', content=types.Content(role='model', parts=[
            types.Part(text='secret', thought=True), types.Part(text='ok'),
            types.Part(function_call=types.FunctionCall(name='read_page', args={'tab_id': 1}), thought_signature=b'sig')]))])
        fake = mock.Mock()
        fake.models.generate_content_stream.return_value = [chunk]
        with mock.patch.object(llm, 'google_client', return_value=fake):
            text, call, done = llm.chat(llm.get_model(), 's', HISTORY, [TOOL])
        self.assertEqual(text['text'], 'ok')
        self.assertEqual((call['args'], call['signature']), ({'tab_id': 1}, base64.b64encode(b'sig').decode()))
        self.assertEqual(done['finish'], 'stop')
        self.assertEqual(done['usage'], {'input': 100, 'output': 10, 'cached': 40, 'thinking': 3})

    def test_expired_sign_in_is_explained(self):
        with mock.patch.object(llm, 'api_key', return_value=''), \
             mock.patch.object(llm.google.auth, 'default', side_effect=google.auth.exceptions.RefreshError('x')):
            reply, = native_host.handle(CHAT)
        self.assertIn('gcloud auth application-default login', reply['message'])
        self.assertFalse(reply.get('retryable'))

    def test_which_errors_are_worth_retrying(self):
        def error(exc):
            fake = mock.Mock()
            fake.models.generate_content_stream.side_effect = exc
            with mock.patch.object(llm, 'google_client', return_value=fake):
                reply, = native_host.handle(CHAT)
            return reply
        for code, again in ((429, True), (503, True), (400, False), (403, False)):
            reply = error(llm.errors.APIError(code, {'error': {'message': 'x', 'status': 's'}}))
            self.assertEqual((reply['type'], bool(reply.get('retryable'))), ('error', again), code)
        for message, long in (('The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).', True), ('Invalid argument', False)):
            reply = error(llm.errors.APIError(400, {'error': {'message': message, 'status': 's'}}))
            self.assertEqual((bool(reply.get('overflow')), bool(reply.get('retryable'))), (long, False))
        reply = error(google.auth.exceptions.TransportError('offline'))
        self.assertTrue(reply['retryable'])
        self.assertNotIn('gcloud auth', reply['message'])


class OpenAICompatible(unittest.TestCase):
    def test_streamed_tool_call(self):
        seen = {}
        deltas = [{'content': 'Hi'}, {'tool_calls': [{'index': 0, 'id': 'c1', 'function': {'name': 'read_page', 'arguments': '{"tab'}}]},
                  {'tool_calls': [{'index': 0, 'function': {'arguments': '_id": 2}'}}]}]

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                seen.update(json.loads(self.rfile.read(int(self.headers['content-length']))))
                self.send_response(200); self.end_headers()
                for d in deltas:
                    self.wfile.write(f'data: {json.dumps({"choices": [{"delta": d}]})}\n\n'.encode())
                self.wfile.write(b'data: {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}\n\ndata: {"choices": [], "usage": {"prompt_tokens": 9, "completion_tokens": 4}}\n\ndata: [DONE]\n\n')

            def log_message(self, *_):
                pass
        web = HTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        try:
            model = llm.Model(id='m', label='M', provider='openai_compatible', model='x', base_url=f'http://127.0.0.1:{web.server_port}/v1')
            text, call, done = llm.chat(model, 's', HISTORY, [TOOL])
        finally:
            web.shutdown(); web.server_close()
        self.assertEqual((text['text'], call['id'], call['args'], done['finish']), ('Hi', 'c1', {'tab_id': 2}, 'stop'))
        self.assertEqual(done['usage'], {'input': 9, 'output': 4, 'cached': 0, 'thinking': 0})
        self.assertEqual([m['role'] for m in seen['messages']], ['system', 'user', 'assistant', 'tool', 'user'])
        self.assertEqual([p['type'] for p in seen['messages'][1]['content']], ['image_url', 'text'])
        self.assertEqual(llm.openai_messages('s', HISTORY, vision=False)[1]['content'], 'hi')

    def test_too_long_is_flagged(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['content-length']))
                self.send_response(400); self.end_headers()
                self.wfile.write(b'{"error": {"message": "This model\'s maximum context length is 8192 tokens."}}')

            def log_message(self, *_):
                pass
        web = HTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        try:
            model = llm.Model(id='m', label='M', provider='openai_compatible', model='x', base_url=f'http://127.0.0.1:{web.server_port}/v1', context_window=8192)
            reply, = llm.chat(model, 's', HISTORY, [])
        finally:
            web.shutdown(); web.server_close()
        self.assertEqual((reply['type'], reply['overflow'], bool(reply.get('retryable'))), ('error', True, False))


if __name__ == '__main__':
    unittest.main()
