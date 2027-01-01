// Contents of electrical boards: the devices, what feeds what, and the lines with their cables.
// The browser and Node.js both load this file. boards-ui.js shows the data, agent-commands.js gives it to agents.
//
//   board  {id, name, item, fed_by, places, per_row, pitch, label_height, direction, tail, earthing, phases, dwelling, inlet, main, loop, loop_n, allowed, declared, without, devices, lines}
//          item = ID of the symbol on the plan or null, fed_by = ID of a line of another board or null,
//          places = DIN modules that fit into the enclosure, per_row = how many of them one rail takes,
//          pitch = width of a module in mm, label_height = height of its stickers in mm,
//          direction = 'ceiling' or 'floor' for the cables of this board, without it the setting of the plan counts,
//          tail = spare in the board for every cable that comes in, m, or 'auto' = by the size of the board, see suggestedTail().
//          A plan from before 2027 says nothing about it, and its metres must not change by themselves, see tailOf()
//          For circuit-calc.js: earthing and dwelling = keys of SUPPLY, loop and loop_n = measured impedance of the loops L-PE and L-N at the
//          inlet of the board, Ω, allowed = power that the grid operator allows, kW, declared = rated power of all appliances of a house, kW
//          phases = '1' or '3' that come in, inlet = rating of the breaker that stands before the board, A, e.g. at the meter: one in the board is a device
//          main = ID of the breaker that the user has put into the board as the main one, see trunkOf()
//          without = keys of PROTECTION that the user has decided not to install
//   device {id, kind, from, name, note, width, …fields of its kind}
//          from = ID of the device that feeds it, null at the inlet. The order of devices is the order in the board.
//          A change-over switch also has reserve = ID of the device at its second input. A generator and an inverter are sources:
//          they stand beside the board and take no modules. An inverter may be fed from the board, a generator is not.
//   line   {id, number, name, device, laying, direction, load, cos, cables}
//          laying = how its cables are laid, a key of LAYING; it decides how much current they stand.
//          direction = 'ceiling' or 'floor' for its cables, without it as the board says, see cable-geometry.js
//          load = design power, W, cos = its power factor, 1 when not given
//          cables = IDs from cables_socket. IDs of deleted cables may stay here and are ignored.
//
// The plan keeps this as boards: {<id>: board}, and only when there is a board, so other plans stay as they were.
const boards = (() => {
    const FIELDS = {
        poles: {title: 'Полюса', values: {'1': '1P', '1N': '1P+N', '2': '2P', '3': '3P', '3N': '3P+N', '4': '4P'}},
        current: {title: 'Ток, А', max: 6300},
        curve: {title: 'Характеристика', values: {B: 'B', C: 'C', D: 'D', K: 'K', Z: 'Z'}},
        leakage: {title: 'Ток утечки, мА', max: 30000},
        rcd_type: {title: 'Тип УЗО', values: {AC: 'AC', A: 'A', F: 'F', B: 'B'}},
        selective: {title: 'Селективное (S)', flag: true},
        spd_type: {title: 'Тип УЗИП', values: {'1': '1', '1+2': '1+2', '2': '2', '3': '3'}},
        phase: {title: 'Фаза', values: {L1: 'L1', L2: 'L2', L3: 'L3'}},
        transfer: {title: 'Переключение', values: {manual: 'I-0-II', auto: 'АВР'}},
        breaking: {title: 'Отключающая способность, кА', max: 150},
        width: {title: 'Ширина, мод.', max: 100}
    };
    // What the calculation needs to know about the inlet. The kinds of dwellings are those of ДБН В.2.5-23:2025, 6.1.2 to 6.1.4 and table 6.1.
    const SUPPLY = {
        earthing: {title: 'Заземление', values: {'TN-C-S': 'TN-C-S', 'TN-S': 'TN-S', TT: 'TT', 'TN-C': 'TN-C (без PE)'}},
        phases: {title: 'Фазы ввода', values: {'1': 'Одна', '3': 'Три'}},
        dwelling: {title: 'Жильё', values: {
            studio: 'Квартира 18–30 м²', gas: 'Квартира до 100 м², природный газ', lpg: 'Квартира до 100 м², сжиженный газ', stove: 'Квартира до 100 м², электроплита до 8,5 кВт',
            stove_large: 'Квартира до 100 м², электроплита до 10,5 кВт', garden: 'Садовый домик', big_gas: 'Квартира 100–300 м², природный газ', big_stove: 'Квартира 100–300 м², электроплита до 10,5 кВт',
            house: 'Дом без полного электроотопления', house_heated: 'Дом с полным электроотоплением'
        }}
    };
    // Protection of a whole board that somebody has to decide about, see protect().
    const PROTECTION = {
        spd: {title: 'УЗИП', choices: {'1+2': 'Тип 1+2', '2': 'Тип 2'}},
        rcd: {title: 'УЗО на вводе', choices: {'100': '100 мА, тип S', '300': '300 мА, тип S'}},
        afdd: {title: 'УЗДП', choices: {common: 'Одно общее', lines: 'На каждой линии'}}
    };
    // "wide" kinds take one module per pole. The width of the others differs between makers, so it is never guessed.
    const KINDS = {
        breaker: {title: 'Автомат', fields: ['poles', 'current', 'curve', 'breaking', 'phase'], wide: true},
        rcd: {title: 'УЗО', fields: ['poles', 'current', 'leakage', 'rcd_type', 'selective', 'phase'], wide: true},
        rcbo: {title: 'Дифавтомат', fields: ['poles', 'current', 'curve', 'breaking', 'leakage', 'rcd_type', 'selective', 'phase']},
        // A combined one has a breaker or an RCD inside: then "curve" or "leakage" is given.
        afdd: {title: 'УЗДП', fields: ['poles', 'current', 'curve', 'breaking', 'leakage', 'rcd_type', 'phase']},
        spd: {title: 'УЗИП', fields: ['poles', 'spd_type'], wide: true},
        voltage_relay: {title: 'Реле напряжения', fields: ['poles', 'current', 'phase']},
        switch: {title: 'Выключатель нагрузки', fields: ['poles', 'current', 'phase'], wide: true},
        contactor: {title: 'Контактор', fields: ['poles', 'current', 'phase']},
        meter: {title: 'Счётчик', fields: ['poles', 'current']},
        changeover: {title: 'Переключатель вводов', fields: ['poles', 'current', 'transfer', 'phase']},
        generator: {title: 'Генератор', fields: ['poles', 'current'], source: true},
        inverter: {title: 'Инвертор', fields: ['poles', 'current', 'phase'], source: true},
        other: {title: 'Другой аппарат', fields: ['poles', 'current', 'phase']}
    };
    // Reference methods of IEC 60364-5-52, table B.52.1, for a cable with several cores: items 60, 42 and 40, 40, 57 and 20, 2.
    // Without a conduit a void counts as B2 below 5 cable diameters and as B1 from there on.
    const LAYING = {B2: 'В трубе, гофре или узкой пустоте', B1: 'Без трубы в пустоте от 5 диаметров кабеля', C: 'В штукатурке или по стене', A2: 'В утеплённой стене'};
    const DIRECTIONS = {ceiling: 'По потолку', floor: 'По полу'}, PLACES = {...DIRECTIONS, wall: 'В стене'};
    // Letters of ГОСТ 2.710-81. It has none for residual current and arc fault devices: QD and QFD are customary, Q stands for any
    // switchgear of a power circuit, A for any device.
    const CODES = {breaker: 'QF', rcd: 'QD', rcbo: 'QFD', afdd: 'Q', spd: 'FV', voltage_relay: 'KV', switch: 'QS', contactor: 'KM', meter: 'PI', changeover: 'QS', generator: 'G', inverter: 'UZ', other: 'A'};
    const COMMON = ['kind', 'from', 'reserve', 'name', 'note', 'width'];
    const BOXES = ['electric_box', 'electric_box_wall'];
    const SYMBOLS = ['electric_shield', 'electric_shield_internal', 'electric_shield_old'];
    const SOCKETS = ['socket', 'socket_ip44', 'socket_power', 'socket_380', 'floor_socket', 'ceiling_socket'];

    let state = new Map();
    let changed = () => {};

    const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const kindOf = device => KINDS[device.kind] || KINDS.other;
    const isSource = device => Boolean(kindOf(device).source);
    const isPower = type => /^wire_[235]_/.test(type);
    const hasBreaker = ({kind, curve}) => kind === 'breaker' || kind === 'rcbo' || (kind === 'afdd' && Boolean(curve));
    const hasRcd = ({kind, leakage}) => kind === 'rcd' || kind === 'rcbo' || (kind === 'afdd' && Boolean(leakage)); // the leakage may be not filled in yet
    const isAfdd = ({kind}) => kind === 'afdd';
    const newId = () => '_' + Math.random().toString(36).slice(2, 10);
    const round = value => Math.round(value * 100) / 100;
    const all = () => [...state.values()];

    // ---- the plan ----

    // Files may come from anywhere, so broken links are cut here. Unknown fields and kinds are kept.
    function load(document) {
        const records = list => (Array.isArray(list) ? list : []).filter(value => isRecord(value) && value.id)
            .map(value => ({...value, id: String(value.id)}));
        state = new Map();
        for (const source of isRecord(document?.boards) ? Object.values(document.boards) : []) {
            if (!isRecord(source) || !source.id) continue;
            const board = {...source, id: String(source.id), name: String(source.name ?? ''), devices: records(source.devices), lines: records(source.lines)};
            for (const field of Object.keys(LIMITS)) {
                try { put(board, {[field]: limited(field, board[field])}); } catch { delete board[field]; }
            }
            for (const [field, {values}] of Object.entries(SUPPLY)) if (!isKeyOf(values, board[field])) delete board[field];
            if (!isKeyOf(DIRECTIONS, board.direction)) delete board.direction;
            putWithout(board, Array.isArray(board.without) ? board.without : []);
            for (const device of board.devices) {
                for (const field of Object.keys(FIELDS).filter(field => field in device)) {
                    try { put(device, {[field]: checked(field, device[field])}); } catch { delete device[field]; }
                }
                const feeder = board.devices.find(({id}) => id === device.from);
                device.from = feeder && feeder.kind !== 'spd' && device.kind !== 'generator' ? feeder.id : null;
                const second = board.devices.find(({id}) => id === device.reserve);
                if (device.kind !== 'changeover' || !second || second.kind === 'spd') delete device.reserve;
            }
            for (const device of board.devices) if (below(board, device.id).has(device.id)) delete device.reserve;
            for (const device of board.devices) if (below(board, device.id).has(device.id)) device.from = null;
            if (!board.devices.some(device => device.id === board.main && hasBreaker(device))) delete board.main;
            for (const line of board.lines) {
                line.name = String(line.name ?? '');
                line.device = board.devices.some(({id, kind}) => id === line.device && kind !== 'spd') ? line.device : null;
                if (!isKeyOf(LAYING, line.laying)) delete line.laying;
                if (!isKeyOf(DIRECTIONS, line.direction)) delete line.direction;
                for (const field of Object.keys(LOAD)) {
                    try { put(line, {[field]: limited(field, line[field])}); } catch { delete line[field]; }
                }
                line.cables = (Array.isArray(line.cables) ? line.cables : []).map(String);
                const number = Number(line.number);
                line.number = Number.isInteger(number) && number > 0 ? number : nextNumber(board);
            }
            state.set(board.id, board);
        }
        for (const board of all()) if (!board.fed_by || !findLine(board.fed_by) || feeds(board.id, board.id)) board.fed_by = null;
        changed();
    }

    function save(document) {
        if (state.size) document.boards = JSON.parse(JSON.stringify(Object.fromEntries(state)));
    }

    // ---- looking up ----

    function getBoard(id) {
        const board = state.get(id);
        if (!board) throw new Error(`No board "${id}". Use get_boards to find IDs.`);
        return board;
    }

    const findLine = id => {
        for (const board of all()) {
            const line = board.lines.find(line => line.id === id);
            if (line) return {board, line};
        }
    };
    const findDevice = id => {
        for (const board of all()) {
            const device = board.devices.find(device => device.id === id);
            if (device) return {board, device};
        }
    };

    // IDs of everything fed through a device, also as the second supply. Contains the device itself only when the links form a loop.
    function below(board, id) {
        const found = new Set(), queue = [id];
        for (const next of queue) {
            for (const device of board.devices) {
                if ((device.from !== next && device.reserve !== next) || found.has(device.id)) continue;
                found.add(device.id);
                queue.push(device.id);
            }
        }
        return found;
    }

    // Does the first board feed the second one, directly or through other boards?
    function feeds(first, second) {
        const seen = new Set();
        for (let id = findLine(state.get(second)?.fed_by)?.board.id; id && !seen.has(id); id = findLine(state.get(id)?.fed_by)?.board.id) {
            if (id === first) return true;
            seen.add(id);
        }
        return false;
    }

    // Every way the supply can come to a device: lists of devices, the nearest first. The first list is the normal supply: the first input of
    // change-over switches, unless only the second one has the grid, and the grid behind an inverter. Goes on through the boards that feed this one.
    function routes(board, deviceId) {
        const found = [];
        (function walk(board, id, path, passed) {
            const device = board.devices.find(device => device.id === id);
            if (!device) {
                const feeder = findLine(board.fed_by);
                if (feeder && !passed.includes(feeder.board)) walk(feeder.board, feeder.line.device, path, [...passed, feeder.board]);
                else found.push(path);
                return;
            }
            const next = [...path, device], [grid, other] = device.reserve ? inputsOf(board, device).map(way => way[0]?.id ?? null) : [device.from];
            if (grid || !isSource(device)) walk(board, grid, next, passed);
            if (isSource(device)) found.push(next); // a generator, or an inverter on its battery
            if (device.reserve) walk(board, other, next, passed);
        })(board, deviceId, [], [board]);
        return found;
    }

    const upstream = (board, deviceId) => routes(board, deviceId)[0];

    // Generators and inverters that can feed what stands behind a device, whichever way the switches are turned.
    const sourcesOf = (board, deviceId) => [...new Set(routes(board, deviceId).flat().filter(isSource))];

    function nextNumber(board) {
        const taken = board.lines.map(({number}) => Number(number) || 0), next = Math.max(0, ...taken) + 1;
        return next < 10000 ? next : taken.findIndex((number, i) => !taken.includes(i + 1)) + 1;
    }

    // Devices from the inlet down, each with its depth and its lines.
    function tree(board) {
        const rows = [];
        (function walk(from, depth) {
            for (const device of board.devices) {
                if (device.from !== from) continue;
                rows.push({device, depth, lines: board.lines.filter(line => line.device === device.id)});
                walk(device.id, depth + 1);
            }
        })(null, 0);
        return rows;
    }

    // ---- changing ----

    function checked(field, value) {
        const {values, flag, max} = FIELDS[field];
        if (value === null || value === undefined || value === '') return null;
        if (flag ? typeof value !== 'boolean' : !['number', 'string'].includes(typeof value)) throw new Error(`"${field}" cannot be ${JSON.stringify(value)}.`);
        if (flag) return value || null;
        if (values) {
            if (!Object.hasOwn(values, value)) throw new Error(`"${field}" must be one of ${Object.keys(values).join(', ')}.`);
            return String(value);
        }
        if (!(Number(value) > 0 && Number(value) <= max)) throw new Error(`"${field}" must be a number above 0 and up to ${max}.`);
        return Number(value);
    }

    // Writes the given values and leaves the rest alone. Empty values are not stored.
    function put(record, values) {
        for (const [key, value] of Object.entries(values)) {
            if (value === null || value === '') delete record[key];
            else record[key] = value;
        }
    }

    // Numbers of a board: [least, greatest, whole].
    const LIMITS = {places: [1, 1000, true], per_row: [1, 48, true], pitch: [17, 18.5], label_height: [8, 45], tail: [0.15, 5], inlet: [1, 6300], loop: [0.01, 2000], loop_n: [0.01, 2000], allowed: [0.1, 10000], declared: [0.1, 10000]};
    const isKeyOf = (values, key) => typeof key === 'string' && Object.hasOwn(values, key); // a list of one text would pass for the text
    const LOAD = {load: [1, 1000000], cos: [0.1, 1]}; // of a line

    function limited(field, value) {
        const [min, max, whole] = LIMITS[field] || LOAD[field];
        if (value === null || value === undefined || value === '') return null;
        if (field === 'tail' && value === 'auto') return value;
        if (!(typeof value === 'number' && value >= min && value <= max && (!whole || Number.isInteger(value)))) {
            throw new Error(`"${field}" must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}.`);
        }
        return value;
    }

    function setBoard({id, ...given}) {
        const board = id ? getBoard(id) : {id: newId(), name: '', item: null, fed_by: null, tail: 'auto', devices: [], lines: []};
        const next = {};
        if ('name' in given) next.name = String(given.name ?? '').trim();
        for (const field of Object.keys(LIMITS)) if (field in given) next[field] = limited(field, given[field]);
        if ('tail' in given) next.tail ??= 'auto';
        for (const [field, {values}] of Object.entries(SUPPLY)) {
            if (given[field] && !isKeyOf(values, given[field])) throw new Error(`"${field}" must be one of ${Object.keys(values).join(', ')}.`);
            if (field in given) next[field] = given[field] || null;
        }
        if ('direction' in given) {
            if (given.direction && !isKeyOf(DIRECTIONS, given.direction)) throw new Error(`"direction" must be one of ${Object.keys(DIRECTIONS).join(', ')}.`);
            next.direction = given.direction || null;
        }
        if ('item' in given) {
            next.item = given.item || null;
            const other = next.item && all().find(other => other.id !== board.id && other.item === next.item);
            if (other) throw new Error(`This symbol already belongs to the board "${other.id}".`);
        }
        if ('fed_by' in given) {
            next.fed_by = given.fed_by || null;
            const source = next.fed_by && findLine(next.fed_by);
            if (next.fed_by && !source) throw new Error(`No line "${next.fed_by}". Use get_boards to find IDs.`);
            if (source && (source.board.id === board.id || feeds(board.id, source.board.id))) throw new Error('A board cannot feed itself, not even through other boards.');
        }
        if (!id && !next.name) next.name = freeName();
        // The main breaker in the board stays the main one when the user says that another one stands before the board, see trunkOf().
        const [main] = next.inlet && !board.inlet && !board.main ? protectionOf(board).breaker : [];
        if (main) board.main = main.id;
        for (const key of Object.keys(next)) {
            if (key in LIMITS || key in SUPPLY || key === 'direction') put(board, {[key]: next[key]});
            else board[key] = next[key];
        }
        state.set(board.id, board);
        changed();
        return board;
    }

    function freeName() {
        for (let i = 1; ; i++) if (!all().some(({name}) => name === 'ЩО-' + i)) return 'ЩО-' + i;
    }

    function setDevice(boardId, {id, ...given}) {
        const board = getBoard(boardId);
        const old = id && board.devices.find(device => device.id === id);
        if (id && !old) throw new Error(`No device "${id}" in the board "${boardId}".`);
        const kind = given.kind ?? old?.kind;
        if (!Object.hasOwn(KINDS, kind) && kind !== old?.kind) throw new Error(`"kind" must be one of ${Object.keys(KINDS).join(', ')}.`);
        const own = (KINDS[kind] || KINDS.other).fields;
        const next = {};
        for (const [key, value] of Object.entries(given)) {
            if (key === 'name' || key === 'note') next[key] = String(value ?? '').trim();
            else if (own.includes(key) || (key === 'width' && !KINDS[kind]?.source)) next[key] = checked(key, value);
            else if ((key === 'width' || !COMMON.includes(key)) && value !== null) throw new Error(`"${key}" does not apply to ${kind}. It has: ${own.join(', ')}${KINDS[kind]?.source ? '' : ', width'}.`);
        }
        const from = 'from' in given ? given.from || null : old?.from ?? null;
        if (from) {
            const feeder = board.devices.find(device => device.id === from);
            if (!feeder) throw new Error(`No device "${from}" in the board "${boardId}" to feed from.`);
            if (feeder.kind === 'spd') throw new Error('Nothing can be fed from a surge protection device: it is a branch of its own.');
            if (id && (from === id || below(board, id).has(from))) throw new Error('A device cannot be fed from itself or from what it feeds.');
        }
        if (from && kind === 'generator') throw new Error('A generator is a supply of its own, so it has no "from". Give its ID as "reserve" of a change-over switch.');
        const reserve = kind !== 'changeover' ? null : 'reserve' in given ? given.reserve || null : old?.reserve ?? null;
        if (given.reserve && kind !== 'changeover') throw new Error('Only a change-over switch (changeover) has a second supply, "reserve".');
        if (reserve) {
            const second = board.devices.find(device => device.id === reserve);
            if (!second) throw new Error(`No device "${reserve}" in the board "${boardId}" for the second supply.`);
            if (second.kind === 'spd') throw new Error('Nothing can be fed from a surge protection device: it is a branch of its own.');
            if (reserve === from) throw new Error('Both supplies of a change-over switch come from the same device.');
            if (id && (reserve === id || below(board, id).has(reserve))) throw new Error('A device cannot be fed from itself or from what it feeds.');
        }
        if (kind === 'spd' && old && (below(board, id).size || board.lines.some(line => line.device === id))) {
            throw new Error('This device feeds others, so it cannot become a surge protection device.');
        }
        const device = old || {id: newId()};
        // A device of another kind keeps only what both kinds have.
        if (old && old.kind !== kind) for (const field of Object.keys(FIELDS)) if (field === 'width' ? KINDS[kind]?.source : !own.includes(field)) delete device[field];
        device.kind = kind;
        device.from = from;
        put(device, {reserve});
        put(device, next);
        if (board.main === device.id && !hasBreaker(device)) delete board.main;
        if (!old) board.devices.push(device);
        changed();
        return device;
    }

    // ---- the inlet ----

    // A device and all through which the grid feeds it in this board, the nearest first. Of a change-over switch only the input of the grid, see inputsOf().
    function chainOf(board, id) {
        const found = [], find = id => board.devices.find(device => device.id === id);
        for (let device = find(id); device; device = find(feederOf(board, device))) found.push(device);
        return found;
    }

    // Does another breaker of this board stand somewhere behind this device?
    const feedsBreaker = (board, device) => board.devices.some(other => other !== device && hasBreaker(other) && chainOf(board, other.id).includes(device));

    // Has the user said that a breaker stands before the first device of the board?
    const isGuarded = board => Boolean(board.inlet && !board.fed_by);

    // A branch that leads to surge protection only: the device itself, or a breaker or a fuse of its own before it. It may also be the main breaker of
    // a board that has nothing else yet, see onward().
    function isSurgeBranch(board, device) {
        if (device.kind === 'spd') return true;
        const next = board.devices.filter(({from}) => from === device.id);
        return ['breaker', 'switch', 'other'].includes(device.kind) && next.length > 0 && next.every(other => isSurgeBranch(board, other)) &&
            !board.lines.some(line => line.device === device.id) && !board.devices.some(({reserve}) => reserve === device.id);
    }

    // A breaker that feeds nothing: a spare one until it gets a line.
    const isSpareBreaker = (board, device) => hasBreaker(device) && !board.devices.some(({from, reserve}) => from === device.id || reserve === device.id) && !board.lines.some(line => line.device === device.id);

    // The ways to both inputs of a change-over switch: [the way from the grid, the other one]. The way from the grid is the one at the first input, but
    // a way past an inverter goes before one through it, and any of them before a generator or a battery. Any other device has one way.
    function inputsOf(board, {from, reserve}) {
        const ways = [chainOf(board, from), chainOf(board, reserve)], rank = way => !way.some(isSource) ? 0 : isSource(way.at(-1)) ? 2 : 1;
        return reserve && rank(ways[0]) > rank(ways[1]) ? ways.reverse() : ways;
    }

    // Does a device join two supplies: a change-over switch, or an inverter with its battery?
    const isJoint = device => device.kind === 'changeover' || isSource(device);

    // ID of the device through which the grid feeds this one, null at the inlet.
    const feederOf = (board, device) => device.reserve ? inputsOf(board, device)[0][0]?.id ?? null : device.from;

    // Is the other way a second inlet of the grid? With an inverter on it both come from the same inlet: this one charges it, the first one goes past it.
    const isSecondInlet = ([grid, other]) => other.length > 0 && !grid.includes(other.at(-1)) && !other.some(isSource);

    // What leads only to the other input of a change-over switch: a generator, a bypass, a second inlet, with all that stands on that way. Spare breakers
    // on it change nothing.
    function spareOf(board) {
        const found = new Set();
        const isNeeded = id => board.lines.some(({device}) => device === id) || board.devices.some(device => feederOf(board, device) === id && !found.has(device.id) && !isSurgeBranch(board, device) && !isSpareBreaker(board, device));
        for (const ways of board.devices.filter(({reserve}) => reserve).map(device => inputsOf(board, device))) {
            for (const {id} of ways[1]) {
                if (isNeeded(id) && !isSecondInlet(ways)) break;
                found.add(id);
            }
        }
        return found;
    }

    // IDs of the devices on the ways from a second inlet of the grid to a change-over switch. They may have loads of their own.
    const secondInletOf = board => new Set(board.devices.filter(({reserve}) => reserve).map(device => inputsOf(board, device)).filter(isSecondInlet).flatMap(([, other]) => other.map(({id}) => id)));

    // The last change-over switch or inverter through which the grid feeds all lines of the board. Only behind it protection for all of them works on the
    // other supply too. With one line it may be there for that line only.
    function jointOf(board) {
        const ways = board.lines.filter(({device}) => device).map(({device}) => chainOf(board, device));
        return ways.length > 1 && ways[0].find(device => (device.reserve || isSource(device)) && ways.every(way => way.includes(device))) || null;
    }

    // Devices through which the supply from the grid goes on behind "way", a list of devices from the inlet down that may be empty. Surge protection
    // is a dead end, and so is a source that feeds nothing here. A device that leads to surge protection only is a dead end too when anything else goes on
    // from the same place. When nothing does, the groups are still to come, and the supply goes on through the breaker that the user has called the main
    // one, else through a switch or a breaker that may be it: with no other before it, here or outside, and no change-over switch or inverter. An
    // inverter at the inlet is a supply beside the grid when anything else there feeds something, else the grid comes through it. A way to the other
    // input of a change-over switch joins the first one there. Beside the way to the joint of all lines, see jointOf(), spare breakers do not count.
    function onward(board, way, joint = jointOf(board)) {
        const from = way.at(-1)?.id ?? null, spare = spareOf(board), toMain = chainOf(board, board.main), isFirst = !way.some(hasBreaker), toJoint = joint && !way.includes(joint) ? chainOf(board, joint.id) : [];
        const mayBeMain = ({kind}) => isFirst && (kind === 'switch' || (!isGuarded(board) && !way.some(isJoint)));
        const feeds = ({id}) => board.devices.some(device => feederOf(board, device) === id) || board.lines.some(({device}) => device === id);
        const next = board.devices.filter(device => feederOf(board, device) === from && device.kind !== 'spd' && !spare.has(device.id) && (!isSource(device) || (device.kind !== 'generator' && feeds(device))));
        const inverters = from ? [] : next.filter(isSource), others = next.filter(device => !inverters.includes(device)), groups = others.filter(device => !isSurgeBranch(board, device));
        const isBeside = device => toJoint.includes(device) || isSpareBreaker(board, device) || isSurgeBranch(board, device);
        return [
            next.every(isBeside) ? next.filter(device => toJoint.includes(device)) : [], groups.some(feeds) ? groups : [], inverters, groups,
            others.filter(device => toMain.includes(device)), others.filter(mayBeMain)
        ].find(({length}) => length) || [];
    }

    // The first breaker behind the last change-over switch or inverter of a way from the inlet, when other breakers stand behind it, here or in a board
    // that it feeds. It is for every supply what the main breaker is for the grid.
    function outputOf(board, way) {
        const joint = way.findLastIndex(isJoint), found = joint < 0 ? null : way.slice(joint + 1).find(hasBreaker);
        return found && (feedsBreaker(board, found) || board.lines.some(line => feedsBoard(line) && chainOf(board, line.device).includes(found))) ? found : null;
    }

    // Two devices are there for the whole board, whatever comes beside them: the main breaker that the user has named, and the first meter in use. Not
    // when they are for one phase of three, nor when the grid goes past them to something that they feed. Side by side it is the breaker, unless another
    // one is given before the board and all lines go through the meter. With nothing but surge protection behind it the breaker gives way to another
    // supply that is built beside it and, with a breaker given before the board, to any group. Of what stands beside the way to these two, and nothing
    // behind them needs, surge protection left out:
    //   aside = what changes nothing for the whole board: devices without a line, as long as every line goes through that breaker or meter. When no
    //   other breaker and no inverter stands before the main one, here or outside, nothing else protects the board. Then everything past it is aside,
    //   with all "lines" there.
    //   past = the first device on every way of these lines from the grid that does not feed the main breaker. When all of them do, it is the one that the
    //   line hangs on, unless that stands before the main breaker as usual: then the line has no breaker at all, and the check tells that.
    function besideMain(board) {
        const told = phasesOf(board), isOfOnePhase = device => told !== 1 && (told ? isSinglePhase(device) : Boolean(device.phase));
        const isAlone = !board.inlet && !board.fed_by, second = secondInletOf(board), above = device => chainOf(board, device.id);
        const ways = new Map(board.devices.map(device => [device, routes(board, device.id).flat()])), wayOf = line => ways.get(board.devices.find(({id}) => id === line.device)) || [];
        const used = new Set(board.lines.flatMap(wayOf)), isElsewhere = device => isSource(above(device).at(-1)) || second.has(above(device).at(-1).id); // another supply does not go past them
        const feeds = ({id}, isCounted = () => true) => board.devices.some(other => (other.from === id && isCounted(other)) || other.reserve === id) || board.lines.some(({device}) => device === id);
        const meters = board.devices.filter(({kind}) => kind === 'meter'), inUse = [device => used.has(device), device => feeds(device), () => true].map(is => meters.filter(is)).find(({length}) => length) || [];
        const [main, meter] = [board.devices.find(({id}) => id === board.main), inUse.find(device => inUse.every(other => above(other).includes(device)))]
            .map(device => device && !above(device).some(isOfOnePhase) && board.devices.every(other => !ways.get(other).includes(device) || above(other).includes(device)) ? device : null);
        const beside = device => {
            const needed = new Set([...ways.values()].filter(way => way.includes(device)).flat());
            return board.devices.filter(other => ways.get(other).some(one => !needed.has(one) && !isSurgeBranch(board, one)));
        };
        const others = main ? beside(main) : [], givesWay = others.some(device => feeds(device) && (!isAlone || isJoint(device))) && !feeds(main, other => !isSurgeBranch(board, other));
        const isMain = Boolean(main) && !givesWay, isOnly = isMain && isAlone && !above(main).slice(1).some(device => hasBreaker(device) || isSource(device));
        const aside = isOnly ? [...others] : [], lines = isOnly ? board.lines.filter(line => line.device && !wayOf(line).includes(main)) : [];
        const isBehind = isMain && meter && above(meter).includes(main), anchors = [isMain && !isOnly && main, (isBehind || !isOnly) && meter]
            .filter(one => one && board.lines.every(line => !line.device || lines.includes(line) || chainOf(board, line.device).includes(one) || isElsewhere(wayOf(line)[0])));
        for (const anchor of isBehind ? anchors : anchors.slice(0, 1)) aside.push(...beside(anchor).filter(device => !used.has(device) && !aside.includes(device)));
        const past = new Set(lines.flatMap(line => routes(board, line.device)).filter(way => !isSource(way.at(-1)) && !second.has(way.at(-1).id)).map(way => way.findLast(device => !ways.get(main).includes(device)) || way.slice(0, 1).find(device => !above(main).includes(device))));
        return {past: board.devices.filter(device => past.has(device)), aside, lines};
    }

    // The board without what stands aside of its main breaker or meter.
    function atMain(board) {
        const {aside, lines} = besideMain(board);
        return aside.length || lines.length ? {...board, devices: board.devices.filter(device => !aside.includes(device)), lines: board.lines.filter(line => !lines.includes(line))} : board;
    }

    // Devices that stand at the inlet for the whole board, from there on: the way down to where it branches or feeds a line. The way to the
    // other input of a change-over switch is a branch too, unless this one reaches that switch, where both join. The groups begin earlier
    // at a breaker behind the main one, an RCD or an inverter. But not before a meter, a change-over switch, an inverter and the common breaker behind
    // it, an RCD of type S or of more than 30 mA, surge protection, nor before the breaker that the user has called the main one: those are for the
    // whole board, and so is all before them. When the main breaker stands before the board, one that feeds no other breaker begins a group too.
    // If there is only one way, down to lines that feed no board, its last breaker belongs to the group with all that stands behind it, unless that is
    // one of those devices, a switch or a voltage relay. What stands aside of the main breaker or the meter does not count, see besideMain().
    function trunkOf(whole) {
        const board = atMain(whole), way = [], beginsGroups = device => hasBreaker(device) || hasRcd(device) || isAfdd(device) || isSource(device);
        const isCommon = ({id, kind, selective, leakage}) => id === board.main || ['meter', 'changeover', 'inverter'].includes(kind) || (kind === 'rcd' && Boolean(selective || leakage > 30)) ||
            board.devices.some(device => device.from === id && isSurgeBranch(board, device));
        const joint = jointOf(board);
        let lines = [];
        for (let next = onward(board, way, joint); next.length === 1 && !lines.length; next = onward(board, way, joint)) {
            way.push(next[0]);
            lines = board.lines.filter(({device}) => device === next[0].id);
        }
        const last = way.findLastIndex(isJoint), branch = way.findIndex((device, i) => i > last && !isBeforeAll(board, device, way[last]));
        if (branch >= 0) way.splice(branch);
        const output = outputOf(board, way), common = way.findLastIndex(device => isCommon(device) || device === output), group = way.findIndex((device, i) => i > common && ['breaker', 'rcbo'].includes(device.kind) &&
            (way.slice(0, i).some(beginsGroups) || (isGuarded(board) && !feedsBreaker(board, device))));
        if (group >= 0) return way.slice(0, group);
        const own = way.findLastIndex(hasBreaker), isGroup = lines.some(line => !feedsBoard(line)) && !onward(board, way, joint).length;
        return isGroup && own > way.findLastIndex(device => isCommon(device) || ['switch', 'voltage_relay'].includes(device.kind)) ? way.slice(0, own) : way;
    }

    // Does all that this inlet of the grid feeds go through a device? Only surge protection may hang before it. Nothing behind an inverter stands before
    // all, because the grid charges that one too. With a joint that the device stands behind it is about all that the joint feeds.
    function isBeforeAll(board, device, joint = null) {
        const above = chainOf(board, device.id), second = secondInletOf(board), fed = new Set([joint?.id ?? null]); // all that still has a supply without this device
        for (const id of fed) for (const other of board.devices) {
            if (other !== device && (other.from === id || (id && other.reserve === id)) && (id || (!isSource(other) && !second.has(other.id)))) fed.add(other.id);
        }
        return (joint || !above.some(isSource)) && board.devices.every(other => !fed.has(other.id) || above.includes(other) || isSurgeBranch(board, other));
    }

    // A board and all boards that feed it.
    function aboveOf(board) {
        const found = new Set();
        for (let next = board; next && !found.has(next); next = findLine(next.fed_by)?.board) found.add(next);
        return [...found];
    }

    // A board behind another one has the same earthing system, unless it says otherwise.
    const earthingOf = board => aboveOf(board).find(({earthing}) => earthing)?.earthing || null;

    // 1 or 3 phases that come into a board, as the user has said. Behind one phase there is one phase, behind three there may be either.
    // null = nobody has said.
    function phasesOf(board) {
        const top = aboveOf(board).at(-1), told = Number(top.phases) || null;
        return told === 1 || top === board ? told : null;
    }

    const hasThreePoles = ({poles}) => ['3', '3N', '4'].includes(poles);

    // Is it a device of one phase, by its poles or by the phase that it has been given?
    const isSinglePhase = device => Boolean(device.poles || device.phase) && !hasThreePoles(device);

    // Do five cores behind this breaker carry three phases? Its poles tell, else what the user has said about the inlet, unless a generator feeds it.
    // Behind one phase they are one phase with several switched cores.
    function isThreePhase(board, breaker) {
        if (breaker?.poles) return hasThreePoles(breaker);
        return phasesOf(board) !== 1 || Boolean(breaker && isSource(upstream(findDevice(breaker.id).board, breaker.id).at(-1)));
    }

    const feedsBoard = line => all().some(({fed_by}) => fed_by === line.id);

    // Lines that have a device and feed something else than a board.
    const groupsOf = board => board.lines.filter(line => line.device && !feedsBoard(line));

    // What the whole board has: lists of devices for "breaker", the main one, and for the keys of PROTECTION. Boards above count as far as they stand
    // before this one. The main breaker has to stand before all that this inlet of the grid feeds. Surge protection counts on the side of the grid, arc
    // fault devices on the lines when every line has one.
    function protectionOf(board) {
        const feeder = findLine(board.fed_by), own = trunkOf(board), common = atMain(board), before = feeder?.line.device ? upstream(feeder.board, feeder.line.device) : [];
        const first = (list, is) => list.filter(is).slice(0, 1), arc = first([...own, ...before], isAfdd), onLines = groupsOf(board).map(({device}) => upstream(board, device).find(isAfdd));
        const surge = aboveOf(board).flatMap(board => {
            const second = secondInletOf(board);
            return board.devices.filter(({id, kind}) => kind === 'spd' && !upstream(board, id).some(device => isSource(device) || second.has(device.id)));
        });
        return {
            breaker: first(own, device => hasBreaker(device) && isBeforeAll(common, device)), spd: surge.slice(0, 1), rcd: first([...own, ...before], hasRcd),
            afdd: !arc.length && onLines.length && onLines.every(Boolean) ? [...new Set(onLines)] : arc
        };
    }

    // Has the user decided to do without it? That is said once, for the first board: what one behind it still remembers from before nobody can see.
    const isRefused = (board, what) => Boolean(aboveOf(board).at(-1).without?.includes(what));

    function putWithout(board, list) {
        const known = Object.keys(PROTECTION).filter(what => list.includes(what));
        put(board, {without: known.length ? known : null});
    }

    // What nobody has said yet about the supply and the protection of a board. A board behind another one has all of it from there.
    function undecided(board) {
        if (board.fed_by) return [];
        const found = protectionOf(board);
        return [
            ...['earthing', 'phases'].filter(field => !board[field]), ...!found.breaker.some(({current}) => current) && !board.inlet && !board.allowed ? ['inlet'] : [],
            ...Object.keys(PROTECTION).filter(what => !found[what].length && !isRefused(board, what))
        ];
    }

    // All that a place feeds, except surge protection: devices, second inputs of change-over switches, lines. A source of its own and a second inlet
    // have nothing to do with this inlet.
    function fedFrom(board, after) {
        const from = after?.id ?? null, second = secondInletOf(board), own = after ? [] : onward(board, []);
        return {
            devices: board.devices.filter(device => device.from === from && !isSurgeBranch(board, device) && (after || (!second.has(device.id) && (own.includes(device) || !isSource(device))))),
            inputs: board.devices.filter(({reserve}) => after && reserve === from), lines: board.lines.filter(({device}) => after && device === from)
        };
    }

    // Adds a device behind another one, or at the inlet when there is none. "next" = what is fed from there now: it comes after the new device in the
    // board, and the new device feeds it, unless it is a branch.
    function insert(board, after, next, fields) {
        const from = after?.id ?? null, device = setDevice(board.id, {...fields, from}), devices = board.devices.filter(other => other !== device);
        const place = devices.findIndex((other, i) => i > devices.indexOf(after) && next.devices.includes(other)), isBeside = ({id, kind}) => kind === 'spd' && chainOf(board, id).some(({from: feeder}) => feeder === from);
        devices.splice(place < 0 ? devices.findLastIndex(other => other === after || isBeside(other)) + 1 : place, 0, device);
        board.devices = devices;
        if (device.kind !== 'spd') {
            for (const other of next.devices) other.from = device.id;
            for (const other of next.inputs) other.reserve = device.id;
            for (const line of next.lines) line.device = device.id;
        }
        changed();
        return device;
    }

    // Surge protection may hang further down: behind a load switch that a group goes past, or on the voltage relay of one phase. When a device for all
    // comes before that, it goes before the device, with a breaker or a fuse of its own. That of a single group or of an inverter stays there, and so
    // does one that the user has put behind an RCD.
    function keepSurgeBefore(board, device) {
        const isBehind = (id, breaker) => chainOf(board, id).includes(breaker);
        const isGroup = breaker => hasBreaker(breaker) && breaker.id !== board.main && board.lines.some(line => isBehind(line.device, breaker)) &&
            !board.devices.some(other => other !== breaker && hasBreaker(other) && !isSurgeBranch(board, other) && isBehind(other.id, breaker));
        for (const {id} of board.devices.filter(({kind}) => kind === 'spd')) {
            const way = chainOf(board, id), behind = way.slice(0, Math.max(way.indexOf(device), 0)), feeder = behind.findIndex(other => !isSurgeBranch(board, other));
            if (feeder < 0 || behind.slice(feeder).some(other => isSource(other) || hasRcd(other) || isGroup(other))) continue;
            const branch = behind[feeder - 1], others = board.devices.filter(other => other !== branch);
            branch.from = device.from;
            others.splice(others.indexOf(device), 0, branch);
            board.devices = others;
        }
        changed();
    }

    // Puts protection of the whole board into its place, or remembers that there will be none. what = 'breaker' for the main breaker, choice = its
    // rating or null; or a key of PROTECTION, choice = a key of its "choices", 'no', or null to leave the question open again. Returns the new devices.
    //   ДБН В.2.5-23:2025: one arc fault device for all stands right behind the main breaker (Д.3.1 а). An RCD at the inlet needs three times the
    //   residual current of those behind it and has to be slower (7.24), which type S is. So the order is: main breaker, arc fault device, RCD,
    //   groups. The arc fault device comes after a change-over switch or an inverter, to work on every supply. Surge protection is a branch right
    //   behind the main breaker, as usual, but never behind an RCD: then it goes to the inlet. What already hangs further down goes before the new
    //   device. Neither goes between the main breaker and a meter: that part is sealed. An arc fault device needs a breaker before it on every supply
    //   (Д.3.2), so it comes after a common one behind the inverter too.
    //   The order in which the user chooses them does not matter. How many poles an RCD needs follows from the phases, a single-phase arc fault device
    //   has two (figure Д.2). Other ratings are left to the user.
    function protect(boardId, what, choice = null) {
        const board = getBoard(boardId), isBreaker = what === 'breaker', choices = {...PROTECTION[what]?.choices, no: ''};
        if (!isBreaker && !isKeyOf(PROTECTION, what)) throw new Error(`"${what}" must be one of breaker, ${Object.keys(PROTECTION).join(', ')}.`);
        if (!isBreaker && choice !== null && !isKeyOf(choices, choice)) throw new Error(`"${what}" must be one of ${Object.keys(choices).join(', ')}.`);
        const [known] = protectionOf(board)[what], trunk = trunkOf(board);
        if (known && (isBreaker || choice)) throw new Error(`This board has it already: ${label(known)}. Change or delete that device instead.`);

        const counting = isBreaker ? board : atMain(board), isShared = device => isBeforeAll(counting, device), start = trunk.findIndex(device => !['switch', 'meter'].includes(device.kind) || !isShared(device));
        const lead = start < 0 ? trunk.at(-1) : trunk[start - 1]; // a meter may stand before the main breaker
        if (isBreaker) {
            const next = fedFrom(board, lead), branches = board.devices.filter(device => device.from === (lead?.id ?? null) && isSurgeBranch(board, device));
            const device = insert(board, lead, {...next, devices: [...branches, ...next.devices]}, {kind: 'breaker', current: choice});
            put(board, {inlet: null, main: device.id});
            return [device];
        }
        const open = groupsOf(board).filter(({device}) => !upstream(board, device).some(isAfdd));
        if (choice === 'lines' && !open.length) throw new Error('No line of this board has a device yet, so there is no place for arc fault protection on the lines.');
        putWithout(board, [...(board.without || []).filter(other => other !== what), ...choice === 'no' ? [what] : []]);
        changed();
        if (!choice || choice === 'no') return [];
        const add = (after, fields) => {
            const device = insert(board, after, fedFrom(board, after), fields);
            if (device.kind !== 'spd') keepSurgeBefore(board, device);
            return [device];
        };
        let main = trunk.findIndex(device => hasBreaker(device) && isShared(device));
        if (main >= 0 && !board.main) put(board, {main: trunk[main].id}); // the window has just called it that, so it stays so, whatever comes beside it
        const isBehindRcd = trunk.slice(0, main + 1).some(hasRcd); // the main breaker, or it is an RCD itself
        while (main >= 0 && trunk[main + 1]?.kind === 'meter') main++;
        if (what === 'spd') return add(isBehindRcd ? lead : trunk[main] || lead, {kind: 'spd', spd_type: choice});
        const counted = trunk.find(({poles}) => poles), phases = phasesOf(board) || (counted && (hasThreePoles(counted) ? 3 : 1));
        // Three phases do not go through a device of one phase, for example a voltage relay: those of the other phases come beside it. So the place is
        // before it, unless there is one phase already behind the main breaker, a change-over switch or an inverter.
        const last = Math.max(main, trunk.findLastIndex(isJoint)), single = trunk.findIndex(isSinglePhase);
        const common = phases === 3 && single > last ? trunk.slice(0, single) : trunk;
        const polesBehind = after => phases === 1 || trunk.slice(0, trunk.indexOf(after) + 1).some(isSinglePhase) ? '2' : null;
        const arc = {kind: 'afdd', poles: phases === 1 ? '2' : null};
        if (choice === 'lines') {
            return [...new Set(open.map(({device}) => device))].map(id => insert(board, board.devices.find(device => device.id === id), {devices: [], inputs: [], lines: open.filter(({device}) => device === id)}, arc));
        }
        if (what === 'afdd') {
            const after = common.findLast((device, i) => i === main || isJoint(device) || device === outputOf(board, trunk)) || lead;
            return add(after, {...arc, poles: polesBehind(after)});
        }
        return add(common.at(-1), {kind: 'rcd', leakage: Number(choice), selective: true, poles: polesBehind(common.at(-1)) || (phases ? '4' : null)});
    }

    // Moves a device one step among those fed from the same place.
    function moveDevice(id, step) {
        const {board, device} = findDevice(id);
        const siblings = board.devices.filter(({from}) => from === device.from);
        const other = siblings[siblings.indexOf(device) + step];
        if (!other) return;
        const [a, b] = [board.devices.indexOf(device), board.devices.indexOf(other)];
        [board.devices[a], board.devices[b]] = [other, device];
        changed();
    }

    // Puts the given devices in the given order. They share the places they already have, the others do not move.
    function orderDevices(boardId, ids) {
        const board = getBoard(boardId);
        const devices = ids.map(id => {
            const device = board.devices.find(device => device.id === id);
            if (!device) throw new Error(`No device "${id}" in the board "${boardId}".`);
            return device;
        });
        if (new Set(ids).size !== ids.length) throw new Error('"order" names a device twice.');
        const places = devices.map(device => board.devices.indexOf(device)).sort((a, b) => a - b);
        places.forEach((place, i) => { board.devices[place] = devices[i]; });
        changed();
    }

    // A number taken by another line is exchanged with it, the way keys of a switch are.
    function setLine(boardId, {id, ...given}) {
        const board = getBoard(boardId);
        const old = id && board.lines.find(line => line.id === id);
        if (id && !old) throw new Error(`No line "${id}" in the board "${boardId}".`);
        if (given.device) {
            const device = board.devices.find(device => device.id === given.device);
            if (!device) throw new Error(`No device "${given.device}" in the board "${boardId}".`);
            if (device.kind === 'spd') throw new Error('A surge protection device has no lines.');
        }
        if (given.laying && !Object.hasOwn(LAYING, given.laying)) throw new Error(`"laying" must be one of ${Object.keys(LAYING).join(', ')}.`);
        if (given.direction && !isKeyOf(DIRECTIONS, given.direction)) throw new Error(`"direction" must be one of ${Object.keys(DIRECTIONS).join(', ')}.`);
        const load = Object.fromEntries(Object.keys(LOAD).filter(field => field in given).map(field => [field, limited(field, given[field])]));
        const number = given.number ?? old?.number ?? nextNumber(board);
        if (!(Number.isInteger(number) && number > 0 && number < 10000)) throw new Error('"number" must be a whole number above 0.');
        const taken = board.lines.find(line => line.number === number && line !== old);
        if (taken && !old) throw new Error(`Line ${number} already exists in this board.`);
        const line = old || {id: newId(), number, name: '', device: null, cables: []};
        if (taken) taken.number = line.number;
        line.number = number;
        if ('name' in given) line.name = String(given.name ?? '').trim();
        if ('device' in given) line.device = given.device || null;
        if ('laying' in given) put(line, {laying: given.laying || null});
        if ('direction' in given) put(line, {direction: given.direction || null});
        put(line, load);
        if (!old) board.lines.push(line);
        if ('cables' in given) {
            line.cables = [];
            for (const cable of given.cables || []) assign(cable, line.id);
        }
        board.lines.sort((a, b) => a.number - b.number);
        changed();
        return line;
    }

    // A cable belongs to one line at most. Without a line ID it becomes free.
    function assign(cable, lineId) {
        const target = lineId && findLine(lineId);
        if (lineId && !target) throw new Error(`No line "${lineId}". Use get_boards to find IDs.`);
        for (const board of all()) for (const line of board.lines) line.cables = line.cables.filter(id => id !== cable);
        target?.line.cables.push(cable);
        changed();
    }

    // For the core, which gives new IDs to the parts of a divided cable and drops one ID when it joins two cables:
    // the cable "to" comes in place of "from" and takes its line, unless it has one.
    let clashes = null;
    function follow(from, to) {
        const lines = all().flatMap(board => board.lines), [line, other] = [from, to].map(cable => lines.find(({cables}) => cables.includes(cable)));
        if (line && other && line !== other) clashes?.push([line, other]);
        if (!line || other) return;
        line.cables.push(to);
        changed();
    }

    // Does the work and returns the pairs of lines whose cables the core has joined meanwhile: the first one has lost its cable to the second one.
    function clashesIn(work) {
        const found = clashes = [];
        try {
            work();
        } finally {
            clashes = null;
        }
        return found;
    }

    // Removes a board, a device or a line. What a removed device fed moves up to its own source; its lines stay without a device.
    function remove(id) {
        const device = findDevice(id), line = findLine(id);
        if (state.has(id)) {
            state.delete(id);
        } else if (device) {
            const {from} = device.device;
            for (const other of device.board.devices) {
                if (other.from === id) other.from = from;
                // Behind a source stood another supply, so its neighbour does not take its place.
                if (other.reserve === id) put(other, {reserve: isSource(device.device) ? null : from});
                if (other.reserve && other.reserve === other.from) put(other, {reserve: null}); // both ways led through what is gone
            }
            for (const other of device.board.lines) if (other.device === id) other.device = null;
            if (device.board.main === id) delete device.board.main;
            device.board.devices = device.board.devices.filter(other => other !== device.device);
        } else if (line) {
            line.board.lines = line.board.lines.filter(other => other !== line.line);
        } else {
            throw new Error(`No board, device or line "${id}". Use get_boards to find IDs.`);
        }
        for (const board of all()) if (board.fed_by && !findLine(board.fed_by)) board.fed_by = null;
        changed();
    }

    // Symbols of boards on the plan while nobody has said yet what is in them. A board marked for demolition is not waiting for that.
    function unfilled() {
        return Object.keys(ITEMS).filter(id => SYMBOLS.includes(ITEMS[id].props?.name) && !ITEMS[id].props.demount && !all().some(({item}) => item === id));
    }

    // ---- cables ----

    // The junction box or the board where a vertex of a cable is, or null.
    function placeOf(id, type, point) {
        const isSymbol = ({props}) => BOXES.includes(props?.name) || SYMBOLS.includes(props?.name);
        if (type !== 'node' || !point) return ITEMS[id] && isSymbol(ITEMS[id]) ? id : null;
        return Object.values(ITEMS).find(item => isSymbol(item) && item.polygon?.length && LIB.isPointOverPolygon(point, item.polygon))?.props.id || null;
    }

    // IDs of the points next to a point of a cable. A bend that was dropped on a box or a board stays in the cable as one more point with the ID of
    // that symbol. The core looks only at the first of such points, and the way on may begin at another one.
    const nextTo = (cable, id) => cable.vertexes.flatMap((vertex, i) => vertex.id === id ? cable.vertexes.filter((other, j) => cable.matrix?.[i]?.[j] && other.id !== id) : []).map(({id}) => id);

    // Junction boxes and boards that a cable reaches → how many of its ends meet there. The core joins a cable only to what
    // lay there when it was drawn. When a box is put or moved over a ready cable, a free point inside its symbol is in it too.
    function reached(cable) {
        const places = new Map(cable.vertexes.map(({id, type, point}) => [id, placeOf(id, type, point)]));
        const found = new Map();
        for (const [id, place] of places) {
            if (place) found.set(place, (found.get(place) || 0) + nextTo(cable, id).filter(other => places.get(other) !== place).length);
        }
        return found;
    }

    // The box or the board that a single cable leaves and comes back to, if there is one. The core sees no ring there when the two ends
    // are different points of the symbol.
    function returnsTo(cable) {
        const places = new Map(cable.vertexes.map(({id, type, point}) => [id, placeOf(id, type, point) || id])), above = new Map(), rootOf = id => above.has(id) ? rootOf(above.get(id)) : id;
        const isRing = pairs => {
            above.clear();
            return pairs.some(pair => {
                const [one, other] = pair.map(rootOf);
                if (one !== other) above.set(one, other);
                return one === other;
            });
        };
        const pairs = [...places.keys()].flatMap(id => nextTo(cable, id).filter(other => id < other).map(other => [places.get(id), places.get(other)])).filter(([one, other]) => one !== other);
        if (!isRing(pairs)) return null;
        // It goes through this place if there is no ring without it.
        return [...reached(cable).keys()].find(place => !isRing(pairs.filter(pair => !pair.includes(place)))) || null;
    }

    const itemOf = id => id.split('|s|')[0];

    // The catalogue name of what a vertex of a cable is joined to. Every device of a frame has a vertex of its own.
    function nameAt(id) {
        const [item, post] = id.split('|s|'), props = ITEMS[item]?.props;
        return props?.socket_group?.find(({id}) => id === post)?.name || props?.name;
    }

    // What a vertex of a cable is joined to: {keys} of a switch, {isLamp} or {isOther}. Nothing for a free point.
    function loadOf({id, type}) {
        if (type === 'node') return {};
        const item = itemOf(id), name = nameAt(id), keys = cabling.switches_list[name];
        if (keys) return {keys: keys > 3 ? 1 : keys}; // the core gives a dimmer 1000 keys, which means "no limit"
        const isLamp = LED_STRIPS[item] || LINE_STRIPS[item] || STRIPES_LIGHT[item] || name === 'wire_light' || global_tools[name]?.group === 'lights';
        return isLamp ? {isLamp: true} : {isOther: true};
    }

    // Where the ends of a cable lead from each junction box: {box: [{to: 'switch' | 'lamp' | 'other', keys}]}. A branch that feeds a switch
    // and goes on from it, in the same cable or in another one, carries the neutral too and needs nothing for its keys in this box.
    function branchesOf(cable) {
        const vertexes = new Map(cable.vertexes.map(vertex => [vertex.id, vertex]));
        const places = new Map(cable.vertexes.map(({id, type, point}) => [id, placeOf(id, type, point)])), found = {};
        const goesOn = (id, box) => Object.values(CABLES_SOCKET).some(other => other !== cable && other.vertexes.some(vertex => vertex.id === id) && !reached(other).has(box));
        for (const [start, box] of places) {
            if (!BOXES.includes(ITEMS[box]?.props.name)) continue;
            for (const first of nextTo(cable, start)) {
                if (places.get(first) === box) continue;
                const way = new Set([start, first]), end = {to: 'other', keys: 0};
                let isLamp = false, isOther = false;
                for (const id of way) {
                    if (id === start) continue;
                    if (places.get(id)) {
                        isOther = true;
                        continue;
                    }
                    const load = loadOf(vertexes.get(id));
                    end.keys += load.keys || 0;
                    isLamp ||= Boolean(load.isLamp);
                    isOther ||= Boolean(load.isOther) || Boolean(load.keys) && goesOn(id, box);
                    for (const next of cable.getConnectedVertexes(id)) way.add(next);
                }
                if (!isOther && end.keys && !isLamp) end.to = 'switch';
                else end.keys = 0;
                if (!isOther && isLamp && end.to !== 'switch' && ![...way].some(id => loadOf(vertexes.get(id)).keys)) end.to = 'lamp';
                (found[box] ||= []).push(end);
            }
        }
        return found;
    }

    // Sockets of a cable: {id, frame, place, ends} for each one that it goes to. "id" = the vertex, "place" = its number in the frame, "ends" = how
    // many ends of the cable come there. Their neighbours in the frame without any cable are fed by a jumper from the nearest socket that has
    // one, from the left one if two are as near: {id, frame, place, from}. "fed" = vertexes of all power cables.
    function socketsOf(cable, fed) {
        const own = new Set(cable.vertexes.map(({id}) => id));
        return [...new Set([...own].map(itemOf))].flatMap(frame => {
            const posts = ITEMS[frame]?.props.socket_group, row = posts?.length ? posts.map(({id}) => `${frame}|s|${id}`) : [frame];
            const isSocket = id => SOCKETS.includes(nameAt(id)), sources = row.filter(id => isSocket(id) && fed.has(id));
            return row.flatMap((id, place) => {
                if (!isSocket(id)) return [];
                if (own.has(id)) return [{id, frame, place, ends: cable.getConnectedVertexes(id).length}];
                const far = source => Math.abs(row.indexOf(source) - place), [from] = [...sources].sort((one, other) => far(one) - far(other));
                return !fed.has(id) && own.has(from) ? [{id, frame, place, from}] : [];
            });
        });
    }

    // For the core: IDs of everything a cable is joined to, and of the boxes and boards where it has a free point.
    function itemsOf(cable, places = reached(cable)) {
        const joined = Object.keys(cable.items).map(itemOf);
        return [...joined, ...[...places.keys()].filter(id => !joined.includes(id))];
    }

    // What this module needs to know about the drawing.
    function wiring() {
        cableGeometry.updateAll(); // when a height or a board changes, the core counts again only the cables of the open sheet
        const fed = new Set(Object.values(CABLES_SOCKET).filter(({type}) => isPower(type)).flatMap(({vertexes}) => vertexes.map(({id}) => id)));
        // Only print asks where cables lie. It takes nearly as long as the metres, so it is looked up at the first question, for all of them in one pass.
        let places;
        const liesOn = id => (places ||= cableGeometry.inOnePass(() => new Map(Object.values(CABLES_SOCKET).map(cable => [cable.id, cableGeometry.liesOn(cable)])))).get(id);
        return {
            boxes: new Set(Object.keys(ITEMS).filter(id => BOXES.includes(ITEMS[id].props?.name))),
            cables: Object.values(CABLES_SOCKET).map(cable => [cable, [...reached(cable)]]).map(([cable, places]) => ({
                id: cable.id, type: cable.type, title: global_tools[cable.type]?.title || cable.type,
                length: (cable.length_cables || 0) + (cable.length_lifting || 0),
                lies: () => liesOn(cable.id), // a key of PLACES
                ends: itemsOf(cable),
                branches: branchesOf(cable),
                sockets: socketsOf(cable, fed),
                // How many ends meet in each board: a cable that leaves it twice has two.
                exits: Object.fromEntries(places.filter(([id]) => SYMBOLS.includes(ITEMS[id].props.name)))
            }))
        };
    }

    // Cables of a line that begin at the board, one that leaves it twice also twice. "kinds" chooses among them, usually power cables.
    // A line that is not drawn yet will have one cable, of the type it has elsewhere or of three cores.
    function outgoing(board, line, survey, kinds = isPower) {
        const {cables} = survey.lines.get(line.id), given = cables.filter(({type}) => kinds(type));
        const own = given.filter(({ends}) => board.item && ends?.includes(board.item));
        if (own.length) return own.flatMap(cable => Array(cable.exits?.[board.item] || 1).fill(cable));
        if (given.length) return [given[0]];
        return cables.length ? [] : [{type: 'wire_3_', title: ''}];
    }

    // Which line every cable belongs to: {owner: cable -> {line, inherited}, conflicts: cable -> lines}. A power cable without a line of its own takes
    // the line of the cables it meets in junction boxes, however many boxes lie between. If those belong to different lines, nobody can tell which it is.
    // "joined" = all ends of the cables without a line that meet in these boxes, for each of them.
    function assignLines(cables, boxes) {
        const owner = new Map(), conflicts = new Map(), met = new Map(), seen = new Set(), own = new Map(), joined = new Map();
        for (const board of all()) for (const line of board.lines) for (const id of line.cables) own.set(id, line.id);
        for (const [id, line] of own) owner.set(id, {line, inherited: false});
        const power = cables.filter(({type}) => isPower(type));
        for (const cable of power) {
            for (const end of cable.ends) if (boxes.has(end)) met.set(end, [...met.get(end) || [], cable]);
        }
        // From a cable through the boxes: "group" = cables without a line of their own, "found" = lines of the others.
        const spread = start => {
            const group = new Set([start]), found = new Set();
            for (const cable of group) {
                for (const next of cable.ends.flatMap(end => met.get(end) || [])) {
                    if (next === start) continue;
                    if (own.has(next.id)) found.add(own.get(next.id));
                    else group.add(next);
                }
            }
            return {group, found};
        };
        for (const start of power) {
            if (own.has(start.id) || seen.has(start.id)) continue;
            const {group, found} = spread(start), ends = new Set([...group].flatMap(({ends}) => ends));
            for (const {id} of group) {
                seen.add(id);
                joined.set(id, ends);
                if (found.size > 1) conflicts.set(id, [...found]);
                else if (found.size) owner.set(id, {line: [...found][0], inherited: true});
            }
        }
        return {owner, conflicts, joined, power, spread};
    }

    const isBox = id => BOXES.includes(ITEMS[id]?.props?.name);

    // The same from the drawing alone, without any metres: those depend on it. "drafts" = cables that are not drawn yet, as {id, type, ends}.
    function owners(drafts = []) {
        const drawn = Object.values(CABLES_SOCKET).map(cable => ({id: cable.id, type: cable.type, ends: itemsOf(cable)}));
        return assignLines([...drawn, ...drafts], new Set(Object.keys(ITEMS).filter(isBox)));
    }

    // What feeds one cable with these ends: {line, boards: [the board of this line]}. Without a line these are the boards that it comes to, also through
    // junction boxes. Only for a cable without a line of its own that comes to a box it takes a walk through all the others, which is what "known" does.
    function feedOf(id, ends, known = owners) {
        for (const board of all()) for (const line of board.lines) if (line.cables.includes(id)) return {line, boards: [board]};
        const {owner, joined} = ends.some(isBox) ? known() : {}, found = findLine(owner?.get(id)?.line), reach = new Set(joined?.get(id) || ends);
        return found ? {line: found.line, boards: [found.board]} : {line: null, boards: all().filter(({item}) => item && reach.has(item))};
    }

    // All lines with their cables and metres.
    function survey({cables, boxes} = wiring()) {
        const {owner, conflicts, power, spread} = assignLines(cables, boxes);
        const lines = new Map(all().flatMap(board => board.lines).map(line => [line.id, {cables: [], types: [], length: 0}]));
        for (const cable of cables) {
            const given = owner.get(cable.id);
            if (!given) continue;
            const line = lines.get(given.line);
            line.cables.push({...cable, inherited: given.inherited});
            line.length += cable.length;
            let type = line.types.find(({type}) => type === cable.type);
            if (!type) line.types.push(type = {type: cable.type, title: cable.title, count: 0, length: 0});
            type.count++;
            type.length += cable.length;
        }
        // IDs of lines that a cable meets in junction boxes, whatever line it has itself.
        const through = id => {
            const cable = power.find(cable => cable.id === id);
            return cable ? [...spread(cable).found] : [];
        };
        // Does the line reach the cable only through a box? The one that comes from the board of the line does not need it.
        const isBehindBox = id => {
            const given = owner.get(id);
            if (!given || given.inherited) return Boolean(given);
            const {item} = findLine(given.line).board;
            return Boolean(item) && !power.find(cable => cable.id === id)?.ends.includes(item) && through(id).includes(given.line);
        };
        return {cables, owner, conflicts, lines, through, isBehindBox, free: power.filter(({id}) => !owner.has(id) && !conflicts.has(id))};
    }

    // ---- texts and numbers for people ----

    // Without a given width: a module per pole, two or four for an RCD with a neutral, or the width of the article in the catalogue.
    const catalogue = () => typeof boardParts === 'undefined' ? require('./board-parts.js') : boardParts;
    const widthOf = device => Number(device.width) || (kindOf(device).wide && Number(device.poles)) || (device.kind === 'rcd' && {'1N': 2, '3N': 4}[device.poles]) ||
        catalogue().hager(device)?.width || 0;

    // The least a device can take when its width is unknown: a module per phase for kinds that take one per pole.
    const leastWidth = device => widthOf(device) || (kindOf(device).wide && parseInt(device.poles)) || 1;

    // Modules of different makers are 17.5 to 18 mm wide. A sticker that is a little narrower than its device does no harm.
    const pitchOf = board => board.pitch || 17.5;
    const labelHeightOf = board => board.label_height || 20;

    // Spare for one cable in a board of this size, m. 1.2 is the number of the owner, 01.01.2027: "depending on the size of the board".
    // The others are derived from it, and the owner has not confirmed them yet.
    const suggestedTail = ({places}) => !places ? 1.2 : places <= 18 ? 0.8 : places <= 36 ? 1.2 : places <= 54 ? 1.5 : 1.8;
    const tailOf = board => board.tail === 'auto' ? suggestedTail(board) : board.tail ?? null; // null = the plan does not say it

    const perRow = board => board.per_row || Math.min(board.places || 12, 12);

    // Puts the devices on rails in the order of the tree. A device is never split between two rails.
    function pack(board) {
        const inRow = perRow(board);
        const known = board.places ? Math.ceil(board.places / inRow) : 0;
        const capacity = i => i < known ? Math.min(inRow, board.places - i * inRow) : inRow;
        const rows = [{used: 0, devices: []}];
        for (const {device, lines} of tree(board)) {
            if (isSource(device)) continue;
            const width = leastWidth(device);
            while (rows.at(-1).used + width > capacity(rows.length - 1) && (rows.at(-1).used || (width <= inRow && rows.length < known))) rows.push({used: 0, devices: []});
            const row = rows.at(-1);
            row.devices.push({device, lines, width, at: row.used});
            row.used += width;
        }
        while (rows.length < known) rows.push({used: 0, devices: []});
        return rows.map((row, i) => ({...row, places: board.places && i < known ? capacity(i) : null, extra: Boolean(board.places) && (i >= known || row.used > capacity(i))}));
    }

    // "missing" = modules that surely do not fit. "unplaced" = those left over when the rails are filled in the order of the board.
    function modules(board) {
        const sum = widths => widths.reduce((sum, width) => sum + width, 0);
        const own = board.devices.filter(device => !isSource(device)), widths = own.map(widthOf), used = sum(widths);
        return {
            used, unknown: widths.filter(width => !width).length, free: board.places ? board.places - used : null,
            missing: board.places ? Math.max(0, sum(own.map(leastWidth)) - board.places) : 0,
            // Without "per_row" the length of the rails of a big enclosure is only a guess.
            unplaced: board.per_row || board.places <= 12 ? sum(pack(board).filter(({extra}) => extra).map(({used, places}) => used - (places || 0))) : 0
        };
    }

    const title = device => kindOf(device).title + (device.name ? ` «${device.name}»` : '');

    // What a device is called on diagrams: its own name, or letters and the next free number.
    function codes(board) {
        const taken = new Set(board.devices.map(({name}) => name)), found = new Map(), last = {};
        for (const {device} of tree(board)) {
            const letters = CODES[device.kind] || CODES.other;
            let code = device.name;
            while (!code || (code !== device.name && taken.has(code))) code = letters + (last[letters] = (last[letters] || 0) + 1);
            found.set(device.id, code);
        }
        return found;
    }

    // A device in a list, where several may have the same title.
    function label(device) {
        const own = !device.name && findDevice(device.id);
        return (own ? codes(own.board).get(device.id) + ' ' : '') + title(device);
    }

    function ratings(device) {
        const {fields} = kindOf(device);
        const has = field => fields.includes(field) && device[field];
        return [
            has('current') ? has('curve') ? device.curve + device.current : device.current + ' А' : has('curve') && 'хар. ' + device.curve,
            has('poles') && FIELDS.poles.values[device.poles], has('breaking') && String(device.breaking).replace('.', ',') + ' кА', has('leakage') && device.leakage + ' мА',
            has('rcd_type') && 'тип ' + device.rcd_type, has('selective') && 'S', has('spd_type') && 'тип ' + device.spd_type, has('transfer') && FIELDS.transfer.values[device.transfer], has('phase')
        ].filter(Boolean).join(' · ');
    }

    const lineTitle = line => `Л${line.number}` + (line.name ? ' ' + line.name : '');

    // Where cables of a line lie, for print. Nothing as long as nobody has chosen a way in this board. It is not always what has been chosen: a cable to a lamp
    // lies on the ceiling in any case, and one between neighbours can stay in the wall. What is not drawn yet will lie as chosen.
    function placesOf(board, line, cables) {
        if (!board.direction && !board.lines.some(({direction}) => direction)) return [];
        const places = cables.length ? cables.map(({lies}) => lies()) : [line.direction || board.direction];
        return Object.keys(PLACES).filter(place => places.includes(place)).map(place => PLACES[place]);
    }

    const CSV_HEADER = ['Раздел', '№', 'Наименование', 'Параметры', 'Питание от', 'Модулей', 'Кабель', 'Длина, м', 'С запасом, м', 'Примечание'];

    // A line with several types of cable takes several rows, so that metres can be summed by type.
    function csvRows(board, {lines} = survey(), withReserve = metres => metres) {
        const metres = value => round(value).toFixed(2).replace('.', ',');
        const nameOf = id => {
            const device = board.devices.find(device => device.id === id);
            return device ? [label(device), ratings(device)].filter(Boolean).join(' ') : '';
        };
        const source = findLine(board.fed_by);
        const inlet = source ? `${source.board.name} ${lineTitle(source.line)}` : 'Ввод';
        return [
            ...tree(board).map(({device}, i) => ['Аппараты', i + 1, label(device), ratings(device),
                [device.from ? nameOf(device.from) : device.kind === 'generator' ? '' : inlet, device.reserve && 'II: ' + nameOf(device.reserve)].filter(Boolean).join('; '), String(widthOf(device) || '').replace('.', ','), '', '', '', device.note || '']),
            ...board.lines.flatMap(line => {
                const {types, cables} = lines.get(line.id);
                const start = cables => ['Линии', line.number, line.name, [LAYING[line.laying], ...placesOf(board, line, cables)].filter(Boolean).join('; '), nameOf(line.device), ''];
                return types.length ? types.map(type => [...start(cables.filter(cable => cable.type === type.type)), type.title, metres(type.length), metres(withReserve(type.length)), ''])
                    : [[...start([]), '', '', '', 'Нет кабеля на плане']];
            })
        ];
    }

    return {
        FIELDS, KINDS, LAYING, DIRECTIONS, SUPPLY, PROTECTION, SYMBOLS, SOCKETS, CSV_HEADER, load, save, all, get: getBoard, findLine, findDevice, below, routes, upstream, sourcesOf, isSource, feeds, tree, hasBreaker, hasRcd, isAfdd, aboveOf, earthingOf, phasesOf, isThreePhase, secondInletOf, besideMain, trunkOf, groupsOf, protectionOf, isRefused, undecided, protect,
        setBoard, setDevice, moveDevice, orderDevices, setLine, assign, follow, clashesIn, remove, unfilled, owners, feedOf, placesOf, survey, outgoing, placeOf, itemsOf, nextTo, reached, returnsTo, widthOf, leastWidth, pitchOf, labelHeightOf, suggestedTail, tailOf, perRow, pack, modules, title, codes, label, ratings, lineTitle, csvRows,
        set onchange(listener) { changed = listener; }
    };
})();
if (typeof module !== 'undefined') module.exports = boards;
