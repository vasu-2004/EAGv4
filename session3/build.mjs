// Bundles the extension into dist/. Usage: node build.mjs [--watch]
import * as esbuild from 'esbuild';
import { cp, mkdir, rm, copyFile } from 'node:fs/promises';

const out = 'dist';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const common = { bundle: true, format: 'esm', target: 'chrome120', platform: 'browser', outdir: out, outbase: 'src', logLevel: 'info', legalComments: 'none', minify: process.argv.includes('--minify'), sourcemap: false, define: { 'process.env.NODE_ENV': '"production"' } };
// Pages share code through split chunks; the service worker is bundled on its own.
await esbuild.build({ ...common, entryPoints: ['src/app/app.js', 'src/popup/popup.js', 'src/sidepanel/panel.js', 'src/offscreen/offscreen.js'], splitting: true, chunkNames: 'chunks/[name]-[hash]' });
await esbuild.build({ ...common, entryPoints: ['src/background.js'] });
await esbuild.build({ ...common, format: 'iife', entryPoints: ['src/sandbox/sandbox.js'] }); // a sandboxed page cannot load modules
for (const dir of ['app', 'popup', 'sidepanel', 'offscreen', 'sandbox']) await cp(`src/${dir}`, `${out}/${dir}`, { recursive: true, filter: f => !f.endsWith('.js') });
await mkdir(`${out}/shared`, { recursive: true });
await copyFile('src/shared/base.css', `${out}/shared/base.css`);
await cp('static', out, { recursive: true });
await copyFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', `${out}/pdf.worker.min.mjs`);
console.log('Built to dist/');
