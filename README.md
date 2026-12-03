# Hover Translate

A browser extension for reading real web pages in a language you're learning. Hover a word to see what it means **in that sentence**, without translating the whole page or leaving it.

| Quick card | With AI analysis | Idioms |
|---|---|---|
| ![hover card](docs/hover.png) | ![AI card](docs/ai-card.png) | ![idiom card](docs/idiom.png) |

- **Hover a word.** After a short pause a card shows the word's meaning, plus the full sentence translation with the matching words highlighted.
- **Hold <kbd>Alt</kbd>** (<kbd>⌥</kbd> on Mac) to swap the sentence into your language in place. Release to get the original back.
- **Press <kbd>S</kbd>** to save the word, its dictionary form and its sentence. Your saved words can be exported per language as an Anki-ready CSV.
- **Select text** to translate a phrase.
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
  content.js          hover / swap / select / save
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

## Before publishing

- **Privacy policy.** Page text is sent to Google when online translation is used, and to the chosen AI service when AI is on. The store listing has to say so.
- **The Google endpoint is unofficial.** For a store release, consider making online translation opt-in, or replacing it with an official API on the server.
- **The offscreen document** declares the `DOM_PARSER` reason. No reason fits on-device AI exactly, so say this in the review notes.
