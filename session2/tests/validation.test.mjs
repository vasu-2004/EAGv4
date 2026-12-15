import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {validate, validateCards, readEvents} from '../extension/validation.js';
const schema = JSON.parse(readFileSync(new URL('../extension/schema.json',import.meta.url)));
const card = {question:'What is ATP?',answer:'Cellular energy.',evidence:'ATP supplies energy.',subject:'Biology',tags:['ATP']};
test('strict schema rejects unknown and mistyped fields', () => {
  assert.doesNotThrow(()=>validate({cards:[card]},schema));
  assert.throws(()=>validate({cards:[{...card,answer:3}]},schema));
  assert.throws(()=>validate({cards:[card],surprise:true},schema));
});
test('grounding and card count checked independently',()=>{
  assert.throws(()=>validateCards({cards:[card]},schema,'Unrelated passage',1));
  assert.throws(()=>validateCards({cards:[card]},schema,card.evidence,2));
});
test('NDJSON survives split UTF-8 and incomplete network chunks',async()=>{
  const bytes=new TextEncoder().encode('{"type":"delta","text":"é🧠"}\n{"type":"complete"}');
  const stream=new ReadableStream({start(c){for(const b of bytes)c.enqueue(new Uint8Array([b]));c.close();}});
  const events=[]; await readEvents(new Response(stream),e=>events.push(e));
  assert.equal(events[0].text,'é🧠');assert.equal(events[1].type,'complete');
});
test('source fragment uses exact evidence and rejects executable URL schemes',()=>{
  const context = vm.createContext({URL});
  vm.runInContext(readFileSync(new URL('../extension/core.js',import.meta.url),'utf8'), context);
  assert.throws(()=>context.sourceLink('javascript:alert(1)','text'));
  const href=context.sourceLink('https://example.org/lesson#section','ATP supplies energy.');
  assert.equal(href,'https://example.org/lesson#section:~:text=ATP%20supplies%20energy.');
});
