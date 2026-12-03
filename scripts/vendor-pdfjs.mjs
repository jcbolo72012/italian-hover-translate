#!/usr/bin/env node
// Copies the parts of pdfjs-dist the PDF reader needs into src/vendor/pdfjs.
// Run after upgrading pdfjs-dist:  npm run vendor:pdfjs
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const from = dirname(require.resolve('pdfjs-dist/package.json'));
const to = new URL('../src/vendor/pdfjs/', import.meta.url).pathname;
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });

const copy = (a, b = a) => cpSync(join(from, a), join(to, b), { recursive: true });
copy('build/pdf.min.mjs', 'pdf.min.mjs');
copy('build/pdf.worker.min.mjs', 'pdf.worker.min.mjs');
copy('web/pdf_viewer.mjs', 'pdf_viewer.mjs');
copy('web/pdf_viewer.css', 'pdf_viewer.css');
copy('web/images', 'images');
copy('cmaps');
copy('standard_fonts');
// Image decoders only; the QuickJS engine is for PDF scripting, which the reader keeps off.
cpSync(join(from, 'wasm'), join(to, 'wasm'), { recursive: true, filter: (p) => !/quickjs/i.test(p) });
copy('LICENSE');
const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
writeFileSync(join(to, 'VERSION'), version + '\n');
console.log(`pdfjs-dist ${version} → src/vendor/pdfjs`);
