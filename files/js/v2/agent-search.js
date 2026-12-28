// Finds catalogue entries and corrects misspelled names for agents. The browser and Node.js both load this file.
// The catalogue is Russian, but an agent may ask in Ukrainian, in the plural, or write a cable as 3х2,5.
const agentSearch = (() => {
    // What people call things that the catalogue calls otherwise: the start of their word → the word of the catalogue.
    // Half of the titles have no Ukrainian translation, because they are never printed, so these are the words that differ.
    const SYNONYMS = {
        лент: 'подсветка', стрічк: 'подсветка', распа: 'распред', розпа: 'распред', бойлер: 'водонагреватель',
        вікн: 'окно', вікон: 'окно', отвір: 'проем', отвор: 'проем', проріз: 'проем', стін: 'стена', стеля: 'потолочный', стелі: 'потолочный', стельов: 'потолочный', балк: 'ригель', балкон: 'балкон', цегл: 'кирпич',
        дзеркал: 'зеркало', шаф: 'шкаф', стіл: 'стол', стілец: 'стул', стільц: 'стул', стільч: 'стул', стільниц: 'столешница', ліжк: 'кровать', крісл: 'кресло', полиц: 'полка', сход: 'лестница', драбин: 'лестница',
        піч: 'печь', праль: 'стиральная', посудомий: 'посудомоечная', сушар: 'сушилка', пилос: 'пылесос', умивальник: 'раковина', мийк: 'мойка', змішувач: 'смеситель', рушник: 'полотенцесушитель',
        опаленн: 'отопительный', обігрівач: 'обогреватель'
    };
    // Letters that the two languages write differently in one word: унітаз and унитаз, двері and двери.
    const alike = word => word.replace(/[іїы]/g, 'и').replace(/[єэ]/g, 'е').replace(/ґ/g, 'г').replace(/['’ьъ]/g, '');

    // "3 x 2.5", "3х2,5" with a Cyrillic letter and "3×2,5" are the same cable.
    // Sections may come with their unit: мм², мм2, кв. мм.
    const WITH_UNIT = /(\d+(?:[.,]\d+)?)\s*(?:(?:кв|sq)\.?\s*)?(?:мм|mm)\s*[²2]?(?![\p{L}\d])\.?(?:\s*(?:кв|sq)(?![\p{L}\d])\.?)?/gu;
    const plain = text => String(text).toLowerCase().replace(/ё/g, 'е').replace(WITH_UNIT, '$1 ').replace(/(\d)\s*[xх×*]\s*(?=\d)/g, '$1x').replace(/(\d),(?=\d)/g, '$1.');
    const wordsOf = text => plain(text).split(/[^\p{L}\p{N}.'’]+/u).map(word => word.replace(/^\.+|\.+$/g, '').replace(/\d+\.\d+/g, number => String(Number(number)))).filter(Boolean);
    const stemOf = word => {
        const stem = /\d/.test(word) ? word : word.replace(/[аеиоуыэюяйьіїє]+$/, '');
        return stem.length > 2 ? stem : word;
    };

    // 4 = the word itself, 3 = its beginning, 2 = another form of it, 1 = somewhere inside a word, 0.5 = a number that goes on: 3x2 and 3x2.5.
    function likeness(asked, word) {
        if (asked === word) return 4;
        if (/\d/.test(asked)) return word.startsWith(asked) && /[.x]/.test(word[asked.length]) ? 0.5 : 0;
        const stem = stemOf(asked);
        if (word.startsWith(stem)) return 3;
        if (/\d/.test(word)) return 0;
        let same = 0;
        while (same < asked.length && asked[same] === word[same]) same++;
        if (same > 3 && Math.max(asked.length, word.length) - same < 4) return 2;
        return stem.length > 2 && word.includes(stem) ? 1 : 0;
    }

    // Two numbers are the conductors and the section of a cable, whatever stands between them: 3 на 2,5. A unit marks the section: 2,5 мм² 3.
    // Without either the order may be any. One number of a title does not answer both.
    function pairUp(asked, known, sections) {
        const at = asked.flatMap((word, i) => /^\d[\d.]*$/.test(word) ? [i] : []);
        if (at.length !== 2) return asked;
        const [a, b] = at.map(i => asked[i]), isJoint = (word, i) => i > at[0] && i < at[1] && ['на', 'по'].includes(word), [isA, isB] = [a, b].map(number => sections.includes(number));
        const pairs = isA && !isB ? [b + 'x' + a] : isB && !isA || asked.some(isJoint) ? [a + 'x' + b] : [a + 'x' + b, b + 'x' + a], pair = pairs.find(text => known.has(text));
        return asked.flatMap((word, i) => isJoint(word, i) || pair && i === at[1] ? [] : [pair && i === at[0] ? pair : word]);
    }

    // entries = [{name, titles}]. Returns them best first; "partial" = nothing fits every word of the query.
    function find(entries, query) {
        const sections = [...String(query).toLowerCase().matchAll(WITH_UNIT)].flatMap(([, number]) => wordsOf(number));
        const asked = pairUp(wordsOf(query), new Set(entries.flatMap(({titles}) => titles.flatMap(wordsOf))), sections);
        if (!asked.length) return {found: entries, partial: false};
        // The longest beginning decides: "стілець" is a chair, though it starts like "стіл".
        const keyOf = word => Object.keys(SYNONYMS).filter(start => word.startsWith(start)).sort((a, b) => b.length - a.length)[0];
        const variants = asked.map(word => [word, SYNONYMS[keyOf(word)] || ''].map(alike).filter(Boolean));
        // So "балка" is no beginning of "балкон".
        const longer = asked.map(word => Object.keys(SYNONYMS).filter(start => start !== keyOf(word) && start.startsWith(keyOf(word))).map(alike));
        // A name from an earlier answer, or a part of it: light_switch_double, wire_3.
        const id = plain(query).trim(), named = /^[a-z\d]+(_[a-z\d]+)+$/.test(id) ? entries.filter(({name}) => plain(name).includes(id)) : [];
        if (named.length) return {found: named.sort((a, b) => (plain(b.name) === id) - (plain(a.name) === id)), partial: false};
        const rows = entries.map(entry => {
            // A cable is also found by its section alone: 2,5. The digits of its name are no sizes: wire_3_25 is 3 x 2.5.
            const parts = word => [alike(word), ...(word.match(/^\d+x(\d[\d.]*)$/)?.slice(1) || [])], titles = entry.titles.map(title => wordsOf(title).flatMap(parts));
            const words = [...wordsOf(entry.name).filter(word => !/^\d+$/.test(word)).flatMap(parts), ...titles.flat()];
            return {entry, marks: variants.map((forms, i) => {
                const others = words.filter(word => !longer[i].some(start => word.startsWith(start))), again = /^\d/.test(asked[i]) ? asked.slice(0, i).filter(word => word === asked[i]).length : 0;
                if (again && titles.every(title => title.filter(word => word === asked[i]).length <= again)) return 0; // other titles repeat the same number
                return Math.max(0, ...forms.flatMap(form => others.map(word => likeness(form, word))));
            })};
        });
        // "бра" is a lamp, not a part of "мембрана": letters inside a word count only when no word begins so.
        variants.forEach((forms, i) => {
            if (rows.some(({marks}) => marks[i] > 2)) for (const {marks} of rows) if (marks[i] === 1) marks[i] = 0;
        });
        const all = rows.filter(({marks}) => marks.every(mark => mark >= 1)), some = all.length ? all : rows.filter(({marks}) => marks.some(Boolean));
        const total = ({marks}) => marks.reduce((sum, mark) => sum + mark, 0);
        return {found: some.map(row => [total(row), row.entry]).sort(([a], [b]) => b - a).map(([, entry]) => entry), partial: !all.length && some.length > 0};
    }

    // The name that was probably meant, if it differs by a letter or two.
    function closest(name, names) {
        const distance = (a, b) => {
            let row = Array.from({length: b.length + 1}, (_, i) => i), above;
            for (let i = 1; i <= a.length; i++) {
                const next = [i];
                for (let j = 1; j <= b.length; j++) {
                    next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
                    if (above && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], above[j - 2] + 1); // two letters swapped
                }
                [above, row] = [row, next];
            }
            return row[b.length];
        };
        const [best] = [...names].map(other => [distance(name.toLowerCase(), other.toLowerCase()), other]).sort(([a], [b]) => a - b);
        return best && best[0] <= Math.min(2, name.length / 3) ? best[1] : undefined;
    }

    return {find, closest};
})();
if (typeof module !== 'undefined') module.exports = agentSearch;
