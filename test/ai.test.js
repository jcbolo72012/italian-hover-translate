const test = require('node:test');
const assert = require('node:assert/strict');
const AI = require('../src/lib/ai.js');

const S = ['Il cane corre nel parco.', 'In bocca al lupo per domani!'];

test('buildPrompt numbers the tokens the content script will use', () => {
  const p = AI.buildPrompt('it', 'en', S);
  const u = JSON.parse(p.user);
  assert.deepEqual(u.sentences[0].tokens, ['0:Il', '1:cane', '2:corre', '3:nel', '4:parco']);
  assert.match(p.system, /Italian/);
  assert.match(p.system, /English/);
});

test('normalize maps tgt text to spans, groups idioms, drops bad indices', () => {
  const raw = {
    sentences: [
      { id: 0, translation: 'The dog runs in the park.', links: [
        { src: [1], tgt: 'dog', lemma: 'cane', pos: 'noun' },
        { src: [2], tgt: 'runs', lemma: 'correre', pos: 'verb', note: '3rd sg present' },
        { src: [3], tgt: 'in the', lemma: 'in', pos: 'prep', note: 'nel = in + il' },
        { src: [99, 2], tgt: 'park' }, // 99 invalid, 2 already used -> dropped
        { src: [4], tgt: 'garden' }, // not in translation -> no span
      ] },
      { id: 1, translation: 'Good luck for tomorrow!', links: [
        { src: [0, 1, 2, 3], tgt: 'Good luck', lemma: 'in bocca al lupo', pos: 'idiom' },
      ] },
    ],
  };
  const [a, b] = AI.normalize(raw, S, 'it');
  const runs = a.links.find((l) => l.src.includes(2));
  assert.equal(a.translation.slice(runs.start, runs.end), 'runs');
  assert.equal(runs.lemma, 'correre');
  assert.equal(a.links.find((l) => l.src.includes(3)).text, 'in the');
  assert.equal(a.links.find((l) => l.src.includes(4)).start, -1);
  assert.equal(a.links.length, 4);
  assert.deepEqual(b.links[0].src, [0, 1, 2, 3]);
  assert.equal(b.links[0].text, 'Good luck');
});

test('normalize returns null for missing sentences', () => {
  assert.deepEqual(AI.normalize({ sentences: [] }, ['x'], 'it'), [null]);
});

test('validateInput limits', () => {
  assert.throws(() => AI.validateInput('it', 'en', []), /no sentences/);
  assert.throws(() => AI.validateInput('it', 'en', Array(13).fill('a')), /at most 12/);
  assert.throws(() => AI.validateInput('it', 'en', ['a'.repeat(601)]), /600/);
  AI.validateInput('it', 'en', ['ok']);
});

test('callAnthropic forces the tool and returns its input', async () => {
  let sent;
  const fetchImpl = async (url, opts) => {
    sent = { url, opts, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ content: [{ type: 'tool_use', name: 'submit_analysis', input: { sentences: [] } }], usage: { input_tokens: 1 } }) };
  };
  const r = await AI.callAnthropic({ apiKey: 'k', sl: 'it', tl: 'en', sentences: S, fetchImpl, browser: true });
  assert.deepEqual(r.raw, { sentences: [] });
  assert.equal(sent.opts.headers['x-api-key'], 'k');
  assert.equal(sent.opts.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(sent.body.tool_choice.name, 'submit_analysis');
  assert.equal(sent.body.model, AI.DEFAULT_MODELS.anthropic);
});

test('callOpenAI parses tool call arguments and surfaces errors', async () => {
  const ok = async () => ({ ok: true, json: async () => ({ choices: [{ message: { tool_calls: [{ function: { arguments: '{"sentences":[{"id":0}]}' } }] } }] }) });
  const r = await AI.callOpenAI({ model: 'm', endpoint: 'http://localhost:11434/v1/', sl: 'it', tl: 'en', sentences: S, fetchImpl: ok });
  assert.equal(r.raw.sentences[0].id, 0);
  const bad = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'bad key' } }) });
  await assert.rejects(AI.callOpenAI({ model: 'm', sl: 'it', tl: 'en', sentences: S, fetchImpl: bad }), /401: bad key/);
});
