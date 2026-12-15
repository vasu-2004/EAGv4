"""Real Chromium -> authenticated bridge -> live Gemini, both models.
Run with the bridge started. Makes two billable model tasks.
"""
import json
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PASSAGE = 'Mitochondria produce ATP through cellular respiration. ATP supplies energy for cellular processes.'


def main():
    records = []
    with sync_playwright() as p, tempfile.TemporaryDirectory(prefix='recall-live-') as profile:
        ctx = p.chromium.launch_persistent_context(profile,
            executable_path=os.getenv('RECALL_CHROMIUM_PATH', p.chromium.executable_path), headless=True,
            args=[f'--disable-extensions-except={ROOT/"extension"}', f'--load-extension={ROOT/"extension"}'],
            viewport={'width':1080,'height':1000})
        worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
        page = ctx.new_page()
        page.goto(worker.url.replace('background.js','popup.html?workspace=1'))
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.evaluate('(token)=>chrome.storage.local.set({bridgeToken:token})',
                      (ROOT/'.local/bridge-token.txt').read_text().strip())
        for model in ['gemini-2.5-flash','gemini-2.5-flash-lite']:
            page.locator('[data-view=create]').click()
            page.locator('#passage').fill(PASSAGE)
            page.locator('#model').select_option(model)
            # Observe real UI mutations so intermediate rendering can be distinguished from final output.
            page.evaluate('''() => {
                window.streamObservations = [];
                window.observer?.disconnect();
                window.observer = new MutationObserver(() => {
                    window.streamObservations.push({length:document.querySelector('#stream').textContent.length,
                        phase:document.querySelector('#phase').textContent, time:performance.now()});
                });
                window.observer.observe(document.querySelector('#stream'), {childList:true,characterData:true,subtree:true});
            }''')
            page.locator('#generate').click()
            expect(page.locator('#phase')).to_have_text('✓ Schema validated', timeout=130000)
            expect(page.locator('#preview article')).to_have_count(2)
            observations = page.evaluate('window.streamObservations')
            intermediate = any(o['length'] > 0 and 'Streaming' in o['phase'] for o in observations)
            record = {'model':model,'validated':True,'preview_cards':2,
                      'intermediate_stream_visible':intermediate,
                      'ui_metrics':page.locator('#timing').inner_text(),
                      'raw':page.locator('#stream').inner_text(), 'observations':observations}
            page.screenshot(path=str(ROOT/f'artifacts/live-{model}.png'), full_page=True)
            page.locator('#saveGenerated').click()
            expect(page.locator('#status')).to_contain_text('cards saved locally')
            record['saved_deck_size'] = int(page.locator('#total').inner_text())
            records.append(record)
        page.locator('[data-view=study]').click()
        page.get_by_role('button',name='Reveal answer',exact=True).click()
        expect(page.locator('#quiz blockquote')).not_to_be_empty()
        page.get_by_role('button',name='Got it',exact=True).click()
        expect(page.locator('#reviewed')).to_have_text('1')
        page.reload()
        expect(page.locator('#reviewed')).to_have_text('1')
        assert not errors, errors
        result={'browser':ctx.browser.version,'model_responses':'LIVE Vertex AI; no mocks',
                'records':records,'study_and_reload':True,'page_errors':errors}
        (ROOT/'artifacts/live-browser-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        print(json.dumps({**result,'records':[{k:v for k,v in r.items() if k not in ('raw','observations')} for r in records]}))
        ctx.close()


if __name__ == '__main__': main()
