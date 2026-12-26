// What is glued to a board: stickers for its devices at their real size, the list of its lines for the door and tags for its cables.
// The browser and Node.js both load this file. boards-ui.js shows the sheets and saves them as a PDF of their own, agent-commands.js gives them to agents.
//
//   sheets(board, {date}) returns [{title, svg}] like board-diagram.js. One millimetre of the sheet is one millimetre on paper.
//
// Stickers go in the order of the rails. Each has the width of its device, so a strip can be glued whole or cut apart.
const boardLabels = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;
    const diagram = typeof boardDiagram === 'undefined' ? require('./board-diagram.js') : boardDiagram;
    const {say} = typeof printLanguage === 'undefined' ? require('./print-language.js') : printLanguage;
    const {wrap, measure, HEIGHT} = diagram;
    const {MARGIN, TOP, INNER, SPACE, LEADING, RED, GREY, text, block, line, box, table, squeeze, under, finish, cableNames, phaseOf, sourceNames, breakerOf, rcdOf} = diagram.parts;

    // «Л2, Л3, Л4, Л6» → «Л2–Л4, Л6»
    function ranges(lines) {
        const found = [];
        for (const number of lines.map(({number}) => number).sort((a, b) => a - b)) {
            if (found.at(-1)?.[1] === number - 1) found.at(-1)[1] = number;
            else found.push([number, number]);
        }
        return found.map(([first, last]) => first === last ? 'Л' + first : `Л${first}${last === first + 1 ? ', ' : '–'}Л${last}`).join(', ');
    }

    // ---- stickers ----

    const CODE = 2.6;

    // What a sticker says under the designation: the lines of the device, or what it is and the lines of its group.
    // A breaker without lines gets an empty sticker to write on.
    function content(board, device, lines, width, height) {
        const ids = model.below(board, device.id), group = board.lines.filter(line => ids.has(line.device));
        const title = say((model.KINDS[device.kind] || model.KINDS.other).title);
        const texts = lines.map(model.lineTitle);
        if (group.length) texts.push(`${lines.length ? '' : title + ' '}${ranges(group)}`);
        else if (!lines.length && !['breaker', 'rcbo'].includes(device.kind)) texts.push(title);
        const fit = (texts, least) => {
            for (let size = 3.4; size > least; size *= 0.94) {
                const rows = texts.flatMap(value => wrap(value, width, size));
                const isWhole = texts.every(value => value.split(/\s+/).every(word => measure(word, size) <= width));
                if (isWhole && rows.length * size * LEADING <= height) return {size, lines: rows};
            }
            return null;
        };
        const whole = fit(texts, 1.7);
        if (whole) return whole;
        // Names are cut only while each line of the device still has a row. After that the numbers alone say more.
        if (!group.length && lines.length && lines.length * 1.7 * LEADING <= height) return under(lines, width, 1.7, height);
        const short = lines.length || group.length ? ranges([...lines, ...group]) : title;
        const last = fit([short], 1) || squeeze(short, width, 1, Math.floor(height / LEADING));
        return {...last, isCut: last.lines.at(-1)?.endsWith('…')};
    }

    // Rails cut into pieces that fit on the sheet: [{title, devices: [{device, lines, width in mm}]}]
    function strips(board) {
        const pitch = model.pitchOf(board), found = [];
        for (const [i, {devices}] of model.pack(board).entries()) {
            let piece = null, used = 0;
            for (const {device, lines, width} of devices) {
                const own = Math.min(width * pitch, INNER);
                if (!piece || used + own > INNER + 0.01) {
                    found.push(piece = {title: `Ряд ${i + 1}` + (piece ? ', продовження' : ''), devices: []});
                    used = 0;
                }
                piece.devices.push({device, lines, width: own});
                used += own;
            }
        }
        return found;
    }

    function stickers(board, codes) {
        const height = model.labelHeightOf(board), step = height + 7, bottom = 20, cut = [];
        const drawn = strips(board).map(({title, devices}) => {
            let x = 0;
            return text(0, 2.6, title, {size: 2.4, fill: '#444'}) + devices.map(({device, lines, width}) => {
                const inner = width - 2, code = squeeze(codes.get(device.id), inner, CODE, 1);
                const {size, lines: rows, isCut} = content(board, device, lines, inner, height - CODE * LEADING - 2);
                if (isCut) cut.push(codes.get(device.id));
                const sticker = box(x, 4, width, height, {stroke: GREY, width: 0.1}) + block(x + 1, 4.8 + CODE, code.lines, {size: code.size, fill: '#444'}) +
                    block(x + 1, 4.8 + CODE * LEADING + size, rows, {size});
                x += width;
                return sticker;
            }).join('');
        });
        const ruler = line(0, 0, 100, 0) + Array.from({length: 11}, (_, i) => line(i * 10, i % 5 ? -1.5 : -2.5, i * 10, 0)).join('') +
            text(103, 0, 'Ця лінія — 100 мм. Друкуйте в масштабі 100 % («Фактичний розмір») і перевірте її лінійкою.', {size: 2.8});
        const unknown = board.devices.filter(device => !model.isSource(device) && !model.widthOf(device)).map(({id}) => codes.get(id));
        const note = [
            unknown.length && `Ширину не вказано, наліпка найменша: ${unknown.join(', ')}. Розріжте ряд за апаратами.`,
            cut.length && `Не вмістилися номери всіх ліній: ${cut.join(', ')}. Збільште висоту наліпок або допишіть від руки.`
        ].filter(Boolean).map((value, i) => text(0, 6 + i * 4, wrap(value, INNER, 2.8, 1)[0], {size: 2.8, fill: RED})).join('');
        const perSheet = Math.max(1, Math.floor((SPACE - bottom + 3) / step));
        return Array.from({length: Math.ceil(drawn.length / perSheet)}, (_, page) => ({
            title: 'Наліпки',
            content: drawn.slice(page * perSheet, (page + 1) * perSheet).map((strip, i) => `<g transform="translate(${MARGIN} ${TOP + i * step})">${strip}</g>`).join('') +
                `<g transform="translate(${MARGIN} ${HEIGHT - bottom + 3})">${ruler}${note}</g>`
        }));
    }

    // ---- the list of lines ----

    function list(board, survey, codes) {
        const backed = board.lines.filter(own => sourceNames(board, own.device));
        const columns = [
            ['Лінія', 13, own => 'Л' + own.number],
            ['Призначення', 72, own => own.name],
            ['Автомат', 34, own => own.device ? breakerOf(board, model.upstream(board, own.device)) : ''], // unknown, not the one that feeds the board
            ['ПЗВ', 36, own => own.device ? rcdOf(board, model.upstream(board, own.device)) : ''],
            ['Кабель', 30, own => cableNames(survey.lines.get(own.id).types).join(', ')],
            board.lines.some(own => phaseOf(board, own)) && ['Фаза', 11, own => phaseOf(board, own)],
            backed.length && ['Резерв', 22, own => sourceNames(board, own.device)]
        ].filter(Boolean);
        const width = columns.reduce((sum, [, width]) => sum + width, 0), size = 3.2;
        // The first device that every line passes on every supply it has: a meter before it or an SPD beside it changes nothing. Its own upper
        // terminals and what stands beside it stay live, so it is not "the whole board".
        const ways = board.lines.flatMap(({device}) => device ? model.routes(board, device) : [[]]);
        const off = (ways[0] || []).filter(device => board.devices.includes(device) && ['switch', 'breaker', 'rcbo', 'rcd'].includes(device.kind) && ways.every(way => way.includes(device))).at(-1);
        const main = off && `Вимкнути всі лінії: ${codes.get(off.id)}`;
        const kinds = new Set(backed.map(own => sourceNames(board, own.device, undefined, (at, device) => `${say(model.KINDS[device.kind].title).toLowerCase()} ${model.codes(at).get(device.id)}`)));
        const warning = backed.length ? wrap(`Є резервне живлення: ${[...kinds].join(', ')}. Без мережі під напругою можуть бути: ${ranges(backed)}.`, width - 4, size) : [];
        const top = 9 + (warning.length && warning.length * size * LEADING + 1);
        return table(columns, board.lines, {top, bottom: SPACE, size}).map(({content, end}) => {
            const title = wrap(board.name || 'Щит', main ? width / 2 : width - 4, 5, 1)[0];
            const parts = [box(0, 0, width, end, {width: 0.4}), text(2, 6.2, title, {size: 5}), block(2, 9 + size, warning, {size, fill: RED}), content];
            if (main) parts.push(text(width - 2, 6.2, squeeze(main, width / 2 - 6, size, 1).lines[0], {size, align: 1}));
            return {title: 'Перелік ліній', content: `<g transform="translate(${MARGIN} ${TOP})">${parts.join('')}</g>`};
        });
    }

    // ---- tags for cables ----

    // Two tags for every cable that leaves the board: one for its end in the board, one for the other end.
    function tags(board, survey) {
        const WIDTH = 46, HEIGHT = 16, GAP = 0.2, inRow = Math.floor(INNER / WIDTH), inColumn = Math.floor((SPACE - 8) / HEIGHT);
        const all = board.lines.flatMap(own => {
            const cables = model.outgoing(board, own, survey, () => true);
            return cables.flatMap(({title}, i) => Array(2).fill([`${board.name || 'Щит'} · Л${own.number}${cables.length > 1 ? '.' + (i + 1) : ''}`, own.name, title && cableNames([{title, count: 1}])[0]]));
        });
        const drawn = all.map(([code, name, cable], i) => {
            const x = i % inRow * WIDTH, y = 8 + Math.floor(i / inRow) % inColumn * HEIGHT, inner = WIDTH - 3;
            const head = squeeze(code, inner, 3.6, 1), kind = squeeze(cable || '', inner, 2.4, 1), rows = squeeze(name, inner, 2.6, 2);
            return box(x, y, WIDTH - GAP, HEIGHT - GAP, {stroke: GREY, width: 0.1}) + block(x + 1.5, y + 4.4, head.lines, {size: head.size}) + block(x + 1.5, y + 8, rows.lines, {size: rows.size}) +
                block(x + 1.5, y + HEIGHT - 1.4, kind.lines, {size: kind.size, fill: '#444'});
        });
        const perSheet = inRow * inColumn;
        return Array.from({length: Math.ceil(drawn.length / perSheet)}, (_, page) => ({
            title: 'Бирки кабелів',
            content: `<g transform="translate(${MARGIN} ${TOP})">${text(0, 3.4, 'По дві однакові бирки на кабель: на кінець у щиті й на другий кінець.', {size: 2.8, fill: '#444'})}${drawn.slice(page * perSheet, (page + 1) * perSheet).join('')}</g>`
        }));
    }

    function sheets(board, {survey = model.survey(), date = ''} = {}) {
        const codes = model.codes(board);
        return finish([...stickers(board, codes), ...list(board, survey, codes), ...tags(board, survey)], board.name || 'Щит', date);
    }

    return {ranges, strips, sheets};
})();
if (typeof module !== 'undefined') module.exports = boardLabels;
