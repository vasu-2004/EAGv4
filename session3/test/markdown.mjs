// The page-to-Markdown converter in a real Chromium: one check per kind of formatting, with the exact expected text.
// Run: node test/markdown.mjs
import { createRequire } from 'node:module';
import { marked } from 'marked';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pageToMarkdown } from '../src/shared/page-markdown.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = await mkdtemp(path.join(os.tmpdir(), 'toolnest-md-')), browser = await chromium.launchPersistentContext(dir, { headless: true, channel: 'chromium' }), page = await browser.newPage(); let failed = 0, passed = 0;
await page.route('http://md.test/**', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html })); let html = '';
const convert = async body => { html = `<!doctype html><title>Test page</title><meta charset=utf-8><style>.b{font-weight:700}.i{font-style:italic}.gone{display:none}.sr{position:absolute;width:1px;height:1px;overflow:hidden}</style><body>${body}`; await page.goto('http://md.test/docs/page.html'); return page.evaluate(pageToMarkdown); };
const text = r => r.markdown.replace(/^---[\s\S]*?---\n\n/, '').replace(/^# Test page\n\n/, '').trimEnd();
async function is(name, body, want, more) {
  const r = await convert(body), again = await page.evaluate(pageToMarkdown), got = text(r), bad = again.markdown !== r.markdown ? 'a second run gives something else' : got !== want ? `got:\n${got}\nwanted:\n${want}` : r.text_kept_percent < 100 ? `only ${r.text_kept_percent}% kept, missing ${JSON.stringify(r.missing)}` : more?.(r);
  if (bad) { failed++; console.log(`✗ ${name}\n${bad}\n`); } else passed++;
}
const U = 'http://md.test/docs/';
await is('headings', '<h1>One</h1><h3>Three <a href="#x">#</a></h3><div role=heading aria-level=4>Four</div>', '# One\n\n### Three\n\n#### Four');
await is('emphasis from tags', '<p>a <b>bold</b>, <em>italic</em>, <strong><i>both</i></strong> and <del>gone</del></p>', 'a **bold**, *italic*, ***both*** and ~~gone~~', r => marked.parse(text(r)).includes('<em><strong>both') || marked.parse(text(r)).includes('<strong><em>both') ? '' : 'both not rendered');
await is('emphasis from styling', '<p>x <span class=b>bold</span> <span class=i>it</span> y</p>', 'x **bold** *it* y');
await is('emphasis inside a word, and spaces inside tags', '<p>un<b>believ</b>able<b> (x) </b>z<b>(q)</b>w</p>', 'un**believ**able **(x)** z<strong>(q)</strong>w');
await is('sup, sub, kbd', '<p>H<sub>2</sub>O x<sup>2</sup> <kbd>Ctrl</kbd></p>', 'H<sub>2</sub>O x<sup>2</sup> <kbd>Ctrl</kbd>');
await is('links', '<p><a href="../a b(1).html">go <b>now</b></a> <a href="javascript:x()">js</a> <a href="https://x.org/">X</a></p>', '[go **now**](http://md.test/a%20b%281%29.html) js [X](https://x.org/)');
await is('special characters stay text', '<p>1. not a list</p><p># not * a [heading] &lt;b&gt; _x_ a_b `c` &amp;amp; C:\\d</p><p>- dash</p>', '1\\. not a list\n\n\\# not \\* a \\[heading\\] \\<b> \\_x\\_ a_b \\`c\\` &amp;amp; C:\\\\d\n\n\\- dash');
await is('line breaks and pre-wrap', '<p>a<br>b</p><p style="white-space:pre-wrap">c\nd</p>', 'a  \nb\n\nc  \nd');
await is('nested lists', '<ul><li>a<ul><li>b</li><li>c<ol start=3><li>d</li><li>e</li></ol></li></ul></li><li>f</li></ul>', '- a\n  - b\n  - c\n    3. d\n    4. e\n- f');
await is('list with paragraphs and code', '<ol><li><p>a</p><p>b</p><pre>x\n  y</pre></li><li>c</li></ol>', '1. a\n\n   b\n\n   ```\n   x\n     y\n   ```\n\n2. c');
await is('checkboxes', '<ul><li><input type=checkbox checked> done</li><li><label><input type=checkbox> open</label></li></ul>', '- [x] done\n- [ ] open');
await is('definition list', '<dl><dt>Term</dt><dd>Meaning</dd></dl>', '- **Term**\n  - Meaning');
await is('quote', '<blockquote><p>a</p><p>b</p></blockquote>', '> a\n>\n> b');
await is('code', '<p>use <code>a `b` *c*</code></p><pre><code class="language-js">if (a &lt; b) {\n\n\n  ``` }\n</code></pre>', 'use ``a `b` *c*``\n\n````js\nif (a < b) {\n\n\n  ``` }\n````');
await is('code drawn as lines, with a copy button and line numbers', '<div class="highlight-source-python"><pre><button>Copy</button><div><span class=lineno>1</span>a = 1</div><div><span class=lineno>2</span>b</div></pre></div>', '```python\na = 1\nb\n```');
await is('simple table', '<table><caption>T</caption><tr><th>A</th><th>B|C</th></tr><tr><td>1<br>2</td><td align=right><b>3</b></td></tr></table>', '**T**\n\n| A | B\\|C |\n| --- | ---: |\n| 1<br>2 | **3** |');
await is('table without a heading row', '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>', '|   |   |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |');
await is('merged table', '<table><tr><th colspan=2>A</th></tr><tr><td>1 &lt; 2</td><td><ul><li>x</li></ul></td></tr></table>', '<table>\n<tbody>\n<tr>\n<th colspan="2">A</th>\n</tr>\n<tr>\n<td>1 &lt; 2</td><td><ul><li>x</li></ul></td>\n</tr>\n</tbody>\n</table>', r => r.counts.tables_as_html === 1 && (marked.parse(text(r)).match(/<td>/g) || []).length === 2 ? '' : 'html table');
await is('figure with caption', '<figure><img src="../i.png" alt="A chart"><figcaption>Figure 1. Sales</figcaption></figure><figure><img data-src="/l.png" src="data:image/gif;base64,R0"><h6>Figure 2. Later</h6></figure>', '![A chart](http://md.test/i.png)\n\n*Figure 1. Sales*\n\n![](http://md.test/l.png)\n\n*Figure 2. Later*');
await is('image in a link', '<p><a href="/z"><img src="/i.png" alt=I></a></p>', '[![I](http://md.test/i.png)](http://md.test/z)');
await is('footnotes', `<p>Text<sup><a href="#fn1">1</a></sup></p><ol><li id=fn1>Note <a href="#r1">↩</a></li></ol>`, `Text[<sup>1</sup>](${U}page.html#fn1)\n\n1. Note [↩](${U}page.html#r1)`);
await is('maths', '<p>So <span class=katex><span class=katex-mathml><math><semantics><mi>x</mi><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span aria-hidden=true>x2</span></span> costs $5</p><math display=block><semantics><mi>y</mi><annotation encoding="application/x-tex">\\frac{a}{b}</annotation></semantics></math>', 'So $x^2$ costs \\$5\n\n$$\\frac{a}{b}$$');
await is('maths without TeX', '<p><math><mrow><msubsup><mo>∫</mo><mn>0</mn><mi>∞</mi></msubsup><mfrac><mi>x</mi><msup><mi>e</mi><mn>2</mn></msup></mfrac><mi>sin</mi><mi>π</mi><mo>≤</mo><mover><mi>f</mi><mo>^</mo></mover></mrow></math></p>', '${\\int}_{0}^{\\infty}\\frac{x}{{e}^{2}}\\sin \\pi \\le \\hat{f}$'.replace(/^/, '$').replace(/^\$\$/, '$'));
await is('maths drawn as a picture beside the hidden original', '<p>a <span style="display:none"><math><mi>x</mi></math></span><mjx-container><mjx-lazy></mjx-lazy></mjx-container> b</p>', 'a $x$ b');
await is('collapsible section', '<details open><summary>More</summary><p>Inside</p></details>', '<details>\n<summary>More</summary>\n\nInside\n\n</details>');
await is('rule, video, frame', '<p>a</p><hr><video src="/v.mp4" title=Clip></video><iframe src="/f.html" title=Map width=300 height=200></iframe>', `a\n\n---\n\n[Video: Clip](http://md.test/v.mp4)\n\n[Embedded page: Map](http://md.test/f.html)`);
await is('menus, buttons and hidden parts are left out', '<nav><a href=/x>Menu</a></nav><header>Top</header><main><p>' + 'Real text. '.repeat(30).trim() + '</p><p class=gone>secret</p><span class=sr>reader only</span><button>Buy</button><script>var a</script></main><footer>Foot</footer>', 'Real text. '.repeat(30).trim(), r => r.left_out.hidden && r.left_out.buttons_and_fields ? '' : JSON.stringify(r.left_out));
await is('plain boxes become paragraphs', '<div><div>one</div><div><span>two</span> <a href=/t><div>three</div></a></div>four</div>', 'one\n\ntwo\n\n[three](http://md.test/t)\n\nfour');
await is('several articles are all kept', '<main><article><h2>A</h2><p>' + 'x '.repeat(150) + '</p></article><article><h2>B</h2><p>y</p></article></main>', '## A\n\n' + 'x '.repeat(150).trim() + '\n\n## B\n\ny');
await is('other scripts', '<p>नमस्ते <b>दुनिया</b> 日本<b>語</b>です</p>', 'नमस्ते **दुनिया** 日本**語**です');
await is('shadow DOM', '<x-a><template shadowrootmode=open><p>in shadow <slot></slot></p></template>light</x-a>', 'in shadow light');
{ const long = Array.from({ length: 900 }, (_, i) => `<h2>Part ${i}</h2><p>Sentence ${i} has <b>some</b> words, <a href="/p${i}">a link</a> and <i>more</i> text that makes this page long enough to count. ${'filler '.repeat(20)}</p>`).join(''), t = Date.now(), r = await convert(long);
  if (r.text_kept_percent === 100 && r.characters > 200000 && r.headings.length === 901 && r.markdown.includes('Sentence 899 has')) { passed++; console.log(`long page: ${r.characters} characters, ${Date.now() - t} ms`); } else { failed++; console.log('✗ long page', r.characters, r.text_kept_percent, r.headings.length); } }
{ const r = await convert('<p>kept</p>'); await page.evaluate(() => { document.body.innerHTML = ''; }); if (!/^---\ntitle: "Test page"\nsource: http:\/\/md\.test\/docs\/page\.html\nsaved: \d{4}-\d\d-\d\d\n---\n\n# Test page\n\nkept\n$/.test(r.markdown)) { failed++; console.log('✗ front matter\n' + r.markdown); } else passed++; }
await browser.close(); console.log(`markdown: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
