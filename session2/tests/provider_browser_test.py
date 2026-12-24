"""Real unpacked Chromium -> production bridge -> local API protocol fixtures.

Tests Gemini SDK API-key mode, Anthropic, chat-compatible and keyless local
models end to end. Does NOT claim live provider/account verification.
Owns port 8765 while running; stop an existing helper first.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import urllib.request

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PASSAGE = 'ATP supplies energy for cellular processes.'
requests_seen = []


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        is_google = 'streamGenerateContent' in self.path
        is_claude = self.path.endswith('/messages')
        model = 'fixture-gemini' if is_google else body['model']
        requests_seen.append({'path': self.path, 'model': model,
                              'key_received': bool(self.headers.get('x-api-key') or self.headers.get('x-goog-api-key') or self.headers.get('Authorization'))})
        raw = json.dumps({'cards': [{'question': f'What does ATP supply? ({model})',
                          'answer': 'Energy for cellular processes.', 'evidence': PASSAGE,
                          'subject': 'Biology', 'tags': ['ATP']}]})
        if is_google:
            events = [{'candidates': [{'content': {'role': 'model', 'parts': [{'text': raw[:20]}]}}]},
                      {'candidates': [{'content': {'role': 'model', 'parts': [{'text': raw[20:]}]}, 'finishReason': 'STOP'}],
                       'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 50}}]
        elif is_claude:
            events = [{'type': 'message_start', 'message': {'usage': {'input_tokens': 100, 'output_tokens': 0}}},
                      {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': raw[:20]}},
                      {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': raw[20:]}},
                      {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 50}},
                      {'type': 'message_stop'}]
        else:
            events = [{'choices': [{'delta': {'content': raw[:20]}, 'finish_reason': None}]},
                      {'choices': [{'delta': {'content': raw[20:]}, 'finish_reason': None}]},
                      {'choices': [{'delta': {}, 'finish_reason': 'stop'}]},
                      {'choices': [], 'usage': {'prompt_tokens': 100, 'completion_tokens': 50}}]
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        for event in events:
            self.wfile.write(('data: ' + json.dumps(event) + '\n\n').encode()); self.wfile.flush(); time.sleep(.15)


def main():
    fixture = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
    threading.Thread(target=fixture.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{fixture.server_port}'
    records = []
    try:
        with tempfile.TemporaryDirectory(prefix='recall-provider-') as temporary:
            temp = Path(temporary)
            config = {'default_model': 'fixture-gemini', 'models': [
                {'id': 'fixture-gemini', 'label': 'Fixture Gemini key', 'provider': 'gemini', 'model': 'fixture-gemini', 'auth': 'api_key',
                 'api_key_env': 'RECALL_FIXTURE_KEY', 'base_url': base},
                {'id': 'fixture-claude', 'label': 'Fixture Claude key', 'provider': 'anthropic', 'model': 'fixture-claude',
                 'api_key_env': 'RECALL_FIXTURE_KEY', 'base_url': base + '/v1'},
                {'id': 'fixture-chat', 'label': 'Fixture compatible key', 'provider': 'openai_compatible', 'model': 'fixture-chat',
                 'api_key_env': 'RECALL_FIXTURE_KEY', 'base_url': base + '/v1'},
                {'id': 'fixture-local', 'label': 'Fixture local without key', 'provider': 'openai_compatible', 'model': 'fixture-local',
                 'base_url': base + '/v1', 'structured_output': 'prompt'}]}
            (temp / 'models.json').write_text(json.dumps(config))
            env = {**os.environ, 'RECALL_CONFIG': str(temp / 'models.json'), 'RECALL_FIXTURE_KEY': 'fixture-only-not-a-real-key'}
            with (temp / 'server.log').open('w') as log:
                bridge = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'bridge.server:app', '--host', '127.0.0.1', '--port', '8765'],
                    cwd=ROOT, env=env, stdout=log, stderr=log,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
                try:
                    for _ in range(100):
                        if bridge.poll() is not None:
                            raise RuntimeError('Test bridge could not start: ' + (temp / 'server.log').read_text())
                        try:
                            data = json.load(urllib.request.urlopen('http://127.0.0.1:8765/models', timeout=1))
                            if data['default_model'] == 'fixture-gemini':
                                break
                        except OSError:
                            pass
                        time.sleep(.1)
                    else:
                        raise RuntimeError('Test helper did not become ready')
                    with sync_playwright() as p:
                        binary = os.getenv('RECALL_CHROMIUM_PATH', p.chromium.executable_path)
                        ctx = p.chromium.launch_persistent_context(str(temp / 'profile'), executable_path=binary, headless=True,
                            args=[f'--disable-extensions-except={ROOT/"extension"}', f'--load-extension={ROOT/"extension"}'])
                        worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
                        page = ctx.new_page(); errors = []
                        page.on('pageerror', lambda error: errors.append(str(error)))
                        page.goto(worker.url.replace('background.js', 'popup.html?workspace=1'))
                        expect(page.locator('#model option')).to_have_count(4)
                        expect(page.locator('#model')).to_have_value('fixture-gemini')
                        expect(page.locator('[data-view=settings]')).to_have_count(0)
                        page.locator('#passage').fill(PASSAGE); page.locator('#cardCount').select_option('1')
                        for i, model in enumerate(config['models']):
                            page.locator('[data-view=create]').click()
                            page.locator('#model').select_option(model['id'])
                            page.locator('#generate').click()
                            expect(page.locator('#phase')).to_have_text('✓ Schema validated', timeout=20000)
                            expect(page.locator('#preview article')).to_have_count(1)
                            expect(page.locator('#timing')).to_contain_text('cost unavailable')
                            page.locator('#saveGenerated').click()
                            expect(page.locator('#total')).to_have_text(str(i + 1))
                            records.append({'id': model['id'], 'validated_and_saved': True})
                        assert not errors, errors
                        ctx.close()
                    assert len(requests_seen) == 4, requests_seen
                    assert all(r['key_received'] for r in requests_seen[:3])
                    assert not requests_seen[3]['key_received']
                finally:
                    bridge.terminate(); bridge.wait(timeout=15)
    finally:
        fixture.shutdown(); fixture.server_close()
    result = {'type': 'real Chromium + real HTTP + local protocol fixtures; no live provider claims',
              'checks': records, 'protocol_requests': requests_seen, 'page_errors': []}
    (ROOT / 'artifacts/provider-browser-results.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
