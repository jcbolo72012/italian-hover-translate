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
  const w = C.findWordAt(t, t.indexOf('acqua') + 1);
  assert.equal(w.word, "dell'acqua");
  assert.equal(C.contentPart(w.word), 'acqua');
  assert.equal(C.findWordAt(t, t.indexOf(' ')), null);
});

test('alignWord picks the exact candidate nearest the expected position', () => {
  const tr = 'The dog runs in the park and the dog sleeps.';
  const a = C.alignWord(['dog'], tr, 0.8);
  assert.equal(a.text, 'dog');
  assert.equal(a.start, tr.lastIndexOf('dog'));
});

test('alignWord handles inflection and dictionary alternatives', () => {
  const tr = 'The children were running towards the house.';
  assert.equal(C.alignWord(['to run', 'race'], tr, 0.4).text, 'running');
  assert.equal(C.alignWord(['home', 'house'], tr, 0.9).text, 'house');
  assert.equal(C.alignWord(['banana'], tr, 0.5), null);
});

test('alignWord prefers multi-word matches', () => {
  const tr = 'I would like a glass of water.';
  assert.equal(C.alignWord(['glass of water', 'water'], tr, 0.9).text, 'glass of water');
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
  const csv = C.vocabToCsv([{ word: 'casa', gloss: 'house, home', sentence: 'La "casa"', translation: 'The house', url: 'u', savedAt: 'd' }]);
  assert.equal(csv.split('\n')[1], 'casa,"house, home","La ""casa""",The house,u,d');
});

test('LRU evicts least recently used', () => {
  const l = new C.LRU(2);
  l.set('a', 1); l.set('b', 2); l.get('a'); l.set('c', 3);
  assert.equal(l.get('b'), undefined);
  assert.equal(l.get('a'), 1);
  const l2 = new C.LRU(5); l2.load(JSON.parse(JSON.stringify(l)));
  assert.equal(l2.size, 2);
});
