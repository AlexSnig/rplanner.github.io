// A form for measurements on the finished lines of a board: a row per line with what is known and empty cells to fill in by hand.
// The browser and Node.js both load this file. boards-ui.js shows the sheets and saves them as a PDF of their own, agent-commands.js gives them to agents.
//
//   sheets(board, {survey, date}) returns [{title, svg}] like board-diagram.js
//
// The only limit printed here is the insulation resistance, IEC 60364-6:2006, table 6A. The clauses on fault loops and on the time of
// RCDs were not at hand, so the form says where to take those limits from. Do not add a limit without having read its clause.
const boardProtocol = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;
    const diagram = typeof boardDiagram === 'undefined' ? require('./board-diagram.js') : boardDiagram;
    const {wrap, measure} = diagram;
    const {MARGIN, TOP, INNER, SPACE, LEADING, text, block, line, box, table, finish, cableNames, placed, breakerOf, rcdOf} = diagram.parts;

    const SIZE = 3, TABLE = 27, SIGNATURE = 9;
    const NONE = '—'; // nothing to measure here

    // A line is measured on every supply it has: its fault protection must work with each source, HD 60364-5-551, 551.4.1.
    // Continuity and insulation belong to the cable and are measured once.
    function records(board) {
        return board.lines.flatMap(own => {
            const routes = line => line.device ? model.routes(board, line.device) : [[]];
            const seen = new Set();
            return routes(own).map((route, i) => ({own, route, source: i ? route.at(-1) : null}))
                .filter(({source}, i) => !i || (source && model.isSource(source) && !seen.has(source) && seen.add(source)));
        });
    }

    // Places to write on: [title, width] in a row, each with a rule after the title.
    function blanks(y, ...fields) {
        let x = 0;
        return fields.map(([title, width]) => {
            const from = x + measure(title, SIZE) + 1.5, drawn = text(x, y, title, {size: SIZE}) + line(from, y + 0.8, x + width - 4, y + 0.8, {width: 0.2});
            x += width;
            return drawn;
        }).join('');
    }

    function sheets(board, {survey = model.survey(), date = ''} = {}) {
        const rows = records(board), sources = [...new Set(rows.map(({source}) => source).filter(Boolean))];
        // A dash means there is no RCD. While nobody has said what feeds the line, the cell stays empty.
        const ofRcd = value => ({route}) => rcdOf(board, route) ? value(route) : route.length ? NONE : '';
        const first = value => ({own, source}) => source ? NONE : value(own);
        const columns = [
            ['Линия', 12, ({own}) => 'Л' + own.number],
            ['Назначение', 50, ({own, source}) => source ? `то же при питании от ${placed(board, source)}` : own.name],
            ['Автомат', 27, ({route}) => breakerOf(board, route)],
            ['Кабель', 26, first(own => cableNames(survey.lines.get(own.id).types).join(', '))],
            ['УЗО', 28, ofRcd(route => rcdOf(board, route))],
            ['PE: цепь, Ом', 18, first(() => '')],
            ['R изоляции, МОм', 21, first(() => '')],
            ['Петля L–PE, Ом', 19, () => ''],
            ['УЗО: ток, мА', 17, ofRcd(() => '')],
            ['УЗО: время, мс', 19, ofRcd(() => '')],
            ['Полярность', 20, first(() => '')],
            ['Вывод', 20, () => '']
        ];
        const notes = [
            'R изоляции: между токоведущими проводниками и PE, не меньше 1 МОм при 500 В; для SELV и PELV не меньше 0,5 МОм при 250 В (IEC 60364-6:2006, табл. 6A). ' +
                `Перед измерением снимите напряжение, отключите приборы и УЗИП${sources.length ? `, остановите ${sources.map(source => placed(board, source)).join(', ')}` : ''}, отсоедините N от PE.`,
            'Пределы для петли, тока и времени УЗО возьмите из проекта и паспорта аппарата: программа их не рассчитывает.'
        ].flatMap(note => wrap(note, INNER, SIZE));
        const bottom = SPACE - SIGNATURE - notes.length * SIZE * LEADING - 2;
        const head = blanks(4, ['Объект:', 150], ['Дата:', 47], ['Заземление (TN-S, TN-C-S, TT):', 80]) +
            blanks(12, ['Прибор, №, поверка:', 150], ['Напряжение L–N, В:', 47], ['R заземлителя, Ом:', 80]) +
            blanks(20, ['Условия, замечания:', 277]);
        return finish(table(columns, rows, {top: TABLE, bottom, size: SIZE, least: 8}).map(({content, width, end}) => ({
            title: 'Измерения',
            content: `<g transform="translate(${MARGIN} ${TOP})">${head}${box(0, TABLE, width, end - TABLE, {width: 0.4})}${content}` +
                block(0, bottom + 2 + SIZE, notes, {size: SIZE, fill: '#444'}) + blanks(SPACE - 1, ['Измерил(а):', 150], ['Подпись:', 127]) + '</g>'
        })), board.name || 'Щит', date);
    }

    return {records, sheets};
})();
if (typeof module !== 'undefined') module.exports = boardProtocol;
