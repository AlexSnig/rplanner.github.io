// How long the power cables are: along the ceiling or the floor, up and down to the devices, through a wall, with the spare at devices and in boards.
// The browser and Node.js both load this file. The core asks measure() for every cable, so all metres in the editor come from here.
//
//   directionOf(cable)       {direction: 'ceiling' or 'floor', source}. source = who says so: 'device', 'line', 'board' or 'plan'
//   liesOn(cable)            'ceiling', 'floor', or 'wall' for a cable that stays in one, where the direction means nothing
//   ownWay(id, ends, owners) as directionOf() where a line or a board says it, with {board, line}, else null. A cable that is not drawn yet can ask too
//   measure(cable)           {length_cables, length_lifting}, the two fields of a cable in the core, in metres
//   inOnePass(work)          for work that asks about many cables one after another
const cableGeometry = (() => {
    const model = typeof boards === 'undefined' ? require('./boards.js') : boards;

    const SPARE = 0.15; // m at every device
    const LAMPS = [ // on the ceiling, where a cable has no spare
        'ceiling_chandelier_shades', 'ceiling_chandelier_led', 'hanging_chandelier_shades', 'hanging_chandelier_led', 'cascading_chandelier', 'crystal_chandelier', 'lightspot',
        'lightspot_surface', 'chandelier', 'hanging_light', 'track_single', 'track_double', 'track_triple', 'armstrong_light'
    ];
    const WALL_LAMPS = ['bra', 'bra_shades', 'led_lamp', 'light_stick', 'wall_spot', 'wall_lamp', 'painting_lighting'];
    const SENSORS = ['dome_camera', 'ptz_camera', 'cylindrical_camera', 'ceiling_camera', 'motion_sensor', 'light_sensor'];
    const FROM_ABOVE = [...LAMPS, ...WALL_LAMPS, ...SENSORS, 'electric_box', 'ceiling_socket', 'ceiling_wire'], TYPES_FROM_ABOVE = ['lamp', 'led_strip', 'line_strip', 'strip_light'];
    const NO_DROP = [...LAMPS, 'ceiling_socket', 'ceiling_wire', 'fan', 'fan_channel'];

    // ---- ceiling or floor ----

    // A cable to such a device lies on the ceiling, whatever anybody has chosen.
    const isFromAbove = (cable, ends) => Object.values(cable.items).some(type => TYPES_FROM_ABOVE.includes(type)) ||
        ends.some(id => ITEMS[id] && (FROM_ABOVE.includes(ITEMS[id].props.name) || mountingHeights.isBoxUnderCeiling(ITEMS[id])));

    // The setting of the whole plan is kept in the symbol of one board. Every cable names the same one, see getElectricShield() in the core.
    // On a plan without cables it is the first symbol; one of the existing state counts only while there is no new one.
    function shields() {
        const named = names => Object.values(ITEMS).filter(({props}) => names.includes(props.name)), fresh = named(['electric_shield', 'electric_shield_internal']);
        return fresh.length ? fresh : named(['electric_shield_old']);
    }
    const decidingShield = () => Object.values(CABLES_SOCKET)[0]?.getElectricShield() || shields()[0];
    const planDirection = (shield = decidingShield()) => String(shield?.props.electric_direction?.value) === '2' ? 'ceiling' : 'floor';

    // To find the line of a cable behind a junction box takes a walk through all cables. Here it is done once for many of them.
    // Nothing in "work" may change cables, boxes or lines.
    let pass = null;
    function inOnePass(work) {
        const outer = pass;
        pass ||= {};
        try {
            return work();
        } finally {
            pass = outer;
        }
    }
    const ownersNow = () => pass ? pass.owners ||= model.owners() : model.owners();

    // The line of a cable says it, or else the board of this line. A cable without a line follows the board that it comes to, also through junction boxes,
    // but nobody if it lies between two boards that say different things.
    function ownWay(id, ends, owners = ownersNow) {
        if (!model.all().some(({direction, lines}) => direction || lines.some(line => line.direction))) return null;
        const {line, boards: near} = model.feedOf(id, ends, owners), said = near.filter(({direction}) => direction);
        if (line?.direction) return {direction: line.direction, source: 'line', board: near[0], line};
        return new Set(said.map(({direction}) => direction)).size === 1 ? {direction: said[0].direction, source: 'board', board: said[0]} : null;
    }

    const chosenFor = (cable, ends) => ownWay(cable.id, ends) || {direction: planDirection(cable.getElectricShield()), source: 'plan'};
    const directionOf = (cable, ends = model.itemsOf(cable)) => isFromAbove(cable, ends) ? {direction: 'ceiling', source: 'device'} : chosenFor(cable, ends);
    const liesOn = cable => wiringLayers.staysInWall(cable) ? 'wall' : directionOf(cable).direction;

    // ---- metres ----

    // At every device that is no lamp on the ceiling. In a board for every time that the cable comes in where the board says how much, else once too.
    function sparesOf(items, places) {
        return items.filter(({props: {name}}) => !LAMPS.includes(name)).map(({props: {id}}) => {
            const board = model.all().find(({item}) => item === id), tail = board ? model.tailOf(board) : null;
            return tail === null ? SPARE : tail * (places.get(id) || 1);
        });
    }

    function measure(cable) {
        const places = model.reached(cable), ends = model.itemsOf(cable, places), items = ends.map(id => ITEMS[id]).filter(Boolean);
        const isForced = isFromAbove(cable, ends), isUp = isForced || chosenFor(cable, ends).direction === 'ceiling', inWall = cable.horizontalInstallationInWall();
        // The order of the sums is the one of the core: with another one half a centimetre would be rounded another way, and ready estimates would change.
        let metres = cable.length || 0, upAndDown = 0; // the second one in centimetres
        if (is_empty(inWall)) {
            for (const item of items) {
                const {name} = item.props;
                if (name === 'electrospot_node' || name === 'electric_box' || SENSORS.includes(name) || isForced && NO_DROP.includes(name)) continue;
                upAndDown += mountingHeights.rise(item, isUp);
            }
        } else {
            const [one, other] = inWall.items;
            metres = LIB.lineLength(LIB.l(one.props.pc, other.props.pc)) / 100;
            upAndDown = Math.abs(mountingHeights.rise(one, false) - mountingHeights.rise(other, false));
        }
        for (const spare of sparesOf(items, places)) metres += spare;
        upAndDown = upAndDown + wiringLayers.chainLifting(cable, isUp) - (is_empty(inWall) ? wiringLayers.savedInWall(cable, isUp) : 0);
        return {length_cables: LIB.round(metres, 2), length_lifting: LIB.round(upAndDown / 100, 2)};
    }

    const updateAll = () => inOnePass(() => {
        for (const cable of Object.values(CABLES_SOCKET)) cable.updateCablesLength();
    });

    return {SPARE, shields, decidingShield, planDirection, ownWay, directionOf, liesOn, measure, inOnePass, updateAll};
})();
if (typeof module !== 'undefined') module.exports = cableGeometry;
