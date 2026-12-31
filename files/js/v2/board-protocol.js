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
            // "source" = where the supply comes from on the other ways: a generator, an inverter or a second inlet.
            const [first, ...others] = own.device ? model.routes(board, own.device) : [[]], seen = new Set([first.at(-1)]);
            return [{own, route: first, source: null}, ...others.map(route => ({own, route, source: route.at(-1)})).filter(({source}) => !seen.has(source) && seen.add(source))];
        });
    }

    // RCDs of the board that stand above the RCDs of the lines, such as a selective one of 300 mA. No row of a line names them.
    function uppers(board) {
        const chains = board.lines.flatMap(({device}) => device ? model.routes(board, device) : []).map(route => route.filter(({leakage}) => leakage));
        const named = new Set(chains.map(([nearest]) => nearest));
        return board.devices.filter(device => !named.has(device) && chains.some(chain => chain.includes(device)));
    }

    // Places to write on: [title, width, value] in a row, each with a rule after the title. A value that is known stands on the rule.
    function blanks(y, ...fields) {
        let x = 0;
        return fields.map(([title, width, value]) => {
            const from = x + measure(title, SIZE) + 1.5, drawn = text(x, y, title, {size: SIZE}) + (value ? text(from + 1, y, value, {size: SIZE}) : '') + line(from, y + 0.8, x + width - 4, y + 0.8, {width: 0.2});
            x += width;
            return drawn;
        }).join('');
    }

    function sheets(board, {survey = model.survey(), date = ''} = {}) {
        const rows = [...uppers(board).map(upper => ({upper, route: [upper]})), ...records(board)], sources = [...new Set(board.lines.flatMap(({device}) => device ? model.sourcesOf(board, device) : []))];
        // A dash means there is no RCD. While nobody has said what feeds the line, the cell stays empty.
        const ofRcd = value => ({route}) => rcdOf(board, route) ? value(route) : route.length ? NONE : '';
        const first = value => ({own, source, upper}) => source || upper ? NONE : value(own);
        const columns = [
            ['Лінія', 12, ({own}) => own ? 'Л' + own.number : NONE],
            ['Призначення', 50, ({own, source, upper}) => upper ? `${upper.selective ? 'селективне ПЗВ' : 'ПЗВ'} перед іншими ПЗВ` : source ? `те саме, живлення ${model.isSource(source) ? 'від' : 'через'} ${placed(board, source)}` : own.name],
            ['Автомат', 27, ({route, upper}) => upper ? NONE : breakerOf(board, route)],
            ['Кабель', 26, first(own => cableNames(survey.lines.get(own.id).types).join(', '))],
            ['ПЗВ', 28, ofRcd(route => rcdOf(board, route))],
            ['PE: коло, Ом', 18, first(() => '')],
            ['R ізоляції, МОм', 21, first(() => '')],
            ['Петля L–PE, Ом', 19, ({upper}) => upper ? NONE : ''],
            ['ПЗВ: струм, мА', 17, ofRcd(() => '')],
            ['ПЗВ: час, мс', 19, ofRcd(() => '')],
            ['Полярність', 20, first(() => '')],
            ['Висновок', 20, () => '']
        ];
        const notes = [
            'R ізоляції: між струмовідними провідниками і PE, не менше 1 МОм за 500 В; для SELV і PELV не менше 0,5 МОм за 250 В (IEC 60364-6:2006, табл. 6A). За редакцією 2016 року (п. 6.4.3.3) міряють ще й між струмовідними провідниками. ' +
                `Перед вимірюванням зніміть напругу, від'єднайте прилади й ПЗІП${sources.length ? `, зупиніть ${sources.map(source => placed(board, source)).join(', ')}` : ''}, від'єднайте N від PE.`,
            'Межі для петлі, струму й часу ПЗВ візьміть із проєкту та паспорта апарата: програма їх не розраховує.'
        ].flatMap(note => wrap(note, INNER, SIZE));
        const bottom = SPACE - SIGNATURE - notes.length * SIZE * LEADING - 2;
        const earthing = model.earthingOf(board);
        const head = blanks(4, ["Об'єкт:", 150], ['Дата:', 47], earthing ? ['Система заземлення:', 80, earthing] : ['Заземлення (TN-S, TN-C-S, TT):', 80]) +
            blanks(12, ['Прилад, №, повірка:', 150], ['Напруга L–N, В:', 47], ['R заземлювача, Ом:', 80]) +
            blanks(20, ['Умови, зауваження:', 277]);
        return finish(table(columns, rows, {top: TABLE, bottom, size: SIZE, least: 8}).map(({content, width, end}) => ({
            title: 'Вимірювання',
            content: `<g transform="translate(${MARGIN} ${TOP})">${head}${box(0, TABLE, width, end - TABLE, {width: 0.4})}${content}` +
                block(0, bottom + 2 + SIZE, notes, {size: SIZE, fill: '#444'}) + blanks(SPACE - 1, ['Виміряв(ла):', 150], ['Підпис:', 127]) + '</g>'
        })), board.name || 'Щит', date);
    }

    return {records, sheets};
})();
if (typeof module !== 'undefined') module.exports = boardProtocol;
