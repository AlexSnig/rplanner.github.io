// Contents of electrical boards: the devices, what feeds what, and the lines with their cables.
// The browser and Node.js both load this file. boards-ui.js shows the data, agent-commands.js gives it to agents.
//
//   board  {id, name, item, fed_by, places, per_row, pitch, label_height, earthing, dwelling, loop, loop_n, allowed, declared, devices, lines}
//          item = ID of the symbol on the plan or null, fed_by = ID of a line of another board or null,
//          places = DIN modules that fit into the enclosure, per_row = how many of them one rail takes,
//          pitch = width of a module in mm, label_height = height of its stickers in mm
//          For circuit-calc.js: earthing and dwelling = keys of SUPPLY, loop and loop_n = measured impedance of the loops L-PE and L-N at the
//          inlet of the board, Ω, allowed = power that the grid operator allows, kW, declared = rated power of all appliances of a house, kW
//   device {id, kind, from, name, note, width, …fields of its kind}
//          from = ID of the device that feeds it, null at the inlet. The order of devices is the order in the board.
//          A change-over switch also has reserve = ID of the device at its second input. A generator and an inverter are sources:
//          they stand beside the board and take no modules. An inverter may be fed from the board, a generator is not.
//   line   {id, number, name, device, laying, load, cos, cables}
//          laying = how its cables are laid, a key of LAYING; it decides how much current they stand.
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
        dwelling: {title: 'Жильё', values: {
            studio: 'Квартира 18–30 м²', gas: 'Квартира до 100 м², природный газ', lpg: 'Квартира до 100 м², сжиженный газ', stove: 'Квартира до 100 м², электроплита до 8,5 кВт',
            stove_large: 'Квартира до 100 м², электроплита до 10,5 кВт', garden: 'Садовый домик', big_gas: 'Квартира 100–300 м², природный газ', big_stove: 'Квартира 100–300 м², электроплита до 10,5 кВт',
            house: 'Дом без полного электроотопления', house_heated: 'Дом с полным электроотоплением'
        }}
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
            for (const line of board.lines) {
                line.name = String(line.name ?? '');
                line.device = board.devices.some(({id}) => id === line.device) ? line.device : null;
                if (!isKeyOf(LAYING, line.laying)) delete line.laying;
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

    // Every way the supply can come to a device: lists of devices, the nearest first. The first list is the normal supply: change-over
    // switches in position I and the grid behind an inverter. Goes on through the boards that feed this one.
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
            const next = [...path, device];
            if (device.from || !isSource(device)) walk(board, device.from, next, passed);
            if (isSource(device)) found.push(next); // a generator, or an inverter on its battery
            if (device.reserve) walk(board, device.reserve, next, passed);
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
    const LIMITS = {places: [1, 1000, true], per_row: [1, 48, true], pitch: [17, 18.5], label_height: [8, 45], loop: [0.01, 2000], loop_n: [0.01, 2000], allowed: [0.1, 10000], declared: [0.1, 10000]};
    const isKeyOf = (values, key) => typeof key === 'string' && Object.hasOwn(values, key); // a list of one text would pass for the text
    const LOAD = {load: [1, 1000000], cos: [0.1, 1]}; // of a line

    function limited(field, value) {
        const [min, max, whole] = LIMITS[field] || LOAD[field];
        if (value === null || value === undefined || value === '') return null;
        if (!(typeof value === 'number' && value >= min && value <= max && (!whole || Number.isInteger(value)))) {
            throw new Error(`"${field}" must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}.`);
        }
        return value;
    }

    function setBoard({id, ...given}) {
        const board = id ? getBoard(id) : {id: newId(), name: '', item: null, fed_by: null, devices: [], lines: []};
        const next = {};
        if ('name' in given) next.name = String(given.name ?? '').trim();
        for (const field of Object.keys(LIMITS)) if (field in given) next[field] = limited(field, given[field]);
        for (const [field, {values}] of Object.entries(SUPPLY)) {
            if (given[field] && !isKeyOf(values, given[field])) throw new Error(`"${field}" must be one of ${Object.keys(values).join(', ')}.`);
            if (field in given) next[field] = given[field] || null;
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
        for (const key of Object.keys(next)) {
            if (key in LIMITS || key in SUPPLY) put(board, {[key]: next[key]});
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
        if (!old) board.devices.push(device);
        changed();
        return device;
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
    function itemsOf(cable) {
        const joined = Object.keys(cable.items).map(itemOf);
        return [...joined, ...[...reached(cable).keys()].filter(id => !joined.includes(id))];
    }

    // What this module needs to know about the drawing.
    function wiring() {
        // When a height changes, the core counts again only the cables of the open sheet.
        for (const cable of Object.values(CABLES_SOCKET)) cable.updateCablesLength();
        const fed = new Set(Object.values(CABLES_SOCKET).filter(({type}) => isPower(type)).flatMap(({vertexes}) => vertexes.map(({id}) => id)));
        return {
            boxes: new Set(Object.keys(ITEMS).filter(id => BOXES.includes(ITEMS[id].props?.name))),
            cables: Object.values(CABLES_SOCKET).map(cable => [cable, [...reached(cable)]]).map(([cable, places]) => ({
                id: cable.id, type: cable.type, title: global_tools[cable.type]?.title || cable.type,
                length: (cable.length_cables || 0) + (cable.length_lifting || 0),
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

    // Finds the line of every cable. A power cable without a line of its own takes the line of the cables it meets in
    // junction boxes, however many boxes lie between. If those belong to different lines, nobody can tell which it is.
    function survey({cables, boxes} = wiring()) {
        const owner = new Map(), conflicts = new Map(), met = new Map(), seen = new Set(), own = new Map();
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
            const {group, found} = spread(start);
            for (const {id} of group) {
                seen.add(id);
                if (found.size > 1) conflicts.set(id, [...found]);
                else if (found.size) owner.set(id, {line: [...found][0], inherited: true});
            }
        }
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
        return {owner, conflicts, lines, through, isBehindBox, free: power.filter(({id}) => !owner.has(id) && !conflicts.has(id))};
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
                const {types} = lines.get(line.id);
                const start = ['Линии', line.number, line.name, LAYING[line.laying] || '', nameOf(line.device), ''];
                return types.length ? types.map(type => [...start, type.title, metres(type.length), metres(withReserve(type.length)), ''])
                    : [[...start, '', '', '', 'Нет кабеля на плане']];
            })
        ];
    }

    return {
        FIELDS, KINDS, LAYING, SUPPLY, SYMBOLS, SOCKETS, CSV_HEADER, load, save, all, get: getBoard, findLine, findDevice, below, routes, upstream, sourcesOf, isSource, feeds, tree,
        setBoard, setDevice, moveDevice, orderDevices, setLine, assign, follow, clashesIn, remove, unfilled, survey, outgoing, placeOf, itemsOf, nextTo, reached, returnsTo, widthOf, leastWidth, pitchOf, labelHeightOf, perRow, pack, modules, title, codes, label, ratings, lineTitle, csvRows,
        set onchange(listener) { changed = listener; }
    };
})();
if (typeof module !== 'undefined') module.exports = boards;
