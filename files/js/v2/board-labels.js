// What is glued to a board: stickers for its devices at their real size and the list of its lines for the door.
// The browser and Node.js both load this file. boards-ui.js shows the sheets and saves them as a PDF of their own, agent-commands.js gives them to agents.
//
//   sheets(board, {date}) returns [{title, svg}] like board-diagram.js. One millimetre of the sheet is one millimetre on paper.
//
// Stickers go in the order of the rails. Each has the width of its device, so a strip can be glued whole or cut apart.
const boardLabels = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;
    const diagram = typeof boardDiagram === 'undefined' ? require('./board-diagram.js') : boardDiagram;
    const {wrap, measure, HEIGHT} = diagram;
    const {MARGIN, TOP, INNER, SPACE, LEADING, RED, GREY, text, block, line, box, squeeze, under, finish, cableNames, phaseOf, sourceNames} = diagram.parts;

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
        const title = (model.KINDS[device.kind] || model.KINDS.other).title;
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
        return fit([short], 1) || squeeze(short, width, 1, Math.floor(height / LEADING));
    }

    // Rails cut into pieces that fit on the sheet: [{title, devices: [{device, lines, width in mm}]}]
    function strips(board) {
        const pitch = model.pitchOf(board), found = [];
        for (const [i, {devices}] of model.pack(board).entries()) {
            let piece = null, used = 0;
            for (const {device, lines, width} of devices) {
                const own = Math.min(width * pitch, INNER);
                if (!piece || used + own > INNER + 0.01) {
                    found.push(piece = {title: `Ряд ${i + 1}` + (piece ? ', продолжение' : ''), devices: []});
                    used = 0;
                }
                piece.devices.push({device, lines, width: own});
                used += own;
            }
        }
        return found;
    }

    function stickers(board, codes) {
        const height = model.labelHeightOf(board), step = height + 7, bottom = 16;
        const drawn = strips(board).map(({title, devices}) => {
            let x = 0;
            return text(0, 2.6, title, {size: 2.4, fill: '#444'}) + devices.map(({device, lines, width}) => {
                const inner = width - 2, code = squeeze(codes.get(device.id), inner, CODE, 1);
                const {size, lines: rows} = content(board, device, lines, inner, height - CODE * LEADING - 2);
                const sticker = box(x, 4, width, height, {stroke: GREY, width: 0.1}) + block(x + 1, 4.8 + CODE, code.lines, {size: code.size, fill: '#444'}) +
                    block(x + 1, 4.8 + CODE * LEADING + size, rows, {size});
                x += width;
                return sticker;
            }).join('');
        });
        const ruler = line(0, 0, 100, 0) + Array.from({length: 11}, (_, i) => line(i * 10, i % 5 ? -1.5 : -2.5, i * 10, 0)).join('') +
            text(103, 0, 'Эта линия — 100 мм. Печатайте в масштабе 100 % («Фактический размер») и проверьте её линейкой.', {size: 2.8});
        const unknown = board.devices.filter(device => !model.isSource(device) && !model.widthOf(device)).map(({id}) => codes.get(id));
        const note = unknown.length ? text(0, 6, wrap(`Ширина не указана, наклейка наименьшая: ${unknown.join(', ')}. Разрежьте ряд по аппаратам.`, INNER, 2.8, 1)[0], {size: 2.8, fill: RED}) : '';
        const perSheet = Math.max(1, Math.floor((SPACE - bottom + 3) / step));
        return Array.from({length: Math.ceil(drawn.length / perSheet)}, (_, page) => ({
            title: 'Наклейки',
            content: drawn.slice(page * perSheet, (page + 1) * perSheet).map((strip, i) => `<g transform="translate(${MARGIN} ${TOP + i * step})">${strip}</g>`).join('') +
                `<g transform="translate(${MARGIN} ${HEIGHT - bottom + 3})">${ruler}${note}</g>`
        }));
    }

    // ---- the list of lines ----

    const hasBreaker = ({kind, curve}) => kind === 'breaker' || kind === 'rcbo' || (kind === 'afdd' && Boolean(curve));
    const hasRcd = ({kind, leakage}) => kind === 'rcd' || Boolean(leakage);

    function list(board, survey, codes) {
        // Protection may stand in a board that feeds this one.
        const nameOf = device => {
            const {board: own} = model.findDevice(device.id);
            return own === board ? codes.get(device.id) : `${own.name || 'щит'}: ${model.codes(own).get(device.id)}`;
        };
        const find = (own, test) => model.upstream(board, own.device).find(test);
        const breaker = own => {
            const device = find(own, hasBreaker);
            return device ? [nameOf(device), [device.curve, device.current].filter(Boolean).join('')].join(' ') : '';
        };
        const rcd = own => {
            const device = find(own, hasRcd);
            return device ? [nameOf(device), device.leakage && `${device.leakage} мА`].filter(Boolean).join(' ') : '';
        };
        const backed = board.lines.filter(own => sourceNames(board, own.device));
        const columns = [
            ['Линия', 13, own => 'Л' + own.number],
            ['Назначение', 72, own => own.name],
            ['Автомат', 34, breaker],
            ['УЗО', 36, rcd],
            ['Кабель', 30, own => cableNames(survey.lines.get(own.id).types).join(', ')],
            board.lines.some(own => phaseOf(board, own)) && ['Фаза', 11, own => phaseOf(board, own)],
            backed.length && ['Резерв', 22, own => sourceNames(board, own.device)]
        ].filter(Boolean);
        const width = columns.reduce((sum, [, width]) => sum + width, 0), size = 3.2;
        const row = cells => {
            const rows = cells.map((value, i) => wrap(value, columns[i][1] - 2, size));
            return {rows, height: Math.max(1, ...rows.map(({length}) => length)) * size * LEADING + 2};
        };
        const roots = board.devices.filter(({from}) => !from);
        // All lines go off with one device only when nothing stands beside it. Its own upper terminals stay live, so it is not "the whole board".
        // A generator or an inverter in the board keeps its lines alive when the inlet is off.
        const main = !board.devices.some(model.isSource) && roots.length === 1 && ['switch', 'breaker', 'rcbo', 'rcd'].includes(roots[0].kind) && board.lines.every(({device}) => device) &&
            `Отключить все линии: ${codes.get(roots[0].id)}`;
        const kinds = new Set(backed.map(own => sourceNames(board, own.device, undefined, (at, device) => `${model.KINDS[device.kind].title.toLowerCase()} ${model.codes(at).get(device.id)}`)));
        const warning = backed.length ? wrap(`Есть резервное питание: ${[...kinds].join(', ')}. Без сети под напряжением могут быть: ${ranges(backed)}.`, width - 4, size) : [];
        const head = row(columns.map(([title]) => title)), top = 9 + (warning.length && warning.length * size * LEADING + 1);
        const pages = [];
        let y = Infinity;
        for (const own of board.lines) {
            const next = row(columns.map(([, , value]) => value(own)));
            if (y + next.height > SPACE) {
                pages.push([]);
                y = top + head.height;
            }
            pages.at(-1).push({...next, y});
            y += next.height;
        }
        return pages.map(rows => {
            const end = rows.at(-1).y + rows.at(-1).height, parts = [box(0, 0, width, end, {width: 0.4})];
            const title = wrap(board.name || 'Щит', main ? width / 2 : width - 4, 5, 1)[0];
            parts.push(text(2, 6.2, title, {size: 5}));
            if (main) parts.push(text(width - 2, 6.2, squeeze(main, width / 2 - 6, size, 1).lines[0], {size, align: 1}));
            parts.push(block(2, 9 + size, warning, {size, fill: RED}));
            for (const {rows: cells, y, height} of [{...head, y: top}, ...rows]) {
                parts.push(line(0, y, width, y, {width: 0.2}));
                let x = 0;
                for (const [i, [, own]] of columns.entries()) {
                    parts.push(block(x + 1, y + size + 0.8, cells[i], {size, ...y === top && {fill: '#444'}}));
                    x += own;
                }
            }
            let x = 0;
            for (const [, own] of columns.slice(0, -1)) parts.push(line(x += own, top, x, end, {width: 0.2}));
            return {title: 'Перечень линий', content: `<g transform="translate(${MARGIN} ${TOP})">${parts.join('')}</g>`};
        });
    }

    function sheets(board, {survey = model.survey(), date = ''} = {}) {
        const codes = model.codes(board);
        return finish([...stickers(board, codes), ...list(board, survey, codes)], board.name || 'Щит', date);
    }

    return {ranges, strips, sheets};
})();
if (typeof module !== 'undefined') module.exports = boardLabels;
