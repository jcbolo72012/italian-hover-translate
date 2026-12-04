# Hover Translate

[![CI](https://github.com/jcbolo72012/italian-hover-translate/actions/workflows/ci.yml/badge.svg)](https://github.com/jcbolo72012/italian-hover-translate/actions/workflows/ci.yml)

A browser extension for reading real web pages in a language you're learning. Hover a word to see what it means **in that sentence**, without translating the whole page or leaving it.

| Quick card | With AI analysis | Idioms |
|---|---|---|
| ![hover card](docs/hover.png) | ![AI card](docs/ai-card.png) | ![idiom card](docs/idiom.png) |

- **Hover a word.** After a short pause a card shows the word's meaning, plus the full sentence translation with the matching words highlighted.
- **Whole sentence:** click the button on the card, or hold <kbd>Alt</kbd> (<kbd>⌥ Option</kbd> on Mac), to swap the sentence into your language in place. Releasing the key restores it; a quick tap or the button keeps it until you click anywhere or press <kbd>Esc</kbd>. The buttons work with a mouse alone, which matters on Windows, where Chrome may use <kbd>Alt</kbd> for its menu. You can switch the key to <kbd>Ctrl</kbd> in Settings.
- **Save** (button, or <kbd>S</kbd>) saves the word, its dictionary form and its sentence. Your saved words can be exported per language as an Anki-ready CSV.
- **Select text** to translate a phrase.
- **PDFs too.** On a PDF page a *Read with Hover Translate* button opens it in the built-in reader, where hovering works the same way. You can also open a PDF from your computer via the toolbar popup. In PDFs, *Whole sentence* (or <kbd>Alt</kbd>) shows the sentence's translation in a card, because PDF text is drawn as a picture and can't be swapped in place.
- **Any language pair.** You say which language you speak and which ones you're learning. Each paragraph's language is detected, and text already in your language is left alone.
- <kbd>Esc</kbd> closes the card, <kbd>Alt+Shift+T</kbd> turns the extension on or off, and the toolbar popup can turn it off for a site.

## How translation works

There are two layers.

**1. Fast layer (always on).** This draws the card at once.

| Option | |
|---|---|
| **On your computer** (default) | Chrome's built-in [Translator](https://developer.chrome.com/docs/ai/translator-api) and Language Detector APIs (Chrome 138+, desktop). Free, private and offline. Each language pack is a one-time download from the welcome or settings page. |
| **Online** | Google Translate's free endpoint. Used automatically when a language pack isn't available, and always in Firefox. It also returns dictionary alternatives. |

The fast layer matches the hovered word to the sentence translation with a heuristic. It handles word endings and target-language articles, plus character scripts like Chinese and Japanese. These guesses are marked **≈**.

**2. AI analysis (optional).** One model call per paragraph returns, for every sentence, a translation and a word-by-word alignment with the lemma, part of speech, a short grammar note ("nel = in + il") and grouped idioms. The card then upgrades in place and shows **✦ AI**, and every other word in that paragraph is instant. Only paragraphs you actually hover are sent. The analysis is cached per sentence (2,000 sentences) and survives restarts.

| AI mode | Who pays | Setup |
|---|---|---|
| **Hover Translate AI server** | the server operator | an access token (see [`server/`](#ai-server)) |
| **My own API key** | the user | an Anthropic key, or any OpenAI-compatible API (OpenAI, OpenRouter, a local Ollama) |

API keys and tokens are stored only in `chrome.storage.local`, never synced. Access to an AI host is requested only when you turn that mode on.

## PDFs

Chrome's own PDF viewer keeps its text out of reach of extensions, so PDFs open in Hover Translate's reader (`src/pdf/viewer.html`). It is built on [PDF.js](https://mozilla.github.io/pdf.js/) and bundled in `src/vendor/pdfjs`; refresh it with `npm run vendor:pdfjs` after upgrading `pdfjs-dist`. Each page gets an invisible text layer over the drawn page, and the normal hover script runs on it. A whole page is treated as one block, lines are joined into sentences, and a vertical gap or a change of font size starts a new paragraph.

- **Settings → Behaviour → PDFs:** offer the reader with a button (default), always open PDFs in it, or leave them alone. *Original* in the reader's toolbar goes back to the browser's viewer.
- **PDFs on your computer** (`file://`): turn on *Allow access to file URLs* on the extension's details page, or use *Open…* in the reader to pick the file.
- **Firefox:** its PDF viewer blocks extensions, so use the toolbar popup's *Read this PDF* or *Open a PDF…*.
- PDF scripts stay disabled. The reader's page allows `wasm-unsafe-eval` only for PDF.js's bundled image decoders.

## Install (unpacked)

- **Chrome / Edge / Brave:** open `chrome://extensions`, turn on *Developer mode*, click *Load unpacked*, and pick `src/`. The welcome page opens on first install.
- **Firefox (128+):** open `about:debugging#/runtime/this-firefox`, click *Load Temporary Add-on…*, and pick `src/manifest.json`. Firefox has no on-device translator, so online translation is used. The yellow word highlight needs Firefox 140+.

## AI server

`server/` is a small Cloudflare Worker that holds the model API key, checks per-user access tokens (only their SHA-256 hash is stored), and enforces a daily sentence quota. It uses the same prompt and schema as the extension (`src/lib/ai.js`).

```bash
cd server
npx wrangler kv namespace create TOKENS        # paste the id into wrangler.toml
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler deploy
node scripts/create-token.mjs "alice@example.com" 300   # prints a token and the command to register it
```

Users paste the Worker URL and their token into *Settings → AI → Hover Translate AI server*.

API: `POST /v1/analyze` with `Authorization: Bearer <token>`, body `{ sl, tl, sentences: string[] }` (up to 12 sentences of 600 characters each). It returns `{ sentences, usage: { used, limit } }`. Requests come only from `chrome-extension://` and `moz-extension://` origins, plus any you list in `ALLOWED_ORIGINS`.

Not built yet: self-serve sign-up and payments. The natural next step is a Stripe Checkout webhook that calls the same token-creation logic.

## Development

```
src/
  manifest.json       MV3, Chrome + Firefox
  lib/core.js         segmentation, word lookup, heuristic alignment, settings, CSV, LRU (pure)
  lib/ai.js           AI prompt, tool schema, response normalisation, Anthropic/OpenAI calls (pure)
  lib/ondevice.js     wrapper around Chrome's Translator / LanguageDetector
  background.js       providers, detection, AI batching, caches
  offscreen.*         hidden page that runs the on-device APIs (they only exist in documents)
  content.js          hover / swap / select / save (web pages, PDF text layers, the PDF-page button)
  pdf/viewer.*        the PDF reader
  vendor/pdfjs/       PDF.js (Apache-2.0), copied by scripts/vendor-pdfjs.mjs
  welcome.*  options.*  popup.*  ui.js  ui.css
server/               Cloudflare Worker + token script
test/                 unit tests (node:test) and e2e (Playwright + real Chromium)
```

```bash
npm test                  # core, AI and server unit tests
npm install && npx playwright install chromium
npm run test:e2e          # loads the extension in Chromium with offline mock providers
npm run package           # zip src/ for the stores
```

The e2e suite uses the offline mock translation and mock AI settings, so it needs no network. It covers hover, inline tags, elisions, the Alt swap and exact restore, saving, language detection, AI lemma/notes, idiom grouping, the welcome page, and per-site disabling.

## Publishing

- **CI** (`.github/workflows/ci.yml`) runs on every push and pull request: static manifest checks, unit and server tests, the browser tests in Chromium, then it packages `hover-translate.zip` as a downloadable artifact.
- **Chrome Web Store**: everything to paste into the dashboard (description, permission justifications, data disclosures, reviewer notes) is in [`docs/store/LISTING.md`](docs/store/LISTING.md). The privacy policy is [`docs/store/PRIVACY.md`](docs/store/PRIVACY.md). Screenshots and the promo tile are in `docs/store/`, regenerated with `npm run store:screenshots`.
- **Free users don't need the server.** On-device translation, online translation and your own API key all work without an account. The server, and any future payment step, is only for people who want AI without their own key.

## Releasing an update

After the first version is in the store, releases are automatic: push a version tag and `.github/workflows/release.yml` runs every test, builds the zip, submits it to the Chrome Web Store through its API, and attaches the zip to a GitHub release.

```bash
# bump "version" in src/manifest.json and package.json (e.g. 0.3.2), commit, push, then:
git tag v0.3.2 && git push origin v0.3.2
```

By default the submission is **staged**: after Google approves it, it waits in the Developer Dashboard until you press **Publish**. To go live on approval instead, add the repository variable `CWS_PUBLISH_TYPE` = `DEFAULT_PUBLISH`. Don't tag while a previous version is still in review.

**One-time setup** (a service account, so the workflow never uses your Google login):

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project, search for **Chrome Web Store API**, and enable it.
2. **IAM & Admin → Service accounts → Create service account** (no roles needed). Open it → **Keys → Add key → JSON**, which downloads a key file.
3. In the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) → **Account**, add the service account's email. Copy your **Publisher ID** from the same page, and the extension's 32-letter **item ID** from its page.
4. In GitHub → **Settings → Secrets and variables → Actions**, add three repository secrets:
   - `CWS_SERVICE_ACCOUNT_JSON`: the whole contents of the key file
   - `CWS_PUBLISHER_ID`
   - `CWS_EXTENSION_ID`
5. Delete the downloaded key file from your computer.

Optional: under **Settings → Environments → chrome-web-store**, add yourself as a required reviewer to approve each submission by hand.

If you change the item's visibility in the dashboard (Unlisted → Public, say), publish once by hand there with the new visibility before the next automated release.

