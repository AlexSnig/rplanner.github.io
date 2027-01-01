// Finds the ways of cables: along the walls or straight over the slab, through a wall at a right angle, on the floor through doorways.
// Plain geometry in centimetres that knows nothing of the editor. The rules and their clauses are in docs/ELECTRICAL.md.
const cableRoutes = (() => {
    const LANE = {ceiling: 25, floor: 35}; // from the wall. On the floor it is the middle of the zone of ДБН В.2.5-23:2025, Е.2.2
    const JAMB = 20; // from the side of a doorway, at least 15 by Е.2.2
    const ZONE = [15, 45]; // from the side of a doorway, Е.2.2: where else a cable may go when something stands in the way
    const STEP = 50; // between the places where a cable may go through a wall and where a box may hang
    const CORNER = 30; // nothing goes through a wall or hangs on it nearer to a corner, Е.2.1
    const THICKEST = 100; // two rooms further apart are no neighbours
    const DEEPEST = 30; // a board or a box can sit so deep in a wall
    const APART = 10; // between two points of a cable, as in the core
    const EDGE = 5; // from the corners of a common wall that is too short for CORNER
    const CORNER_ZONE = 10; // here the vertical zone beside a corner begins, Е.2.1: a hole may go there if a riser takes the place further on
    // What a way costs besides its metres, in centimetres of cable. Not from the codes: these only choose among allowed ways.
    const hole = depth => 50 + 5 * depth;
    const SQUEEZED = 30; // through a doorway in another place than the usual one
    const BREACH = 3000; // through a wall at the floor, where there is no doorway
    const ASIDE = 15; // so far from a lamp a cable goes round it
    const OVER = 200; // over a lamp or a free box on the same slab
    const UNWANTED = 1000; // through a wall of a room to be avoided: twice for a cable that only passes, once for one that ends there
    const TOO_NEAR = 2000; // nearer to a riser than ПУЕ:2026, 2.1.77 allows: only where there is no other way
    const THROUGH = 10000; // through the riser itself
    const ROUND = 5; // a cable keeps at least so far from a riser, even if the norm asks for less, as with an air duct
    // Away from the lanes, but parallel to a wall. The slab of a ceiling has no zones. The floor has them along the walls, so there a
    // cable may cross a corridor, but not a whole room.
    const across = {ceiling: length => 1.05 * length, floor: length => 2 * length + 10 * Math.max(length - 150, 0)};
    const SLANTED = 10; // times longer
    const TIGHT = 1; // instead of ASIDE: a cable close past a box is better than another way, only because two points are too near to each other
    const FARTHEST = 15; // a stretch moves over to a device beside its line: on the floor from the middle of the zone to its edge
    const NEARBY = 4; // so many neighbours of a lamp get a bend of their own on the way to it

    const minus = (p, q) => ({x: p.x - q.x, y: p.y - q.y}), plus = (p, v, times = 1) => ({x: p.x + v.x * times, y: p.y + v.y * times});
    const dot = (u, v) => u.x * v.x + u.y * v.y, cross = (u, v) => u.x * v.y - u.y * v.x, distance = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

    function isInside(p, polygon) {
        let inside = false;
        polygon.forEach((a, i) => {
            const b = polygon[(i + 1) % polygon.length];
            if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
        });
        return inside;
    }

    const isInRoom = (p, {polygon, islands = []}) => isInside(p, polygon) && !islands.some(island => isInside(p, island));

    // Sides of a room: "u" goes along the wall, "n" into the room. Islands are columns and partitions that stand free in it.
    function sidesOf(room) {
        return [room.polygon, ...(room.islands || [])].flatMap((ring, number) => {
            const isCorner = (p, before, after) => distance(before, p) > 0.1 && Math.abs(cross(minus(p, before), minus(after, before))) / (distance(before, after) || 1) > 0.1;
            const polygon = ring.filter((p, i, all) => distance(p, all[(i + 1) % all.length]) > 0.1).filter((p, i, all) => isCorner(p, all.at(i - 1), all[(i + 1) % all.length]));
            const area = polygon.reduce((sum, p, i) => sum + cross(p, polygon[(i + 1) % polygon.length]), 0), isLeft = area > 0 === !number;
            const sides = polygon.map((a, i) => {
                const b = polygon[(i + 1) % polygon.length], length = distance(a, b), u = {x: (b.x - a.x) / length, y: (b.y - a.y) / length};
                return {room, a, b, length, u, n: isLeft ? {x: -u.y, y: u.x} : {x: u.y, y: -u.x}, isIsland: Boolean(number), nodes: []};
            });
            sides.forEach((side, i) => { side.neighbours = [sides.at(i - 1), sides[(i + 1) % sides.length]]; });
            return sides;
        });
    }

    const place = (side, p) => dot(minus(p, side.a), side.u), depthOf = (side, p) => dot(minus(p, side.a), side.n);
    const pointAt = (side, t, off = 0) => plus(plus(side.a, side.u, t), side.n, off);

    function distanceTo(polygon, p) {
        return Math.min(...polygon.map((a, i) => {
            const b = polygon[(i + 1) % polygon.length], length = distance(a, b) || 1, t = Math.min(Math.max(dot(minus(p, a), minus(b, a)) / length ** 2, 0), 1);
            return distance(p, plus(a, minus(b, a), t));
        }));
    }

    function crossing(p, q, {a, b}) {
        const way = minus(q, p), wall = minus(b, a), turn = cross(way, wall);
        if (Math.abs(turn) < 1e-9) return null;
        const along = cross(minus(a, p), wall) / turn, on = cross(minus(a, p), way) / turn;
        return along >= 0 && along <= 1 && on >= 0 && on <= 1 ? along : null;
    }

    const edges = polygon => polygon.map((a, i) => ({a, b: polygon[(i + 1) % polygon.length]}));
    const apart = (p, q, {a, b}) => crossing(p, q, {a, b}) !== null ? 0 : Math.min(distanceTo([p, q], a), distanceTo([p, q], b), distanceTo([a, b], p), distanceTo([a, b], q));
    // Between a stretch of a cable, or one point of it, and a polygon.
    const gapTo = (polygon, p, q = p) => isInside(p, polygon) ? 0 : Math.min(...edges(polygon).map(edge => apart(p, q, edge)));
    // A stretch cut where it meets the outlines of rooms: [{ends, room, isInWall}], room = the outline that the part lies in, or the nearest one to
    // a part in a wall. What touches the face of a wall is in it.
    function partsOf(rooms, p, q = p) {
        const at = t => plus(p, minus(q, p), t), cuts = [0, ...rooms.flatMap(edges).map(edge => crossing(p, q, edge)).filter(t => t !== null), 1].sort((one, other) => one - other);
        return cuts.slice(1).map((to, i) => {
            const middle = at((cuts[i] + to) / 2), around = rooms.find(room => isInside(middle, room) && distanceTo(room, middle) > 0.5);
            return {ends: [at(cuts[i]), at(to)], isInWall: !around, room: around || rooms.reduce((one, other) => distanceTo(other, middle) < distanceTo(one, middle) ? other : one, rooms[0])};
        });
    }

    // rooms: [{id, polygon, islands, avoid}]; doors, windows: [{point, width, isTall, isShut}] with the point in the middle of the wall,
    // isTall = there is no wall over it to drill, isShut = no cable passes in it under the ceiling, because of glass or a low lintel; devices: [{id, point, room, rise}], rise = centimetres from the slab to the device; blocks: polygons of boards and
    // boxes; solids: polygons of columns, which are not drilled; spots: points of lamps and free boxes on the same slab; pipes: [{polygon, across, room}],
    // risers from the floor to the ceiling, across = centimetres between one and a cable that passes it, room = its ID. A riser in a wall or behind
    // plasterboard has none and counts all round.
    function network({rooms, doors = [], windows = [], devices = [], blocks = [], solids = [], spots = [], pipes = []}, {way = 'ceiling', along = 'walls'} = {}) {
        const lane = LANE[way], nodes = [], sides = new Map(rooms.map(room => [room, sidesOf(room)])), everySide = [...sides.values()].flat();
        const isSeen = (p, q, room) => isInRoom({x: (p.x + q.x) / 2, y: (p.y + q.y) / 2}, room) && !sides.get(room).some(side => crossing(p, q, side) !== null);
        const solidSides = solids.flatMap(edges), hardSides = [...everySide.filter(({isIsland}) => isIsland), ...solidSides]; // of columns and free partitions
        // The cable begins in the device and not in front of it. Only the side where the device itself sits may be on the way.
        const isClear = (one, other) => !hardSides.some(side => crossing(one.p, other.p, side) !== null && ![one, other].some(({p, front}) => front && crossing(p, front, side) !== null));
        // Half a centimetre more than the norm, because a stretch that is moved over can lose some millimetres.
        const risers = pipes.map(({polygon, across, room}) => ({polygon, room, across: Math.max(across, ROUND) + 0.5, size: Math.max(...polygon.map(p => distance(p, polygon[0])))}));
        const nearness = (p, q, {polygon, across, size}) => {
            const gap = distanceTo([p, q], polygon[0]) > size + across ? Infinity : gapTo(polygon, p, q); // most are far away, and this is asked often
            return gap < 0.1 ? THROUGH : gap < across - 0.1 ? TOO_NEAR : 0;
        };
        // Straight on instead of over a bend: only if that touches no column, also one at a wall, that the cable does not touch anyway.
        const isShortcut = (before, p, after) => !hardSides.some(side => crossing(before, after, side) !== null && crossing(before, p, side) === null && crossing(p, after, side) === null);
        // Another way between the same two points: it comes nearer than 15 cm to no wall, column, board, box or lamp, unless the first one
        // did. The board or the box where the cable ends does not count: it may leave that on any side.
        const things = [...everySide, ...solidSides, ...blocks.flatMap(block => edges(block).map(edge => ({...edge, block}))), ...spots.map(spot => ({a: spot, b: spot})),
            ...risers.flatMap(({polygon, across}) => edges(polygon).map(edge => ({...edge, across})))];
        const clearance = (points, thing) => Math.min(...points.slice(1).map((q, i) => apart(points[i], q, thing)));
        const freeBetween = (...ends) => (was, now, least = ASIDE) => things.every(thing => (thing.block && ends.some(p => isInside(p, thing.block))) || clearance(now, thing) >= Math.min(Math.max(least, thing.across || 0), clearance(was, thing)) - 0.1);
        const isBlocked = p => blocks.some(polygon => isInside(p, polygon) || distanceTo(polygon, p) < 3);
        // A board or a box takes the cable at its outline, so what lies between two points of a cable is counted from there.
        const outlines = new Map(devices.map(({point}) => [point, blocks.find(polygon => isInside(point, polygon))]).filter(([, polygon]) => polygon));
        const gap = (p, q) => outlines.has(p) ? distanceTo(outlines.get(p), q) : outlines.has(q) ? distanceTo(outlines.get(q), p) : distance(p, q);
        // Instead of a bend close beside the board or the box where the cable ends: the nearest one further on along the same stretch.
        const further = (end, p, next) => {
            const whole = distance(p, next);
            for (let t = 1; outlines.has(end) && t <= whole - APART; t++) {
                const there = plus(p, minus(next, p), t / whole);
                if (gap(end, there) >= APART && gap(there, next) >= APART) return there;
            }
            return null;
        };
        // How many lamps this stretch would run over. The one that it leads to does not count, nor, between a bend that joins two of them
        // and one of the two, the other one.
        const over = (one, other) => spots.filter(spot => {
            const pair = one.pair?.includes(other) ? one.pair : other.pair?.includes(one) ? other.pair : [];
            if ([one, other, ...pair].some(({device}) => device && distance(device.point, spot) < 1)) return false;
            const way = minus(other.p, one.p), t = Math.min(Math.max(dot(minus(spot, one.p), way) / (dot(way, way) || 1), 0), 1);
            return distance(spot, plus(one.p, way, t)) < ASIDE - 0.5;
        }).length * OVER;
        const past = (from, to) => risers.reduce((sum, pipe) => sum + (!pipe.room || [from, to].some(({room}) => room.id === pipe.room) ? nearness(from.p, to.p, pipe) : 0), 0);
        const link = (from, to, cost, passage) => {
            cost += over(from, to) + past(from, to);
            from.links.push({to, cost, passage});
            to.links.push({to: from, cost, passage});
        };

        // The lane of a side ends where it meets the lanes of its neighbours.
        for (const side of everySide) {
            const ends = side.neighbours.map(other => {
                const turn = cross(side.u, other.u);
                return Math.abs(turn) < 0.05 ? null : cross(minus(pointAt(other, 0, lane), pointAt(side, 0, lane)), other.u) / turn;
            });
            side.from = ends[0] ?? 0;
            side.to = ends[1] ?? side.length;
        }

        // A point of a lane. Points nearer than 10 cm are one, except in front of a device, which needs its own, even beyond the end of the lane.
        function onLane(side, t, isExact, isBeyond) {
            if (!isBeyond && (t < side.from - 0.1 || t > side.to + 0.1)) return null;
            const near = side.nodes.find(node => Math.abs(node.t - t) < (isExact ? 0.1 : APART));
            if (near) return near;
            const p = pointAt(side, t, lane);
            if (!isInRoom(p, side.room) || isBlocked(p)) return null;
            const node = {p, room: side.room, side, t, links: []};
            nodes.push(node);
            side.nodes.push(node);
            return node;
        }

        // "pair" = the two devices that it joins. It may be near to them, and is a point of its own, so that no other cable passes them there.
        const bend = (room, p, pair = []) => {
            if (!isInRoom(p, room) || isBlocked(p) || spots.some(spot => distance(spot, p) < ASIDE - 0.5 && !pair.some(end => distance(end.p, spot) < 1)) || pair.some(end => gap(end.p, p) < APART)) return false;
            if (pair.length || !nodes.some(node => node.room === room && distance(node.p, p) < 0.5)) nodes.push({p, room, pair, links: []});
            return true;
        };

        const ends = new Map();
        for (const device of devices) {
            const room = rooms.find(({id}) => id === device.room) || rooms.find(room => isInRoom(device.point, room));
            const away = side => distance(device.point, pointAt(side, Math.min(Math.max(place(side, device.point), 0), side.length)));
            const near = [...(room ? sides.get(room) : everySide)].sort((one, other) => away(one) - away(other))[0];
            if (!near) throw new Error(`"${device.id}" is not in a closed room.`);
            const isOnWall = away(near) <= 20 || !isInRoom(device.point, near.room);
            if (isOnWall && away(near) > DEEPEST) throw new Error(`"${device.id}" is not in a closed room.`);
            // A device can sit inside the wall. The cable comes out in front of it.
            const t = Math.min(Math.max(place(near, device.point), 1), near.length - 1), front = isOnWall && !(depthOf(near, device.point) > 1 && isInRoom(device.point, near.room)) ? pointAt(near, t, 1) : device.point;
            const node = {p: device.point, front, room: near.room, device, links: [], wall: isOnWall ? near : null};
            nodes.push(node);
            ends.set(device.id, node);
            for (const side of isOnWall ? [near] : sides.get(near.room)) {
                const foot = onLane(side, place(side, front), true, true);
                if (foot && isSeen(front, foot.p, near.room)) link(node, foot, distance(node.p, foot.p));
            }
        }
        for (const side of everySide) {
            onLane(side, side.from, true);
            onLane(side, side.to, true);
        }

        // A step to the side of a lane where a lamp hangs in it.
        for (const side of everySide) {
            for (const spot of spots) {
                const t = place(side, spot), deep = depthOf(side, spot);
                if (Math.abs(deep - lane) >= ASIDE || t < side.from || t > side.to) continue;
                for (const at of [t - ASIDE, t + ASIDE]) if (onLane(side, at, true)) bend(side.room, pointAt(side, at, Math.max(deep + ASIDE, lane + APART)));
            }
        }
        // And round a riser that stands in the lane or too near to it. In a corner one bend is enough.
        for (const side of everySide) {
            for (const {polygon, across} of risers) {
                const spare = across + 0.5, [at, deep] = [place, depthOf].map(measure => polygon.map(p => measure(side, p))), far = Math.max(...deep) + spare;
                if (Math.min(...deep) - spare > lane || far < lane) continue;
                for (const t of [Math.min(...at) - spare, Math.max(...at) + spare]) {
                    onLane(side, t, true);
                    bend(side.room, pointAt(side, t, Math.max(far, lane + APART)));
                }
            }
        }
        // Between two devices in the middle of a room: one bend at a right angle, or a way beside a lamp that hangs between them.
        for (const room of rooms) {
            const free = [...ends.values()].filter(end => end.room === room && !end.wall), axes = sides.get(room)[0];
            for (const one of free) {
                for (const other of [...free].sort((a, b) => distance(a.p, one.p) - distance(b.p, one.p)).slice(1, NEARBY + 1)) {
                    const stretch = minus(other.p, one.p), [far, deep] = [dot(stretch, axes.u), dot(stretch, axes.n)];
                    if (Math.min(Math.abs(far), Math.abs(deep)) >= APART && !bend(room, plus(one.p, axes.u, far), [one, other]) && one.device.id < other.device.id) {
                        // Too near to one of them, as beside a box: two bends in the middle.
                        const [along, aside, whole] = Math.abs(far) > Math.abs(deep) ? [axes.u, axes.n, [far, deep]] : [axes.n, axes.u, [deep, far]];
                        for (const step of [0, whole[1]]) bend(room, plus(plus(one.p, along, whole[0] / 2), aside, step), [one, other]);
                    }
                    if (!over(one, other)) continue;
                    const [ahead, sideways, whole] = Math.abs(far) > Math.abs(deep) ? [axes.u, axes.n, far] : [axes.n, axes.u, deep];
                    for (const [end, length] of [[one, whole], [other, -whole]]) for (const aside of [-ASIDE, ASIDE]) for (const at of [0, length]) bend(room, plus(plus(end.p, sideways, aside), ahead, at));
                }
            }
        }

        // Straight across the room from every point where a cable may turn, so that it needs no step on its way.
        function mirror() {
            for (const {side, t, room, links, isMirrored} of nodes.filter(({side}) => side)) {
                if (!links.length && !isMirrored) continue;
                const start = pointAt(side, t, 1), far = pointAt(side, t, 5000);
                const [hit] = sides.get(room).filter(other => other !== side && dot(other.n, side.n) < -0.95).map(other => ({other, part: crossing(start, far, other)})).filter(({part}) => part !== null).sort((one, other) => one.part - other.part);
                const node = hit && onLane(hit.other, place(hit.other, plus(start, minus(far, start), hit.part)), true);
                if (node) node.isMirrored = true;
            }
        }
        mirror();

        // Through the walls: from a side of a room straight to the side behind the wall, which can belong to the same room.
        // An opening is in the wall behind this side, and not in another one near it: its middle is not deeper than the wall.
        const isAt = ({point, width}, side, t, spare, depth = THICKEST / 2) =>
            Math.abs(place(side, point) - t) <= width / 2 + spare && depthOf(side, point) < 1 && depthOf(side, point) > -Math.min(depth, THICKEST / 2) - 1;
        // Where the wall between two sides stands in front of both of them.
        const shared = (side, other) => {
            const ends = [place(side, other.a), place(side, other.b)];
            return [Math.max(Math.min(...ends), 0), Math.min(Math.max(...ends), side.length)];
        };
        const isOpposite = (side, other) => other !== side && dot(other.n, side.n) < -0.99;
        for (const side of everySide) {
            const middle = side.length / 2, count = Math.floor(Math.max(middle - CORNER, 0) / STEP), regular = Array.from({length: 2 * count + 1}, (_, i) => middle + (i - count) * STEP);
            for (const t of regular) {
                const node = onLane(side, t);
                if (node) node.box = t; // the node can be a little beside it
            }
            // On the ceiling only an opening without a lintel lets a cable pass.
            const open = doors.filter(door => (way === 'floor' || (door.isTall && !door.isShut)) && isAt(door, side, place(side, door.point), 0));
            // The zone in a doorway begins at 15 cm from its side and is 30 cm wide.
            const throughDoors = open.flatMap(({point, width}) => [...(width <= 90 ? [0] : []), ...(width > 2 * JAMB + APART ? [-1, 1] : [])].map(sign => place(side, point) + sign * (width / 2 - JAMB)));
            const middles = everySide.filter(other => isOpposite(side, other) && depthOf(side, other.a) < 0 && depthOf(side, other.a) > -THICKEST - 0.5).map(other => shared(side, other)).filter(([from, to]) => to > from).map(([from, to]) => (from + to) / 2);
            const atDevices = side.nodes.filter(node => node.links.length || node.isMirrored).map(({t}) => t);
            // Close beside what stands in the way: a column or a free partition before the wall, a riser, an opening up to the ceiling in the wall.
            const placesOf = polygons => polygons.map(polygon => polygon.filter(p => Math.abs(depthOf(side, p)) < THICKEST).map(p => place(side, p))).filter(({length}) => length);
            const closeTo = places => [Math.min(...places) - APART - 1, Math.max(...places) + APART + 1];
            const besideRisers = placesOf(risers.map(({polygon}) => polygon)).flatMap(closeTo), obstacles = placesOf([...(side.room.islands || []), ...solids]);
            if (way === 'ceiling') for (const opening of [...windows, ...doors]) if (opening.isTall && isAt(opening, side, place(side, opening.point), 0)) obstacles.push([-1, 1].map(sign => place(side, opening.point) + sign * opening.width / 2));
            const beside = [...obstacles.flatMap(closeTo), ...besideRisers];
            if (way === 'floor' && beside.length) beside.push(...open.flatMap(({point, width}) => ZONE.flatMap(gap => [-1, 1].map(sign => place(side, point) + sign * (width / 2 - gap)))));
            for (const t of [...throughDoors, ...middles, ...beside, ...(way === 'floor' ? [] : [...regular, ...atDevices])]) {
                if (t <= 0 || t >= side.length) continue;
                const start = pointAt(side, t, -0.1), far = pointAt(side, t, -THICKEST - 0.5);
                const [hit] = everySide.filter(other => isOpposite(side, other)).map(other => ({other, part: crossing(start, far, other)})).filter(({part}) => part !== null).sort((one, other) => one.part - other.part);
                if (!hit) continue;
                const exit = plus(start, minus(far, start), hit.part), depth = distance(pointAt(side, t), exit), there = place(hit.other, exit), inside = pointAt(side, t, -depth / 2);
                const isDoor = open.some(door => isAt(door, side, t, 0, depth)), [from, to] = shared(side, hit.other);
                const isInZone = ({point, width}) => [-1, 1].some(sign => { const gap = width / 2 - sign * (t - place(side, point)); return gap >= ZONE[0] - 0.1 && gap <= ZONE[1] + 0.1; });
                if (isDoor && way === 'floor' && !throughDoors.includes(t) && !open.some(isInZone)) continue; // not in the middle of a wide opening
                if (!isDoor) {
                    // Between corners that are too near to each other, only the middle is left.
                    if (Math.min(t - from, to - t) < Math.max(Math.min(besideRisers.includes(t) ? CORNER_ZONE : CORNER, (to - from) / 2 - 0.1), EDGE)) continue;
                    if ([...windows, ...doors].some(opening => way === 'ceiling' && opening.isTall && isAt(opening, side, t, APART, depth))) continue;
                }
                // Such a middle can be beyond the end of the lane. Only the two sides of the wall may be on the way, no column and no other wall.
                const [near, behind] = [[side, t], [hit.other, there]].map(([wall, at]) => onLane(wall, at, true, true));
                if (!near || !behind || [...everySide, ...solidSides].some(other => other !== side && other !== hit.other && crossing(near.p, behind.p, other) !== null)) continue;
                if (near.links.some(({to, passage}) => passage && to === behind)) continue;
                const toll = new Set([side.room, hit.other.room].filter(({avoid}) => avoid)).size * UNWANTED;
                link(near, behind, toll + distance(near.p, behind.p) + (isDoor ? way === 'floor' && !throughDoors.includes(t) ? SQUEEZED : 0 : way === 'floor' ? BREACH : hole(depth)), {point: inside, depth, isDoor});
            }
        }

        mirror();

        // Inside a room: along the lanes, and across it wherever nothing is in the way.
        for (const room of rooms) {
            const here = nodes.filter(node => node.room === room);
            for (const {nodes: row} of sides.get(room)) {
                row.sort((one, other) => one.t - other.t);
                for (let i = 1; i < row.length; i++) if (isSeen(row[i - 1].p, row[i].p, room)) link(row[i - 1], row[i], distance(row[i - 1].p, row[i].p));
            }
            here.forEach((one, i) => {
                for (const other of here.slice(i + 1)) {
                    if ((one.side && one.side === other.side) || (one.wall && one.wall === other.wall)) continue;
                    if (!isSeen(one.front || one.p, other.front || other.p, room) || !isClear(one, other)) continue;
                    const length = distance(one.p, other.p), stretch = minus(other.p, one.p);
                    // Two lamps that are not quite in a row: the core takes no bend for less than 10 cm, and nobody makes one.
                    const isRow = [one, other].every(({device, wall}) => device && !wall), isParallel = sides.get(room).some(({u}) => Math.abs(cross(u, stretch)) < (isRow ? APART : 0.5));
                    link(one, other, along === 'straight' ? length : isParallel ? across[way](length) : length * SLANTED);
                }
            });
        }

        const cheapest = new Map(); // from one device to every node
        // isSpaced = without stretches that are too short for the core, and without turning back
        function from(id, isSpaced = false) {
            const key = `${isSpaced} ${id}`;
            if (cheapest.has(key)) return cheapest.get(key);
            const start = ends.get(id), costs = new Map([[start, 0]]), before = new Map(), open = new Set([start]);
            while (open.size) {
                let node;
                for (const one of open) if (!node || costs.get(one) < costs.get(node)) node = one;
                open.delete(node);
                if (node.device && node !== start) continue; // a cable does not pass over another device
                const last = before.get(node)?.node, isTurningBack = to => last && dot(minus(node.p, last.p), minus(to.p, node.p)) < -0.99 * distance(node.p, last.p) * distance(to.p, node.p);
                for (const step of node.links) {
                    const cost = costs.get(node) + step.cost;
                    if (cost >= (costs.get(step.to) ?? Infinity) - 1e-6 || (isSpaced && (gap(node.p, step.to.p) < APART || isTurningBack(step.to)))) continue;
                    costs.set(step.to, cost);
                    before.set(step.to, {node, step});
                    open.add(step.to);
                }
            }
            cheapest.set(key, {costs, before});
            return cheapest.get(key);
        }

        function route(a, b, isSpaced = false) {
            const {costs, before} = from(a, isSpaced), points = [], passages = [], fixed = new Set(), fail = () => { throw new Error(`There is no way from "${a}" to "${b}"${isSpaced ? ` round a column that keeps ${APART} cm between its bends` : ''}.`); };
            let node = ends.get(b);
            if (!costs.has(node)) fail();
            const cost = costs.get(node);
            for (; before.has(node); node = before.get(node).node) {
                const {node: last, step: {passage}} = before.get(node);
                points.unshift(node.p);
                if (!passage) continue;
                passages.unshift(passage);
                for (const {p} of [last, node]) fixed.add(p);
            }
            points.unshift(node.p);
            const kept = straighten(points, isShortcut, {gap, fixed, further, isAsFree: freeBetween(points[0], points.at(-1))});
            if (!kept && isSpaced) fail();
            return kept ? {cost, points: kept, passages} : route(a, b, true);
        }
        const cost = (a, b) => from(a).costs.get(ends.get(b)) ?? Infinity;
        return {nodes, ends, sides, from, route, cost, isAt};
    }

    // Leaves only the bends. The core takes no points nearer than 10 cm. Of two such points one goes, and the stretch beside it moves over
    // to the other one, so that it stays parallel to the walls: in a zone of 20 to 50 cm there is room for that. Between two devices that
    // are almost opposite, both go. A bend close beside the board where the cable ends moves on along its own stretch. Where nothing of
    // this works, one goes without which the cable does not touch a column, and the stretch is a little slanted, if possible without
    // coming nearer to anything. If the cable would touch it without either of them, there is no answer. "fixed" points stay: between
    // them the cable goes through a wall at a right angle, so such a point moves only along the line of its passage.
    function straighten(points, isShortcut = () => true, {gap = distance, fixed: ends = new Set(), further = () => null, isAsFree = () => true} = {}) {
        const kept = [...points], fixed = new Set(ends), isNeedless = i => isShortcut(kept[i - 1], kept[i], kept[i + 1]);
        const isFlat = i => Math.abs(cross(minus(kept[i], kept[i - 1]), minus(kept[i + 1], kept[i - 1]))) / (distance(kept[i - 1], kept[i + 1]) || 1) < 0.5;
        const flatten = mayGo => {
            for (let i = 1; i < kept.length - 1;) {
                if (mayGo(kept[i]) && isFlat(i) && isNeedless(i)) kept.splice(i, 1);
                else i++;
            }
        };
        const isParallel = (u, v) => Math.abs(cross(u, v)) < 0.01 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y);
        // The points of the cable when "gone" is left out and the stretch from there to "moved" lies in line with "stays".
        const shifts = new Map(); // how far a point has moved: a stretch must not leave its zone step by step
        const slide = (stays, gone, moved, next) => {
            if (Math.min(stays, next) < 0 || Math.max(stays, next) >= kept.length || stays === 0 || stays === kept.length - 1 || fixed.has(kept[gone]) || (fixed.has(kept[moved]) && !fixed.has(kept[next]))) return null;
            const over = minus(kept[stays], kept[gone]), there = plus(kept[moved], over), shift = plus(shifts.get(kept[moved]) || {x: 0, y: 0}, over);
            if (Math.hypot(shift.x, shift.y) > FARTHEST || !isParallel(over, minus(kept[next], kept[moved])) || !isAsFree([stays, gone, moved, next].map(k => kept[k]), [kept[stays], there, kept[next]])) return null;
            if (fixed.has(kept[moved])) fixed.add(there);
            shifts.set(there, shift);
            return kept.map((p, k) => k === moved ? there : p).filter((_, k) => k !== gone);
        };
        const length = list => list.slice(1).reduce((sum, p, k) => sum + distance(list[k], p), 0);
        const without = i => { // the short stretch between i - 1 and i
            const [p, a, b, n] = [i - 2, i - 1, i, i + 1].map(k => kept[k]);
            if (!p || !n || fixed.has(a) || fixed.has(b) || !isParallel(minus(a, p), minus(n, b)) || dot(minus(a, p), minus(n, b)) < 0 || !isAsFree([p, a, b, n], [p, n])) return null;
            return kept.filter(q => q !== a && q !== b);
        };
        const lead = (end, near, next) => { // the short stretch between a board and the bend beside it
            const [from, p, to] = [end, near, next].map(k => kept[k]), there = to && !fixed.has(p) && further(from, p, to);
            return there && isAsFree([from, p, to], [from, there, to], TIGHT) ? kept.map(q => q === p ? there : q) : null;
        };
        flatten(p => !fixed.has(p));
        for (let i = 1; i < kept.length; i++) {
            if (gap(kept[i - 1], kept[i]) >= APART || kept.length < 3) continue;
            const inLine = [i - 1, i].find(k => k > 0 && k < kept.length - 1 && fixed.has(kept[k]) && isFlat(k) && isNeedless(k)), heir = inLine === i ? i - 1 : i;
            if (inLine !== undefined && heir > 0 && heir < kept.length - 1) {
                fixed.add(kept[heir]);
                kept.splice(inLine, 1);
                i = 0;
                continue;
            }
            const slid = [slide(i - 1, i, i + 1, i + 2), slide(i, i - 1, i - 2, i - 3)].filter(Boolean).sort((one, other) => length(one) - length(other))[0] || without(i) || (i === 1 && lead(0, 1, 2)) || (i === kept.length - 1 && lead(i, i - 1, i - 2));
            if (slid) {
                kept.splice(0, kept.length, ...slid);
                flatten(p => !fixed.has(p));
                i = 0;
                continue;
            }
            const needless = [i - 1, i].filter(k => k > 0 && k < kept.length - 1 && (!fixed.has(kept[k]) || isFlat(k)) && isNeedless(k));
            const isFree = least => k => isAsFree(kept.slice(k - 1, k + 2), [kept[k - 1], kept[k + 1]], least), free = needless.find(isFree()) ?? needless.find(isFree(TIGHT));
            if (free === undefined) return null;
            kept.splice(free, 1);
            i = Math.max(i - 2, 0);
        }
        flatten(() => true);
        return kept;
    }

    const NOWAY = 1e7; // what a leg costs that nobody can lay: an order is found also then, and laying it tells what is wrong
    const EXACT = 11; // devices whose best order is found by trying all of them
    // The order in which one cable goes from the start through all the others. "leg" tells what a cable between two of them costs.
    function order(start, ids, price, exact = EXACT) {
        if (ids.length < 2) return [...ids];
        const leg = (a, b) => Math.min(price(a, b), NOWAY);
        if (ids.length <= exact) {
            const best = Array.from({length: 1 << ids.length}, () => new Array(ids.length));
            ids.forEach((id, i) => { best[1 << i][i] = {cost: leg(start, id), last: -1}; });
            for (let set = 1; set < best.length; set++) {
                ids.forEach((id, i) => {
                    const here = best[set][i];
                    if (here) ids.forEach((next, j) => {
                        const cost = here.cost + leg(id, next), wider = set | 1 << j;
                        if (wider !== set && cost < (best[wider][j]?.cost ?? Infinity)) best[wider][j] = {cost, last: i};
                    });
                });
            }
            const found = [];
            let set = best.length - 1, i = ids.reduce((least, _, j) => (best[set][j]?.cost ?? Infinity) < (best[set][least]?.cost ?? Infinity) ? j : least, 0);
            while (i >= 0) {
                found.unshift(ids[i]);
                const {last} = best[set][i];
                set ^= 1 << i;
                i = last;
            }
            return found;
        }
        // Always to the nearest one, then turn parts of the way round while that makes it shorter.
        const left = new Set(ids), way = [start];
        while (left.size) {
            const next = [...left].reduce((one, other) => leg(way.at(-1), other) < leg(way.at(-1), one) ? other : one);
            left.delete(next);
            way.push(next);
        }
        const whole = list => list.slice(1).reduce((sum, id, i) => sum + leg(list[i], id), 0);
        for (let isBetter = true, now = whole(way); isBetter;) {
            isBetter = false;
            for (let i = 1; i < way.length; i++) {
                for (let j = i; j < way.length; j++) {
                    const part = way.slice(i, j + 1), rest = [...way.slice(0, i), ...way.slice(j + 1)];
                    const others = [[...way.slice(0, i), ...[...part].reverse(), ...way.slice(j + 1)], ...(part.length > 3 ? [] : rest.slice(1).map((_, k) => [...rest.slice(0, k + 1), ...part, ...rest.slice(k + 1)]))];
                    for (const other of others) {
                        const cost = whole(other);
                        if (cost >= now - 0.01) continue;
                        way.splice(0, way.length, ...other);
                        now = cost;
                        isBetter = true;
                        break;
                    }
                }
            }
        }
        return way.slice(1);
    }

    // Does this way lie in walls that stand and are high enough, with no door and no window at the height of the cable?
    // walls: {ID: wall} as the plan keeps them, heights: of the devices at both ends.
    function isInsideWalls(way, heights, walls) {
        const SLACK = 1, STEP = 2, low = Math.min(...heights), high = Math.max(...heights); // cm
        const standing = Object.values(walls).filter(({archive, demount}) => Number(archive) !== 1 && Number(demount) !== 1).map(({p1, p2, depth, height, child, holes, sectors, l1, l2, r1, r2}) => {
            const length = distance(p1, p2) || 1, openings = [], gaps = [];
            for (const {type, height, door_height, floor_height, demount, p1d, width} of Object.values(holes || {})) {
                const sill = Number(floor_height) || 0, stretch = [p1d - width / 2, p1d + width / 2];
                if (demount) gaps.push(stretch); // until it is filled, nothing is there
                else if (type !== 'ventHole' && low < sill + Number(height ?? door_height) && high > sill) openings.push(stretch); // a balcony block has a door and a window instead of a height
            }
            // On the sheet of the demolition the wall is still whole and only marked. On later ones pieces stand for it, but the core forgets how high they are.
            for (const {p1d, width} of Object.values(sectors || {})) gaps.push([p1d - width / 2, p1d + width / 2]);
            return {p1, length, openings, gaps, height: Number(walls[child]?.height ?? height), outline: [l1, l2, r2, r1], side: depth / 2 + SLACK, along: {x: (p2.x - p1.x) / length, y: (p2.y - p1.y) / length}};
        }).filter(({height}) => !(height < low)); // into a low partition the cable comes down before it, or goes up behind it
        const isFree = ({x, y}) => {
            let isIn = false;
            for (const {p1, length, outline, side, along, openings, gaps} of standing) {
                const place = (x - p1.x) * along.x + (y - p1.y) * along.y, isBeside = Math.abs((x - p1.x) * along.y - (y - p1.y) * along.x) <= side, isAt = ([from, to]) => place > from && place < to;
                // The outer half of a corner is beyond the ends of both axes, but inside the outlines of the walls.
                if (!(isBeside && place >= -SLACK && place <= length + SLACK) && !isInside({x, y}, outline) && distanceTo(outline, {x, y}) > 0.5) continue;
                if (openings.some(isAt)) return false;
                isIn ||= !gaps.some(isAt); // a new wall may stand in the gap
            }
            return isIn;
        };
        return way.slice(1).every((to, i) => {
            const from = way[i], steps = Math.ceil(distance(from, to) / STEP) || 1;
            return Array.from({length: steps + 1}, (_, n) => n / steps).every(t => isFree({x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t}));
        });
    }

    // Where a box for these devices of one room hangs, and from which of the sources its cable comes. It has to stay within reach, so it
    // hangs on a wall, away from corners, doors, windows and other boxes. For devices of a room to be avoided it hangs outside of such rooms, or nowhere.
    // pipes: risers as in network(), beside = centimetres between one and a cable that goes down the wall.
    function boxPlace(net, sources, ids, {openings = [], taken = [], pipes = []} = {}) {
        const {room} = net.ends.get(ids[0]);
        let best;
        for (const node of net.nodes) {
            if ((room.avoid ? node.room.avoid : node.room !== room) || node.box === undefined || node.side.isIsland || node.side.length < 2 * CORNER) continue;
            const point = pointAt(node.side, node.box, 5);
            if (openings.some(opening => net.isAt(opening, node.side, node.box, APART)) || taken.some(other => distance(other, point) < 25)) continue;
            if (pipes.some(({polygon, room, beside}) => (!room || room === node.room.id) && gapTo(polygon, pointAt(node.side, node.box), point) < Math.max(beside, ROUND))) continue;
            const reach = id => net.from(id).costs.get(node) ?? Infinity, source = sources.reduce((one, other) => reach(other) < reach(one) ? other : one);
            const cost = reach(source) + ids.reduce((sum, id) => sum + reach(id), 0);
            if (cost < (best?.cost ?? Infinity)) best = {point, source, cost};
        }
        return best || null;
    }

    const SCHEMES = {star: 'its own cable from the start to every device', chain: 'one cable from device to device', boxes: 'a junction box in every room with several devices'};
    // Which cables join the start with these devices. Lamps hang on the switch of their group, or on the box beside it.
    // groups: [{switches, lamps}] with IDs from "to"; net(isUp) tells the network of the ceiling or the floor with all boxes so far;
    // isUp(ids) = does a cable through these devices lie on the ceiling; isEnd(id) = every cable ends there, as in a board or a box;
    // isCross(id) = a switch that stands between two two-way switches; rise(id, isUp) = centimetres of one way up or down to a device;
    // inWall(a, b) = {points, length} of a cable that stays in the wall between the two, or nothing; addBox(point) returns an ID.
    function plan({from, to, scheme}, {net, groups = [], isUp = () => true, isEnd = id => id === from, isCross = () => false, rise = () => 0, inWall = () => null, addBox, openings = [], taken = [], pipes = []}) {
        const legs = [], hung = new Set(groups.flatMap(({lamps}) => lamps)), main = to.filter(id => !hung.has(id)), slabs = new Map();
        const on = up => {
            if (slabs.has(up)) return slabs.get(up);
            const known = new Map(), slab = (a, b) => net(up).cost(a, b) + rise(a, up) + rise(b, up);
            const cost = (a, b) => {
                const pair = a < b ? `${a} ${b}` : `${b} ${a}`;
                if (!known.has(pair)) known.set(pair, Math.min(slab(a, b), inWall(a, b)?.length ?? Infinity));
                return known.get(pair);
            };
            const join = (a, b) => {
                const short = inWall(a, b), {points, passages} = short && short.length <= slab(a, b) ? {points: [null, ...short.points, null], passages: []} : net(up).route(a, b);
                legs.push({from: a, to: b, points: points.slice(1, -1), passages, isUp: up});
            };
            const along = (start, ids) => ids.reduce((last, id) => {
                join(last, id);
                return id;
            }, start);
            const nearest = (starts, ids) => starts.reduce((one, other) => Math.min(...ids.map(id => slab(other, id))) < Math.min(...ids.map(id => slab(one, id))) ? other : one);
            const tools = {slab, cost, join, along, nearest, chain: (start, ids) => along(start, order(start, ids, cost))};
            slabs.set(up, tools);
            return tools;
        };
        // Behind a box or a board a chain may go on along the other slab.
        const slabsTo = id => scheme === 'chain' && to.some(isEnd) ? [true, false] : [isUp([from, id])];
        for (const id of to) {
            if (!slabsTo(id).some(up => Number.isFinite(net(up).cost(from, id)))) throw new Error(`There is no way from "${from}" to "${id}": no wall of up to ${THICKEST} cm joins their rooms.`);
        }

        // The devices that light groups join: a switch with its lamps, and all switches of these lamps.
        const parts = new Map(to.map(id => [id, new Set([id])]));
        for (const {switches, lamps} of groups) {
            const whole = new Set([...switches, ...lamps].flatMap(id => [...parts.get(id)]));
            for (const id of whole) parts.set(id, whole);
        }
        // From switch to switch: a crossover switch stands between two others, so it is never the last one, and never the first.
        const throughSwitches = (start, ids, cost, isStarted) => {
            const ends = ids.filter(id => !isCross(id));
            if (ends.length === ids.length || ends.length < (isStarted ? 1 : 2)) return order(start, ids, cost);
            let best;
            for (const last of ends) for (const first of isStarted ? [null] : ends.filter(id => id !== last)) {
                const inner = order(first || start, ids.filter(id => id !== first && id !== last), cost), way = [...(first ? [first] : []), ...inner, last];
                const sum = way.reduce((whole, id, i) => whole + cost(i ? way[i - 1] : start, id), 0);
                if (!best || sum < best.sum) best = {way, sum};
            }
            return best.way;
        };
        const hang = (ids, tools) => {
            for (const {switches, lamps} of groups) if (ids.has(switches[0])) tools.chain(tools.nearest(switches, lamps), lamps);
        };

        // One cable from the start through these switches, and from them to their lamps.
        const feed = (start, part, tools) => {
            tools.along(start, throughSwitches(start, main.filter(id => part.has(id)), tools.cost));
            hang(part, tools);
        };

        if (scheme === 'boxes') {
            // All switches of a lamp meet at one box, near the lamp: a two-way switch with a cable of its own from the board would turn nothing on.
            const roomOf = id => net(true).ends.get(id).room, homes = new Map(), byRoom = new Map(), starts = [from];
            for (const part of new Set(parts.values())) {
                const switches = main.filter(id => part.has(id)), lamps = [...part].filter(id => hung.has(id));
                if (switches.length > 1) for (const id of switches) homes.set(id, roomOf(on(true).nearest(switches, lamps)));
            }
            for (const id of main) {
                const home = homes.get(id) || roomOf(id), ids = byRoom.get(home) || [];
                byRoom.set(home, roomOf(id) === home ? [id, ...ids] : [...ids, id]);
            }
            const far = ids => Math.min(...ids.map(id => net(true).cost(from, id)));
            for (const [, ids] of [...byRoom].sort(([, one], [, other]) => far(one) - far(other))) {
                const own = groups.filter(({switches}) => ids.includes(switches[0])), lamps = own.flatMap(group => group.lamps);
                const found = ids.length + lamps.length > 1 ? boxPlace(net(true), starts, [...ids, ...own.map(group => group.lamps[0])], {openings, taken, pipes}) : null;
                if (found) {
                    const box = addBox(found.point);
                    slabs.clear();
                    taken = [...taken, found.point];
                    on(true).join(found.source, box);
                    for (const id of ids) on(true).join(box, id);
                    for (const group of own) on(true).chain(box, group.lamps);
                    starts.push(box);
                } else {
                    for (const part of new Set(ids.map(id => parts.get(id)))) {
                        const first = ids.find(id => part.has(id)), toolsFrom = start => on(isUp([start, ...part]));
                        const start = starts.reduce((one, other) => toolsFrom(other).slab(other, first) < toolsFrom(one).slab(one, first) ? other : one);
                        feed(start, part, toolsFrom(start));
                    }
                }
            }
            return legs;
        }
        // Cables that meet at a device are one cable, and that lies either on the floor or on the ceiling.
        const isOne = scheme === 'chain' || !isEnd(from), all = isOne ? on(isUp([from, ...to])) : null, later = new Map(), first = [];
        for (const part of new Set(parts.values())) {
            const posts = main.filter(id => part.has(id)), tools = all || on(isUp([from, ...part]));
            if (scheme === 'star') {
                feed(from, part, tools);
            } else {
                const ends = posts.filter(id => !isCross(id)), entry = posts.length > 1 ? (ends.length ? ends : posts).reduce((one, other) => tools.cost(from, other) < tools.cost(from, one) ? other : one) : posts[0];
                first.push(entry);
                later.set(entry, tools => {
                    tools.along(entry, throughSwitches(entry, posts.filter(id => id !== entry), tools.cost, true));
                    hang(part, tools);
                });
            }
        }
        // A box or a board that the chain goes through ends one cable and begins the next, and each of them lies as its own devices need it.
        const toolsFor = ids => on(isUp(ids.flatMap(id => [...parts.get(id) || [id]])));
        const cablesOf = way => {
            const cables = [];
            for (let start = from, rest = way; rest.length; start = cables.at(-1).ids.at(-1)) {
                const ids = rest.slice(0, (rest.findIndex(isEnd) + 1) || rest.length);
                rest = rest.slice(ids.length);
                cables.push({start, ids, tools: toolsFor([start, ...ids])});
            }
            return cables;
        };
        let ways = [];
        if (first.some(isEnd)) {
            // One device under the ceiling takes its whole cable there, so also: first all that lies on the floor, then the rest.
            const low = first.filter(id => toolsFor([from, id]) === on(false)), last = order(from, low, on(false).cost), rest = first.filter(id => !low.includes(id));
            ways = [order(from, first, (a, b) => toolsFor([a, b]).cost(a, b)), [...last, ...order(last.at(-1) || from, rest, on(true).cost)]];
        } else if (first.length) ways = [order(from, first, all.cost)];
        const costOf = way => cablesOf(way).reduce((sum, {start, ids, tools}) => ids.reduce((sum, id, i) => sum + tools.cost(i ? ids[i - 1] : start, id), sum), 0);
        const better = (one, other) => costOf(other) < costOf(one) - 1 ? other : one;
        // Then every device tries every other place in the order, until nothing gets shorter.
        const settled = way => {
            for (let before; before !== way;) {
                before = way;
                for (const id of before) for (let i = 0; i < before.length; i++) {
                    const rest = way.filter(other => other !== id);
                    way = better(way, [...rest.slice(0, i), id, ...rest.slice(i)]);
                }
            }
            return way;
        };
        for (const {start, ids, tools} of ways.length ? cablesOf(ways.length > 1 ? ways.map(settled).reduce(better) : ways[0]) : []) {
            tools.along(start, ids);
            for (const id of ids) later.get(id)(tools);
        }
        return legs;
    }

    return {LANE, SCHEMES, network, order, boxPlace, plan, straighten, isInside, isInsideWalls, gapTo, partsOf};
})();
if (typeof module !== 'undefined') module.exports = cableRoutes;
