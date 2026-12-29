// Injected into web pages with chrome.scripting.executeScript, like the functions in pagefns.js.
// Self-contained: no references to anything outside its own body.

/**
 * The page's main content as Markdown, made by rules only (no model). It reads the page as the browser shows it,
 * so text that is bold or italic only through styling is recognised and hidden parts are left out.
 * → { title, url, markdown, characters, headings, counts, text_kept_percent, missing, left_out }
 */
export function pageToMarkdown() {
  const NEVER = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'HEAD', 'BASE', 'OBJECT', 'EMBED', 'CANVAS', 'DIALOG', 'MAP']);
  const CONTROL = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'DATALIST', 'METER', 'PROGRESS']);
  const MENU = 'nav, [role=navigation], [role=search], [role=menu], [role=menubar], [role=toolbar], [role=tablist], [role=dialog]';
  const FRAME = 'header, footer, aside, [role=banner], [role=contentinfo], [role=complementary]'; // only when the page does not mark its main part
  const MATH = /(^|\s)(katex-display|katex|MathJax|MathJax_Display|MathJax_Preview|mwe-math-element)(\s|$)/;
  const isMath = e => e.localName === 'math' || e.localName === 'mjx-container' || MATH.test(e.getAttribute('class') || '');
  const NOTE = '[role=note], [data-type=note], [data-type=tip], [data-type=warning], [data-type=caution], [data-type=important], .admonition, .callout';
  const CARD = new Set(['block', 'flex', 'grid', 'list-item', 'table', 'flow-root', 'table-row', 'table-cell', 'table-row-group', 'table-header-group', 'table-footer-group', 'table-caption', '-webkit-box']);
  const counts = { headings: 0, links: 0, images: 0, tables: 0, tables_as_html: 0, code_blocks: 0, lists: 0, formulas: 0 };
  const left = { menus: 0, buttons_and_fields: 0, hidden: 0, drawings: 0, embedded_frames: 0, images_without_address: 0, formulas_without_text: 0 };
  const styles = new Map(), css = e => { let s = styles.get(e); if (!s) styles.set(e, s = getComputedStyle(e)); return s; };
  const squash = t => String(t || '').replace(/\s+/g, ' ').trim();
  const kidsOf = e => e.tagName === 'SLOT' && e.assignedNodes().length ? e.assignedNodes() : (e.shadowRoot || e).childNodes;
  const absolute = u => { try { const x = new URL(u, document.baseURI); return /^(https?|mailto|tel|ftp|file):$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
  const address = u => u.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20').replace(/</g, '%3C').replace(/>/g, '%3E');

  // ---- What to convert ----
  const length = e => (e?.innerText || '').length, body = document.body;
  const outer = [...document.querySelectorAll('article, [role=article]')].filter(a => !a.parentElement.closest('article, [role=article]'));
  const main = [...document.querySelectorAll('main, [role=main]')].sort((a, b) => length(b) - length(a))[0];
  let root = main && length(main) > 200 ? main : body, framed = root === body;
  if (outer.length === 1 && length(outer[0]) >= length(root) * 0.5) { root = outer[0]; framed = false; }

  const hidden = e => {
    const s = css(e); if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse') return true;
    if (s.position === 'absolute' && s.overflow !== 'visible') { const r = e.getBoundingClientRect(); if (r.width <= 1.5 || r.height <= 1.5) return true; } // text only for screen readers
    return false;
  };
  /** Why an element is left out, or ''. */
  const skip = e => {
    if (NEVER.has(e.tagName)) return 'never';
    if (e !== root && (e.matches(MENU) || (framed && e.matches(FRAME) && !e.closest('article')))) return 'menus';
    if (CONTROL.has(e.tagName) || e.getAttribute('role') === 'button') return 'buttons_and_fields';
    if (e.tagName !== 'BR' && e.tagName !== 'WBR' && hidden(e)) return 'hidden';
    return '';
  };

  // ---- Text ----
  const hasMath = !!document.querySelector('.katex, mjx-container, .MathJax, .mwe-math-element, script[type^="math/tex"]') || document.getElementsByTagNameNS('*', 'math').length > 0;
  const escape = t => {
    t = t.replace(/\\/g, '\\\\').replace(/([`*[\]])/g, '\\$1').replace(/&(?=#?\w+;)/g, '&amp;').replace(/<(?=[a-z/!?])/gi, '\\<').replace(/~~/g, '\\~\\~')
      .replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, m => m.replace('_', '\\_'));
    return hasMath ? t.replace(/\$/g, '\\$') : t;
  };
  /** Characters that would start a list, heading or quote at the start of a line. */
  const lineStart = t => t.replace(/^(\s*)([#>]|[-+=](?=\s|$|[-=]))/, '$1\\$2').replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
  const codeSpan = t => { const n = Math.max(0, ...(t.match(/`+/g) || []).map(x => x.length)), f = '`'.repeat(n + 1); return /^`|`$|^ .* $/.test(t) ? `${f} ${t} ${f}` : f + t + f; };
  const TAGS = { SUP: 'sup', SUB: 'sub', KBD: 'kbd', MARK: 'mark', U: 'u', INS: 'ins' };
  const WRAP = { b: ['**', 'strong'], i: ['*', 'em'], s: ['~~', 'del'] };
  const word = c => /[\p{L}\p{N}]/u.test(c || '');

  /** Runs of text with the same look → Markdown. A run is { t, marks: 'b,i', href, raw, code }. */
  const write = (runs, cell) => {
    const flat = []; // merge neighbours that look the same, and join their spaces
    for (const r of runs) {
      const p = flat.at(-1); let t = r.t;
      if (!r.raw && !r.code && !r.keep) { if (/^\s/.test(t) && (!p || /\s$/.test(p.t))) t = t.trimStart(); if (!t) continue; }
      if (p && !p.raw && !r.raw && p.marks === r.marks && p.href === r.href && p.code === r.code) p.t += t; else flat.push({ ...r, t });
    }
    const group = (list, i) => { // from mark number i on
      let out = '', at = 0;
      while (at < list.length) {
        const m = list[at].marks.split(',').filter(Boolean)[i]; let to = at + 1;
        while (to < list.length && list[to].marks.split(',').filter(Boolean)[i] === m) to++;
        const part = list.slice(at, to);
        if (!m) out += part.map(r => r.raw ? r.t : r.code ? codeSpan(r.t.replace(/\s+/g, ' ')) : escape(r.t)).join('');
        else {
          const inner = group(part, i + 1), lead = inner.match(/^\s*/)[0], tail = inner.length > lead.length ? inner.match(/\s*$/)[0] : '', core = inner.trim();
          if (!core) out += inner;
          else {
            const before = out.slice(-1) || '', next = list[to]?.t[0], [sign, tag] = WRAP[m] || [null, m];
            // signs next to a letter only work when the text inside starts and ends with a letter
            const risky = (!lead && word(before) && !word(core[0])) || (!tail && word(next) && !word(core.at(-1))) || (!lead && before === '*');
            out += lead + (sign && !risky ? sign + core + sign : `<${tag}>${core}</${tag}>`) + tail;
          }
        }
        at = to;
      }
      return out;
    };
    let out = '', at = 0;
    while (at < flat.length) {
      const href = flat[at].href; let to = at + 1; while (to < flat.length && flat[to].href === href) to++;
      const text = group(flat.slice(at, to), 0), core = text.trim();
      if (href && core) { counts.links++; out += text.match(/^\s*/)[0] + `[${core}](${address(href)})` + text.match(/\s*$/)[0]; } else out += text;
      at = to;
    }
    out = out.replace(/[ \t]+(?=\n)/g, m => m.length > 1 ? '  ' : '').replace(/\n[ \t]+/g, '\n').trim().replace(/^(\s*\n)+|(\n\s*)+$/g, '');
    return cell ? out.replace(/ *\n/g, '<br>').replace(/\|/g, '\\|') : out.split('\n').map(lineStart).join('\n');
  };

  const rootBold = +css(root).fontWeight >= 600;
  const looks = (node, st) => {
    const e = node.parentElement || node.getRootNode().host, s = css(e), m = [...st.tags];
    if (st.strike) m.unshift('s'); if (s.fontStyle !== 'normal' && !st.noItalic) m.unshift('i'); if (+s.fontWeight >= 600 && !st.noBold && !rootBold) m.unshift('b');
    return m.join();
  };
  const isBlock = e => /^(P|DIV|H[1-6]|UL|OL|LI|DL|DT|DD|PRE|BLOCKQUOTE|TABLE|FIGURE|FIGCAPTION|HR|DETAILS|SECTION|ARTICLE|ADDRESS|ASIDE|VIDEO|AUDIO|IFRAME)$/.test(e.tagName) || CARD.has(css(e).display);

  const imageOf = e => {
    const real = u => u && !/^data:image\/(gif|svg\+xml)/i.test(u) ? u : '';
    const set = (e.getAttribute('srcset') || e.dataset.srcset || '').trim().split(/\s+/)[0].replace(/,$/, '');
    const src = real(e.currentSrc) || real(e.getAttribute('src')) || e.dataset.src || e.dataset.original || set || '';
    const r = e.getBoundingClientRect(); if (e.complete && r.width && r.width <= 2 && r.height <= 2) return ''; // a tracking dot
    const url = /^data:/i.test(src) ? '' : absolute(src);
    if (!url) { left.images_without_address++; return ''; }
    counts.images++; const title = squash(e.title);
    return `![${escape(squash(e.alt)).replace(/\n/g, ' ')}](${address(url)}${title ? ` "${title.replace(/["\\]/g, '\\$&')}"` : ''})`;
  };
  /** MathML → TeX, for pages that give the formula but not its TeX source. */
  const SIGNS = { '∫': '\\int ', '∑': '\\sum ', '∏': '\\prod ', '∞': '\\infty ', '≤': '\\le ', '≥': '\\ge ', '≠': '\\ne ', '→': '\\to ', '⇒': '\\Rightarrow ', '∈': '\\in ', '×': '\\times ', '⋅': '\\cdot ', '±': '\\pm ', '−': '-', '∂': '\\partial ', '∇': '\\nabla ', '≈': '\\approx ', '≡': '\\equiv ', '…': '\\dots ', '⋯': '\\cdots ', '′': "'", '″': "''", '{': '\\{', '}': '\\}', '%': '\\%', '#': '\\#', '&': '\\&', '_': '\\_', '$': '\\$', '\u2061': '', '\u2062': '', '\u2063': '', '\u00a0': '\\ ',
    α: '\\alpha ', β: '\\beta ', γ: '\\gamma ', δ: '\\delta ', ε: '\\varepsilon ', ϵ: '\\epsilon ', ζ: '\\zeta ', η: '\\eta ', θ: '\\theta ', κ: '\\kappa ', λ: '\\lambda ', μ: '\\mu ', ν: '\\nu ', ξ: '\\xi ', π: '\\pi ', ρ: '\\rho ', σ: '\\sigma ', τ: '\\tau ', φ: '\\varphi ', ϕ: '\\phi ', χ: '\\chi ', ψ: '\\psi ', ω: '\\omega ', Γ: '\\Gamma ', Δ: '\\Delta ', Θ: '\\Theta ', Λ: '\\Lambda ', Ξ: '\\Xi ', Π: '\\Pi ', Σ: '\\Sigma ', Φ: '\\Phi ', Ψ: '\\Psi ', Ω: '\\Omega ' };
  const ACCENT = { '^': 'hat', '\u02c6': 'hat', '~': 'tilde', '\u02dc': 'tilde', '¯': 'bar', '‾': 'overline', '→': 'vec', '\u20d7': 'vec', '˙': 'dot', '¨': 'ddot', '⏞': 'overbrace' };
  const tex = e => {
    const k = [...e.children], g = i => k[i] ? `{${tex(k[i]).trim()}}` : '{}', sign = t => [...t].map(c => SIGNS[c] ?? c).join(''), t = squash(e.textContent);
    switch (e.localName) {
      case 'mi': return t.length > 1 && /^[a-z]+$/i.test(t) ? (/^(sin|cos|tan|log|ln|exp|lim|max|min|sup|inf|det|dim|ker|gcd|arg|deg)$/.test(t) ? `\\${t} ` : `\\operatorname{${t}}`) : e.getAttribute('mathvariant') === 'normal' && /^[a-z]$/i.test(t) ? `\\mathrm{${t}}` : sign(t);
      case 'mn': case 'mo': case 'ms': return sign(t);
      case 'mtext': return t ? `\\text{${t}}` : '\\ ';
      case 'mspace': return ' ';
      case 'msup': return g(0) + '^' + g(1);
      case 'msub': return g(0) + '_' + g(1);
      case 'msubsup': return g(0) + '_' + g(1) + '^' + g(2);
      case 'mfrac': return `\\frac${g(0)}${g(1)}`;
      case 'msqrt': return `\\sqrt{${k.map(tex).join('')}}`;
      case 'mroot': return `\\sqrt[${tex(k[1]).trim()}]${g(0)}`;
      case 'mover': { const a = ACCENT[squash(k[1]?.textContent)]; return a ? `\\${a}${g(0)}` : `\\overset${g(1)}${g(0)}`; }
      case 'munder': return /^\\?(∑|∏|∫|lim|max|min|sup|inf)$/.test(squash(k[0]?.textContent)) ? `${tex(k[0]).trim()}_${g(1)}` : `\\underset${g(1)}${g(0)}`;
      case 'munderover': return `${tex(k[0]).trim()}_${g(1)}^${g(2)}`;
      case 'mtable': return `\\begin{matrix}${k.map(tex).join(' \\\\ ')}\\end{matrix}`;
      case 'mtr': case 'mlabeledtr': return k.map(tex).join(' & ');
      case 'annotation': case 'annotation-xml': case 'mphantom': return '';
    }
    return k.map(tex).join('');
  };
  const mathOf = e => {
    const source = [...e.getElementsByTagNameNS('*', 'annotation')].find(a => /tex/i.test(a.getAttribute('encoding')))?.textContent || (e.nextElementSibling?.matches('script[type^="math/tex"]') ? null : e.querySelector('script[type^="math/tex"]')?.textContent);
    if (source === null) return { t: '' }; // its source follows in the next element
    const wide = e.matches('.katex-display, .MathJax_Display, mjx-container[display=true]') || e.getAttribute('display') === 'block' || !!e.querySelector('script[type*="mode=display"]') || (!e.matches('.katex') && [...e.getElementsByTagNameNS('*', 'math')].some(m => m.getAttribute('display') === 'block'));
    const inside = x => x?.localName === 'math' ? x : x?.getElementsByTagNameNS('*', 'math')[0];
    const ml = inside(e) || (e.localName === 'mjx-container' && !squash(e.textContent) ? inside(e.previousElementSibling) : null), made = source || (ml && tex(ml)), t = squash(made || e.getAttribute('aria-label') || e.textContent); if (!t) { left.formulas_without_text++; return { t: '' }; }
    const big = wide || ml?.getAttribute('display') === 'block';
    counts.formulas++; return { t: made ? (big ? `$$${t}$$` : `$${t}$`) : escape(t), wide: big };
  };

  // ---- Blocks ----
  const pad = (text, first, rest = ' '.repeat(first.length)) => text.split('\n').map((l, i) => i ? (l ? rest + l : '') : first + l).join('\n');
  const quote = text => text.split('\n').map(l => l ? `> ${l}` : '>').join('\n');
  const plainText = e => { let t = ''; const walk = n => { for (const c of kidsOf(n)) { if (c.nodeType === 3) t += c.data; else if (c.nodeType === 1) { if (c.tagName === 'BR') t += '\n'; else if (!CONTROL.has(c.tagName) && !NEVER.has(c.tagName) && css(c).display !== 'none' && !c.matches('.gutter, .lineno, .linenos, .line-numbers-rows, .linenumber')) { const b = isBlock(c); if (b && t && !t.endsWith('\n')) t += '\n'; walk(c); if (b && !t.endsWith('\n')) t += '\n'; } } } }; walk(e); return t; };
  const codeBlock = e => {
    const near = [e, ...e.querySelectorAll('code'), e.parentElement, e.parentElement?.parentElement].filter(Boolean); let lang = '';
    for (const n of near) { lang = n.dataset?.lang || n.dataset?.language || n.dataset?.codeLanguage || String(n.className?.baseVal ?? n.className).match(/(?:^|\s)(?:language|lang|highlight-source|brush:?)[-\s]([\w+#.-]+)/i)?.[1] || ''; if (lang) break; }
    const t = plainText(e).replace(/\u00a0/g, ' ').replace(/^\n+|\s+$/g, ''); if (!t) return '';
    counts.code_blocks++; const f = '`'.repeat(Math.max(3, ...(t.match(/`+/g) || []).map(x => x.length + 1)));
    return `${f}${/^(none|plain|plaintext|text)$/i.test(lang) ? '' : lang}\n${t}\n${f}`;
  };
  const listBlock = (e, st) => {
    counts.lists++; const items = [], ordered = e.tagName === 'OL', step = e.reversed ? -1 : 1;
    let n = ordered ? (e.hasAttribute('start') ? e.start : e.reversed ? [...e.children].filter(c => c.tagName === 'LI').length : 1) : 0;
    for (const c of kidsOf(e)) {
      if (c.nodeType !== 1 || leaveOut(c)) continue;
      if (c.tagName !== 'LI') { const t = blocks(c, st, true); if (t.length) { if (items.length) items[items.length - 1].parts.push(...t); else items.push({ sign: '- ', parts: t }); } continue; }
      if (ordered && c.hasAttribute('value')) n = c.value;
      const box = c.querySelector('input[type=checkbox]'), own = box && box.closest('li') === c, parts = blocks(c, st);
      items.push({ sign: ordered ? `${n}. ` : '- ', parts: own ? [`[${box.checked ? 'x' : ' '}] ${parts[0] || ''}`, ...parts.slice(1)] : parts }); n += step;
    }
    const isList = t => /^(- |\d+\. )/.test(t), tight = items.every(i => i.parts.slice(1).every(isList));
    return items.map(i => pad(i.parts.reduce((a, p) => a ? a + (tight ? '\n' : '\n\n') + p : p, ''), i.sign)).join(tight ? '\n' : '\n\n');
  };
  const HTML = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'CAPTION', 'P', 'UL', 'OL', 'LI', 'BR', 'STRONG', 'B', 'EM', 'I', 'CODE', 'PRE', 'SUP', 'SUB', 'DEL', 'S', 'A', 'BLOCKQUOTE', 'DL', 'DT', 'DD', 'KBD', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), attr = t => esc(t).replace(/"/g, '&quot;');
  const html = (e, pre) => {
    if (isMath(e)) { const m = mathOf(e); return esc(m.t); }
    let inner = '';
    for (const c of kidsOf(e)) { if (c.nodeType === 3) inner += esc(pre ? c.data : c.data.replace(/\s+/g, ' ')); else if (c.nodeType === 1 && !leaveOut(c)) inner += html(c, pre || c.tagName === 'PRE'); }
    const tag = e.tagName.toLowerCase();
    if (e.tagName === 'IMG') { const m = imageOf(e).match(/\]\((\S+?)[ )]/); return m ? `<img src="${attr(m[1])}" alt="${attr(squash(e.alt))}">` : ''; }
    if (e.tagName === 'BR') return '<br>';
    if (!HTML.has(e.tagName)) { const s = css(e), look = !pre && e.children.length === 0 && inner.trim() && +s.fontWeight >= 600 && +css(e.parentElement).fontWeight < 600; return look ? `<strong>${inner}</strong>` : isBlock(e) && inner.trim() && e.nextElementSibling ? `${inner}<br>` : inner; }
    let a = ''; for (const k of ['colspan', 'rowspan', 'scope', 'start']) if (e.hasAttribute(k) && !(k.endsWith('span') && e.getAttribute(k) === '1')) a += ` ${k}="${attr(e.getAttribute(k))}"`;
    if (e.tagName === 'A') { const h = absolute(e.getAttribute('href') || ''); if (!h || !e.hasAttribute('href')) return inner; counts.links++; a = ` href="${attr(h)}"`; }
    const side = css(e).textAlign.replace('-webkit-', ''); if (e.tagName === 'TD' && /^(right|center)$/.test(side)) a += ` align="${side}"`;
    const line = /^(TABLE|THEAD|TBODY|TFOOT|TR)$/.test(e.tagName);
    return `<${tag}${a}>${line ? '\n' + inner.trim().replace(/> +</g, '><') : pre ? inner.replace(/\n(?=\n)/g, '\n&#10;') : inner.trim()}${line && !inner.trim().endsWith('\n') ? '\n' : ''}</${tag}>${line ? '\n' : ''}`;
  };
  const tableBlock = (e, st) => {
    const rows = [...e.rows].filter(r => !leaveOut(r)), cells = rows.map(r => [...r.cells].filter(c => !hidden(c))), wide = Math.max(0, ...cells.map(r => r.length));
    if (!wide) return [];
    const layout = /^(presentation|none)$/.test(e.getAttribute('role') || '') || (!e.querySelector('th, caption, thead') && (e.querySelector('table, h1, h2, h3') || wide === 1));
    if (layout) return cells.flat().flatMap(c => blocks(c, st));
    const title = e.caption && !hidden(e.caption) ? [`**${write(inline(e.caption, { ...st, noBold: true }))}**`] : [];
    const hard = cells.flat().some(c => c.colSpan > 1 || c.rowSpan > 1 || c.querySelector('ul, ol, pre, table, blockquote, dl, h1, h2, h3, h4, h5, h6')) || cells.some(r => r.length !== wide);
    counts.tables++;
    if (hard) { counts.tables_as_html++; return [html(e).replace(/\n{2,}/g, '\n').trim()]; }
    const head = cells[0].every(c => c.tagName === 'TH') || !!cells[0][0].closest('thead') ? cells[0] : null, rest = head ? cells.slice(1) : cells;
    const text = c => { const p = []; let run = []; const go = n => { for (const k of kidsOf(n)) { if (k.nodeType === 1 && !leaveOut(k, true) && isBlock(k) && !isMath(k)) { if (run.length) p.push(run); run = []; go(k); if (run.length) p.push(run); run = []; } else run.push(...inlineNode(k, { ...st, noBold: c.tagName === 'TH' || st.noBold })); } }; go(c); if (run.length) p.push(run); return p.map(r => write(r, true)).filter(Boolean).join('<br>') || ' '; };
    const align = (rest[0] || cells[0]).map(c => ({ right: '---:', end: '---:', center: ':---:' }[css(c).textAlign.replace('-webkit-', '')] || '---')), row = r => `| ${r.join(' | ')} |`;
    return [...title, [row(head ? head.map(text) : Array(wide).fill(' ')), row(align), ...rest.map(r => row(r.map(text)))].join('\n')];
  };

  /** Leave an element out, and count how much text that was. `quiet` only asks. */
  function leaveOut(e, quiet) { const why = skip(e); if (why && why !== 'never' && !quiet && !isMath(e)) left[why] += (why === 'hidden' ? e.textContent : e.innerText || '').replace(/\s+/g, '').length; return !!why && !isMath(e); }

  /** One node inside a paragraph → runs. */
  function inlineNode(n, st) {
    if (n.nodeType === 3) {
      if (!n.data) return [];
      const e = n.parentElement || n.getRootNode().host, keep = /^(pre|break-spaces)/.test(css(e).whiteSpace), marks = looks(n, st);
      if (st.code) return [{ t: n.data, marks: '', href: st.href, code: true }];
      if (!keep) return [{ t: n.data.replace(/[ \t\r\n\f]+/g, ' '), marks, href: st.href }];
      return n.data.split('\n').flatMap((t, i) => [...(i ? [{ t: '  \n', raw: true, marks, href: st.href }] : []), ...(t ? [{ t, keep: true, marks, href: st.href }] : [])]);
    }
    if (n.nodeType !== 1) return [];
    const raw = t => t ? [{ t, raw: true, marks: '', href: st.href }] : [];
    if (n.matches('script[type^="math/tex"]')) { counts.formulas++; const t = squash(n.textContent); return raw(/mode=display/.test(n.type) ? `$$${t}$$` : `$${t}$`); }
    if (isMath(n)) return raw(mathOf(n).t);
    if (n.tagName === 'INPUT' && n.type === 'checkbox' && !n.closest('li') && !hidden(n) && +css(n).opacity > 0) return raw(n.checked ? '[x] ' : '[ ] ');
    if (leaveOut(n)) return [];
    switch (n.tagName) {
      case 'BR': return raw('  \n');
      case 'WBR': return [];
      case 'IMG': return raw(imageOf(n));
      case 'svg': case 'SVG': { const name = squash(n.getAttribute('aria-label') || n.querySelector('title')?.textContent), r = n.getBoundingClientRect(); if (r.width >= 60 && r.height >= 60) left.drawings++; return name && r.width >= 60 ? [{ t: `(drawing: ${name})`, marks: '', href: st.href }] : []; }
      case 'IFRAME': case 'VIDEO': case 'AUDIO': return raw(media(n));
      case 'RT': return [{ t: `(${squash(n.textContent)})`, marks: '', href: st.href }];
      case 'RP': return [];
      case 'Q': return [{ t: '“', marks: '', href: st.href }, ...inline(n, st), { t: '”', marks: '', href: st.href }];
      case 'CODE': case 'SAMP': case 'TT': return [...inline(n, { ...st, code: true })];
      case 'S': case 'DEL': case 'STRIKE': return inline(n, { ...st, strike: true });
      case 'A': {
        const h = n.hasAttribute('href') ? absolute(n.getAttribute('href')) : '', t = squash(n.textContent);
        if (n.closest('h1, h2, h3, h4, h5, h6') && /^[#¶§]?$/.test(t) && !n.querySelector('img')) return []; // a heading's link to itself
        const own = h.includes('#') && h.split('#')[0] === location.href.split('#')[0] && n.closest('h1, h2, h3, h4, h5, h6, [role=heading]'); // the heading links to itself
        return inline(n, { ...st, href: own ? '' : h || st.href });
      }
    }
    return inline(n, TAGS[n.tagName] ? { ...st, tags: [...st.tags, TAGS[n.tagName]] } : st);
  }
  function inline(e, st) { return [...kidsOf(e)].flatMap(c => inlineNode(c, st)); }
  function media(e) {
    const r = e.getBoundingClientRect(), src = absolute(e.currentSrc || e.getAttribute('src') || e.querySelector('source')?.getAttribute('src') || '');
    if (e.tagName === 'IFRAME') { if (r.width < 50 || r.height < 50) return ''; left.embedded_frames++; }
    return src ? `[${{ IFRAME: 'Embedded page', VIDEO: 'Video', AUDIO: 'Audio' }[e.tagName]}${squash(e.title || e.getAttribute('aria-label')) ? `: ${escape(squash(e.title || e.getAttribute('aria-label')))}` : ''}](${address(src)})` : '';
  }
  /** An element's content → a list of Markdown blocks. `self`: the element itself, not only what is in it. */
  function blocks(e, st, self) {
    const out = []; let run = [];
    const flush = () => { const t = write(run, false); run = []; if (t) out.push(t); };
    const one = n => {
      if (n.nodeType !== 1 || n.matches('script[type^="math/tex"]')) { run.push(...inlineNode(n, st)); return; }
      if (isMath(n)) { const m = mathOf(n); if (m.wide) { flush(); if (m.t) out.push(m.t); } else if (m.t) run.push({ t: m.t, raw: true, marks: '', href: st.href }); return; }
      if (skip(n)) { if (n.tagName === 'INPUT') run.push(...inlineNode(n, st)); else leaveOut(n); return; }
      const display = css(n).display;
      if (display === 'contents' || n.tagName === 'SLOT') { for (const c of kidsOf(n)) one(c); return; }
      if (!isBlock(n) || /^(IMG|BR|SVG)$/i.test(n.tagName)) { // text, unless something in it is a block of its own
        const holds = !/^(IMG|BR|SVG|CODE)$/i.test(n.tagName) && [...n.querySelectorAll('p, div, ul, ol, table, pre, h1, h2, h3, h4, h5, h6, figure, blockquote, section')].some(c => isBlock(c) && !hidden(c));
        if (!holds) { run.push(...inlineNode(n, st)); return; }
      }
      flush(); out.push(...block(n, st).filter(Boolean));
    };
    if (self) one(e); else for (const n of kidsOf(e)) one(n);
    flush(); return out;
  }
  function block(e, st) {
    const tag = e.tagName, level = /^H[1-6]$/.test(tag) ? +tag[1] : e.getAttribute('role') === 'heading' ? Math.min(6, +e.getAttribute('aria-level') || 2) : 0;
    if (level) {
      const t = write(inline(e, { ...st, noBold: true, noItalic: true }), false).replace(/\s*\n\s*/g, ' ').replace(/^\\(?=[#>+-])/, '').replace(/(#+)$/, '\\$1'); if (!t) return [];
      if (st.figure) return [`*${t.replace(/(^|[^\\])\*/g, '$1')}*`]; // a caption written as a heading
      counts.headings++; return [`${'#'.repeat(level)} ${t}`];
    }
    const whole = css(e);
    if (tag === 'PRE' || (tag === 'CODE' && /^pre/.test(whole.whiteSpace))) return [codeBlock(e)];
    if (tag === 'HR') return ['---'];
    if (tag === 'UL' || tag === 'OL' || tag === 'MENU') return [listBlock(e, st)];
    if (tag === 'LI') return [pad(blocks(e, st).join('\n\n'), '- ')];
    if (tag === 'TABLE') return tableBlock(e, st);
    if (tag === 'DL') { const out = []; const go = n => { for (const c of n.children) { if (leaveOut(c)) continue; if (c.tagName === 'DT') out.push(`- **${write(inline(c, { ...st, noBold: true }), false)}**`); else if (c.tagName === 'DD') out.push(pad(blocks(c, st).join('\n\n'), '  - ', '    ')); else go(c); } }; go(e); counts.lists++; return [out.join('\n')]; }
    if (tag === 'BLOCKQUOTE' || tag === 'ASIDE' || e.matches(NOTE)) { const t = blocks(e, st).join('\n\n'); return t ? [quote(t)] : []; }
    if (tag === 'FIGURE') return blocks(e, { ...st, figure: true });
    if (tag === 'FIGCAPTION') { const t = write(inline(e, { ...st, noItalic: true }), false).replace(/\s*\n\s*/g, ' '); return t ? [/\*/.test(t.replace(/\\\*/g, '').replace(/\*\*/g, '')) ? t : `*${t}*`] : []; }
    if (tag === 'DETAILS') { const s = e.querySelector(':scope > summary'), inside = [...kidsOf(e)].filter(c => c !== s).flatMap(c => blocks(c, st, true)); return ['<details>\n<summary>' + esc(squash(s?.textContent || 'Details')) + '</summary>', ...inside, '</details>']; }
    if (/^(VIDEO|AUDIO|IFRAME)$/.test(tag)) return [media(e)];
    if (tag === 'A' && e.hasAttribute('href')) return blocks(e, { ...st, href: absolute(e.getAttribute('href')) || st.href }); // a link around whole blocks
    return blocks(e, /^(S|DEL|STRIKE)$/.test(tag) ? { ...st, strike: true } : st);
  }

  const start = { tags: [], href: '', strike: false, code: false, noBold: false, noItalic: false, figure: false };
  let content = blocks(root, start).join('\n\n'); const title = squash(document.title);
  if (!/^#\s/m.test(content) && title) content = `# ${escape(title)}\n\n${content}`;
  const markdown = `---\ntitle: ${JSON.stringify(title)}\nsource: ${location.href}\nsaved: ${new Date().toISOString().slice(0, 10)}\n---\n\n${content}\n`;

  // ---- Check: is every visible piece of text on the page also in the file? ----
  const bare = t => t.replace(/[^\p{L}\p{N}]+/gu, ''), decode = t => t.replace(/&(amp|lt|gt|quot|#10);/g, (m, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#10': '' }[k]));
  const shown = content.replace(/\]\((?:[^()\s]*)(?: "[^"]*")?\)/g, ']'), whole = bare(decode(shown)), all = bare(decode(shown.replace(/(?<!\\)<\/?[a-z][^>\n]*>/gi, '')));
  let total = 0, kept = 0, cursor = 0; const missing = [];
  const look = n => {
    for (const c of kidsOf(n)) {
      if (c.nodeType === 3) {
        const t = bare(c.data); if (!t) continue; total += t.length; let at = all.indexOf(t, cursor); if (at < 0) at = all.indexOf(t);
        if (at >= 0) { kept += t.length; cursor = at + t.length; } else if (whole.includes(t)) kept += t.length; else if (missing.length < 5) missing.push(squash(c.data).slice(0, 80));
      } else if (c.nodeType === 1 && !isMath(c) && !/^(svg|SVG|IFRAME|VIDEO|AUDIO)$/.test(c.tagName) && !c.matches('.gutter, .lineno, .linenos, .line-numbers-rows, .linenumber') && !skip(c)) look(c);
    }
  };
  look(root);
  return { title, url: location.href, markdown, characters: markdown.length, headings: [...content.matchAll(/^(#{1,6}) (.+)$/gm)].map(m => `${m[1]} ${m[2].slice(0, 120)}`),
    counts, text_kept_percent: total ? Math.floor(kept / total * 1000) / 10 : 100, missing, left_out: Object.fromEntries(Object.entries(left).filter(([, v]) => v)) };
}
