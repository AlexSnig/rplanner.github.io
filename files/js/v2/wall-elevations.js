// Distances on the wall elevations the way an electrician marks them: every device from the left corner of the wall.
// The core measures from the nearer corner and then from neighbour to neighbour, where the errors of all steps add up.
//
// The numbers stand under the wall, below the device each belongs to, and "0" marks the corner. A column up to the ceiling divides
// the wall: the core draws each part as a wall of its own, with its own left corner. Heights stay where the core draws them.
const wallElevations = (() => {
    const BOXES = ['electric_box_wall', 'electric_kup']; // they sit inside the wall, and the core looks for items inside the room
    const SHEETS = ['sockets', 'light', 'light_connections', 'cables', 'security'];
    const GAP = 12; // centimetres between numbers, a little more than the height of a line of text
    const NUMBERS = 21; // the numbers start under both lines of dimensions that the core draws below a wall

    const heightOf = ({props}) => parseFloat(props.over_floor?.value) || 0;

    // Boards, wall lamps, door phones. "front" leaves out what hangs on the walls beside this one, the offset what hangs opposite.
    const hangsHere = ({name, path, offset}, {props}) => global_tools[name]?.anchor === 'wall' && path === 'front' && offset < 30 && SHEETS.some(sheet => props.plan?.[sheet]);

    // The wall on the plan. For the screen the core moves p1 and p2 to the drawing, but the first dimensions keep both corners.
    function onPlan({dimensions, length}) {
        const corner = place => dimensions.find(({xy, distance}) => xy && Math.abs(distance - place) < 0.01).xy;
        return LIB.line(corner(0), corner(length));
    }

    // Electrical devices of a wall from left to right, "at" is the distance from the left corner to the middle of the device.
    // kind: "socket" – drawn by the core with its height, "item" – drawn without one, "box" – not drawn by the core at all.
    function devices(wall) {
        const found = wall.sockets.filter(({xy}) => xy).map(({pid, dis}) => ({kind: 'socket', item: ITEMS[pid], at: dis}));
        for (const seen of wall.items) {
            if (hangsHere(seen, ITEMS[seen.pid])) found.push({kind: 'item', item: ITEMS[seen.pid], at: seen.distance + seen.width / 2, left: seen.distance});
        }
        const line = onPlan(wall);
        for (const item of Object.values(ITEMS)) {
            if (!BOXES.includes(item?.props?.name) || item.props.demount) continue;
            const point = LIB.projection(item.pc, line);
            if (point && LIB.isPointOnLine(point, line) && LIB.distance(point, item.pc) <= 5) found.push({kind: 'box', item, at: LIB.distance(point, line.p1)});
        }
        return found.map(device => ({...device, height: heightOf(device.item)})).sort((a, b) => a.at - b.at);
    }

    // The walls of a room with their devices, without touching an elevation that is open on the screen or the plan itself:
    // the core clears the signs of the walls, keeps the result in the room and writes a distance into every post of a frame.
    function survey(room) {
        const view = Object.create(room, {SIGNS: {value: {clear() {}}}, prs_draw_signs: {value() {}}});
        const posts = Object.values(ITEMS).flatMap(({props}) => props?.socket_group || []), before = posts.map(({distance}) => distance);
        view.prs_get({force: true});
        posts.forEach((post, i) => before[i] === undefined ? delete post.distance : post.distance = before[i]);
        return (view.prs || []).map(wall => ({length: wall.length, devices: devices(wall)}));
    }

    // Numbers of close devices move apart, and none crosses into the next wall.
    function spread(places, length) {
        places = [...places];
        for (let i = 1; i < places.length; i++) places[i] = Math.max(places[i], places[i - 1] + GAP);
        for (let i = places.length - 1, limit = length - GAP; i > 0; i--, limit = places[i + 1] - GAP) places[i] = Math.min(places[i], limit);
        return places;
    }

    // The core calls this for each wall after it has drawn the sockets: x and y are the upper left corner of the wall on the drawing.
    function draw(room, wall, x, y) {
        const slab = y + params.total_height, floor = slab - room.max_cap_height;
        const layer = layers.prs_dimensions, [size, bold] = project.print_mode ? [10, 0.5] : [8, 0.4]; // as in the dimensions of the core
        const shown = devices(wall).filter(({kind}) => kind !== 'item' || visibility.furniture);

        for (const {kind, at, left, height} of shown) {
            if (kind === 'socket') continue;
            if (kind === 'box') {
                const symbol = {stroke: 'crimson', 'stroke-width': 0.8, fill: '#ffffff'};
                layers.prs_sockets.rect(10, 10).attr(symbol).cx(x + at).cy(floor - height);
                layers.prs_sockets.circle(3).attr({...symbol, fill: 'crimson'}).cx(x + at).cy(floor - height);
            }
            const line = x + (kind === 'box' ? at - 5 : left);
            if (height > 1) layer.add(new WallPillar_DimensionLine(LIB.point(line, floor), LIB.point(line, floor - height), 'l', {opacity: 1, dashes: 1, level: 1}));
        }

        if (!shown.length) return;
        const marks = [...new Map([0, ...shown.map(({at}) => at)].map(at => [Math.round(at), at])).values()]; // one above another share a number
        const places = spread(marks, wall.length);
        marks.forEach((at, i) => {
            const place = x + places[i], top = slab + NUMBERS;
            layer.add(svg.polyline([[x + at, floor], [x + at, top], [place, top + 3]]).attr({fill: 'none', stroke: '#000000', 'stroke-width': 0.3}));
            const text = svg.plain(String(LIB.lengthInUserUnits(at))).font({family: 'Arial', size, stroke: '#000000', 'stroke-width': bold, fill: '#000000'});
            layer.add(text.cx(place).cy(top + 5 + text.bbox().width / 2).rotate(-90));
        });
    }

    return {survey, draw};
})();
