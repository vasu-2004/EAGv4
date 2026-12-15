"""Real Chromium with unpacked extension; model responses explicitly mocked.
Run from session2 with the local bridge running on 8765.
"""
import json
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
ART=ROOT/'artifacts'
PASSAGE='Mitochondria produce ATP through cellular respiration. ATP supplies energy for cellular processes.'
CARDS=[{'question':'What do mitochondria produce?', 'answer':'ATP, through cellular respiration.',
        'evidence':'Mitochondria produce ATP through cellular respiration.', 'subject':'Biology', 'tags':['ATP','cells']},
       {'question':'What does ATP supply?', 'answer':'Energy for cellular processes.',
        'evidence':'ATP supplies energy for cellular processes.', 'subject':'Biology','tags':['ATP']}]


def main():
    checks=[]
    with sync_playwright() as p, tempfile.TemporaryDirectory(prefix='recall-browser-') as profile:
        executable=os.getenv('RECALL_CHROMIUM_PATH', p.chromium.executable_path)
        context=p.chromium.launch_persistent_context(profile,executable_path=str(executable),headless=True,
            args=[f'--disable-extensions-except={ROOT / "extension"}',f'--load-extension={ROOT / "extension"}'],
            viewport={'width':1080,'height':1000},accept_downloads=True)
        worker=context.service_workers[0] if context.service_workers else context.wait_for_event('serviceworker')
        extension_id=worker.url.split('/')[2]
        page=context.new_page(); errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.goto(f'chrome-extension://{extension_id}/popup.html?workspace=1')
        expect(page.locator('#total')).to_have_text('0')
        checks.append('Unpacked Manifest V3 extension loaded in real Chromium; empty state rendered')
        page.locator('[data-view=settings]').click()
        page.locator('#token').fill((ROOT/'.local/bridge-token.txt').read_text().strip())
        page.locator('#connect').click()
        expect(page.locator('#status')).to_contain_text('Bridge connected')
        checks.append('Real loopback bridge health/auth connection from extension origin')
        page.locator('[data-view=create]').click()
        page.locator('#passage').fill(PASSAGE)
        page.locator('#manualQuestion').evaluate('(el)=>el.closest("details").open=true')
        page.locator('#manualQuestion').fill('What supplies energy to cells?')
        page.locator('#manualAnswer').fill('ATP supplies energy for cellular processes.')
        page.locator('#saveManual').click()
        expect(page.locator('#total')).to_have_text('1')
        page.reload(); expect(page.locator('#total')).to_have_text('1')
        checks.append('Manual card saved and persisted after reload')
        page.locator('[data-view=library]').click();page.locator('#search').fill('missing topic')
        expect(page.locator('#list')).to_contain_text('No matching cards')
        page.locator('#search').fill('ATP');expect(page.locator('#list article')).to_have_count(1)
        checks.append('Library search filters cards')
        page.locator('[data-view=study]').click();page.get_by_role('button',name='Reveal answer',exact=True).click()
        expect(page.locator('#quiz blockquote')).to_contain_text('ATP')
        page.get_by_role('button',name='Again',exact=True).click()
        page.get_by_role('button',name='Reveal answer',exact=True).click()
        page.get_by_role('button',name='Got it',exact=True).click()
        expect(page.locator('#due')).to_have_text('0');expect(page.locator('#reviewed')).to_have_text('2')
        checks.append('Study reveal, Again requeue, Got it scheduling and persisted review count')
        page.locator('#theme').click();page.reload()
        expect(page.locator('html')).to_have_attribute('data-theme','dark')
        page.locator('#theme').click();checks.append('Dark theme persists across reload')

        events=[{'type':'attempt','attempt':1},{'type':'delta','text':json.dumps({'cards':CARDS})[:50]},
            {'type':'delta','text':json.dumps({'cards':CARDS})[50:]},
            {'type':'complete','result':{'cards':CARDS},'metrics':{'latency_ms':1234,'input_tokens':300,'output_tokens':200,'estimated_cost_usd':0.00059}}]
        def mock(route):
            route.fulfill(status=200,content_type='application/x-ndjson',body='\n'.join(json.dumps(e) for e in events)+'\n')
        page.route('http://127.0.0.1:8765/generate',mock)
        page.locator('[data-view=create]').click();page.locator('#passage').fill(PASSAGE)
        page.locator('#generate').click();expect(page.locator('#phase')).to_have_text('✓ Schema validated')
        expect(page.locator('#preview article')).to_have_count(2)
        expect(page.locator('#total')).to_have_text('1')
        page.screenshot(path=str(ART/'chromium-validated-preview-fixture.png'),full_page=True)
        page.locator('#saveGenerated').click();expect(page.locator('#total')).to_have_text('3')
        checks.append('MOCK model: delta rendering, schema-validated preview, explicit save of two AI cards')
        with page.expect_download() as download:
            page.locator('#exportJson').click()
        backup=ART/'browser-export.json';download.value.save_as(backup)
        assert len(json.loads(backup.read_text())['cards'])==3
        page.locator('#importFile').set_input_files(backup)
        expect(page.locator('#status')).to_contain_text('0 cards imported')
        with page.expect_download() as download: page.locator('#exportMd').click()
        download.value.save_as(ART/'browser-export.md')
        checks.append('JSON and Markdown downloads; duplicate-safe JSON reimport')
        bad=ART/'invalid-import.json';bad.write_text('{"version":2,"cards":[{"question":2}]}')
        page.locator('#importFile').set_input_files(bad)
        expect(page.locator('#status')).to_contain_text('Import rejected')
        expect(page.locator('#total')).to_have_text('3')
        checks.append('Invalid import rejected atomically without changing saved cards')
        page.locator('#list article button').first.click();page.get_by_role('button',name='Confirm delete').click()
        expect(page.locator('#total')).to_have_text('2');checks.append('Confirmed deletion persists')
        page.locator('[data-view=create]').click()
        events[:]=[{'type':'attempt','attempt':1},{'type':'delta','text':'{}'},
                   {'type':'retry','message':'cards is required'},{'type':'attempt','attempt':2},
                   {'type':'error','message':'Validation failed after one retry: cards is required'}]
        page.locator('#generate').click();expect(page.locator('#status')).to_contain_text('Validation failed after one retry')
        expect(page.locator('#saveGenerated')).to_be_hidden();expect(page.locator('#total')).to_have_text('2')
        checks.append('MOCK model: retry explanation and failed validation cannot be saved')
        events[:]=[{'type':'attempt','attempt':1},{'type':'delta','text':'{'}]
        page.locator('#generate').click();expect(page.locator('#status')).to_contain_text('Stream ended before validation')
        checks.append('Truncated stream rejected')
        page.locator('#passage').fill('short');page.locator('#generate').click()
        expect(page.locator('#status')).to_contain_text('between 20 and 6,000')
        checks.append('Short passage rejected before network call')
        # Simulates the handoff data written by the context-menu handler, not a menu UI click.
        page.evaluate('(capture)=>chrome.storage.session.set({capture})',{'passage':PASSAGE,'url':'https://example.com/lesson','title':'Biology lesson'})
        page.reload();expect(page.locator('#passage')).to_have_value(PASSAGE)
        expect(page.locator('#sourceHint')).to_contain_text('example.com')
        checks.append('Context-menu capture handoff consumed from chrome.storage.session (menu click itself not automated)')
        page.screenshot(path=str(ART/'chromium-create.png'),full_page=True)
        assert not errors,errors
        checks.append('No browser page JavaScript errors')
        (ART/'browser-test-results.json').write_text(json.dumps({'browser':context.browser.version,'checks':checks,'page_errors':errors,'model_responses':'mocked; not live model evidence'},indent=2))
        print('\n'.join('PASS '+c for c in checks))
        context.close()


if __name__=='__main__': main()
