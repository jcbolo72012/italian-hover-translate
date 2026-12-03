/*
 * Hover Translate PDF reader: PDF.js renders each page with a transparent text layer
 * on top, and the regular hover script (content.js, loaded by viewer.html) works on it.
 *
 *   viewer.html?file=<url>   open a PDF from the web (or file:// if allowed)
 *   viewer.html              pick or drop a local file
 */
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { EventBus, PDFLinkService, PDFViewer } from '../vendor/pdfjs/pdf_viewer.mjs';

const $ = (id) => document.getElementById(id);
const VENDOR = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.mjs';

const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 /* _blank */ });
const viewer = new PDFViewer({ container: $('viewerContainer'), viewer: $('viewer'), eventBus, linkService });
linkService.setViewer(viewer);

let pdf = null;
const fileUrl = new URLSearchParams(location.search).get('file');

eventBus.on('pagesinit', () => { viewer.currentScaleValue = 'page-width'; });
eventBus.on('pagechanging', updatePage);
eventBus.on('scalechanging', (e) => { $('zoomInfo').textContent = Math.round(e.scale * 100) + '%'; });

function updatePage() {
  $('pageInfo').textContent = pdf ? `${viewer.currentPageNumber} / ${pdf.numPages}` : '';
}

$('prev').onclick = () => { if (viewer.currentPageNumber > 1) viewer.currentPageNumber--; };
$('next').onclick = () => { if (pdf && viewer.currentPageNumber < pdf.numPages) viewer.currentPageNumber++; };
$('zoomIn').onclick = () => { viewer.currentScale = Math.min(5, viewer.currentScale * 1.15); };
$('zoomOut').onclick = () => { viewer.currentScale = Math.max(0.25, viewer.currentScale / 1.15); };
$('fit').onclick = () => { viewer.currentScaleValue = 'page-width'; };
$('fileInput').onchange = (e) => { if (e.target.files[0]) openFile(e.target.files[0]); };

// Drag and drop a PDF anywhere.
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', () => document.body.classList.remove('drop'));
addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('drop');
  const f = [...e.dataTransfer.files].find((x) => x.type === 'application/pdf' || /\.pdf$/i.test(x.name));
  if (f) openFile(f);
});

async function openFile(file) {
  history.replaceState(null, '', location.pathname); // a local file has no URL to come back to
  $('original').hidden = true;
  await openData(new Uint8Array(await file.arrayBuffer()), file.name);
}

async function openData(data, name) {
  showPanel(null);
  try {
    if (pdf) await pdf.destroy();
    pdf = await pdfjsLib.getDocument({
      data,
      cMapUrl: VENDOR + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: VENDOR + 'standard_fonts/',
      wasmUrl: VENDOR + 'wasm/',
      isEvalSupported: false,
      enableScripting: false,
    }).promise;
  } catch (e) {
    showPanel(`<h1>Couldn't open this PDF</h1><p>${esc(e.message)}</p>${pickButton('Open another file')}`);
    return;
  }
  viewer.setDocument(pdf);
  linkService.setDocument(pdf);
  // Take keyboard focus so shortcut keys (Option/Alt, S, arrows) work without clicking the page first.
  window.focus();
  $('viewerContainer').focus({ preventScroll: true });
  const meta = await pdf.getMetadata().catch(() => null);
  const metaTitle = meta && meta.info && String(meta.info.Title || '').trim();
  const title = (metaTitle && !/^(about:blank|untitled|microsoft word - )/i.test(metaTitle) && metaTitle) || name || 'PDF';
  document.title = `${title} — Hover Translate`;
  $('title').textContent = title;
  updatePage();
}

async function openUrl(url) {
  let u;
  try { u = new URL(url); } catch (_) { return showPanel(`<h1>Not a valid address</h1>${pickButton('Open a file')}`); }
  $('original').hidden = false;
  $('original').href = url + (url.includes('#') ? '' : '#iht-native');
  $('original').title = 'Open in the browser\'s own PDF viewer';
  $('title').textContent = decodeURIComponent(u.pathname.split('/').pop() || u.host);
  showPanel('<h1>Loading…</h1>');
  let res;
  try {
    res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
  } catch (e) {
    return u.protocol === 'file:' ? needFileAccess() : needSiteAccess(u, e);
  }
  await openData(new Uint8Array(await res.arrayBuffer()), $('title').textContent);
}

function needFileAccess() {
  showPanel(`<h1>Allow access to files on your computer</h1>
    <p>To open PDFs from your computer automatically, turn on <b>Allow access to file URLs</b> on the extension's details page.</p>
    <button id="openDetails">Open extension details</button>
    <p class="hint">Or open this file directly:</p>${pickButton('Choose the file')}`);
  $('openDetails').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
}

function needSiteAccess(u, err) {
  showPanel(`<h1>Can't read this PDF yet</h1>
    <p>Hover Translate needs permission to read files from <b>${esc(u.host)}</b>.</p>
    <button id="grant">Allow ${esc(u.host)}</button>
    <p class="hint">${esc(err.message)}</p>`);
  $('grant').onclick = async () => {
    const ok = await chrome.permissions.request({ origins: [u.origin + '/*'] }).catch(() => false);
    if (ok) openUrl(u.href);
  };
}

function pickButton(label) {
  return `<label class="btn">${esc(label)}<input type="file" accept="application/pdf,.pdf"></label>`;
}

function showPanel(html) {
  $('empty').classList.toggle('on', !!html);
  $('panel').innerHTML = html || '';
}

// Inline handlers are blocked by the extension CSP, so listen for the file inputs in the panel here.
$('panel').addEventListener('change', (e) => { if (e.target.files && e.target.files[0]) openFile(e.target.files[0]); });

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

if (fileUrl) openUrl(fileUrl);
else showPanel(`<h1>Read a PDF with Hover Translate</h1>
  <p>Open a PDF from your computer, or drop it here. Then hover any word to see what it means.</p>${pickButton('Open a PDF')}`);

// For the end-to-end tests.
window.__ihtPdf = { get pages() { return pdf ? pdf.numPages : 0; } };
