// Calculates the lines of the boards: current, voltage drop at the farthest point, and whether a short circuit there trips the breaker at once.
// It only counts and tells, it changes nothing.
// The browser and Node.js both load this file. boards-ui.js shows the result, agent-commands.js gives it to agents.
//
//   results(survey, reaches) returns [{board, line, current, basis, metres, ohms, drop, trip, fault, faultN, highestLoop, …}], see calculate()
//   supply(board) returns {power, current, cos, phases, …} of the inlet of a dwelling
//   choose(result, survey, reaches, consumers) returns the breaker that a line needs by the norms, whatever stands there now
//   check(survey, reaches, consumers) returns remarks in the form of board-checks.js, each with source: 'calculation'
//
// What nobody can know from a drawing is asked for and never guessed: the impedance of the loops at the inlet, the load of a line, the
// earthing system, the kind of the dwelling. While the load is not given, a line is counted as if it took all that its breaker lets through.
// While the loop is not measured, the result is the highest value it may have.
const circuitCalc = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;
    const checks = typeof boardChecks === 'undefined' ? require('./board-checks.js') : boardChecks;

    const VOLTAGE = 230; // between a phase and the neutral
    const PHASES = ['L1', 'L2', 'L3'];
    // Greatest resistance of one copper core at 20 °C, Ω/km: IEC 60228, classes 1 and 2.
    const OHMS = {1.5: 12.1, 2.5: 7.41, 4: 4.61, 6: 3.08, 10: 1.83};
    // Copper of a loaded PVC cable is at 70 °C. IEC 60228 brings resistance to another temperature by (234.5 + t) / (234.5 + 20).
    const HOT = (234.5 + 70) / (234.5 + 20);
    // The current that surely trips a breaker at once, in rated currents: the upper end of the range in EN 60898-1. K and Z are not in it.
    // A smaller one may do it too, but nobody guarantees it.
    const TRIPS = {B: 5, C: 10, D: 20};
    // A loop is measured, and here counted, with cold cores, but a fault heats them. IEC 60364-6 allows for it: Zs <= 2/3 of U0 / Ia.
    const HEATED = 2 / 3;
    const LASTING = 1.45; // rated currents that a breaker never lets through for long, EN 60898-1
    const HIGHEST_VOLTAGE = 1.1; // the grid may give 10 % more, EN 50160
    const DROP = {light: 3, other: 5}; // per cent: ДБН 5.11, ПУЕ table 2.1.16
    const OUTLETS = 20; // on a phase of one line: ПУЕ 6.2.10

    // ДБН В.2.5-23:2025, table 6.1, one dwelling, kW: note 2 takes this value for the meter and the protection at the inlet.
    // Table 6.5 gives the power factor, here with air conditioners. Houses go by the rated power of all their appliances and the demand factor of table 6.2.
    // A flat of 18 to 30 m² takes 0.7 of the third row (note 1). boards.js has the names.
    const DWELLINGS = {
        studio: {power: 7, cos: 0.93}, gas: {power: 5, cos: 0.92}, lpg: {power: 6.5, cos: 0.92}, stove: {power: 10, cos: 0.93}, stove_large: {power: 12, cos: 0.93},
        garden: {power: 3.5, cos: 0.92}, big_gas: {power: 9, cos: 0.92}, big_stove: {power: 16, cos: 0.93},
        house: {cos: 0.92, demand: [[15, 0.75], [20, 0.65], [30, 0.63], [40, 0.59], [50, 0.55], [60, 0.53], [70, 0.5], [80, 0.47], [90, 0.46], [100, 0.45]]},
        house_heated: {cos: 0.92, demand: [[40, 0.75], [50, 0.7], [60, 0.65], [70, 0.63], [80, 0.62], [90, 0.62], [100, 0.61]], least: 40}
    };

    const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
    const comma = (value, digits) => String(round(value, digits)).replace('.', ',');
    const total = list => list.reduce((sum, value) => sum + value, 0);
    // A device on L1 has one phase even while its poles are not given.
    const isThree = device => ['3', '3N', '4'].includes(device?.poles), isSingle = device => ['1', '1N', '2'].includes(device?.poles) || Boolean(device?.phase && !isThree(device));
    const nameOf = device => [model.label(device), model.ratings(device)].filter(Boolean).join(' ');
    const isPlain = device => device.kind !== 'spd' && !model.isSource(device), {earthingOf} = model;
    const catalogue = () => typeof boardParts === 'undefined' ? require('./board-parts.js') : boardParts;
    const feedsBoard = line => model.all().some(({fed_by}) => fed_by === line.id);

    // ---- the way to the farthest point ----

    // {metres, ohms} from the board to the point with the greatest resistance, for every line that has power cables: ohms of one core at 20 °C.
    // The plan keeps only the length of a whole cable. Its verticals and spare ends are all counted on this way, so it is never too short.
    // The phase of a lamp goes to the switch and back, so the way to a lamp holds the way to its switches too.
    // "whole" = the way is not clear: the line does not begin at the symbol of the board, is torn, or runs in a ring. Then all its cables count.
    // waysTo = ohms to every item on a clear way.
    function reaches(survey, consumers = checks.drawn()) {
        const found = new Map(), controls = switchesOfLamps();
        for (const board of model.all()) {
            for (const line of board.lines) {
                const cables = survey.lines.get(line.id).cables.map(({id, type, length}) => ({id, length, ohms: OHMS[checks.sectionOf(type)?.mm2] / 1000})).filter(({ohms}) => ohms);
                if (cables.length) found.set(line.id, farthest(board.item, cables, cables.flatMap(({id}) => consumers.get(id) || []), controls));
            }
        }
        return found;
    }

    const itemOf = id => id.split('|s|')[0];

    // Lamp → the switches of its light group, by the IDs of the items.
    function switchesOfLamps() {
        const found = new Map();
        for (const {items} of Object.values(CABLES)) {
            const members = Object.entries(items || {}), switches = members.filter(([, type]) => type === 'switch').map(([id]) => itemOf(id));
            for (const [id, type] of members) if (type !== 'switch') found.set(itemOf(id), [...found.get(itemOf(id)) || [], ...switches]);
        }
        return found;
    }

    function farthest(start, cables, consumers, controls) {
        const ways = new Map(), extra = new Map();
        const join = (from, to, way) => ways.set(from, [...ways.get(from) || [], {...way, to}]);
        for (const cable of cables) {
            const drawn = CABLES_SOCKET[cable.id], points = new Map(drawn.vertexes.map(vertex => [vertex.id, vertex]));
            // Devices of one frame are joined inside it. A free point belongs to its own cable, unless it lies in a box or in a board.
            const nodeOf = id => {
                const {type, point} = points.get(id);
                return model.placeOf(id, type, point) || (type === 'node' ? cable.id + ' ' + id : itemOf(id));
            };
            let flat = 0;
            for (const id of points.keys()) {
                for (const next of model.nextTo(drawn, id)) {
                    if (nodeOf(id) === nodeOf(next)) continue;
                    const metres = LIB.distance(points.get(id).point, points.get(next).point) / 100;
                    join(nodeOf(id), nodeOf(next), {metres, cable});
                    flat += metres / 2; // every stretch is met from both ends
                }
            }
            extra.set(cable, Math.max(cable.length - flat, 0));
        }
        const whole = {metres: total(cables.map(({length}) => length)), ohms: total(cables.map(({length, ohms}) => length * ohms)), whole: true};
        if (!start || !ways.has(start)) return whole;
        const tree = new Map([[start, null]]); // point → the stretch that leads to it
        for (const [node, came] of tree) {
            if (ways.get(node).filter(({to}) => to === came?.from).length > 1) return whole; // two cables between the same points
            for (const way of ways.get(node)) {
                if (way.to === came?.from) continue;
                if (tree.has(way.to)) return whole;
                tree.set(way.to, {...way, from: node});
            }
        }
        if (tree.size < ways.size) return whole; // a part of the line hangs on nothing

        const measure = nodes => {
            const stretches = new Set(), used = new Set();
            for (let node of nodes) for (let way = tree.get(node); way; way = tree.get(way.from)) stretches.add(way);
            let [metres, ohms] = [0, 0];
            for (const way of stretches) {
                const own = way.metres + (used.has(way.cable) ? 0 : extra.get(way.cable));
                used.add(way.cable);
                metres += own;
                ohms += own * way.cable.ohms;
            }
            return {metres, ohms};
        };
        const pointsOf = (...kinds) => [...new Set(consumers.filter(({kind}) => kinds.includes(kind)).map(({vertex}) => itemOf(vertex)))].filter(node => tree.has(node));
        const switches = pointsOf('switch'), passing = switches.filter(node => consumers.some(({vertex, name}) => itemOf(vertex) === node && /through|cross/.test(name)));
        const found = [...tree.keys()].map(node => measure([node]));
        for (const lamp of pointsOf('lamp', 'strip')) {
            const own = switches.filter(node => controls.get(lamp)?.includes(node));
            // While nobody has said which switch it is, it may be any of the line, and two-way switches work together.
            found.push(...own.length ? [measure([lamp, ...own])] : [...switches.map(node => measure([lamp, node])), measure([lamp, ...passing])]);
        }
        const waysTo = new Map([...tree.keys()].map((node, i) => [node, found[i].ohms]));
        return {...found.reduce((most, next) => next.ohms > most.ohms ? next : most), waysTo};
    }

    // ---- lines ----

    // Five cores behind one pole are one phase with several switched cores. A line that is not drawn yet goes by its breaker.
    function factsOf(board, line, survey) {
        const {cables} = survey.lines.get(line.id), chain = line.device ? waysOf(board, line.device)[0] : [], breaker = chain.find(checks.hasBreaker) || null;
        const isFive = cables.some(({type}) => checks.sectionOf(type)?.cores === 5), isOne = chain.some(isSingle); // what stands before or behind the breaker tells it too
        const three = !isOne && (cables.length ? isFive && model.isThreePhase(board, breaker) : isThree(breaker));
        return {breaker, three, phasesAreSure: !three || isThree(breaker)};
    }

    // Per cent of the voltage lost from the inlet of the first board to the end of a line, with warm cores. "why" = what makes it only the
    // highest possible value: 'load' is not given, or 'phases' of a line to another board may be loaded unequally, and then its neutral works too.
    function lossOf(board, line, survey, reach, isForThree, passed = []) {
        const {breaker, three} = factsOf(board, line, survey), way = reach.get(line.id), feeder = !passed.includes(board) && model.findLine(board.fed_by);
        const above = feeder ? lossOf(feeder.board, feeder.line, survey, reach, isForThree, [...passed, board]) : {drop: 0, why: []};
        const isUnequal = three && !isForThree, isEven = three && isForThree;
        // The power factor raises the current, but only its part in phase with the voltage loses voltage in a resistance.
        const load = line.load && line.load / VOLTAGE / (isEven ? 3 : 1), highest = LASTING * breaker?.current || Infinity;
        const current = load ? isUnequal ? Math.min(load, highest) : load : breaker?.current;
        if (!way || !current || above.drop === null) return {drop: null, why: []};
        const why = !line.load ? ['load'] : isUnequal ? ['phases'] : [];
        return {drop: above.drop + 100 * (isEven ? 1 : 2) * way.ohms * HOT * current / VOLTAGE, why: [...above.why, ...why]};
    }

    // current = what the line is counted for, A, by "basis": its load, or the rating of its breaker while the load is not given
    // trip    = A that surely trip the breaker at once
    // fault, faultN = A of a short circuit L-PE and L-N at the farthest point with the cores heated by it
    // highestLoop = the highest impedance of either loop at the inlet of this board with which the breaker still trips at once, Ω
    function calculate(board, line, survey, reach) {
        const way = reach.get(line.id), {breaker, three, phasesAreSure} = factsOf(board, line, survey), {loop, loopN} = inletOf(board, reach);
        const current = line.load ? line.load / (VOLTAGE * (line.cos || 1) * (three ? 3 : 1)) : breaker?.current || null;
        const trip = breaker?.current && TRIPS[breaker.curve] ? TRIPS[breaker.curve] * breaker.current : null;
        const faultWith = inlet => way && inlet ? HEATED * VOLTAGE / (inlet + 2 * way.ohms) : null;
        return {
            board, line, breaker, three, phasesAreSure, current, basis: line.load ? 'load' : current ? 'breaker' : null,
            metres: way?.metres ?? null, ohms: way?.ohms ?? null, whole: Boolean(way?.whole), ...lossOf(board, line, survey, reach, three), trip,
            fault: earthingOf(board) === 'TT' ? null : faultWith(loop), // in TT it goes through the ground
            faultN: faultWith(loopN), highestLoop: trip && way ? HEATED * VOLTAGE / trip - 2 * way.ohms : null
        };
    }

    // The loops L-PE and L-N at the inlet of a board, Ω: measured, or those of the board above and the cable between them.
    // "least" = the same, but never too high: the greatest fault needs it. While the way to this very board is not clear, the cable is left out.
    function inletOf(board, reach, passed = []) {
        const feeder = !passed.includes(board) && model.findLine(board.fed_by), way = feeder && reach.get(feeder.line.id);
        const above = way ? inletOf(feeder.board, reach, [...passed, board]) : {least: {}}, exact = way && way.waysTo?.get(board.item);
        const behind = (value, ohms) => value ? value + 2 * ohms : null, far = exact ?? way?.ohms;
        return {
            loop: board.loop || behind(above.loop, far), loopN: board.loop_n || behind(above.loopN, far),
            least: {loop: board.loop || behind(above.least.loop, exact ?? 0), loopN: board.loop_n || behind(above.least.loopN, exact ?? 0)}
        };
    }

    function results(survey = model.survey(), reach = reaches(survey)) {
        return model.all().flatMap(board => board.lines.map(line => calculate(board, line, survey, reach)));
    }

    // About the greatest current of a short circuit at the board, A. A fault between three phases is twice as strong as one to a neutral of the
    // same section. Close to a transformer the difference is smaller, with a thin neutral it is greater.
    function greatestFault(board, {least: {loop, loopN}}, isThreePhase = isThreeInlet(board)) {
        const least = Math.min(loopN || Infinity, earthingOf(board) !== 'TT' && loop || Infinity);
        return Number.isFinite(least) ? HIGHEST_VOLTAGE * VOLTAGE / least * (isThreePhase ? 2 : 1) : null;
    }

    // As the user has said. Else the poles tell it: those of a meter are often left out, then three poles or different phases behind it mean that
    // all three come in.
    function isThreeInlet(board) {
        const told = model.phasesOf(board);
        if (told) return told === 3;
        const first = board.devices.filter(device => isPlain(device) && !waysOf(board, device.id)[0].slice(1).some(isSingle)); // not behind one phase
        return first.some(isThree) || new Set(first.map(({phase}) => phase).filter(Boolean)).size > 1;
    }

    // ---- the inlet of a dwelling ----

    function demandOf({demand, least = 0}, declared) {
        if (declared < least) return null;
        const next = demand.findIndex(([power]) => power >= declared);
        if (next < 1) return next ? demand.at(-1)[1] : demand[0][1];
        const [[from, first], [to, last]] = [demand[next - 1], demand[next]];
        return first + (last - first) * (declared - from) / (to - from);
    }

    // Design power, kW, and current of the inlet by ДБН 6.1. null = the kind of the dwelling is not given.
    function supply(board) {
        const kind = DWELLINGS[board.dwelling];
        if (!kind || board.fed_by) return null;
        const isKnown = model.phasesOf(board) || board.devices.some(device => !device.from && isPlain(device)), phases = isKnown ? isThreeInlet(board) ? 3 : 1 : null;
        const isHouse = Boolean(kind.demand), demand = isHouse && board.declared ? demandOf(kind, board.declared) : null;
        const power = kind.power ?? (demand ? board.declared * demand : null);
        return {power, cos: kind.cos, phases, isHouse, demand, least: kind.least || null, current: power && phases ? 1000 * power / (VOLTAGE * kind.cos * phases) : null};
    }

    // The ways from a device to the inlets, the normal one first. Generators and inverters on their battery are left out, unless there is nothing else.
    function waysOf(board, id) {
        const ways = model.routes(board, id), fromGrid = ways.filter(way => !way.length || !model.isSource(way.at(-1)));
        return fromGrid.length ? fromGrid : ways.slice(0, 1);
    }

    // The first breaker that all lines go through and that has other breakers behind it, also in the boards that it feeds, else the one that the user
    // has put there as the main one: there may be nothing behind it yet. "reserve" = the same behind the second inlet of a change-over switch. Often
    // there is one before the board too, or only there: "inlet" of the board tells its rating.
    function mainsOf(board) {
        const all = board.lines.filter(({device}) => device).map(({device}) => waysOf(board, device));
        const isFeeding = ({id}, passed = [board]) => model.all().some(next => next.fed_by === id && !passed.includes(next) && // a board with breakers, directly or through others
            (next.devices.some(checks.hasBreaker) || next.lines.some(line => isFeeding(line, [...passed, next]))));
        const hasOthers = ({id}) => {
            const behind = model.below(board, id);
            return board.devices.some(device => behind.has(device.id) && checks.hasBreaker(device)) || board.lines.some(line => (line.device === id || behind.has(line.device)) && isFeeding(line));
        };
        const first = ways => ways[0]?.findLast(device => checks.hasBreaker(device) && device.current && ways.every(way => way.includes(device)) && hasOthers(device)) || null;
        return {main: first(all.map(([way]) => way)) || model.protectionOf(board).breaker.find(({id}) => id === board.main) || null, reserve: first(all.map(([way, ...others]) => others.flat().filter(device => !way.includes(device))))};
    }

    const exceeds = (need, rating) => need > rating + 1e-6; // 16.000000000000004 A are 16 A

    // ---- the choice of a breaker ----

    // The breaker that a line needs, whatever stands there now: what is chosen here has to pass both checks. null = the line has no power cable.
    //   ПУЕ:2026, 3.1.32: IB <= In <= Iz, I2 <= 1.3 Iz. The load gives the least rating, the thinnest cable the greatest one; the rule of the
    //   owner and an ordinary socket may lower it. While nobody has said how the cable is laid, the worst way of laying counts.
    //   ДБН 8.4: it has to stand the load, which starts with a surge, and still trip at the least short circuit. So C where C surely trips at
    //   once at the farthest point, else B, else the same with an RCD against a fault to earth, else a smaller rating. Without a measured loop
    //   nobody can tell, then "loops" says up to which loop B and C will do.
    // current = the rating; least, greatest = the range by the norm; limits = what holds the rating down, A
    // leakage = mA of the RCD that the line needs, true when any will do; afdd = it needs arc fault protection; breaking = the least breaking capacity, A
    // obstacle = why there is no such breaker: 'section' of a cable below 1.5 mm², unknown 'phases' of five cores, 'load', 'loop', 'tn_c' that forbids the RCD
    // missing = what has to be asked for: 'phases', 'laying', 'load', 'earthing', 'loop', 'loop_n'
    function choose(result, survey, reach = reaches(survey), consumers = checks.drawn()) {
        const {board, line, three, phasesAreSure} = result;
        const power = survey.lines.get(line.id).cables.map(({id, type}) => ({...checks.sectionOf(type), to: consumers.get(id) || []})).filter(({mm2}) => mm2);
        const wires = power.filter(({mm2, to}) => mm2 >= 1.5 || !to.some(({kind}) => kind === 'strip')); // behind the driver of a strip it is not mains
        if (!wires.length) return null;
        const to = power.flatMap(({to}) => to), has = kind => to.some(one => one.kind === kind), isLit = ({kind}) => kind === 'lamp' || kind === 'strip', known = wires.filter(({mm2}) => checks.MM2.includes(mm2));
        const greatest = known.length ? Math.min(...known.map(({mm2, cores}) => checks.highest(line.laying || 'A2', three && cores === 5 ? 3 : 2, mm2))) : null;
        const limits = {
            cable: greatest ?? Infinity, owner: Math.min(...known.map(({mm2}) => checks.OWNER[mm2] ?? Infinity)),
            socket: to.some(({name}) => checks.isOrdinary(name)) ? checks.SOCKET : Infinity
        };
        const need = line.load && phasesAreSure ? result.current : null, least = need && (checks.RATINGS.find(rating => !exceeds(need, rating)) ?? null);
        const most = Math.min(...Object.values(limits)), fitting = checks.RATINGS.filter(rating => rating <= most && !(need && exceeds(need, rating))).reverse();

        // In TT a fault to earth never trips a breaker: ПУЕ 1.7.62. In TN-C an RCD is forbidden: ПУЕ 1.7.81.
        const earthing = earthingOf(board), isTT = earthing === 'TT', isTNC = earthing === 'TN-C';
        const leakage = has('socket') || to.some(({wet}) => wet) ? 30 : has('heat') || isTT || null;
        const {loop, loopN, least: closest} = inletOf(board, reach), way = reach.get(line.id);
        const loopFor = (rating, curve) => HEATED * VOLTAGE / (TRIPS[curve] * rating) - 2 * way.ohms;
        const obstacle = known.length < wires.length ? 'section' : !phasesAreSure ? 'phases' : !fitting.length ? 'load' : leakage && isTNC ? 'tn_c' : null;
        const missing = [
            !phasesAreSure && 'phases', !line.laying && 'laying', !line.load && 'load', !earthing && 'earthing',
            !loop && !isTT && !(isTNC && leakage) && 'loop', !loopN && 'loop_n'
        ].filter(Boolean);
        const choice = {current: null, curve: null, least, greatest, limits, loops: null, poles: !phasesAreSure ? null : three ? '3' : to.some(one => isLit(one) && one.wet) ? '2' : '1', leakage,
            afdd: has('heat') || to.some(one => one.wet && (one.kind === 'socket' || isLit(one))), breaking: null, obstacle, missing};
        for (const [name, rating] of Object.entries(limits)) if (rating === Infinity) delete limits[name];
        // Any of the two loops may give the greatest fault.
        if (phasesAreSure && !missing.includes('loop') && loopN) choice.breaking = greatestFault(board, {least: closest}, three || isThreeInlet(board)); // the poles of a meter before it may be left out
        if (obstacle) return choice;

        if (!way) return {...choice, current: fitting[0]};
        // One loop alone, or even the cable alone, may be too much for a rating. Which curve will do is clear only when every loop that counts is measured.
        const variants = leakage ? [['C', leakage], ['B', leakage]] : [['C', null], ['B', null], ...isTNC ? [] : [['C', true], ['B', true]]];
        const [rating, curve, rcd] = fitting.flatMap(rating => variants.map(([curve, rcd]) => [rating, curve, rcd]))
            .find(([rating, curve, rcd]) => loopFor(rating, curve) > 0 && Math.max(loopN || 0, rcd ? 0 : loop || 0) <= loopFor(rating, curve)) || [];
        if (!rating) return {...choice, obstacle: 'loop'};
        Object.assign(choice, {current: rating, curve: loopN && (rcd || loop) ? curve : null, leakage: rcd});
        if (choice.current < fitting[0]) limits.loop = choice.current;
        choice.loops = {B: loopFor(choice.current, 'B'), C: loopFor(choice.current, 'C')};
        return choice;
    }

    // «C16 + УЗО 30 мА» for the window
    function describe(choice) {
        if (!choice) return '—';
        const {current, least, limits, curve, loops, poles, leakage, afdd, obstacle} = choice;
        if (obstacle) return 'нет: ' + {
            section: 'есть кабель тоньше 1,5\u00a0мм²', phases: 'укажите полюса автомата, без них неизвестно, сколько фаз в пяти жилах',
            load: `нагрузке нужно ${least ? `${least}\u00a0А` : 'больше 63\u00a0А'}, а здесь можно не больше ${Math.min(...Object.values(limits))}\u00a0А`,
            loop: `замыкание в конце линии не отключит сразу даже B${least || checks.RATINGS[0]}`, tn_c: 'нужно УЗО, а в TN-C его ставить запрещено. Сначала нужен отдельный PE'
        }[obstacle];
        const upTo = (letter, words = '') => loops?.[letter] > 0 ? `${letter} ${words}до ${comma(Math.floor(loops[letter] * 100) / 100)}\u00a0Ом` : '';
        const name = `${poles !== '1' ? poles + 'P ' : ''}${curve || ''}${current}${curve ? '' : '\u00a0А'}`, letters = curve ? '' : [upTo('C', 'при петле '), upTo('B', loops?.C > 0 ? '' : 'при петле ')].filter(Boolean).join(', ');
        return name + (letters && `: ${letters}`) + (limits.loop ? ' из-за петли' : '') + (leakage ? ` + УЗО${leakage > 1 ? ` ${leakage}\u00a0мА` : ''}` : '') + (afdd ? ' + УЗДП' : '');
    }

    // ---- remarks ----

    const amps = (list, watts = one => one.line.load / (one.three ? 3 : 1)) => Math.hypot(total(list.map(watts)), total(list.map(one => watts(one) * Math.sqrt(1 / (one.line.cos || 1) ** 2 - 1)))) / VOLTAGE;

    // Which loads every breaker carries: device → its lines, also those of the boards behind it. A line to another board with a load of its
    // own stands for all that is behind it. "tooSmall" = breaker further up → the lines that are too much for it even alone. All that is behind one device
    // of a single phase is on one phase. "shared" is the last such device before the breaker. A name is about the normal supply of its device, so it tells
    // the "phase" of every such device on that way, also where no line has a load yet. Names that differ have a remark of their own, see phase_conflict. Here
    // the one nearest to the line counts then.
    function burdens(all) {
        const lists = new Map(), tooSmall = new Map(), names = new Map(), homes = new Map(model.all().flatMap(board => board.devices.map(device => [device, board])));
        const add = (map, device, one) => map.set(device, [...map.get(device) || [], one]);
        for (const [device, board] of homes) if (device.phase && isSingle(device)) for (const other of waysOf(board, device.id)[0]) add(names, other, device);
        for (const result of all) {
            const {board, line, breaker} = result, counted = new Set([board]), seen = new Set(), hasOnePhase = way => model.phasesOf(board) === 1 && !model.isSource(way.at(-1)); // the user has said so about the grid
            if (!line.load || !line.device) continue;
            for (let feeder = model.findLine(board.fed_by); feeder && !feeder.line.load && !counted.has(feeder.board); feeder = model.findLine(feeder.board.fed_by)) counted.add(feeder.board);
            const alongWay = way => {
                const shared = way.findLast(isSingle), about = names.get(shared) || [], isSure = new Set(about.map(({phase}) => phase)).size === 1;
                return {...result, three: result.three && !shared, phase: (isSure ? about[0] : way.find(device => about.includes(device)))?.phase, shared};
            };
            waysOf(board, line.device).forEach((way, number) => way.forEach((device, i) => {
                if (seen.has(device) || !checks.hasBreaker(device) || !device.current || !counted.has(homes.get(device))) return;
                seen.add(device);
                const one = {...alongWay(way), isOnePole: way.slice(i).some(isSingle) || (hasOnePhase(way) && !isThree(device)), isDirect: device === breaker, isReserve: number > 0};
                if (!exceeds(amps([one]), device.current)) add(lists, device, one);
                else if (!one.isDirect) add(tooSmall, device, one);
            }));
            // The main breaker may stand before the first board. There it is no device, so the board stands for it. Its poles nobody has given.
            const top = model.aboveOf(board).at(-1), way = waysOf(board, line.device)[0];
            if (!top.inlet || !counted.has(top) || model.isSource(way.at(-1)) || model.secondInletOf(top).has(way.at(-1).id)) continue;
            const one = {...alongWay(way), isOnePole: hasOnePhase(way), isDirect: false, isReserve: false};
            add(exceeds(amps([one]), top.inlet) ? tooSmall : lists, top, one);
        }
        return {lists, tooSmall};
    }

    function check(survey = model.survey(), reach = reaches(survey), consumers = checks.drawn()) {
        const found = [], all = results(survey, reach), {lists, tooSmall} = burdens(all);
        for (const board of model.all()) {
            const report = (level, rule, clause, text, place = {}) => found.push({level, rule, clause, board: board.id, text, source: 'calculation', ...place});
            const own = all.filter(result => result.board === board), earthing = earthingOf(board), isTT = earthing === 'TT', rcds = board.devices.filter(checks.hasRcd);
            const unmeasured = new Map([['L–PE', []], ['L–N', []]]);
            for (const result of own) {
                const {line, breaker, current, drop, why, trip, fault, faultN, highestLoop, three} = result;
                const say = (level, rule, clause, text) => report(level, rule, clause, `${model.lineTitle(line)}: ${text}`, {line: line.id});
                // Two cables may meet at one socket.
                const to = [...new Map(survey.lines.get(line.id).cables.flatMap(({id}) => consumers.get(id) || []).map(one => [one.vertex || one, one])).values()];
                const isLight = ({kind}) => kind === 'lamp' || kind === 'strip', outlets = to.filter(one => one.kind === 'socket' || isLight(one)).length / (three ? 3 : 1);
                const isLit = to.some(isLight), isOther = to.some(one => one.kind !== 'switch' && !isLight(one)), isFeeder = feedsBoard(line) && !isLit && !isOther; // it may feed a board and a lamp on the way
                const routes = line.device ? model.routes(board, line.device) : [], hasRcd = line.device ? waysOf(board, line.device)[0].some(checks.hasRcd) : false;

                if (outlets > OUTLETS) say('advice', 'outlets', 'ПУЕ:2026 п. 6.2.10', `розеток и светильников ${three ? 'больше 20 на фазу' : outlets}. Как правило, на фазу линии их не больше 20.`);
                if (line.load && breaker?.current) {
                    if (!result.phasesAreSure) say('unknown', 'no_poles', null, `не указаны полюса аппарата ${nameOf(breaker)}, поэтому линия посчитана как трёхфазная.`);
                    if (exceeds(current, breaker.current)) say('must', 'load_breaker', 'ПУЕ:2026 п. 3.1.32', `нагрузке нужно ${comma(current, 1)}\u00a0А, а ${nameOf(breaker)} рассчитан на ${comma(breaker.current)}\u00a0А.`);
                }

                // ---- voltage drop ----
                const limit = isLit ? DROP.light : DROP.other;
                if (drop > limit && !isFeeder) { // what a feeder loses is in the lines of the board behind it
                    const clause = 'п. 5.11, 8.7, ПУЕ:2026 табл. 2.1.16', where = `в самой дальней точке теряется ${comma(drop, 1)} % напряжения, а можно не больше ${limit} %`;
                    if (why.includes('load')) say('unknown', 'drop_load', clause, `если нагрузить её на весь автомат, ${where}. Укажите мощность линии${isFeeder || !line.load ? '' : ' к щиту'}.`);
                    else if (why.includes('phases')) say('unknown', 'drop_phases', clause, `если вся нагрузка линии к щиту окажется на одной фазе, ${where}. Распределите нагрузку по фазам.`);
                    else if (isLit && (!isOther || drop <= DROP.other)) say('unknown', 'drop_light', clause, `${where} для освещения. На светодиодные светильники этот предел не распространяется: смотрите их паспорт.`);
                    else say('must', 'drop', clause, `в самой дальней точке теряется ${comma(drop, 1)} % напряжения, а можно не больше ${DROP.other} %. Нужен больший сечением или более короткий кабель.`);
                }

                // ---- a short circuit at the farthest point ----
                const bare = isTT ? routes.findIndex(route => !route.some(checks.hasRcd)) : -1;
                if (bare >= 0) say('must', 'tt_rcd', 'ПУЕ:2026 п. 1.7.62', `в системе TT без УЗО замыкание на корпус не отключится: ток слишком мал для автомата.${bare ? ' УЗО нет на пути от другого ввода или источника.' : ''}`);
                // To another board, and above 32 A for fixed equipment, more time is allowed: 1.7.82. Whether the breaker keeps it depends on its curve.
                if (isFeeder || (line.load ? current : breaker?.current) > 32) {
                    if (!isTT && !hasRcd && fault < trip && fault) say('unknown', 'slow_trip', 'ПУЕ:2026 п. 1.7.82', `при замыкании на корпус в конце линии будет ${comma(fault, 0)}\u00a0А, а мгновенное отключение ${nameOf(breaker)} гарантировано с ${comma(trip, 0)}\u00a0А. Проверьте по кривой автомата, что он отключится не позже чем за 5 с.`);
                    continue;
                }
                if (!trip) continue;
                const advice = 'Помогут характеристика B, меньший номинал, большее сечение или более короткая линия.';
                const isWeak = (loop, current) => {
                    if (current !== null) return current < trip;
                    if (highestLoop > 0) unmeasured.get(loop).push(result);
                    return highestLoop !== null && highestLoop <= 0;
                };
                const because = current => current === null ? 'кабель слишком длинный при любом вводе.' : `при замыкании в конце линии будет ${comma(current, 0)}\u00a0А, а мгновенное отключение ${nameOf(breaker)} гарантировано с ${comma(trip, 0)}\u00a0А.`;
                const isWeakEarth = !isTT && !hasRcd && isWeak('L–PE', fault), isWeakNeutral = isWeak('L–N', faultN);
                if (isWeakEarth) say('must', 'fault_earth', 'ПУЕ:2026 п. 1.7.82, 3.1.11', `${because(fault)} УЗО нет, поэтому отключение замыкания на корпус за 0,4 с не гарантировано. ${advice}`);
                else if (isWeakNeutral) say('advice', 'fault_neutral', 'п. 8.4, ПУЕ:2026 п. 3.1.17', `${because(faultN)} Замыкание L–N может отключиться с задержкой. ${advice}`);
            }
            // Lines behind one breaker together, each pole for itself. Behind three poles a line whose phase is not given cannot be placed, but those
            // behind one device of a single phase belong together, see burdens(). Behind other breakers not everything is on at once, so there it is no
            // fault. The inlet of a dwelling has its own rule, see below.
            const inside = mainsOf(board), mains = supply(board) ? [...Object.values(inside), board] : [], nameOfLine = one => 'Л' + one.line.number + (one.board === board ? '' : ` (${one.board.name || 'другой щит'})`);
            for (const breaker of [...board.devices, board].filter(one => lists.has(one) || tooSmall.has(one))) {
                const isBefore = breaker === board, rating = isBefore ? board.inlet : breaker.current, name = isBefore ? 'вводной автомат до щита' : nameOf(breaker); // see burdens()
                const list = lists.get(breaker) || [], direct = list.filter(({isDirect}) => isDirect), alone = tooSmall.get(breaker) || [], isReserve = alone.length > 0 && alone.every(one => one.isReserve);
                // The lines that are too much even alone make no sum too great, but they belong to it. Where nobody knows the phase, the device that the lines share
                // stands for it, but not when all its lines have the same name. Beside such devices, named phases with nothing but lines of three phases are what is
                // left of the three.
                const heaviest = (list, alone = []) => {
                    const whole = [...list, ...alone], namesAt = device => new Set(whole.filter(({shared}) => shared === device).map(({phase}) => phase));
                    const devices = [...new Set(whole.map(({shared}) => shared).filter(Boolean))].filter(device => namesAt(device).size > 1 || namesAt(device).has(undefined));
                    const found = (list[0]?.isOnePole ? [null] : [...PHASES, ...devices]).map(phase => {
                        const isHere = one => !phase || one.three || [one.phase, one.shared].includes(phase), here = whole.filter(isHere);
                        return {phase, here, sum: amps(here), isTooMuch: exceeds(amps(list.filter(isHere)), rating), isAll: here.length === whole.length};
                    });
                    const isUnnamed = found.some(({phase}) => phase?.id), isRest = ({here}) => isUnnamed && here.every(({three}) => three);
                    const isLeft = found.filter(one => !isRest(one) && !(one.phase?.id && one.here.some(({phase}) => phase))).length < PHASES.length; // a device with two names is on one of these
                    return found.map(one => ({...one, isRest: isRest(one)})).filter(({isTooMuch, isRest}) => isTooMuch && (!isRest || isLeft)).sort((one, other) => other.sum - one.sum);
                };
                const sums = ([{phase, here, sum, isAll, isRest}, ...others], level) => {
                    const rest = !isRest && others.find(({isRest}) => isRest), each = others.filter(one => !rest || !one.isRest).map(({phase, sum}) => `${phase.id ? nameOf(phase) : phase} — ${comma(sum, 1)}\u00a0А`);
                    const where = !phase || (phase.id && isAll && !rest) ? '' : ` на ${phase.id && isAll ? 'одной фазе' : `фазе ${phase.id ? nameOf(phase) : phase}`}`, more = rest ? `${each.length ? ', остальные фазы —' : ''} ${comma(rest.sum, 1)}\u00a0А` : '';
                    const also = others.length ? ` Слишком много и ${rest && !each.length ? 'на остальных фазах' : rest || [{phase}, ...others].some(({phase}) => phase.id) ? 'здесь' : 'на других фазах'}:${each.length ? ' ' : ''}${each.join(', ')}${more}.` : '';
                    return `Линиям ${here.map(nameOfLine).join(', ')} вместе нужно ${comma(sum, 1)}\u00a0А${where}, а ${isBefore ? '' : 'общий '}${name} рассчитан на ${comma(rating)}\u00a0А${level === 'unknown' ? ' на полюс' : ''}.${also}`;
                };
                // One remark for each breaker and rule, with everything that is too much for it.
                const say = (level, rule, clause, ...texts) => texts.some(Boolean) && report(level, rule, clause, texts.filter(Boolean).join(' '), isBefore ? {} : {device: breaker.id});
                // The second inlet is often weaker on purpose, so for it this is only an advice.
                const each = alone.length && `${isReserve ? 'При питании по другому пути нагрузка' : 'Нагрузка'} больше, чем пропускает ${name}${isBefore ? '' : ', который стоит выше'}: он рассчитан на ${comma(rating)}\u00a0А, а нужно ${alone.map(one => `${nameOfLine(one)} — ${comma(amps([one]), 1)}\u00a0А`).join(', ')}.`;
                const worst = heaviest(direct);
                say('must', 'load_breaker', 'ПУЕ:2026 п. 3.1.32', !isReserve && each, worst.length && sums(worst));
                if (!worst.length && direct.length > 1 && !direct[0].isOnePole && !isThree(breaker) && direct.some(one => !one.three && !one.phase) && exceeds(amps(direct), rating)) {
                    say('unknown', 'no_poles', 'ПУЕ:2026 п. 3.1.32', sums([{here: direct, sum: amps(direct)}], 'unknown'), 'Укажите, сколько у него полюсов.');
                }
                // Of two breakers that all goes through the smaller one tells enough.
                const upper = mains.includes(breaker) || (isBefore && inside.main?.current <= rating) ? [] : heaviest(list, alone).filter(({phase}) => !worst.some(one => [one.phase, ...one.here.map(({shared}) => shared)].includes(phase))); // where the direct lines alone are too much, that has been said
                say('advice', 'load_upstream', null, isReserve && each, upper.length && sums(upper) + ' Это если включить всё сразу. Обычно так не бывает, но тогда он отключит все эти линии: решите, достаточно ли его.');
            }

            // ---- the board ----
            const inlet = inletOf(board, reach), breakers = board.devices.filter(checks.hasBreaker), waiting = [...unmeasured.values()].flat();
            // Any of the two may give the greatest fault. In TN-C there is no PE, in TT its fault goes through the ground.
            const isUnknown = loop => breakers.length && !(loop === 'L–N' ? inlet.loopN : inlet.loop || isTT || earthing === 'TN-C');
            const missing = [...unmeasured].filter(([loop, list]) => list.length || isUnknown(loop)).map(([loop]) => loop);
            if (missing.length) {
                const weakest = waiting.length && waiting.reduce((least, next) => next.highestLoop < least.highestLoop ? next : least);
                const need = weakest ? ` Чтобы автоматы линий отключались мгновенно, она должна быть не больше ${comma(Math.floor(weakest.highestLoop * 100) / 100)}\u00a0Ом. Слабое место — ${model.lineTitle(weakest.line)}.` : '';
                report('unknown', 'no_loop', 'ПУЕ:2026 п. 3.1.11, 3.1.12', `Измерьте петлю ${missing.join(' и ')} на вводе щита.${need} Без этого не проверена и отключающая способность.`);
            }
            // The measured loop holds the earth electrode of the house and that of the grid.
            const highestGround = Math.min(100, ...rcds.map(({leakage}) => leakage ? 50000 / leakage : 100));
            if (isTT && !board.fed_by && !(board.loop <= highestGround)) {
                const measured = board.loop ? `Петля L–PE ${comma(board.loop)}\u00a0Ом. ` : '';
                report('unknown', 'tt_ground', 'ПУЕ:2026 п. 1.7.62', `${measured}В системе TT сопротивление заземлителя должно быть не больше ${comma(highestGround)}\u00a0Ом: измерьте его.`);
            }
            if (earthing === 'TN-C' && rcds.length) {
                report('must', 'tn_c_rcd', 'ПУЕ:2026 п. 1.7.81', 'В системе TN-C ставить УЗО запрещено. Сначала нужен отдельный PE, то есть система TN-C-S или TN-S.');
            }
            const greatest = greatestFault(board, inlet), needed = comma(Math.ceil(greatest / 100) / 10, 1);
            if (greatest) {
                for (const device of breakers) {
                    if (device.breaking && 1000 * device.breaking < greatest) {
                        report('must', 'breaking', 'п. 8.4, ПУЕ:2026 п. 3.1.12', `${nameOf(device)}: отключающая способность меньше тока короткого замыкания у щита, он около ${needed}\u00a0кА.`, {device: device.id});
                    }
                }
                // The list of parts offers Hager. While its device would do, there is nothing to ask.
                const blank = breakers.filter(device => !device.breaking && !(1000 * catalogue().hager(device)?.breaking >= greatest));
                if (blank.length) report('unknown', 'no_breaking', 'п. 8.4, ПУЕ:2026 п. 3.1.12', `Отключающая способность ${blank.map(nameOf).join(', ')} не указана, а нужна не меньше ${needed}\u00a0кА. Укажите её, и спецификация подберёт аппарат.`);
            }
            const need = supply(board);
            if (need?.isHouse && !board.declared) report('unknown', 'no_declared', 'п. 6.1.9', 'Чтобы рассчитать ввод дома, укажите суммарную мощность всех его приборов.');
            else if (need?.isHouse && !need.power) report('unknown', 'no_demand', 'п. 6.1.9, табл. 6.2', `Для дома с полным электроотоплением таблица начинается с ${need.least}\u00a0кВт. Мощность ввода нужно взять из проекта.`);
            if (!need?.power) continue;
            const text = `Расчётная мощность ввода ${comma(need.power, 1)}\u00a0кВт`, {main, reserve} = need.current ? inside : {};
            if (need.phases === 1 && need.power > 10) report('must', 'three_phase', 'п. 6.1.11', `${text}. Если она больше 10\u00a0кВт, ввод делают трёхфазным.`);
            if (board.allowed && need.power > board.allowed) report('advice', 'allowed_power', null, `${text}, а разрешено ${comma(board.allowed)}\u00a0кВт. Договоритесь об увеличении или ограничьте нагрузку.`);
            // One phase carries all of it, whatever the other inlet has. Three phases of a second inlet share it, unless what is common behind it has one.
            // Without a breaker it is about the one before the board.
            const trunk = model.trunkOf(board), hasThree = breaker => need.phases === 3 || (breaker && isThree(breaker) && model.secondInletOf(board).has(breaker.id));
            const commonOf = breaker => breaker ? [...waysOf(board, breaker.id)[0], ...trunk.filter(({id}) => model.below(board, breaker.id).has(id))] : trunk;
            const needOf = breaker => hasThree(breaker) && !commonOf(breaker).some(isSingle) ? {amps: need.current * need.phases / 3, each: ' на фазу'} : {amps: need.current * need.phases, each: ''};
            if (main && main.current < needOf(main).amps) {
                report('must', 'inlet_current', need.isHouse ? 'п. 8.5, табл. 6.2' : 'п. 8.5, табл. 6.1', `${text}, это ${comma(needOf(main).amps, 1)}\u00a0А${needOf(main).each}, а вводной ${nameOf(main)} меньше.`, {device: main.id});
            }
            if (need.current && board.inlet < needOf().amps) {
                report('must', 'inlet_current', need.isHouse ? 'п. 8.5, табл. 6.2' : 'п. 8.5, табл. 6.1', `${text}, это ${comma(needOf().amps, 1)}\u00a0А${needOf().each}, а вводной автомат до щита меньше: ${comma(board.inlet)}\u00a0А.`);
            }
            if (reserve && reserve.current < needOf(reserve).amps) {
                report('advice', 'inlet_current', null, `${text}, это ${comma(needOf(reserve).amps, 1)}\u00a0А${needOf(reserve).each}, а ${nameOf(reserve)} на другом пути питания меньше. При питании через него часть нагрузки придётся отключать.`, {device: reserve.id});
            }
        }
        const order = ['must', 'advice', 'unknown'];
        return found.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    }

    return {DWELLINGS, OHMS, reaches, farthest, results, choose, describe, supply, greatestFault, check, inletOf};
})();
if (typeof module !== 'undefined') module.exports = circuitCalc;
