import json
import unittest
from types import SimpleNamespace as NS
from bridge.engine import generate, validate_reply
from fastapi.testclient import TestClient
from bridge.server import app

PASSAGE = 'A stack follows last-in, first-out order. A queue follows first-in, first-out order.'
GOOD = {'cards':[{'question':'How does a stack work?', 'answer':'Last-in, first-out.', 'evidence':'A stack follows last-in, first-out order.', 'subject':'Computing','tags':['stack']}]}


def chunks(raw):
    for text in [raw[:20],raw[20:]]:
        yield NS(text=text, usage_metadata=NS(prompt_token_count=100,candidates_token_count=50,thoughts_token_count=0), candidates=[])


class PipelineTests(unittest.TestCase):
    def test_stream_and_usage(self):
        events=list(generate(PASSAGE,1,stream_fn=lambda *_:chunks(json.dumps(GOOD))))
        self.assertEqual([e['type'] for e in events],['attempt','delta','delta','complete'])
        self.assertEqual(events[-1]['metrics']['input_tokens'],100)

    def test_retry_includes_actual_error(self):
        calls=[]
        def provider(model, contents):
            calls.append(list(contents))
            return chunks('not json' if len(calls)==1 else json.dumps(GOOD))
        events=list(generate(PASSAGE,1,stream_fn=provider))
        self.assertEqual(len(calls),2)
        retry=next(e for e in events if e['type']=='retry')
        self.assertIn(retry['message'], calls[1][-1].parts[0].text)
        self.assertEqual(events[-1]['type'],'complete')
        self.assertEqual(events[-1]['metrics']['input_tokens'],200)

    def test_stops_after_one_retry(self):
        events=list(generate(PASSAGE,1,stream_fn=lambda *_:chunks('{}')))
        self.assertEqual(sum(e['type']=='attempt' for e in events),2)
        self.assertEqual(events[-1]['type'],'error')

    def test_schema_and_grounding(self):
        for mutate in [lambda c:c.update(answer=42),lambda c:c.update(evidence='invented'),lambda c:c.update(extra=True),lambda c:c.update(question=' ' * 6)]:
            value=json.loads(json.dumps(GOOD)); mutate(value['cards'][0])
            with self.assertRaises(ValueError): validate_reply(json.dumps(value),PASSAGE,1)

    def test_count_and_duplicates(self):
        with self.assertRaises(ValueError): validate_reply(json.dumps(GOOD),PASSAGE,2)
        with self.assertRaises(ValueError): validate_reply(json.dumps({'cards':GOOD['cards']*2}),PASSAGE,2)

    def test_transport_not_retried(self):
        def fail(*_): raise RuntimeError('offline')
        events=list(generate(PASSAGE,1,stream_fn=fail))
        self.assertEqual(sum(e['type']=='attempt' for e in events),1)
        self.assertEqual(events[-1]['type'],'error')

    def test_input_limits(self):
        for args in [('short',1,'gemini-2.5-flash'),(PASSAGE,4,'gemini-2.5-flash'),(PASSAGE,1,'unknown')]:
            with self.assertRaises(ValueError): list(generate(*args))

    def test_bridge_boundary(self):
        c=TestClient(app)
        self.assertEqual(c.get('/health').status_code,200)
        self.assertEqual(c.get('/health',headers={'Origin':'chrome-extension://'+'a'*32,'X-Recall-Client':'recall-extension'}).status_code,200)
        self.assertEqual(c.get('/health',headers={'Origin':'https://evil.example'}).status_code,403)
        self.assertEqual(c.post('/generate',json={'passage':PASSAGE}).status_code,403)
        self.assertEqual(c.post('/generate',json={'passage':PASSAGE},headers={'Origin':'chrome-extension://'+'a'*32}).status_code,403)
        self.assertEqual(c.get('/health',headers={'Host':'evil.example'}).status_code,403)
        self.assertEqual(c.post('/generate',json={'passage':'short'},headers={'Origin':'chrome-extension://'+'a'*32,'X-Recall-Client':'recall-extension'}).status_code,422)


if __name__=='__main__': unittest.main()
