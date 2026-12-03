const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/lib/core.js');

test('splitSentences handles Italian punctuation and offsets', () => {
  const t = 'Il gatto dorme. Il cane corre nel parco! Va bene?';
  const s = C.splitSentences(t, 'it');
  assert.equal(s.length, 3);
  assert.equal(s[1].text, 'Il cane corre nel parco!');
  assert.equal(t.slice(s[1].start, s[1].end), s[1].text);
});

test('findWordAt keeps elisions together', () => {
  const t = "Bevo un bicchiere dell'acqua fresca.";
  const w = C.findWordAt(t, t.indexOf('acqua') + 1, 'it');
  assert.equal(w.word, "dell'acqua");
  assert.equal(C.contentPart(w.word, 'it'), 'acqua');
  assert.equal(C.contentPart("don't", 'en'), "don't");
  assert.equal(C.findWordAt(t, t.indexOf(' '), 'it'), null);
});

test('findWordAt works deep into long paragraphs', () => {
  const t = 'parola '.repeat(200) + 'fine';
  assert.equal(C.findWordAt(t, t.length - 2, 'it').word, 'fine');
  assert.equal(C.findWordAt(t, t.length - 2, 'it').start, t.length - 4);
});

test('alignWord picks the exact candidate nearest the expected position', () => {
  const tr = 'The dog runs in the park and the dog sleeps.';
  const a = C.alignWord(['dog'], tr, 0.8, 'en');
  assert.equal(a.text, 'dog');
  assert.equal(a.start, tr.lastIndexOf('dog'));
});

test('alignWord handles inflection and dictionary alternatives', () => {
  const tr = 'The children were running towards the house.';
  assert.equal(C.alignWord(['to run', 'race'], tr, 0.4, 'en').text, 'running');
  assert.equal(C.alignWord(['home', 'house'], tr, 0.9, 'en').text, 'house');
  assert.equal(C.alignWord(['banana'], tr, 0.5, 'en'), null);
});

test('alignWord prefers multi-word matches', () => {
  const tr = 'I would like a glass of water.';
  assert.equal(C.alignWord(['glass of water', 'water'], tr, 0.9, 'en').text, 'glass of water');
});

test('alignWord works for a target language without spaces', () => {
  assert.equal(C.alignWord(['公园'], '狗在公园里跑。', 0.5, 'zh').text, '公园');
});

test('alignWord ignores target-language articles', () => {
  assert.equal(C.alignWord(['der Hund'], 'Die Katze schläft und der Hund läuft.', 0.6, 'de').text, 'Hund');
});

test('words segments scripts without spaces', () => {
  assert.deepEqual(C.words('猫が公園で走っている。', 'ja').map((w) => w.word).slice(0, 4), ['猫', 'が', '公園', 'で']);
  assert.equal(C.findWordAt('我喜欢喝水。', 2, 'zh').word, '喜欢');
});

test('parseGoogle extracts translation and alternatives', () => {
  const j = {
    sentences: [{ trans: 'The cat ', orig: 'Il gatto ' }, { trans: 'sleeps.', orig: 'dorme.' }],
    dict: [{ pos: 'noun', terms: ['cat', 'Cat'] }, { pos: 'verb', terms: ['purr'] }],
    src: 'it',
  };
  const r = C.parseGoogle(j);
  assert.equal(r.translation, 'The cat sleeps.');
  assert.deepEqual(r.alternatives, ['cat', 'purr']);
  assert.equal(r.detected, 'it');
});

test('vocabToCsv escapes quotes and commas', () => {
  const csv = C.vocabToCsv([{ word: 'casa', gloss: 'house, home', lemma: 'casa', sentence: 'La "casa"', translation: 'The house', sl: 'it', tl: 'en', url: 'u', savedAt: 'd' }]);
  assert.equal(csv.split('\n')[1], 'casa,"house, home",casa,"La ""casa""",The house,it,en,u,d');
});

test('normalizeSettings migrates v0.1 settings and keeps languages sane', () => {
  const s = C.normalizeSettings({ sourceLang: 'es', targetLang: 'en', provider: 'google', hoverDelay: 100 });
  assert.deepEqual(s.learning, ['es']);
  assert.equal(s.nativeLang, 'en');
  assert.equal(s.fastProvider, 'auto');
  assert.equal(s.onboarded, true);
  assert.equal(s.hoverDelay, 100);
  assert.equal('sourceLang' in s, false);
  assert.deepEqual(C.normalizeSettings({ nativeLang: 'it', learning: ['it'] }).learning, ['en']);
  assert.equal(C.normalizeSettings(undefined).onboarded, false);
});

test('isRtl', () => {
  assert.equal(C.isRtl('ar'), true);
  assert.equal(C.isRtl('he-IL'), true);
  assert.equal(C.isRtl('it'), false);
});

test('LRU evicts least recently used', () => {
  const l = new C.LRU(2);
  l.set('a', 1); l.set('b', 2); l.get('a'); l.set('c', 3);
  assert.equal(l.get('b'), undefined);
  assert.equal(l.get('a'), 1);
  const l2 = new C.LRU(5); l2.load(JSON.parse(JSON.stringify(l)));
  assert.equal(l2.size, 2);
});
