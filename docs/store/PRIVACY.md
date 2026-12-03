# Hover Translate — Privacy Policy

*Last updated: December 3, 2026 (PDF reader added)*

Hover Translate is a browser extension that shows translations of words you hover while reading. This policy covers what it reads, what it stores, and what (if anything) leaves your computer.

## Summary

- No account is needed. There is no analytics, advertising, or tracking.
- By default, translation happens **on your computer** using Chrome's built-in translator.
- Text only leaves your computer when you hover or select it **and** you are using online translation or AI analysis. It goes only to the service you chose, and only to translate it.
- Your data is not sold or shared for any other purpose.

## What the extension reads

The extension runs on the web pages you visit so it can react to your mouse. It reads page text only when you pause on a word, hold the swap key, or select text. It reads the paragraph under the cursor so it can find the word and its sentence. It does not read form fields, passwords, or editable text, and it does not record your browsing history.

On a PDF page, the extension only checks that the page is a PDF so it can offer its reader. When you open a PDF in the reader, the extension downloads the file from its original address straight to your computer, as your browser would, and shows it there. The PDF itself is not sent anywhere else. Text you hover in it follows the same rules as text on web pages, below. When you click the toolbar button, the popup reads the current tab's address only to offer the reader for PDFs.

## What is stored on your computer

| Data | Where | Purpose |
|---|---|---|
| Settings (languages, preferences, disabled sites) | `chrome.storage.sync` (synced by your browser if browser sync is on) | Remember your choices |
| Saved vocabulary (word, meaning, sentence, page address, date) | `chrome.storage.local` | Your word list and CSV export |
| Translation and AI caches | `chrome.storage.local` | Make repeat lookups instant and avoid repeat requests |
| AI API key or access token, if you add one | `chrome.storage.local` (never synced) | Authenticate with the AI service you chose |

You can delete your vocabulary and caches in Settings at any time. Uninstalling the extension removes all of this data.

## What is sent off your computer, and when

| You are using… | What is sent | To whom |
|---|---|---|
| **On-device translation** (default when available) | Nothing | — |
| **Online translation** (chosen in Settings, or used automatically when a language isn't available on your computer) | The word and sentence you hover, a short sample of the paragraph (up to 400 characters) to detect its language, and text you select | Google Translate (`translate.googleapis.com`), under [Google's Privacy Policy](https://policies.google.com/privacy) |
| **AI analysis with your own API key** (off by default) | The sentences of the paragraph you hover (up to 12 at a time) | The AI provider you configured, under its own terms and privacy policy |
| **AI analysis through the Hover Translate AI server** (off by default) | The sentences of the paragraph you hover (up to 12 at a time) and your access token | The Hover Translate server, which forwards the sentences to Anthropic's API to produce the analysis. The server stores only a hash of your token and a daily count of sentences, for usage limits. It does not store the text. Anthropic processes the request under its [commercial terms and privacy policy](https://www.anthropic.com/legal/privacy). |

Text is sent only to translate or analyze it and show you the result. It is not used for advertising, profiling, or any other purpose.

## Children

Hover Translate is not directed at children under 13 and does not knowingly collect their personal information.

## Changes

If this policy changes, the new version will be published at this address with a new date. Material changes will also be noted in the extension's release notes.

## Contact

Questions or requests: open an issue at <https://github.com/jcbolo72012/italian-hover-translate/issues>.
