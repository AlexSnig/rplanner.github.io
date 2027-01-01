// The one-line diagram and the DIN rail of a board as A4 landscape sheets.
// The browser and Node.js both load this file. boards-ui.js shows the sheets and saves them as a PDF, agent-commands.js gives them to agents.
//
//   sheets(board, {date}) returns [{title, svg}], svg = markup measured in millimetres.
//
// The diagram is a tree cut into columns. A device stands above the first thing it feeds, so every column holds whole
// devices, and a long diagram can be cut between any two columns. Symbols follow IEC 60617, where it has one.
const boardDiagram = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;
    const {say} = typeof printLanguage === 'undefined' ? require('./print-language.js') : printLanguage;

    const WIDTH = 297, HEIGHT = 210, MARGIN = 10, TOP = 20;
    const INNER = WIDTH - 2 * MARGIN, SPACE = HEIGHT - MARGIN - TOP;
    const FONT = 'Isocpeur'; // the only font of the PDF library with both «×» and «²», and with Ukrainian letters
    const SIZE = 3, LEADING = 1.12;
    const RED = '#a02d23', GREY = '#8a979d';

    // ---- text ----

    // Widths of the letters of the font as parts of its size.
    const LETTERS = [[0.2, '!.:IijіІ'], [0.27, "',;·()[]l"], [0.32, '1'], [0.4, ' "JcfrtсїЇ²°'], [0.52, '*4BDGHKNOPQRSTUZБВИЙКЛНОПРТУЧЬЭЯамцыЄ«»–…'],
        [0.58, 'ъю#&AMVXY_mwАДМХЦЫжтфшΔΩ'], [0.64, 'ЮЖФШЪщ—'], [0.77, '%@WЩ№']];
    const widths = new Map(LETTERS.flatMap(([width, letters]) => [...letters].map(letter => [letter, width])));
    const measure = (text, size = SIZE) => [...text].reduce((sum, letter) => sum + (widths.get(letter) ?? (/[\u0020-\u04ff]/.test(letter) ? 0.48 : 1)), 0) * size;

    // Splits a text into lines no wider than given. What does not fit into the last line ends with «…».
    function wrap(text, width, size = SIZE, max = Infinity) {
        const lines = [''];
        for (let word of String(text).split(/\s+/).filter(Boolean)) {
            const joined = lines.at(-1) ? lines.at(-1) + ' ' + word : word;
            if (measure(joined, size) <= width) {
                lines[lines.length - 1] = joined;
                continue;
            }
            if (lines.at(-1)) lines.push('');
            for (const letter of word) {
                if (lines.at(-1) && measure(lines.at(-1) + letter, size) > width) lines.push('');
                lines[lines.length - 1] += letter;
            }
        }
        if (lines.length <= max) return lines[0] ? lines : [];
        let last = lines[max - 1];
        while (last && measure(last + '…', size) > width) last = [...last].slice(0, -1).join('');
        return [...lines.slice(0, max - 1), last + '…'];
    }

    // The name and the ratings of a device. Ratings such as «30 мА» stay whole, and none may get lost: a breaker of another
    // type would be bought. So the letters shrink until everything fits into the height, and only then the name is cut.
    function labels(name, parts, width, height) {
        for (let size = SIZE; ; size *= 0.92) {
            const lines = [];
            if (size < 1.6) parts = parts.flatMap(part => part.split(' '));
            for (const part of parts) {
                const joined = lines.length ? lines.at(-1) + ' ' + part : part;
                if (lines.length && measure(joined, size) <= width) lines[lines.length - 1] = joined;
                else lines.push(part);
            }
            const names = wrap(name, width, size, 2), isWhole = !names.at(-1)?.endsWith('…') || size < 2.2;
            const fits = parts.every(part => measure(part, size) <= width) && (names.length + lines.length) * size * LEADING <= height;
            if ((fits && isWhole) || size < 0.8) return {size, names, lines};
        }
    }

    // Shrinks a text until it fits into the given number of lines without breaking a word.
    function squeeze(value, width, size, max) {
        const words = String(value).split(/\s+/);
        const fits = () => words.every(word => measure(word, size) <= width) && wrap(value, width, size).length <= max;
        while (size > 1.2 && !fits()) size *= 0.92;
        return {size, lines: wrap(value, width, size, max), whole: fits()};
    }

    // ---- drawing ----

    const ENTITIES = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'};
    const escaped = text => String(text).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[&<>"]/g, sign => ENTITIES[sign]);
    const n = value => Math.round(value * 100) / 100;
    // The PDF library measures "text-anchor" with another font, so texts are aligned here. "align" = how much of the text is left of x.
    const text = (x, y, value, {size = SIZE, align = 0, fill = '#000'} = {}) =>
        `<text x="${n(x - align * measure(value, size))}" y="${n(y)}" font-family="${FONT}" font-size="${n(size)}" fill="${fill}">${escaped(value)}</text>`;
    const block = (x, y, lines, {size = SIZE, ...options} = {}) => lines.map((line, i) => text(x, y + i * size * LEADING, line, {size, ...options})).join('');
    const path = (d, {stroke = '#000', width = 0.3, dash, fill = 'none'} = {}) =>
        `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
    const line = (x1, y1, x2, y2, options) => path(`M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}`, options);
    const box = (x, y, width, height, options) => path(`M${n(x)} ${n(y)}h${n(width)}v${n(height)}h${n(-width)}Z`, options);

    function sheet(title, content) {
        return {title, content};
    }

    // A table cut into pages: columns are [title, width, text of a record]. Every page has the head and ends at "bottom" at the latest.
    function table(columns, records, {top, bottom, size = 3.2, least = 0}) {
        const width = columns.reduce((sum, [, width]) => sum + width, 0);
        const row = (cells, least) => {
            const rows = cells.map((value, i) => wrap(value, columns[i][1] - 2, size));
            return {rows, height: Math.max(least, Math.max(1, ...rows.map(({length}) => length)) * size * LEADING + 2)};
        };
        const head = {...row(columns.map(([title]) => title), 0), y: top}, pages = [];
        let y = Infinity;
        for (const record of records) {
            const next = row(columns.map(([, , value]) => value(record)), least);
            if (y + next.height > bottom) {
                pages.push([]);
                y = top + head.height;
            }
            pages.at(-1).push({...next, y});
            y += next.height;
        }
        return pages.map(rows => {
            const end = rows.at(-1).y + rows.at(-1).height, parts = [];
            for (const {rows: cells, y} of [head, ...rows]) {
                parts.push(line(0, y, width, y, {width: 0.2}));
                let x = 0;
                for (const [i, [, own]] of columns.entries()) {
                    parts.push(block(x + 1, y + size + 0.8, cells[i], {size, ...y === top && {fill: '#444'}}));
                    x += own;
                }
            }
            let x = 0;
            for (const [, own] of columns.slice(0, -1)) parts.push(line(x += own, top, x, end, {width: 0.2}));
            return {content: parts.join(''), width, end};
        });
    }

    // Numbers the sheets once all of them are known.
    const finish = (list, name, date) => list.map(({title, content}, i) => ({
        title,
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}mm" height="${HEIGHT}mm">` +
            box(0, 0, WIDTH, HEIGHT, {stroke: 'none', fill: '#fff'}) +
            text(MARGIN, 14, wrap(`${name}. ${title}`, 200, 5, 1)[0] || '', {size: 5}) +
            text(WIDTH - MARGIN, 14, [date, `аркуш ${i + 1} з ${list.length}`].filter(Boolean).join(' · '), {align: 1}) +
            line(MARGIN, 16, WIDTH - MARGIN, 16) + content + '</svg>'
    }));

    // ---- symbols ----

    const ROW = 18; // height of a device in the diagram
    const SECOND = 3.4; // from the axis of a change-over switch to its second input

    // Every symbol runs from the top of its row to the bottom, around the axis x.
    function symbol({kind, ...device}, x, y) {
        const frame = (label, below = true) => line(x, y, x, y + 5) + box(x - 4, y + 5, 8, 6) + (below ? line(x, y + 11, x, y + ROW) : '') +
            text(x, y + 9, label, {align: 0.5, size: 2.8});
        if (kind === 'meter') return frame('Wh');
        if (kind === 'voltage_relay') return frame('U');
        if (kind === 'afdd') return frame('ПВДП');
        if (kind === 'inverter') return frame('=/~');
        // A generator is a supply, so nothing comes to it from above.
        if (kind === 'generator') return path(`M${n(x - 4)} ${n(y + 7)}a4 4 0 1 0 8 0a4 4 0 1 0 -8 0`) + text(x, y + 8.1, 'G', {align: 0.5, size: 3.4}) + line(x, y + 11, x, y + ROW);
        // Position 0: the blade stands between input I on the axis and input II on the left.
        if (kind === 'changeover') {
            return line(x, y, x, y + 4.5) + line(x - SECOND, y + 2, x - SECOND, y + 4.5) + line(x - SECOND / 2, y + 5.2, x, y + 11) + line(x, y + 11, x, y + ROW) +
                [0, SECOND].map(at => path(`M${n(x - at - 0.5)} ${n(y + 5)}a0.5 0.5 0 1 0 1 0a0.5 0.5 0 1 0 -1 0`, {fill: '#fff', width: 0.2})).join('');
        }
        if (kind === 'spd') {
            return frame('', false) + line(x, y + 5, x, y + 8.4) + path(`M${n(x - 0.8)} ${n(y + 7.6)}L${n(x)} ${n(y + 9.6)}L${n(x + 0.8)} ${n(y + 7.6)}Z`, {fill: '#000', width: 0.1}) +
                line(x, y + 11, x, y + 14) + line(x - 2, y + 14, x + 2, y + 14) + line(x - 1.3, y + 14.8, x + 1.3, y + 14.8) + line(x - 0.6, y + 15.6, x + 0.6, y + 15.6);
        }
        if (!['breaker', 'rcd', 'rcbo', 'switch', 'contactor'].includes(kind)) return frame('');
        const contact = line(x, y, x, y + 4) + line(x - 2.7, y + 4.8, x, y + 11) + line(x, y + 11, x, y + ROW);
        const cross = line(x - 1, y + 3, x + 1, y + 5) + line(x - 1, y + 5, x + 1, y + 3);
        const ring = path(`M${n(x - 2.2)} ${n(y + 13.5)}a2.2 0.9 0 1 0 4.4 0a2.2 0.9 0 1 0 -4.4 0`) +
            path(`M${n(x - 2.2)} ${n(y + 13.5)}H${n(x - 3.2)}V${n(y + 8)}H${n(x - 1.3)}`, {width: 0.2, dash: '0.8 0.5'});
        return contact + {
            breaker: cross, rcd: ring, rcbo: cross + ring,
            switch: line(x - 1.3, y + 3, x + 1.3, y + 3) + path(`M${n(x - 0.7)} ${n(y + 4)}a0.7 0.7 0 1 0 1.4 0a0.7 0.7 0 1 0 -1.4 0`, {fill: '#fff'}),
            contactor: path(`M${n(x)} ${n(y + 2)}a1 1 0 0 1 0 2`)
        }[kind];
    }

    // ---- the one-line diagram ----

    const COLUMN = 23, HEAD = 19, AXIS = 5, GUTTER = 5; // the gutter holds the numbers of the next sheet

    // Gives every device and line a column and a row. Returns the nodes and the number of columns.
    function layout(board) {
        const nodes = [];
        let columns = 0;
        const place = (node, depth) => {
            nodes.push(Object.assign(node, {depth, column: columns}));
            const id = node.device?.id;
            node.children = !id ? [] : [
                ...board.lines.filter(({device}) => device === id).map(line => ({line})),
                ...board.devices.filter(({from}) => from === id).map(device => ({device}))
            ];
            if (!node.children.length) columns++;
            for (const child of node.children) place(child, depth + 1);
        };
        // Generators and inverters are not joined to the inlet. The one that can be drawn next to its switch comes first, the others last.
        const find = id => board.devices.find(device => device.id === id);
        const isApart = device => model.isSource(device) && !device.from;
        const {second, chain} = secondSupply(board);
        const top = second && [second]; // the switch and what stands above it
        while (top && find(top[0].from)) top.unshift(find(top[0].from));
        const apart = board.devices.filter(isApart).filter(device => device !== chain[0]), first = top?.[0];
        const roots = [first, ...board.devices.filter(device => !device.from && !isApart(device) && device !== first)].filter(Boolean).map(device => ({device}));
        if (second) place({device: chain[0]}, Math.max(0, top.length - 1 - chain.length));
        const shift = second ? Math.max(0, chain.length - top.length + 1) : 0;
        for (const root of roots) place(root, shift);
        for (const device of apart) place({device}, shift);
        for (const line of board.lines.filter(({device}) => !device)) place({line, loose: true}, 0);
        return {nodes, roots, columns, shift, second, depth: Math.max(0, ...nodes.filter(({device}) => device).map(({depth}) => depth + 1))};
    }

    // The change-over switch whose second supply can be drawn beside it, and that supply from the source down. This needs a source that feeds
    // nothing else, and a switch that nothing stands to the left of. All other second supplies are named in words.
    function secondSupply(board) {
        const {devices, lines} = board, find = id => devices.find(device => device.id === id);
        for (const second of devices.filter(({reserve}) => reserve)) {
            const chain = [];
            for (let device = find(second.reserve); device; device = find(device.from)) chain.unshift(device);
            const isAlone = chain.every((device, i) => !lines.some(line => line.device === device.id) && devices.filter(({from}) => from === device.id).length === (i < chain.length - 1 ? 1 : 0)) &&
                devices.filter(({reserve}) => chain.some(({id}) => id === reserve)).length === 1;
            let isLeft = true;
            for (let device = second; device.from; device = find(device.from)) {
                isLeft &&= !lines.some(line => line.device === device.from) && devices.find(({from}) => from === device.from) === device;
            }
            if (isAlone && isLeft && model.isSource(chain[0])) return {second, chain};
        }
        return {second: null, chain: []};
    }

    // What the texts of a device say about the second supply where it is not drawn.
    function secondNames(board, device, codes) {
        const switches = board.devices.filter(({reserve}) => reserve === device.id).map(({id}) => `до ${codes.get(id)}, II`);
        return device.reserve ? [`II від ${codes.get(device.reserve)}`, ...switches] : switches;
    }

    const {hasBreaker, hasRcd} = model;
    // Protection may stand in a board that feeds this one.
    const placed = (board, device) => {
        const {board: own} = model.findDevice(device.id), code = model.codes(own).get(device.id);
        return own === board ? code : `${own.name || 'щит'}: ${code}`;
    };
    // The nearest breaker and RCD on a way of the supply, see boards.routes().
    function breakerOf(board, route) {
        const device = route.find(hasBreaker);
        return device ? [placed(board, device), [device.curve, device.current].filter(Boolean).join('')].join(' ') : '';
    }
    function rcdOf(board, route) {
        const device = route.find(hasRcd);
        return device ? [placed(board, device), device.leakage && `${device.leakage} мА`].filter(Boolean).join(' ') : '';
    }

    // Names of the generators and inverters that can feed what stands behind a device without the grid.
    function sourceNames(board, deviceId, isShown = () => true, nameOf = (own, device) => model.codes(own).get(device.id)) {
        return (deviceId ? model.sourcesOf(board, deviceId) : []).filter(isShown).map(device => {
            const {board: own} = model.findDevice(device.id);
            return (own === board ? '' : (own.name || 'щит') + ': ') + nameOf(own, device);
        }).join(', ');
    }

    const ratingsOf = device => model.ratings(device).split(' · ').filter(Boolean);

    function cableNames(types) {
        return types.map(({title, count}) => say(title).replace(/^Кабель /, '') + (count > 1 ? ` (${count})` : ''));
    }

    // The phase of a line is given by the nearest device that has one, even in a board above. Behind a three-phase device it is unknown.
    function phaseOf(board, line) {
        const known = model.upstream(board, line.device).find(({poles, phase}) => phase || ['3', '3N', '4'].includes(poles));
        return known && !['3', '3N', '4'].includes(known.poles) ? known.phase : '';
    }

    // Rows of the table under the diagram: [title, height, text of a line].
    function rowsOf(board, survey, withReserve) {
        const metres = value => value.toFixed(2).replace('.', ',');
        const data = ({id}) => survey.lines.get(id);
        const fed = line => model.all().filter(({fed_by}) => fed_by === line.id).map(({name}) => `живить ${name || 'щит'}`);
        const places = new Map(board.lines.map(line => [line, model.placesOf(board, line, data(line).cables).map(place => say(place))])), most = Math.max(0, ...[...places.values()].map(({length}) => length));
        const routeOf = line => places.get(line).map((place, i) => i ? place.toLowerCase() : place).join(', ');
        return [
            ['№ лінії', 5, line => 'Л' + line.number],
            ['Назва', 12, line => [line.name, ...fed(line)].filter(Boolean).join(', ')],
            ['Кабель', 12, line => cableNames(data(line).types).join(', ') || 'немає на плані'],
            ['Довжина, м', 5, line => data(line).types.length ? metres(data(line).length) : ''],
            withReserve(1) !== 1 && ['Із запасом, м', 5, line => data(line).types.length ? metres(withReserve(data(line).length)) : ''],
            board.lines.some(line => phaseOf(board, line)) && ['Фаза', 5, line => phaseOf(board, line)],
            board.lines.some(line => sourceNames(board, line.device)) && ['Резерв', 5, line => sourceNames(board, line.device)],
            most && ['Траса', 1.6 + 3.4 * most, routeOf],
            board.lines.some(({laying}) => laying) && ['Прокладання', 15.5, line => say(model.LAYING[line.laying] || '')]
        ].filter(Boolean);
    }

    // What the user has said about the inlet, in short lines. A board behind another one has only an earthing system of its own.
    function supplyOf(board) {
        const {earthing, phases, inlet, allowed} = board, comma = value => String(value).replace('.', ',');
        if (board.fed_by) return earthing ? [earthing] : [];
        return [earthing, phases && {1: '1 фаза', 3: '3 фази'}[phases], ...inlet ? [`автомат ${comma(inlet)} А`, 'до щита'] : [], ...allowed ? ['дозволено', `${comma(allowed)} кВт`] : []].filter(Boolean);
    }

    function diagram(board, survey, withReserve, codes) {
        const {nodes, roots, columns, shift, second, depth} = layout(board);
        const rows = rowsOf(board, survey, withReserve);
        const start = 8, tableTop = start + Math.max(depth, 1) * ROW + 4;
        const height = tableTop + rows.reduce((sum, [, height]) => sum + height, 0);
        const scale = Math.min(1, SPACE / height);
        const perSheet = Math.max(1, Math.floor(((INNER - GUTTER) / scale - HEAD) / COLUMN));
        const count = Math.ceil(columns / perSheet);
        const source = model.findLine(board.fed_by);
        const inlet = source ? `Від ${source.board.name || 'щита'} ${model.lineTitle(source.line)}` : 'Ввід';

        // Lines that join a device with what it feeds: y, first and last column, name of the source.
        const grid = start + shift * ROW; // where the inlet meets the first devices
        const buses = [{node: null, y: grid, children: roots.map(({device}) => nodes.find(node => node.device === device)), name: inlet}, ...nodes.filter(({children}) => children.length)
            .map(node => ({y: start + (node.depth + 1) * ROW, children: node.children, name: codes.get(node.device.id)}))]
            .filter(({children}) => children.length).map(bus => ({...bus, from: bus.children[0].column, to: bus.children.at(-1).column}));

        return Array.from({length: count}, (_, page) => {
            const first = page * perSheet, last = Math.min(first + perSheet, columns) - 1;
            const left = column => HEAD + (column - first) * COLUMN, axis = column => left(column) + AXIS;
            const right = left(last + 1);
            const parts = [];
            const at = second ? 1 : 0; // the column of the inlet
            if (page === 0) {
                parts.push(block(axis(at) - 1.5, 3, wrap(inlet, HEAD + AXIS - 2, SIZE, 2), {align: 1}));
                if (roots.length) parts.push(line(axis(at), 0, axis(at), grid));
                // Above the row titles nothing else is drawn on this sheet. The least height, of one device, has room for five of the six lines.
                const lines = supplyOf(board), top = 3 + 2 * SIZE * LEADING, size = Math.min(2.6, (tableTop - top - 1) / LEADING / Math.max(lines.length, 1));
                parts.push(block(0, top + size, lines.map(value => wrap(value, HEAD - 1, size, 1)[0]), {size, fill: '#444'}));
            }
            if (page === 0 && second) {
                const y = start + nodes.find(({device}) => device === second).depth * ROW;
                parts.push(line(axis(0), y, axis(0), y + 2), line(axis(0), y + 2, axis(1) - SECOND, y + 2));
            }
            for (const {y, from, to, name} of buses) {
                if (to < first || from > last || from === to) continue;
                parts.push(line(from < first ? HEAD - 1 : axis(from), y, to > last ? right : axis(to), y, {width: 0.6}));
                if (to > last) parts.push(text(right + 0.5, y + 1, `арк. ${page + 2}`, {size: 2}));
                if (from < first) parts.push(block(HEAD - 2, y - 0.5, [wrap(name, HEAD - 2, 2.6, 1)[0], `арк. ${page}`], {size: 2.6, align: 1}));
            }
            for (const {device, line: own, loose, depth, column} of nodes) {
                if (column < first || column > last) continue;
                const x = axis(column), y = start + depth * ROW;
                if (device) {
                    const {size, names, lines} = labels(codes.get(device.id), [...ratingsOf(device), ...second && (device === second || device.id === second.reserve) ? [] : secondNames(board, device, codes)], COLUMN - 2 * AXIS - 0.5, ROW - 1);
                    parts.push(symbol(device, x, y), block(x + AXIS, y + 1 + size, [...names, ...lines], {size}));
                } else if (own) {
                    if (loose) parts.push(block(x + 1.5, tableTop - 12, wrap('апарат не вибрано', COLUMN - AXIS - 2), {fill: RED}));
                    parts.push(line(x, loose ? tableTop - 15 : y, x, tableTop - 2, loose ? {stroke: RED, dash: '1.5 1'} : {}),
                        path(`M${n(x - 0.9)} ${n(tableTop - 2.4)}L${n(x)} ${n(tableTop)}L${n(x + 0.9)} ${n(tableTop - 2.4)}Z`, {fill: loose ? RED : '#000', width: 0.1}));
                }
            }
            const lineAt = new Map(nodes.filter(({line}) => line).map(({line, column}) => [column, line]));
            let y = tableTop;
            for (const [title, height, value] of rows) {
                parts.push(line(0, y, right, y), text(1, y + 3.6, title, {fill: '#444'}));
                for (let column = first; column <= last; column++) {
                    const own = lineAt.get(column);
                    if (own) parts.push(block(left(column) + 1, y + 3.6, wrap(value(own), COLUMN - 2, SIZE, Math.floor(height / (SIZE * LEADING)))));
                }
                y += height;
            }
            parts.push(line(0, y, right, y), line(0, tableTop, 0, y));
            for (let column = first; column <= last + 1; column++) parts.push(line(left(column), tableTop, left(column), y));
            return sheet('Однолінійна схема', `<g transform="translate(${MARGIN} ${TOP}) scale(${Math.floor(scale * 1000) / 1000})">${parts.join('')}</g>`);
        });
    }

    // ---- the DIN rail ----

    const BODY = 34, UNDER = 17, PITCH = 57;

    // Lines under a device. When there is no room for all names, each is cut, and only many lines are left with numbers alone.
    // A number is never cut: «Л1…» could be any of ten lines.
    function under(lines, width, size, height = UNDER - 1) {
        const rows = Math.floor(height / (size * LEADING)), each = Math.floor(rows / lines.length);
        const whole = lines.flatMap(line => wrap(model.lineTitle(line), width, size));
        if (whole.length <= rows && lines.every(({number}) => measure('Л' + number, size) <= width)) return {size, lines: whole};
        const cut = each ? lines.map(line => wrap(model.lineTitle(line), width, size, each)) : [];
        if (cut.length && cut.every(([first], i) => first.split(/[ …]/)[0] === 'Л' + lines[i].number)) return {size, lines: cut.flat()};
        return squeeze(lines.map(({number}) => 'Л' + number).join(', '), width, size, rows);
    }

    function rail(board, codes) {
        if (!board.devices.some(device => !model.isSource(device))) return [];
        const rows = model.pack(board);
        const module = Math.min(17.5, INNER / Math.max(...rows.map(({used, places}) => Math.max(used, places || 0)), 1));
        const size = Math.max(1.6, Math.min(SIZE, module * 0.22)); // of the texts beside devices
        const unknown = board.devices.filter(device => !model.isSource(device) && !model.widthOf(device)).map(({id}) => codes.get(id));
        const amount = value => String(n(value)).replace('.', ',');
        const drawn = rows.map(({devices, used, places, extra}, i) => {
            const y = 4, parts = [text(0, 2.6, `Ряд ${i + 1}` + (extra ? '. У щиті немає стільки місць' : ''), {size: 2.8, fill: extra ? RED : '#444'})];
            const end = Math.max(used, places || 0) * module;
            for (const at of [0.42, 0.58]) parts.push(line(0, y + BODY * at, end, y + BODY * at, {stroke: GREY}));
            for (const {device, lines, width, at} of devices) {
                const x = at * module + 0.7, inner = width * module - 1.4, sure = model.widthOf(device);
                // Not the word «резерв»: on a breaker it means a spare one.
                const others = sourceNames(board, device.id, ({id}) => id !== device.from && id !== device.reserve);
                const {size, names, lines: ratings} = labels(codes.get(device.id), [...ratingsOf(device), ...sure ? [] : ['ширина?'], ...others ? ['і від ' + others] : []], inner, BODY - 12);
                // The neutral of a group must not meet that of another group, and on the rail the groups stand side by side.
                const feeders = [device.from && 'від ' + codes.get(device.from), device.reserve && 'II від ' + codes.get(device.reserve)].filter(Boolean).join(', ');
                const source = feeders ? squeeze(feeders, inner, size, 2) : {size, lines: []};
                const sourceTop = BODY - 1.2 - (source.lines.length - 1) * source.size * LEADING;
                const kind = say((model.KINDS[device.kind] || model.KINDS.other).title);
                const room = Math.floor((sourceTop - source.size - 1) / (size * LEADING)) - names.length - ratings.length;
                const title = room > 0 && kind.split(' ').every(word => measure(word, size) <= inner) ? wrap(kind, inner, size, room) : [];
                const own = lines.length ? under(lines, inner, size) : {size, lines: []};
                parts.push(box(at * module + 0.2, y, width * module - 0.4, BODY, {fill: '#fff', ...!sure && {dash: '1.5 1'}}),
                    block(x, y + 1 + size, [...names, ...title, ...ratings], {size}));
                parts.push(block(x, y + sourceTop, source.lines, {size: source.size, fill: '#444'}), block(x, y + BODY + 1 + own.size, own.lines, {size: own.size}));
            }
            if (places > used) {
                parts.push(box(used * module + 0.2, y, (places - used) * module - 0.4, BODY, {stroke: GREY, dash: '1.5 1', fill: '#fff'}),
                    block(used * module + 0.9, y + size * 1.3, wrap(`вільно ${amount(places - used)}`, (places - used) * module - 1.4, size, 3), {size, fill: '#444'}));
            }
            return parts.join('');
        });
        const perSheet = Math.floor(SPACE / PITCH);
        const note = unknown.length ? text(MARGIN, HEIGHT - 6, wrap(`Ширину не вказано, показано найменшу: ${unknown.join(', ')}`, INNER, SIZE, 1)[0], {fill: RED}) : '';
        return Array.from({length: Math.ceil(drawn.length / perSheet)}, (_, page) => sheet('DIN-рейка',
            drawn.slice(page * perSheet, (page + 1) * perSheet).map((row, i) => `<g transform="translate(${MARGIN} ${TOP + i * PITCH})">${row}</g>`).join('') + note));
    }

    function sheets(board, {survey = model.survey(), withReserve = metres => metres, date = ''} = {}) {
        if (!board.devices.length && !board.lines.length) return [];
        const codes = model.codes(board);
        return finish([...diagram(board, survey, withReserve, codes), ...rail(board, codes)], board.name || 'Щит', date);
    }

    return {
        WIDTH, HEIGHT, FONT, measure, wrap, labels, layout, sheets,
        parts: {MARGIN, TOP, INNER, SPACE, LEADING, RED, GREY, text, block, line, box, table, squeeze, under, finish, cableNames, phaseOf, sourceNames, placed, breakerOf, rcdOf} // for board-labels.js and board-protocol.js
    };
})();
if (typeof module !== 'undefined') module.exports = boardDiagram;
