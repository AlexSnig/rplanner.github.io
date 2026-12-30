// Search over norms-index.json without any service: BM25 on trimmed Ukrainian words.
// The index is the source itself. Correct a clause there, against the page of the PDF it names, and set "verbatim".
import { readFileSync } from 'node:fs';

const STOP = new Set(`та і й або чи у в на до від за із з зі по при під над для що які який яка яке як не ні це але про через між а бо якщо
  коли усіх всіх їх його її бути може має слід повинно повинні також інших інші можна треба и или во к от с со о об из как что это все можно нужно`.split(/\s+/));

const SUFFIX = /(ами|ями|ові|еві|єві|ого|его|ому|ему|ими|іми|ість|ості|істю|ання|ення|іння|ння|ться|тися|ють|уть|ать|ять|ову|еву|ова|ева|их|іх|им|ім|ою|ею|єю|ів|їв|ам|ям|ах|ях|ом|ем|єм|ій|ий|ої|еї|а|я|у|ю|е|є|и|і|о|ь)$/u;

export function stem(word) {
  const plain = word.toLowerCase().replace(/['’`ʼ-]/g, '').replace(/(..)від$/u, '$1вод'); // провід → проводів
  const short = plain.length > 3 ? plain.replace(SUFFIX, '') : plain;
  return short.length >= 3 ? short : plain;
}

// What an electrician writes → what the norms say. Both sides are trimmed, so any form of a word finds its line.
// tests/norms.test.mjs checks that every word on the right is really in the norms.
const SYNONYMS = new Map(Object.entries({
  'узо дифавтомат': 'ПЗВ диференціальним',
  'уздп дуга': 'ПВДП дугового',
  'узип пзіп': 'перенапруг',
  'санузел санвузол ванная ванна душевая душ пральня постирочная котельня': 'ванних душових підвищеною небезпекою',
  'плита індукція индукция варильна варочная': 'плитами електроплит',
  'бойлер водонагрівач водонагреватель': 'опалення водопостачання гарячого',
  'конвектор обігрів обогрев тепла теплый': 'опалення електричного',
  'газ газовий газовая': 'газопроводів',
  'щиток щит': 'щитків щитки',
  'розетка': 'штепсельних електророзетки',
  'выключатель': 'вимикачів',
  'світло свет освещение лампа': 'освітлення світильників',
  'генератор інвертор инвертор': 'резервного джерела',
  'заземление': 'заземлення',
  'дерево дерев’яна деревянная': 'горючих негорючі',
  'гофра': 'трубах',
  'пожежна пожежний пожарная': 'протипожежного',
  'зарядка електромобіль электромобиль': 'електромобілів СЗЕ',
  'сечение': 'переріз',
  'бннн 12в 24в': 'БННН',
}).flatMap(([from, to]) => from.split(' ').map(word => [stem(word), to.split(' ').map(stem)])));
export const synonyms = [...new Set([...SYNONYMS.values()].flat())];

const wordsOf = text => (text.toLowerCase().match(/[a-zа-яіїєґ0-9][a-zа-яіїєґ0-9'’ʼ]*(?:[.,][0-9]+)*/gu) ?? [])
  .filter(word => word.length > 1 && !STOP.has(word)).map(stem);

// "п.7.23", "табл. 7.1" and "ІV.1.16" → the form in which a number stands in the index.
const plainNumber = text => text.toUpperCase().replace(/(?<!\p{L})ТАБЛ\p{L}*\.?\s*(?=[\p{L}\d])/gu, 'ТАБЛИЦЯ ').replace(/(?<!\p{L})РИС\p{L}*\.?\s*(?=[\p{L}\d])/gu, 'РИСУНОК ')
  .replace(/(?<!\p{L})ПП?\.\s*(?=[\p{L}\d])/gu, ' ').replaceAll('І', 'I');
// Not a part of a longer number and not a quantity such as 7.2 кВт.
const numberPattern = number => new RegExp(`(?<![\\p{L}\\d.])${number.replaceAll('.', '\\.')}(?!\\d|\\.\\d|\\s*(?:%|°|(?:ММ|СМ|М|КВТ|ВТ|КВ|МА)(?!\\p{L})))`, 'gu');

// How a query names a document, after plainNumber(). Clause 7.49 is in both ДБН, so the document decides.
const DOCUMENTS = {
  dbn_2_5_23_2025: /(?:ДБН\s*)?(?:[ВB]\.?\s?)?2\.5[-–]23(?::\s?\d{4})?/gu, dbn_2_2_15_2019: /(?:ДБН\s*)?(?:[ВB]\.?\s?)?2\.2[-–]15(?::\s?\d{4})?/gu,
  pue_2026: /(?<!\p{L})ПУ[ЕЭ](?!\p{L})(?::\s?\d{4})?/gu, napb_2014: /(?<!\p{L})НАПБ(?!\p{L})|(?<!\p{L})[АA]\.?\s?01\.001(?:[-–]2014)?/gu,
};

export function loadNorms(path = new URL('norms-index.json', import.meta.url)) {
  const { documents, clauses } = JSON.parse(readFileSync(path, 'utf8'));
  const entries = clauses.map(clause => {
    const words = wordsOf(`${clause.section} ${clause.topics.join(' ')} ${clause.text}`), counts = new Map();
    // The rows of a table repeat its words. That does not make it say more about them than the clause that sets the rule.
    const isTable = clause.clause.startsWith('Таблиця');
    for (const word of words) counts.set(word, isTable ? 1 : (counts.get(word) ?? 0) + 1);
    return { clause: { ...clause, title: documents[clause.doc].title }, counts, length: words.length, priority: documents[clause.doc].priority };
  });
  const spread = new Map(); // in how many clauses a word stands
  for (const { counts } of entries) for (const word of counts.keys()) spread.set(word, (spread.get(word) ?? 0) + 1);
  const average = entries.reduce((sum, { length }) => sum + length, 0) / entries.length;

  // The longest first, so that "Таблиця 7.1" is not taken for clause 7.1.
  const numbers = [...new Set(clauses.map(({ clause }) => clause))].sort((a, b) => b.length - a.length).map(number => [number, numberPattern(plainNumber(number))]);
  // In "п. 8.7, ПУЕ:2026 п. 3.1.32" the document belongs only to the second number, in "п. 1.1.13 ПУЕ" to the one before it.
  function namedIn(query) {
    let rest = plainNumber(query);
    const cut = list => list.flatMap(([name, pattern]) => {
      const places = [];
      rest = rest.replace(pattern, (match, start) => { places.push({ name, start, end: start + match.length }); return '#'.repeat(match.length); });
      return places;
    });
    const books = cut(Object.entries(DOCUMENTS)).sort((a, b) => a.start - b.start), isBeside = (from, to) => !rest.slice(from, to).trim();
    const references = cut(numbers).map(({ name, start, end }) => {
      const before = books.findLast(book => book.end <= start), after = books.find(book => book.start >= end);
      const isAfter = after && isBeside(end, after.start) && !(before && isBeside(before.end, start));
      return { clause: name, doc: (isAfter ? after : before)?.name };
    });
    return clause => references.some(named => named.clause === clause.clause && (!named.doc || named.doc === clause.doc));
  }

  // The clauses that fit best. A number such as 7.24, Д.3.5 or "Таблиця 7.1" finds the clause itself.
  function search(query, limit = 10) {
    const said = wordsOf(query), asked = new Set([...said, ...said.flatMap(word => SYNONYMS.get(word) ?? [])]);
    const isNamed = namedIn(query);
    return entries.map(({ clause, counts, length, priority }) => {
      let score = isNamed(clause) ? 100 : 0;
      for (const word of asked) {
        const count = counts.get(word) ?? 0, clausesWithIt = spread.get(word) ?? 0;
        score += Math.log(1 + (entries.length - clausesWithIt + 0.5) / (clausesWithIt + 0.5)) * count * 2.4 / (count + 0.49 + 0.91 * length / average);
      }
      return { clause, score: Math.round(score * (1.3 - priority * 0.06) * 100) / 100 };
    }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  }
  return { documents, clauses: entries.map(({ clause }) => clause), search, has: word => spread.has(word) };
}
