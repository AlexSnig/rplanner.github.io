// Local migration from the array-based 22.5 format into the v2 branch (plan schema 3).
// Keep this independent of the canvas so imports can be checked before replacing a project.
function upgradePlannerPlan(input) {
    if (input?.v === 3) {
        if (![input.walls, input.items, input.rooms2].every(v => v && typeof v === 'object' && !Array.isArray(v))) {
            throw new Error('Неполный файл проекта');
        }
        return convertCeilings(input);
    }
    if (!Array.isArray(input?.walls) || !Array.isArray(input?.items)) {
        throw new Error('Неподдерживаемый формат плана');
    }
    const source = JSON.parse(JSON.stringify(input));
    const sheet = key => ({init: 'a', break_walls: 'b', build: 'c', create_walls: 'c',
        waterplan: 'water', shtukaturka: 'plaster', styazhka: 'floor_cap'})[key] || key;
    const index = (list, convert = x => x) => Object.fromEntries(
        Object.values(list || {}).map(record => [record.id, convert(record)]));
    const points = obj => ({...obj, plan: sheet(obj.plan), p1: obj.s, p2: obj.e, pc: obj.center});
    const walls = index(source.walls, wall => ({
        id: wall.id, plan: sheet(wall.label), role: wall.role, material: wall.material,
        depth: wall.depth, height: wall.height, p1: wall.s, p2: wall.e, holes: {}
    }));
    // v2 joins T-junctions at a wall face. The old drawing placed the end
    // on its centre line, including where two almost straight walls meet.
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const segments = Object.values(walls).map(w => ({...w, len: distance(w.p1, w.p2)}));
    for (const w of segments) {
        for (const end of ['p1', 'p2']) {
            const p = w[end], q = w[end === 'p1' ? 'p2' : 'p1'];
            const dx = q.x - p.x, dy = q.y - p.y;
            const candidates = [];
            for (const host of segments) {
                if (w === host || !host.len || !w.len) continue;
                const ux = (host.p2.x - host.p1.x) / host.len, uy = (host.p2.y - host.p1.y) / host.len;
                const x = p.x - host.p1.x, y = p.y - host.p1.y;
                const offset = x * uy - y * ux, along = x * ux + y * uy;
                if (Math.abs(offset) > 1 || along < -0.1 || along > host.len + 0.1) continue;
                const cross = dx * uy - dy * ux;
                const angle = Math.abs(cross / w.len);
                if (angle < 0.05) continue;
                const t = (Math.sign(cross) * host.depth / 2 - offset) / cross;
                if (t > 0 && t < 1) candidates.push({ux, uy, angle, inside: along > 1 && along < host.len - 1, t});
            }
            let match = candidates.find(c => c.inside);
            if (!match && candidates.length === 2) {
                const [a, b] = candidates;
                // A third diagonal meeting a corner stops on the nearer outer face.
                const rightAngle = Math.abs(a.ux * b.ux + a.uy * b.uy) < 0.02;
                if (rightAngle || (a.angle > 0.9 && b.angle > 0.9)) match = a.t > b.t ? a : b;
            }
            if (match) walls[w.id][end] = {x: p.x + match.t * dx, y: p.y + match.t * dy};
        }
    }
    for (const group of ['doors', 'windows']) {
        for (const hole of source[group] || []) {
            const wall = walls[hole.id_wall];
            if (!wall) throw new Error('Не найдена стена для проёма ' + hole.id);
            wall.holes[hole.id] = {...points(hole), group, depth: hole.depth || 4,
                opening: ({outer_left: 'l-l', outer_right: 'l-r', inner_left: 'r-l', inner_right: 'r-r'})[hole.opening] || hole.opening,
                p1d: Math.hypot(hole.center.x - wall.p1.x, hole.center.y - wall.p1.y)};
        }
    }

    const oldItems = index(source.items);
    const items = index(source.items.filter(i => i.name !== 'electrospot_node'), item => {
        const {settings = {}, center, grid, ...props} = item;
        const plan = {};
        for (const key of Object.keys(settings.plan || {})) plan[sheet(key)] = 1;
        if (item.plan) plan[sheet(item.plan)] = 1;
        return {...props, item_id: settings.id, pc: center, plan};
    });

    // Previously route bends were separate items. Schema 3 stores their coordinates
    // on graph vertices and keeps panel/strip anchor information per adjacent vertex.
    const stripNodes = new Map();
    for (const [key, type] of [['led_strips', 'led_strip'], ['line_strips', 'line_strip'], ['stripes_light', 'strip_light']]) {
        for (const strip of source[key] || []) {
            for (const vertex of strip.vertexes || []) stripNodes.set(vertex.id, {strip, type});
        }
    }
    function graph(line) {
        const {connections, strips_connections = {}, points_connections = {}, ...graph} = line;
        const vertexes = graph.vertexes || Object.keys(line.items).map(id => ({id}));
        const matrix = graph.matrix || vertexes.map(() => vertexes.map(() => null));
        const positions = new Map();
        vertexes.forEach((v, i) => {
            positions.set(v.id, i);
            v.type = line.items[v.id];
            v.point = oldItems[v.id]?.center || v.point;
            if (v.type === 'node' && !v.point) throw new Error('Отсутствует точка линии ' + v.id);
        });
        function connect(branch, from) {
            for (const [to, children] of Object.entries(branch || {})) {
                if (from) {
                    const i = positions.get(from), j = positions.get(to);
                    matrix[i][j] = {length: 1};
                    matrix[j][i] = {length: 1};
                    for (const [key, map] of [['sc', strips_connections], ['pp', points_connections]]) {
                        const anchors = map[from + '-' + to] || map[to + '-' + from]?.slice().reverse();
                        if (anchors?.[0]) (vertexes[i][key] ||= {})[to] = anchors[0];
                        if (anchors?.[1]) (vertexes[j][key] ||= {})[from] = anchors[1];
                    }
                }
                connect(children, to);
            }
        }
        if (!graph.matrix) connect(connections);
        if (line.type?.startsWith('wire_')) {
            // The 22.5 fork connected a power wire directly to a strip's bend.
            // v2 connects to the strip itself and records the bend in sc.
            for (const [i, v] of vertexes.entries()) {
                const ref = stripNodes.get(v.id);
                if (!ref) {
                    if (oldItems[v.id]?.settings?.plan?.light) v.type = graph.items[v.id] = 'lamp';
                    continue;
                }
                const {strip, type} = ref;
                const node = v.id;
                delete graph.items[node];
                v.id = strip.id;
                v.type = graph.items[v.id] = type;
                v.sc = {};
                for (const [j, other] of vertexes.entries()) {
                    if (matrix[i][j]) v.sc[stripNodes.get(other.id)?.strip.id || other.id] = node;
                    if (other.pp?.[node]) {
                        other.pp[v.id] = other.pp[node];
                        delete other.pp[node];
                    }
                }
                strip.props ||= {id: strip.id, name: strip.type, cable_id: strip.cable_id || ''};
                (strip.props.cables_socket ||= {})['cable_' + line.type + '_id'] = line.id;
            }
        }
        return {...graph, matrix, vertexes};
    }
    const result = {v: 3, walls, items, total_height: Number(source.total_height) || 270, // 270 is the height of a new plan
        rooms2: index(source.rooms2, r => ({...r, plan: sheet(r.plan)})),
        pillars: index(source.pillars, points), rulers: index(source.rulers, points),
        comments: index(source.comments, c => ({...points(c), p: c.s})), final: true};
    for (const key of ['cables', 'cables_socket', 'cables_warm_floor', 'cables_conditioner', 'led_strips', 'line_strips', 'stripes_light',
        'pipes', 'pipes_conditioner', 'pipes_heat']) {
        result[key] = index(source[key], graph);
    }
    return convertCeilings(result);
}

// 22.5 calls the ends of a ceiling edge s and e, and the sheet of ceilings does not open with them. The core builds
// only missing edges, so plans converted before this was known still have the old ones and are corrected here too.
function convertCeilings(plan) {
    for (const room of Object.values(plan.rooms2)) {
        for (const ceiling of Object.values(room?.ceilings || [])) {
            if (!Array.isArray(ceiling?.edges)) continue;
            ceiling.edges = ceiling.edges.map(edge => {
                if (!edge?.s || !edge.e || edge.p1) return edge;
                const {s, e, ...rest} = edge;
                return {...rest, p1: s, p2: e, c: {x: (s.x + e.x) / 2, y: (s.y + e.y) / 2}, length: Math.hypot(e.x - s.x, e.y - s.y)};
            });
        }
    }
    return plan;
}
if (typeof module !== 'undefined') module.exports = upgradePlannerPlan;
