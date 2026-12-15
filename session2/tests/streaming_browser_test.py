"""Real network streaming with a controlled fake model; owns port 8765 temporarily.
No cloud request or performance claim. Run with the production bridge stopped.
"""
import json
import os
import tempfile
import threading
import time
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
PASSAGE='ATP supplies energy for cellular processes.'
CARD={'question':'What does ATP supply?', 'answer':'Energy for cellular processes.', 'evidence':PASSAGE,'subject':'Biology','tags':['ATP']}


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        length=int(self.headers.get('Content-Length',0))
        self.rfile.read(length)
        self.send_response(200)
        self.send_header('Content-Type','application/x-ndjson')
        self.send_header('Access-Control-Allow-Origin',self.headers.get('Origin',''))
        self.end_headers()
        events=[{'type':'attempt','attempt':1},{'type':'delta','text':'{"cards":['},
                {'type':'delta','text':json.dumps(CARD)+']}'},
                {'type':'complete','result':{'cards':[CARD]},'metrics':{'latency_ms':3000,'input_tokens':0,'output_tokens':0,'estimated_cost_usd':None}}]
        try:
            for e in events:
                self.wfile.write((json.dumps(e)+'\n').encode());self.wfile.flush();time.sleep(0.8)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError): pass
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin',self.headers.get('Origin',''))
        self.send_header('Access-Control-Allow-Headers','Content-Type, Authorization')
        self.send_header('Access-Control-Allow-Methods','POST')
        self.end_headers()


def main():
    server=ThreadingHTTPServer(('127.0.0.1',8765),Handler)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as p, tempfile.TemporaryDirectory(prefix='recall-stream-') as profile:
            binary=os.getenv('RECALL_CHROMIUM_PATH', p.chromium.executable_path)
            ctx=p.chromium.launch_persistent_context(profile,executable_path=str(binary),headless=True,
                args=[f'--disable-extensions-except={ROOT/"extension"}',f'--load-extension={ROOT/"extension"}'])
            worker=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
            page=ctx.new_page();page.goto(worker.url.replace('background.js','popup.html'))
            page.evaluate("chrome.storage.local.set({bridgeToken:'fixture-only-token'})")
            page.locator('#passage').fill(PASSAGE);page.locator('#cardCount').select_option('1')
            page.locator('#generate').click()
            expect(page.locator('#stream')).to_have_text('{"cards":[')
            expect(page.locator('#phase')).to_contain_text('Streaming')
            expect(page.locator('#saveGenerated')).to_be_hidden()
            page.screenshot(path=str(ROOT/'artifacts/chromium-streaming-fixture.png'))
            expect(page.locator('#phase')).to_have_text('✓ Schema validated')
            page.locator('#generate').click();expect(page.locator('#stream')).to_have_text('{"cards":[')
            page.locator('#cancel').click()
            expect(page.locator('#status')).to_contain_text('Generation stopped')
            expect(page.locator('#saveGenerated')).to_be_hidden()
            expect(page.locator('#total')).to_have_text('0')
            ctx.close()
        result={'transport':'real HTTP with delayed fixture deltas','checks':['Partial JSON visibly rendered before completion','Save remains unavailable while streaming','Complete response validated','Cancellation prevents save'],'live_model':False}
        (ROOT/'artifacts/streaming-test-results.json').write_text(json.dumps(result,indent=2))
        print(json.dumps(result))
    finally: server.shutdown();server.server_close()


if __name__=='__main__': main()
