# Hover Translate — an Italian reading helper

A browser extension for reading Italian on real web pages. You can see what a word means without translating the whole page or leaving it.

| Hover a word | Hold <kbd>Alt</kbd> |
|---|---|
| ![hover card](docs/hover.png) | ![sentence swapped inline](docs/swap.png) |

- **Hover a word.** After a short pause, a card shows the word's meaning **in this sentence**. Underneath is the full sentence translation, with the matching English word highlighted. Dictionary alternatives appear by part of speech when the service provides them.
- **Hold <kbd>Alt</kbd>** (<kbd>⌥</kbd> on Mac) to swap the whole sentence to English in place. Release the key to get the Italian back.
- **Press <kbd>S</kbd>** while a card is showing to save the word with its sentence to your vocabulary. You can export the list as an Anki-ready CSV from the settings page.
- **Select text** to translate a phrase.
- <kbd>Esc</kbd> closes the card. <kbd>Alt+Shift+T</kbd> turns the extension on or off. The toolbar popup can turn it off for the current site.

## Install (unpacked)

**Chrome / Edge / Brave:** open `chrome://extensions`, turn on *Developer mode*, click *Load unpacked*, and pick the `src/` folder.

**Firefox (128+):** open `about:debugging#/runtime/this-firefox`, click *Load Temporary Add-on…*, and pick `src/manifest.json`.

Italian → English is the default. You can change both languages, the trigger (automatic hover or Shift+hover), the delay and the swap key under *Settings*.

## How it works

The extension translates a whole sentence once, caches it, and finds the meaning of a single word inside that cached translation.

1. **Find the word under the cursor.** `caretPositionFromPoint` gives the text node and offset. The extension walks up to the nearest block element and joins its text nodes into one string, keeping a map from each offset back to its text node. That's how a word split across `<b>`/`<a>` tags still works.
2. **Segment.** `Intl.Segmenter` splits the paragraph into sentences. A Unicode word regex finds words and keeps Italian elisions together (`dell'acqua`).
3. **Translate and cache.** When a card first appears in a paragraph, every sentence in that paragraph is sent for translation in the background. Neighbouring words then show instantly. Results are cached on the page, in the background worker, and in `chrome.storage.local` (an LRU of 3,000 entries), so they survive reloads.
4. **Align.** The word is also looked up on its own, giving a main translation and dictionary alternatives. `alignWord` searches the sentence translation for those candidates. It allows inflection ("run" ↔ "running"), prefers multi-word matches ("glass of water"), and uses the word's position in the sentence to break ties. The match is highlighted in the card and shown as the in-context meaning.
5. **Leave the page alone.** Highlighting uses the CSS Custom Highlight API, so no wrapper elements are added. The card lives in a Shadow DOM with `pointer-events: none`. The Alt-swap only rewrites the `nodeValue` of existing text nodes and puts the original text back exactly on release. It skips the restore if the page rewrote the node in the meantime.

Translation comes from Google's free `translate.googleapis.com` endpoint (`client=gtx`), which needs no API key. The background worker supports more than one translation service: adding DeepL or an AI model means adding one function to `providers` in `src/background.js`.

## Development

```
src/
  manifest.json     MV3, Chrome + Firefox
  lib/core.js       pure logic: segmentation, word lookup, alignment, parsing, CSV, LRU
  background.js     translation services + persistent cache
  content.js        hover / swap / select / save
  popup.*  options.*  ui.css
test/
  core.test.js      unit tests (node:test)
  e2e.test.js       loads the extension in Chromium and drives real mouse + keys
```

```bash
npm test                 # unit tests
npm install              # playwright, for the e2e test
npx playwright install chromium
npm run test:e2e         # uses an offline mock dictionary, no network needed
npm run package          # zip src/ for the stores
```

## Known limits and ideas

- **Alignment is a heuristic.** It works well for content words. Function words and idioms can match the wrong word or nothing, and then the card falls back to the word's own translation. The next big step would be an AI model provider that returns the sentence translation together with a word-by-word alignment.
- The Google endpoint is unofficial and rate-limited. If you read a lot, add a DeepL Free key provider.
- Ideas: show the lemma/infinitive ("corre → correre"), mark words you've already saved in the page, spaced-repetition review in the popup.
