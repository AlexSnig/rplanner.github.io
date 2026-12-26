// Compares the contents of boards with ДБН В.2.5-23:2025, in force since 2026-01-01. It only tells, it changes nothing.
// The browser and Node.js both load this file. boards-ui.js shows the result, agent-commands.js gives it to agents.
//
//   check() returns [{level, rule, clause, board, text, line?, device?}]
//     level  "must" = the norm demands it, "advice" = the norm recommends it,
//            "unknown" = something is not filled in, so a rule could not be checked
//     clause = where the rule comes from. Without a clause there is no rule: nothing here is made up.
//
// It knows only what is on the plan. Load, short-circuit currents and voltage drop are not calculated.
const boardChecks = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;

    // The highest rated current of a breaker, A, by the section of copper cores, mm².
    // The owner uses 10 A for 1.5 and 16 A for 2.5. That is what IEC 60364-5-52:2009 gives for PVC cable in a conduit in
    // a thermally insulated wall (method A2, 30 °C), the worst place in a home. The rest follows the same rule: the
    // nearest standard rating that does not exceed the permissible current of the cable.
    const LIMITS = {
        2: {1.5: 10, 2.5: 16, 4: 25, 6: 32, 10: 40}, // two loaded cores, table B.52.2: 14, 18.5, 25, 32, 43 A
        3: {1.5: 10, 2.5: 16, 4: 20, 6: 25, 10: 32} // three loaded cores, table B.52.4: 13, 17.5, 23, 29, 39 A
    };
    const SECTIONS = {'05': 0.5, '07': 0.75, 15: 1.5, 25: 2.5, 40: 4, 60: 6, 100: 10};

    const SOCKETS = ['socket', 'socket_ip44', 'socket_power', 'socket_380', 'floor_socket', 'ceiling_socket'];
    const BATHS = /^(bathtub|steel_bath|asym_bath|separate_bath|cabin_with_bath|cabin_with_sauna|(rectangular_|rounded_|quarter_)?shower_(cabin|system|set|panel|screen|ladder|pan|faucet)|hidden_shower_system|ceiling_shower|pentagonal_shower_corner|bath_mixer)/;
    const WET_NAMES = /ванн|душ|сануз|с\/у/i;

    const comma = value => String(value).replace('.', ',');
    const hasBreaker = ({kind, curve}) => kind === 'breaker' || kind === 'rcbo' || (kind === 'afdd' && Boolean(curve));
    const hasRcd = ({kind, leakage}) => kind === 'rcd' || kind === 'rcbo' || (kind === 'afdd' && Boolean(leakage));
    const isAfdd = ({kind}) => kind === 'afdd';
    const isLight = ({kind}) => kind === 'lamp' || kind === 'strip';
    const nameOf = device => [model.title(device), model.ratings(device)].filter(Boolean).join(' ');

    // «Л1», «Л1 и Л2», «Л1, Л2 и Л3»
    const listed = lines => lines.map(({number}) => 'Л' + number).join(', ').replace(/, ([^,]*)$/, ' и $1');

    function sectionOf(type) {
        const [, cores, size] = /^wire_([235])_(\d+)$/.exec(type) || [];
        return SECTIONS[size] && {cores: Number(cores), mm2: SECTIONS[size]};
    }

    // What every cable of the drawing ends at: {kind, wet} for each consumer. "wet" = it stands in a room with a bath or a shower.
    function drawn() {
        const roomOf = ({id_room, pc}) => ROOMS2[id_room] || Object.values(ROOMS2).find(({polygon}) => pc && polygon.length && LIB.isPointOverPolygon(pc, polygon));
        const wet = new Set(Object.values(ROOMS2).filter(({zones}) => (zones || []).some(({name}) => WET_NAMES.test(name))));
        for (const {props} of Object.values(ITEMS)) if (BATHS.test(props?.name)) wet.add(roomOf(props));
        const consumer = ({id, point}) => {
            const [itemId, postId] = id.split('|s|');
            if (LED_STRIPS[itemId] || LINE_STRIPS[itemId] || STRIPES_LIGHT[itemId]) return {kind: 'strip', wet: wet.has(roomOf({pc: point}))};
            const props = ITEMS[itemId]?.props;
            if (!props) return null;
            const name = props.socket_group?.find(({id}) => id === postId)?.name || props.name;
            const {group} = global_tools[name] || {};
            const kind = SOCKETS.includes(name) ? 'socket' : name === 'wire_stove' ? 'stove' : name === 'wire_light' || group === 'lights' ? 'lamp'
                : group === 'switches' ? 'switch' : group === 'wires' ? 'other' : null;
            return kind && {kind, wet: wet.has(roomOf(props))};
        };
        return new Map(Object.values(CABLES_SOCKET).map(cable => [cable.id, cable.vertexes.map(consumer).filter(Boolean)]));
    }

    // Devices between a line and the supply, the nearest first. Goes on through the boards that feed this one.
    function upstream(board, deviceId) {
        const found = [], seen = new Set();
        while (board && !seen.has(board.id)) {
            seen.add(board.id);
            const next = id => board.devices.find(device => device.id === id);
            for (let device = next(deviceId); device; device = next(device.from)) found.push(device);
            const source = model.findLine(board.fed_by);
            board = source?.board;
            deviceId = source?.line.device;
        }
        return found;
    }

    function check(survey = model.survey(), consumers = drawn()) {
        const found = [];
        const report = (level, rule, clause, board, text, place = {}) => found.push({level, rule, clause, board: board.id, text, ...place});
        const all = model.all();
        const feedsBoard = line => all.some(({fed_by}) => fed_by === line.id);
        const below = new Map(); // RCD → RCDs right behind it

        for (const board of all) {
            const noRcd = [], noAfdd = [];
            for (const line of board.lines) {
                const {cables} = survey.lines.get(line.id);
                const say = (level, rule, clause, text) => report(level, rule, clause, board, `${model.lineTitle(line)}: ${text}`, {line: line.id});
                const power = cables.map(cable => ({...sectionOf(cable.type), to: consumers.get(cable.id) || []})).filter(({mm2}) => mm2);
                // A thin cable to a light strip may be the low-voltage side of its driver, so its section says nothing.
                const wires = power.filter(({mm2, to}) => mm2 >= 1.5 || !to.some(({kind}) => kind === 'strip'));
                const to = power.flatMap(({to}) => to), toBoard = feedsBoard(line);
                const has = kind => to.some(point => point.kind === kind);
                const light = to.some(isLight), wetSocket = to.some(({kind, wet}) => kind === 'socket' && wet), wetLight = to.some(point => isLight(point) && point.wet);

                if (!power.length) say('unknown', 'no_cable', null, 'на плане нет силового кабеля, поэтому неизвестно, что она питает.');
                const least = toBoard ? 2.5 : 1.5, thin = wires.filter(({mm2}) => mm2 < least);
                if (thin.length) {
                    say('must', 'section', 'п. 8.7, табл. 8.1', `кабель ${comma(Math.min(...thin.map(({mm2}) => mm2)))} мм², а для ${toBoard ? 'питания щита' : 'групповой линии'} нужно не меньше ${comma(least)} мм².`);
                }
                if (wires.some(({cores, to}) => cores === 2 && to.some(({kind}) => ['socket', 'lamp', 'stove', 'other'].includes(kind)) && !to.some(({kind}) => kind === 'switch'))) {
                    say('must', 'no_earth', 'п. 7.22', 'двухжильный кабель без PE, а однофазная линия должна быть трёхпроводной.');
                }
                if (has('stove')) {
                    const single = wires.filter(({cores}) => cores !== 5).map(({mm2}) => mm2);
                    if (single.length && Math.min(...single) < 6) say('must', 'stove_section', 'п. 7.23', `однофазной плите нужен медный кабель не меньше 6 мм², а не ${comma(Math.min(...single))}.`);
                    if (to.some(({kind}) => kind !== 'stove')) say('must', 'stove_line', 'п. 7.23', 'электроплите нужна отдельная линия, а здесь есть и другие потребители.');
                }
                if (has('socket') && (light || has('switch'))) say('advice', 'mixed_line', 'п. 7.23', 'питает и розетки, и освещение. Рекомендуются отдельные линии.');

                if (!line.device) {
                    say('unknown', 'no_device', null, 'не выбран аппарат, поэтому её защита не проверена.');
                    continue;
                }
                const chain = upstream(board, line.device);
                const breaker = chain.find(hasBreaker), rcds = chain.filter(hasRcd), afdd = chain.some(isAfdd);

                // ---- overcurrent ----
                if (!breaker) {
                    say('must', 'no_breaker', 'п. 8.4', 'в проекте нет автомата, который защищает её от сверхтока.');
                } else if (!breaker.current) {
                    say('unknown', 'no_current', null, `у аппарата «${nameOf(breaker)}» не указан ток, поэтому кабель не проверен.`);
                } else {
                    for (const cores of [2, 3]) {
                        const single = ['1', '1N', '2'].includes(breaker.poles);
                        const sizes = wires.filter(wire => (wire.cores === 5 && !single ? 3 : 2) === cores).map(({mm2}) => mm2);
                        const mm2 = Math.min(...sizes.filter(size => LIMITS[cores][size]));
                        if (breaker.current > LIMITS[cores][mm2]) {
                            say('must', 'breaker_cable', 'п. 8.7, ДСТУ HD 60364-5-52', `${nameOf(breaker)} слишком велик для ${cores === 3 ? 'трёхфазного кабеля' : 'кабеля'} ${comma(mm2)} мм²: не больше ${LIMITS[cores][mm2]}\u00a0А.`);
                        }
                    }
                }
                if (breaker && light && wires.some(({cores}) => cores === 5) && ['1', '1N'].includes(breaker.poles)) {
                    say('must', 'light_poles', 'п. 7.22', 'в многофазной линии освещения однополюсные автоматы запрещены.');
                }

                // ---- residual current ----
                if (has('socket') && !rcds.some(({leakage}) => leakage <= 30)) {
                    const clause = wetSocket ? 'пп. 7.24, 7.25' : 'п. 7.24', blank = rcds.find(({leakage}) => !leakage);
                    if (blank) say('unknown', 'no_leakage', clause, `у аппарата «${nameOf(blank)}» не указан ток утечки, а розеткам нужно УЗО до 30 мА.`);
                    else say('must', 'socket_rcd', clause, `розеткам${wetSocket ? ' в ванной' : ''} нужно УЗО с током утечки не больше 30 мА.`);
                }
                if (wetLight) {
                    if (!rcds.length) say('must', 'wet_light_rcd', 'п. 7.27', 'освещению в ванной нужно УЗО, как в помещении с повышенной опасностью.');
                    if (breaker?.poles === '1') say('must', 'wet_light_poles', 'п. 7.27', 'освещению в ванной нужен двухполюсный автомат, как в помещении с повышенной опасностью.');
                    else if (breaker && !breaker.poles) say('unknown', 'no_poles', 'п. 7.27', `у аппарата «${nameOf(breaker)}» не указаны полюса, а освещению в ванной нужен двухполюсный.`);
                }
                if (!toBoard && !rcds.some(({leakage}) => !leakage || leakage <= 300)) noRcd.push(line);

                // ---- arc faults ----
                if ((wetSocket || wetLight) && !afdd) {
                    say('must', 'wet_afdd', [wetSocket && 'п. 7.25', 'п. Д.3.6'].filter(Boolean).join(', '), `${wetSocket ? wetLight ? 'розеткам и освещению' : 'розеткам' : 'освещению'} в ванной нужно УЗДП. Хватит и одного общего в щите (п. 7.26).`);
                } else if (!toBoard && !afdd) {
                    noAfdd.push(line);
                }
            }
            if (noRcd.length) report('advice', 'fire_rcd', 'п. 7.24', board, `${listed(noRcd)}: нет УЗО до 300 мА. На вводе его рекомендуют ставить для защиты от возгорания.`);
            if (noAfdd.length) report('advice', 'afdd', 'п. 7.26', board, `${listed(noAfdd)}: нет УЗДП. Для новых жилых домов его рекомендуют, для гостиниц и общежитий оно обязательно. Хватит одного общего в щите.`);

            for (const device of board.devices) {
                const before = upstream(board, device.id).slice(1);
                const say = (level, rule, clause, text) => report(level, rule, clause, board, text, {device: device.id});
                if (hasRcd(device)) {
                    const upper = before.find(hasRcd);
                    if (upper) below.set(upper, [...below.get(upper) || [], device]);
                }
                if (isAfdd(device) && !hasBreaker(device)) {
                    const breaker = before.find(hasBreaker);
                    if (!breaker) say('must', 'afdd_breaker', 'п. Д.3.2', `${nameOf(device)}: в проекте перед ним нет автомата, а он обязателен.`);
                    else if (!breaker.current || !device.current) say('unknown', 'afdd_current', 'п. Д.3.2', `${nameOf(device)}: укажите ток УЗДП и автомата перед ним, чтобы их сравнить.`);
                    else if (breaker.current > device.current) say('must', 'afdd_current', 'п. Д.3.2', `${nameOf(device)}: автомат перед ним на ${comma(breaker.current)} А, а должен быть не больше ${comma(device.current)} А.`);
                }
            }
            const family = all.filter(other => other === board || model.feeds(board.id, other.id));
            if (!board.fed_by && board.devices.length && !family.some(({devices}) => devices.some(({kind}) => kind === 'spd'))) {
                report('must', 'no_spd', 'п. 8.6', board, 'Нет УЗИП. Для защиты электроники от перенапряжений его следует предусмотреть.');
            }
        }

        for (const [upper, lower] of below) {
            const {board} = model.findDevice(upper.id), place = {device: upper.id};
            const largest = Math.max(...lower.map(({leakage}) => leakage || 0));
            if (!upper.leakage || !largest) {
                report('unknown', 'rcd_leakage', 'п. 7.24', board, `${nameOf(upper)}: чтобы проверить селективность, укажите ток утечки у него и у УЗО после него.`, place);
            } else if (upper.leakage < 3 * largest) {
                report('must', 'rcd_ratio', 'п. 7.24', board, `${nameOf(upper)}: после него стоит УЗО на ${comma(largest)} мА, поэтому у него должно быть не меньше ${comma(3 * largest)} мА.`, place);
            }
            if (!upper.selective) report('must', 'rcd_delay', 'п. 7.24', board, `${nameOf(upper)}: после него есть другие УЗО, поэтому оно должно срабатывать минимум втрое позже. Обычно это тип S.`, place);
        }

        const order = ['must', 'advice', 'unknown'];
        return found.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    }

    return {LIMITS, check};
})();
if (typeof module !== 'undefined') module.exports = boardChecks;
