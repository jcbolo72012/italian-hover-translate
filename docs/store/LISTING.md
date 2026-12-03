# Chrome Web Store submission

Everything to paste into the [Developer Dashboard](https://chrome.google.com/webstore/devconsole). Upload `hover-translate.zip`, which `npm run package` builds and CI attaches to every run.

## Store listing tab

**Name:** Hover Translate — read any language

**Summary** (from the manifest, 119/132 characters):
> Hover a word in a language you're learning to see its meaning in context, on web pages and PDFs. On-device translation.

**Category:** Education → Language learning (or Tools if that sub-category isn't offered)

**Language:** English

**Description:**

```
Read real websites in the language you're learning, without translating the whole page or switching tabs.

Hover a word and pause: a small card shows what the word means in that sentence, with the full sentence translation underneath and the matching words highlighted. Click "Whole sentence" on the card (or hold Alt, ⌥ Option on Mac) to swap the whole sentence into your language right in the page; click anywhere to get the original back.

FEATURES
• Meaning in context: the card highlights the exact words that match in the sentence translation, not just a dictionary entry.
• Any language pair: say which language you speak and which ones you're learning. Each paragraph's language is detected, and text already in your language is left alone.
• On-device and private: uses Chrome's built-in translator, so text stays on your computer. Language packs are a one-time download.
• Whole-sentence translation with one click, or by holding or tapping Alt (⌥ Option on Mac); the original comes back exactly.
• Select a phrase to translate it.
• PDFs too: a button on PDF pages opens them in the built-in reader, where hovering works the same way. You can also open PDFs from your computer.
• Save words with S. Each word keeps its sentence, and your list exports to CSV for Anki, one deck per language.
• Optional AI analysis: dictionary forms ("corre → correre"), part of speech, short grammar notes ("nel = in + il") and idioms ("in bocca al lupo → good luck"). Use your own Anthropic or OpenAI-compatible key, or a Hover Translate AI server token.
• Works with Chinese, Japanese and Thai, which have no spaces between words, and with right-to-left languages.
• Turn it off per site, or everywhere with Alt+Shift+T.

PRIVACY
No account, no analytics, no tracking. Text leaves your computer only when a language isn't available on-device (it then goes to Google Translate; you can turn this off) or when you turn on AI analysis. Full policy: https://github.com/jcbolo72012/italian-hover-translate/blob/main/docs/store/PRIVACY.md

Open source: https://github.com/jcbolo72012/italian-hover-translate
```

**Graphics** (in `docs/store/`):
- Store icon: `src/icons/128.png`
- Screenshots (1280×800): `screenshot-1-hover.png`, `screenshot-6-pdf.png`, `screenshot-2-idiom.png`, `screenshot-3-swap.png`, `screenshot-4-welcome.png`, `screenshot-5-vocab.png` (in that order)
- Small promo tile (440×280): `promo-small.png`

## Privacy tab

**Single purpose:**
> Shows in-context translations of words and sentences the user hovers or selects on web pages, to help them read in a language they are learning.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `storage` | Saves the user's settings, their saved vocabulary list, and a cache of translations so repeat lookups are instant. |
| `activeTab` | When the user clicks the toolbar button on a PDF, lets the popup read that tab's address to offer "Read this PDF" in the extension's reader. |
| `offscreen` | Chrome's on-device Translator and LanguageDetector APIs are only available in documents, not in the extension service worker. A hidden offscreen document runs them so translation can stay on the user's computer. |
| Host permission `https://translate.googleapis.com/*` | Online translation, used when a language isn't available on-device or the user chooses online mode. Only the hovered word/sentence is sent. |
| Content script on all sites (`<all_urls>`) | The extension's single purpose is to translate words the user hovers on any page they read. It reads text only under the pointer when the user pauses, holds the swap key or selects text. |
| Optional host permissions (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`) | Requested at runtime only when the user turns on AI analysis, and only for the one address they configure (their AI provider or AI server). |

**Remote code:** No. All JavaScript is in the package, including PDF.js (Mozilla, Apache-2.0) for the PDF reader. The reader page's CSP adds `'wasm-unsafe-eval'` only for PDF.js's bundled image decoders (`vendor/pdfjs/wasm`). PDF scripting is disabled.

**Data usage disclosure.** Tick **Website content**: the text of the hovered sentence is sent to the translation or AI service only when online translation or AI is used. Tick nothing else.

Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:**
`https://github.com/jcbolo72012/italian-hover-translate/blob/main/docs/store/PRIVACY.md`

## Distribution tab

- Visibility: start with **Unlisted** for a few days of real use, then switch to **Public**.
- Regions: all.
- Pricing: free.

## Notes for the reviewer (Test instructions tab)

```
No login needed. After install, a welcome page opens: choose "I speak: English",
"I'm learning: Italian". On the welcome page, hover any word in the "Try it" paragraph
and pause; a card appears. Click "Whole sentence" on the card to swap the sentence
(click anywhere to restore); click "Save" to save the word (visible in Settings → Vocabulary).

If the Italian on-device language pack isn't downloaded, the extension falls back to
online translation (translate.googleapis.com) as disclosed in the privacy policy.

The offscreen document uses reason DOM_PARSER because no offscreen reason exists for the
built-in AI APIs; it only hosts Translator/LanguageDetector (see src/offscreen.js).

AI analysis is optional and off by default; it needs the user's own API key.

PDFs: open any PDF link; a "Read with Hover Translate" button appears at the bottom right and opens it in the bundled PDF.js reader (pdf/viewer.html), where hovering works the same way.
```

## Before each release

1. Bump `version` in **both** `src/manifest.json` and `package.json` (CI fails if they differ).
2. Make sure CI is green on `main`.
3. Download the `hover-translate-<sha>` artifact from the CI run (or run `npm run package`) and upload it.
4. If what's sent off-device changed, update `PRIVACY.md` **before** publishing.

## Firefox Add-ons (optional, same zip)

Upload the same zip at <https://addons.mozilla.org/developers/>. The manifest already contains `browser_specific_settings.gecko`. Firefox uses online translation, since it has no on-device translator.
