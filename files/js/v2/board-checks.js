// Compares the contents of boards with ДБН В.2.5-23:2025, in force since 2026-01-01, breakers with ПУЕ:2026, chapter 3.1, and the way of
// the cables past risers with chapter 2.1.
// It only tells, it changes nothing.
// The browser and Node.js both load this file. boards-ui.js shows the result, agent-commands.js gives it to agents.
//
//   check() returns [{level, rule, clause, board, text, line?, device?}]
//     level  "must" = the norm demands it, "advice" = the norm recommends it,
//            "unknown" = something is not filled in, so a rule could not be checked
//     clause = where the rule comes from, ДБН unless named. The only rule without one is OWNER: nothing here is made up.
//
// It knows only what is on the plan. circuit-calc.js calculates load, short-circuit currents and voltage drop.
const boardChecks = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards, shapes = typeof cableRoutes === 'undefined' ? require('./cable-routes.js') : cableRoutes;

    // Permissible current of PVC cable with copper cores, A, by the way it is laid and the number of loaded cores.
    // IEC 60364-5-52:2009, tables B.52.2 and B.52.4, 30 °C. Cables laid in a bundle or in a hot place stand less.
    const MM2 = [1.5, 2.5, 4, 6, 10];
    const CAPACITY = {
        A2: {2: [14, 18.5, 25, 32, 43], 3: [13, 17.5, 23, 29, 39]},
        B2: {2: [16.5, 23, 30, 38, 52], 3: [15, 20, 27, 34, 46]},
        B1: {2: [17.5, 24, 32, 41, 57], 3: [15.5, 21, 28, 36, 50]},
        C: {2: [19.5, 27, 36, 46, 63], 3: [17.5, 24, 32, 41, 57]}
    };
    const WHERE = {A2: 'в утеплённой стене', B2: 'в трубе или узкой пустоте', B1: 'без трубы в пустоте от 5 диаметров кабеля', C: 'в штукатурке или по стене'};
    const RATINGS = [6, 8, 10, 13, 16, 20, 25, 32, 40, 50, 63];
    // ПУЕ:2026, 3.1.32: In <= Iz, and I2 <= 1.3 Iz for a breaker with a thermal release. I2 is the current that surely
    // trips it: 1.45 In for household breakers by EN 60898-1. So the second condition is always the stricter one.
    const protects = (current, laying, loaded, mm2) => 1.45 * current <= 1.3 * CAPACITY[laying][loaded][MM2.indexOf(mm2)];
    const highest = (laying, loaded, mm2) => RATINGS.findLast(current => protects(current, laying, loaded, mm2));
    const OWNER = {1.5: 10, 2.5: 16}; // what the owner of this fork installs, stricter than the norm for most ways of laying

    // An ordinary socket is made for 16 A: ПУЕ:2026, 6.6.21.
    const SOCKET = 16, isOrdinary = name => ['socket', 'socket_ip44', 'floor_socket', 'ceiling_socket'].includes(name);

    const SECTIONS = {'05': 0.5, '07': 0.75, 15: 1.5, 25: 2.5, 40: 4, 60: 6, 100: 10};

    // How near a cable may pass a riser and how near it may run along one, in centimetres: ПУЕ:2026, 2.1.77 and 2.1.79. Nearer than SLEEVE
    // it needs protection from damage. A duct for air may be as near as you like, only inside of it there must be no cable: 2.1.15.
    const GAS = {across: 10, beside: 40}, PIPE = {across: 5, beside: 10}, SLEEVE = 25;
    const RISERS = {
        gas_pipe: {whose: 'газового стояка', ...GAS}, heat_pipe: {whose: 'стояка отопления', isHot: true, ...PIPE}, water: {whose: 'сантехнического стояка', ...PIPE},
        drainage_column: {whose: 'канализационного стояка', ...PIPE}, ceiling_water: {whose: 'ввода водоснабжения', ...PIPE}, air: {whose: 'вентиляционного короба', isDuct: true, across: 0, beside: 0}
    };

    const BATHS = /^(bathtub|steel_bath|asym_bath|separate_bath|cabin_with_bath|cabin_with_sauna|(rectangular_|rounded_|quarter_)?shower_(cabin|system|set|panel|screen|ladder|pan|faucet)|hidden_shower_system|ceiling_shower|pentagonal_shower_corner|bath_mixer)/;
    const WET_NAMES = /ванн|душ|сануз|санвуз|с\/[ув]/i;

    const comma = value => String(value).replace('.', ',');
    const {hasBreaker, hasRcd, isAfdd, aboveOf} = model;
    const isLight = ({kind}) => kind === 'lamp' || kind === 'strip';
    const nameOf = device => [model.label(device), model.ratings(device)].filter(Boolean).join(' ');

    // «Л1», «Л1 и Л2», «Л1, Л2 и Л3»
    const listed = lines => lines.map(({number}) => 'Л' + number).join(', ').replace(/, ([^,]*)$/, ' и $1');

    function sectionOf(type) {
        const [, cores, size] = /^wire_([235])_(\d+)$/.exec(type) || [];
        return SECTIONS[size] && {cores: Number(cores), mm2: SECTIONS[size]};
    }

    // What the cable comes to, and in which room.
    function titleOf(vertex) {
        const [itemId, postId] = vertex.split('|s|'), {props} = ITEMS[itemId], {name, socket_group} = props, room = nameOfRoom(roomOf(props));
        return `«${global_tools[socket_group?.find(({id}) => id === postId)?.name || name]?.title || name}»${room && ` (${room})`}`;
    }

    const nameOfRoom = room => [...(room?.zones || []), room || {}].map(({name}) => name).find(name => name && name !== 'none') || '';
    const roomOf = ({id_room, pc}) => ROOMS2[id_room] || Object.values(ROOMS2).find(({polygon}) => pc && polygon.length && LIB.isPointOverPolygon(pc, polygon));

    // Rooms with a bath or a shower, by the name of a zone or by what stands there.
    function bathrooms() {
        const wet = new Set(Object.values(ROOMS2).filter(({zones}) => (zones || []).some(({name}) => WET_NAMES.test(name))));
        for (const {props} of Object.values(ITEMS)) if (BATHS.test(props?.name) && roomOf(props)) wet.add(roomOf(props));
        return wet;
    }

    // What every power cable of the drawing ends at: {kind, wet, name, vertex, room} for each consumer. "wet" = it stands in a bathroom.
    function drawn(wet = bathrooms()) {
        const isInWet = point => [...wet].some(({polygon}) => polygon.length && LIB.isPointOverPolygon(point, polygon, 0));
        // Thermostat → its heating cables. A mat may lie in a bathroom while the thermostat hangs outside.
        const heated = new Map();
        for (const {vertexes} of Object.values(CABLES_WARM_FLOOR)) {
            for (const {id} of vertexes) heated.set(id, [...heated.get(id) || [], ...vertexes.map(({point}) => point)]);
        }
        const consumer = ({id, point}) => {
            const [itemId, postId] = id.split('|s|');
            if (LED_STRIPS[itemId] || LINE_STRIPS[itemId] || STRIPES_LIGHT[itemId]) {
                const room = roomOf({pc: point});
                return {kind: 'strip', wet: wet.has(room), name: 'led_strip', vertex: id, room: room?.id};
            }
            const props = ITEMS[itemId]?.props;
            if (!props) return null;
            const name = props.socket_group?.find(({id}) => id === postId)?.name || props.name;
            const {group} = global_tools[name] || {};
            const kind = model.SOCKETS.includes(name) ? 'socket' : name === 'wire_stove' ? 'stove' : name === 'wire_light' || group === 'lights' ? 'lamp'
                : name === 'socket_thermo' && heated.has(id) ? 'heat' : group === 'switches' ? 'switch' : group === 'wires' || /^fan/.test(name) ? 'other' : null;
            const room = roomOf(props);
            return kind && {kind, wet: wet.has(room) || (kind === 'heat' && heated.get(id).some(isInWet)), name, vertex: id, room: room?.id};
        };
        return new Map(Object.values(CABLES_SOCKET).map(cable => [cable.id, cable.vertexes.map(consumer).filter(Boolean)]));
    }

    // The risers on the plan: {id, room, polygon, whose, across, beside}. One that stands in a wall or behind plasterboard has no room and counts all round.
    // A pipe along the floor has no height and no diameter on the plan.
    const pipes = () => Object.values(ITEMS).filter(({props, polygon}) => RISERS[props?.name] && !props.demount && polygon?.length > 2)
        .map(({props, polygon}) => ({id: props.id, room: roomOf(props)?.id, polygon, ...RISERS[props.name]}));

    // How near the cables on the plan come to risers, the nearest first: [{cable, pipe, kind, gap, least, isTooNear, device, between}], gap =
    // centimetres, least = how many it takes. Only what lies in the room of the riser or in its walls counts. kind: "along" = the cable goes up or down
    // the wall to this device, "past" = it passes the riser, "behind" = it does so inside a wall, and how deep is not on the plan. between = what it
    // joins there, if that are devices.
    function nearPipes() {
        const found = [], risers = typeof ITEMS === 'undefined' ? [] : pipes(), rooms = risers.length ? Object.values(ROOMS2).map(({polygon}) => polygon) : [];
        const deviceAt = ({id, type, point}) => type === 'node' ? model.placeOf(id, type, point) : id, propsOf = device => ITEMS[device?.split('|s|')[0]]?.props || {};
        // Where a device hangs on the face of its wall. The cable ends in the symbol, somewhere before the wall.
        const faceAt = vertex => {
            const {name, projection, pc} = propsOf(deviceAt(vertex)), {x, y} = vertex.point;
            if (global_tools[name]?.anchor !== 'wall' || !projection || !pc) return null;
            const out = {x: pc.x - projection.x, y: pc.y - projection.y}, t = ((x - projection.x) * out.x + (y - projection.y) * out.y) / (out.x ** 2 + out.y ** 2 || 1);
            return {x: x - out.x * t, y: y - out.y * t};
        };
        for (const cable of risers.length ? Object.values(CABLES_SOCKET) : []) {
            const {vertexes} = cable, devices = vertexes.map(deviceAt), faces = vertexes.map(faceAt), parts = [], isBend = i => !devices[i];
            const nextTo = i => cable.getConnectedVertexes(vertexes[i].id).map(id => vertexes.findIndex(other => other.id === id));
            // With bends in the walls a cable stays there from one device to the next, as wiring-layers.js counts it. Otherwise it comes down
            // from the ceiling or up from the floor.
            const staysInWalls = (from, to) => {
                const way = [from, to];
                while (isBend(way.at(-1))) { // no ring is without a device: the ends of a cable that comes back to a box are two points of the box
                    const further = nextTo(way.at(-1)).filter(i => i !== way.at(-2));
                    if (further.length !== 1) return false; // it ends or branches here
                    way.push(further[0]);
                }
                const heights = [from, way.at(-1)].map(i => parseFloat(propsOf(devices[i]).over_floor?.value) || 0);
                return way.length > 2 && shapes.isInsideWalls(way.map(i => faces[i] || vertexes[i].point), heights, WALLS);
            };
            vertexes.forEach((_, i) => {
                for (const next of nextTo(i)) {
                    const pair = [i, next], hasBend = pair.some(isBend), way = shapes.partsOf(rooms, ...pair.map(k => hasBend && faces[k] || vertexes[k].point));
                    parts.push(...way.map(part => ({...part, kind: part.isInWall ? 'behind' : 'past', between: pair.map(k => devices[k])})));
                    if (faces[i] && !staysInWalls(i, next)) parts.push({...shapes.partsOf(rooms, faces[i])[0], kind: 'along', device: devices[i]});
                }
            });
            for (const pipe of risers) for (const {kind, ends, room, device, between} of parts) {
                if (pipe.room && room !== ROOMS2[pipe.room].polygon) continue;
                const gap = shapes.gapTo(pipe.polygon, ...ends), least = kind === 'along' ? pipe.beside : pipe.across;
                found.push({cable: cable.id, pipe, kind, gap, least, device, between, isTooNear: gap < (pipe.isDuct ? 0.1 : least - 0.01)});
            }
        }
        return found.sort((one, other) => one.gap - other.gap);
    }

    // What of it has to be told: for every riser each device that it stands too near to, and the nearest place of each cable that passes it. A cable
    // that begins at a device is as near as the device itself, and that is told already. One that is too near in the room has to be moved anyway, so
    // then there is nothing to ask about the wall.
    function tooNear(near) {
        return [...new Set(near.map(({pipe}) => pipe))].flatMap(pipe => {
            const [along, past, behind] = ['along', 'past', 'behind'].map(kind => near.filter(one => one.pipe === pipe && one.kind === kind && one.isTooNear));
            const nearest = (list, field) => list.filter((one, i) => i === list.findIndex(other => other[field] === one[field]));
            const isToldOf = ({cable, gap, between}) => along.some(one => one.cable === cable && between.includes(one.device) && one.gap < gap + 0.1);
            return [
                ...nearest(along, 'device'), ...nearest(past.filter(one => !isToldOf(one)), 'cable'),
                ...nearest(behind.filter(({cable}) => !past.some(one => one.cable === cable)), 'cable'),
            ];
        });
    }

    // Does the breaker protect the cable? While nobody has said how it is laid, only what is wrong everywhere is a mistake.
    function overload(say, breaker, laying, loaded, mm2) {
        const {current} = breaker, clause = 'п. 8.7, ПУЕ:2026 п. 3.1.32', way = laying || 'C';
        const cable = `${loaded === 3 ? 'трёхфазного кабеля' : 'кабеля'} ${comma(mm2)} мм²`;
        if (!protects(current, way, loaded, mm2)) {
            say('must', 'breaker_cable', clause, `${nameOf(breaker)} слишком велик для ${cable}: ${WHERE[way]} не больше ${highest(way, loaded, mm2)}\u00a0А.`);
            return;
        }
        if (!laying && !protects(current, 'A2', loaded, mm2)) {
            const fits = Object.keys(WHERE).filter(way => protects(current, way, loaded, mm2)).map(way => WHERE[way]);
            say('unknown', 'laying', clause, `${nameOf(breaker)} подходит для ${cable}, только если он проложен ${fits.join(', ')}. Укажите прокладку линии.`);
        }
        if (current > OWNER[mm2]) say('advice', 'owner_limit', null, `${nameOf(breaker)} для ${cable}: у вас принято не больше ${OWNER[mm2]}\u00a0А.`);
    }

    function check(survey = model.survey(), consumers = drawn()) {
        const found = [], near = nearPipes();
        const report = (level, rule, clause, board, text, place = {}) => found.push({level, rule, clause, board: board.id, text, ...place});
        const all = model.all();
        const feedsBoard = line => all.some(({fed_by}) => fed_by === line.id);
        const below = new Map(); // RCD → RCDs right behind it

        for (const board of all) {
            const noRcd = [], noAfdd = [], bareRcd = new Set(), bareAfdd = new Set(), shared = new Map(), told = model.phasesOf(board), trunk = model.trunkOf(board), [main] = model.protectionOf(board).breaker;
            const top = aboveOf(board).at(-1), second = model.secondInletOf(top);
            let feedsItself = !board.lines.length; // something other than boards
            for (const line of board.lines) {
                const {cables} = survey.lines.get(line.id);
                const say = (level, rule, clause, text) => report(level, rule, clause, board, `${model.lineTitle(line)}: ${text}`, {line: line.id});
                const power = cables.map(cable => ({...sectionOf(cable.type), exits: cable.exits, to: consumers.get(cable.id) || []})).filter(({mm2}) => mm2);
                // A thin cable to a light strip may be the low-voltage side of its driver, so its section says nothing.
                const wires = power.filter(({mm2, to}) => mm2 >= 1.5 || !to.some(({kind}) => kind === 'strip'));
                const to = power.flatMap(({to}) => to), toBoard = feedsBoard(line);
                const isGroup = !toBoard || to.length > 0; // a line to a board may feed a socket on its way
                feedsItself ||= isGroup;
                const has = kind => to.some(point => point.kind === kind);
                const light = to.some(isLight), wet = to.some(({wet}) => wet);
                const wetSocket = to.some(({kind, wet}) => kind === 'socket' && wet), wetLight = to.some(point => isLight(point) && point.wet);
                const chain = line.device ? model.upstream(board, line.device) : [];
                const breaker = chain.find(hasBreaker), rcds = chain.filter(hasRcd), afdd = chain.some(isAfdd);
                const phases = ({cores}, own = breaker) => cores === 5 && model.isThreePhase(board, own) ? 3 : 1;
                const thinnest = list => list.length ? Math.min(...list.map(({mm2}) => mm2)) : Infinity;

                if (!power.length) say('unknown', 'no_cable', null, 'на плане нет силового кабеля, поэтому неизвестно, что она питает.');
                if (thinnest(wires) < 1.5) {
                    say('must', 'section', 'п. 8.7, табл. 8.1', `кабель ${comma(thinnest(wires))} мм², а нужно не меньше 1,5 мм².`);
                } else if (toBoard && thinnest(wires) < 2.5) {
                    say('unknown', 'feeder_section', 'п. 8.7, табл. 8.1', 'питает щит кабелем 1,5 мм². К квартирному щиту или счётчику нужно не меньше 2,5 мм².');
                }
                // Two cores are enough only from a box down to a switch: the lamp gets its PE from the box. A light strip may be fed by its driver.
                const isDrop = ({to, exits = {}}) => to.length > 0 && to.every(({kind}) => kind === 'switch') && !Object.keys(exits).length ||
                    to.some(({kind}) => kind === 'strip') && to.every(point => point.kind === 'switch' || isLight(point));
                if (isGroup && wires.some(wire => wire.cores === 2 && !isDrop(wire))) {
                    say('must', 'no_earth', 'п. 7.22', 'есть двухжильный кабель без PE, а однофазная линия должна быть трёхпроводной. Две жилы подходят только для спуска от коробки к выключателю.');
                }
                if (has('stove')) {
                    const single = thinnest(wires.filter(wire => phases(wire) === 1));
                    // Two poles and five cores may as well be two phases with a neutral, which a single-phase rule does not cover.
                    const isTwoPhase = told !== 1 && breaker?.poles === '2' && wires.filter(({mm2}) => mm2 < 6).every(({cores}) => cores === 5);
                    if (single < 6 && isTwoPhase) say('unknown', 'stove_phases', 'п. 7.23', `автомат двухполюсный, а кабель ${comma(single)} мм² пятижильный. Если плита подключена к одной фазе, нужно не меньше 6 мм². Для двух фаз этого правила нет.`);
                    else if (single < 6) say('must', 'stove_section', 'п. 7.23', `однофазной плите нужен медный кабель не меньше 6 мм², а не ${comma(single)}.`);
                    if (to.some(({kind}) => kind !== 'stove')) say('must', 'stove_line', 'п. 7.23', 'электроплите нужна отдельная линия, а здесь есть и другие потребители.');
                }
                if (has('socket') && (light || has('switch'))) say('advice', 'mixed_line', 'п. 7.23', 'питает и розетки, и освещение. Рекомендуются отдельные линии.');

                // ---- risers ----
                // What is true for several lines, as where they all leave the board, is told once for all of them.
                const tell = (level, rule, clause, text) => shared.set(text, {level, rule, clause: `ПУЕ:2026 п. ${clause}`, text, lines: (shared.get(text)?.lines || new Set()).add(line)});
                const risers = near.filter(({cable}) => cables.some(({id}) => id === cable)), sleeves = risers.filter(({pipe, kind, gap}) => !pipe.isDuct && kind !== 'along' && gap < SLEEVE);
                for (const {pipe: {whose, isDuct}, kind, gap, least, device} of tooNear(risers)) {
                    const where = gap < 1 ? `на месте ${whose}` : `в ${Math.floor(gap)} см от ${whose}`;
                    if (isDuct) tell('must', 'air_duct', '2.1.15', `кабель проходит на месте ${whose}. Внутри него вести проводку нельзя, а пересечь его можно только одиночным кабелем в стальной трубе.`);
                    else if (kind === 'along') tell('must', 'pipe_beside', '2.1.79', `кабель идёт по стене к прибору ${titleOf(device)} ${where}, а вдоль него нужно не меньше ${least} см.`);
                    else if (kind === 'past') tell('must', 'pipe_across', '2.1.77', `кабель проходит ${where}, а нужно не меньше ${least} см.`);
                    else tell('unknown', 'pipe_behind', '2.1.77', `кабель идёт в стене возле ${whose}. Проверьте, чтобы между ними было не меньше ${least} см.`);
                }
                if (sleeves.length) {
                    const isHot = sleeves.some(({pipe}) => pipe.isHot);
                    tell('unknown', 'pipe_sleeve', isHot ? '2.1.77, 2.1.78' : '2.1.77', `кабель проходит ближе ${SLEEVE} см к стояку. Защитите его от повреждений по ${SLEEVE} см в каждую сторону от трубы${isHot ? ', а возле отопления и от нагрева' : ''}: на плане такой защиты не видно.`);
                }

                if (!line.device) {
                    say('unknown', 'no_device', null, 'не выбран аппарат, поэтому её защита не проверена.');
                    continue;
                }

                // ---- overcurrent ----
                if (!breaker) {
                    say('must', 'no_breaker', 'п. 8.4', 'в проекте нет автомата, который защищает её от сверхтока.');
                } else if (!breaker.current) {
                    say('unknown', 'no_current', null, `у аппарата «${nameOf(breaker)}» не указан ток, поэтому кабель не проверен.`);
                } else {
                    for (const loaded of [2, 3]) {
                        const mm2 = thinnest(wires.filter(wire => MM2.includes(wire.mm2) && (phases(wire) === 3 ? 3 : 2) === loaded));
                        if (mm2 < Infinity) overload(say, breaker, line.laying, loaded, mm2);
                    }
                    // For a thinner cable the limit of the owner says the same already.
                    if (breaker.current > SOCKET && thinnest(wires) > 2.5 && to.some(({name}) => isOrdinary(name))) {
                        say('advice', 'socket_rating', 'ПУЕ:2026 п. 6.6.21', `${nameOf(breaker)} больше 16\u00a0А, на которые рассчитана обычная розетка: перегрузку розетки он не отключит.`);
                    }
                }

                // ---- on every other supply ----
                // What stands before a change-over switch or an inverter does nothing while another source feeds the line.
                const isFine = devices => devices.some(device => hasRcd(device) && device.leakage <= 30), said = new Set();
                const hasFireRcd = devices => devices.some(device => hasRcd(device) && !(device.leakage > 300));
                for (const route of model.routes(board, line.device).slice(1)) {
                    const source = route.at(-1), from = `при питании от ${model.isSource(source) ? `«${model.label(source)}»` : 'второго ввода'}`;
                    const other = route.find(hasBreaker);
                    const once = (level, rule, clause, text) => {
                        if (!said.has(rule)) say(level, rule, clause, `${from}: ${text}`);
                        said.add(rule);
                    };
                    if (breaker && !other) {
                        once('must', 'backup_no_breaker', 'п. 8.4, HD 60364-5-551 п. 551.4.1', 'между источником и линией нет автомата, который защищает её от сверхтока.');
                    } else if (other && other !== breaker && !other.current) {
                        once('unknown', 'backup_no_current', null, `у аппарата «${nameOf(other)}» не указан ток, поэтому кабель не проверен.`);
                    } else if (other !== breaker && other?.current) {
                        for (const loaded of [2, 3]) {
                            const mm2 = thinnest(wires.filter(wire => MM2.includes(wire.mm2) && (phases(wire, other) === 3 ? 3 : 2) === loaded));
                            if (mm2 < Infinity) overload((level, rule, clause, text) => once(level, 'backup_' + rule, clause, text), other, line.laying, loaded, mm2);
                        }
                    }
                    if ((has('socket') || wet) && isFine(chain) && !isFine(route)) {
                        once('must', 'backup_rcd', 'п. 7.24, HD 60364-5-551 п. 551.4.2', 'между источником и линией нет УЗО до 30 мА, а то, что стоит на вводе от сети, тогда не действует.');
                    }
                    // The rules for bathrooms and heating do not depend on where the electricity comes from.
                    if ((wetSocket || wetLight) && afdd && !route.some(isAfdd)) {
                        once('must', 'backup_wet_afdd', [wetSocket && 'п. 7.25', 'п. Д.3.6'].filter(Boolean).join(', '), 'линии ванной остаются без УЗДП.');
                    }
                    if (wetLight && breaker?.poles !== '1' && other !== breaker && other?.poles === '1') {
                        once('must', 'backup_wet_light_poles', 'п. 7.27', 'освещению в ванной нужен двухполюсный автомат, а этот путь защищает однополюсный.');
                    }
                    if (has('heat') && rcds.length && afdd && !(route.some(hasRcd) && route.some(isAfdd))) {
                        once('must', 'backup_heat', 'п. 13.1', `электрическому обогреву не хватает ${[!route.some(hasRcd) && 'УЗО', !route.some(isAfdd) && 'УЗДП'].filter(Boolean).join(' и ')}.`);
                    }
                    if (isGroup && !said.has('backup_rcd') && hasFireRcd(chain) && !hasFireRcd(route)) bareRcd.add(line);
                    if (isGroup && !wetSocket && !wetLight && !has('heat') && afdd && !route.some(isAfdd)) bareAfdd.add(line);
                }

                // ---- residual current ----
                if ((has('socket') || wet) && !rcds.some(({leakage}) => leakage <= 30)) {
                    const clause = [has('socket') && 'п. 7.24', wet && 'п. 7.25, ДСТУ HD 60364-7-701'].filter(Boolean).join(', ');
                    const whom = wet ? 'линиям ванной' : 'розеткам', blank = rcds.find(({leakage}) => !leakage);
                    if (blank) say('unknown', 'no_leakage', clause, `у аппарата «${nameOf(blank)}» не указан ток утечки, а ${whom} нужно УЗО до 30 мА.`);
                    else say('must', wet ? 'wet_rcd' : 'socket_rcd', clause, `${whom} нужно УЗО с током утечки не больше 30 мА.`);
                }
                if (wetLight) {
                    if (breaker?.poles === '1') say('must', 'wet_light_poles', 'п. 7.27', 'освещению в ванной нужен двухполюсный автомат, как в помещении с повышенной опасностью.');
                    else if (breaker && !breaker.poles) say('unknown', 'no_poles', 'п. 7.27', `у аппарата «${nameOf(breaker)}» не указаны полюса, а освещению в ванной нужен двухполюсный.`);
                }
                if (isGroup && !hasFireRcd(chain)) noRcd.push(line);

                // ---- arc faults ----
                if ((wetSocket || wetLight) && !afdd) {
                    say('must', 'wet_afdd', [wetSocket && 'п. 7.25', 'п. Д.3.6'].filter(Boolean).join(', '), `${wetSocket ? wetLight ? 'розеткам и освещению' : 'розеткам' : 'освещению'} в ванной нужно УЗДП. Хватит и одного общего в щите (п. 7.26).`);
                } else if (isGroup && !afdd && !has('heat')) {
                    noAfdd.push(line);
                }
                if (has('heat') && !(rcds.length && afdd)) {
                    say('must', 'heat', 'п. 13.1', `электрическому обогреву нужно ${[!rcds.length && 'УЗО', !afdd && 'УЗДП'].filter(Boolean).join(' и ')}.`);
                }
            }
            for (const {level, rule, clause, text, lines: [line, ...others]} of shared.values()) {
                report(level, rule, clause, board, `${others.length ? listed([line, ...others]) : model.lineTitle(line)}: ${text}`, others.length ? {} : {line: line.id});
            }
            // The code wants enough of it to join the cable again, without a number. Nobody but the user may make a ready estimate longer,
            // so an older plan keeps its metres and says so.
            if (model.tailOf(board) === null && survey.cables.some(({exits}) => exits?.[board.item])) {
                report('advice', 'board_tail', 'ПУЕ:2026 п. 2.1.54', board, `Запас кабеля в щите не указан, поэтому на каждый кабель считается 0,15 м, как у розетки. По размеру щита это ${comma(model.suggestedTail(board))} м: нажмите «По размеру» в настройках щита.`);
            }
            if (noRcd.length && !model.isRefused(board, 'rcd')) report('advice', 'fire_rcd', 'п. 7.24', board, `${listed(noRcd)}: нет УЗО до 300 мА. На вводе его рекомендуют ставить для защиты от возгорания.`);
            if (noAfdd.length && !model.isRefused(board, 'afdd')) report('advice', 'afdd', 'п. 7.26', board, `${listed(noAfdd)}: нет УЗДП. Для новых жилых домов его рекомендуют, для гостиниц и общежитий оно обязательно. Хватит одного общего в щите. На линии пожарной защиты его ставить нельзя (п. Д.3.5).`);
            // The same recommendations while the lines are fed from elsewhere. That there is nothing at all has been said above.
            const elsewhere = 'при питании от второго ввода или источника остаются без', behind = 'то, что стоит до переключателя или инвертора, тогда не действует. Общее для всех линий ставят после него.';
            if (bareRcd.size) report('advice', 'backup_fire_rcd', 'п. 7.24', board, `${listed([...bareRcd])}: ${elsewhere} УЗО до 300 мА, ${behind}`);
            if (bareAfdd.size) report('advice', 'backup_afdd', 'п. 7.26', board, `${listed([...bareAfdd])}: ${elsewhere} УЗДП, ${behind}`);

            const {past} = model.besideMain(board), other = model.secondInletOf(board), named = board.devices.find(({id}) => id === board.main);
            const meter = trunk.find(({kind}) => kind === 'meter'), early = trunk.slice(0, trunk.indexOf(meter) + 1); // all lines go through this meter
            for (const device of board.devices) {
                const before = model.upstream(board, device.id).slice(1), isOnOwnSupply = [device, before.at(-1)].some(one => one && model.isSource(one) && !one.from);
                const say = (level, rule, clause, text) => report(level, rule, clause, board, text, {device: device.id});
                if (hasRcd(device)) {
                    // On the way from every supply, not only from the grid.
                    const uppers = new Set(model.routes(board, device.id).map(route => route.slice(1).find(hasRcd)).filter(Boolean));
                    for (const upper of uppers) below.set(upper, [...below.get(upper) || [], device]);
                }
                // What the board says about its own phases has to agree.
                const isThree = ({poles}) => ['3', '3N', '4'].includes(poles), isSingle = ({poles}) => ['1', '1N', '2'].includes(poles);
                const above = before.filter(upper => !model.isSource(upper)), narrow = isThree(device) && above.find(isSingle);
                const phased = !isThree(device) && device.phase && above.find(({phase}) => phase);
                if (narrow) say('unknown', 'phase_conflict', null, `${nameOf(device)}: трёхфазный аппарат стоит после однофазного «${nameOf(narrow)}». Проверьте полюса или питание.`);
                else if (told === 1 && isThree(device) && !isOnOwnSupply && !above.some(isThree)) say('unknown', 'phase_conflict', null, `${nameOf(device)}: трёхфазный аппарат, а ввод указан однофазный. Проверьте полюса или фазы ввода.`);
                else if (phased && phased.phase !== device.phase) say('unknown', 'phase_conflict', null, `${nameOf(device)}: указана фаза ${device.phase}, а питание идёт от «${nameOf(phased)}» с фазой ${phased.phase}.`);
                else if (isSingle(device) && !above.some(isSingle)) {
                    // One phase goes in, so there cannot be several behind it, nor can it be there for a whole board with three.
                    const several = device.phase ? [] : [...new Set(board.devices.filter(({id, phase}) => phase && model.upstream(board, id).includes(device)).map(({phase}) => phase))].sort();
                    if (several.length > 1) say('unknown', 'phase_conflict', null, `${nameOf(device)}: однофазный аппарат, а после него указаны фазы ${several.join(', ')}. Проверьте полюса или фазы.`);
                    else if (told === 3 && !isOnOwnSupply && trunk.includes(device)) say('unknown', 'phase_conflict', null, `${nameOf(device)}: однофазный аппарат стоит на вводе всего щита, а ввод указан трёхфазный. Проверьте полюса или фазы ввода.`);
                }
                // The order at the inlet, however it has come about. Surge protection beside the meter stands before it as well.
                if (past.includes(device)) say('unknown', 'past_main', null, `${nameOf(device)}: питание идёт мимо вводного автомата «${nameOf(named)}», поэтому он и общая защита щита здесь не действуют. Подключите аппарат после них. Если вводной автомат стоит до щита, укажите его номинал.`);
                const isEarly = device.kind === 'spd' ? !before.some(one => one === meter || model.isSource(one) || other.has(one.id)) : (hasRcd(device) || isAfdd(device)) && early.includes(device);
                if (meter && isEarly) say('advice', 'before_meter', 'п. 16.4', `${nameOf(device)}: стоит до счётчика «${nameOf(meter)}». Если счётчик расчётный, аппараты до него пломбируют, поэтому защиту щита ставят после него.`);
                // The line that hangs on it says so itself.
                if (device === main && !device.current && !board.lines.some(line => line.device === device.id)) say('unknown', 'no_current', null, `${nameOf(device)}: не указан ток вводного автомата, поэтому нагрузка с ним не сравнена.`);
                if (device.kind === 'changeover') {
                    if (!device.reserve) say('unknown', 'no_second_supply', null, `${nameOf(device)}: не выбран второй ввод.`);
                    else if (!model.sourcesOf(board, device.id).length) say('unknown', 'same_supply', null, `${nameOf(device)}: ни на одном вводе нет ни генератора, ни инвертора. Если это не второй ввод от сети, добавьте источник в щит.`);
                    if (!device.transfer) say('unknown', 'transfer', 'п. 14.6', `${nameOf(device)}: укажите, ручной он (I-0-II) или АВР. Источники не должны включаться параллельно, а сам переключатель должен отвечать ДСТУ EN 60947-6-1.`);
                    if (!device.poles) say('unknown', 'no_poles', 'HD 60364-5-551 п. 551.6.2', `${nameOf(device)}: укажите полюса, чтобы проверить, отключается ли N.`);
                    else if (['1', '3'].includes(device.poles)) say('unknown', 'backup_neutral', 'HD 60364-5-551 п. 551.6.2', `${nameOf(device)}: N не переключается. В сети TN-S проверьте, что второй путь между N и PE не заставит УЗО срабатывать без причины.`);
                }
                if (model.isSource(device)) {
                    // Some switch or line has to depend on it.
                    const used = model.below(board, device.id);
                    if (!used.size && !board.lines.some(line => line.device === device.id)) say('unknown', 'unused_source', null, `${nameOf(device)} ничего не питает. Выберите его как второй ввод переключателя.`);
                    else say('unknown', 'backup_earth', 'HD 60364-5-551 п. 551.4.3.2', `${nameOf(device)}: без сети защита не должна зависеть от заземления сети. Проверьте, что у установки есть своё заземление.`);
                }
                if (isAfdd(device) && !hasBreaker(device)) {
                    // On every supply. That of the grid may have the main breaker before the first board, a second inlet has another one.
                    const breakers = model.routes(board, device.id).map(route => {
                        const last = route.at(-1), from = model.isSource(last) ? `«${nameOf(last)}»` : second.has(last.id) ? 'второго ввода' : '';
                        return {from, breaker: route.slice(1).find(hasBreaker) || (!from && top.inlet ? {current: top.inlet} : null)};
                    });
                    const bare = breakers.find(({breaker}) => !breaker), greatest = Math.max(...breakers.map(({breaker}) => breaker?.current || 0));
                    if (bare) say('must', 'afdd_breaker', 'п. Д.3.2', `${nameOf(device)}: в проекте перед ним нет автомата${bare.from ? ` при питании от ${bare.from}` : ''}, а он обязателен.`);
                    if (greatest > device.current) say('must', 'afdd_current', 'п. Д.3.2', `${nameOf(device)}: автомат перед ним на ${comma(greatest)} А, а должен быть не больше ${comma(device.current)} А.`);
                    else if (!bare && (!device.current || breakers.some(({breaker}) => !breaker.current))) say('unknown', 'afdd_current', 'п. Д.3.2', `${nameOf(device)}: укажите ток УЗДП и автомата перед ним, чтобы их сравнить.`);
                }
            }
            // A device further down does not protect what is fed from here.
            if (board.devices.length && feedsItself && !model.protectionOf(board).spd.length) {
                if (model.isRefused(board, 'spd')) report('advice', 'no_spd', 'п. 8.6, ПУЕ:2026 п. 2.1.82', board, 'УЗИП решено не ставить. Защита от грозовых перенапряжений не обязательна, если сеть полностью проложена в земле, а стойкость приборов к импульсам отвечает табл. 2.1.17, или если гроз меньше 25 часов в год. При воздушной линии и большем числе гроз она нужна.');
                else report('must', 'no_spd', 'п. 8.6', board, 'Нет УЗИП ни здесь, ни в щите выше. Для защиты электроники от перенапряжений его следует предусмотреть.');
            }
        }

        for (const [upper, lower] of below) {
            const {board} = model.findDevice(upper.id), place = {device: upper.id};
            const largest = Math.max(...lower.map(({leakage}) => leakage || 0));
            if (!upper.leakage || lower.some(({leakage}) => !leakage)) {
                report('unknown', 'rcd_leakage', 'п. 7.24', board, `${nameOf(upper)}: чтобы проверить селективность, укажите ток утечки у него и у УЗО после него.`, place);
            }
            if (upper.leakage < 3 * largest) {
                report('must', 'rcd_ratio', 'п. 7.24', board, `${nameOf(upper)}: после него стоит УЗО на ${comma(largest)} мА, поэтому у него должно быть не меньше ${comma(3 * largest)} мА.`, place);
            }
            if (!upper.selective) report('unknown', 'rcd_delay', 'п. 7.24', board, `${nameOf(upper)}: после него есть другие УЗО, поэтому оно должно срабатывать минимум втрое позже. Если это тип S, отметьте «Селективное».`, place);
        }

        const order = ['must', 'advice', 'unknown'];
        return found.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    }

    return {highest, check, sectionOf, hasBreaker, hasRcd, bathrooms, drawn, pipes, nearPipes, tooNear, isOrdinary, RATINGS, OWNER, SOCKET, MM2};
})();
if (typeof module !== 'undefined') module.exports = boardChecks;
