#!/usr/bin/env node
// Static checks before packaging: every file the manifest and pages reference exists,
// versions match, and no test-only settings are the default.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const src = new URL('../src/', import.meta.url).pathname;
const errors = [];
const m = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const refs = new Set([
  m.background.service_worker, ...m.background.scripts,
  ...m.content_scripts.flatMap((c) => c.js),
  m.action.default_popup, m.options_ui.page,
  ...Object.values(m.icons), ...Object.values(m.action.default_icon),
]);
for (const html of ['popup.html', 'options.html', 'welcome.html', 'offscreen.html', 'pdf/viewer.html']) {
  refs.add(html);
  const text = readFileSync(join(src, html), 'utf8');
  const dir = html.includes('/') ? html.slice(0, html.lastIndexOf('/') + 1) : '';
  for (const [, f] of text.matchAll(/(?:src|href)="([^"#:]+)"/g)) refs.add(new URL(f, 'x:/' + dir).pathname.slice(1));
}
for (const f of ['vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/pdfjs/pdf_viewer.mjs', 'vendor/pdfjs/cmaps', 'vendor/pdfjs/standard_fonts', 'vendor/pdfjs/wasm']) refs.add(f);
for (const f of refs) if (!existsSync(join(src, f))) errors.push(`missing file: ${f}`);

if (m.version !== pkg.version) errors.push(`manifest version ${m.version} != package.json ${pkg.version}`);
if (m.description.length > 132) errors.push(`description is ${m.description.length} chars (store max 132)`);
if (m.name.length > 75) errors.push('name longer than 75 chars');

const core = (await import(join(src, 'lib/core.js'))).default;
if (core.DEFAULT_SETTINGS.fastProvider === 'mock' || core.DEFAULT_SETTINGS.aiMode === 'mock') errors.push('mock provider is the default');

if (errors.length) { console.error(errors.map((e) => '✕ ' + e).join('\n')); process.exit(1); }
console.log(`✓ manifest v${m.version}: ${refs.size} referenced files present`);
