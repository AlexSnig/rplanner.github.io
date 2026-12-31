// What to buy for a board and its lines: devices with their Hager articles, comb busbars, N and PE bars, blanks, WAGO connectors for the junction
// boxes and for the earth in the back boxes of sockets.
// The browser and Node.js both load this file. boards-ui.js shows the sheets and saves them as a PDF of their own, agent-commands.js gives them to agents.
//
//   parts(board, {survey}) returns {devices, combs, bars, blanks, connectors, warnings}
//   sheets(board, {survey, date}) returns [{title, svg}] like board-diagram.js
//
// Articles, poles, currents and widths were read in the Ukrainian catalogue, https://hager.com/ua/catalog, on 26.12.2026. An article is
// given only for an exact match. Do not add one that you have not seen there.
const boardParts = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;
    const checks = typeof boardChecks === 'undefined' ? require('./board-checks.js') : boardChecks;
    const diagram = typeof boardDiagram === 'undefined' ? require('./board-diagram.js') : boardDiagram;
    const {say} = typeof printLanguage === 'undefined' ? require('./print-language.js') : printLanguage;
    const {MARGIN, TOP, INNER, SPACE, LEADING, RED, block, box, table, finish} = diagram.parts;

    // ---- the catalogue ----

    // MCN316 is a breaker of 3 poles and 16 A. The series with 6 kA goes first, 10 kA is taken where it has no such breaker.
    const BREAKERS = [
        {series: 'MBN', curve: 'B', breaking: 6, 1: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 2: [6, 10, 13, 16, 20, 25, 32, 50, 63], 3: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63]},
        {series: 'MCN', curve: 'C', breaking: 6, 1: [6, 10, 13, 16, 20, 25, 40, 50, 63], 2: [6, 10, 16, 20, 25, 32, 40, 50], 3: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 4: [6, 10, 16, 20, 25, 32, 40, 50, 63]},
        {series: 'NBN', curve: 'B', breaking: 10, 1: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 2: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 3: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63]},
        {series: 'NCN', curve: 'C', breaking: 10, 1: [4, 6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 2: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 3: [6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 4: [2, 4, 6, 10, 13, 16, 20, 25, 32, 40, 50, 63]},
        {series: 'NDN', curve: 'D', breaking: 10, 1: [2, 4, 6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 2: [2, 4, 6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 3: [2, 6, 10, 13, 16, 20, 25, 32, 40, 50, 63], 4: [2, 4, 6, 10, 13, 16, 20, 25, 32, 40, 50, 63]}
    ];
    // Hager writes 2P and 1P+N, 4P and 3P+N for the same RCD, so the poles are counted here. QC has terminals without screws.
    const OTHERS = {
        breaker: {'1N C10': 'MLN510'},
        rcd: { // poles, current, leakage, type, S = selective
            '2 25 30 A': 'CDA225D', '2 40 30 A': 'CDA240D', '2 63 30 A': 'CDS263D QC', '2 16 30 A': 'CDA516D', '2 16 10 A': 'CCA216D', '2 25 10 A': 'CCA225D',
            '4 25 30 A': 'CDA425D', '4 40 30 A': 'CDA440D', '4 63 30 A': 'CDS463D QC', '4 80 30 A': 'CDA680C', '4 100 30 A': 'CDA684C', '4 125 30 A': 'CDA690C',
            '2 40 30 F': 'CDF540D', '2 63 30 F': 'CDF563D', '4 25 30 F': 'CDF625D', '4 40 30 F': 'CDF640D', '4 63 30 F': 'CDF663D',
            '2 25 30 B': 'CDB525D', '4 25 30 B': 'CDB625D', '4 40 30 B': 'CDB640E', '4 63 30 B': 'CDB663E',
            '4 63 100 A': 'CEA663D', '4 100 100 A': 'CEA684D', '4 40 100 A S': 'CNA440D',
            '4 40 300 A': 'CFA640D', '4 63 300 A': 'CFA663D', '4 80 300 A': 'CFA680C', '4 100 300 A': 'CFA684C', '4 125 300 A': 'CFA690C',
            '2 63 300 A S': 'CPH563C', '4 63 300 A S': 'CPH663D', '4 80 300 A S': 'CPH680C', '4 100 300 A S': 'CPH684C', '4 125 300 A S': 'CPH690C'
        },
        rcbo: {
            '2 C6 30 A': 'ADA556D', '2 C10 30 A': 'ADA560D', '2 C13 30 A': 'ADS963D QC', '2 C16 30 A': 'ADA566D', '2 C20 30 A': 'ADS970D QC', '2 C25 30 A': 'ADA575D', '2 C32 30 A': 'ADA982D', '2 C40 30 A': 'ADA990D',
            '2 B10 30 A': 'ADS910D QC', '2 B13 30 A': 'ADS913D QC', '2 B16 30 A': 'ADS916D QC', '2 B32 30 A': 'ADA532D', '2 B16 10 A': 'ACS916D QC', '2 C16 10 A': 'ACS966D QC'
        },
        afdd: {'2 B13': 'ARC913D', '2 C10': 'ARC960D', '2 C13 30 A': 'ARF963D', '2 C16 30 A': 'ARF966D'},
        switch: {'1 40': 'SBN140', '1 63': 'SBN163', '2 16': 'SBN216', '2 40': 'SBN240', '2 63': 'SBN263', '3 40': 'SBN340', '3 63': 'SBN363', '4 63': 'SBN463'},
        spd: {'2 1+2': 'SPA911', '3 1+2': 'SPA930', '4 1+2': 'SPA931', '4 2': 'SPB413'},
        contactor: {'2 25': 'ESC225', '2 40': 'ESC240', '4 25': 'ESC425', '4 40': 'ESC440', '4 63': 'ESC463'}
    };
    // Modules of the kinds whose width the model does not derive from the poles.
    const WIDTHS = {rcbo: () => 2, afdd: article => article.startsWith('ARF') ? 3 : 2, contactor: article => ({ESC225: 1, ESC425: 2}[article] || 3), breaker: article => article === 'MLN510' ? 1 : 0};

    // Fork busbars KDN by poles: the usual one of 12 modules and the long one to cut.
    const COMBS = {
        1: {short: ['KDN180A', 80, 12], long: ['KDN163B', 63, 57]}, 2: {short: ['KDN263A', 63, 12], long: ['KDN263B', 63, 56]},
        3: {short: ['KDN363A', 63, 12], long: ['KDN363B', 63, 57]}, 4: {short: ['KDN480A', 80, 12], long: ['KDN463B', 63, 57]}
    };
    const HOLES = [8, 12]; // ordinary bars, the owner uses these two
    const TERMINALS = {N: [[7, 'KM07N'], [11, 'KM11N']], PE: [[7, 'KM07E'], [25, 'KM25E']]};

    const THREE = ['3', '3N', '4'];
    const polesOf = ({poles}) => ({'1N': 2, '3N': 4})[poles] || Number(poles) || 0;

    // {article, width} of the exact device, or null. The breaking capacity is known only for breakers: when somebody asks for a certain one,
    // the article has to have it.
    function hager(device) {
        const {kind, current, curve = '', leakage, rcd_type: type, selective} = device, poles = polesOf(device);
        const others = OTHERS[kind] || {}, rated = curve + (current ?? '');
        const key = {
            breaker: `${device.poles} ${rated}`, rcd: `${poles} ${current} ${leakage} ${type}${selective ? ' S' : ''}`, rcbo: `${poles} ${rated} ${leakage} ${type}${selective ? ' S' : ''}`,
            afdd: [poles, rated, leakage, leakage && type].filter(Boolean).join(' '), switch: `${poles} ${current}`, contactor: `${poles} ${current}`, spd: `${poles} ${device.spd_type}`
        }[kind];
        let article = Object.hasOwn(others, key) ? others[key] : null;
        if (!article && kind === 'breaker') {
            const found = BREAKERS.find(row => row.curve === curve && row[device.poles]?.includes(current) && !(device.breaking > row.breaking));
            if (found) return {article: `${found.series}${device.poles}${String(current).padStart(2, '0')}`, breaking: found.breaking, width: poles};
        }
        return article && !device.breaking ? {article, width: WIDTHS[kind]?.(article) || poles} : null;
    }

    const {widthOf} = model;
    const calculator = () => typeof circuitCalc === 'undefined' ? require('./circuit-calc.js') : circuitCalc;

    // ---- busbars ----

    // Neighbours on a rail that one busbar can feed: the same device feeds them, and each takes a module per pole.
    // One pole behind a three-phase device goes to the busbar of three phases. Devices of 1P+N there would need another busbar.
    function combOf(board, device) {
        const poles = polesOf(device), feeder = board.devices.find(({id}) => id === device.from);
        if (!feeder || !poles || widthOf(device) !== poles || !['breaker', 'rcd', 'rcbo', 'afdd', 'switch'].includes(device.kind)) return null;
        const isThree = THREE.includes(feeder.poles);
        if (poles === 2 && isThree) return null;
        return poles === 1 && isThree ? 3 : poles;
    }

    // The fewest busbars of "size" modules to cut the pieces from. The pieces go from the longest to the shortest.
    function cut(pieces, size) {
        for (let count = Math.ceil(pieces.reduce((sum, own) => sum + own, 0) / size); count < pieces.length; count++) {
            const left = Array(count).fill(size);
            let steps = 1e5; // enough for any real board
            const place = i => i === pieces.length || steps-- > 0 && left.some((rest, at) => {
                if (rest < pieces[i] || left.indexOf(rest) < at) return false; // the same as with an earlier busbar
                left[at] -= pieces[i];
                if (place(i + 1)) return true;
                left[at] = rest;
                return false;
            });
            if (place(0)) return count;
        }
        return pieces.length;
    }

    function combs(board, codes, warnings) {
        const runs = [];
        for (const {devices} of model.pack(board)) {
            let run = null;
            for (const {device} of devices) {
                const poles = combOf(board, device);
                if (!run || !poles || run.poles !== poles || run.from !== device.from) run = poles ? {poles, from: device.from, length: 0, devices: []} : null;
                if (!run) continue;
                if (!run.devices.length) runs.push(run);
                run.devices.push({device, at: run.length});
                run.length += poles === 3 ? polesOf(device) : poles;
            }
        }
        const list = [];
        for (const poles of [1, 2, 3, 4]) {
            const own = runs.filter(run => run.poles === poles && run.devices.length > 1).sort((a, b) => b.length - a.length);
            if (!own.length) continue;
            for (const {devices, from} of own) {
                // The teeth go L1, L2, L3 in turn, so the phases given to the devices have to go the same way.
                const starts = devices.filter(({device}) => polesOf(device) === 1 && /^L[123]$/.test(device.phase)).map(({device, at}) => (Number(device.phase[1]) + 2 * at) % 3);
                if (poles === 3 && new Set(starts).size > 1) warnings.push(`Фази ${codes.get(devices[0].device.id)}–${codes.get(devices.at(-1).device.id)} не йдуть по черзі L1, L2, L3: триполюсна гребінка їх змінить.`);
                const phases = new Set(devices.map(({device}) => device.phase).filter(Boolean));
                if (poles < 3 && phases.size > 1) warnings.push(`${codes.get(devices[0].device.id)}–${codes.get(devices.at(-1).device.id)}: указано фази ${[...phases].sort().join(' і ')}, а спільна гребінка дасть їм одну.`);
                const feeder = board.devices.find(({id}) => id === from);
                const limits = [feeder, ...model.upstream(board, from).filter(({kind}) => ['breaker', 'rcbo'].includes(kind))].map(({current}) => Number(current)).filter(Boolean);
                const [, rated] = COMBS[poles][own[0].length > 12 ? 'long' : 'short'];
                if (limits.length && Math.min(...limits) > rated) warnings.push(`${codes.get(from)}: ${Math.min(...limits)} А більше за струм гребінки ${rated} А.`);
            }
            const [article, , places] = COMBS[poles][own[0].length > 12 ? 'long' : 'short'];
            list.push({poles, places, article, count: cut(own.map(({length}) => length), places), pieces: own.map(({length}) => length), feeds: own.map(({from}) => codes.get(from))});
        }
        return list;
    }

    // ---- N and PE ----

    const hasNeutral = ({kind, poles}) => poles ? ['1N', '2', '3N', '4'].includes(poles) : ['rcd', 'rcbo'].includes(kind);
    const isRcd = device => hasNeutral(device) && checks.hasRcd(device);

    // The fewest and then the smallest pieces for so many wires, big ones first. Two pieces are joined by a wire that takes a place in each.
    function fit(needed, sizes) {
        const sum = list => list.reduce((sum, own) => sum + own, 0);
        const sets = (count, most) => count ? sizes.filter(size => size <= most).flatMap(size => sets(count - 1, size).map(rest => [size, ...rest])) : [[]];
        for (let count = 1; ; count++) {
            const found = sets(count, Infinity).filter(set => sum(set) - 2 * (count - 1) >= needed).sort((a, b) => sum(a) - sum(b));
            if (found.length) return found[0];
        }
    }
    const barsFor = needed => fit(needed, HOLES);

    // One conductor in a hole. Behind an RCD the neutrals stay apart from all others, so each RCD with several of them has its own bar.
    // A line of a device that switches the neutral, such as a 1P+N one, is connected to the device itself.
    function bars(board, survey, codes) {
        const found = new Map([[null, []]]);
        const put = (owner, what, count = 1) => found.set(owner, [...found.get(owner) || [], ...Array(count).fill(what)]);
        const groupOf = route => route.find(isRcd)?.id ?? null;
        const inlets = board.devices.filter(device => !device.from && device.kind !== 'spd' && !model.isSource(device));
        for (const device of board.devices) {
            if (model.isSource(device) || !hasNeutral(device) || device === inlets[0]) continue;
            put(device.from ? groupOf(model.upstream(board, device.from)) : null, codes.get(device.id));
        }
        // The electronics of a voltage relay and the coil of a contactor need a neutral too when only the phase goes through.
        for (const device of board.devices) {
            if (['contactor', 'voltage_relay'].includes(device.kind) && !hasNeutral(device)) put(device.from ? groupOf(model.upstream(board, device.from)) : null, codes.get(device.id));
        }
        let earths = 1 + board.devices.filter(({kind}) => kind === 'spd').length; // the inlet and the surge protection
        for (const line of board.lines) {
            const cables = model.outgoing(board, line, survey), device = board.devices.find(({id}) => id === line.device);
            earths += cables.filter(({type}) => !type.startsWith('wire_2_')).length;
            if (device && (!hasNeutral(device) || device.kind === 'rcd')) put(groupOf(model.upstream(board, device.id)), 'Л' + line.number, cables.length);
        }
        const list = [...found].filter(([, wires]) => wires.length > 1).map(([owner, wires]) => ({kind: 'N', of: owner && codes.get(owner), needed: wires.length + 1}));
        if (board.lines.length) list.push({kind: 'PE', of: null, needed: earths});
        return list.map(bar => ({...bar, holes: barsFor(bar.needed), article: TERMINALS[bar.kind].find(([holes]) => holes >= bar.needed)?.[1] || null}));
    }

    // ---- junction boxes and back boxes ----

    // WAGO 221 by the thickest wire, mm², https://www.wago.com/global/p/221-412 and so on: for 2, 3 and 5 conductors.
    const WAGO = [{upTo: 4, articles: {2: '221-412', 3: '221-413', 5: '221-415'}}, {upTo: 6, articles: {2: '221-612', 3: '221-613', 5: '221-615'}}];

    // Conductors that meet in a box, a number for every joint. The phase goes to the switches and to what has no key of its own; the neutral
    // and the earth pass the switches by; from every key a wire comes back and goes on to its lamps. Which key feeds which lamp cable is
    // not known, so they are shared out evenly. Cables of one phase share the three phases of a feeder in the same way.
    function joints(ends, isThree) {
        const total = list => list.reduce((sum, own) => sum + own, 0), share = (count, parts) => Array.from({length: parts}, (_, i) => Math.floor(count / parts) + (i < count % parts ? 1 : 0));
        const switches = ends.filter(({to}) => to === 'switch'), keys = total(switches.map(({keys}) => keys));
        const lamps = keys ? ends.filter(({to}) => to === 'lamp') : [], others = ends.filter(end => !switches.includes(end) && !lamps.includes(end));
        if (!keys && ends.length === 2) return Array(Math.min(...ends.map(({cores}) => cores))).fill(2); // one cable goes on as another, core by core
        const wide = isThree ? others.filter(({cores}) => cores > 3).length : 0, single = others.length - wide + switches.length;
        const earth = [...others, ...lamps].filter(({cores}) => cores > 2).length + switches.filter(({cores, keys}) => cores > keys + 1).length;
        const back = Math.max(keys, total(lamps.map(({cores}) => cores > 3 ? Math.min(keys, cores - 2) : 1)));
        return [...(wide ? share(single, 3).map(own => own + wide) : [single]), others.length + lamps.length, earth, ...(keys ? share(back, keys).map(own => own + 1) : [])].filter(wires => wires > 1);
    }

    // Things that are joined to one another, directly or through others. join() tells whether it was news.
    function joiner() {
        const above = new Map(), rootOf = id => above.has(id) ? rootOf(above.get(id)) : id;
        const join = (one, other) => {
            const [from, to] = [one, other].map(rootOf);
            if (from !== to) above.set(from, to);
            return from !== to;
        };
        return {join, rootOf};
    }

    // The earth in the back boxes of the sockets on one line: [{mm2, joints}], "joints" = how many wires meet in every box that needs a connector.
    // The phase and the neutral go on through the terminals of a socket. The earth must not depend on them, so it branches off: the cable that
    // comes, the one that goes on or a jumper to the next socket of the frame, and a tail to the socket. Where nothing goes on, the core goes
    // straight to the terminal.
    function earths(cables) {
        const drawn = joiner(), jumpers = joiner(), found = new Map(), before = new Map(), rows = new Map();
        for (const {ends, sockets, mm2} of cables) {
            const points = [...ends.filter(id => sockets.every(({frame}) => frame !== id)), ...sockets.filter(({from}) => !from).map(({id}) => id)];
            for (const point of points) drawn.join(point, points[0]);
            for (const socket of sockets) {
                const known = found.get(socket.id);
                found.set(socket.id, {...socket, ends: (socket.ends || 0) + (known?.ends || 0), mm2: Math.max(mm2, known?.mm2 || 0)});
            }
        }
        // A jumper feeds a socket without a cable, and it joins two parts of the line that no cable joins on the drawing. Frame by frame, so that the
        // order of the cables changes nothing. A jumper that is drawn as a cable is counted as a cable.
        for (const {id, frame, from} of [...found.values()].sort((one, other) => one.frame.localeCompare(other.frame) || one.place - other.place)) {
            if (from) jumpers.join(id, from);
            else {
                if (before.has(frame) && drawn.join(id, before.get(frame))) jumpers.join(id, before.get(frame));
                before.set(frame, id);
            }
        }
        for (const socket of found.values()) rows.set(jumpers.rootOf(socket.id), [...rows.get(jumpers.rootOf(socket.id)) || [], socket]);
        // The wires of a row with jumpers are shared out evenly. The drawing may bring both ends of a cable to its first socket, but in the wall
        // the cable comes in at one side of the row and goes on at the other.
        return [...rows.values()].map(row => {
            const wires = row.reduce((sum, {ends}) => sum + ends, 3 * row.length - 2); // the cables, a tail to every socket, both ends of the jumpers
            return {mm2: Math.max(...row.map(({mm2}) => mm2)), joints: row.map((_, i) => Math.floor((wires + i) / row.length)).filter(own => own > 2)};
        });
    }

    // Connectors on the lines of a board. "lines" = how many in the junction boxes of each line, "sockets" = how many for the earth of its sockets.
    function connectors(board, survey) {
        const found = new Map(), thick = {lines: new Set(), sockets: new Set()};
        for (const line of board.lines) {
            const boxes = new Map(), withEarth = [];
            for (const {type, ends, branches = {}, sockets = []} of survey.lines.get(line.id).cables) {
                const {cores, mm2} = checks.sectionOf(type) || {};
                if (!cores) continue;
                for (const [id, ends] of Object.entries(branches)) boxes.set(id, [...boxes.get(id) || [], ...ends.map(end => ({...end, cores, mm2}))]);
                if (cores > 2) withEarth.push({ends, sockets, mm2});
            }
            const breaker = line.device && model.upstream(board, line.device).find(({kind, curve}) => ['breaker', 'rcbo'].includes(kind) || (kind === 'afdd' && curve));
            const isThree = !['1', '1N', '2'].includes(breaker?.poles); // five cores behind a single-phase breaker are one phase with several switched cores
            const put = (place, mm2, joints) => {
                const row = WAGO.find(({upTo}) => mm2 <= upTo);
                if (!row && joints.length) thick[place].add(line.number);
                for (const ways of row ? joints.flatMap(wires => fit(wires, [2, 3, 5])) : []) {
                    const article = row.articles[ways], own = found.get(article) || {article, ways, upTo: row.upTo, count: 0, lines: new Map(), sockets: new Map()};
                    own.count++;
                    own[place].set(line.number, (own[place].get(line.number) || 0) + 1);
                    found.set(article, own);
                }
            };
            for (const ends of boxes.values()) if (ends.length > 1) put('lines', Math.max(...ends.map(({mm2}) => mm2)), joints(ends, isThree));
            for (const {mm2, joints} of earths(withEarth)) put('sockets', mm2, joints);
        }
        return {list: [...found.values()].sort((a, b) => a.article.localeCompare(b.article)), thick};
    }

    // ---- the list ----

    function parts(board, {survey = model.survey()} = {}) {
        const codes = model.codes(board), warnings = [], groups = new Map();
        const own = model.tree(board).map(({device}) => device).filter(device => !model.isSource(device));
        for (const device of own) {
            const title = [say((model.KINDS[device.kind] || model.KINDS.other).title), model.ratings({...device, phase: undefined})].filter(Boolean).join(' ');
            const group = groups.get(title) || {title, codes: [], width: widthOf(device), ...hager(device)};
            group.codes.push(codes.get(device.id));
            groups.set(title, group);
        }
        const greatest = calculator().greatestFault(board, calculator().inletOf(board, new Map())); // only from loops measured at this very board
        const weak = own.filter(device => 1000 * (device.breaking || hager(device)?.breaking) < greatest).map(({id}) => codes.get(id));
        if (weak.length) warnings.push(`Вимикальна здатність замала: ${weak.join(', ')}. Потрібно не менше ${(Math.ceil(greatest / 100) / 10).toFixed(1).replace('.', ',')} кА.`);
        const unknown = own.filter(device => !widthOf(device)).map(({id}) => codes.get(id));
        const free = board.places && !unknown.length ? board.places - own.reduce((sum, device) => sum + widthOf(device), 0) : null;
        if (unknown.length) warnings.push(`Ширину не вказано: ${unknown.join(', ')}. Заглушки не пораховано.`);
        if (free < 0) warnings.push(`У щиті бракує місць: ${-free} мод.`);
        const {list, thick} = connectors(board, survey);
        for (const [where, lines] of [['коробках', thick.lines], ['підрозетниках', thick.sockets]]) {
            if (lines.size) warnings.push(`У ${where} ліній ${[...lines].map(number => 'Л' + number).join(', ')} є проводи понад 6 мм²: WAGO 221 для них немає, з'єднання не пораховано.`);
        }
        return {devices: [...groups.values()], connectors: list, combs: combs(board, codes, warnings), bars: bars(board, survey, codes), blanks: free > 0 ? free : 0, warnings};
    }

    const SIZE = 3.2;

    function records({devices, combs, bars, blanks, connectors}) {
        const rows = devices.map(({title, codes, article, breaking}) => ({title, places: codes.join(', '), count: codes.length, article: article ? 'Hager ' + article + (breaking ? ` (${breaking} кА)` : '') : '—'}));
        for (const {poles, places, article, count, pieces, feeds} of combs) {
            rows.push({title: `Гребінка вилкова ${poles}P, ${places} мод.`, places: 'відрізки: ' + pieces.map((length, i) => `${length} мод. від ${feeds[i]}`).join(', '), count, article: 'Hager ' + article});
        }
        for (const {kind, of, needed, holes, article} of bars) {
            const sizes = new Map();
            for (const own of holes) sizes.set(own, (sizes.get(own) || 0) + 1);
            for (const [own, count] of sizes) {
                const isFirst = own === holes[0]; // one terminal of Hager stands for all bars of this neutral or earth
                rows.push({
                    title: `Шина ${kind}${kind === 'N' ? ' ізольована' : ''}, ${own} отворів`, count, article: !article ? '—' : !isFirst ? 'див. рядок вище' : `або ${holes.length > 1 ? 'замість усіх 1 × ' : ''}Hager ${article}`,
                    places: `${kind === 'PE' ? 'уся земля щита' : of ? 'нулі після ' + of : 'спільна, до ПЗВ'}: проводів ${needed}`
                });
            }
        }
        if (blanks) rows.push({title: 'Заглушка на вільне місце, 1 мод.', places: '', count: blanks, article: '—'});
        for (const {article, ways, upTo, count, lines, sockets} of connectors) {
            const places = [['коробки ліній', lines], ['земля в підрозетниках ліній', sockets]].filter(([, own]) => own.size)
                .map(([where, own]) => `${where}: ${[...own].map(([number, count]) => `Л${number} (${count})`).join(', ')}`).join('; ');
            rows.push({title: `З'єднувач WAGO 221 на ${ways} проводи, до ${upTo} мм²`.replace('5 проводи', '5 проводів'), places, count, article});
        }
        return rows;
    }

    function sheets(board, {survey = model.survey(), date = ''} = {}) {
        const found = parts(board, {survey}), rows = records(found);
        if (!rows.length) return [];
        const columns = [['№', 10, ({number}) => String(number)], ['Найменування', 92, ({title}) => title], ['Де стоїть', 105, ({places}) => places], ['К-сть', 15, ({count}) => String(count)], ['Артикул', 55, ({article}) => article]];
        const notes = [
            ...found.warnings.map(value => ({value, fill: RED})),
            ...[
                'Артикули взято з каталогу Hager Україна (hager.com/ua/catalog) 26.12.2026, наявність уточніть у постачальника. Риска: точного артикула немає або параметри апарата неповні. QC: безгвинтові клеми.',
                found.devices.some(({breaking}) => breaking) && 'Вимикальну здатність автоматів, 6 чи 10 кА, звірте зі струмом короткого замикання на вводі.',
                found.combs.length && 'Гребінки KDN вилкові. Зрізані кінці закрийте кришками: KZN021 для 1P, KZN023 для 2P і 3P, KZN024 для 4P.',
                found.bars.length && 'Отвори шин: по одному проводу в отвір, разом із вводом. Дві шини з\'єднує перемичка, вона займає отвір у кожній.',
                found.connectors.some(({lines}) => lines.size) && 'WAGO: фаза в коробці йде до вимикачів, нуль і земля — до світильників, кожна клавіша має свій з\'єднувач. Прохідні вимикачі пораховано як звичайні. Звірте зі своєю схемою.',
                found.connectors.some(({sockets}) => sockets.size) && 'WAGO в підрозетниках: по одному там, де шлейф іде далі, лише для землі (кабель, наступний кабель чи перемичка, провід до розетки). Фаза й нуль ідуть через клеми розетки. З\'єднання в підрозетниках вимикачів не пораховано.'
            ].filter(Boolean).map(value => ({value, fill: '#444'}))
        ].map(({value, fill}) => ({fill, lines: diagram.wrap(value, INNER, SIZE)}));
        const step = SIZE * LEADING, bottom = SPACE - notes.reduce((sum, {lines}) => sum + lines.length, 0) * step - 4;
        return finish(table(columns, rows.map((row, i) => ({...row, number: i + 1})), {top: 0, bottom, size: SIZE}).map(({content, width, end}) => {
            let y = bottom + 2 + SIZE;
            const under = notes.map(({fill, lines}) => {
                const drawn = block(0, y, lines, {size: SIZE, fill});
                y += lines.length * step;
                return drawn;
            }).join('');
            return {title: 'Специфікація', content: `<g transform="translate(${MARGIN} ${TOP})">${box(0, 0, width, end, {width: 0.4})}${content}${under}</g>`};
        }), board.name || 'Щит', date);
    }

    return {hager, barsFor, parts, sheets};
})();
if (typeof module !== 'undefined') module.exports = boardParts;
