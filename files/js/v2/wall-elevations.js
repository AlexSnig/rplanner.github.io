// Distances on the wall elevations the way an electrician marks them: every device from the left corner of the wall.
// The core measures from the nearer corner and then from neighbour to neighbour, where the errors of all steps add up.
//
// The numbers stand under the wall, below the device each belongs to, and "0" marks the corner. A column up to the ceiling divides
// the wall: the core draws each part as a wall of its own, with its own left corner. Heights stay where the core draws them.
const wallElevations = (() => {
    const SHEETS = ['sockets', 'light', 'light_connections', 'cables', 'security', 'ventilation', 'conditioners'];
    const GAP = 12; // centimetres between numbers, a little more than the height of a line of text
    const NUMBERS = 21; // the numbers start under both lines of dimensions that the core draws below a wall
    const LEVEL = 24; // from one row of numbers to the next one, where they do not fit in one

    const {heightOf} = mountingHeights;

    // Boards, wall lamps, door phones, fans. "front" leaves out what hangs on the walls beside this one, the offset what hangs opposite.
    const hangsHere = ({name, path, offset}, {props}) => global_tools[name]?.anchor === 'wall' && path === 'front' && offset < 30 && SHEETS.some(sheet => props.plan?.[sheet]);

    // Boxes in the wall and panels: the catalogue has no front view of them, so the core leaves them out.
    const isLeftOut = ({props}) => {
        const {anchor, path_front, over_floor} = global_tools[props?.name] || {};
        return anchor === 'wall' && !path_front && Boolean(over_floor) && props.name !== 'socket_group' && !props.demount && SHEETS.some(sheet => props.plan?.[sheet]);
    };

    // Where such a device meets the face of its wall. The first "offset" centimetres from its back (bp) to its front (tp) are inside the wall.
    function onFace({bp, tp, props}) {
        const depth = LIB.distance(bp, tp), share = depth ? (global_tools[props.name].offset || 0) / depth : 0;
        return LIB.point(bp.x + (tp.x - bp.x) * share, bp.y + (tp.y - bp.y) * share);
    }

    // A low casing of plasterboard stands before the wall. The core shows the sockets on it as if they were on the wall, up to 222 cm away.
    const isOnCasing = (item, room) => Object.values(PILLARS).some(({role_, pc, polygon}) => role_ === 'gypsum_sm' && LIB.isPointOverPolygon(pc, room.polygon) && LIB.isPointOverPolygon(item.bp, polygon));

    // The place on this face of the wall, or null when the device belongs to the other face or to the wall round the corner.
    function placeOnWall(item, line, side, room) {
        const face = onFace(item), point = LIB.projection(face, line), front = LIB.projection(item.tp, line);
        if (!point || !front) return null;
        const isBefore = LIB.distance(point, face) <= 222 && LIB.distance(point, face) < LIB.distance(front, item.tp) && isOnCasing(item, room);
        const isHere = LIB.isPointOnLine(point, line) && (LIB.distance(point, face) <= 1 || isBefore) && LIB.distance(point, front) <= 1;
        return isHere && LIB.position(item.tp, line) === side ? point : null;
    }

    // The wall on the plan. For the screen the core moves p1 and p2 to the drawing, but the first dimensions keep both corners.
    function onPlan({dimensions, length}) {
        const corner = place => dimensions.find(({xy, distance}) => xy && Math.abs(distance - place) < 0.01).xy;
        return LIB.line(corner(0), corner(length));
    }

    // Electrical devices of a wall from left to right, "at" is the distance from the left corner to the middle of the device.
    // kind: "socket" – drawn by the core with its height, "item" – drawn without one, "box" and "panel" – not drawn by the core at all.
    function devices(wall, room) {
        const found = wall.sockets.filter(({xy}) => xy).map(({pid, dis}) => ({kind: 'socket', item: ITEMS[pid], at: dis}));
        for (const seen of wall.items) {
            if (hangsHere(seen, ITEMS[seen.pid])) found.push({kind: 'item', item: ITEMS[seen.pid], at: seen.distance + seen.width / 2, left: seen.distance});
        }
        const line = onPlan(wall);
        for (const item of Object.values(ITEMS)) {
            const point = isLeftOut(item) && placeOnWall(item, line, wall.room_side, room);
            if (point) found.push({kind: item.props.plan.cables ? 'box' : 'panel', item, at: LIB.distance(point, line.p1)});
        }
        return found.map(device => ({...device, height: heightOf(device.item)})).sort((a, b) => a.at - b.at);
    }

    // The walls of a room with their devices, without touching an elevation that is open on the screen or the plan itself:
    // the core clears the signs of the walls, keeps the result in the room and writes a distance into every post of a frame.
    // "line" is the wall on the plan from its left corner to the right one.
    function survey(room) {
        const view = Object.create(room, {SIGNS: {value: {clear() {}}}, prs_draw_signs: {value() {}}});
        const posts = Object.values(ITEMS).flatMap(({props}) => props?.socket_group || []), before = posts.map(({distance}) => distance);
        view.prs_get({force: true});
        posts.forEach((post, i) => before[i] === undefined ? delete post.distance : post.distance = before[i]);
        return (view.prs || []).map(wall => ({length: wall.length, devices: devices(wall, room), get line() { return onPlan(wall); }}));
    }

    // Numbers of close devices move apart, and none crosses into the next wall. On a wall too short for one row they take several in turn.
    // Returns [place, row] for every number.
    function spread(places, length) {
        const gap = Math.min(GAP, length / places.length), rows = Math.ceil(GAP / gap - 0.001);
        places = [...places];
        for (let i = 1; i < places.length; i++) places[i] = Math.max(places[i], places[i - 1] + gap);
        for (let i = places.length - 1, limit = length - gap; i > 0; i--, limit = places[i + 1] - gap) places[i] = Math.min(places[i], limit);
        return places.map((place, i) => [place, i % rows]);
    }

    // What the core has to draw on a wall: without the furniture the boards, the wall lamps and the like stay.
    const visible = wall => visibility.furniture ? wall : {top_offset: wall.top_offset, items: wall.items.filter(seen => hangsHere(seen, ITEMS[seen.pid]))};

    // The core calls this for each wall after it has drawn the sockets, or instead of that when they are hidden: x and y are the upper left corner of the wall on the drawing.
    function draw(room, wall, x, y) {
        const slab = y + params.total_height, floor = slab - room.max_cap_height;
        const layer = layers.prs_dimensions, [size, bold] = project.print_mode ? [10, 0.5] : [8, 0.4]; // as in the dimensions of the core
        const shown = devices(wall, room).filter(({kind}) => kind === 'item' || visibility.sockets);

        for (const {kind, item, at, left, height} of shown) {
            if (kind === 'socket') continue;
            const width = kind === 'panel' ? item.props.width : 10;
            if (kind !== 'item') {
                const symbol = {stroke: 'crimson', 'stroke-width': 0.8, fill: '#ffffff'};
                layers.prs_sockets.rect(width, 10).attr(symbol).cx(x + at).cy(floor - height);
                if (kind === 'box') layers.prs_sockets.circle(3).attr({...symbol, fill: 'crimson'}).cx(x + at).cy(floor - height);
            }
            const line = x + (kind === 'item' ? left : at - width / 2);
            if (height > 1) layer.add(new WallPillar_DimensionLine(LIB.point(line, floor), LIB.point(line, floor - height), 'l', {opacity: 1, dashes: 1, level: 1}));
        }

        if (!shown.length) return;
        const marks = [...new Map([0, ...shown.map(({at}) => at)].map(at => [LIB.lengthInUserUnits(at), at])).values()]; // one above another share a number
        const places = spread(marks, wall.length);
        marks.forEach((at, i) => {
            const place = x + places[i][0], top = slab + NUMBERS, end = top + places[i][1] * LEVEL;
            layer.add(svg.polyline([[x + at, floor], [x + at, top], [place, top + 3], [place, end + 3]]).attr({fill: 'none', stroke: '#000000', 'stroke-width': 0.3}));
            const text = svg.plain(String(LIB.lengthInUserUnits(at))).font({family: 'Arial', size, stroke: '#000000', 'stroke-width': bold, fill: '#000000'});
            layer.add(text.cx(place).cy(end + 5 + text.bbox().width / 2).rotate(-90));
        });
    }

    // The core prints the walls of a room only when it sees something on them itself.
    const hasDevices = (wall, room) => devices(wall, room).length > 0;

    return {survey, draw, visible, hasDevices};
})();
