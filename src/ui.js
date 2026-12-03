/* Small helpers shared by the popup, settings and welcome pages. */
(function (root) {
  'use strict';
  const C = root.IHT;
  const uiLang = (root.chrome && chrome.i18n && chrome.i18n.getUILanguage()) || navigator.language || 'en';
  let names;
  try { names = new Intl.DisplayNames([uiLang, 'en'], { type: 'language' }); } catch (_) { names = null; }

  function langName(code) {
    const n = names && names.of(code);
    return n ? n[0].toUpperCase() + n.slice(1) : code;
  }

  /** Fill a <select> with all languages, sorted by display name. */
  function fillLangSelect(select, selected, { exclude = [], placeholder } = {}) {
    select.replaceChildren();
    if (placeholder) select.add(new Option(placeholder, ''));
    C.LANGUAGES.filter((c) => !exclude.includes(c))
      .map((c) => [c, langName(c)])
      .sort((a, b) => a[1].localeCompare(b[1]))
      .forEach(([c, n]) => select.add(new Option(n, c, false, c === selected)));
  }

  async function loadSettings() {
    return C.normalizeSettings((await chrome.storage.sync.get('settings')).settings);
  }

  async function saveSettings(patch) {
    const cur = await loadSettings();
    const next = C.normalizeSettings({ ...cur, ...patch });
    await chrome.storage.sync.set({ settings: next });
    return next;
  }

  const SAMPLES = {
    it: "Domani ho l'esame di italiano. La mia amica mi ha scritto: «In bocca al lupo!» Il gatto dorme sul divano e il cane corre nel parco.",
    es: 'Mañana tengo el examen de español. Mi amiga me escribió: «¡Mucha suerte!» El gato duerme en el sofá y el perro corre por el parque.',
    fr: "Demain, j'ai mon examen de français. Mon amie m'a écrit : « Bonne chance ! » Le chat dort sur le canapé et le chien court dans le parc.",
    de: 'Morgen habe ich meine Deutschprüfung. Meine Freundin hat mir geschrieben: „Hals- und Beinbruch!“ Die Katze schläft auf dem Sofa und der Hund läuft im Park.',
    pt: 'Amanhã tenho a prova de português. A minha amiga escreveu-me: «Boa sorte!» O gato dorme no sofá e o cão corre no parque.',
    nl: 'Morgen heb ik mijn examen Nederlands. Mijn vriendin schreef me: "Succes!" De kat slaapt op de bank en de hond rent in het park.',
    ja: '明日は日本語の試験があります。友達から「頑張って！」とメッセージが来ました。猫はソファで寝ていて、犬は公園で走っています。',
    zh: '明天我有中文考试。我的朋友给我发消息说：“加油！”猫在沙发上睡觉，狗在公园里跑。',
    ko: '내일 한국어 시험이 있어요. 친구가 "화이팅!"이라고 문자를 보냈어요. 고양이는 소파에서 자고 개는 공원에서 뛰어요.',
    ru: 'Завтра у меня экзамен по русскому языку. Подруга написала мне: «Ни пуха ни пера!» Кошка спит на диване, а собака бегает в парке.',
  };
  const SAMPLE_EN = 'Tomorrow I have my language exam. My friend wrote to me: "Good luck!" The cat is sleeping on the sofa and the dog is running in the park.';

  root.IHTUI = { langName, fillLangSelect, loadSettings, saveSettings, SAMPLES, SAMPLE_EN };
})(globalThis);
